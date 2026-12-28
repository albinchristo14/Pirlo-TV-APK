import test from 'node:test';
import assert from 'node:assert/strict';
delete process.env.TVF_FEED_ORIGIN;
delete process.env.FAWASP_PLAYLIST_URL;
const {refreshProvider}=await import('./extra-sources.mjs');

test('Fawasp builds events without the VPS and preserves playlist options',async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(url);
    if(url.endsWith('playlist.txt'))return new Response(`#EXTM3U
#EXTINF:-1 group-title="La Liga",A, B vs C
#EXTVLCOPT:http-user-agent=ExampleTV
https://example.org/live.m3u8
#EXTINF:-1 group-title="La Liga",A, B vs C
https://example.org/live.m3u8`);
    assert.equal(options.headers['User-Agent'],'ExampleTV');
    return new Response('#EXTM3U\n#EXTINF:5,\nvideo.ts');
  });
  const {events}=await refreshProvider('s2');
  assert.equal(events[0].title,'A, B vs C');
  assert.equal(events[0].routes[0].headers['User-Agent'],'ExampleTV');
  assert.deepEqual(calls,['https://fawasp.pages.dev/playlist.txt','https://example.org/live.m3u8']);
});

test('StreamXHD iframe is never published as HLS',async t=>{
  const row={title:'A vs B',time:new Date().toISOString(),servers:[{url:'https://example.org/live1.php?stream=a'}]};
  const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({sports:[{leagues:[{events:[row]}]}]}));
  const result=await refreshProvider('s5');
  assert.equal(mock.mock.callCount(),1);
  assert.deepEqual(result.events[0].routes,[]);
  assert.match(result.error,/player pages/);
});
