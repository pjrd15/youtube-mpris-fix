import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUNDLE_PATH = path.resolve(__dirname, '..', 'dist', 'content.js');

test('built dist/content.js executes cleanly in MAIN-world sandbox and syncs metadata', () => {
  const bundleCode = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const metadataWrites = [];
  const positionWrites = [];
  const handlers = new Map();

  class FakeMediaMetadata {
    constructor(init = {}) {
      this.title = init.title || '';
      this.artist = init.artist || '';
      this.album = init.album || '';
      this.artwork = init.artwork || [];
    }
  }

  class FakeMediaSession {
    constructor() {
      this._meta = null;
      this.playbackState = 'none';
    }
    get metadata() {
      return this._meta;
    }
    set metadata(v) {
      this._meta = v;
      metadataWrites.push(v);
    }
    setPositionState(s) {
      positionWrites.push(s === undefined ? null : { ...s });
    }
    setActionHandler(action, fn) {
      handlers.set(action, fn);
    }
  }

  const video = {
    isConnected: true,
    duration: 195,
    currentTime: 12,
    playbackRate: 1,
    paused: false,
    ended: false,
    addEventListener() {},
    removeEventListener() {},
  };

  const playerEl = {
    id: 'movie_player',
    isConnected: true,
    classList: { contains: () => false, [Symbol.iterator]: () => [][Symbol.iterator]() },
    getVideoData: () => ({
      video_id: 'dQw4w9WgXcQ',
      title: 'Bundled Track [Official Video]',
      author: 'Channel Name',
      isLive: false,
    }),
    getPlayerResponse: () => ({
      videoDetails: {
        videoId: 'dQw4w9WgXcQ',
        title: 'Bundled Track [Official Video]',
        author: 'Channel Name',
        isLive: false,
        thumbnail: {
          thumbnails: [
            { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', width: 480, height: 360 },
          ],
        },
      },
    }),
    getAdState: () => -1,
    getDuration: () => 195,
    getCurrentTime: () => 12,
    querySelector: (sel) => (sel.includes('video') ? video : null),
  };

  const doc = {
    readyState: 'complete',
    visibilityState: 'visible',
    body: {},
    addEventListener() {},
    removeEventListener() {},
    getElementById: (id) => (id === 'movie_player' ? playerEl : null),
    querySelector: () => null,
  };

  const mediaSession = new FakeMediaSession();
  const win = {
    location: { href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    document: doc,
    navigator: { mediaSession },
    MediaSession: FakeMediaSession,
    MediaMetadata: FakeMediaMetadata,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };

  const context = vm.createContext({
    window: win,
    document: doc,
    navigator: win.navigator,
    MediaSession: FakeMediaSession,
    MediaMetadata: FakeMediaMetadata,
    MutationObserver: win.MutationObserver,
    URL,
    URLSearchParams,
    Set,
    Map,
    WeakSet,
    Object,
    Array,
    Number,
    Math,
    String,
    Boolean,
    JSON,
    setTimeout,
    clearTimeout,
  });
  context.globalThis = context;

  vm.runInContext(bundleCode, context, { filename: 'dist/content.js' });

  assert.equal(win.__ytMprisFixInitialized, true);
  assert.equal(metadataWrites.length, 1);
  assert.equal(metadataWrites[0].title, 'Bundled Track [Official Video]');
  assert.equal(metadataWrites[0].artist, 'Channel Name');
  assert.equal(metadataWrites[0].artwork[0].src, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  assert.deepEqual(positionWrites[0], { duration: 195, playbackRate: 1, position: 12 });
  assert.equal(handlers.size, 7);
});
