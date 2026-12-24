export const ALLOWED_HOSTS = Object.freeze([
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

export const SURFACE = Object.freeze({
  DESKTOP: 'desktop',
  MOBILE: 'mobile',
  MUSIC: 'music',
  UNKNOWN: 'unknown',
});

export const MEDIA_ACTIONS = Object.freeze([
  'play',
  'pause',
  'nexttrack',
  'previoustrack',
  'seekto',
  'seekforward',
  'seekbackward',
]);

export const VIDEO_EVENTS = Object.freeze([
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

export const SPA_EVENTS = Object.freeze([
  'yt-navigate-finish',
  'yt-page-data-updated',
  'yt-player-updated',
]);

export const NAV_RETRY_DELAYS_MS = Object.freeze([100, 250, 500, 1000]);
export const OBSERVER_DEBOUNCE_MS = 150;
export const DEFAULT_SEEK_OFFSET_SECONDS = 10;
export const MIN_PLAYBACK_RATE = 0.0625;
export const MAX_PLAYBACK_RATE = 16;
export const RESTART_THRESHOLD_SECONDS = 3;
export const DURATION_MISMATCH_TOLERANCE_SECONDS = 2;

export const PLACEHOLDER_TITLES = Object.freeze(
  new Set(['', 'youtube', 'youtube music'])
);
