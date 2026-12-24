import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampPlaybackRate,
  computePlaybackState,
  computePositionState,
  detectAdState,
  detectLiveState,
  isDurationMismatch,
} from '../src/playback.js';

test('clampPlaybackRate guarantees positive finite bounds for setPositionState', () => {
  assert.equal(clampPlaybackRate(1), 1);
  assert.equal(clampPlaybackRate(1.5), 1.5);
  assert.equal(clampPlaybackRate(0), 1);
  assert.equal(clampPlaybackRate(-2), 1);
  assert.equal(clampPlaybackRate(NaN), 1);
  assert.equal(clampPlaybackRate(Infinity), 1);
  assert.equal(clampPlaybackRate(0.01), 0.0625);
  assert.equal(clampPlaybackRate(64), 16);
});

test('detectLiveState detects active livestreams without misclassifying past livestream VODs', () => {
  assert.equal(detectLiveState({ videoData: { isLive: true }, duration: 1000 }), true);
  assert.equal(
    detectLiveState({ playerResponse: { videoDetails: { isLive: true } }, duration: 500 }),
    true
  );
  assert.equal(detectLiveState({ duration: Infinity }), true);
  assert.equal(detectLiveState({ hasLiveBadge: true, duration: 300 }), true);

  // Completed livestream VOD: isLiveContent=true, isLive=false, finite duration.
  assert.equal(
    detectLiveState({
      duration: 7200,
      videoData: { isLive: false },
      playerResponse: { videoDetails: { isLive: false, isLiveContent: true } },
      hasLiveBadge: false,
    }),
    false
  );
});

test('computePositionState clears safely on livestreams and invalid durations without throwing', () => {
  assert.deepEqual(
    computePositionState({ duration: Infinity, currentTime: 42, playbackRate: 1, isLive: true }),
    { kind: 'clear', reason: 'livestream' }
  );
  assert.deepEqual(
    computePositionState({ duration: NaN, currentTime: 0, playbackRate: 1, isLive: false }),
    { kind: 'clear', reason: 'invalid-duration' }
  );
  assert.deepEqual(
    computePositionState({ duration: 0, currentTime: 0, playbackRate: 1, isLive: false }),
    { kind: 'clear', reason: 'invalid-duration' }
  );
  assert.deepEqual(
    computePositionState({ duration: -10, currentTime: 0, playbackRate: 1, isLive: false }),
    { kind: 'clear', reason: 'invalid-duration' }
  );
});

test('computePositionState suppresses during ads and clamps position/rate on VODs', () => {
  assert.deepEqual(
    computePositionState({ duration: 15, currentTime: 5, playbackRate: 1, isAd: true }),
    { kind: 'suppress', reason: 'ad-playing' }
  );

  // Overshooting currentTime (e.g. 240.05 > 240) must clamp to duration so setPositionState never throws.
  assert.deepEqual(
    computePositionState({ duration: 240, currentTime: 240.05, playbackRate: 1.25 }),
    {
      kind: 'set',
      state: { duration: 240, playbackRate: 1.25, position: 240 },
    }
  );

  assert.deepEqual(
    computePositionState({ duration: 180, currentTime: -3, playbackRate: 0 }),
    {
      kind: 'set',
      state: { duration: 180, playbackRate: 1, position: 0 },
    }
  );
});

test('detectAdState detects ad-showing, ad-interrupting, getAdState()===1, overlay, and videoData flags', () => {
  assert.equal(detectAdState({ playerClasses: ['html5-video-player', 'ad-showing'] }), true);
  assert.equal(detectAdState({ playerClasses: ['ad-interrupting'] }), true);
  assert.equal(detectAdState({ adStateCode: 1 }), true);
  assert.equal(detectAdState({ hasAdOverlay: true }), true);
  assert.equal(detectAdState({ videoData: { isAd: true } }), true);
  assert.equal(
    detectAdState({
      playerClasses: ['html5-video-player', 'playing-mode'],
      adStateCode: -1,
      hasAdOverlay: false,
      videoData: { isAd: false },
    }),
    false
  );
});

test('computePlaybackState and isDurationMismatch work accurately', () => {
  assert.equal(computePlaybackState({ hasVideo: false, paused: false }), 'none');
  assert.equal(computePlaybackState({ hasVideo: true, paused: false, ended: false }), 'playing');
  assert.equal(computePlaybackState({ hasVideo: true, paused: true, ended: false }), 'paused');
  assert.equal(computePlaybackState({ hasVideo: true, paused: false, ended: true }), 'paused');

  assert.equal(isDurationMismatch(180, 240), true);
  assert.equal(isDurationMismatch(239.5, 240), false);
  assert.equal(isDurationMismatch(180, NaN), false);
});
