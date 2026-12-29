// ============================================================================
// 1. Constants, Font Loader & Text-Fitting Helper
// ============================================================================
const HOST_ID = "site-cycler-hud-host";
const STOPWATCH_ID = "site-cycler-stopwatch-host";
const FONT_LINK_ID = "site-cycler-hubballi-font";

async function loadHudCssText() {
  try {
    const cssUrl = chrome.runtime.getURL("hud.css");
    const res = await fetch(cssUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } catch {
    return null;
  }
}

function ensureHubballiFont() {
  if (document.getElementById(FONT_LINK_ID)) return;

  const link = document.createElement("link");
  link.id = FONT_LINK_ID;
  link.rel = "stylesheet";
  link.href="https://fonts.googleapis.com/css2?family=Hubballi&display=swap";
  (document.head || document.documentElement).appendChild(link);
}

// Shrinks font-size from maxPx down to minPx until single-line text fits el
function fitTextToWidth(el, { maxPx = 16, minPx = 10 } = {}) {
  if (!el) return;

  let size = maxPx;
  el.style.fontSize = `${size}px`;

  while (size > minPx && el.scrollWidth > el.clientWidth) {
    size -= 1;
    el.style.fontSize = `${size}px`;
  }
}

(async () => {
  // Prevent duplicate HUD injection on the same page
  if (document.getElementById(HOST_ID)) return;

  ensureHubballiFont();

  // ==========================================================================
  // 2. Main HUD Host, Shadow DOM & Asset Setup
  // ==========================================================================
  const host = document.createElement("div");
  host.id = HOST_ID;
  Object.assign(host.style, {
    position: "fixed",
    top: "16px",
    right: "16px",
    bottom: "auto",
    left: "auto",
    zIndex: "2147483647",
  });

  const shadow = host.attachShadow({ mode: "open" });
  const sharedCssText = await loadHudCssText();

  const styleEl = document.createElement("style");
  styleEl.textContent =
    sharedCssText ||
    `
      .bar { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 14px; background: #0f172a; color: #f8fafc; font: 600 12px/1 system-ui, sans-serif; }
      .hud-buttons { display: flex; gap: 8px; }
      button { cursor: pointer; border: 0; padding: 6px 10px; }
    `;
  shadow.appendChild(styleEl);

  const container = document.createElement("div");
  container.className = "bar";
  container.innerHTML = `
    <div class="pill" id="statusPill">Ready</div>
    <div class="hud-buttons">
      <button type="button" id="nextHudBtn" aria-label="Next site" title="Next site">NEXT</button>
      <button type="button" id="endHudBtn" aria-label="End game" title="End game">QUIT</button>
    </div>
  `;
  shadow.appendChild(container);
  document.documentElement.appendChild(host);

  const statusPill = shadow.getElementById("statusPill");
  const menuItems = shadow.getElementById("menuItems");
  const nextHudBtn = shadow.getElementById("nextHudBtn");
  const endHudBtn = shadow.getElementById("endHudBtn");

  // Bind extension asset URLs via CSS custom properties for Shadow DOM safety
  const trackerBgUrl = chrome.runtime.getURL("assets/stardew-tracker.png");
  const menuIconUrl = chrome.runtime.getURL("assets/stardew-menu.png");
  const nextIconUrl = chrome.runtime.getURL("assets/stardew-next.png");
  const endIconUrl = chrome.runtime.getURL("assets/stardew-remove.png");
  const finishIconUrl = chrome.runtime.getURL("assets/stardew-check.png");

  statusPill.style.setProperty("--tracker-bg", `url("${trackerBgUrl}")`);
  if (menuItems) {
    menuItems.style.setProperty("--background-img", `url("${menuIconUrl}")`);
  }
  nextHudBtn.style.setProperty("--next-icon", `url("${nextIconUrl}")`);
  endHudBtn.style.setProperty("--end-icon", `url("${endIconUrl}")`);
  endHudBtn.style.setProperty("--finish-icon", `url("${finishIconUrl}")`);

  // ==========================================================================
  // 3. Draggable HUD Positioning
  // ==========================================================================
  let isDragging = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;

  container.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;

    const rect = host.getBoundingClientRect();
    isDragging = true;
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;

    // Anchor to top/left once dragged so movement stays smooth across screen edges
    host.style.left = `${rect.left}px`;
    host.style.top = `${rect.top}px`;
    host.style.right = "auto";
    host.style.bottom = "auto";

    container.setPointerCapture(e.pointerId);
  });

  container.addEventListener("pointermove", (e) => {
    if (!isDragging) return;

    const maxX = Math.max(0, window.innerWidth - host.offsetWidth);
    const maxY = Math.max(0, window.innerHeight - host.offsetHeight);
    const nextLeft = Math.min(Math.max(0, e.clientX - dragOffsetX), maxX);
    const nextTop = Math.min(Math.max(0, e.clientY - dragOffsetY), maxY);

    host.style.left = `${nextLeft}px`;
    host.style.top = `${nextTop}px`;
  });

  function finishDrag(e) {
    if (!isDragging) return;
    isDragging = false;
    if (container.hasPointerCapture(e.pointerId)) {
      container.releasePointerCapture(e.pointerId);
    }
  }

  container.addEventListener("pointerup", finishDrag);
  container.addEventListener("pointercancel", finishDrag);

  // ==========================================================================
  // 4. Top-Left Timed Mode Stopwatch
  // ==========================================================================
  let stopwatchHost = document.getElementById(STOPWATCH_ID);
  let stopwatchLabel = null;
  let stopwatchInterval = null;
  let isLastUrl = false;

  function formatDuration(ms) {
    if (typeof ms !== "number" || Number.isNaN(ms) || ms < 0) return "00:00.0";
    const totalTenths = Math.floor(ms / 100);
    const tenths = totalTenths % 10;
    const totalSeconds = Math.floor(totalTenths / 10);
    const seconds = totalSeconds % 60;
    const minutes = Math.floor(totalSeconds / 60);
    const mm = String(minutes).padStart(2, "0");
    const ss = String(seconds).padStart(2, "0");
    return `${mm}:${ss}.${tenths}`;
  }

  async function ensureStopwatch() {
    if (stopwatchHost || document.getElementById(STOPWATCH_ID)) {
      stopwatchHost = document.getElementById(STOPWATCH_ID);
      return;
    }

    ensureHubballiFont();

    const createdHost = document.createElement("div");
    createdHost.id = STOPWATCH_ID;
    Object.assign(createdHost.style, {
      position: "fixed",
      top: "16px",
      left: "16px",
      right: "auto",
      bottom: "auto",
      zIndex: "2147483647",
    });

    const swShadow = createdHost.attachShadow({ mode: "open" });
    const cssText = sharedCssText ?? (await loadHudCssText());
    const style = document.createElement("style");
    style.textContent =
      cssText ||
      `.stopwatch { padding: 6px 10px; font-family: "Hubballi", sans-serif; color: #799be4; }`;

    const labelEl = document.createElement("div");
    labelEl.className = "stopwatch";
    labelEl.textContent = "00:00.0";

    swShadow.append(style, labelEl);
    document.documentElement.appendChild(createdHost);

    stopwatchHost = createdHost;
    stopwatchLabel = labelEl;
  }

  function removeStopwatch() {
    clearInterval(stopwatchInterval);
    stopwatchInterval = null;

    if (stopwatchHost) {
      stopwatchHost.remove();
      stopwatchHost = null;
      stopwatchLabel = null;
    }
  }

  async function syncStopwatch(state) {
    clearInterval(stopwatchInterval);
    stopwatchInterval = null;

    if (
      !state?.isPlaying ||
      !state?.timedMode ||
      typeof state?.runStartTime !== "number"
    ) {
      removeStopwatch();
      return;
    }

    await ensureStopwatch();

    const updateTick = () => {
      if (stopwatchLabel) {
        stopwatchLabel.textContent = formatDuration(
          Date.now() - state.runStartTime,
        );
        fitTextToWidth(stopwatchLabel, { maxPx: 20, minPx: 13 });
      }
    };

    updateTick();
    stopwatchInterval = setInterval(updateTick, 100);
  }

  // ==========================================================================
  // 5. HUD State Rendering & Controls
  // ==========================================================================
  async function syncHud(state) {
    if (!state || !state.isPlaying) {
      isLastUrl = false;
      removeStopwatch();
      host.remove();
      return;
    }

    await syncStopwatch(state);

    const total = Array.isArray(state.urls) ? state.urls.length : 0;
    const index = state.currentIndex ?? 0;
    const pos = total ? index + 1 : 0;
    isLastUrl = total > 0 && index >= total - 1;

    const current = state.urls?.[index];
    const nickname = typeof current === "object" ? current?.nickname : "";

    statusPill.textContent = nickname
      ? `${pos}/${total} · ${nickname}`
      : `${pos}/${total}`;
    fitTextToWidth(statusPill, { maxPx: 16, minPx: 10 });

    endHudBtn.classList.toggle("is-last", isLastUrl);
    endHudBtn.title = isLastUrl ? "Finish & open popup" : "End game";
    endHudBtn.textContent = isLastUrl ? "FINISH" : "QUIT";
    endHudBtn.setAttribute(
      "aria-label",
      isLastUrl ? "Finish and open popup" : "End game",
    );
  }

  nextHudBtn.addEventListener("click", async () => {
    nextHudBtn.disabled = true;
    try {
      const nextState = await chrome.runtime.sendMessage({ type: "NEXT" });
      await syncHud(nextState);
    } finally {
      nextHudBtn.disabled = false;
    }
  });

  endHudBtn.addEventListener("click", async () => {
    endHudBtn.disabled = true;
    try {
      const endedState = await chrome.runtime.sendMessage({
        type: "END",
        closeTab: false,
        completedLastUrl: isLastUrl,
      });
      await syncStopwatch(endedState);
      await chrome.runtime.sendMessage({ type: "OPEN_POPUP" });
      await syncHud(endedState);
    } finally {
      endHudBtn.disabled = false;
    }
  });

  // ==========================================================================
  // 6. Storage Listener & Initial Load
  // ==========================================================================
  chrome.storage.onChanged.addListener((_changes, areaName) => {
    if (areaName !== "local") return;
    chrome.runtime.sendMessage({ type: "GET_STATE" }).then((latestState) => {
      if (latestState) syncHud(latestState);
    });
  });

  const initialState = await chrome.runtime.sendMessage({ type: "GET_STATE" });
  await syncHud(initialState);
})();