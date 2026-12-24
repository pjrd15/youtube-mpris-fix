import {
  DURATION_MISMATCH_TOLERANCE_SECONDS,
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
} from './constants.js';

/**
 * Clamps playbackRate to a safe positive finite range so `setPositionState` never throws.
 * @param {unknown} rate
 * @returns {number}
 */
export function clampPlaybackRate(rate) {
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
export function detectAdState(signals = {}) {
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
export function detectLiveState(signals = {}) {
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
export function computePositionState(input = {}) {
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
export function computePlaybackState(input = {}) {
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
export function isDurationMismatch(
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
