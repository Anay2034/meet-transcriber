// options/options.js
const keyEl = document.getElementById("key");
const okEl = document.getElementById("ok");

chrome.storage.local.get("anthropicKey").then(({ anthropicKey }) => {
  if (anthropicKey) keyEl.value = anthropicKey;
});

document.getElementById("save").onclick = async () => {
  await chrome.storage.local.set({ anthropicKey: keyEl.value.trim() });
  okEl.textContent = "Saved";
  setTimeout(() => (okEl.textContent = ""), 1500);
};
