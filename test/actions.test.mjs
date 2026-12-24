import test from 'node:test';
import assert from 'node:assert/strict';
import { SURFACE } from '../src/constants.js';
import { clampSeekTime, dispatchMediaAction } from '../src/actions.js';

test('clampSeekTime clamps cleanly to [0, duration]', () => {
  assert.equal(clampSeekTime(45, 120), 45);
  assert.equal(clampSeekTime(-10, 120), 0);
  assert.equal(clampSeekTime(150, 120), 120);
  assert.equal(clampSeekTime(NaN, 120), null);
});

test('nexttrack delegates exclusively to native YouTube handler to prevent double-skips', () => {
  let nativeCalls = 0;
  let playerCalls = 0;
  let domCalls = 0;

  const nativeHandlers = new Map([
    [
      'nexttrack',
      () => {
        nativeCalls += 1;
      },
    ],
  ]);

  const result = dispatchMediaAction('nexttrack', {}, {
    surface: SURFACE.DESKTOP,
    nativeHandlers,
    player: {
      nextVideo() {
        playerCalls += 1;
      },
    },
    controls: {
      clickNext() {
        domCalls += 1;
        return true;
      },
    },
  });

  assert.deepEqual(result, { handled: true, source: 'native' });
  assert.equal(nativeCalls, 1);
  assert.equal(playerCalls, 0);
  assert.equal(domCalls, 0);
});

test('nexttrack falls back to player.nextVideo on Mix/playlist and to music control on YouTube Music', () => {
  let playerNextCalls = 0;
  const desktopResult = dispatchMediaAction('nexttrack', {}, {
    surface: SURFACE.DESKTOP,
    nativeHandlers: new Map(),
    player: {
      nextVideo() {
        playerNextCalls += 1;
      },
    },
  });
  assert.deepEqual(desktopResult, { handled: true, source: 'player' });
  assert.equal(playerNextCalls, 1);

  let musicButtonClicks = 0;
  let musicPlayerCalls = 0;
  const musicResult = dispatchMediaAction('nexttrack', {}, {
    surface: SURFACE.MUSIC,
    nativeHandlers: new Map(),
    player: {
      nextVideo() {
        musicPlayerCalls += 1;
      },
    },
    controls: {
      clickNext() {
        musicButtonClicks += 1;
        return true;
      },
    },
  });
  assert.deepEqual(musicResult, { handled: true, source: 'music-control' });
  assert.equal(musicButtonClicks, 1);
  assert.equal(musicPlayerCalls, 0);
});

test('previoustrack uses previousVideo inside playlists and restarts standalone videos past 3s', () => {
  let prevCalls = 0;
  let seekTarget = null;

  const playlistRes = dispatchMediaAction('previoustrack', {}, {
    surface: SURFACE.DESKTOP,
    nativeHandlers: new Map(),
    player: {
      getPlaylistIndex: () => 2,
      previousVideo: () => {
        prevCalls += 1;
      },
      seekTo: (t) => {
        seekTarget = t;
      },
    },
    video: { currentTime: 45, duration: 200 },
  });
  assert.equal(playlistRes.source, 'player');
  assert.equal(prevCalls, 1);
  assert.equal(seekTarget, null);

  const standaloneRes = dispatchMediaAction('previoustrack', {}, {
    surface: SURFACE.DESKTOP,
    nativeHandlers: new Map(),
    player: {
      getPlaylistIndex: () => -1,
      seekTo: (t) => {
        seekTarget = t;
      },
    },
    video: { currentTime: 18, duration: 200 },
    controls: { clickPrevious: () => false },
  });
  assert.equal(standaloneRes.source, 'restart-player');
  assert.equal(seekTarget, 0);
});

test('seekto, seekforward, and seekbackward clamp safely and suppress during ads and livestreams', () => {
  const seeks = [];
  const player = {
    seekTo(target, allowSeekAhead) {
      seeks.push({ target, allowSeekAhead });
    },
  };
  const video = { currentTime: 50, duration: 100 };

  const resTo = dispatchMediaAction('seekto', { seekTime: 120, fastSeek: false }, {
    nativeHandlers: new Map(),
    player,
    video,
  });
  assert.deepEqual(resTo, { handled: true, source: 'player', targetTime: 100 });

  const resFwd = dispatchMediaAction('seekforward', { seekOffset: 15 }, {
    nativeHandlers: new Map(),
    player,
    video,
  });
  assert.deepEqual(resFwd, { handled: true, source: 'player', targetTime: 65 });

  const resBack = dispatchMediaAction('seekbackward', {}, {
    nativeHandlers: new Map(),
    player,
    video,
  });
  assert.deepEqual(resBack, { handled: true, source: 'player', targetTime: 40 });

  assert.equal(seeks.length, 3);
  assert.deepEqual(seeks[0], { target: 100, allowSeekAhead: true });
  assert.deepEqual(seeks[1], { target: 65, allowSeekAhead: true });
  assert.deepEqual(seeks[2], { target: 40, allowSeekAhead: true });

  // Suppressed on livestreams and ads.
  assert.equal(
    dispatchMediaAction('seekto', { seekTime: 20 }, { isLive: true, player, video }).handled,
    false
  );
  assert.equal(
    dispatchMediaAction('seekforward', { seekOffset: 10 }, { isAd: true, player, video }).handled,
    false
  );
});
