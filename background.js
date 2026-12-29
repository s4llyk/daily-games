/**
 * declares for starting values or constant fallback
 */
const DEFAULT_STATE = {
  urls: [],
  currentIndex: 0,
  isPlaying: false,
  targetTabId: null,
  intervalMinutes: 0,
  streakCount: 0,
  lastStreakDate: null,
  timedMode: false,
  runStartTime: null,
  lastTimeMs: null,
  bestTimeMs: null,
  showCompletionModal: false,
};

// Tracks tabs recently navigated by the extension so Back-button detection
// ignores programmatic URL updates.
const programmaticNavTabs = new Set();
let isStartingRun = false;

function markProgrammaticNav(tabId) {
  if (typeof tabId !== "number") return;
  programmaticNavTabs.add(tabId);
  setTimeout(() => programmaticNavTabs.delete(tabId), 1500);
}

// ============================================================================
// 2. Date, Streak & Storage Helpers
// ============================================================================
function getLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getYesterdayDateKey() {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  return getLocalDateKey(yesterday);
}

async function getState() {
  const data = await chrome.storage.local.get(DEFAULT_STATE);
  const merged = { ...DEFAULT_STATE, ...data };
  const today = getLocalDateKey();
  const yesterday = getYesterdayDateKey();

  // Reset expired streak if the user skipped yesterday
  if (
    merged.lastStreakDate &&
    merged.lastStreakDate !== today &&
    merged.lastStreakDate !== yesterday &&
    merged.streakCount !== 0
  ) {
    merged.streakCount = 0;
    await setState({ streakCount: 0 });
  }

  return merged;
}

async function setState(patch) {
  await chrome.storage.local.set(patch);
}

async function incrementDailyStreak(stateOverride = null) {
  const state = stateOverride ?? (await getState());
  const today = getLocalDateKey();
  const yesterday = getYesterdayDateKey();

  // Already credited today
  if (state.lastStreakDate === today) {
    return {
      streakCount: state.streakCount ?? 0,
      lastStreakDate: state.lastStreakDate,
    };
  }

  // Continue streak if played yesterday; otherwise restart at 1
  const baseCount =
    state.lastStreakDate === yesterday ? (state.streakCount ?? 0) : 0;
  const nextStreakCount = baseCount + 1;

  await setState({
    streakCount: nextStreakCount,
    lastStreakDate: today,
  });

  return {
    streakCount: nextStreakCount,
    lastStreakDate: today,
  };
}

function normalizeEntry(entry) {
  if (typeof entry === "string") {
    return { url: entry, nickname: "" };
  }
  return {
    url: String(entry?.url || ""),
    nickname: String(entry?.nickname || "").trim(),
  };
}

// ============================================================================
// 3. Tab, HUD & Navigation Logic
// ============================================================================
async function ensureTargetTab(tabId) {
  if (tabId != null) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && tab.id != null) return tab.id;
    } catch {
      // Target tab was closed; fall through and create a replacement tab
    }
  }

  const created = await chrome.tabs.create({
    url: "about:blank",
    active: true,
  });
  return created.id;
}

async function injectHud(tabId) {
  if (tabId == null) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    const url = tab?.url || "";
    if (!/^https?:\/\//i.test(url)) return;

    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["hud.js"],
    });
  } catch {
    // Restricted or closed tab; safely ignore
  }
}

async function navigateToIndex(index, stateOverride = null) {
  const state = stateOverride ?? (await getState());
  if (!state.urls.length) return state;

  const safeIndex =
    ((index % state.urls.length) + state.urls.length) % state.urls.length;
  const entry = normalizeEntry(state.urls[safeIndex]);
  const tabId = await ensureTargetTab(state.targetTabId);

  markProgrammaticNav(tabId);
  await chrome.tabs.update(tabId, { url: entry.url, active: true });

  // Kick off injection without blocking navigation; tabs.onUpdated also injects on load complete
  void injectHud(tabId);

  const updated = { ...state, currentIndex: safeIndex, targetTabId: tabId };
  await setState({ currentIndex: safeIndex, targetTabId: tabId });
  return updated;
}

async function stepBackFromHistory(tabId) {
  const state = await getState();
  if (!state.isPlaying || !state.urls.length) return state;
  if (state.targetTabId != null && tabId !== state.targetTabId) return state;

  const prevIndex = state.currentIndex > 0 ? state.currentIndex - 1 : 0;
  return navigateToIndex(prevIndex, state);
}

async function advanceNext() {
  const state = await getState();
  if (!state.urls.length) return state;
  return navigateToIndex(state.currentIndex + 1, state);
}

// ============================================================================
// 4. Alarms & Session Lifecycle
// ============================================================================
async function syncAlarm(state) {
  await chrome.alarms.clear("cycle-next");
  if (state.isPlaying && state.intervalMinutes > 0 && state.urls.length > 0) {
    await chrome.alarms.create("cycle-next", {
      delayInMinutes: state.intervalMinutes,
      periodInMinutes: state.intervalMinutes,
    });
  }
}

async function endGame({ closeTab = false, completedLastUrl = false } = {}) {
  const state = await getState();
  await chrome.alarms.clear("cycle-next");

  if (closeTab && state.targetTabId != null) {
    try {
      await chrome.tabs.remove(state.targetTabId);
    } catch {
      // Tab already closed
    }
  }

  // Record latest and best timed-mode durations only when finishing on the final URL
  let lastTimeMs = state.lastTimeMs ?? null;
  let bestTimeMs = state.bestTimeMs ?? null;

  if (
    state.timedMode &&
    completedLastUrl &&
    typeof state.runStartTime === "number"
  ) {
    const elapsed = Math.max(0, Date.now() - state.runStartTime);
    lastTimeMs = elapsed;
    bestTimeMs =
      typeof bestTimeMs === "number" ? Math.min(bestTimeMs, elapsed) : elapsed;
  }

  const streak = await incrementDailyStreak(state);
  const showCompletionModal = Boolean(completedLastUrl);

  const resetPatch = {
    isPlaying: false,
    currentIndex: 0,
    targetTabId: null,
    runStartTime: null,
    lastTimeMs,
    bestTimeMs,
    streakCount: streak.streakCount,
    lastStreakDate: streak.lastStreakDate,
    showCompletionModal,
  };

  await setState(resetPatch);

  return {
    ...state,
    ...resetPatch,
  };
}

// ============================================================================
// 5. Chrome Event Listeners
// ============================================================================

// Detect manual browser Back/Forward actions on the active cycle tab
if (chrome.webNavigation?.onCommitted) {
  chrome.webNavigation.onCommitted.addListener(async (details) => {
    if (details.frameId !== 0) return;

    const qualifiers = details.transitionQualifiers || [];
    if (!qualifiers.includes("forward_back")) return;

    if (programmaticNavTabs.has(details.tabId)) {
      programmaticNavTabs.delete(details.tabId);
      return;
    }

    await stepBackFromHistory(details.tabId);
  });
}

// Re-inject HUD after full page load while playing
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  const state = await getState();
  if (
    state.isPlaying &&
    tabId === state.targetTabId &&
    /^https?:\/\//i.test(tab.url || "")
  ) {
    await injectHud(tabId);
  }
});

// Merge default state keys on install/update without clobbering saved values
chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(null);
  await chrome.storage.local.set({ ...DEFAULT_STATE, ...current });
});

// Keyboard shortcuts
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "next-site") {
    await advanceNext();
  } else if (command === "end-game") {
    await endGame({ closeTab: false });
  }
});

// Auto-advance timer alarm
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "cycle-next") {
    const state = await getState();
    if (state.isPlaying) {
      await advanceNext();
    }
  }
});

// Message router for popup and HUD
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    const state = await getState();

    try {
      switch (message?.type) {
        case "GET_STATE":
          sendResponse(state);
          break;

        case "GET_STREAK":
          sendResponse({
            streakCount: state.streakCount ?? 0,
            lastStreakDate: state.lastStreakDate ?? null,
          });
          break;

        case "SAVE_URLS": {
          const urls = Array.isArray(message.urls)
            ? message.urls.map(normalizeEntry).filter((item) => item.url)
            : state.urls;
          const currentIndex = urls.length
            ? Math.min(state.currentIndex, urls.length - 1)
            : 0;
          const nextState = { ...state, urls, currentIndex };
          await setState({ urls, currentIndex });
          await syncAlarm(nextState);
          sendResponse(nextState);
          break;
        }

        case "SET_TIMED_MODE": {
          const timedMode = Boolean(message.timedMode);
          const runStartTime =
            timedMode && state.isPlaying ? (state.runStartTime ?? Date.now()) : null;
          await setState({ timedMode, runStartTime });
          sendResponse({ ...state, timedMode, runStartTime });
          break;
        }

        case "PLAY": {
          if (!state.urls.length || isStartingRun) {
            sendResponse(state);
            return;
          }

          isStartingRun = true;
          try {
            let targetTabId = state.targetTabId;
            if (targetTabId == null) {
              const [activeTab] = await chrome.tabs.query({
                active: true,
                currentWindow: true,
              });
              targetTabId = activeTab?.id ?? null;
            }

            const safeIndex =
              ((state.currentIndex % state.urls.length) + state.urls.length) %
              state.urls.length;
            const entry = normalizeEntry(state.urls[safeIndex]);
            const resolvedTabId = await ensureTargetTab(targetTabId);
            const runStartTime = state.timedMode ? Date.now() : null;

            const playingState = {
              ...state,
              isPlaying: true,
              currentIndex: safeIndex,
              targetTabId: resolvedTabId,
              runStartTime,
            };

            // Single storage write with final tabId, currentIndex, and runStartTime
            await setState({
              isPlaying: true,
              currentIndex: safeIndex,
              targetTabId: resolvedTabId,
              runStartTime,
            });

            markProgrammaticNav(resolvedTabId);
            await chrome.tabs.update(resolvedTabId, { url: entry.url, active: true });
            void injectHud(resolvedTabId);
            await syncAlarm(playingState);

            sendResponse(playingState);
            chrome.runtime.sendMessage({ type: "CLOSE_POPUP" }).catch(() => {
              // Popup may already be closed
            });
          } finally {
            isStartingRun = false;
          }
          break;
        }

        case "PAUSE": {
          const pausedState = { ...state, isPlaying: false };
          await setState({ isPlaying: false });
          await syncAlarm(pausedState);
          sendResponse(pausedState);
          break;
        }

        case "NEXT": {
          const navigated = await advanceNext();
          sendResponse(navigated);
          break;
        }

        case "SET_INTERVAL": {
          const intervalMinutes = Math.max(
            0,
            Number(message.intervalMinutes) || 0,
          );
          const updated = { ...state, intervalMinutes };
          await setState({ intervalMinutes });
          await syncAlarm(updated);
          sendResponse(updated);
          break;
        }

        case "OPEN_POPUP": {
          if (chrome.action?.openPopup) {
            try {
              await chrome.action.openPopup();
            } catch (err) {
              console.warn("Could not open popup automatically:", err);
            }
          }
          sendResponse({ ok: true });
          break;
        }

        case "CLEAR_COMPLETION_MODAL": {
          await setState({ showCompletionModal: false });
          sendResponse({ ...state, showCompletionModal: false });
          break;
        }

        case "END": {
          const endedState = await endGame({
            closeTab: Boolean(message.closeTab),
            completedLastUrl: Boolean(message.completedLastUrl),
          });
          sendResponse(endedState);
          break;
        }

        default:
          sendResponse(state);
      }
    } catch (err) {
      console.error("Error handling message:", message?.type, err);
      sendResponse(state);
    }
  })();

  return true; // Keep message channel open for async response
});