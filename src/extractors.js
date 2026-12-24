import { SURFACE } from './constants.js';
import { sanitizeRawText } from './metadata.js';
import { detectAdState, detectLiveState } from './playback.js';
import { extractVideoIdFromUrl, isShortsUrl, isValidVideoId } from './url.js';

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
export function findPlayer(doc, surface, location) {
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
export function findActiveVideo(doc, playerEl) {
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
export function findDiscoveryRoot(doc, surface) {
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
export function findVideoContainer(playerEl) {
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
export function extractMusicBarInfo(doc) {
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
export function createControlAdapters(doc, playerEl, surface) {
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
export function extractPlaybackSnapshot(ctx) {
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
