// popup/popup.js

function fmtDur(ms) {
  const s = Math.round((ms || 0) / 1000);
  const m = Math.floor(s / 60), sec = s % 60;
  return `${m}m ${String(sec).padStart(2, "0")}s`;
}
function fmtDate(ms) {
  return ms ? new Date(ms).toLocaleString("en-IN", { hour12: false }) : "—";
}

async function activeMeetTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && /^https:\/\/meet\.google\.com\//.test(tab.url || "")) return tab;
  return null;
}

async function refreshStatus() {
  const big = document.getElementById("statusBig");
  const sub = document.getElementById("statusSub");
  const dot = document.getElementById("dot");

  const tab = await activeMeetTab();
  if (!tab) {
    big.textContent = "Not in a call";
    sub.textContent = "Open a Google Meet tab to start capturing.";
    dot.classList.remove("on");
    return;
  }

  chrome.tabs.sendMessage(tab.id, { type: "GET_TAB_STATUS" }, (resp) => {
    if (chrome.runtime.lastError || !resp) {
      big.textContent = "On a Meet page";
      sub.textContent = "Waiting for the call to start.";
      dot.classList.remove("on");
      return;
    }
    if (resp.inCall) {
      dot.classList.add("on");
      big.textContent = "Recording captions";
      sub.innerHTML = resp.captionsPressed
        ? `Captions on · ${resp.pendingLines} line(s) in buffer`
        : `<span class="warn">Captions are OFF — turn on CC to capture.</span>`;
    } else {
      dot.classList.remove("on");
      big.textContent = "On a Meet page";
      sub.textContent = "Waiting for the call to start.";
    }
  });
}

function actionBtn(label, cls, fn) {
  const b = document.createElement("button");
  b.textContent = label;
  if (cls) b.className = cls;
  b.onclick = fn;
  return b;
}

async function refreshList() {
  const list = document.getElementById("list");
  const sessions = await chrome.runtime.sendMessage({ type: "LIST_SESSIONS" });
  list.innerHTML = "";
  if (!sessions || !sessions.length) {
    list.innerHTML = `<div class="empty">No meetings recorded yet.</div>`;
    return;
  }
  for (const s of sessions.slice(0, 12)) {
    const div = document.createElement("div");
    div.className = "item";
    const statusText = {
      recording: "recording…", saving: "saving…", saved: "saved",
      empty: "no captions captured", "save-failed": "save failed"
    }[s.status] || s.status;

    div.innerHTML =
      `<div class="name">${s.meetCode || "unknown"}</div>` +
      `<div class="meta">${fmtDate(s.startedAt)} · ${fmtDur((s.endedAt || Date.now()) - (s.startedAt || 0))} · ${s.lineCount ?? 0} lines · ${statusText}</div>`;

    const acts = document.createElement("div");
    acts.className = "actions";
    acts.appendChild(actionBtn("Save again", "", async () => {
      await chrome.runtime.sendMessage({ type: "RESAVE", sessionId: s.sessionId });
      refreshList();
    }));
    acts.appendChild(actionBtn("Summarize", "primary", async (e) => {
      e.target.textContent = "…";
      const r = await chrome.runtime.sendMessage({ type: "SUMMARIZE", sessionId: s.sessionId });
      e.target.textContent = r?.ok ? "Done" : "Failed";
      if (!r?.ok) alert(r?.error || "Summarize failed.");
    }));
    acts.appendChild(actionBtn("Delete", "", async () => {
      if (!confirm("Delete this meeting from local buffer?")) return;
      await chrome.runtime.sendMessage({ type: "DELETE_SESSION", sessionId: s.sessionId });
      refreshList();
    }));
    div.appendChild(acts);
    list.appendChild(div);
  }
}

document.getElementById("opts").onclick = (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
};

refreshStatus();
refreshList();
setInterval(refreshStatus, 2000);
