import test from 'node:test';
import assert from 'node:assert/strict';
import { SURFACE } from '../src/constants.js';
import {
  buildFallbackArtwork,
  normalizeArtworkList,
  normalizeArtworkUrl,
  pickPrimaryArtworkUrl,
  upgradeMusicArtworkUrl,
} from '../src/artwork.js';

test('normalizeArtworkUrl rejects data/blob/relative URLs and upgrades YouTube HTTP URLs', () => {
  assert.equal(normalizeArtworkUrl('data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='), null);
  assert.equal(normalizeArtworkUrl('blob:https://www.youtube.com/abc'), null);
  assert.equal(normalizeArtworkUrl('/images/thumb.jpg'), null);
  assert.equal(
    normalizeArtworkUrl('//i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'),
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
  );
  assert.equal(
    normalizeArtworkUrl('http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'),
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
  );
});

test('buildFallbackArtwork generates ordered high-res to guaranteed YouTube thumbnail URLs', () => {
  const fallback = buildFallbackArtwork('dQw4w9WgXcQ');
  assert.equal(fallback.length, 4);
  assert.equal(fallback[0].src, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg');
  assert.equal(fallback[0].sizes, '1280x720');
  assert.ok(fallback.some((item) => item.src.endsWith('/hqdefault.jpg') && item.sizes === '480x360'));
  assert.deepEqual(buildFallbackArtwork('invalid'), []);
});

test('normalizeArtworkList falls back to i.ytimg.com thumbnails when candidates are empty or invalid', () => {
  const artwork = normalizeArtworkList(
    [{ src: 'data:image/gif;base64,AAAA' }, { src: '' }],
    { surface: SURFACE.DESKTOP, videoId: 'dQw4w9WgXcQ' }
  );

  assert.equal(artwork.length, 4);
  assert.equal(pickPrimaryArtworkUrl(artwork), 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg');
});

test('normalizeArtworkList drops thumbnails referencing a different videoId', () => {
  const artwork = normalizeArtworkList(
    [
      { url: 'https://i.ytimg.com/vi/OLDVIDEO123/maxresdefault.jpg', width: 1280, height: 720 },
    ],
    { surface: SURFACE.DESKTOP, videoId: 'NEWVIDEO456' }
  );

  assert.equal(artwork.every((item) => item.src.includes('/NEWVIDEO456/')), true);
});

test('YouTube Music artwork upgrades tiny w60-h60 Googleusercontent URLs to 544x544 square art', () => {
  const smallUrl =
    'https://lh3.googleusercontent.com/abcDEF12345=w60-h60-l90-rj';
  const upgraded = upgradeMusicArtworkUrl(smallUrl);
  assert.equal(upgraded, 'https://lh3.googleusercontent.com/abcDEF12345=w544-h544-l90-rj');

  const artwork = normalizeArtworkList([smallUrl], {
    surface: SURFACE.MUSIC,
    videoId: 'kJQP7kiw5Fk',
  });
  assert.equal(artwork.length, 1);
  assert.equal(artwork[0].src, 'https://lh3.googleusercontent.com/abcDEF12345=w544-h544-l90-rj');
  assert.equal(artwork[0].sizes, '544x544');
});

test('YouTube Music falls back to i.ytimg.com when no native artwork is available yet', () => {
  const artwork = normalizeArtworkList([], {
    surface: SURFACE.MUSIC,
    videoId: 'kJQP7kiw5Fk',
  });
  assert.equal(artwork.length, 4);
  assert.equal(artwork[0].src, 'https://i.ytimg.com/vi/kJQP7kiw5Fk/maxresdefault.jpg');
});
