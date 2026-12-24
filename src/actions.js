import {
  DEFAULT_SEEK_OFFSET_SECONDS,
  RESTART_THRESHOLD_SECONDS,
  SURFACE,
} from './constants.js';

/**
 * Clamps a user-requested seek target time into valid media bounds.
 * @param {unknown} targetSeconds
 * @param {unknown} duration
 * @returns {number | null}
 */
export function clampSeekTime(targetSeconds, duration) {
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
export function dispatchMediaAction(action, details, ctx = {}) {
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
