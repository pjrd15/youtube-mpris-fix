import { MEDIA_ACTIONS } from './constants.js';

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
export function installMediaSessionGuard(options = {}) {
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
