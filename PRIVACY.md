# Privacy Policy — YouTube MPRIS Fix

**Effective Date:** December 23, 2026

**YouTube MPRIS Fix** collects, stores, and transmits **zero user data**.

## Summary

- **Data collected:** None (`browser_specific_settings.gecko.data_collection_permissions.required: ["none"]`).
- **Network requests:** None. The extension never invokes `fetch`, `XMLHttpRequest`, `WebSocket`, or `navigator.sendBeacon`, and makes no external connections of any kind.
- **Storage & cookies:** None. The extension does not request `storage` or `cookies` permissions and persists nothing to disk, `localStorage`, or IndexedDB.
- **Analytics & telemetry:** None.
- **Third-party code:** None. All runtime code is self-contained inside `dist/content.js`.

## Scope of Operation

The extension injects a single content script strictly on top-level pages matching:

- `*://www.youtube.com/*` (excluding `/embed/*`)
- `*://m.youtube.com/*` (excluding `/embed/*`)
- `*://music.youtube.com/*`

All processing happens strictly in memory inside the active YouTube tab solely to keep the browser's standard `navigator.mediaSession` API synchronized with Firefox's native OS media integration (Linux MPRIS).

## Contact & Source Code

The complete source code is publicly auditable at:
https://github.com/pjrd15/youtube-mpris-fix

For privacy questions or security reports, please open an issue at:
https://github.com/pjrd15/youtube-mpris-fix/issues
