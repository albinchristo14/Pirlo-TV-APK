import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedule, parseChannels, refreshDaddyLive } from './daddylive.mjs';
import { refreshProvider } from './extra-sources.mjs';

const scheduleHtml = `<div class="schedule__day">
<div class="schedule__dayTitle">Tuesday 29th Dec 2026 - Schedule Time UK GMT</div>
<div class="schedule__category"><div class="card__meta">Football</div>
<div class="schedule__event"><span class="schedule__time">20:30</span>
<span class="schedule__eventTitle">Spain La Liga : Real Madrid vs Barcelona</span>
<div class="schedule__channels"><a href="/watch.php?id=40" title="LaLiga TV">LaLiga TV</a></div></div>
<div class="schedule__event"><span class="schedule__time">09:00</span>
<span class="schedule__eventTitle">A vs B</span>
<div class="schedule__channels"><a href="/watch.php?id=00" title="X">X</a></div></div>
</div></div>`;

test('schedule parser reads day headers, times and channel ids', () => {
  const rows = parseSchedule(scheduleHtml);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'Spain La Liga: Real Madrid vs Barcelona');
  assert.equal(rows[0].starts_at, '2026-12-29T20:30:00.000Z');
  assert.equal(rows[0].ends_at, '2026-12-29T23:00:00.000Z');
  assert.deepEqual(rows[0].channelIds, [{ id: '40', name: 'LaLiga TV' }]);
  assert.match(rows[0].id, /^s4-[a-f0-9]{16}$/);
});

test('channels parser reads watch links and skips adult entries', () => {
  const rows = parseChannels(`<a href="/watch.php?id=7">ESPN</a><div class="card__title">ESPN</div>` +
    `<a href="/watch.php?id=9">18+ Late</a><div class="card__title">18+ Late</div>`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'ESPN');
  assert.equal(rows[0].kind, 'channel');
});

test('DaddyLive resolves a mapped channel to a playable route', async (t) => {
  const stream = 'https://cdn.example.org/sky/index.m3u8?token=abc';
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.endsWith('hdm1_slugs.json')) return Response.json({ 7: 'skysports' });
    if (href === 'https://thedaddy.li/') return new Response('no schedule');
    if (href.includes('24-7-channels.php')) {
      return new Response(`<a href="/watch.php?id=7">Sky Sports</a><div class="card__title">Sky Sports</div>`);
    }
    if (href.includes('/player/skysports')) return new Response(`<script>var config={streamUrl: "${stream}"};</script>`);
    if (href.includes('index.m3u8')) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360\nvideo.m3u8');
    if (href.includes('video.m3u8')) return new Response('#EXTM3U\n#EXTINF:6,\nseg-1.ts');
    if (href.includes('seg-1.ts')) return new Response(new Uint8Array([0x47, 1, 2, 3]));
    throw new Error('unexpected fetch ' + href);
  });
  const result = await refreshDaddyLive();
  assert.equal(result.provider, 's4');
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].routes.length, 1);
  assert.equal(result.events[0].routes[0].url, stream);
  assert.equal(result.events[0].routes[0].headers.Referer, 'https://wideiptv.top/');
});

test('refreshProvider s4 delegates to the DaddyLive resolver', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.endsWith('hdm1_slugs.json')) return Response.json({});
    if (href === 'https://thedaddy.li/') return new Response('');
    if (href.includes('24-7-channels.php')) return new Response('');
    throw new Error('unexpected fetch ' + href);
  });
  const result = await refreshProvider('s4');
  assert.equal(result.provider, 's4');
  assert.deepEqual(result.events, []);
});
