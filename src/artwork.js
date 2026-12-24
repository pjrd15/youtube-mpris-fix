import { SURFACE } from './constants.js';
import { isValidVideoId } from './url.js';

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
export function normalizeArtworkUrl(rawUrl) {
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
export function upgradeMusicArtworkUrl(url) {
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
export function inferArtworkMimeType(url) {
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
export function parseArtworkArea(sizes) {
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
export function inferArtworkSizes(url, width, height) {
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
export function buildFallbackArtwork(videoId) {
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
export function extractVideoIdFromArtworkUrl(url) {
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
export function normalizeArtworkList(candidates, options = {}) {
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
export function pickPrimaryArtworkUrl(artworkList) {
  if (!Array.isArray(artworkList) || artworkList.length === 0) {
    return '';
  }
  return artworkList[0]?.src || '';
}
