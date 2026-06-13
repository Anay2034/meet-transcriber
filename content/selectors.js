// selectors.js
// =============================================================================
// THE ONLY FILE THAT KNOWS GOOGLE MEET'S DOM.
//
// Meet uses obfuscated, auto-generated class names (e.g. ".iOzk7") that change
// every few weeks. We avoid class names wherever possible and lean on stable
// signals: aria-labels, roles, and structural relationships.
//
// WHEN CAPTIONS STOP BEING CAPTURED: this is almost always the file to fix.
// Open a Meet call with captions on, inspect the caption area, and update the
// finders below. Nothing else in the extension needs to change.
// =============================================================================

const MeetSelectors = {
  // Localized button labels for the captions (CC) toggle. Add your team's
  // languages here. Matched case-insensitively as a substring of aria-label.
  captionButtonLabels: [
    "captions",        // English: "Turn on captions" / "Turn off captions"
    "subtitles",
    "कैप्शन",          // Hindi
    "उपशीर्षक"
  ],

  // The leave-call button — used as a reliable "we are in the call" signal,
  // since the URL alone also matches the lobby/green room.
  leaveButtonLabels: ["leave call", "कॉल छोड़ें", "end call"],

  // ---------------------------------------------------------------------------
  // Find the captions container. Meet renders captions inside a region. We try
  // a few strategies in order and return the first hit.
  // ---------------------------------------------------------------------------
  findCaptionRegion() {
    // Strategy 1: an aria-labelled region mentioning captions.
    const byAria = document.querySelector(
      'div[role="region"][aria-label*="aption" i], div[aria-label*="aption" i]'
    );
    if (byAria) return byAria;

    // Strategy 2: Meet historically tags the caption wrapper with this attr.
    const byJsname = document.querySelector('div[jsname="dsyhDe"], div[jscontroller][data-use-drag-behavior]');
    if (byJsname && byJsname.querySelector("img")) return byJsname;

    return null;
  },

  // ---------------------------------------------------------------------------
  // Within the region, each spoken contribution is one "block": an avatar
  // image, a speaker-name element, and a text element. We return blocks as an
  // array of { node, speaker, text }.
  //
  // Structural heuristic (robust to class churn): a caption block is a element
  // that contains BOTH an <img> (avatar) and a text-bearing descendant. The
  // speaker name sits next to the avatar; the caption text is the longest text
  // node that is not the speaker name.
  // ---------------------------------------------------------------------------
  extractBlocks(region) {
    if (!region) return [];
    const blocks = [];

    // Caption blocks are direct-ish children that carry an avatar image.
    const candidates = region.querySelectorAll("div");
    const seen = new Set();

    for (const el of candidates) {
      const img = el.querySelector(":scope > img, :scope > div > img");
      if (!img) continue;

      // Avoid double-counting nested wrappers: take the outermost block per img.
      if (seen.has(img)) continue;
      seen.add(img);

      // Speaker name: prefer img alt, else the first short span/div near the img.
      let speaker = (img.getAttribute("alt") || "").trim();
      if (!speaker) {
        const nameEl = el.querySelector("span, div");
        speaker = (nameEl?.textContent || "").trim();
      }

      // Caption text: the longest text within the block that isn't the name.
      let text = "";
      const textEls = el.querySelectorAll("span, div");
      for (const t of textEls) {
        const txt = (t.textContent || "").trim();
        if (txt && txt !== speaker && txt.length > text.length) text = txt;
      }

      if (text) blocks.push({ node: el, speaker: speaker || "Unknown", text });
    }

    return blocks;
  },

  isCaptionsOn(region) {
    return !!region && this.extractBlocks(region).length >= 0 && this._captionsButtonPressed();
  },

  _captionsButtonPressed() {
    const btn = this.findCaptionButton();
    if (!btn) return false;
    return btn.getAttribute("aria-pressed") === "true";
  },

  findCaptionButton() {
    const buttons = document.querySelectorAll("button[aria-label], [role='button'][aria-label]");
    for (const b of buttons) {
      const label = (b.getAttribute("aria-label") || "").toLowerCase();
      if (this.captionButtonLabels.some((l) => label.includes(l.toLowerCase()))) return b;
    }
    return null;
  },

  isInCall() {
    const buttons = document.querySelectorAll("button[aria-label], [role='button'][aria-label]");
    for (const b of buttons) {
      const label = (b.getAttribute("aria-label") || "").toLowerCase();
      if (this.leaveButtonLabels.some((l) => label.includes(l.toLowerCase()))) return true;
    }
    return false;
  },

  meetCodeFromUrl() {
    const m = location.pathname.match(/([a-z]{3}-[a-z]{4}-[a-z]{3})/i);
    return m ? m[1] : "unknown";
  }
};

// Expose to the other content script (they share the page's window scope).
window.__MeetSelectors = MeetSelectors;
