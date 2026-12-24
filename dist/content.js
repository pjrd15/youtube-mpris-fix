/*!
 * YouTube MPRIS Fix v1.0.0
 * Built deterministically from src/ via scripts/build.mjs (unminified for review).
 * License: MIT
 */
(() => {
  'use strict';

  // =========================================================================
  // src/constants.js
  // =========================================================================
  const Constants = (() => {
    const ALLOWED_HOSTS = Object.freeze([
      'www.youtube.com',
      'm.youtube.com',
      'music.youtube.com',
    ]);

    const SURFACE = Object.freeze({
      DESKTOP: 'desktop',
      MOBILE: 'mobile',
      MUSIC: 'music',
      UNKNOWN: 'unknown',
    });

    const MEDIA_ACTIONS = Object.freeze([
      'play',
      'pause',
      'nexttrack',
      'previoustrack',
      'seekto',
      'seekforward',
      'seekbackward',
    ]);

    const VIDEO_EVENTS = Object.freeze([
      'loadedmetadata',
      'durationchange',
      'play',
      'playing',
      'pause',
      'ended',
      'emptied',
      'seeked',
      'ratechange',
    ]);

    const SPA_EVENTS = Object.freeze([
      'yt-navigate-finish',
      'yt-page-data-updated',
      'yt-player-updated',
    ]);

    const NAV_RETRY_DELAYS_MS = Object.freeze([100, 250, 500, 1000]);
    const OBSERVER_DEBOUNCE_MS = 150;
    const DEFAULT_SEEK_OFFSET_SECONDS = 10;
    const MIN_PLAYBACK_RATE = 0.0625;
    const MAX_PLAYBACK_RATE = 16;
    const RESTART_THRESHOLD_SECONDS = 3;
    const DURATION_MISMATCH_TOLERANCE_SECONDS = 2;

    const PLACEHOLDER_TITLES = Object.freeze(
      new Set(['', 'youtube', 'youtube music'])
    );

    return {
      ALLOWED_HOSTS,
      SURFACE,
      MEDIA_ACTIONS,
      VIDEO_EVENTS,
      SPA_EVENTS,
      NAV_RETRY_DELAYS_MS,
      OBSERVER_DEBOUNCE_MS,
      DEFAULT_SEEK_OFFSET_SECONDS,
      MIN_PLAYBACK_RATE,
      MAX_PLAYBACK_RATE,
      RESTART_THRESHOLD_SECONDS,
      DURATION_MISMATCH_TOLERANCE_SECONDS,
      PLACEHOLDER_TITLES,
    };
  })();

  // =========================================================================
  // src/url.js
  // =========================================================================
  const Url = (() => {
    const { SURFACE } = Constants;
    const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

    /**
     * Validates a standard 11-character YouTube video identifier.
     * @param {unknown} value
     * @returns {boolean}
     */
    function isValidVideoId(value) {
      return typeof value === 'string' && YOUTUBE_VIDEO_ID_RE.test(value.trim());
    }

    /**
     * Safely parses a URL string or Location-like object.
     * @param {string | URL | { href?: string, hostname?: string, pathname?: string, search?: string, hash?: string } | null | undefined} input
     * @returns {URL | null}
     */
    function parseUrlSafe(input) {
      if (!input) {
        return null;
      }

      if (input instanceof URL) {
        return input;
      }

      if (typeof input === 'string') {
        try {
          return new URL(input);
        } catch {
          return null;
        }
      }

      if (typeof input === 'object') {
        if (typeof input.href === 'string' && input.href) {
          try {
            return new URL(input.href);
          } catch {
            // Fall through to component construction.
          }
        }

        if (typeof input.hostname === 'string' && input.hostname) {
          const protocol = typeof input.protocol === 'string' && input.protocol ? input.protocol : 'https:';
          const pathname = typeof input.pathname === 'string' ? input.pathname : '/';
          const search = typeof input.search === 'string' ? input.search : '';
          const hash = typeof input.hash === 'string' ? input.hash : '';
          try {
            return new URL(`${protocol}//${input.hostname}${pathname}${search}${hash}`);
          } catch {
            return null;
          }
        }
      }

      return null;
    }

    /**
     * Identifies which supported YouTube surface a URL belongs to.
     * @param {string | URL | object | null | undefined} input
     * @returns {string}
     */
    function detectSurface(input) {
      const url = parseUrlSafe(input);
      if (!url) {
        return SURFACE.UNKNOWN;
      }

      switch (url.hostname.toLowerCase()) {
        case 'www.youtube.com':
          return SURFACE.DESKTOP;
        case 'm.youtube.com':
          return SURFACE.MOBILE;
        case 'music.youtube.com':
          return SURFACE.MUSIC;
        default:
          return SURFACE.UNKNOWN;
      }
    }

    /**
     * Checks whether a URL targets an embedded YouTube player route.
     * @param {string | URL | object | null | undefined} input
     * @returns {boolean}
     */
    function isEmbedUrl(input) {
      const url = parseUrlSafe(input);
      if (!url) {
        return false;
      }
      return url.pathname === '/embed' || url.pathname.startsWith('/embed/');
    }

    /**
     * Checks whether a URL targets a YouTube Shorts route.
     * @param {string | URL | object | null | undefined} input
     * @returns {boolean}
     */
    function isShortsUrl(input) {
      const url = parseUrlSafe(input);
      if (!url) {
        return false;
      }
      return url.pathname === '/shorts' || url.pathname.startsWith('/shorts/');
    }

    /**
     * Checks whether a URL is within the extension's allowed top-level scope.
     * @param {string | URL | object | null | undefined} input
     * @returns {boolean}
     */
    function isSupportedYouTubeUrl(input) {
      return detectSurface(input) !== SURFACE.UNKNOWN && !isEmbedUrl(input);
    }

    /**
     * Extracts a validated 11-character YouTube video ID from supported YouTube URLs.
     * Supports /watch?v=..., /shorts/<id>, /live/<id>, and legacy mobile hash watch URLs.
     * Explicitly rejects unsupported hosts and /embed/ URLs.
     * @param {string | URL | object | null | undefined} input
     * @returns {string | null}
     */
    function extractVideoIdFromUrl(input) {
      const url = parseUrlSafe(input);
      if (!url || !isSupportedYouTubeUrl(url)) {
        return null;
      }

      const pathname = url.pathname;

      if (pathname === '/watch' || pathname === '/watch/') {
        const candidate = url.searchParams.get('v');
        return isValidVideoId(candidate) ? candidate.trim() : null;
      }

      const pathMatch = pathname.match(/^\/(?:shorts|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/);
      if (pathMatch && isValidVideoId(pathMatch[1])) {
        return pathMatch[1];
      }

      // Fallback for hash-based mobile routes such as m.youtube.com/#/watch?v=...
      if (url.hash && url.hash.includes('v=')) {
        const queryIndex = url.hash.indexOf('?');
        if (queryIndex !== -1) {
          const hashParams = new URLSearchParams(url.hash.slice(queryIndex + 1));
          const hashCandidate = hashParams.get('v');
          if (isValidVideoId(hashCandidate)) {
            return hashCandidate.trim();
          }
        }
      }

      return null;
    }

    /**
     * Extracts the playlist/Mix ID (`list=...`) from a supported YouTube URL.
     * @param {string | URL | object | null | undefined} input
     * @returns {string | null}
     */
    function extractPlaylistIdFromUrl(input) {
      const url = parseUrlSafe(input);
      if (!url || !isSupportedYouTubeUrl(url)) {
        return null;
      }

      const list = url.searchParams.get('list');
      return typeof list === 'string' && list.trim() ? list.trim() : null;
    }

    /**
     * Returns true when the URL points to an auto-generated YouTube Mix (`list=RD...`).
     * @param {string | URL | object | null | undefined} input
     * @returns {boolean}
     */
    function isMixUrl(input) {
      const listId = extractPlaylistIdFromUrl(input);
      return Boolean(listId && listId.startsWith('RD'));
    }

    return {
      isValidVideoId,
      parseUrlSafe,
      detectSurface,
      isEmbedUrl,
      isShortsUrl,
      isSupportedYouTubeUrl,
      extractVideoIdFromUrl,
      extractPlaylistIdFromUrl,
      isMixUrl,
    };
  })();

  // =========================================================================
  // src/artwork.js
  // =========================================================================
  const Artwork = (() => {
    const { SURFACE } = Constants;
    const { isValidVideoId } = Url;
    const UPGRADE_HTTPS_HOSTS = new Set([
      'i.ytimg.com',
      'i1.ytimg.com',
      'i2.ytimg.com',
      'i3.ytimg.com',
      'i4.ytimg.com',
      'img.youtube.com',
      'lh3.googleusercontent.com',
      'yt3.ggpht.com',
      'yt3.googleusercontent.com',
    ]);

    const MUSIC_RESIZABLE_HOSTS = new Set([
      'lh3.googleusercontent.com',
      'yt3.ggpht.com',
      'yt3.googleusercontent.com',
    ]);

    const STANDARD_YTIMG_SIZES = Object.freeze([
      ['maxresdefault', '1280x720'],
      ['sddefault', '640x480'],
      ['hqdefault', '480x360'],
      ['mqdefault', '320x180'],
      ['default', '120x90'],
    ]);

    /**
     * Normalizes and validates an artwork URL without making network requests.
     * Rejects data:, blob:, relative paths, and non-HTTP(S) URLs.
     * @param {unknown} rawUrl
     * @returns {string | null}
     */
    function normalizeArtworkUrl(rawUrl) {
      if (typeof rawUrl !== 'string') {
        return null;
      }

      const trimmed = rawUrl.trim();
      if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
        return null;
      }

      const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
      let parsed;
      try {
        parsed = new URL(candidate);
      } catch {
        return null;
      }

      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return null;
      }

      if (parsed.protocol === 'http:' && UPGRADE_HTTPS_HOSTS.has(parsed.hostname.toLowerCase())) {
        parsed.protocol = 'https:';
      }

      return parsed.toString();
    }

    /**
     * Upgrades small Googleusercontent album art URLs (commonly w60-h60 on YouTube Music)
     * to high-resolution 544x544 square artwork.
     * @param {string} url
     * @returns {string}
     */
    function upgradeMusicArtworkUrl(url) {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return url;
      }

      if (!MUSIC_RESIZABLE_HOSTS.has(parsed.hostname.toLowerCase())) {
        return url;
      }

      const whMatch = parsed.pathname.match(/=w(\d+)-h(\d+)([^/]*)$/);
      if (whMatch) {
        const width = Number.parseInt(whMatch[1], 10);
        const height = Number.parseInt(whMatch[2], 10);
        if (width < 512 || height < 512) {
          const suffix = whMatch[3] || '-l90-rj';
          parsed.pathname = parsed.pathname.replace(/=w\d+-h\d+[^/]*$/, `=w544-h544${suffix}`);
          return parsed.toString();
        }
        return url;
      }

      const sMatch = parsed.pathname.match(/=s(\d+)([^/]*)$/);
      if (sMatch) {
        const size = Number.parseInt(sMatch[1], 10);
        if (size < 512) {
          const suffix = sMatch[2] || '-c-k-c0x00ffffff-no-rj';
          parsed.pathname = parsed.pathname.replace(/=s\d+[^/]*$/, `=s544${suffix}`);
          return parsed.toString();
        }
      }

      return url;
    }

    /**
     * Infers an image MIME type from a URL path or query string.
     * @param {string} url
     * @returns {string}
     */
    function inferArtworkMimeType(url) {
      const lower = url.toLowerCase();
      if (lower.includes('.webp') || lower.includes('vi_webp/')) {
        return 'image/webp';
      }
      if (lower.includes('.png')) {
        return 'image/png';
      }
      return 'image/jpeg';
    }

    /**
     * Parses a MediaImage `sizes` string like "480x360" into pixel area for sorting.
     * @param {string} sizes
     * @returns {number}
     */
    function parseArtworkArea(sizes) {
      if (typeof sizes !== 'string') {
        return 0;
      }
      const match = sizes.match(/^(\d+)x(\d+)$/i);
      if (!match) {
        return 0;
      }
      return Number.parseInt(match[1], 10) * Number.parseInt(match[2], 10);
    }

    /**
     * Infers a `WxH` sizes string from explicit dimensions or well-known YouTube URL patterns.
     * @param {string} url
     * @param {number} [width]
     * @param {number} [height]
     * @returns {string}
     */
    function inferArtworkSizes(url, width, height) {
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        return `${Math.round(width)}x${Math.round(height)}`;
      }

      const whMatch = url.match(/=w(\d+)-h(\d+)/i);
      if (whMatch) {
        return `${whMatch[1]}x${whMatch[2]}`;
      }

      const sMatch = url.match(/=s(\d+)/i);
      if (sMatch) {
        return `${sMatch[1]}x${sMatch[1]}`;
      }

      for (const [token, size] of STANDARD_YTIMG_SIZES) {
        if (url.includes(`/${token}.`)) {
          return size;
        }
      }

      return '';
    }

    /**
     * Builds reliable YouTube thumbnail fallback entries for a valid video ID.
     * Includes guaranteed-available resolutions (hqdefault/mqdefault) alongside high-res options.
     * @param {string | null | undefined} videoId
     * @returns {Array<{ src: string, sizes: string, type: string }>}
     */
    function buildFallbackArtwork(videoId) {
      if (!isValidVideoId(videoId)) {
        return [];
      }

      const id = videoId.trim();
      return [
        {
          src: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
          sizes: '1280x720',
          type: 'image/jpeg',
        },
        {
          src: `https://i.ytimg.com/vi/${id}/sddefault.jpg`,
          sizes: '640x480',
          type: 'image/jpeg',
        },
        {
          src: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
          sizes: '480x360',
          type: 'image/jpeg',
        },
        {
          src: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
          sizes: '320x180',
          type: 'image/jpeg',
        },
      ];
    }

    /**
     * Extracts a video ID embedded in a standard YouTube thumbnail URL, if any.
     * @param {string} url
     * @returns {string | null}
     */
    function extractVideoIdFromArtworkUrl(url) {
      if (typeof url !== 'string') {
        return null;
      }
      const match = url.match(/\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//);
      return match && isValidVideoId(match[1]) ? match[1] : null;
    }

    /**
     * Normalizes, upgrades (on YouTube Music), deduplicates, and sorts artwork candidates,
     * appending fallback YouTube thumbnails when needed so artwork is never empty.
     * @param {Array<string | { src?: string, url?: string, width?: number, height?: number, sizes?: string, type?: string }> | null | undefined} candidates
     * @param {{ surface?: string, videoId?: string | null, includeFallback?: boolean }} [options]
     * @returns {Array<{ src: string, sizes: string, type: string }>}
     */
    function normalizeArtworkList(candidates, options = {}) {
      const { surface = SURFACE.DESKTOP, videoId = null, includeFallback = true } = options;
      const bySrc = new Map();

      const addCandidate = (raw) => {
        if (!raw) {
          return;
        }

        const rawUrl = typeof raw === 'string' ? raw : raw.src || raw.url;
        const normalizedUrl = normalizeArtworkUrl(rawUrl);
        if (!normalizedUrl) {
          return;
        }

        // Drop thumbnails that explicitly reference a different video ID.
        const urlVideoId = extractVideoIdFromArtworkUrl(normalizedUrl);
        if (isValidVideoId(videoId) && urlVideoId && urlVideoId !== videoId.trim()) {
          return;
        }

        const explicitSizes = typeof raw === 'object' && typeof raw.sizes === 'string' ? raw.sizes.trim() : '';
        const explicitType = typeof raw === 'object' && typeof raw.type === 'string' ? raw.type.trim() : '';
        const width = typeof raw === 'object' ? Number(raw.width) : NaN;
        const height = typeof raw === 'object' ? Number(raw.height) : NaN;

        const finalUrl = surface === SURFACE.MUSIC ? upgradeMusicArtworkUrl(normalizedUrl) : normalizedUrl;
        const upgraded = finalUrl !== normalizedUrl;

        const entry = {
          src: finalUrl,
          sizes: (!upgraded && explicitSizes) || inferArtworkSizes(finalUrl, upgraded ? NaN : width, upgraded ? NaN : height),
          type: explicitType || inferArtworkMimeType(finalUrl),
        };

        const existing = bySrc.get(entry.src);
        if (!existing || parseArtworkArea(entry.sizes) > parseArtworkArea(existing.sizes)) {
          bySrc.set(entry.src, entry);
        }
      };

      if (Array.isArray(candidates)) {
        for (const candidate of candidates) {
          addCandidate(candidate);
        }
      }

      // Ensure standard YouTube videos and artwork-less Music tracks always have reliable fallbacks.
      const hasUsableNativeArtwork = bySrc.size > 0;
      const maxNativeArea = Array.from(bySrc.values()).reduce(
        (max, item) => Math.max(max, parseArtworkArea(item.sizes)),
        0
      );

      const shouldAppendFallback =
        includeFallback &&
        isValidVideoId(videoId) &&
        (!hasUsableNativeArtwork || (surface !== SURFACE.MUSIC && maxNativeArea < 320 * 180));

      if (shouldAppendFallback) {
        for (const fallback of buildFallbackArtwork(videoId)) {
          if (!bySrc.has(fallback.src)) {
            bySrc.set(fallback.src, fallback);
          }
        }
      }

      return Array.from(bySrc.values()).sort((a, b) => {
        const areaDiff = parseArtworkArea(b.sizes) - parseArtworkArea(a.sizes);
        if (areaDiff !== 0) {
          return areaDiff;
        }
        return a.src.localeCompare(b.src);
      });
    }

    /**
     * Picks the canonical primary artwork URL used in the track signature.
     * @param {Array<{ src: string, sizes?: string }>} artworkList
     * @returns {string}
     */
    function pickPrimaryArtworkUrl(artworkList) {
      if (!Array.isArray(artworkList) || artworkList.length === 0) {
        return '';
      }
      return artworkList[0]?.src || '';
    }

    return {
      normalizeArtworkUrl,
      upgradeMusicArtworkUrl,
      inferArtworkMimeType,
      parseArtworkArea,
      inferArtworkSizes,
      buildFallbackArtwork,
      extractVideoIdFromArtworkUrl,
      normalizeArtworkList,
      pickPrimaryArtworkUrl,
    };
  })();

  // =========================================================================
  // src/metadata.js
  // =========================================================================
  const Metadata = (() => {
    const { PLACEHOLDER_TITLES, SURFACE } = Constants;
    const { extractVideoIdFromArtworkUrl, normalizeArtworkList, pickPrimaryArtworkUrl } = Artwork;
    const { isValidVideoId } = Url;
    /**
     * Preserves raw metadata text as-is, trimming only leading and trailing whitespace.
     * Never strips tags such as [Lyrics], (Official Video), or "- Topic".
     * @param {unknown} value
     * @returns {string}
     */
    function sanitizeRawText(value) {
      return typeof value === 'string' ? value.trim() : '';
    }

    /**
     * Returns true if the title is empty or a generic YouTube page placeholder.
     * @param {unknown} title
     * @returns {boolean}
     */
    function isPlaceholderTitle(title) {
      const normalized = sanitizeRawText(title).toLowerCase();
      return PLACEHOLDER_TITLES.has(normalized);
    }

    /**
     * Normalizes extracted track metadata into a canonical immutable record.
     * @param {{ videoId?: string | null, title?: string, artist?: string, album?: string, artwork?: Array<any> }} raw
     * @param {{ surface?: string }} [options]
     */
    function normalizeTrackMetadata(raw, options = {}) {
      const surface = options.surface || SURFACE.DESKTOP;
      const videoId = isValidVideoId(raw?.videoId) ? raw.videoId.trim() : '';
      const title = sanitizeRawText(raw?.title);
      const artist = sanitizeRawText(raw?.artist);
      const album = sanitizeRawText(raw?.album);
      const artwork = normalizeArtworkList(raw?.artwork || [], {
        surface,
        videoId,
        includeFallback: true,
      });
      const primaryArtworkUrl = pickPrimaryArtworkUrl(artwork);

      const track = {
        videoId,
        title,
        artist,
        album,
        artwork,
        primaryArtworkUrl,
      };

      return {
        ...track,
        signature: buildMetadataSignature(track),
      };
    }

    /**
     * Builds a collision-free canonical track signature for metadata deduplication.
     * @param {{ videoId?: string, title?: string, artist?: string, album?: string, primaryArtworkUrl?: string }} track
     * @returns {string}
     */
    function buildMetadataSignature(track) {
      return JSON.stringify([
        track?.videoId || '',
        track?.title || '',
        track?.artist || '',
        track?.album || '',
        track?.primaryArtworkUrl || '',
      ]);
    }

    /**
     * Determines whether a fresh `MediaMetadata` object should be pushed to `navigator.mediaSession`.
     * Forces an update whenever the canonical signature or videoId changes so Firefox emits
     * a fresh D-Bus `PropertiesChanged` signal on track transitions.
     * @param {ReturnType<typeof normalizeTrackMetadata> | null} nextTrack
     * @param {ReturnType<typeof normalizeTrackMetadata> | null} lastCommitted
     * @returns {{ shouldUpdate: boolean, reason: string }}
     */
    function shouldUpdateMetadata(nextTrack, lastCommitted) {
      if (!nextTrack) {
        return { shouldUpdate: false, reason: 'missing-track' };
      }

      if (isPlaceholderTitle(nextTrack.title)) {
        return { shouldUpdate: false, reason: 'placeholder-title' };
      }

      if (!lastCommitted) {
        return { shouldUpdate: true, reason: 'initial' };
      }

      if (nextTrack.videoId && lastCommitted.videoId && nextTrack.videoId !== lastCommitted.videoId) {
        return { shouldUpdate: true, reason: 'video-changed' };
      }

      if (nextTrack.signature !== lastCommitted.signature) {
        return { shouldUpdate: true, reason: 'signature-changed' };
      }

      return { shouldUpdate: false, reason: 'unchanged' };
    }

    /**
     * Checks whether an incoming artwork array explicitly points to a previous video ID.
     * @param {Array<any> | undefined} artworkList
     * @param {string} previousVideoId
     * @param {string} currentVideoId
     * @returns {boolean}
     */
    function hasStaleArtworkVideoId(artworkList, previousVideoId, currentVideoId) {
      if (!Array.isArray(artworkList) || !previousVideoId || !currentVideoId || previousVideoId === currentVideoId) {
        return false;
      }

      for (const item of artworkList) {
        const src = typeof item === 'string' ? item : item?.src || item?.url;
        const artVideoId = extractVideoIdFromArtworkUrl(src);
        if (artVideoId && artVideoId === previousVideoId) {
          return true;
        }
      }

      return false;
    }

    /**
     * Reconciles an incoming metadata write from YouTube's own scripts against our resolved
     * live track state. Blocks ad overwrites, transient null clears during active playback,
     * and stale metadata from the previous track; enriches incomplete writes (e.g. missing artwork).
     *
     * @param {{ title?: string, artist?: string, album?: string, artwork?: Array<any> } | null | undefined} incoming
     * @param {ReturnType<typeof normalizeTrackMetadata> | null} currentResolved
     * @param {{
     *   isAdPlaying?: boolean,
     *   hasActiveTrack?: boolean,
     *   lastCommitted?: ReturnType<typeof normalizeTrackMetadata> | null,
     *   previousCommitted?: ReturnType<typeof normalizeTrackMetadata> | null,
     *   surface?: string
     * }} state
     * @returns {{ action: 'block' | 'skip' | 'commit', metadata?: ReturnType<typeof normalizeTrackMetadata> | null, reason: string }}
     */
    function reconcileIncomingMetadata(incoming, currentResolved, state = {}) {
      const {
        isAdPlaying = false,
        hasActiveTrack = false,
        lastCommitted = null,
        previousCommitted = null,
        surface = SURFACE.DESKTOP,
      } = state;

      if (isAdPlaying) {
        return { action: 'block', reason: 'ad-playing' };
      }

      if (!incoming) {
        if (hasActiveTrack) {
          return { action: 'block', reason: 'preserve-active-track' };
        }
        return { action: 'commit', metadata: null, reason: 'clear-inactive' };
      }

      const incomingTitle = sanitizeRawText(incoming.title);
      const incomingArtist = sanitizeRawText(incoming.artist);
      const incomingAlbum = sanitizeRawText(incoming.album);
      const incomingArtwork = Array.isArray(incoming.artwork) ? incoming.artwork : [];

      const currentVideoId = currentResolved?.videoId || lastCommitted?.videoId || '';
      const previousVideoId = previousCommitted?.videoId || '';

      // Block stale YouTube writes referring back to the immediately preceding video.
      if (previousCommitted && currentVideoId && previousVideoId && currentVideoId !== previousVideoId) {
        const matchesPreviousTitle =
          Boolean(incomingTitle) &&
          incomingTitle === previousCommitted.title &&
          (!currentResolved || incomingTitle !== currentResolved.title);

        if (matchesPreviousTitle) {
          return { action: 'block', reason: 'stale-previous-track' };
        }

        if (hasStaleArtworkVideoId(incomingArtwork, previousVideoId, currentVideoId)) {
          return { action: 'block', reason: 'stale-previous-artwork' };
        }
      }

      // Also reject stale incoming metadata whose artwork explicitly points to a different video ID
      // than the currently active resolved video.
      if (currentVideoId && incomingArtwork.length > 0) {
        const incomingArtIds = incomingArtwork
          .map((item) => extractVideoIdFromArtworkUrl(typeof item === 'string' ? item : item?.src || item?.url))
          .filter(Boolean);
        if (incomingArtIds.length > 0 && incomingArtIds.every((id) => id !== currentVideoId)) {
          return { action: 'block', reason: 'mismatched-artwork-video-id' };
        }
      }

      const preferResolvedTitle =
        currentResolved &&
        !isPlaceholderTitle(currentResolved.title) &&
        (isPlaceholderTitle(incomingTitle) ||
          (currentResolved.videoId && lastCommitted?.videoId !== currentResolved.videoId));

      const title = preferResolvedTitle
        ? currentResolved.title
        : !isPlaceholderTitle(incomingTitle)
          ? incomingTitle
          : currentResolved?.title || '';

      const artist = currentResolved?.artist || incomingArtist || '';
      const album = currentResolved?.album || incomingAlbum || '';

      const combinedArtwork = [
        ...incomingArtwork,
        ...(currentResolved?.artwork || []),
      ];

      const merged = normalizeTrackMetadata(
        {
          videoId: currentVideoId,
          title,
          artist,
          album,
          artwork: combinedArtwork,
        },
        { surface }
      );

      const decision = shouldUpdateMetadata(merged, lastCommitted);
      if (!decision.shouldUpdate) {
        return { action: 'skip', reason: decision.reason };
      }

      return {
        action: 'commit',
        metadata: merged,
        reason: 'reconciled-incoming',
      };
    }

    return {
      sanitizeRawText,
      isPlaceholderTitle,
      normalizeTrackMetadata,
      buildMetadataSignature,
      shouldUpdateMetadata,
      reconcileIncomingMetadata,
    };
  })();

  // =========================================================================
  // src/playback.js
  // =========================================================================
  const Playback = (() => {
    const { DURATION_MISMATCH_TOLERANCE_SECONDS, MAX_PLAYBACK_RATE, MIN_PLAYBACK_RATE } = Constants;
    /**
     * Clamps playbackRate to a safe positive finite range so `setPositionState` never throws.
     * @param {unknown} rate
     * @returns {number}
     */
    function clampPlaybackRate(rate) {
      const num = Number(rate);
      if (!Number.isFinite(num) || num <= 0) {
        return 1;
      }
      return Math.min(Math.max(num, MIN_PLAYBACK_RATE), MAX_PLAYBACK_RATE);
    }

    /**
     * Pure ad-state detector combining player container classes, player API state,
     * player-scoped ad overlays, and video data flags.
     * @param {{
     *   playerClasses?: Iterable<string> | null,
     *   adStateCode?: number | null,
     *   hasAdOverlay?: boolean,
     *   videoData?: { isAd?: boolean, ad?: boolean } | null
     * }} signals
     * @returns {boolean}
     */
    function detectAdState(signals = {}) {
      const { playerClasses, adStateCode, hasAdOverlay = false, videoData } = signals;

      if (playerClasses) {
        for (const cls of playerClasses) {
          if (cls === 'ad-showing' || cls === 'ad-interrupting') {
            return true;
          }
        }
      }

      if (adStateCode === 1) {
        return true;
      }

      if (hasAdOverlay === true) {
        return true;
      }

      if (videoData && (videoData.isAd === true || videoData.ad === true)) {
        return true;
      }

      return false;
    }

    /**
     * Pure livestream detector. Carefully distinguishes active livestreams from completed
     * livestream VODs (`isLiveContent: true`, `isLive: false`, finite duration > 0).
     * @param {{
     *   duration?: number,
     *   videoData?: { isLive?: boolean } | null,
     *   playerResponse?: { videoDetails?: { isLive?: boolean, isLiveContent?: boolean } } | null,
     *   hasLiveBadge?: boolean
     * }} signals
     * @returns {boolean}
     */
    function detectLiveState(signals = {}) {
      const { duration, videoData, playerResponse, hasLiveBadge = false } = signals;

      if (videoData?.isLive === true) {
        return true;
      }

      const videoDetails = playerResponse?.videoDetails;
      if (videoDetails?.isLive === true) {
        return true;
      }

      if (duration === Infinity || duration === -Infinity) {
        return true;
      }

      // Only trust a visible live badge when player metadata does not explicitly mark it non-live (VOD).
      if (hasLiveBadge && videoDetails?.isLive !== false && videoData?.isLive !== false) {
        return true;
      }

      return false;
    }

    /**
     * Safely calculates the `navigator.mediaSession.setPositionState` action to take.
     * - During ads: suppresses position updates so ad duration never leaks to MPRIS.
     * - During livestreams or invalid/non-finite/non-positive durations: requests clearing
     *   position state (`setPositionState()`) without throwing TypeError.
     * - During VOD playback: clamps position to `[0, duration]` and playbackRate to safe bounds.
     *
     * @param {{
     *   duration?: number,
     *   currentTime?: number,
     *   playbackRate?: number,
     *   isLive?: boolean,
     *   isAd?: boolean
     * }} input
     * @returns {
     *   | { kind: 'suppress', reason: string }
     *   | { kind: 'clear', reason: string }
     *   | { kind: 'set', state: { duration: number, playbackRate: number, position: number } }
     * }
     */
    function computePositionState(input = {}) {
      const { duration, currentTime, playbackRate, isLive = false, isAd = false } = input;

      if (isAd) {
        return { kind: 'suppress', reason: 'ad-playing' };
      }

      if (isLive) {
        return { kind: 'clear', reason: 'livestream' };
      }

      const safeDuration = Number(duration);
      if (!Number.isFinite(safeDuration) || safeDuration <= 0) {
        return { kind: 'clear', reason: 'invalid-duration' };
      }

      const rawPosition = Number(currentTime);
      const safePosition = Number.isFinite(rawPosition)
        ? Math.min(Math.max(0, rawPosition), safeDuration)
        : 0;

      return {
        kind: 'set',
        state: {
          duration: safeDuration,
          playbackRate: clampPlaybackRate(playbackRate),
          position: safePosition,
        },
      };
    }

    /**
     * Computes the MediaSession `playbackState` (`'playing' | 'paused' | 'none'`).
     * @param {{ hasVideo?: boolean, paused?: boolean, ended?: boolean }} input
     * @returns {'playing' | 'paused' | 'none'}
     */
    function computePlaybackState(input = {}) {
      const { hasVideo = false, paused = true, ended = false } = input;
      if (!hasVideo) {
        return 'none';
      }
      return paused || ended ? 'paused' : 'playing';
    }

    /**
     * Checks whether an externally reported duration significantly disagrees with the live video's duration
     * (for example, when YouTube passes the previous track's duration right after a track switch).
     * @param {number} reportedDuration
     * @param {number} actualDuration
     * @param {number} [toleranceSeconds]
     * @returns {boolean}
     */
    function isDurationMismatch(
      reportedDuration,
      actualDuration,
      toleranceSeconds = DURATION_MISMATCH_TOLERANCE_SECONDS
    ) {
      if (!Number.isFinite(reportedDuration) || !Number.isFinite(actualDuration)) {
        return false;
      }
      if (actualDuration <= 0) {
        return false;
      }
      return Math.abs(reportedDuration - actualDuration) > toleranceSeconds;
    }

    return {
      clampPlaybackRate,
      detectAdState,
      detectLiveState,
      computePositionState,
      computePlaybackState,
      isDurationMismatch,
    };
  })();

  // =========================================================================
  // src/scheduler.js
  // =========================================================================
  const Scheduler = (() => {
    const { NAV_RETRY_DELAYS_MS, OBSERVER_DEBOUNCE_MS } = Constants;
    /**
     * Creates a bounded, navigation-token-scoped retry scheduler.
     * Starting a new navigation immediately cancels all pending timers from any previous
     * navigation. Returning `true` from the callback indicates convergence and cancels
     * all remaining retries for the active token.
     *
     * @param {{
     *   delaysMs?: readonly number[],
     *   setTimer?: (fn: () => void, ms: number) => any,
     *   clearTimer?: (id: any) => void
     * }} [options]
     */
    function createNavigationRetryScheduler(options = {}) {
      const delaysMs = Array.isArray(options.delaysMs) ? options.delaysMs : NAV_RETRY_DELAYS_MS;
      const setTimer = options.setTimer || ((fn, ms) => globalThis.setTimeout(fn, ms));
      const clearTimer = options.clearTimer || ((id) => globalThis.clearTimeout(id));

      let activeToken = 0;
      let pendingTimers = new Set();

      function clearPendingTimers() {
        for (const timerId of pendingTimers) {
          clearTimer(timerId);
        }
        pendingTimers.clear();
      }

      function cancel() {
        activeToken += 1;
        clearPendingTimers();
      }

      /**
       * Begins a new bounded retry cycle bound to a fresh monotonic navigation token.
       * @param {(info: { token: number, attempt: number, delayMs: number, isFinal: boolean }) => boolean | void} callback
       * @returns {number} The newly issued navigation token.
       */
      function beginNavigation(callback) {
        activeToken += 1;
        const token = activeToken;
        clearPendingTimers();

        if (typeof callback !== 'function' || delaysMs.length === 0) {
          return token;
        }

        delaysMs.forEach((delayMs, index) => {
          const isFinal = index === delaysMs.length - 1;
          const timerId = setTimer(() => {
            pendingTimers.delete(timerId);
            if (token !== activeToken) {
              return;
            }
            const converged = callback({
              token,
              attempt: index + 1,
              delayMs,
              isFinal,
            });
            if (converged === true && token === activeToken) {
              clearPendingTimers();
            }
          }, delayMs);
          pendingTimers.add(timerId);
        });

        return token;
      }

      return {
        beginNavigation,
        cancel,
        getToken() {
          return activeToken;
        },
        hasPending() {
          return pendingTimers.size > 0;
        },
      };
    }

    /**
     * Creates a debounced task runner that coalesces rapid bursts into a single execution.
     * @param {{
     *   delayMs?: number,
     *   setTimer?: (fn: () => void, ms: number) => any,
     *   clearTimer?: (id: any) => void,
     *   onRun: () => void
     * }} options
     */
    function createDebouncedTask(options) {
      const delayMs = Number.isFinite(options?.delayMs) ? options.delayMs : OBSERVER_DEBOUNCE_MS;
      const setTimer = options?.setTimer || ((fn, ms) => globalThis.setTimeout(fn, ms));
      const clearTimer = options?.clearTimer || ((id) => globalThis.clearTimeout(id));
      const onRun = options?.onRun;

      let timerId = null;

      function cancel() {
        if (timerId !== null) {
          clearTimer(timerId);
          timerId = null;
        }
      }

      function schedule() {
        cancel();
        timerId = setTimer(() => {
          timerId = null;
          if (typeof onRun === 'function') {
            onRun();
          }
        }, delayMs);
      }

      return {
        schedule,
        cancel,
        isPending() {
          return timerId !== null;
        },
      };
    }

    /**
     * Manages a single scoped, debounced MutationObserver.
     * Guarantees that mutation storms coalesce into at most one callback after `delayMs`,
     * and cleanly disconnects both the observer and pending timer when narrowed or stopped.
     *
     * @param {{
     *   MutationObserverCtor?: typeof MutationObserver,
     *   delayMs?: number,
     *   setTimer?: (fn: () => void, ms: number) => any,
     *   clearTimer?: (id: any) => void,
     *   onTrigger: () => void
     * }} options
     */
    function createScopedObserverController(options) {
      const ObserverCtor = options?.MutationObserverCtor || globalThis.MutationObserver;
      const debounced = createDebouncedTask({
        delayMs: options?.delayMs,
        setTimer: options?.setTimer,
        clearTimer: options?.clearTimer,
        onRun: options?.onTrigger,
      });

      let observer = null;
      let currentTarget = null;
      let currentOptionsKey = '';

      function disconnect() {
        debounced.cancel();
        if (observer) {
          observer.disconnect();
        }
        currentTarget = null;
        currentOptionsKey = '';
      }

      /**
       * Begins observing a specific scoped node. No-ops if already observing the same target
       * with the same options.
       * @param {Node | null | undefined} target
       * @param {MutationObserverInit} observeOptions
       */
      function observe(target, observeOptions) {
        if (!target || typeof ObserverCtor !== 'function') {
          return false;
        }

        const optionsKey = JSON.stringify(observeOptions || {});
        if (currentTarget === target && currentOptionsKey === optionsKey) {
          return true;
        }

        disconnect();

        if (!observer) {
          observer = new ObserverCtor(() => {
            debounced.schedule();
          });
        }

        observer.observe(target, observeOptions);
        currentTarget = target;
        currentOptionsKey = optionsKey;
        return true;
      }

      return {
        observe,
        disconnect,
        isObserving() {
          return currentTarget !== null;
        },
        getTarget() {
          return currentTarget;
        },
      };
    }

    return {
      createNavigationRetryScheduler,
      createDebouncedTask,
      createScopedObserverController,
    };
  })();

  // =========================================================================
  // src/actions.js
  // =========================================================================
  const Actions = (() => {
    const { DEFAULT_SEEK_OFFSET_SECONDS, RESTART_THRESHOLD_SECONDS, SURFACE } = Constants;
    /**
     * Clamps a user-requested seek target time into valid media bounds.
     * @param {unknown} targetSeconds
     * @param {unknown} duration
     * @returns {number | null}
     */
    function clampSeekTime(targetSeconds, duration) {
      const target = Number(targetSeconds);
      if (!Number.isFinite(target)) {
        return null;
      }

      const dur = Number(duration);
      if (Number.isFinite(dur) && dur > 0) {
        return Math.min(Math.max(0, target), dur);
      }

      return Math.max(0, target);
    }

    /**
     * Resolves the finite duration from video or player API.
     * @param {any} video
     * @param {any} player
     * @returns {number}
     */
    function resolveDuration(video, player) {
      const videoDuration = Number(video?.duration);
      if (Number.isFinite(videoDuration) && videoDuration > 0) {
        return videoDuration;
      }
      try {
        const playerDuration = Number(player?.getDuration?.());
        if (Number.isFinite(playerDuration) && playerDuration > 0) {
          return playerDuration;
        }
      } catch {
        // Ignore transient player API errors.
      }
      return NaN;
    }

    /**
     * Resolves the current playback position from video or player API.
     * @param {any} video
     * @param {any} player
     * @returns {number}
     */
    function resolveCurrentTime(video, player) {
      const videoTime = Number(video?.currentTime);
      if (Number.isFinite(videoTime) && videoTime >= 0) {
        return videoTime;
      }
      try {
        const playerTime = Number(player?.getCurrentTime?.());
        if (Number.isFinite(playerTime) && playerTime >= 0) {
          return playerTime;
        }
      } catch {
        // Ignore transient player API errors.
      }
      return 0;
    }

    /**
     * Safely invokes a native MediaSession handler captured from YouTube.
     * @param {Map<string, Function> | null | undefined} nativeHandlers
     * @param {string} action
     * @param {any} details
     * @returns {boolean}
     */
    function invokeNativeHandler(nativeHandlers, action, details) {
      const fn = nativeHandlers?.get?.(action);
      if (typeof fn !== 'function') {
        return false;
      }
      fn(details);
      return true;
    }

    /**
     * Safely invokes a user-initiated seek using YouTube's player API first, falling back
     * to the video element only when no player seek API is available.
     * Never performs synthetic micro-seeks.
     * @param {number} targetSeconds
     * @param {boolean} allowSeekAhead
     * @param {any} player
     * @param {any} video
     * @returns {'player' | 'video' | 'none'}
     */
    function executeUserSeek(targetSeconds, allowSeekAhead, player, video) {
      if (typeof player?.seekTo === 'function') {
        player.seekTo(targetSeconds, allowSeekAhead);
        return 'player';
      }
      if (video && typeof video.currentTime === 'number') {
        if (Math.abs(targetSeconds - video.currentTime) > 1e-6) {
          video.currentTime = targetSeconds;
        }
        return 'video';
      }
      return 'none';
    }

    /**
     * Unified single-dispatch MPRIS action executor.
     * Guarantees at most one action mechanism runs per invocation (preventing double-skips),
     * preserves YouTube's own native handlers when registered, and provides reliable fallbacks
     * across desktop YouTube, Shorts, mobile YouTube, playlists/Mixes, and YouTube Music.
     *
     * @param {string} action
     * @param {Record<string, any> | undefined} details
     * @param {{
     *   surface?: string,
     *   isShorts?: boolean,
     *   isAd?: boolean,
     *   isLive?: boolean,
     *   nativeHandlers?: Map<string, Function>,
     *   player?: any,
     *   video?: any,
     *   controls?: {
     *     clickNext?: () => boolean,
     *     clickPrevious?: () => boolean,
     *     clickShortsNext?: () => boolean,
     *     clickShortsPrevious?: () => boolean
     *   },
     *   onAfterAction?: (info: { action: string, targetTime?: number }) => void
     * }} ctx
     * @returns {{ handled: boolean, source: string, targetTime?: number }}
     */
    function dispatchMediaAction(action, details, ctx = {}) {
      const {
        surface = SURFACE.DESKTOP,
        isShorts = false,
        isAd = false,
        isLive = false,
        nativeHandlers,
        player,
        video,
        controls,
        onAfterAction,
      } = ctx;

      const notifyAfter = (targetTime) => {
        if (typeof onAfterAction === 'function') {
          onAfterAction({ action, targetTime });
        }
      };

      switch (action) {
        case 'play': {
          if (invokeNativeHandler(nativeHandlers, 'play', details)) {
            notifyAfter();
            return { handled: true, source: 'native' };
          }
          if (typeof player?.playVideo === 'function') {
            player.playVideo();
            notifyAfter();
            return { handled: true, source: 'player' };
          }
          if (typeof video?.play === 'function') {
            const maybePromise = video.play();
            if (maybePromise && typeof maybePromise.catch === 'function') {
              maybePromise.catch(() => {});
            }
            notifyAfter();
            return { handled: true, source: 'video' };
          }
          return { handled: false, source: 'none' };
        }

        case 'pause': {
          if (invokeNativeHandler(nativeHandlers, 'pause', details)) {
            notifyAfter();
            return { handled: true, source: 'native' };
          }
          if (typeof player?.pauseVideo === 'function') {
            player.pauseVideo();
            notifyAfter();
            return { handled: true, source: 'player' };
          }
          if (typeof video?.pause === 'function') {
            video.pause();
            notifyAfter();
            return { handled: true, source: 'video' };
          }
          return { handled: false, source: 'none' };
        }

        case 'nexttrack': {
          if (invokeNativeHandler(nativeHandlers, 'nexttrack', details)) {
            notifyAfter();
            return { handled: true, source: 'native' };
          }
          if (isShorts && controls?.clickShortsNext?.()) {
            notifyAfter();
            return { handled: true, source: 'shorts-control' };
          }
          if (surface === SURFACE.MUSIC && controls?.clickNext?.()) {
            notifyAfter();
            return { handled: true, source: 'music-control' };
          }
          if (typeof player?.nextVideo === 'function') {
            player.nextVideo();
            notifyAfter();
            return { handled: true, source: 'player' };
          }
          if (controls?.clickNext?.()) {
            notifyAfter();
            return { handled: true, source: 'dom-control' };
          }
          return { handled: false, source: 'none' };
        }

        case 'previoustrack': {
          if (invokeNativeHandler(nativeHandlers, 'previoustrack', details)) {
            notifyAfter();
            return { handled: true, source: 'native' };
          }
          if (isShorts && controls?.clickShortsPrevious?.()) {
            notifyAfter();
            return { handled: true, source: 'shorts-control' };
          }
          if (surface === SURFACE.MUSIC && controls?.clickPrevious?.()) {
            notifyAfter();
            return { handled: true, source: 'music-control' };
          }

          let playlistIndex = -1;
          try {
            if (typeof player?.getPlaylistIndex === 'function') {
              const idx = Number(player.getPlaylistIndex());
              if (Number.isInteger(idx)) {
                playlistIndex = idx;
              }
            }
          } catch {
            // Ignore transient API errors.
          }

          const currentTime = resolveCurrentTime(video, player);

          // Standard media-player behavior: if well into a standalone video (or at index 0
          // with no earlier track), restart cleanly from 0 instead of doing nothing.
          if (playlistIndex > 0 && typeof player?.previousVideo === 'function') {
            player.previousVideo();
            notifyAfter();
            return { handled: true, source: 'player' };
          }

          if (controls?.clickPrevious?.()) {
            notifyAfter();
            return { handled: true, source: 'dom-control' };
          }

          if (!isAd && !isLive && currentTime > RESTART_THRESHOLD_SECONDS) {
            const seekSource = executeUserSeek(0, true, player, video);
            if (seekSource !== 'none') {
              notifyAfter(0);
              return { handled: true, source: `restart-${seekSource}`, targetTime: 0 };
            }
          }

          if (typeof player?.previousVideo === 'function') {
            player.previousVideo();
            notifyAfter();
            return { handled: true, source: 'player-fallback' };
          }

          if (!isAd && !isLive) {
            const seekSource = executeUserSeek(0, true, player, video);
            if (seekSource !== 'none') {
              notifyAfter(0);
              return { handled: true, source: `restart-${seekSource}`, targetTime: 0 };
            }
          }

          return { handled: false, source: 'none' };
        }

        case 'seekto': {
          if (isAd || isLive) {
            return { handled: false, source: 'suppressed' };
          }
          const duration = resolveDuration(video, player);
          const target = clampSeekTime(details?.seekTime, duration);
          if (target === null) {
            return { handled: false, source: 'invalid-seek-time' };
          }
          if (invokeNativeHandler(nativeHandlers, 'seekto', { ...(details || {}), seekTime: target })) {
            notifyAfter(target);
            return { handled: true, source: 'native', targetTime: target };
          }
          const source = executeUserSeek(target, !details?.fastSeek, player, video);
          if (source !== 'none') {
            notifyAfter(target);
            return { handled: true, source, targetTime: target };
          }
          return { handled: false, source: 'none' };
        }

        case 'seekforward':
        case 'seekbackward': {
          if (isAd || isLive) {
            return { handled: false, source: 'suppressed' };
          }
          const rawOffset = Number(details?.seekOffset);
          const offset =
            Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : DEFAULT_SEEK_OFFSET_SECONDS;
          const delta = action === 'seekforward' ? offset : -offset;
          const duration = resolveDuration(video, player);
          const currentTime = resolveCurrentTime(video, player);
          const target = clampSeekTime(currentTime + delta, duration);

          if (invokeNativeHandler(nativeHandlers, action, { ...(details || {}), seekOffset: offset })) {
            notifyAfter(target ?? undefined);
            return { handled: true, source: 'native', targetTime: target ?? undefined };
          }
          if (target === null) {
            return { handled: false, source: 'invalid-seek-time' };
          }
          const source = executeUserSeek(target, true, player, video);
          if (source !== 'none') {
            notifyAfter(target);
            return { handled: true, source, targetTime: target };
          }
          return { handled: false, source: 'none' };
        }

        default:
          return { handled: false, source: 'unsupported' };
      }
    }

    return {
      clampSeekTime,
      dispatchMediaAction,
    };
  })();

  // =========================================================================
  // src/extractors.js
  // =========================================================================
  const Extractors = (() => {
    const { SURFACE } = Constants;
    const { sanitizeRawText } = Metadata;
    const { detectAdState, detectLiveState } = Playback;
    const { extractVideoIdFromUrl, isShortsUrl, isValidVideoId } = Url;
    const YEAR_ONLY_RE = /^\d{4}$/;
    const STATS_SEGMENT_RE = /^\d[\d.,\s]*[kmb]?\s+(?:views?|plays?|likes?|subscribers?|watching)$/i;

    /**
     * Safely calls a player API method without throwing on partially hydrated players.
     * @template T
     * @param {any} target
     * @param {string} method
     * @param {T} fallback
     * @returns {T}
     */
    function safeCall(target, method, fallback) {
      try {
        if (target && typeof target[method] === 'function') {
          return target[method]();
        }
      } catch {
        // Player internals may not be hydrated yet during SPA transitions.
      }
      return fallback;
    }

    /**
     * Locates the active YouTube player root DOM element and its player API object.
     * Uses targeted ID / active-container lookups — never scans the full DOM.
     * @param {Document} doc
     * @param {string} surface
     * @param {Location | string | URL} location
     * @returns {{ playerEl: Element | null, playerApi: any }}
     */
    function findPlayer(doc, surface, location) {
      if (!doc) {
        return { playerEl: null, playerApi: null };
      }

      if (isShortsUrl(location)) {
        const activeShortsPlayer =
          doc.querySelector('ytd-reel-video-renderer[is-active] #shorts-player') ||
          doc.getElementById('shorts-player');
        if (activeShortsPlayer) {
          return { playerEl: activeShortsPlayer, playerApi: activeShortsPlayer };
        }
      }

      const moviePlayer = doc.getElementById('movie_player');

      if (surface === SURFACE.MUSIC) {
        const musicPlayer = doc.querySelector('ytmusic-player');
        const api =
          (moviePlayer && typeof moviePlayer.getVideoData === 'function' ? moviePlayer : null) ||
          musicPlayer?.playerApi ||
          musicPlayer?.playerApi_ ||
          moviePlayer ||
          null;
        return {
          playerEl: moviePlayer || musicPlayer || null,
          playerApi: api,
        };
      }

      if (moviePlayer) {
        return { playerEl: moviePlayer, playerApi: moviePlayer };
      }

      if (surface === SURFACE.MOBILE) {
        const mobilePlayer = doc.querySelector('.html5-video-player');
        return { playerEl: mobilePlayer || null, playerApi: mobilePlayer || null };
      }

      return { playerEl: null, playerApi: null };
    }

    /**
     * Finds the active HTML `<video>` element scoped to the player root.
     * @param {Document} doc
     * @param {Element | null} playerEl
     * @returns {HTMLVideoElement | null}
     */
    function findActiveVideo(doc, playerEl) {
      if (playerEl && typeof playerEl.querySelector === 'function') {
        const scoped =
          playerEl.querySelector('video.video-stream.html5-main-video') ||
          playerEl.querySelector('video.html5-main-video') ||
          playerEl.querySelector('video');
        if (scoped) {
          return scoped;
        }
      }

      if (doc && typeof doc.querySelector === 'function') {
        return doc.querySelector('video.video-stream.html5-main-video');
      }

      return null;
    }

    /**
     * Returns the narrowest available DOM root for initial player discovery.
     * @param {Document} doc
     * @param {string} surface
     * @returns {Element | null}
     */
    function findDiscoveryRoot(doc, surface) {
      if (!doc) {
        return null;
      }

      if (surface === SURFACE.MUSIC) {
        return doc.querySelector('ytmusic-player') || doc.querySelector('ytmusic-app') || doc.body;
      }

      if (surface === SURFACE.MOBILE) {
        return doc.getElementById('player-container-id') || doc.querySelector('ytm-app') || doc.body;
      }

      return (
        doc.getElementById('player') ||
        doc.querySelector('ytd-shorts') ||
        doc.querySelector('ytd-app') ||
        doc.body
      );
    }

    /**
     * Returns the narrow container immediately holding `<video>` so replacement detection
     * does not need to observe the full page.
     * @param {Element | null} playerEl
     * @returns {Element | null}
     */
    function findVideoContainer(playerEl) {
      if (!playerEl || typeof playerEl.querySelector !== 'function') {
        return null;
      }
      return playerEl.querySelector('.html5-video-container') || playerEl;
    }

    /**
     * Extracts raw text from the first matching selector in `root`.
     * @param {ParentNode | null | undefined} root
     * @param {string[]} selectors
     * @returns {string}
     */
    function readFirstText(root, selectors) {
      if (!root || typeof root.querySelector !== 'function') {
        return '';
      }
      for (const selector of selectors) {
        const el = root.querySelector(selector);
        const text = sanitizeRawText(el?.textContent);
        if (text) {
          return text;
        }
      }
      return '';
    }

    /**
     * Extracts YouTube Music player-bar track details (raw title, artist, album, and artwork).
     * Purely read-only DOM inspection scoped to `ytmusic-player-bar` and now-playing art.
     * @param {Document} doc
     * @returns {{ title: string, artist: string, album: string, artwork: string[] }}
     */
    function extractMusicBarInfo(doc) {
      const result = { title: '', artist: '', album: '', artwork: [] };
      if (!doc || typeof doc.querySelector !== 'function') {
        return result;
      }

      const bar = doc.querySelector('ytmusic-player-bar');
      if (bar) {
        result.title = readFirstText(bar, [
          '.content-info-wrapper .title',
          'yt-formatted-string.title',
          '.title',
        ]);

        const bylineEl =
          bar.querySelector('.content-info-wrapper .byline') ||
          bar.querySelector('yt-formatted-string.byline') ||
          bar.querySelector('.subtitle yt-formatted-string');

        if (bylineEl) {
          const links = Array.from(bylineEl.querySelectorAll('a'));
          const artistLinks = [];
          let albumFromLink = '';

          for (const link of links) {
            const text = sanitizeRawText(link.textContent);
            if (!text) {
              continue;
            }
            const href = String(link.getAttribute('href') || '');
            if (
              href.includes('browse/MPREb') ||
              href.includes('browse/FEmusic_library_privately_owned_release_detail')
            ) {
              if (!albumFromLink) {
                albumFromLink = text;
              }
            } else if (href.includes('channel/') || href.includes('browse/UC')) {
              artistLinks.push(text);
            }
          }

          if (artistLinks.length > 0) {
            result.artist = artistLinks.join(', ');
          }
          if (albumFromLink) {
            result.album = albumFromLink;
          }

          // Fallback parsing of bullet-separated subtitle segments: "Artist • Album • 2024"
          if (!result.artist || !result.album) {
            const rawSubtitle = sanitizeRawText(bylineEl.textContent);
            if (rawSubtitle) {
              const segments = rawSubtitle
                .split(/\s*[•·]\s*/)
                .map((part) => sanitizeRawText(part))
                .filter((part) => part && !YEAR_ONLY_RE.test(part) && !STATS_SEGMENT_RE.test(part));

              if (!result.artist && segments[0]) {
                result.artist = segments[0];
              }
              if (!result.album && segments.length >= 2 && segments[1] !== result.artist) {
                result.album = segments[1];
              }
            }
          }
        }

        const barImg = bar.querySelector('img.image, .thumbnail-image-wrapper img, img');
        if (barImg?.src) {
          result.artwork.push(barImg.src);
        }
      }

      const expandedImg = doc.querySelector(
        'ytmusic-player-page ytmusic-player img, ytmusic-now-playing-renderer img'
      );
      if (expandedImg?.src) {
        result.artwork.push(expandedImg.src);
      }

      return result;
    }

    /**
     * Extracts desktop or mobile YouTube DOM fallbacks when player API metadata is missing.
     * @param {Document} doc
     * @param {string} surface
     * @param {boolean} isShorts
     * @returns {{ title: string, artist: string }}
     */
    function extractWatchDomFallback(doc, surface, isShorts) {
      if (!doc) {
        return { title: '', artist: '' };
      }

      if (isShorts) {
        const activeReel = doc.querySelector('ytd-reel-video-renderer[is-active]') || doc;
        return {
          title: readFirstText(activeReel, [
            'yt-shorts-video-title-view-model h2',
            '.ytShortsVideoTitleViewModelShortsVideoTitle',
            'h2.title yt-formatted-string',
            'h2.title',
          ]),
          artist: readFirstText(activeReel, [
            'yt-reel-channel-bar-view-model a',
            'ytd-channel-name a',
            '#channel-name a',
          ]),
        };
      }

      if (surface === SURFACE.MOBILE) {
        return {
          title: readFirstText(doc, [
            'h2.slim-video-information-title',
            '.slim-video-information-title',
            'ytm-slim-video-metadata-section-renderer h2',
          ]),
          artist: readFirstText(doc, [
            '.slim-owner-channel-name',
            'ytm-slim-owner-renderer .slim-owner-bylines a',
          ]),
        };
      }

      return {
        title: readFirstText(doc, [
          'ytd-watch-metadata h1 yt-formatted-string',
          '#above-the-fold #title h1 yt-formatted-string',
          '#title h1 yt-formatted-string',
        ]),
        artist: readFirstText(doc, [
          'ytd-watch-metadata ytd-channel-name a',
          '#above-the-fold ytd-channel-name a',
          '#owner ytd-channel-name a',
        ]),
      };
    }

    /**
     * Checks for active ad overlay elements scoped strictly inside the player root.
     * @param {Element | null} playerEl
     * @returns {boolean}
     */
    function hasScopedAdOverlay(playerEl) {
      if (!playerEl || typeof playerEl.querySelector !== 'function') {
        return false;
      }
      return Boolean(
        playerEl.querySelector(
          '.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout, .ytp-ad-skip-button, .ytp-ad-skip-button-modern'
        )
      );
    }

    /**
     * Checks whether a live badge is actively rendered inside the player root.
     * @param {Element | null} playerEl
     * @returns {boolean}
     */
    function hasScopedLiveBadge(playerEl) {
      if (!playerEl || typeof playerEl.querySelector !== 'function') {
        return false;
      }
      const badge = playerEl.querySelector('.ytp-live-badge');
      if (!badge) {
        return false;
      }
      if (badge.hasAttribute('disabled') || badge.getAttribute('aria-hidden') === 'true') {
        return false;
      }
      return Boolean(playerEl.classList?.contains('ytp-live'));
    }

    /**
     * Creates click helpers for surface-specific playback navigation buttons.
     * Never clicks disabled or hidden buttons.
     * @param {Document} doc
     * @param {Element | null} playerEl
     * @param {string} surface
     */
    function createControlAdapters(doc, playerEl, surface) {
      function clickIfEnabled(el) {
        if (!el || typeof el.click !== 'function') {
          return false;
        }
        if (
          el.disabled === true ||
          el.getAttribute?.('aria-disabled') === 'true' ||
          el.hasAttribute?.('disabled')
        ) {
          return false;
        }
        const style = el.style;
        if (style && (style.display === 'none' || style.visibility === 'hidden')) {
          return false;
        }
        el.click();
        return true;
      }

      return {
        clickNext() {
          if (!doc) {
            return false;
          }
          if (surface === SURFACE.MUSIC) {
            return clickIfEnabled(doc.querySelector('ytmusic-player-bar .next-button'));
          }
          const btn =
            playerEl?.querySelector?.('.ytp-next-button') ||
            doc.querySelector('.ytp-next-button') ||
            (surface === SURFACE.MOBILE
              ? doc.querySelector('.player-controls-middle button[aria-label*="Next"]')
              : null);
          return clickIfEnabled(btn);
        },
        clickPrevious() {
          if (!doc) {
            return false;
          }
          if (surface === SURFACE.MUSIC) {
            return clickIfEnabled(doc.querySelector('ytmusic-player-bar .previous-button'));
          }
          const btn =
            playerEl?.querySelector?.('.ytp-prev-button') ||
            doc.querySelector('.ytp-prev-button') ||
            (surface === SURFACE.MOBILE
              ? doc.querySelector('.player-controls-middle button[aria-label*="Previous"]')
              : null);
          return clickIfEnabled(btn);
        },
        clickShortsNext() {
          if (!doc) {
            return false;
          }
          return clickIfEnabled(doc.querySelector('#navigation-button-down button'));
        },
        clickShortsPrevious() {
          if (!doc) {
            return false;
          }
          return clickIfEnabled(doc.querySelector('#navigation-button-up button'));
        },
      };
    }

    /**
     * Collects a complete, read-only playback and metadata snapshot from YouTube's player API,
     * HTMLVideoElement, and scoped DOM elements.
     *
     * @param {{
     *   doc: Document,
     *   location: Location | string | URL,
     *   surface: string,
     *   playerEl: Element | null,
     *   playerApi: any,
     *   video: HTMLVideoElement | null
     * }} ctx
     */
    function extractPlaybackSnapshot(ctx) {
      const { doc, location, surface, playerEl, playerApi, video } = ctx;
      const isShorts = isShortsUrl(location);
      const urlVideoId = extractVideoIdFromUrl(location);

      const videoData = safeCall(playerApi, 'getVideoData', null);
      const playerResponse = safeCall(playerApi, 'getPlayerResponse', null);
      const adStateCode = safeCall(playerApi, 'getAdState', -1);

      const isAd = detectAdState({
        playerClasses: playerEl?.classList || null,
        adStateCode,
        hasAdOverlay: hasScopedAdOverlay(playerEl),
        videoData,
      });

      const playerVideoId = isValidVideoId(videoData?.video_id)
        ? videoData.video_id.trim()
        : isValidVideoId(playerResponse?.videoDetails?.videoId)
          ? playerResponse.videoDetails.videoId.trim()
          : null;

      const videoDetails =
        playerResponse?.videoDetails &&
        (!playerVideoId || playerResponse.videoDetails.videoId === playerVideoId)
          ? playerResponse.videoDetails
          : null;

      const rawVideoDuration = Number(video?.duration);
      const rawPlayerDuration = Number(safeCall(playerApi, 'getDuration', NaN));
      const duration =
        Number.isFinite(rawVideoDuration) && rawVideoDuration > 0
          ? rawVideoDuration
          : rawVideoDuration === Infinity
            ? Infinity
            : Number.isFinite(rawPlayerDuration) && rawPlayerDuration > 0
              ? rawPlayerDuration
              : rawVideoDuration;

      const rawVideoCurrentTime = Number(video?.currentTime);
      const rawPlayerCurrentTime = Number(safeCall(playerApi, 'getCurrentTime', NaN));
      const currentTime = Number.isFinite(rawVideoCurrentTime)
        ? rawVideoCurrentTime
        : Number.isFinite(rawPlayerCurrentTime)
          ? rawPlayerCurrentTime
          : 0;

      const playbackRate = Number(video?.playbackRate);
      const isLive = detectLiveState({
        duration,
        videoData,
        playerResponse: videoDetails ? { videoDetails } : null,
        hasLiveBadge: hasScopedLiveBadge(playerEl),
      });

      const artwork = [];
      if (Array.isArray(videoDetails?.thumbnail?.thumbnails)) {
        for (const thumb of videoDetails.thumbnail.thumbnails) {
          if (thumb?.url) {
            artwork.push({
              url: thumb.url,
              width: thumb.width,
              height: thumb.height,
            });
          }
        }
      }

      let title = sanitizeRawText(videoData?.title) || sanitizeRawText(videoDetails?.title);
      let artist = sanitizeRawText(videoData?.author) || sanitizeRawText(videoDetails?.author);
      let album = '';
      let hasMusicBarHydrated = true;

      if (surface === SURFACE.MUSIC) {
        const musicBar = extractMusicBarInfo(doc);
        // Trust player bar album/artwork only if title agrees (or player API had no title yet)
        // so we never splice the previous song's album onto a newly loaded track.
        const barMatchesPlayer =
          !title ||
          !musicBar.title ||
          musicBar.title === title;

        if (barMatchesPlayer) {
          if (!title && musicBar.title) {
            title = musicBar.title;
          }
          if (!artist && musicBar.artist) {
            artist = musicBar.artist;
          }
          if (musicBar.album) {
            album = musicBar.album;
          }
          if (musicBar.artwork.length > 0) {
            artwork.unshift(...musicBar.artwork);
          }
          hasMusicBarHydrated = Boolean(musicBar.title && (musicBar.artwork.length > 0 || artwork.length > 0));
        } else {
          hasMusicBarHydrated = false;
        }
      } else if (!title || !artist) {
        // Only pull watch-page DOM fallbacks when the URL video ID agrees with the player
        // (or player hasn't populated an ID yet), preventing stale page headers from leaking.
        const domMatchesTarget = !urlVideoId || !playerVideoId || urlVideoId === playerVideoId;
        if (domMatchesTarget) {
          const domFallback = extractWatchDomFallback(doc, surface, isShorts);
          if (!title && domFallback.title) {
            title = domFallback.title;
          }
          if (!artist && domFallback.artist) {
            artist = domFallback.artist;
          }
        }
      }

      return {
        surface,
        isShorts,
        isAd,
        isLive,
        urlVideoId,
        playerVideoId,
        title,
        artist,
        album,
        artwork,
        hasMusicBarHydrated,
        duration,
        currentTime,
        playbackRate,
        paused: Boolean(video?.paused ?? true),
        ended: Boolean(video?.ended ?? false),
        hasVideo: Boolean(video),
      };
    }

    return {
      findPlayer,
      findActiveVideo,
      findDiscoveryRoot,
      findVideoContainer,
      extractMusicBarInfo,
      createControlAdapters,
      extractPlaybackSnapshot,
    };
  })();

  // =========================================================================
  // src/session-guard.js
  // =========================================================================
  const SessionGuard = (() => {
    const { MEDIA_ACTIONS } = Constants;
    /**
     * Installs a defensive guard on `navigator.mediaSession` (in the page's MAIN world) so that:
     * 1. YouTube's native `setActionHandler` callbacks are captured without being lost.
     * 2. External writes to `metadata` and `setPositionState` can be reconciled against
     *    our live track/ad/livestream state before reaching Firefox's MPRIS bridge.
     * 3. Internal writes from our controller bypass the guard cleanly and always construct
     *    fresh `MediaMetadata` instances.
     *
     * Gracefully degrades to direct passthrough if properties are non-configurable or missing.
     *
     * @param {{
     *   navigatorObj?: Navigator,
     *   MediaSessionCtor?: typeof MediaSession,
     *   MediaMetadataCtor?: typeof MediaMetadata,
     *   hooks?: {
     *     onExternalMetadata?: (incoming: any) => { action: 'block' | 'skip' | 'commit', metadata?: any },
     *     onExternalPositionState?: (incoming: any) => { action: 'block' | 'passthrough' | 'replace', positionResult?: any },
     *     onNativeHandlerChange?: (action: string, handler: Function | null) => void
     *   }
     * }} options
     */
    function installMediaSessionGuard(options = {}) {
      const navigatorObj = options.navigatorObj || globalThis.navigator;
      const mediaSession = navigatorObj?.mediaSession;
      const MediaSessionCtor = options.MediaSessionCtor || globalThis.MediaSession;
      const MediaMetadataCtor = options.MediaMetadataCtor || globalThis.MediaMetadata;
      const hooks = options.hooks || {};

      const nativeHandlers = new Map();
      let installed = false;
      let internalDepth = 0;

      let metadataTarget = null;
      let originalMetadataDesc = null;
      let setPositionStateTarget = null;
      let originalSetPositionState = null;
      let setActionHandlerTarget = null;
      let originalSetActionHandler = null;

      const isSupported = Boolean(mediaSession && typeof MediaMetadataCtor === 'function');

      function runInternal(fn) {
        internalDepth += 1;
        try {
          return fn();
        } finally {
          internalDepth -= 1;
        }
      }

      function findConfigurableDescriptor(obj, prop) {
        const own = Object.getOwnPropertyDescriptor(obj, prop);
        if (own) {
          return { target: obj, descriptor: own };
        }
        const proto = MediaSessionCtor?.prototype || Object.getPrototypeOf(obj);
        if (proto) {
          const protoDesc = Object.getOwnPropertyDescriptor(proto, prop);
          if (protoDesc) {
            return { target: proto, descriptor: protoDesc };
          }
        }
        return { target: null, descriptor: null };
      }

      function writeMetadataRaw(track) {
        if (!isSupported) {
          return false;
        }
        const nextMeta = track
          ? new MediaMetadataCtor({
              title: track.title || '',
              artist: track.artist || '',
              album: track.album || '',
              artwork: Array.isArray(track.artwork)
                ? track.artwork.map((item) => ({
                    src: item.src,
                    sizes: item.sizes || '',
                    type: item.type || '',
                  }))
                : [],
            })
          : null;

        return runInternal(() => {
          if (originalMetadataDesc?.set) {
            originalMetadataDesc.set.call(mediaSession, nextMeta);
          } else {
            mediaSession.metadata = nextMeta;
          }
          return true;
        });
      }

      function writePositionStateRaw(positionResult) {
        if (!mediaSession) {
          return false;
        }
        const fn = originalSetPositionState || mediaSession.setPositionState;
        if (typeof fn !== 'function') {
          return false;
        }
        if (!positionResult || positionResult.kind === 'suppress') {
          return false;
        }

        return runInternal(() => {
          try {
            if (positionResult.kind === 'clear') {
              fn.call(mediaSession);
              return true;
            }
            if (positionResult.kind === 'set' && positionResult.state) {
              fn.call(mediaSession, positionResult.state);
              return true;
            }
          } catch {
            // Never allow MediaSession TypeErrors to break playback on edge-case streams.
          }
          return false;
        });
      }

      function writePlaybackState(state) {
        if (!mediaSession || !state) {
          return false;
        }
        return runInternal(() => {
          try {
            mediaSession.playbackState = state;
            return true;
          } catch {
            return false;
          }
        });
      }

      function setActionHandlerRaw(action, handler) {
        if (!mediaSession) {
          return false;
        }
        const fn = originalSetActionHandler || mediaSession.setActionHandler;
        if (typeof fn !== 'function') {
          return false;
        }
        return runInternal(() => {
          try {
            fn.call(mediaSession, action, handler);
            return true;
          } catch {
            // Unsupported action names throw TypeError in older browsers.
            return false;
          }
        });
      }

      function install() {
        if (!isSupported || installed) {
          return installed;
        }

        // 1. Guard `metadata` setter.
        const metaInfo = findConfigurableDescriptor(mediaSession, 'metadata');
        if (metaInfo.target && metaInfo.descriptor?.configurable && typeof metaInfo.descriptor.set === 'function') {
          metadataTarget = metaInfo.target;
          originalMetadataDesc = metaInfo.descriptor;

          Object.defineProperty(metadataTarget, 'metadata', {
            configurable: true,
            enumerable: originalMetadataDesc.enumerable ?? true,
            get() {
              return originalMetadataDesc.get ? originalMetadataDesc.get.call(this) : undefined;
            },
            set(value) {
              if (internalDepth > 0 || this !== mediaSession || typeof hooks.onExternalMetadata !== 'function') {
                originalMetadataDesc.set.call(this, value);
                return;
              }

              const decision = hooks.onExternalMetadata(value);
              if (!decision || decision.action === 'block' || decision.action === 'skip') {
                return;
              }

              if (decision.action === 'commit') {
                writeMetadataRaw(decision.metadata);
              }
            },
          });
        }

        // 2. Guard `setPositionState`.
        const posInfo = findConfigurableDescriptor(mediaSession, 'setPositionState');
        if (
          posInfo.target &&
          posInfo.descriptor?.configurable &&
          typeof posInfo.descriptor.value === 'function'
        ) {
          setPositionStateTarget = posInfo.target;
          originalSetPositionState = posInfo.descriptor.value;

          Object.defineProperty(setPositionStateTarget, 'setPositionState', {
            configurable: true,
            writable: true,
            enumerable: posInfo.descriptor.enumerable ?? true,
            value: function guardedSetPositionState(state) {
              if (
                internalDepth > 0 ||
                this !== mediaSession ||
                typeof hooks.onExternalPositionState !== 'function'
              ) {
                return originalSetPositionState.apply(this, arguments);
              }

              const decision = hooks.onExternalPositionState(state);
              if (!decision || decision.action === 'passthrough') {
                return originalSetPositionState.apply(this, arguments);
              }
              if (decision.action === 'block') {
                return undefined;
              }
              if (decision.action === 'replace') {
                writePositionStateRaw(decision.positionResult);
                return undefined;
              }
              return undefined;
            },
          });
        }

        // 3. Guard `setActionHandler` to capture YouTube's own handlers without losing our unified bridge.
        const actInfo = findConfigurableDescriptor(mediaSession, 'setActionHandler');
        if (
          actInfo.target &&
          actInfo.descriptor?.configurable &&
          typeof actInfo.descriptor.value === 'function'
        ) {
          setActionHandlerTarget = actInfo.target;
          originalSetActionHandler = actInfo.descriptor.value;

          Object.defineProperty(setActionHandlerTarget, 'setActionHandler', {
            configurable: true,
            writable: true,
            enumerable: actInfo.descriptor.enumerable ?? true,
            value: function guardedSetActionHandler(action, handler) {
              if (internalDepth > 0 || this !== mediaSession) {
                return originalSetActionHandler.call(this, action, handler);
              }

              if (MEDIA_ACTIONS.includes(action)) {
                if (typeof handler === 'function') {
                  nativeHandlers.set(action, handler);
                } else {
                  nativeHandlers.delete(action);
                }
                hooks.onNativeHandlerChange?.(action, typeof handler === 'function' ? handler : null);
                // Keep our unified handler registered instead of letting YouTube clear or clobber it.
                return undefined;
              }

              return originalSetActionHandler.call(this, action, handler);
            },
          });
        }

        installed = true;
        return true;
      }

      function installUnifiedActionHandlers(dispatchForAction) {
        if (!isSupported || typeof dispatchForAction !== 'function') {
          return;
        }
        for (const action of MEDIA_ACTIONS) {
          setActionHandlerRaw(action, (details) => dispatchForAction(action, details));
        }
      }

      function uninstall() {
        if (!installed) {
          return;
        }
        if (metadataTarget && originalMetadataDesc) {
          Object.defineProperty(metadataTarget, 'metadata', originalMetadataDesc);
        }
        if (setPositionStateTarget && originalSetPositionState) {
          Object.defineProperty(setPositionStateTarget, 'setPositionState', {
            configurable: true,
            writable: true,
            enumerable: true,
            value: originalSetPositionState,
          });
        }
        if (setActionHandlerTarget && originalSetActionHandler) {
          Object.defineProperty(setActionHandlerTarget, 'setActionHandler', {
            configurable: true,
            writable: true,
            enumerable: true,
            value: originalSetActionHandler,
          });
        }
        nativeHandlers.clear();
        installed = false;
      }

      return {
        isSupported,
        install,
        uninstall,
        writeMetadata: writeMetadataRaw,
        clearMetadata() {
          return writeMetadataRaw(null);
        },
        writePositionState: writePositionStateRaw,
        writePlaybackState,
        installUnifiedActionHandlers,
        getNativeHandlers() {
          return nativeHandlers;
        },
      };
    }

    return {
      installMediaSessionGuard,
    };
  })();

  // =========================================================================
  // src/controller.js
  // =========================================================================
  const Controller = (() => {
    const { NAV_RETRY_DELAYS_MS, OBSERVER_DEBOUNCE_MS, SPA_EVENTS, SURFACE, VIDEO_EVENTS } = Constants;
    const { dispatchMediaAction } = Actions;
    const { createControlAdapters, extractPlaybackSnapshot, findActiveVideo, findDiscoveryRoot, findPlayer, findVideoContainer } = Extractors;
    const { isPlaceholderTitle, normalizeTrackMetadata, reconcileIncomingMetadata, shouldUpdateMetadata } = Metadata;
    const { computePlaybackState, computePositionState, isDurationMismatch } = Playback;
    const { createNavigationRetryScheduler, createScopedObserverController } = Scheduler;
    const { installMediaSessionGuard } = SessionGuard;
    const { detectSurface, isSupportedYouTubeUrl } = Url;
    /**
     * Creates the event-driven YouTube -> Firefox MediaSession/MPRIS synchronization controller.
     *
     * Key invariants:
     * - Zero busy polling (`setInterval`).
     * - Zero micro-seeking (`video.currentTime = video.currentTime`).
     * - Zero unthrottled document-wide `MutationObserver` scans.
     * - Zero network calls.
     *
     * @param {{
     *   win?: Window,
     *   doc?: Document,
     *   navigatorObj?: Navigator,
     *   MediaSessionCtor?: typeof MediaSession,
     *   MediaMetadataCtor?: typeof MediaMetadata,
     *   MutationObserverCtor?: typeof MutationObserver,
     *   setTimer?: (fn: () => void, ms: number) => any,
     *   clearTimer?: (id: any) => void,
     *   retryDelaysMs?: readonly number[],
     *   observerDebounceMs?: number
     * }} [env]
     */
    function createMprisController(env = {}) {
      const win = env.win || globalThis.window;
      const doc = env.doc || win?.document;
      const navigatorObj = env.navigatorObj || win?.navigator || globalThis.navigator;
      const MutationObserverCtor =
        env.MutationObserverCtor || win?.MutationObserver || globalThis.MutationObserver;
      const setTimer = env.setTimer || ((fn, ms) => (win?.setTimeout || globalThis.setTimeout)(fn, ms));
      const clearTimer = env.clearTimer || ((id) => (win?.clearTimeout || globalThis.clearTimeout)(id));

      const surface = detectSurface(win?.location);

      const state = {
        started: false,
        destroyed: false,
        boundPlayerEl: null,
        boundPlayerApi: null,
        boundVideo: null,
        lastCommitted: null,
        previousCommitted: null,
        lastKnownUrlVideoId: null,
        pendingUrlVideoId: null,
        lastPlaybackState: null,
        lastPositionCleared: false,
        isAdPlaying: false,
        isLive: false,
        actionHandlersInstalled: false,
      };

      let playerClassObserver = null;
      let boundVideoListeners = [];
      let globalDisposers = [];
      const seenSpaEvents = new WeakSet();

      const retryScheduler = createNavigationRetryScheduler({
        delaysMs: env.retryDelaysMs || NAV_RETRY_DELAYS_MS,
        setTimer,
        clearTimer,
      });

      const discoveryObserver = createScopedObserverController({
        MutationObserverCtor,
        delayMs: env.observerDebounceMs ?? OBSERVER_DEBOUNCE_MS,
        setTimer,
        clearTimer,
        onTrigger: () => {
          bindPlayerAndVideo();
          sync({ reason: 'discovery', allowRetry: true });
        },
      });

      const videoContainerObserver = createScopedObserverController({
        MutationObserverCtor,
        delayMs: env.observerDebounceMs ?? OBSERVER_DEBOUNCE_MS,
        setTimer,
        clearTimer,
        onTrigger: () => {
          const rebindChanged = bindPlayerAndVideo();
          if (rebindChanged) {
            sync({ reason: 'video-rebound', allowRetry: true });
          }
        },
      });

      function readCurrentSnapshot() {
        return extractPlaybackSnapshot({
          doc,
          location: win?.location,
          surface,
          playerEl: state.boundPlayerEl,
          playerApi: state.boundPlayerApi,
          video: state.boundVideo,
        });
      }

      function buildTrackFromSnapshot(snapshot) {
        const activeVideoId = resolveActiveVideoId(snapshot);
        if (!activeVideoId && isPlaceholderTitle(snapshot.title)) {
          return null;
        }
        return normalizeTrackMetadata(
          {
            videoId: activeVideoId,
            title: snapshot.title,
            artist: snapshot.artist,
            album: snapshot.album,
            artwork: snapshot.artwork,
          },
          { surface }
        );
      }

      /**
       * Resolves the authoritative active video ID while guarding against SPA navigation races
       * where `location.href` updated before `#movie_player.getVideoData()` switched streams.
       * @param {ReturnType<typeof extractPlaybackSnapshot>} snapshot
       * @returns {string}
       */
      function resolveActiveVideoId(snapshot) {
        const { urlVideoId, playerVideoId } = snapshot;

        // If a navigation explicitly targeted a new URL video ID that the player hasn't loaded yet,
        // wait for playerVideoId to catch up rather than publishing stale player metadata.
        if (
          state.pendingUrlVideoId &&
          urlVideoId === state.pendingUrlVideoId &&
          playerVideoId &&
          playerVideoId !== state.pendingUrlVideoId
        ) {
          return '';
        }

        if (playerVideoId) {
          return playerVideoId;
        }

        if (urlVideoId) {
          return urlVideoId;
        }

        return '';
      }

      function commitMetadata(track) {
        if (!track) {
          return false;
        }
        if (
          state.lastCommitted &&
          state.lastCommitted.videoId &&
          track.videoId &&
          state.lastCommitted.videoId !== track.videoId
        ) {
          state.previousCommitted = state.lastCommitted;
        }
        const wrote = guard.writeMetadata(track);
        if (wrote) {
          state.lastCommitted = track;
        }
        return wrote;
      }

      function pushPlaybackAndPosition(snapshot, options = {}) {
        const { forcePosition = false, overridePosition } = options;

        state.isLive = snapshot.isLive;

        const nextPlaybackState = computePlaybackState({
          hasVideo: snapshot.hasVideo,
          paused: snapshot.paused,
          ended: snapshot.ended,
        });

        if (nextPlaybackState !== state.lastPlaybackState) {
          guard.writePlaybackState(nextPlaybackState);
          state.lastPlaybackState = nextPlaybackState;
        }

        const posDecision = computePositionState({
          duration: snapshot.duration,
          currentTime: overridePosition !== undefined ? overridePosition : snapshot.currentTime,
          playbackRate: snapshot.playbackRate,
          isLive: snapshot.isLive,
          isAd: snapshot.isAd,
        });

        if (posDecision.kind === 'suppress') {
          return;
        }

        if (posDecision.kind === 'clear') {
          if (!state.lastPositionCleared || forcePosition) {
            guard.writePositionState(posDecision);
            state.lastPositionCleared = true;
          }
          return;
        }

        state.lastPositionCleared = false;
        guard.writePositionState(posDecision);
      }

      const guard = installMediaSessionGuard({
        navigatorObj,
        MediaSessionCtor: env.MediaSessionCtor || win?.MediaSession,
        MediaMetadataCtor: env.MediaMetadataCtor || win?.MediaMetadata,
        hooks: {
          onExternalMetadata(incoming) {
            const snapshot = readCurrentSnapshot();
            state.isAdPlaying = snapshot.isAd;
            state.isLive = snapshot.isLive;

            const currentResolved = snapshot.isAd ? null : buildTrackFromSnapshot(snapshot);
            const decision = reconcileIncomingMetadata(incoming, currentResolved, {
              isAdPlaying: snapshot.isAd,
              hasActiveTrack: Boolean(state.boundVideo && !snapshot.ended && state.lastCommitted),
              lastCommitted: state.lastCommitted,
              previousCommitted: state.previousCommitted,
              surface,
            });

            if (decision.action === 'commit') {
              if (decision.metadata) {
                if (
                  state.lastCommitted?.videoId &&
                  decision.metadata.videoId &&
                  state.lastCommitted.videoId !== decision.metadata.videoId
                ) {
                  state.previousCommitted = state.lastCommitted;
                }
                state.lastCommitted = decision.metadata;
              } else {
                state.lastCommitted = null;
              }
            }

            return decision;
          },

          onExternalPositionState(incomingState) {
            const snapshot = readCurrentSnapshot();
            state.isAdPlaying = snapshot.isAd;
            state.isLive = snapshot.isLive;

            if (snapshot.isAd) {
              return { action: 'block' };
            }

            if (snapshot.isLive) {
              if (!state.lastPositionCleared) {
                state.lastPositionCleared = true;
                return {
                  action: 'replace',
                  positionResult: { kind: 'clear', reason: 'livestream' },
                };
              }
              return { action: 'block' };
            }

            if (!incomingState) {
              // Allow clearing only if we don't have a valid active VOD duration.
              if (Number.isFinite(snapshot.duration) && snapshot.duration > 0 && snapshot.hasVideo) {
                return {
                  action: 'replace',
                  positionResult: computePositionState({
                    duration: snapshot.duration,
                    currentTime: snapshot.currentTime,
                    playbackRate: snapshot.playbackRate,
                    isLive: false,
                    isAd: false,
                  }),
                };
              }
              state.lastPositionCleared = true;
              return { action: 'passthrough' };
            }

            // Reject or replace invalid/stale durations written by YouTube during transitions.
            const reportedDuration = Number(incomingState.duration);
            const reportedPosition = Number(incomingState.position);
            const reportedRate = Number(incomingState.playbackRate);
            const invalidExternal =
              !Number.isFinite(reportedDuration) ||
              reportedDuration <= 0 ||
              !Number.isFinite(reportedPosition) ||
              reportedPosition < 0 ||
              reportedPosition > reportedDuration ||
              !Number.isFinite(reportedRate) ||
              reportedRate <= 0 ||
              isDurationMismatch(reportedDuration, snapshot.duration);

            if (invalidExternal) {
              const safe = computePositionState({
                duration: snapshot.duration,
                currentTime: snapshot.currentTime,
                playbackRate: snapshot.playbackRate,
                isLive: snapshot.isLive,
                isAd: false,
              });
              state.lastPositionCleared = safe.kind === 'clear';
              return { action: 'replace', positionResult: safe };
            }

            state.lastPositionCleared = false;
            return { action: 'passthrough' };
          },
        },
      });

      function ensureActionHandlers() {
        if (state.actionHandlersInstalled || !guard.isSupported) {
          return;
        }

        guard.installUnifiedActionHandlers((action, details) => {
          bindPlayerAndVideo();
          const snapshot = readCurrentSnapshot();
          const controls = createControlAdapters(doc, state.boundPlayerEl, surface);

          dispatchMediaAction(action, details, {
            surface,
            isShorts: snapshot.isShorts,
            isAd: snapshot.isAd,
            isLive: snapshot.isLive,
            nativeHandlers: guard.getNativeHandlers(),
            player: state.boundPlayerApi,
            video: state.boundVideo,
            controls,
            onAfterAction({ action: executedAction, targetTime }) {
              if (executedAction === 'pause' || executedAction === 'play') {
                const postSnapshot = readCurrentSnapshot();
                pushPlaybackAndPosition(postSnapshot, { forcePosition: true });
              } else if (
                executedAction === 'seekto' ||
                executedAction === 'seekforward' ||
                executedAction === 'seekbackward'
              ) {
                const postSnapshot = readCurrentSnapshot();
                pushPlaybackAndPosition(postSnapshot, {
                  forcePosition: true,
                  overridePosition: targetTime,
                });
              } else if (executedAction === 'nexttrack' || executedAction === 'previoustrack') {
                scheduleBoundedSync();
              }
            },
          });
        });

        state.actionHandlersInstalled = true;
      }

      function detachVideoListeners() {
        for (const dispose of boundVideoListeners) {
          dispose();
        }
        boundVideoListeners = [];
      }

      function attachVideoListeners(video) {
        detachVideoListeners();
        if (!video || typeof video.addEventListener !== 'function') {
          return;
        }

        const onVideoEvent = (event) => {
          const eventType = event?.type || 'video';
          if (eventType === 'loadedmetadata' || eventType === 'emptied') {
            sync({
              reason: `video:${eventType}`,
              forcePosition: true,
              allowRetry: true,
            });
            return;
          }

          sync({
            reason: `video:${eventType}`,
            forcePosition:
              eventType === 'durationchange' ||
              eventType === 'play' ||
              eventType === 'playing' ||
              eventType === 'pause' ||
              eventType === 'ended' ||
              eventType === 'seeked' ||
              eventType === 'ratechange',
            allowRetry: eventType === 'playing' && surface === SURFACE.MUSIC,
          });
        };

        for (const eventName of VIDEO_EVENTS) {
          video.addEventListener(eventName, onVideoEvent, { passive: true });
          boundVideoListeners.push(() => {
            video.removeEventListener(eventName, onVideoEvent);
          });
        }
      }

      function attachPlayerClassObserver(playerEl) {
        if (playerClassObserver) {
          playerClassObserver.disconnect();
          playerClassObserver = null;
        }
        if (!playerEl || typeof MutationObserverCtor !== 'function') {
          return;
        }

        // Strictly observes ONLY the player root's own `class` attribute (subtree: false)
        // for zero-overhead instant ad-showing / ad-interrupting transitions.
        playerClassObserver = new MutationObserverCtor(() => {
          const snapshot = readCurrentSnapshot();
          const wasAd = state.isAdPlaying;
          state.isAdPlaying = snapshot.isAd;

          if (wasAd && !snapshot.isAd) {
            // Ad finished: force fresh restoration of real track metadata and position state.
            sync({
              reason: 'ad-ended',
              forceMetadata: true,
              forcePosition: true,
              allowRetry: true,
            });
          }
        });

        playerClassObserver.observe(playerEl, {
          attributes: true,
          attributeFilter: ['class'],
          subtree: false,
        });
      }

      /**
       * Binds to the active YouTube player and `<video>` element.
       * Disconnects the broader discovery observer once bound, keeping only narrow observers.
       * @returns {boolean} True if player or video binding changed.
       */
      function bindPlayerAndVideo() {
        if (state.destroyed || !doc) {
          return false;
        }

        const { playerEl, playerApi } = findPlayer(doc, surface, win?.location);
        const video = findActiveVideo(doc, playerEl);

        let changed = false;

        const playerDisconnected = state.boundPlayerEl && state.boundPlayerEl.isConnected === false;
        const videoDisconnected = state.boundVideo && state.boundVideo.isConnected === false;

        if (playerEl !== state.boundPlayerEl || playerApi !== state.boundPlayerApi || playerDisconnected) {
          state.boundPlayerEl = playerEl || null;
          state.boundPlayerApi = playerApi || null;
          attachPlayerClassObserver(state.boundPlayerEl);
          changed = true;
        }

        if (video !== state.boundVideo || videoDisconnected) {
          state.boundVideo = video || null;
          attachVideoListeners(state.boundVideo);
          changed = true;
        }

        if (state.boundPlayerEl && state.boundVideo) {
          // Narrow scope: stop scanning the broader app container once bound.
          discoveryObserver.disconnect();
          const videoContainer = findVideoContainer(state.boundPlayerEl);
          if (videoContainer) {
            videoContainerObserver.observe(videoContainer, {
              childList: true,
              subtree: false,
            });
          }
          ensureActionHandlers();
        } else {
          videoContainerObserver.disconnect();
          const root = findDiscoveryRoot(doc, surface);
          if (root) {
            discoveryObserver.observe(root, {
              childList: true,
              subtree: true,
            });
          }
        }

        return changed;
      }

      /**
       * Synchronizes metadata, playbackState, and positionState from live player state.
       * @param {{
       *   reason?: string,
       *   forceMetadata?: boolean,
       *   forcePosition?: boolean,
       *   allowRetry?: boolean,
       *   onlyIfChanged?: boolean
       * }} [options]
       * @returns {boolean} True when state is fully converged (no further retries needed).
       */
      function sync(options = {}) {
        if (state.destroyed || !guard.isSupported) {
          return true;
        }

        const {
          forceMetadata = false,
          forcePosition = false,
          allowRetry = false,
          onlyIfChanged = false,
        } = options;

        if (!state.boundVideo || state.boundVideo.isConnected === false || !state.boundPlayerEl) {
          bindPlayerAndVideo();
        }

        const snapshot = readCurrentSnapshot();
        const wasAd = state.isAdPlaying;
        state.isAdPlaying = snapshot.isAd;

        // Suppress all metadata/position overwrites while an ad is actively playing.
        if (snapshot.isAd) {
          return false;
        }

        // Track URL transitions so we can detect when player hasn't switched streams yet.
        if (snapshot.urlVideoId !== state.lastKnownUrlVideoId) {
          state.lastKnownUrlVideoId = snapshot.urlVideoId;
          if (snapshot.urlVideoId && snapshot.playerVideoId !== snapshot.urlVideoId) {
            state.pendingUrlVideoId = snapshot.urlVideoId;
          } else {
            state.pendingUrlVideoId = null;
          }
        }

        if (state.pendingUrlVideoId && snapshot.playerVideoId === state.pendingUrlVideoId) {
          state.pendingUrlVideoId = null;
        }

        const waitingForPlayerSwitch = Boolean(
          state.pendingUrlVideoId &&
            snapshot.urlVideoId === state.pendingUrlVideoId &&
            snapshot.playerVideoId &&
            snapshot.playerVideoId !== state.pendingUrlVideoId
        );

        if (waitingForPlayerSwitch) {
          if (allowRetry) {
            scheduleBoundedSync();
          }
          return false;
        }

        const nextTrack = buildTrackFromSnapshot(snapshot);
        const metaDecision = shouldUpdateMetadata(nextTrack, state.lastCommitted);
        const nextPlaybackState = computePlaybackState({
          hasVideo: snapshot.hasVideo,
          paused: snapshot.paused,
          ended: snapshot.ended,
        });

        if (onlyIfChanged) {
          const metadataChanged = metaDecision.shouldUpdate;
          const playbackChanged = nextPlaybackState !== state.lastPlaybackState;
          const adRecovered = wasAd && !snapshot.isAd;
          if (!metadataChanged && !playbackChanged && !adRecovered) {
            return true;
          }
        }

        const shouldCommitMeta =
          nextTrack &&
          !isPlaceholderTitle(nextTrack.title) &&
          (forceMetadata || (wasAd && !snapshot.isAd) || metaDecision.shouldUpdate);

        if (shouldCommitMeta) {
          commitMetadata(nextTrack);
        }

        pushPlaybackAndPosition(snapshot, {
          forcePosition: forcePosition || Boolean(shouldCommitMeta) || (wasAd && !snapshot.isAd),
        });

        const converged =
          Boolean(nextTrack && !isPlaceholderTitle(nextTrack.title)) &&
          (!snapshot.urlVideoId || !nextTrack.videoId || nextTrack.videoId === snapshot.urlVideoId) &&
          (surface !== SURFACE.MUSIC || snapshot.hasMusicBarHydrated);

        if (!converged && allowRetry) {
          scheduleBoundedSync();
        }

        return converged;
      }

      function scheduleBoundedSync() {
        retryScheduler.beginNavigation(() => {
          bindPlayerAndVideo();
          return sync({ reason: 'nav-retry', allowRetry: false });
        });
      }

      function handleNavigationEvent(reason) {
        retryScheduler.cancel();
        bindPlayerAndVideo();
        const converged = sync({ reason, forcePosition: true, allowRetry: false });
        if (!converged) {
          scheduleBoundedSync();
        }
      }

      function addGlobalListener(target, eventName, handler, listenerOptions) {
        if (!target || typeof target.addEventListener !== 'function') {
          return;
        }
        target.addEventListener(eventName, handler, listenerOptions);
        globalDisposers.push(() => {
          target.removeEventListener(eventName, handler, listenerOptions);
        });
      }

      function start() {
        if (state.started || state.destroyed) {
          return false;
        }
        if (!isSupportedYouTubeUrl(win?.location) || !guard.isSupported) {
          return false;
        }

        state.started = true;
        guard.install();
        ensureActionHandlers();

        // Cancel stale retries as soon as a new SPA navigation starts.
        const onNavigateStart = (event) => {
          if (event && typeof event === 'object') {
            if (seenSpaEvents.has(event)) {
              return;
            }
            seenSpaEvents.add(event);
          }
          retryScheduler.cancel();
        };
        addGlobalListener(win, 'yt-navigate-start', onNavigateStart, { passive: true });
        addGlobalListener(doc, 'yt-navigate-start', onNavigateStart, { passive: true });

        // Listen to YouTube SPA / player lifecycle events (deduplicating bubbling events).
        for (const spaEvent of SPA_EVENTS) {
          const handler = (event) => {
            if (event && typeof event === 'object') {
              if (seenSpaEvents.has(event)) {
                return;
              }
              seenSpaEvents.add(event);
            }
            handleNavigationEvent(spaEvent);
          };
          addGlobalListener(win, spaEvent, handler, { passive: true });
          addGlobalListener(doc, spaEvent, handler, { passive: true });
        }

        addGlobalListener(win, 'popstate', () => handleNavigationEvent('popstate'), { passive: true });

        // Re-sync on visibilitychange / pageshow ONLY when track signature or playback state differs.
        addGlobalListener(
          doc,
          'visibilitychange',
          () => {
            if (doc.visibilityState === 'visible') {
              sync({ reason: 'visibilitychange', onlyIfChanged: true, allowRetry: false });
            }
          },
          { passive: true }
        );

        addGlobalListener(
          win,
          'pageshow',
          () => {
            sync({ reason: 'pageshow', onlyIfChanged: true, allowRetry: false });
          },
          { passive: true }
        );

        const bootstrapDom = () => {
          bindPlayerAndVideo();
          sync({ reason: 'init', forcePosition: true, allowRetry: true });
        };

        if (doc?.readyState === 'loading') {
          addGlobalListener(doc, 'DOMContentLoaded', bootstrapDom, { once: true });
        } else {
          bootstrapDom();
        }

        return true;
      }

      function destroy() {
        if (state.destroyed) {
          return;
        }
        state.destroyed = true;
        retryScheduler.cancel();
        discoveryObserver.disconnect();
        videoContainerObserver.disconnect();
        if (playerClassObserver) {
          playerClassObserver.disconnect();
          playerClassObserver = null;
        }
        detachVideoListeners();
        for (const dispose of globalDisposers) {
          dispose();
        }
        globalDisposers = [];
        guard.uninstall();
      }

      return {
        start,
        destroy,
        sync,
        bindPlayerAndVideo,
        getState() {
          return { ...state };
        },
      };
    }

    return {
      createMprisController,
    };
  })();

  // =========================================================================
  // src/main.js
  // =========================================================================
  const Main = (() => {
    const { createMprisController } = Controller;
    const INIT_FLAG = '__ytMprisFixInitialized';

    function bootstrap(win = globalThis.window) {
      if (!win || win[INIT_FLAG]) {
        return null;
      }

      Object.defineProperty(win, INIT_FLAG, {
        value: true,
        configurable: true,
        enumerable: false,
        writable: false,
      });

      const controller = createMprisController({ win, doc: win.document });
      controller.start();
      return controller;
    }

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      bootstrap(window);
    }

    return {
      bootstrap,
    };
  })();

  void Main;
})();
