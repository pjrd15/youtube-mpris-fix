import test from 'node:test';
import assert from 'node:assert/strict';
import { SURFACE } from '../src/constants.js';
import {
  detectSurface,
  extractPlaylistIdFromUrl,
  extractVideoIdFromUrl,
  isEmbedUrl,
  isMixUrl,
  isShortsUrl,
  isSupportedYouTubeUrl,
  isValidVideoId,
} from '../src/url.js';

test('isValidVideoId validates 11-character YouTube IDs strictly', () => {
  assert.equal(isValidVideoId('dQw4w9WgXcQ'), true);
  assert.equal(isValidVideoId('aB3_-9xY01Z'), true);
  assert.equal(isValidVideoId('short'), false);
  assert.equal(isValidVideoId('too-long-video-id'), false);
  assert.equal(isValidVideoId('invalid$id!'), false);
  assert.equal(isValidVideoId(null), false);
});

test('detectSurface identifies www, m, and music YouTube hosts only', () => {
  assert.equal(detectSurface('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), SURFACE.DESKTOP);
  assert.equal(detectSurface('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), SURFACE.MOBILE);
  assert.equal(detectSurface('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), SURFACE.MUSIC);
  assert.equal(detectSurface('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), SURFACE.UNKNOWN);
  assert.equal(detectSurface('https://youtu.be/dQw4w9WgXcQ'), SURFACE.UNKNOWN);
  assert.equal(detectSurface('https://example.com/watch?v=dQw4w9WgXcQ'), SURFACE.UNKNOWN);
});

test('extractVideoIdFromUrl parses watch, Mix, mobile, Shorts, live, and music URLs', () => {
  assert.equal(
    extractVideoIdFromUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ&start_radio=1'),
    'dQw4w9WgXcQ'
  );
  assert.equal(
    extractVideoIdFromUrl('https://m.youtube.com/watch?v=9bZkp7q19f0&index=3'),
    '9bZkp7q19f0'
  );
  assert.equal(
    extractVideoIdFromUrl('https://m.youtube.com/#/watch?v=9bZkp7q19f0'),
    '9bZkp7q19f0'
  );
  assert.equal(
    extractVideoIdFromUrl('https://www.youtube.com/shorts/aqz-KE-bpKQ?feature=share'),
    'aqz-KE-bpKQ'
  );
  assert.equal(
    extractVideoIdFromUrl('https://m.youtube.com/shorts/aqz-KE-bpKQ/'),
    'aqz-KE-bpKQ'
  );
  assert.equal(
    extractVideoIdFromUrl('https://www.youtube.com/live/jfKfPfyJRdk?si=abc'),
    'jfKfPfyJRdk'
  );
  assert.equal(
    extractVideoIdFromUrl('https://music.youtube.com/watch?v=kJQP7kiw5Fk&list=RDAMVMkJQP7kiw5Fk'),
    'kJQP7kiw5Fk'
  );
  assert.equal(extractVideoIdFromUrl('https://music.youtube.com/'), null);
  assert.equal(extractVideoIdFromUrl('https://music.youtube.com/playlist?list=PL12345'), null);
});

test('embed URLs and unsupported domains are rejected', () => {
  assert.equal(isEmbedUrl('https://www.youtube.com/embed/dQw4w9WgXcQ'), true);
  assert.equal(isSupportedYouTubeUrl('https://www.youtube.com/embed/dQw4w9WgXcQ'), false);
  assert.equal(extractVideoIdFromUrl('https://www.youtube.com/embed/dQw4w9WgXcQ'), null);
  assert.equal(extractVideoIdFromUrl('https://m.youtube.com/embed/dQw4w9WgXcQ'), null);
  assert.equal(extractVideoIdFromUrl('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), null);
  assert.equal(extractVideoIdFromUrl('https://vimeo.com/123456'), null);
});

test('Shorts, playlist, and Mix (list=RD...) detection works accurately', () => {
  assert.equal(isShortsUrl('https://www.youtube.com/shorts/aqz-KE-bpKQ'), true);
  assert.equal(isShortsUrl('https://www.youtube.com/watch?v=aqz-KE-bpKQ'), false);

  assert.equal(
    extractPlaylistIdFromUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ'),
    'RDdQw4w9WgXcQ'
  );
  assert.equal(
    isMixUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ'),
    true
  );
  assert.equal(
    isMixUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123456789'),
    false
  );
});
