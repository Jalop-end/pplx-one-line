const API_URL = "https://api.perplexity.ai/v1/responses";
const SCREENSHOT_PROMPT = "Podívej se na tento snímek obrazovky. Pokud je na něm otázka, úkol nebo zadání, rovnou na něj odpověz. Jinak stručně shrň hlavní obsah. Odpověz ve stejném jazyce jako text na obrázku.";

let reqSeq = 0;
const activeRequests = new Map();
const lastCommandAt = new Map();

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["content.js"]
    });
    return true;
  } catch (_) {
    return false;
  }
}

async function sendToTop(tabId, msg) {
  try {
    await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 });
  } catch (_) {
    if (await ensureContentScript(tabId)) {
      await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }).catch(() => {});
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "ask", title: "Zeptat se Perplexity (1 věta)", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "screenshot", title: "Vyfotit stránku a zeptat se Perplexity", contexts: ["page", "image"] });
  });
  chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }, (tabs) => {
    for (const tab of tabs || []) {
      if (tab.id) ensureContentScript(tab.id);
    }
  });
});

function cancelTab(tabId) {
  const active = activeRequests.get(tabId);
  if (!active) return;
  activeRequests.delete(tabId);
  active.controller.abort();
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function extractText(data) {
  if (data.output_text) return data.output_text;
  return (data.output || [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content || [])
    .filter((c) => (c.type === "output_text" || c.type === "text") && c.text)
    .map((c) => c.text)
    .join(" ");
}

async function ask(input, signal) {
  let { apiKey, model, webSearch } = await chrome.storage.local.get(["apiKey", "model", "webSearch"]);
  if (!apiKey) return "Chybí API klíč – klikni na ikonu rozšíření a vlož ho.";
  if (!model || model.startsWith("sonar")) model = "openai/gpt-5.6-luna";
  const headers = { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" };
  const body = {
    model,
    input,
    instructions: "Odpověz maximálně jednou krátkou větou, bez úvodu, bez citací a bez odrážek. Odpovídej ve stejném jazyce, v jakém je dotaz.",
    max_output_tokens: 8192
  };
  if (webSearch !== false) body.tools = [{ type: "web_search" }];
  const res = await fetch(API_URL, { method: "POST", headers, body: JSON.stringify(body), signal });
  if (!res.ok) return "[v1.3] Chyba API: " + res.status + " " + (await res.text()).slice(0, 160);
  let data = await res.json();
  // Pokud API vrátí odpověď jako rozpracovanou, dočkáme se výsledku
  for (let i = 0; i < 30 && ["queued", "in_progress"].includes(data.status); i++) {
    await sleep(1000, signal);
    data = await (await fetch(API_URL + "/" + data.id, { headers, signal })).json();
  }
  if (data.error) return "[v1.3] Chyba API: " + (data.error.message || JSON.stringify(data.error)).slice(0, 160);
  let text = extractText(data).replace(/\[(?:web:)?\d+\]/g, "").replace(/\s+/g, " ").trim();
  if (!text) {
    const details = [data.incomplete_details?.reason, data.usage?.output_tokens_details?.reasoning_tokens ? `reasoning: ${data.usage.output_tokens_details.reasoning_tokens} tok` : ""].filter(Boolean).join(", ");
    return "Prázdná odpověď (stav: " + data.status + (details ? ", " + details : "") + ").";
  }
  const m = text.match(/^.+?[.!?](\s|$)/);   // pojistka: jen první věta
  return m ? m[0].trim() : text;
}

async function runRequest(tabId, task) {
  cancelTab(tabId);
  const controller = new AbortController();
  const seq = ++reqSeq;
  activeRequests.set(tabId, { controller, seq });
  const isCurrent = () => activeRequests.get(tabId)?.seq === seq && !controller.signal.aborted;
  const sendTop = (msg) => sendToTop(tabId, msg);

  try {
    const answer = await task({ signal: controller.signal, isCurrent, sendTop });
    if (!isCurrent() || answer == null) return;
    await sendTop({ type: "show", text: answer });
    chrome.action.setTitle({ tabId, title: answer }).catch(() => {});
  } catch (e) {
    if (e?.name === "AbortError" || !isCurrent()) return;
    await sendTop({ type: "show", text: "Chyba: " + e.message });
  } finally {
    if (activeRequests.get(tabId)?.seq === seq) activeRequests.delete(tabId);
  }
}

async function handle(tabId, question) {
  if (!question || !question.trim()) return;
  await runRequest(tabId, async ({ signal, isCurrent, sendTop }) => {
    await sendTop({ type: "show", text: "Přemýšlím…" });
    if (!isCurrent()) return null;
    return ask(question.trim().slice(0, 4000), signal);
  });
}

async function handleScreenshot(tabId, windowId, requireAuto = false) {
  if (requireAuto) {
    const { autoScreenshot } = await chrome.storage.local.get("autoScreenshot");
    if (!autoScreenshot) return;
  }
  await runRequest(tabId, async ({ signal, isCurrent, sendTop }) => {
    await sendTop({ type: "hide" });
    await sleep(60, signal);
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 85 });
    if (!isCurrent()) return null;
    await sendTop({ type: "show", text: "Přemýšlím…" });
    const input = [
      {
        role: "user",
        content: [
          { type: "input_text", text: SCREENSHOT_PROMPT },
          { type: "input_image", image_url: dataUrl }
        ]
      }
    ];
    return ask(input, signal);
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === "screenshot") {
    handleScreenshot(tab.id, tab.windowId, false);
  } else if (info.menuItemId === "ask") {
    handle(tab.id, info.selectionText);
  }
});

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if ((cmd !== "ask" && cmd !== "screenshot") || !tab) return;
  lastCommandAt.set(tab.id, Date.now());
  chrome.tabs.sendMessage(tab.id, { type: "commandFired" }).catch(() => {});
  if (cmd === "screenshot") {
    handleScreenshot(tab.id, tab.windowId, false);
    return;
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => window.getSelection().toString()
    });
    const text = (results || [])
      .map((r) => (typeof r.result === "string" ? r.result.trim() : ""))
      .find(Boolean);
    handle(tab.id, text);
  } catch (_) {}
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "manualScreenshot" && msg.tabId) {
    handleScreenshot(msg.tabId, msg.windowId, false);
    sendResponse({ ok: true });
    return;
  }
  if (!sender.tab) return;
  const tabId = sender.tab.id;
  if (msg.type === "autoAsk") {
    handle(tabId, msg.text);
  } else if (msg.type === "autoScreenshot") {
    handleScreenshot(tabId, sender.tab.windowId, true);
  } else if (msg.type === "cancel") {
    if (msg.altDownAt && msg.altDownAt <= (lastCommandAt.get(tabId) || 0)) return;
    cancelTab(tabId);
    chrome.tabs.sendMessage(tabId, { type: "hide" }, { frameId: 0 }).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  cancelTab(tabId);
  lastCommandAt.delete(tabId);
});
