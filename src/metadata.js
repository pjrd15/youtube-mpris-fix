import { PLACEHOLDER_TITLES, SURFACE } from './constants.js';
import {
  extractVideoIdFromArtworkUrl,
  normalizeArtworkList,
  pickPrimaryArtworkUrl,
} from './artwork.js';
import { isValidVideoId } from './url.js';

/**
 * Preserves raw metadata text as-is, trimming only leading and trailing whitespace.
 * Never strips tags such as [Lyrics], (Official Video), or "- Topic".
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeRawText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Returns true if the title is empty or a generic YouTube page placeholder.
 * @param {unknown} title
 * @returns {boolean}
 */
export function isPlaceholderTitle(title) {
  const normalized = sanitizeRawText(title).toLowerCase();
  return PLACEHOLDER_TITLES.has(normalized);
}

/**
 * Normalizes extracted track metadata into a canonical immutable record.
 * @param {{ videoId?: string | null, title?: string, artist?: string, album?: string, artwork?: Array<any> }} raw
 * @param {{ surface?: string }} [options]
 */
export function normalizeTrackMetadata(raw, options = {}) {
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
export function buildMetadataSignature(track) {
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
export function shouldUpdateMetadata(nextTrack, lastCommitted) {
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
export function reconcileIncomingMetadata(incoming, currentResolved, state = {}) {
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
