import {
  NAV_RETRY_DELAYS_MS,
  OBSERVER_DEBOUNCE_MS,
  SPA_EVENTS,
  SURFACE,
  VIDEO_EVENTS,
} from './constants.js';
import { dispatchMediaAction } from './actions.js';
import {
  createControlAdapters,
  extractPlaybackSnapshot,
  findActiveVideo,
  findDiscoveryRoot,
  findPlayer,
  findVideoContainer,
} from './extractors.js';
import {
  isPlaceholderTitle,
  normalizeTrackMetadata,
  reconcileIncomingMetadata,
  shouldUpdateMetadata,
} from './metadata.js';
import {
  computePlaybackState,
  computePositionState,
  isDurationMismatch,
} from './playback.js';
import {
  createNavigationRetryScheduler,
  createScopedObserverController,
} from './scheduler.js';
import { installMediaSessionGuard } from './session-guard.js';
import { detectSurface, isSupportedYouTubeUrl } from './url.js';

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
export function createMprisController(env = {}) {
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
