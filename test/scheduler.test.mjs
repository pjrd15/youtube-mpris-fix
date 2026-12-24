import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNavigationRetryScheduler,
  createScopedObserverController,
} from '../src/scheduler.js';

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();

  function setTimer(fn, delayMs) {
    const id = nextId++;
    timers.set(id, { id, fn, runAt: now + delayMs });
    return id;
  }

  function clearTimer(id) {
    timers.delete(id);
  }

  function advance(ms) {
    const target = now + ms;
    while (true) {
      let earliest = null;
      for (const item of timers.values()) {
        if (item.runAt <= target && (!earliest || item.runAt < earliest.runAt)) {
          earliest = item;
        }
      }
      if (!earliest) {
        break;
      }
      now = earliest.runAt;
      timers.delete(earliest.id);
      earliest.fn();
    }
    now = target;
  }

  return {
    setTimer,
    clearTimer,
    advance,
    pendingCount: () => timers.size,
  };
}

test('navigation retry scheduler cancels stale timers when a newer navigation begins', () => {
  const clock = createFakeClock();
  const scheduler = createNavigationRetryScheduler({
    delaysMs: [100, 250, 500],
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  const events = [];
  const token1 = scheduler.beginNavigation(({ token, attempt }) => {
    events.push(`t${token}:a${attempt}`);
    return false;
  });

  clock.advance(100);
  assert.deepEqual(events, [`t${token1}:a1`]);

  // A second SPA navigation occurs before token1's 250ms & 500ms retries fire.
  const token2 = scheduler.beginNavigation(({ token, attempt }) => {
    events.push(`t${token}:a${attempt}`);
    return attempt === 2; // Converge on attempt 2.
  });

  clock.advance(1000);
  assert.deepEqual(events, [`t${token1}:a1`, `t${token2}:a1`, `t${token2}:a2`]);
  assert.equal(scheduler.hasPending(), false);
  assert.equal(clock.pendingCount(), 0);
});

test('navigation retry scheduler stops all remaining retries on early convergence', () => {
  const clock = createFakeClock();
  const scheduler = createNavigationRetryScheduler({
    delaysMs: [100, 250, 500, 1000],
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  let calls = 0;
  scheduler.beginNavigation(() => {
    calls += 1;
    return true;
  });

  clock.advance(2000);
  assert.equal(calls, 1);
  assert.equal(clock.pendingCount(), 0);
});

test('scoped observer controller debounces bursts and cancels pending callbacks on disconnect', () => {
  const clock = createFakeClock();
  const instances = [];

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = 0;
      instances.push(this);
    }
    observe(target, opts) {
      this.observed.push({ target, opts });
    }
    disconnect() {
      this.disconnected += 1;
    }
    emit() {
      this.cb([]);
    }
  }

  let triggers = 0;
  const controller = createScopedObserverController({
    MutationObserverCtor: FakeMutationObserver,
    delayMs: 150,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onTrigger: () => {
      triggers += 1;
    },
  });

  const playerRoot = { id: 'player' };
  controller.observe(playerRoot, { childList: true, subtree: true });
  assert.equal(controller.isObserving(), true);
  assert.equal(controller.getTarget(), playerRoot);

  // Simulate a burst of 25 DOM mutations over 100ms.
  for (let i = 0; i < 25; i += 1) {
    instances[0].emit();
    clock.advance(4);
  }
  assert.equal(triggers, 0);

  // Coalesces into a single trigger after 150ms quiet period.
  clock.advance(150);
  assert.equal(triggers, 1);

  // Emit again, then disconnect before debounce expires -> callback must NOT fire.
  instances[0].emit();
  clock.advance(50);
  controller.disconnect();
  clock.advance(500);
  assert.equal(triggers, 1);
  assert.equal(controller.isObserving(), false);
  assert.equal(clock.pendingCount(), 0);
});
