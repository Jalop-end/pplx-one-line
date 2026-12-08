const $ = (id) => document.getElementById(id);
chrome.storage.local.get(["apiKey", "model", "autoAsk", "autoScreenshot", "webSearch"]).then((s) => {
  $("key").value = s.apiKey || "";
  $("model").value = (s.model && !s.model.startsWith("sonar")) ? s.model : "openai/gpt-5.6-luna";
  if ($("model").selectedIndex === -1) $("model").value = "openai/gpt-5.6-luna";
  $("web").checked = s.webSearch !== false;
  $("auto").checked = !!s.autoAsk;
  $("autoShot").checked = !!s.autoScreenshot;
});
$("save").onclick = async () => {
  await chrome.storage.local.set({
    apiKey: $("key").value.trim(),
    model: $("model").value,
    autoAsk: $("auto").checked,
    autoScreenshot: $("autoShot").checked,
    webSearch: $("web").checked
  });
  $("ok").textContent = "Uloženo.";
};
$("shot").onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    await chrome.runtime.sendMessage({ type: "manualScreenshot", tabId: tab.id, windowId: tab.windowId }).catch(() => {});
  }
  window.close();
};
