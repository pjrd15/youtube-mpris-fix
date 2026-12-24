# YouTube MPRIS Fix

A production-grade, minimal-permission **Firefox Manifest V3** extension that fixes YouTube and YouTube Music's `MediaSession` → Linux MPRIS metadata, artwork (`mpris:artUrl`), playback position/duration, and media control synchronization bugs — with **zero micro-seeking**, **zero unthrottled document-wide DOM observers**, **zero background scripts**, and **zero data collection**.

## Supported Sites

- `www.youtube.com` (standard watch pages, playlists, Mixes `list=RD...`, Shorts, livestreams)
- `m.youtube.com` (mobile YouTube)
- `music.youtube.com` (YouTube Music, including album and high-resolution square artwork)

Embedded players (`/embed/*`) and all third-party domains are explicitly excluded.

## What It Fixes

1. **Stuck metadata on SPA / Playlist / Mix (`list=RD...`) transitions:** Deduplicates writes with a canonical track signature (`videoId`, raw `title`, raw `artist`, `album`, `primaryArtworkUrl`), forces a fresh `new MediaMetadata(...)` assignment on every track change so Firefox emits a D-Bus `PropertiesChanged` signal, and guards against race conditions via bounded navigation-token retries that cancel on subsequent navigations.
2. **Stale YouTube overwrites:** Runs in Firefox's `"world": "MAIN"` at `document_start` to reconcile YouTube's own delayed `navigator.mediaSession.metadata` and `setPositionState` calls against live player state, rejecting stale previous-track overwrites and transient `null` clears.
3. **Missing or low-resolution artwork (`mpris:artUrl`):** Prefers verified native thumbnails from YouTube's player data, upgrades tiny YouTube Music thumbnails (`=w60-h60-...`) to crisp `544x544` square art, and always falls back to `https://i.ytimg.com/vi/<videoId>/...` URLs when native artwork is absent.
4. **Position and duration drift (with zero micro-seeking):** Syncs `playbackState` and clamped `setPositionState` on `loadedmetadata`, `durationchange`, `play`, `playing`, `pause`, `ended`, `seeked`, and `ratechange` without ever mutating `video.currentTime = video.currentTime`.
5. **Livestreams and ads:** Clears `setPositionState()` cleanly on active livestreams (avoiding `TypeError` and bogus durations, while keeping completed livestream VODs seekable) and suppresses ad metadata/duration leaks when `#movie_player` enters `.ad-showing` / `.ad-interrupting`, restoring real track metadata immediately once the ad ends.
6. **Reliable MPRIS action handlers without double-skips:** Captures YouTube's own `setActionHandler` callbacks and dispatches `play`, `pause`, `nexttrack`, `previoustrack`, `seekto`, `seekforward`, and `seekbackward` using strict single-dispatch delegation with surface-aware fallbacks.

## Strict Minimal Permissions & Privacy

- **Manifest V3** content script only on `*://www.youtube.com/*`, `*://m.youtube.com/*`, and `*://music.youtube.com/*` (with `/embed/*` excluded).
- **No** background script or service worker.
- **No** `permissions`, `host_permissions`, `tabs`, `scripting`, `storage`, `cookies`, or `webRequest`.
- **No** popup or options UI (zero-config).
- **No** network calls (`fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`), no `eval`/`new Function`, no telemetry.
- Declares `browser_specific_settings.gecko.data_collection_permissions.required: ["none"]` with `strict_min_version: "140.0"`.

## Repository Layout

```text
├── manifest.json              # Firefox MV3 manifest
├── icons/                     # Vector source + 48/96/128 PNG icons
├── src/
│   ├── constants.js           # Surfaces, events, retry bounds, thresholds
│   ├── url.js                 # YouTube URL / videoId / Shorts / Mix / embed parsing
│   ├── artwork.js             # Artwork normalization, Music resizing, i.ytimg.com fallbacks
│   ├── metadata.js            # Raw fidelity normalization, signature dedupe, stale-write guard
│   ├── playback.js            # Livestream/ad detection, safe setPositionState calculation
│   ├── scheduler.js           # Bounded navigation-token retries & debounced scoped observer
│   ├── actions.js             # Single-dispatch MPRIS action handlers
│   ├── extractors.js          # Surface-aware player API & scoped DOM extractors
│   ├── session-guard.js       # Defensive navigator.mediaSession guard (MAIN world)
│   ├── controller.js          # Event-driven orchestrator
│   └── main.js                # Idempotent bootstrap
├── dist/content.js            # Deterministically bundled, unminified content script
├── scripts/
│   ├── build.mjs              # Zero-dependency deterministic bundler
│   ├── pack.mjs               # Zero-dependency deterministic .xpi packager
│   ├── pack-source.mjs        # Zero-dependency deterministic AMO source archive packager
│   └── verify-invariants.mjs  # Static audit for manifest and engineering invariants
├── .github/workflows/         # CI verification & tag-triggered GitHub Release workflows
├── PRIVACY.md                 # Zero-data privacy policy for AMO listing
├── AMO_SUBMISSION.md          # AMO Developer Hub checklist & reviewer notes
└── test/                      # Node built-in test runner suite (`node --test`)
```

## Development Commands

Requires **Node.js >= 20**. Install `web-ext` for linting:

```bash
npm install
```

| Command | Description |
| --- | --- |
| `npm run build` | Deterministically bundles `src/*.js` into readable `dist/content.js` and validates syntax. |
| `npm run build:check` | Verifies `dist/content.js` matches `src/` byte-for-byte. |
| `npm run verify` | Runs static manifest and code invariant checks (no micro-seeking, no polling, no network calls). |
| `npm test` | Runs build, static invariants, and all `node --test` unit/integration tests. |
| `npm run lint` | Runs `web-ext lint` against the packaged extension files. |
| `npm run pack` | Builds a deterministic `.xpi` package in `web-ext-artifacts/`. |
| `npm run pack:source` | Builds a clean deterministic source archive (`-source.zip`) for Mozilla AMO review. |

## Loading Temporarily in Firefox

1. Run `npm run build`.
2. Open `about:debugging#/runtime/this-firefox` in Firefox (140+).
3. Click **Load Temporary Add-on...** and select `manifest.json` from this repository.

---

## Manual Linux MPRIS Verification Checklist

### Live D-Bus / `playerctl` Monitoring Commands

Open two terminals before starting the test scenarios so you can inspect live Firefox MPRIS state on Linux.

**Terminal 1 — Stream live MPRIS metadata, artwork, status, and position via `playerctl`:**

```bash
playerctl --player=firefox --follow metadata --format \
  'status={{status}} | pos={{duration(position)}}/{{duration(mpris:length)}} | title={{title}} | artist={{artist}} | album={{album}} | art={{mpris:artUrl}}'
```

**Terminal 2 — Watch raw D-Bus `PropertiesChanged` signals on `org.mpris.MediaPlayer2.firefox.*`:**

```bash
# Find Firefox's exact MPRIS bus name (e.g., org.mpris.MediaPlayer2.firefox.instance_1_1234):
busctl --user list | grep -i mpris.MediaPlayer2.firefox

# Monitor all MPRIS property updates in real time:
dbus-monitor --session "type='signal',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged',path='/org/mpris/MediaPlayer2'"

# Inspect current Metadata, PlaybackStatus, and Position directly (replace <INSTANCE>):
busctl --user get-property org.mpris.MediaPlayer2.firefox.<INSTANCE> \
  /org/mpris/MediaPlayer2 org.mpris.MediaPlayer2.Player Metadata
busctl --user get-property org.mpris.MediaPlayer2.firefox.<INSTANCE> \
  /org/mpris/MediaPlayer2 org.mpris.MediaPlayer2.Player PlaybackStatus
busctl --user get-property org.mpris.MediaPlayer2.firefox.<INSTANCE> \
  /org/mpris/MediaPlayer2 org.mpris.MediaPlayer2.Player Position
```

### Verification Scenarios

1. **YouTube Mix (`list=RD...`) auto-advance across 3+ songs without refreshing:**
   - Open any YouTube Mix (`https://www.youtube.com/watch?v=...&list=RD...`).
   - Seek near the end of Track 1 (or let it play through) and allow auto-advance across at least **3 consecutive tracks** without reloading the tab.
   - **Pass criteria:** On every transition, `title` (raw, preserving `[Lyrics]` / `(Official Video)`), `artist`, `mpris:length`, and `mpris:artUrl` update promptly in `playerctl` / desktop bar widgets and emit a fresh `PropertiesChanged` signal without stalling on an earlier track.

2. **Manual Next / Previous from both YouTube UI and MPRIS controls:**
   - In the same Mix/playlist, click **Next** and **Previous** in YouTube's player UI.
   - Then run `playerctl --player=firefox next` and `playerctl --player=firefox previous` (and test your desktop panel / lock-screen MPRIS widget).
   - **Pass criteria:** Each command advances or rewinds by **exactly one track** (no double-skips), and metadata + artwork + duration update cleanly every time. On a standalone video past 3 seconds, `playerctl previous` restarts cleanly to `0:00`.

3. **Pause, seek, wait 10+ seconds, check Position drift & zero stutter:**
   - Pause playback (`playerctl --player=firefox pause` or spacebar), then seek to a specific timestamp (`playerctl --player=firefox position 60` or drag the desktop MPRIS slider).
   - Wait **10–15 seconds** while paused and query `playerctl --player=firefox position` and `busctl --user get-property ... Position`.
   - Resume playback and verify position tracks wall-clock time accurately at both `1x` and `1.5x` / `2x` playback speed.
   - **Pass criteria:** `PlaybackStatus` switches immediately to `Paused`, `Position` remains frozen at the exact seeked timestamp with zero drift, and resuming/seeking introduces zero micro-seek audio stutter.

4. **Livestream playback:**
   - Open an active YouTube livestream (e.g., `https://www.youtube.com/live/...` or any 24/7 radio stream).
   - Inspect Firefox DevTools Console (ensure zero `MediaSession` `TypeError`s) and inspect `playerctl` / `busctl` output.
   - **Pass criteria:** Title, channel/artist, and artwork appear accurately; no bogus/negative/infinite duration errors are thrown; playback never stutters or rebuffers.

5. **Ad transition preservation and recovery:**
   - Play a video where a pre-roll or mid-roll ad appears (`#movie_player` gains `.ad-showing`).
   - Watch `playerctl` while the ad plays and after skipping / completing the ad.
   - **Pass criteria:** During the ad, the real track's metadata is not replaced by ad text or a 15-second ad duration; once the ad finishes, the real video's metadata, artwork, and accurate duration/position immediately resume.

6. **YouTube Music (`music.youtube.com`) and Mobile YouTube (`m.youtube.com`):**
   - On `https://music.youtube.com/`, start a radio/queue, verify `title`, `artist`, **`album`**, and high-resolution square `mpris:artUrl` update across 3+ auto-advancing tracks, and verify `playerctl play-pause`, `next`, `previous`, and `position`.
   - Repeat autoplay, seek, and Next/Previous checks on `https://m.youtube.com/watch?v=...`.

---

## Build & AMO Submission Notes

- **Reproducible deterministic builds:** `scripts/build.mjs`, `scripts/pack.mjs`, and `scripts/pack-source.mjs` use only Node.js built-in modules (`node:fs`, `node:path`, `node:vm`, `node:zlib`) with fixed module ordering and fixed ZIP entry metadata/timestamps, so running `npm run pack` from either the repository or the AMO `-source.zip` archive produces bit-for-bit identical `.xpi` output across machines.
- **Readable unminified output for AMO review:** `dist/content.js` is intentionally kept **unminified and human-readable** and tracked in Git (verified byte-for-byte by `npm run build:check` in CI), with clear file headers matching `src/*.js` one-to-one so Mozilla Add-ons (AMO) reviewers can audit the exact runtime script cleanly.
- **Firefox compatibility & data collection permissions:**
  - `content_scripts[].world: "MAIN"` requires Firefox 128+.
  - Automatic install-time grant for `content_scripts` host match patterns in MV3 requires Firefox 127+.
  - Built-in `browser_specific_settings.gecko.data_collection_permissions` requires Firefox Desktop 140+ (supporting Linux Firefox 140 ESR) and Firefox for Android 142+ (`gecko.strict_min_version: "140.0"`, `gecko_android.strict_min_version: "142.0"`), explicitly set to `{ "required": ["none"] }`.
  - Permanent Gecko add-on ID: `youtube-mpris-fix@pjrd15.github.io`.
- **Privacy & AMO Submission Checklist:** See [PRIVACY.md](PRIVACY.md) and [AMO_SUBMISSION.md](AMO_SUBMISSION.md) for the privacy policy URL, copy-pasteable AMO listing fields, and reviewer notes. Pushing a `v*` tag automatically publishes both the `.xpi` and `-source.zip` artifacts on [GitHub Releases](https://github.com/pjrd15/youtube-mpris-fix/releases).
