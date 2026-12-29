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
  assert.equal(mock.mock.callCount(),2);
  assert.deepEqual(result.events[0].routes,[]);
  assert.match(result.error,/player pages/);
});

test('StreamXHD player page decodes to a playable route',async t=>{
  const url='https://cdn.example.org/nba1/index.m3u8?ip=9.9.9.9&token=abc';
  const k=123456;
  const rows=[...url].map((ch,i)=>[i,Buffer.from('x'+(ch.charCodeAt(0)+k)+'y').toString('base64')]);
  const page='<script>var playbackURL="",IO=[],x="1";\nIO=['+[...rows].reverse().map(([i,v])=>'['+i+',"'+v+'"]').join(',')+'];\n'
    +'IO.sort((a,b)=>a[0]-b[0]);\nvar k=fA()+fB();\nIO.forEach(e=>{let v=e[1];});\nfunction fA(){return 100000;}\nfunction fB(){return 23456;}</script>';
  const row={title:'A vs B',time:new Date().toISOString(),servers:[{url:'https://example.org/live1.php?stream=a',label:'Main'}]};
  t.mock.method(globalThis,'fetch',async(target)=>{
    const href=String(target);
    if(href.endsWith('eventos.json'))return Response.json({sports:[{leagues:[{events:[row]}]}]});
    if(href.includes('live1.php'))return new Response(page);
    if(href.includes('index.m3u8'))return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nseg-1.ts');
    return new Response(new Uint8Array([0x47,1,2,3]),{headers:{'Content-Type':'video/mp2t'}});
  });
  const result=await refreshProvider('s5');
  assert.equal(result.events.length,1);
  assert.equal(result.events[0].routes.length,1);
  assert.equal(result.events[0].routes[0].url,url);
  assert.equal(result.events[0].routes[0].format,'hls');
});
