# Mozilla Add-ons (AMO) Submission Guide

This document provides the exact steps, artifacts, listing text, and reviewer notes for submitting **YouTube MPRIS Fix** as a **Listed** Firefox extension on [Mozilla Add-ons (AMO) Developer Hub](https://addons.mozilla.org/developers/addon/submit/distribution).

## 1. Artifacts to Upload

Download both release files from the matching GitHub Release (e.g., `https://github.com/pjrd15/youtube-mpris-fix/releases/tag/v1.0.0`), or generate them locally:

```bash
npm run pack
npm run pack:source
```

- **Add-on package (Step 2 — Upload Version):** `youtube-mpris-fix-1.0.0.xpi`
- **Source code archive (when AMO asks *"Do You Need to Submit Source Code?"* → select *Yes*):** `youtube-mpris-fix-1.0.0-source.zip`

## 2. AMO Submission Form Fields

- **Distribution:** `On this site` (Listed)
- **Compatibility:** Firefox Desktop `140.0+` (set automatically from `manifest.json`)
- **Add-on Name:** `YouTube MPRIS Fix`
- **Summary (<= 250 chars):**
  > Fixes YouTube and YouTube Music MediaSession to Linux MPRIS metadata, artwork, position, and playback controls in Firefox — zero micro-seeking, zero background scripts, zero data collection.
- **Categories:** `Other` / `Appearance` (or `Photos, Music & Videos`)
- **Tags:** `youtube`, `youtube-music`, `mpris`, `linux`, `mediasession`, `firefox`
- **License:** `MIT License`
- **Homepage URL:** `https://github.com/pjrd15/youtube-mpris-fix`
- **Support Site:** `https://github.com/pjrd15/youtube-mpris-fix/issues`
- **Privacy Policy URL:** `https://github.com/pjrd15/youtube-mpris-fix/blob/main/PRIVACY.md`
- **Data Collection Declaration:** Automatically detected from `manifest.json` (`"required": ["none"]`).

## 3. Ready-to-Paste Listing Description

```markdown
YouTube MPRIS Fix reliably repairs Firefox's MediaSession → Linux MPRIS bridge on YouTube (`www.youtube.com`), mobile YouTube (`m.youtube.com`), and YouTube Music (`music.youtube.com`).

### What It Fixes
- **Stuck track metadata on playlists & Mixes (`list=RD...`):** Ensures fresh `MediaMetadata` updates on every SPA track change and blocks YouTube's delayed stale overwrites.
- **Missing or low-resolution artwork (`mpris:artUrl`):** Preserves verified native thumbnails, upgrades tiny YouTube Music thumbnails to `544x544` square artwork, and provides guaranteed `i.ytimg.com` fallbacks.
- **Position & duration drift without micro-seeking:** Syncs `playbackState` and clamped `setPositionState` on track load, play, pause, seek, and playback-rate changes — never mutating `video.currentTime = video.currentTime`.
- **Livestreams & ads:** Gracefully clears position state on active livestreams (preventing `TypeError` and bogus durations) and preserves real track metadata during ad playback.
- **Reliable MPRIS controls without double-skips:** Supports `play`, `pause`, `nexttrack`, `previoustrack`, `seekto`, `seekforward`, and `seekbackward` while preserving YouTube's own handlers.

### Privacy & Minimal Permissions
- Zero data collection (`data_collection_permissions.required: ["none"]`).
- Zero network calls, zero background scripts, zero storage, zero popup/options UI.
- Content script runs strictly on `www.youtube.com`, `m.youtube.com`, and `music.youtube.com` (excluding `/embed/*`).
```

## 4. Ready-to-Paste "Notes to Reviewers"

```text
Architecture & Security Overview:
- Manifest V3 extension with a single content script (`dist/content.js`) injected in `"world": "MAIN"` at `document_start` strictly on `www.youtube.com`, `m.youtube.com`, and `music.youtube.com` (with `/embed/*` excluded).
- No background script, no extra permissions, no network calls (`fetch`/`XHR`/`WebSocket`/`sendBeacon`), no `eval`/`new Function`, no storage, and zero data collection (`data_collection_permissions.required: ["none"]`).
- `"world": "MAIN"` is required to directly interact with `navigator.mediaSession` and YouTube's HTML5 player API (`#movie_player.getVideoData()`, `getPlayerResponse()`, `getAdState()`, `seekTo()`, `nextVideo()`, `previousVideo()`), and to guard against YouTube's own stale `navigator.mediaSession.metadata` / `setPositionState` overwrites during SPA transitions and ads.

Build & Source Reproduction (Zero External Build Dependencies):
- `dist/content.js` is intentionally kept unminified and human-readable for straightforward auditing.
- It is deterministically bundled from `src/*.js` using only Node.js built-in modules (`node:fs`, `node:path`, `node:vm`, `node:zlib`). No third-party runtime or build dependencies are required to reproduce the exact `.xpi`.

Exact reproduction steps from `youtube-mpris-fix-1.0.0-source.zip` (Node.js >= 20):
  1. unzip youtube-mpris-fix-1.0.0-source.zip -d repro && cd repro
  2. node scripts/build.mjs
  3. node scripts/verify-invariants.mjs
  4. node --test test/*.test.mjs
  5. node scripts/pack.mjs

The generated `web-ext-artifacts/youtube-mpris-fix-1.0.0.xpi` is bit-for-bit identical (same SHA-256) to the submitted `.xpi`.

Optional linting (uses `web-ext` from `devDependencies` via `package-lock.json`):
  npm ci && npm run lint

Manual Verification on Linux:
- Open a YouTube Mix (`list=RD...`), livestream, or YouTube Music queue in Firefox on Linux and monitor MPRIS updates via:
  playerctl --player=firefox --follow metadata --format '{{status}} | {{duration(position)}}/{{duration(mpris:length)}} | {{title}} | {{artist}} | {{album}} | {{mpris:artUrl}}'
```
