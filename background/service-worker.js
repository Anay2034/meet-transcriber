// background/service-worker.js
// =============================================================================
// The durable engine. MV3 service workers are EPHEMERAL — Chrome kills them
// after ~30s idle — so we never keep transcript state in memory. Every incoming
// line is written to IndexedDB immediately. On meeting end we assemble the
// Markdown + metadata and save it via chrome.downloads.
// =============================================================================

import { DB } from "../lib/db.js";

// ---------- message handling ------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case "MEETING_STARTED":
        await DB.patchSession(msg.sessionId, {
          sessionId: msg.sessionId,
          meetCode: msg.meetCode,
          startedAt: msg.startedAt,
          url: msg.url,
          status: "recording",
          tabId: sender.tab?.id ?? null
        });
        await pingBadge(true);
        break;

      case "LINE":
        // Upsert by (sessionId, lineId). Provisional and final share the id,
        // so this collapses progressive revisions to one stored record.
        await DB.putLine({
          sessionId: msg.sessionId,
          lineId: msg.lineId,
          speaker: msg.speaker,
          text: msg.text,
          ts: msg.ts,
          finalized: !!msg.finalized
        });
        break;

      case "MEETING_ENDED":
        await DB.patchSession(msg.sessionId, { endedAt: msg.endedAt, status: "saving" });
        await finalizeAndSave(msg.sessionId, msg.reason);
        await pingBadge(false);
        break;

      case "SELECTORS_SUSPECT":
        // Early warning that Meet's DOM may have changed. Surface it loudly.
        await DB.patchSession(msg.sessionId, { selectorsSuspect: true });
        chrome.notifications?.create?.({
          type: "basic",
          iconUrl: "../icons/icon48.png",
          title: "Meet Transcriber",
          message: "Captions look on but nothing is being captured. The DOM selectors may need updating."
        });
        break;

      // Popup queries:
      case "LIST_SESSIONS":
        sendResponse(await DB.listSessions());
        return;
      case "RESAVE":
        await finalizeAndSave(msg.sessionId, "manual-resave");
        sendResponse({ ok: true });
        return;
      case "SUMMARIZE":
        sendResponse(await summarizeSession(msg.sessionId));
        return;
      case "DELETE_SESSION":
        await DB.deleteSession(msg.sessionId);
        sendResponse({ ok: true });
        return;
    }
  })();
  return true; // keep the channel open for async sendResponse
});

// ---------- watchdog: save abandoned sessions -------------------------------
// If a tab crashes, the MEETING_ENDED message never arrives. An alarm sweeps
// for sessions still "recording" whose last line is old, and saves them.

chrome.alarms.create("sweep", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== "sweep") return;
  const sessions = await DB.listSessions();
  for (const s of sessions) {
    if (s.status !== "recording") continue;
    const lines = await DB.getLines(s.sessionId);
    const last = lines.reduce((m, l) => Math.max(m, l.ts || 0), s.startedAt || 0);
    if (Date.now() - last > 5 * 60 * 1000) {
      await DB.patchSession(s.sessionId, { endedAt: last, status: "saving" });
      await finalizeAndSave(s.sessionId, "watchdog-timeout");
    }
  }
});

// ---------- assemble + save -------------------------------------------------

function fmtClock(ms) {
  const d = new Date(ms);
  return d.toLocaleString("en-IN", { hour12: false });
}
function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}
function safe(str) {
  return (str || "").replace(/[^\w-]+/g, "_").slice(0, 40);
}

async function buildTranscript(sessionId) {
  const session = await DB.getSession(sessionId);
  if (!session) return null;
  const lines = (await DB.getLines(sessionId)).filter((l) => l.text && l.text.trim());

  const startedAt = session.startedAt || (lines[0]?.ts ?? Date.now());
  const endedAt = session.endedAt || (lines.at(-1)?.ts ?? startedAt);
  const speakers = [...new Set(lines.map((l) => l.speaker).filter(Boolean))];

  const meta = {
    meetCode: session.meetCode || "unknown",
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    lineCount: lines.length,
    speakers,
    url: session.url || ""
  };

  const title = `${new Date(startedAt).toISOString().slice(0, 10)} — ${meta.meetCode}`;
  const front = [
    "---",
    `meeting: ${meta.meetCode}`,
    `date: ${new Date(startedAt).toISOString().slice(0, 10)}`,
    `start: ${fmtClock(startedAt)}`,
    `end: ${fmtClock(endedAt)}`,
    `duration: ${fmtDuration(meta.durationMs)}`,
    `participants: ${speakers.join(", ")}`,
    `lines: ${meta.lineCount}`,
    `source_url: ${meta.url}`,
    "---",
    ""
  ].join("\n");

  const body = lines
    .map((l) => {
      const t = new Date(l.ts).toLocaleTimeString("en-IN", { hour12: false });
      return `**${l.speaker}** _[${t}]_: ${l.text.trim()}`;
    })
    .join("\n\n");

  const md = `${front}# Meeting transcript — ${title}\n\n${body}\n`;
  const filename = `meet-transcripts/${new Date(startedAt).toISOString().slice(0, 10)}--${safe(meta.meetCode)}.md`;
  return { md, filename, meta, session };
}

async function finalizeAndSave(sessionId, reason) {
  const built = await buildTranscript(sessionId);
  if (!built || built.meta.lineCount === 0) {
    await DB.patchSession(sessionId, { status: "empty" });
    return;
  }
  const dataUrl = "data:text/markdown;charset=utf-8," + encodeURIComponent(built.md);
  try {
    await chrome.downloads.download({
      url: dataUrl,
      filename: built.filename,
      conflictAction: "uniquify",
      saveAs: false
    });
    await DB.patchSession(sessionId, {
      status: "saved",
      savedFilename: built.filename,
      savedAt: Date.now(),
      savedReason: reason,
      ...built.meta
    });
  } catch (e) {
    await DB.patchSession(sessionId, { status: "save-failed", error: String(e) });
  }
}

// ---------- optional: LLM summary (uses your own API key) -------------------

async function summarizeSession(sessionId) {
  const { anthropicKey } = await chrome.storage.local.get("anthropicKey");
  if (!anthropicKey) return { ok: false, error: "No API key set. Add one in Options." };

  const built = await buildTranscript(sessionId);
  if (!built) return { ok: false, error: "Session not found." };

  const prompt =
    "Summarize this meeting transcript. Output three sections in Markdown: " +
    "## Summary (3-5 sentences), ## Decisions (bullets), ## Action items " +
    "(bullets as 'owner — task'). Keep speaker names. Transcript:\n\n" + built.md;

  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": anthropicKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 1500,
        messages: [{ role: "user", content: prompt }]
      })
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data?.error?.message || `HTTP ${res.status}` };

    const summary = (data.content || []).map((c) => c.text || "").join("\n").trim();
    const fname = built.filename.replace(/\.md$/, "--summary.md");
    const url = "data:text/markdown;charset=utf-8," + encodeURIComponent(summary);
    await chrome.downloads.download({ url, filename: fname, conflictAction: "uniquify", saveAs: false });
    return { ok: true, summary, filename: fname };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// ---------- badge -----------------------------------------------------------

async function pingBadge(recording) {
  try {
    await chrome.action.setBadgeText({ text: recording ? "REC" : "" });
    await chrome.action.setBadgeBackgroundColor({ color: "#c0392b" });
  } catch {}
}
