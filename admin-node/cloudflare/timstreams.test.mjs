import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshTimStreams, decryptTicket, extractMetaContent } from './timstreams.mjs';
import { refreshProvider, decodePlaybackURL } from './extra-sources.mjs';

function encryptTicket(plaintext, tokenUrl, seed = 7) {
  const tk = tokenUrl.substring(tokenUrl.lastIndexOf('/') + 1);
  const out = [seed];
  for (let i = 0; i < plaintext.length; i += 1) {
    out.push(plaintext.charCodeAt(i) ^ tk.charCodeAt(i % tk.length) ^ ((seed + i) & 255));
  }
  return new Uint8Array(out);
}

const tk = 'TOKEN123';
const ticketUrl = 'https://tims-001.servehttp.com/p/' + tk;
const hls = 'https://example.org/live.m3u8';
const embedUrl = 'https://embed.example.org/abc-123';
const embedHtml = '<html><head><meta name="tk" content="' + tk + '"></head></html>';
const playlist = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nseg-1.ts';

function mockFetch(t, routes) {
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    const href = String(url);
    for (const [match, reply] of routes) {
      if (href.includes(match)) return reply(href, options);
    }
    throw new Error('unexpected fetch ' + href);
  });
}

const mediaSegment = (t) => {
  const bytes = new Uint8Array([0x47, 1, 2, 3]);
  return new Response(bytes, { status: 200, headers: { 'Content-Type': 'video/mp2t' } });
};

test('ticket decrypt round-trips to the playlist URL', () => {
  const bytes = encryptTicket('watch ' + hls + ' end', ticketUrl);
  assert.equal(decryptTicket(bytes, ticketUrl), hls);
  assert.equal(extractMetaContent(embedHtml, 'tk'), tk);
});

test('TimStreams resolves channel and event embeds to playable routes', async (t) => {
  // The schedule API expresses kickoffs as America/New_York wall times, so a
  // UTC instant six hours ago reads back as one hour ago and falls due.
  const now = new Date(Date.now() - 6 * 60 * 60_000).toISOString().slice(0, 16).replace('T', ' ');
  mockFetch(t, [
    ['/api/channels', () => Response.json({ genres: [{ id: 2, name: 'Football' }], channels: [{ url: 'bein-sports', name: 'beIN Sports', genre: 2, streams: [{ name: 'Live', url: embedUrl }] }] })],
    ['/api/live-upcoming', () => Response.json({ genres: [], events: [{ url: 'a-v-b', name: 'A vs B', genre: 'Cup', time: now, streams: [{ name: 'Main', url: embedUrl }] }] })],
    ['tims-001.servehttp.com', () => new Response(encryptTicket('watch ' + hls + ' end', ticketUrl), { status: 200 })],
    ['embed.example.org', (href, options) => {
      assert.equal(options.headers['User-Agent']?.slice(0, 7), 'Mozilla');
      return new Response(embedHtml, { status: 200 });
    }],
    ['example.org/live.m3u8', () => new Response(playlist, { status: 200 })],
    ['seg-1.ts', () => mediaSegment(t)],
  ]);
  const { provider, events, error } = await refreshTimStreams();
  assert.equal(provider, 's3');
  assert.equal(error, undefined);
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.match(event.id, /^s3-[a-f0-9]{16}$/);
    assert.equal(event.routes.length, 1);
    assert.equal(event.routes[0].url, hls);
    assert.equal(event.routes[0].format, 'hls');
    assert.ok(event.routes[0].headers.Referer.includes('embed.example.org'));
  }
  assert.equal(events.find((e) => e.kind === 'channel')?.title, 'beIN Sports');
});

test('refreshProvider s3 delegates to the TimStreams resolver', async (t) => {
  mockFetch(t, [
    ['/api/channels', () => Response.json({ genres: [], channels: [] })],
    ['/api/live-upcoming', () => Response.json({ genres: [], events: [] })],
  ]);
  const result = await refreshProvider('s3');
  assert.equal(result.provider, 's3');
  assert.deepEqual(result.events, []);
});

test('StreamXHD page decoder extracts the player URL', () => {
  const url = 'https://cdn.example.org/nba1/index.m3u8?ip=9.9.9.9&token=abc';
  const k = 123456;
  const rows = [...url].map((ch, i) => [i, Buffer.from('x' + (ch.charCodeAt(0) + k) + 'y').toString('base64')]);
  const shuffled = [...rows].reverse();
  const html = '<script>var playbackURL="",IO=[],x="1";\nIO=[' + shuffled.map(([i, v]) => '[' + i + ',"' + v + '"]').join(',') + '];\n'
    + 'IO.sort((a,b)=>a[0]-b[0]);\nvar k=fA()+fB();\nIO.forEach(e=>{let v=e[1];});\nfunction fA(){return 100000;}\nfunction fB(){return 23456;}</script>';
  assert.equal(decodePlaybackURL(html), url);
  assert.equal(decodePlaybackURL('<html></html>'), null);
});
