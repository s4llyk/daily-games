// ============================================================================
// 1. DOM Elements & Local State
// ============================================================================
const playBtn = document.getElementById("playBtn");
const endBtn = document.getElementById("endBtn");
const addForm = document.getElementById("addForm");
const urlInput = document.getElementById("urlInput");
const urlList = document.getElementById("urlList");

const streakDisplay = document.getElementById("streakDisplay");
const timedModeToggle = document.getElementById("timedModeToggle");
const lastTimeDisplay = document.getElementById("lastTimeDisplay");
const bestTimeDisplay = document.getElementById("bestTimeDisplay");

const infoBtn = document.getElementById("infoBtn");
const howToPlayModal = document.getElementById("howToPlayModal");
const closeHowToPlayBtn = document.getElementById("closeHowToPlayBtn");

let currentState = {
  urls: [],
  currentIndex: 0,
  isPlaying: false,
  streakCount: 0,
  lastStreakDate: null,
  timedMode: true,
  lastTimeMs: null,
  bestTimeMs: null,
};
let editingIndex = null;

// ============================================================================
// 2. Formatting & Validation Helpers
// ============================================================================
function normalizeEntry(entry) {
  if (typeof entry === "string") {
    return { url: entry, nickname: "" };
  }
  return {
    url: String(entry?.url || ""),
    nickname: String(entry?.nickname || "").trim(),
  };
}

function normalizeHttpUrl(rawInput) {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatTime(ms) {
  if (typeof ms !== "number" || Number.isNaN(ms) || ms < 0) return "--:--.-";
  const totalTenths = Math.floor(ms / 100);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

const completionModal = document.getElementById("completionModal");
const closeCompletionBtn = document.getElementById("closeCompletionBtn");

async function closeCompletionModal() {
  completionModal?.classList.add("hidden");
  if (currentState.showCompletionModal) {
    currentState = { ...currentState, showCompletionModal: false };
    await chrome.runtime.sendMessage({ type: "CLEAR_COMPLETION_MODAL" });
  }
}

closeCompletionBtn?.addEventListener("click", closeCompletionModal);

completionModal?.addEventListener("click", async (e) => {
  if (e.target === completionModal) {
    await closeCompletionModal();
  }
});

document.addEventListener("keydown", async (e) => {
  if (
    e.key === "Escape" &&
    completionModal &&
    !completionModal.classList.contains("hidden")
  ) {
    await closeCompletionModal();
  }
});

// ============================================================================
// 3. Rendering Functions
// ============================================================================
function renderUrlList() {
  if (!urlList) return;
  urlList.innerHTML = "";

  const entries = (currentState.urls || []).map(normalizeEntry);

  entries.forEach((item, idx) => {
    const li = document.createElement("li");
    if (idx === currentState.currentIndex) li.classList.add("active");

    // Inline nickname editor for the active editing row
    if (editingIndex === idx) {
      const nickInput = document.createElement("input");
      nickInput.type = "text";
      nickInput.className = "nick-input";
      nickInput.value = item.nickname;
      nickInput.placeholder = "Add nickname...";
      nickInput.ariaLabel = `Nickname for ${item.url}`;

      const commitEdit = async () => {
        const updated = entries.map((entry, i) =>
          i === idx ? { ...entry, nickname: nickInput.value.trim() } : entry,
        );
        editingIndex = null;
        await saveUrls(updated);
      };

      nickInput.addEventListener("keydown", async (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          await commitEdit();
        } else if (e.key === "Escape") {
          editingIndex = null;
          renderUrlList();
        }
      });

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "save-nick-btn";
      saveBtn.title = "Save nickname";
      saveBtn.addEventListener("click", commitEdit);

      li.append(nickInput, saveBtn);
      urlList.appendChild(li);
      nickInput.focus();
      nickInput.select();
      return;
    }

    // Standard URL row
    const label = item.nickname ? item.nickname : item.url;
    const span = document.createElement("span");
    span.textContent = `${idx + 1}. ${label}`;
    span.title = item.nickname ? `${item.nickname} — ${item.url}` : item.url;

    const actions = document.createElement("div");
    actions.className = "item-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "edit-nick-btn";
    editBtn.title = "Edit nickname";
    editBtn.addEventListener("click", () => {
      editingIndex = idx;
      renderUrlList();
    });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "remove-btn";
    removeBtn.title = "Remove site";
    removeBtn.addEventListener("click", async () => {
      if (editingIndex === idx) editingIndex = null;
      const nextUrls = entries.filter((_, i) => i !== idx);
      await saveUrls(nextUrls);
    });

    actions.append(editBtn, removeBtn);
    li.append(span, actions);
    urlList.appendChild(li);
  });
}

function renderStreak(state) {
  if (!streakDisplay) return;
  const count = Number(state?.streakCount) || 0;
  streakDisplay.textContent = count === 1 ? "1 Day Streak" : `${count} Day Streak`;
}

function renderTimedStats(state) {
  if (timedModeToggle) {
    timedModeToggle.checked = Boolean(state?.timedMode);
  }
  if (lastTimeDisplay) {
    lastTimeDisplay.textContent = `Last Time: ${formatTime(state?.lastTimeMs)}`;
  }
  if (bestTimeDisplay) {
    bestTimeDisplay.textContent = `Best Record: ${formatTime(state?.bestTimeMs)}`;
  }
}

function renderAll(state = currentState) {
  currentState = { ...currentState, ...state };
  renderUrlList();
  renderStreak(currentState);
  renderTimedStats(currentState);

  if (currentState.showCompletionModal && completionModal) {
    completionModal.classList.remove("hidden");
  }
}

// ============================================================================
// 4. Background State Actions
// ============================================================================
async function saveUrls(nextUrls) {
  const updated = await chrome.runtime.sendMessage({
    type: "SAVE_URLS",
    urls: nextUrls,
  });
  if (updated) renderAll(updated);
}

async function syncStateFromBackground() {
  const latestState = await chrome.runtime.sendMessage({ type: "GET_STATE" });
  if (latestState) renderAll(latestState);
}

// ============================================================================
// 5. Event Listeners
// ============================================================================

// Add new URL and open inline nickname editor
addForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const normalized = normalizeHttpUrl(urlInput.value);
  if (!normalized) {
    urlInput.setCustomValidity("Enter a valid http or https website");
    urlInput.reportValidity();
    return;
  }
  urlInput.setCustomValidity("");

  const entries = (currentState.urls || []).map(normalizeEntry);
  const nextUrls = [...entries, { url: normalized, nickname: "" }];
  editingIndex = nextUrls.length - 1;
  urlInput.value = "";
  await saveUrls(nextUrls);
});

urlInput?.addEventListener("input", () => {
  urlInput.setCustomValidity("");
});

// Play / Pause toggle
playBtn?.addEventListener("click", async () => {
  const type = currentState.isPlaying ? "PAUSE" : "PLAY";
  const updated = await chrome.runtime.sendMessage({ type });
  if (updated) renderAll(updated);
});

// End current cycle and close popup
endBtn?.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "END", closeTab: false });
  window.close();
});

// Timed Play Mode toggle
timedModeToggle?.addEventListener("change", async (e) => {
  const updated = await chrome.runtime.sendMessage({
    type: "SET_TIMED_MODE",
    timedMode: e.target.checked,
  });
  if (updated) renderAll(updated);
});

// How to Play modal open/close
infoBtn?.addEventListener("click", () => {
  howToPlayModal?.classList.remove("hidden");
});

closeHowToPlayBtn?.addEventListener("click", () => {
  howToPlayModal?.classList.add("hidden");
});

howToPlayModal?.addEventListener("click", (e) => {
  if (e.target === howToPlayModal) {
    howToPlayModal.classList.add("hidden");
  }
});

document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    howToPlayModal &&
    !howToPlayModal.classList.contains("hidden")
  ) {
    howToPlayModal.classList.add("hidden");
  }
});

// ============================================================================
// 6. Chrome Runtime & Storage Sync + Initialization
// ============================================================================
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "CLOSE_POPUP") {
    window.close();
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;

  const relevantKeys = [
    "urls",
    "currentIndex",
    "isPlaying",
    "streakCount",
    "lastStreakDate",
    "timedMode",
    "lastTimeMs",
    "bestTimeMs",
  ];

  if (relevantKeys.some((key) => key in changes)) {
    syncStateFromBackground();
  }
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", syncStateFromBackground);
} else {
  syncStateFromBackground();
}