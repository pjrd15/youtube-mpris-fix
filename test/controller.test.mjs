import test from 'node:test';
import assert from 'node:assert/strict';
import { createMprisController } from '../src/controller.js';

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();

  return {
    setTimer(fn, ms) {
      const id = nextId++;
      timers.set(id, { id, fn, runAt: now + ms });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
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
    },
    pendingCount() {
      return timers.size;
    },
  };
}

class FakeEventTarget {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, fn, opts) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, new Set());
    }
    this._listeners.get(type).add({ fn, once: Boolean(opts?.once) });
  }
  removeEventListener(type, fn) {
    const bucket = this._listeners.get(type);
    if (!bucket) return;
    for (const entry of bucket) {
      if (entry.fn === fn) {
        bucket.delete(entry);
      }
    }
  }
  dispatchEvent(event) {
    const evt = typeof event === 'string' ? { type: event } : event;
    const bucket = this._listeners.get(evt.type);
    if (!bucket) return;
    for (const entry of Array.from(bucket)) {
      if (entry.once) {
        bucket.delete(entry);
      }
      entry.fn(evt);
    }
  }
}

function createFakeMediaEnv(initialHref = 'https://www.youtube.com/watch?v=TRACK000001&list=RDTRACK000001') {
  const clock = createFakeClock();
  const metadataWrites = [];
  const positionWrites = [];
  const registeredActions = new Map();
  const observers = [];

  class FakeMediaMetadata {
    constructor(init = {}) {
      this.title = init.title || '';
      this.artist = init.artist || '';
      this.album = init.album || '';
      this.artwork = Array.isArray(init.artwork) ? init.artwork : [];
    }
  }

  class FakeMediaSession {
    constructor() {
      this._metadata = null;
      this.playbackState = 'none';
    }
    get metadata() {
      return this._metadata;
    }
    set metadata(val) {
      this._metadata = val;
      metadataWrites.push(val);
    }
    setPositionState(state) {
      if (state !== undefined) {
        if (!Number.isFinite(state.duration) || state.duration <= 0) {
          throw new TypeError('Invalid duration');
        }
        if (!Number.isFinite(state.position) || state.position < 0 || state.position > state.duration) {
          throw new TypeError('Invalid position');
        }
        if (state.playbackRate !== undefined && (!Number.isFinite(state.playbackRate) || state.playbackRate <= 0)) {
          throw new TypeError('Invalid playbackRate');
        }
      }
      positionWrites.push(state === undefined ? null : { ...state });
    }
    setActionHandler(action, handler) {
      if (handler) {
        registeredActions.set(action, handler);
      } else {
        registeredActions.delete(action);
      }
    }
  }

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.options = null;
      this.active = false;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      this.active = true;
    }
    disconnect() {
      this.active = false;
    }
    emit(records = []) {
      if (this.active) {
        this.cb(records);
      }
    }
  }

  let currentTimeMutations = 0;
  let videoTime = 0;
  const video = Object.assign(new FakeEventTarget(), {
    isConnected: true,
    duration: 210,
    playbackRate: 1,
    paused: false,
    ended: false,
    playCalls: 0,
    pauseCalls: 0,
    play() {
      this.playCalls += 1;
      this.paused = false;
    },
    pause() {
      this.pauseCalls += 1;
      this.paused = true;
    },
  });
  Object.defineProperty(video, 'currentTime', {
    get() {
      return videoTime;
    },
    set(val) {
      currentTimeMutations += 1;
      videoTime = val;
    },
  });

  const playerClasses = new Set(['html5-video-player', 'playing-mode']);
  let videoData = {
    video_id: 'TRACK000001',
    title: 'First Mix Song [Official Video]',
    author: 'Band One',
    isLive: false,
  };
  let playerResponse = {
    videoDetails: {
      videoId: 'TRACK000001',
      title: 'First Mix Song [Official Video]',
      author: 'Band One',
      isLive: false,
      thumbnail: {
        thumbnails: [
          { url: 'https://i.ytimg.com/vi/TRACK000001/hqdefault.jpg', width: 480, height: 360 },
        ],
      },
    },
  };
  let adStateCode = -1;

  const videoContainer = { tag: 'div', className: 'html5-video-container' };

  const playerEl = {
    id: 'movie_player',
    isConnected: true,
    classList: {
      contains: (c) => playerClasses.has(c),
      add: (c) => playerClasses.add(c),
      remove: (c) => playerClasses.delete(c),
      [Symbol.iterator]: () => playerClasses.values(),
    },
    getVideoData: () => videoData,
    getPlayerResponse: () => playerResponse,
    getAdState: () => adStateCode,
    getDuration: () => video.duration,
    getCurrentTime: () => videoTime,
    nextVideoCalls: 0,
    nextVideo() {
      this.nextVideoCalls += 1;
    },
    seekCalls: [],
    seekTo(t, allowSeekAhead) {
      this.seekCalls.push({ t, allowSeekAhead });
      videoTime = t;
    },
    querySelector(sel) {
      if (sel.includes('video')) return video;
      if (sel === '.html5-video-container') return videoContainer;
      return null;
    },
  };

  let playerMounted = true;
  const appRoot = { id: 'player' };
  const location = { href: initialHref };
  const mediaSession = new FakeMediaSession();

  const doc = Object.assign(new FakeEventTarget(), {
    readyState: 'complete',
    visibilityState: 'visible',
    body: { tag: 'body' },
    documentElement: { tag: 'html' },
    musicBar: null,
    getElementById(id) {
      if (id === 'movie_player') return playerMounted ? playerEl : null;
      if (id === 'player') return appRoot;
      return null;
    },
    querySelector(sel) {
      if (sel === 'ytmusic-player-bar') return this.musicBar;
      if (sel === 'ytmusic-player') return playerMounted ? { playerApi: playerEl } : null;
      if (sel.includes('video') && playerMounted) return video;
      return null;
    },
  });

  const win = Object.assign(new FakeEventTarget(), {
    location,
    document: doc,
    navigator: { mediaSession },
    MediaSession: FakeMediaSession,
    MediaMetadata: FakeMediaMetadata,
    MutationObserver: FakeMutationObserver,
    setTimeout: clock.setTimer,
    clearTimeout: clock.clearTimer,
  });

  return {
    clock,
    win,
    doc,
    location,
    mediaSession,
    video,
    playerEl,
    playerClasses,
    metadataWrites,
    positionWrites,
    registeredActions,
    observers,
    setPlayerMounted(v) {
      playerMounted = v;
    },
    setTrack(next) {
      videoData = {
        video_id: next.videoId,
        title: next.title,
        author: next.artist,
        isLive: Boolean(next.isLive),
      };
      playerResponse = {
        videoDetails: {
          videoId: next.videoId,
          title: next.title,
          author: next.artist,
          isLive: Boolean(next.isLive),
          thumbnail: {
            thumbnails: next.thumbnails || [
              { url: `https://i.ytimg.com/vi/${next.videoId}/hqdefault.jpg`, width: 480, height: 360 },
            ],
          },
        },
      };
      if (next.duration !== undefined) {
        video.duration = next.duration;
      }
      if (next.currentTime !== undefined) {
        videoTime = next.currentTime;
      }
    },
    setAdState(active) {
      adStateCode = active ? 1 : -1;
      if (active) {
        playerClasses.add('ad-showing');
      } else {
        playerClasses.delete('ad-showing');
      }
      const classObs = observers.find((o) => o.target === playerEl && o.options?.attributes);
      classObs?.emit();
    },
    getCurrentTimeMutations() {
      return currentTimeMutations;
    },
  };
}

test('Mix auto-advance across 3 songs pushes fresh MediaMetadata each time with zero micro-seeking', () => {
  const env = createFakeMediaEnv();
  const controller = createMprisController({ win: env.win });
  controller.start();

  assert.equal(env.metadataWrites.length, 1);
  assert.equal(env.metadataWrites[0].title, 'First Mix Song [Official Video]');
  assert.equal(env.metadataWrites[0].artist, 'Band One');
  assert.equal(env.positionWrites.at(-1).duration, 210);

  // Auto-advance to song 2 in Mix (list=RD...).
  env.location.href = 'https://www.youtube.com/watch?v=TRACK000002&list=RDTRACK000001';
  env.setTrack({
    videoId: 'TRACK000002',
    title: 'Second Mix Song (Lyrics)',
    artist: 'Band Two',
    duration: 185,
    currentTime: 0,
  });
  env.video.dispatchEvent('loadedmetadata');

  assert.equal(env.metadataWrites.length, 2);
  assert.notStrictEqual(env.metadataWrites[1], env.metadataWrites[0]);
  assert.equal(env.metadataWrites[1].title, 'Second Mix Song (Lyrics)');
  assert.ok(env.metadataWrites[1].artwork[0].src.includes('TRACK000002'));
  assert.equal(env.positionWrites.at(-1).duration, 185);

  // Stale YouTube callback tries to overwrite metadata back to Song 1 -> MUST BE BLOCKED!
  env.mediaSession.metadata = new env.win.MediaMetadata({
    title: 'First Mix Song [Official Video]',
    artist: 'Band One',
    artwork: [{ src: 'https://i.ytimg.com/vi/TRACK000001/hqdefault.jpg' }],
  });
  assert.equal(env.metadataWrites.length, 2);
  assert.equal(env.mediaSession.metadata.title, 'Second Mix Song (Lyrics)');

  // Auto-advance to song 3.
  env.location.href = 'https://www.youtube.com/watch?v=TRACK000003&list=RDTRACK000001';
  env.setTrack({
    videoId: 'TRACK000003',
    title: 'Third Mix Song',
    artist: 'Band Three',
    duration: 240,
    currentTime: 0,
  });
  env.video.dispatchEvent('loadedmetadata');

  assert.equal(env.metadataWrites.length, 3);
  assert.equal(env.metadataWrites[2].title, 'Third Mix Song');
  assert.equal(env.positionWrites.at(-1).duration, 240);
  assert.equal(env.getCurrentTimeMutations(), 0, 'must never micro-seek video.currentTime');

  controller.destroy();
});

test('SPA navigation race waits for player to catch up and cancels stale retries on next navigation', () => {
  const env = createFakeMediaEnv();
  const controller = createMprisController({ win: env.win });
  controller.start();
  assert.equal(env.metadataWrites.length, 1);

  // User clicks Video 2: URL updates first, player STILL reports Video 1!
  env.location.href = 'https://www.youtube.com/watch?v=TRACK000002';
  env.win.dispatchEvent({ type: 'yt-navigate-finish' });
  assert.equal(env.metadataWrites.length, 1, 'should not push stale track during race');

  // Before Video 2 even finishes loading, user clicks Video 3!
  env.clock.advance(50);
  env.win.dispatchEvent({ type: 'yt-navigate-start' });
  env.location.href = 'https://www.youtube.com/watch?v=TRACK000003';
  env.win.dispatchEvent({ type: 'yt-navigate-finish' });

  // At 150ms, player catches up to Video 3.
  env.clock.advance(100);
  env.setTrack({
    videoId: 'TRACK000003',
    title: 'Third Video After Fast Click',
    artist: 'Creator Three',
    duration: 300,
  });
  env.clock.advance(200);

  assert.equal(env.metadataWrites.length, 2);
  assert.equal(env.metadataWrites[1].title, 'Third Video After Fast Click');
  assert.equal(env.clock.pendingCount(), 0, 'all retry timers cleared after convergence');

  controller.destroy();
});

test('ad playback preserves real track metadata and cleanly restores after ad ends', () => {
  const env = createFakeMediaEnv();
  const controller = createMprisController({ win: env.win });
  controller.start();

  const initialMetadataCount = env.metadataWrites.length;
  const initialPositionCount = env.positionWrites.length;

  // Ad interrupts playback.
  env.setAdState(true);

  // YouTube tries to write ad metadata and 15s ad duration -> both must be suppressed!
  env.mediaSession.metadata = new env.win.MediaMetadata({
    title: 'Sponsored Ad 1 of 2',
    artist: 'Ad Network',
    artwork: [],
  });
  env.mediaSession.setPositionState({ duration: 15, position: 2, playbackRate: 1 });

  assert.equal(env.metadataWrites.length, initialMetadataCount);
  assert.equal(env.positionWrites.length, initialPositionCount);
  assert.equal(env.mediaSession.metadata.title, 'First Mix Song [Official Video]');

  // Ad ends -> real track metadata & position are freshly restored!
  env.setAdState(false);
  assert.equal(env.metadataWrites.length, initialMetadataCount + 1);
  assert.equal(env.mediaSession.metadata.title, 'First Mix Song [Official Video]');
  assert.equal(env.positionWrites.at(-1).duration, 210);

  controller.destroy();
});

test('livestream clears setPositionState cleanly without throwing or micro-seeking', () => {
  const env = createFakeMediaEnv('https://www.youtube.com/live/LIVE0000001');
  env.setTrack({
    videoId: 'LIVE0000001',
    title: 'lofi hip hop radio - beats to relax/study to',
    artist: 'Lofi Girl',
    isLive: true,
    duration: Infinity,
    currentTime: 1234,
  });

  const controller = createMprisController({ win: env.win });
  controller.start();

  assert.equal(env.mediaSession.metadata.title, 'lofi hip hop radio - beats to relax/study to');
  assert.equal(env.positionWrites.at(-1), null, 'livestream clears position state');
  assert.equal(env.getCurrentTimeMutations(), 0);

  // External YouTube call trying to pass bogus live duration is safely blocked/cleared.
  assert.doesNotThrow(() => {
    env.mediaSession.setPositionState({ duration: 0, position: 0, playbackRate: 1 });
  });

  controller.destroy();
});

test('visibilitychange and pageshow are strict no-ops when track and playback state are unchanged', () => {
  const env = createFakeMediaEnv();
  const controller = createMprisController({ win: env.win });
  controller.start();

  const metaCountBefore = env.metadataWrites.length;
  const posCountBefore = env.positionWrites.length;

  env.doc.visibilityState = 'visible';
  env.doc.dispatchEvent('visibilitychange');
  env.win.dispatchEvent('pageshow');

  assert.equal(env.metadataWrites.length, metaCountBefore);
  assert.equal(env.positionWrites.length, posCountBefore);

  // Change playback state to paused -> visibilitychange now detects the diff and syncs!
  env.video.paused = true;
  env.doc.dispatchEvent('visibilitychange');
  assert.equal(env.mediaSession.playbackState, 'paused');

  controller.destroy();
});

test('discovery observer disconnects once player and video bind and never observes documentElement', () => {
  const env = createFakeMediaEnv();
  env.setPlayerMounted(false);

  const controller = createMprisController({ win: env.win });
  controller.start();

  const discoveryObs = env.observers.find((o) => o.target === env.doc.getElementById('player'));
  assert.ok(discoveryObs, 'discovery observer should scope to #player root');
  assert.equal(
    env.observers.some((o) => o.target === env.doc.documentElement),
    false,
    'must never observe document.documentElement'
  );
  assert.equal(discoveryObs.active, true);

  // Mount player and fire a burst of mutations -> debounced bind disconnects discovery observer.
  env.setPlayerMounted(true);
  discoveryObs.emit();
  discoveryObs.emit();
  env.clock.advance(200);

  assert.equal(discoveryObs.active, false, 'discovery observer must disconnect once bound');
  assert.equal(env.mediaSession.metadata.title, 'First Mix Song [Official Video]');

  controller.destroy();
});

test('YouTube Music extracts album and upgraded high-res square artwork cleanly', () => {
  const env = createFakeMediaEnv('https://music.youtube.com/');
  env.setTrack({
    videoId: 'MUSICTRACK1',
    title: 'Midnight City',
    artist: 'M83',
    duration: 243,
    currentTime: 12,
    thumbnails: [],
  });
  env.doc.musicBar = {
    querySelector(sel) {
      if (sel.includes('.title')) {
        return { textContent: 'Midnight City' };
      }
      if (sel.includes('.byline') || sel.includes('.subtitle')) {
        return {
          textContent: 'M83 • Hurry Up, We\'re Dreaming • 2011',
          querySelectorAll() {
            return [
              { textContent: 'M83', getAttribute: () => 'channel/UC123' },
              { textContent: "Hurry Up, We're Dreaming", getAttribute: () => 'browse/MPREb_abc' },
            ];
          },
        };
      }
      if (sel.includes('img')) {
        return { src: 'https://lh3.googleusercontent.com/albumart123=w60-h60-l90-rj' };
      }
      return null;
    },
  };

  const controller = createMprisController({ win: env.win });
  controller.start();

  assert.equal(env.mediaSession.metadata.title, 'Midnight City');
  assert.equal(env.mediaSession.metadata.artist, 'M83');
  assert.equal(env.mediaSession.metadata.album, "Hurry Up, We're Dreaming");
  assert.equal(
    env.mediaSession.metadata.artwork[0].src,
    'https://lh3.googleusercontent.com/albumart123=w544-h544-l90-rj'
  );

  controller.destroy();
});

test('YouTube native setActionHandler registration is captured without double-skipping', () => {
  const env = createFakeMediaEnv();
  const controller = createMprisController({ win: env.win });
  controller.start();

  let ytNextCalls = 0;
  // Simulate YouTube registering its own nexttrack handler after our script initialized.
  env.mediaSession.setActionHandler('nexttrack', () => {
    ytNextCalls += 1;
  });

  // Trigger MPRIS nexttrack via Firefox's registered handler.
  const mprisNext = env.registeredActions.get('nexttrack');
  assert.equal(typeof mprisNext, 'function');
  mprisNext({});

  assert.equal(ytNextCalls, 1);
  assert.equal(env.playerEl.nextVideoCalls, 0, 'must not double-skip via player.nextVideo()');

  controller.destroy();
});
