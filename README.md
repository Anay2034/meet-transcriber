# Meet Transcriber

A small Chrome extension that captures Google Meet **captions** (with speaker
names), dedupes Meet's progressive caption revisions, and saves a Markdown
transcript with metadata to your Downloads folder when the meeting ends. Built
for a small team to keep a searchable reference of its own meetings — no SaaS,
no servers required.

## What it does

- Runs automatically on `meet.google.com` tabs.
- Auto-enables captions (CC) when a call starts, and re-checks every 30s.
- Watches the caption DOM, merges progressive revisions (upsert, never append),
  and keeps Google's per-speaker attribution. Hindi/English/Hinglish come
  through exactly as Meet renders them.
- Buffers every line to IndexedDB immediately (survives a service-worker restart
  or browser crash).
- On meeting end (or via a 5-min inactivity watchdog) writes
  `meet-transcripts/YYYY-MM-DD--<meet-code>.md` to Downloads.
- Optional one-click **Summarize** (Summary / Decisions / Action items) using
  your own Anthropic API key.

## What it does NOT do

- It cannot capture anything if captions are off — captions are the source.
- Transcript accuracy is capped at Meet's speech recognition. Names, jargon, and
  cross-talk can be messy.
- It only works in the Chrome tab you're in. Phone or meeting-room joins aren't
  captured.

## Install (each teammate, one time)

1. Clone this repo, or download and unzip it somewhere permanent.
2. Open `chrome://extensions`.
3. Toggle **Developer mode** (top right).
4. Click **Load unpacked** and select the `meet-transcriber/` folder.
5. Pin the extension so you can see the status badge.

To update later: `git pull` (or replace the folder), then click the reload icon
on the extension card.

## Share transcripts with the team (no backend)

Transcripts land in `Downloads/meet-transcripts/`. To make them a shared,
searchable archive:

- Install **Google Drive for desktop** and either
  - set Chrome's download location (Settings → Downloads) to a Drive-synced
    folder, or
  - sync the `Downloads/meet-transcripts` folder to a shared Drive folder.
- Google Drive indexes the Markdown contents, so the whole team can search
  "what did we decide about X" right in Drive.

If several teammates record the same call, you'll get one file each
(`uniquify` avoids overwrites). Either keep them all, or agree that only the
organizer leaves the extension running.

## Optional: summaries

Open the extension's **Options** page and paste an Anthropic API key. The
**Summarize** button in the popup then writes a `--summary.md` next to the
transcript. The key is stored locally (`chrome.storage.local`) and is only sent
to `api.anthropic.com`. Leave it blank to skip summaries entirely.

## Consent

Even within a team, keep capture visible: the popup shows a red **REC** badge
while recording. Tell participants — especially external guests — that the
meeting is being transcribed. Check your local rules before recording calls.

## Maintenance — when it stops capturing

Meet's HTML changes every few weeks and can break the capture. Symptoms: the
popup says "Recording" but the line count stays at 0, or you get a desktop
notification that selectors look broken.

**Fix:** edit `content/selectors.js` only — it's the single file that knows
Meet's DOM. Open a call with captions on, inspect the caption area, and update
`findCaptionRegion` / `extractBlocks` / `findCaptionButton`. Bump the version in
`manifest.json` and have everyone reload.

## File map

```
manifest.json              Permissions + wiring (intentionally minimal)
content/selectors.js       ALL Meet DOM knowledge — patch here when it breaks
content/observer.js        Observer, upsert/dedup, finalize, auto-enable CC
background/service-worker.js  IndexedDB persistence, metadata, Markdown save, summarize
lib/db.js                  IndexedDB wrapper
popup/                     Live status, recent meetings, actions
options/                   Optional API key for summaries
```
