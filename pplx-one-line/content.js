(() => {
  if (window.__pplxOneLineLoaded) return;
  window.__pplxOneLineLoaded = true;

  const isTop = window === window.top;
  let bar;
  let altOnly = false;
  let altDownAt = 0;
  let lastShotAt = 0;

  function isContextValid() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function sendRuntimeMessage(msg) {
    if (!isContextValid()) return;
    try {
      const res = chrome.runtime.sendMessage(msg);
      if (res && typeof res.catch === "function") res.catch(() => {});
    } catch (_) {}
  }

  function hideBar() {
    if (bar) bar.style.display = "none";
  }

  function getBar() {
    if (bar && bar.isConnected) return bar;
    const old = document.getElementById("pplx-one-line-bar");
    if (old) old.remove();
    bar = document.createElement("div");
    bar.id = "pplx-one-line-bar";
    Object.assign(bar.style, {
      position: "fixed", top: "0", left: "0", right: "0", zIndex: "2147483647",
      padding: "6px 36px 6px 12px", font: "14px/1.4 system-ui, sans-serif",
      background: "#1f1f1f", color: "#f2f2f2", borderBottom: "1px solid #20b8cd",
      whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", display: "none"
    });
    const close = document.createElement("span");
    close.textContent = "✕";
    Object.assign(close.style, { position: "absolute", right: "12px", top: "6px", cursor: "pointer" });
    close.onclick = () => {
      hideBar();
      sendRuntimeMessage({ type: "cancel" });
    };
    const txt = document.createElement("span");
    txt.className = "t";
    bar.append(txt, close);
    bar.title = "";
    document.documentElement.appendChild(bar);
    return bar;
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "commandFired") {
      altOnly = false;
      return;
    }
    if (!isTop) return;
    if (msg.type === "hide") {
      hideBar();
      return;
    }
    if (msg.type !== "show") return;
    altOnly = false;
    const b = getBar();
    b.querySelector(".t").textContent = msg.text;
    b.title = msg.text;
    b.style.display = "block";
  });

  async function onPrintScreen(e) {
    if (!isContextValid()) return;
    if (e.key !== "PrintScreen" && e.code !== "PrintScreen" && e.keyCode !== 44) return;
    altOnly = false;
    if (e.repeat) return;
    const now = Date.now();
    if (now - lastShotAt < 1000) return;
    lastShotAt = now;
    try {
      const { autoScreenshot } = await chrome.storage.local.get("autoScreenshot");
      if (autoScreenshot) sendRuntimeMessage({ type: "autoScreenshot" });
    } catch (_) {}
  }

  window.addEventListener("keydown", (e) => {
    if (!isContextValid()) return;
    onPrintScreen(e);
    if (e.key === "Alt") {
      if (!e.repeat) {
        altOnly = !e.ctrlKey && !e.shiftKey && !e.metaKey;
        altDownAt = altOnly ? Date.now() : 0;
      }
    } else {
      altOnly = false;
    }
  }, true);

  window.addEventListener("keyup", (e) => {
    if (!isContextValid()) return;
    onPrintScreen(e);
    if (e.key === "Alt") {
      if (altOnly) {
        const downAt = altDownAt;
        altOnly = false;
        altDownAt = 0;
        if (isTop && bar && bar.style.display !== "none") {
          e.preventDefault();
          hideBar();
        }
        sendRuntimeMessage({ type: "cancel", altDownAt: downAt });
      }
    } else {
      altOnly = false;
    }
  }, true);

  window.addEventListener("blur", () => { altOnly = false; }, true);
  window.addEventListener("mousedown", () => { altOnly = false; }, true);
  window.addEventListener("pointerdown", () => { altOnly = false; }, true);

  // Volitelně: automatický dotaz po označení textu (zapíná se v popupu)
  let timer;
  document.addEventListener("mouseup", () => {
    if (!isContextValid()) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!isContextValid()) return;
      try {
        const { autoAsk } = await chrome.storage.local.get("autoAsk");
        const text = window.getSelection().toString().trim();
        if (autoAsk && text.length > 3) sendRuntimeMessage({ type: "autoAsk", text });
      } catch (_) {}
    }, 400);
  });
})();
