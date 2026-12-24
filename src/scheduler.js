import { NAV_RETRY_DELAYS_MS, OBSERVER_DEBOUNCE_MS } from './constants.js';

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
export function createNavigationRetryScheduler(options = {}) {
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
export function createDebouncedTask(options) {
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
export function createScopedObserverController(options) {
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
