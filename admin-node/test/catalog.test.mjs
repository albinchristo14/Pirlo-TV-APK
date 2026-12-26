import test from 'node:test';
import assert from 'node:assert/strict';
import {Catalog,publicIP,feeds} from '../catalog.mjs';
const payload={items:[{id:'cazetv',name:'CazeTV'},{id:'other',name:'Test',is_premium:true},{id:'mpd',name:'Dash',dashUrl:'https://example.com/x.mpd'}]};
const setup=()=>{
 const db=new Catalog(':memory:');
 db.sync('dx-tv',feeds[0][2],payload);
 return db;
};
test('retain all listings including MPD, premium and unknown',()=>{
 const c=setup();assert.equal(c.published().length,3);
 assert.equal(c.get('dx-tv:channel:cazetv').format,'mpd');
 assert.equal(c.get('dx-tv:channel:mpd').format,'mpd');
});
test('local edits, features and deletions survive imports',()=>{
 const c=setup(),key='dx-tv:channel:other';
 c.save(key,{version:1,title:'Edited',featured:true});
 c.sync('dx-tv',feeds[0][2],payload);
 assert.equal(c.published()[0].title,'Edited');
 assert.throws(()=>c.save(key,{version:1,hidden:true}));
 c.save(key,{version:2,deleted:true});
 c.sync('dx-tv',feeds[0][2],payload);
 assert.equal(c.published().length,2);
 c.save(key,{version:3,deleted:false,reset:true});
 assert.equal(c.published()[0].title,'Test');
});
test('missing provider records stay in admin only, failed imports retain snapshot',()=>{
 const c=setup();
 assert.throws(()=>c.sync('dx-tv','https://example.org/',{items:[]}));
 assert.equal(c.published().length,3);
 c.sync('dx-tv','https://example.org/',{items:[payload.items[0]]});
 assert.equal(c.list().length,3);
 assert.equal(c.published().length,1);
 assert.equal(c.feeds()[0].previous,feeds[0][2]);
});
test('manual event with DASH and HLS is editable, hideable and restorable',()=>{
 const c=setup();
 const a=c.save(null,{kind:'event',title:'Game',format:'mixed',streams:[{url:'https://example.org/test.mpd',label:'A',format:'mpd'},{url:'https://example.org/test.m3u8',label:'B',format:'hls'}]});
 assert.equal(c.published().find(r=>r.key===a.key).streams.length,2);
 c.save(a.key,{version:1,hidden:true});assert.equal(c.published().length,3);
 c.save(a.key,{version:2,deleted:true});c.save(a.key,{version:3,deleted:false,hidden:false});
 assert.equal(c.published().length,4);
});
test('private addresses are rejected for catalog refresh',()=>{
 for(const ip of ['127.0.0.1','169.254.169.254','192.168.10.2','10.1.0.2','172.19.0.1','::1'])assert.equal(publicIP(ip),false);
 assert.equal(publicIP('1.1.1.1'),true);
});
test('new feeds are isolated, validated before saving and imported again on sync',()=>{
 const db=setup();
 const spec={adapter:'json',name:'Sports',url:'https://example.org/sports.json'};
 assert.throws(()=>db.addFeed(spec,{channels:[]}));
 assert.equal(db.feeds().length,4);
 const body={channels:[{id:'other',title:'Plus',streams:[{name:'First',dashUrl:'https://example.org/main.mpd',drm:{private:'NEVER'}},'https://example.org/backup.m3u8']}],
   events:[{id:'other',title:'Final',url:'https://example.org/game.m3u8'}]};
 const {feed,total}=db.addFeed(spec,body);
 assert.equal(total,2);
 assert.throws(()=>db.addFeed(spec,body));
 const items=db.published().filter(r=>r.key.startsWith(feed));
 assert.equal(items.length,2);
 assert.deepEqual(items.find(r=>r.kind==='channel').streams.map(s=>s.format),['mpd','hls']);
 assert.equal(JSON.stringify(items).includes('NEVER'),false);
 db.sync(feed,spec.url,body);
 assert.equal(db.list().length,5);
});
test('source rename, replacement, deletion and restoration preserve item edits',()=>{
 const db=setup();
 const spec={adapter:'json-tv',name:'Backup',url:'https://example.org/old.json'};
 const payload={channels:[{id:'one',name:'One',url:'http://example.org/live.m3u8'}]};
 const {feed}=db.addFeed(spec,payload);
 const key=feed+':channel:one';
 const id=db.published(Date.now(),true).find(r=>r.key===key).appId;
 db.save(key,{version:1,title:'Edited'});
 assert.throws(()=>db.sync(feed,'https://example.org/new.json',{channels:[]},{name:'Renamed'}));
 assert.equal(db.getFeed(feed).name,'Backup');
 db.sync(feed,'https://example.org/new.json',payload,{name:'Renamed'});
 assert.equal(db.getFeed(feed).previous,spec.url);
 assert.equal(db.get(key).title,'Edited');
 db.setFeedRemoved(feed,true);
 assert.ok(!db.published().some(r=>r.key===key));
 assert.ok(!db.feeds().some(f=>f.feed===feed));
 assert.throws(()=>db.sync(feed,spec.url,payload));
 db.setFeedRemoved(feed,false);
 assert.equal(db.get(key).title,'Edited');
 assert.equal(db.published(Date.now(),true).find(r=>r.key===key).appId,id);
 db.db.close();
});
test('HTTP routes preserve playback headers and Fawasp renews and expires live events',()=>{
 const db=new Catalog(':memory:');
 const url='https://appadmin.deportesx.sbs/feeds/fawasp/events.json';
 const now=Date.now();
 const headers={'Referer':'https://example.org/','User-Agent':'Test player'};
 const stream={url:'http://example.org/live.m3u8',format:'hls',label:'Main',headers};
 const payload={events:[{id:'live',title:'Live match',starts_at:new Date(now-60000).toISOString(),ends_at:new Date(now+60000).toISOString(),streams:[stream]}]};
 const {feed}=db.addFeed({name:'Fawasp',adapter:'json-sport',url},payload);
 const row=db.published(now,true)[0];
 assert.equal(row.playImmediately,true);
 assert.deepEqual(row.routes,[stream]);
 assert.equal(row.expiresAt,now+60000);
 assert.equal(db.published(now+60000).length,0);
 payload.events[0].ends_at=new Date(now+120000).toISOString();
 db.sync(feed,url,payload);
 assert.equal(db.published(now+60000)[0].expiresAt,now+120000);
 db.sync(feed,url,{events:[]});
 assert.equal(db.published(now).length,0);
 db.db.close();
});
test('edit and restore a provider option with a direct backup',()=>{
 const db=setup();
 const key='dx-tv:channel:other';
 const original=db.adminRows().find(r=>r.key===key).active[0];
 assert.equal(original.url,feeds[0][2]+'?id=other');
 const routes=[{...original,label:'Second',slot:1},{label:'Backup',url:'https://example.org/b.mpd',format:'mpd'}];
 db.save(key,{version:1,routes});
 db.sync('dx-tv',feeds[0][2],payload);
 assert.deepEqual(db.published().find(r=>r.key===key).routes,routes);
 assert.throws(()=>db.save(key,{version:2,routes:[{...original,url:'https://example.org/embed/media/token'}]}));
 db.save(key,{version:2,resetRoutes:true});
 assert.deepEqual(db.adminRows().find(r=>r.key===key).active,[original]);
});
test('added provider feeds retain player compatibility and item identities',()=>{
 const db=setup();
 const spec={name:'Games',url:'https://example.org/games',adapter:'strong'};
 const {feed}=db.addFeed(spec,{matches:[{id:1,title:'Match',sources:[{iframe_url:'https://example.org/ch?id=23',label:'EN'}]}]});
 const row=db.adminRows().find(r=>r.feed===feed);
 assert.equal(row.active[0].format,'strong');
 db.save(row.key,{version:1,routes:[{...row.active[0],label:'FR',url:'https://example.org/ch?id=42'}]});
 const game=db.published().find(r=>r.key===row.key);
 assert.equal(game.feed,'strong');assert.equal(game.sources[0].label,'FR');
 assert.equal(game.sources[0].iframe_url,'https://example.org/ch?id=42');
});

test('expire events by status, provider end or elapsed time across midnight',()=>{
 const db=setup(),start='2026-12-13T23:00:00Z',t=Date.parse(start);
 db.sync('dx-sport',feeds[1][2],{items:[
   {id:'late',starts_at:start},{id:'long',starts_at:start,ends_at:'2026-12-14T05:00:00Z'},
   {id:'short',starts_at:start,ends_at:'2026-12-14T00:15:00Z'},
   {id:'future',starts_at:'2026-12-15T00:00:00Z'},{id:'ended',status:'FT'},{id:'unknown'}
 ]});
 const ids=h=>db.published(t+h*3600000).filter(r=>r.kind==='event').map(r=>r.id).sort();
 assert.deepEqual(ids(1),['future','late','long','short','unknown']);
 assert.deepEqual(ids(1.25),['future','late','long','unknown']);
 assert.deepEqual(ids(4),['future','long','unknown']);
 assert.deepEqual(ids(6),['future','unknown']);
 assert.equal(db.adminRows().length,9);
 assert.equal(db.published(t+86400000).filter(r=>r.kind==='channel').length,3);
});

test('editable deadline, artwork, language and reset survive source refresh',()=>{
 const db=setup(),url=feeds[1][2],body={items:[{id:'game',starts_at:'2030-01-01T12:00:00Z'}]};
 db.sync('dx-sport',url,body);
 const key='dx-sport:event:game',end=Date.parse('2030-01-01T14:30:00Z');
 assert.throws(()=>db.save(key,{version:1,end:end-10000000}),/kickoff/);
 assert.throws(()=>db.save(key,{version:1,logo:'file:///private'}),/HTTPS/);
 db.save(key,{version:1,language:'ES',logo:'https://example.org/logo.png',end});
 db.sync('dx-sport',url,body);
 const item=db.published(end-1).find(r=>r.key===key);
 assert.equal(item.language,'ES');assert.equal(item.logo,'https://example.org/logo.png');
 assert.ok(!db.published(end).some(r=>r.key===key));
 db.save(key,{version:db.get(key).version,reset:true});
 assert.equal(db.get(key).expiresAt,Date.parse('2030-01-01T16:00:00Z'));
});

import {operations} from '../operations.mjs';
test('pending and expired alerts stay private, campaign timing and updates validate',()=>{
 const db=setup(),ops=operations(db);
 const config={notice:'Inicio',noticeEn:'Start',push:true,alerts:true,notes:'',sponsor:'',publishAt:1000,expireAt:2000,code:8,cap:2};
 const id=ops.save(config).campaign;
 assert.equal(ops.publicSettings(999).notice,undefined);
 assert.equal(ops.boundary(999),1000);
 assert.equal(ops.publicSettings(1000).noticeEn,'Start');
 assert.equal(ops.boundary(1000),2000);
 assert.equal(ops.publicSettings(2000).alerts,false);
 assert.equal(ops.save({...config,minimum:7}).campaign,id);
 assert.notEqual(ops.save({...config,publishAt:1100}).campaign,id);
 assert.throws(()=>ops.save({...config,minimum:9}),/Minimum version/);
 assert.throws(()=>ops.save({...config,expireAt:1}),/Expiry/);
});

test('match notifications require a visible destination at delivery',()=>{
 const db=setup(),ops=operations(db);
 const end=Date.now()+3600000;
 db.sync('dx-sport',feeds[1][2],{items:[{id:'final',title:'Cup final',ends_at:new Date(end).toISOString()}]});
 const key='dx-sport:event:final';
 const request={section:'notifications',alertKey:key,notice:'Final',alerts:true,push:true};
 assert.throws(()=>ops.save({...request,publishAt:end+1}),/published match/);
 const a=ops.save(request);
 assert.equal(ops.publicSettings().alertKey,key);
 db.save(key,{version:1,hidden:true});
 assert.equal(ops.publicSettings().alerts,false);
 assert.throws(()=>ops.save({...request,previous:a.campaign}),/published match/);
 assert.equal(ops.save({section:'analytics',analytics:true}).campaign,a.campaign);
});

test('temporary sports channels keep playback routes and expire even across refreshes',()=>{
 const c=setup(),data={channels:[{id:'sport1',title:'One vs Two [4K]'},{id:'tv',title:'Sports TV'}]};
 c.sync('eva',feeds[2][2],data);
 const row=c.published().find(r=>r.id==='sport1');
 assert.equal(row.kind,'event');
 assert.match(row.playback,/channels\/sport1\/play$/);
 c.sync('eva',feeds[2][2],data);
 assert.ok(!c.published(row.expiresAt).some(r=>r.id==='sport1'));
 assert.ok(c.published(row.expiresAt).some(r=>r.id==='tv'&&r.kind==='channel'));
 c.sync('dx-sport',feeds[1][2],{items:[{id:'e',title:'One vs Two',starts_at:'2030-01-01T15:00:00Z'}]});
 assert.equal(c.get(row.key).start,'2030-01-01T15:00:00.000Z');
});
test('analytics counts validated totals and respects disabled collection',async()=>{
 const ops=(await import('../operations.mjs')).operations(setup());
 ops.record('watchSec','local',90);
 assert.deepEqual(ops.report(),{});
 ops.save({section:'analytics',analytics:true});
 ops.record('watchSec','local',90);ops.record('watchSec','local',10);
 ops.record('usd.banner','local',1350);
 assert.equal(ops.report().watchSec,100);
 assert.equal(ops.report()['usd.banner'],1350);
 assert.throws(()=>ops.record('usd.banner','local',-1));
 assert.throws(()=>ops.record('frame','local',2));
});

test('generic listings do not become live after adjacent placeholder matches are corrected',()=>{
 const c=setup();
 c.sync('dx-sport',feeds[1][2],{items:Array.from({length:7},(_,i)=>({id:String(i),title:i?'A vs Team '+i:'ABC NY',starts_at:'2030-01-01T15:00:02Z'}))});
 assert.equal(c.get('dx-sport:event:0').start,'');
 assert.equal(c.get('dx-sport:event:1').start,'');
});
