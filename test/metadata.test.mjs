import test from 'node:test';
import assert from 'node:assert/strict';
import { SURFACE } from '../src/constants.js';
import {
  buildMetadataSignature,
  normalizeTrackMetadata,
  reconcileIncomingMetadata,
  shouldUpdateMetadata,
} from '../src/metadata.js';

test('normalizeTrackMetadata preserves raw title and artist without stripping tags', () => {
  const track = normalizeTrackMetadata(
    {
      videoId: 'dQw4w9WgXcQ',
      title: '  Rick Astley - Never Gonna Give You Up [Lyrics] (Official 4K Video)  ',
      artist: '  Rick Astley - Topic  ',
      album: '',
      artwork: [],
    },
    { surface: SURFACE.DESKTOP }
  );

  assert.equal(track.title, 'Rick Astley - Never Gonna Give You Up [Lyrics] (Official 4K Video)');
  assert.equal(track.artist, 'Rick Astley - Topic');
  assert.equal(track.album, '');
  assert.equal(track.primaryArtworkUrl, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg');
});

test('album is preserved when naturally present (YouTube Music) and empty otherwise', () => {
  const musicTrack = normalizeTrackMetadata(
    {
      videoId: 'kJQP7kiw5Fk',
      title: 'Despacito (feat. Daddy Yankee)',
      artist: 'Luis Fonsi',
      album: 'VIDA',
      artwork: ['https://lh3.googleusercontent.com/cover123=w120-h120-l90-rj'],
    },
    { surface: SURFACE.MUSIC }
  );
  assert.equal(musicTrack.album, 'VIDA');
  assert.equal(musicTrack.primaryArtworkUrl, 'https://lh3.googleusercontent.com/cover123=w544-h544-l90-rj');

  const standardTrack = normalizeTrackMetadata(
    {
      videoId: 'kJQP7kiw5Fk',
      title: 'Despacito (Official Video)',
      artist: 'Luis Fonsi',
      artwork: [],
    },
    { surface: SURFACE.DESKTOP }
  );
  assert.equal(standardTrack.album, '');
});

test('shouldUpdateMetadata deduplicates identical signatures and forces refresh on videoId change', () => {
  const trackA = normalizeTrackMetadata({
    videoId: 'AAAAAAAAAAA',
    title: 'Mix Track One (Official Audio)',
    artist: 'Artist One',
  });
  const trackADupe = normalizeTrackMetadata({
    videoId: 'AAAAAAAAAAA',
    title: 'Mix Track One (Official Audio)',
    artist: 'Artist One',
  });
  // Same title/artist but different upload/videoId in a Mix transition.
  const trackB = normalizeTrackMetadata({
    videoId: 'BBBBBBBBBBB',
    title: 'Mix Track One (Official Audio)',
    artist: 'Artist One',
  });

  assert.deepEqual(shouldUpdateMetadata(trackA, null), {
    shouldUpdate: true,
    reason: 'initial',
  });
  assert.deepEqual(shouldUpdateMetadata(trackADupe, trackA), {
    shouldUpdate: false,
    reason: 'unchanged',
  });
  assert.deepEqual(shouldUpdateMetadata(trackB, trackA), {
    shouldUpdate: true,
    reason: 'video-changed',
  });
  assert.notEqual(buildMetadataSignature(trackA), buildMetadataSignature(trackB));
});

test('shouldUpdateMetadata ignores generic placeholder titles', () => {
  const placeholder = normalizeTrackMetadata({
    videoId: 'AAAAAAAAAAA',
    title: 'YouTube',
    artist: '',
  });
  assert.deepEqual(shouldUpdateMetadata(placeholder, null), {
    shouldUpdate: false,
    reason: 'placeholder-title',
  });
});

test('reconcileIncomingMetadata blocks ad overwrites and preserves real track', () => {
  const realTrack = normalizeTrackMetadata({
    videoId: 'AAAAAAAAAAA',
    title: 'Real Song [Official Video]',
    artist: 'Real Artist',
  });

  const decision = reconcileIncomingMetadata(
    { title: 'Buy Widget Now!', artist: 'Advertiser', artwork: [] },
    realTrack,
    {
      isAdPlaying: true,
      hasActiveTrack: true,
      lastCommitted: realTrack,
      surface: SURFACE.DESKTOP,
    }
  );

  assert.equal(decision.action, 'block');
  assert.equal(decision.reason, 'ad-playing');
});

test('reconcileIncomingMetadata blocks stale previous-track writes right after Mix advance', () => {
  const prevTrack = normalizeTrackMetadata({
    videoId: 'AAAAAAAAAAA',
    title: 'Song A [Lyrics]',
    artist: 'Artist A',
  });
  const currentTrack = normalizeTrackMetadata({
    videoId: 'BBBBBBBBBBB',
    title: 'Song B (Official Video)',
    artist: 'Artist B',
  });

  const staleTitleDecision = reconcileIncomingMetadata(
    { title: 'Song A [Lyrics]', artist: 'Artist A', artwork: [] },
    currentTrack,
    {
      isAdPlaying: false,
      hasActiveTrack: true,
      lastCommitted: currentTrack,
      previousCommitted: prevTrack,
      surface: SURFACE.DESKTOP,
    }
  );
  assert.equal(staleTitleDecision.action, 'block');
  assert.equal(staleTitleDecision.reason, 'stale-previous-track');

  const staleArtworkDecision = reconcileIncomingMetadata(
    {
      title: 'Song B (Official Video)',
      artist: 'Artist B',
      artwork: [{ src: 'https://i.ytimg.com/vi/AAAAAAAAAAA/hqdefault.jpg' }],
    },
    currentTrack,
    {
      isAdPlaying: false,
      hasActiveTrack: true,
      lastCommitted: currentTrack,
      previousCommitted: prevTrack,
      surface: SURFACE.DESKTOP,
    }
  );
  assert.equal(staleArtworkDecision.action, 'block');
  assert.equal(staleArtworkDecision.reason, 'stale-previous-artwork');
});

test('reconcileIncomingMetadata blocks transient null clears during active playback and enriches missing artwork', () => {
  const currentTrack = normalizeTrackMetadata({
    videoId: 'BBBBBBBBBBB',
    title: 'Song B',
    artist: 'Artist B',
  });

  const nullDecision = reconcileIncomingMetadata(null, currentTrack, {
    isAdPlaying: false,
    hasActiveTrack: true,
    lastCommitted: currentTrack,
  });
  assert.equal(nullDecision.action, 'block');
  assert.equal(nullDecision.reason, 'preserve-active-track');

  // Incoming write from YouTube Music adds album while omitting artwork -> enriched with fallback artwork!
  const enrichDecision = reconcileIncomingMetadata(
    { title: 'Song B', artist: 'Artist B', album: 'Greatest Hits', artwork: [] },
    currentTrack,
    {
      isAdPlaying: false,
      hasActiveTrack: true,
      lastCommitted: currentTrack,
      surface: SURFACE.MUSIC,
    }
  );
  assert.equal(enrichDecision.action, 'commit');
  assert.equal(enrichDecision.metadata.album, 'Greatest Hits');
  assert.ok(enrichDecision.metadata.artwork.length > 0);
});
