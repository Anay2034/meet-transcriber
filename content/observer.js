// observer.js
// =============================================================================
// Runs in the Meet tab. Detects the call, auto-enables captions, observes the
// caption DOM, merges Meet's progressive caption revisions (upsert, never
// append), and streams finalized + provisional lines to the service worker.
//
// State lives in memory here (the page context survives as long as the tab is
// open). Durable storage is the service worker's job — we just send messages.
// =============================================================================

const SEL = window.__MeetSelectors;

let sessionId = null;
let inCall = false;
let region = null;
let observer = null;
let flushTimer = null;
let captionWatchdog = null;

// Map<DOMNode, { lineId, speaker, text, firstSeen, finalized }>
const live = new Map();
let lineCounter = 0;
let lastNonEmptyAt = 0; // for the "no captions appearing" watchdog

const DEBOUNCE_MS = 250;
const FLUSH_MS = 20000;       // provisional flush cadence (crash safety)
const WATCHDOG_MS = 60000;    // warn if captions on but nothing captured

// ---------- messaging -------------------------------------------------------

function send(msg) {
  try {
    chrome.runtime.sendMessage({ ...msg, sessionId });
  } catch (e) {
    // Service worker may be asleep; it will be woken by the message. If the
    // extension context was invalidated (reloaded), we silently stop.
  }
}

function emitLine(entry, finalized) {
  send({
    type: "LINE",
    lineId: entry.lineId,
    speaker: entry.speaker,
    text: entry.text,
    ts: entry.firstSeen,
    finalized
  });
}

// ---------- capture core ----------------------------------------------------

let debounceHandle = null;
function onMutations() {
  clearTimeout(debounceHandle);
  debounceHandle = setTimeout(scan, DEBOUNCE_MS);
}

function scan() {
  if (!region || !region.isConnected) {
    region = SEL.findCaptionRegion();
    if (!region) return;
  }

  const blocks = SEL.extractBlocks(region);
  if (blocks.length) lastNonEmptyAt = Date.now();

  // Upsert: for every visible block, replace its tracked text (never append).
  for (const { node, speaker, text } of blocks) {
    let entry = live.get(node);
    if (!entry) {
      entry = { lineId: ++lineCounter, speaker, text, firstSeen: Date.now(), finalized: false };
      live.set(node, entry);
    } else {
      entry.speaker = speaker || entry.speaker;
      entry.text = text; // replace — this is the dedup of progressive revisions
    }
  }

  // Finalize: any tracked node that left the DOM is a completed line.
  for (const [node, entry] of live) {
    if (!node.isConnected && !entry.finalized) {
      entry.finalized = true;
      emitLine(entry, true);
      live.delete(node);
    }
  }
}

function flushProvisional() {
  for (const entry of live.values()) {
    if (!entry.finalized) emitLine(entry, false);
  }
}

// Flush everything still mounted as final — used when leaving the call.
function finalizeAll() {
  for (const [node, entry] of live) {
    if (!entry.finalized) {
      entry.finalized = true;
      emitLine(entry, true);
    }
    live.delete(node);
  }
}

// ---------- captions on/off management --------------------------------------

function ensureCaptionsOn() {
  const btn = SEL.findCaptionButton();
  if (!btn) return;
  if (btn.getAttribute("aria-pressed") !== "true") {
    btn.click();
  }
}

function startCaptionWatchdog() {
  clearInterval(captionWatchdog);
  captionWatchdog = setInterval(() => {
    ensureCaptionsOn(); // re-enable if a user turned them off
    // If captions appear on but we've captured nothing for a while, the DOM
    // selectors have probably drifted. Tell the worker so it can alert.
    const quietFor = Date.now() - (lastNonEmptyAt || Date.now());
    const pressed = SEL.findCaptionButton()?.getAttribute("aria-pressed") === "true";
    if (pressed && lastNonEmptyAt && quietFor > WATCHDOG_MS) {
      send({ type: "SELECTORS_SUSPECT", meetCode: SEL.meetCodeFromUrl() });
      lastNonEmptyAt = Date.now(); // throttle further alerts
    }
  }, 30000);
}

// ---------- session lifecycle -----------------------------------------------

function startSession() {
  if (inCall) return;
  inCall = true;
  sessionId = `${SEL.meetCodeFromUrl()}-${Date.now()}`;
  live.clear();
  lineCounter = 0;
  lastNonEmptyAt = 0;

  send({ type: "MEETING_STARTED", meetCode: SEL.meetCodeFromUrl(), startedAt: Date.now(), url: location.href });

  ensureCaptionsOn();
  startCaptionWatchdog();

  region = SEL.findCaptionRegion();
  observer = new MutationObserver(onMutations);
  // Observe the whole call container; the region may not exist until captions
  // are first rendered, so we watch document.body and re-locate inside scan().
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  flushTimer = setInterval(flushProvisional, FLUSH_MS);
}

function endSession(reason) {
  if (!inCall) return;
  inCall = false;
  finalizeAll();
  send({ type: "MEETING_ENDED", endedAt: Date.now(), reason });

  observer?.disconnect();
  clearInterval(flushTimer);
  clearInterval(captionWatchdog);
  observer = null;
  region = null;
}

// Poll for entering/leaving the call (URL changes and UI both unreliable alone).
setInterval(() => {
  const nowInCall = SEL.isInCall();
  if (nowInCall && !inCall) startSession();
  if (!nowInCall && inCall) endSession("left-call-ui");
}, 2000);

// Last-chance flush if the tab is closed or navigated away mid-call.
window.addEventListener("beforeunload", () => {
  if (inCall) endSession("tab-closed");
});

// Popup can ask the content script for a quick liveness/status snapshot.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "GET_TAB_STATUS") {
    sendResponse({
      inCall,
      sessionId,
      pendingLines: live.size,
      captionsPressed: SEL.findCaptionButton()?.getAttribute("aria-pressed") === "true"
    });
  }
  return true;
});
