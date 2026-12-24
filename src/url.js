import { SURFACE } from './constants.js';

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Validates a standard 11-character YouTube video identifier.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidVideoId(value) {
  return typeof value === 'string' && YOUTUBE_VIDEO_ID_RE.test(value.trim());
}

/**
 * Safely parses a URL string or Location-like object.
 * @param {string | URL | { href?: string, hostname?: string, pathname?: string, search?: string, hash?: string } | null | undefined} input
 * @returns {URL | null}
 */
export function parseUrlSafe(input) {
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
export function detectSurface(input) {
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
export function isEmbedUrl(input) {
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
export function isShortsUrl(input) {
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
export function isSupportedYouTubeUrl(input) {
  return detectSurface(input) !== SURFACE.UNKNOWN && !isEmbedUrl(input);
}

/**
 * Extracts a validated 11-character YouTube video ID from supported YouTube URLs.
 * Supports /watch?v=..., /shorts/<id>, /live/<id>, and legacy mobile hash watch URLs.
 * Explicitly rejects unsupported hosts and /embed/ URLs.
 * @param {string | URL | object | null | undefined} input
 * @returns {string | null}
 */
export function extractVideoIdFromUrl(input) {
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
export function extractPlaylistIdFromUrl(input) {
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
export function isMixUrl(input) {
  const listId = extractPlaylistIdFromUrl(input);
  return Boolean(listId && listId.startsWith('RD'));
}
