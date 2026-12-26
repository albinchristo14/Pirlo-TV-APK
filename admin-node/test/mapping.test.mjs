import test from 'node:test';
import assert from 'node:assert/strict';
import {Catalog,feeds} from '../catalog.mjs';
const start='2035-01-01T16:00:00.000Z';
function setup(){
 const db=new Catalog(':memory:');
 const sync=(title='Spurs vs Man City')=>db.sync('dx-sport',feeds[1][2],{items:[{id:'source',title,league:'EPL',starts_at:'2035-01-01T16:15:00Z'}]});
 sync();
 const a=db.get('dx-sport:event:source');
 const b=db.save('',{kind:'event',title:'Tottenham vs Manchester City',category:'Premier League',start,streams:[{label:'Live',url:'https://example.org/live.mpd',format:'mpd'}]});
 const link={kind:'match',src:a.key,target:b.key,srcVersion:a.version,targetVersion:b.version};
 return {db,a,b,link,sync};
}
test('match mapping keeps both source identities and original admin records, refresh and undo',()=>{
 const {db,a,b,link,sync}=setup();
 const before=db.published();
 const {id}=db.map(link);
 sync();
 const items=db.published();
 assert.equal(items.length,2);
 for(const r of items){
  assert.equal(r.title,b.title);assert.equal(r.start,b.start);assert.equal(r.category,b.category);
  const original=before.find(i=>i.key===r.key);
  assert.equal(r.playback,original.playback);assert.deepEqual(r.streams,original.streams);
 }
 assert.equal(db.get(a.key).title,a.title);
 assert.equal(db.adminRows().find(r=>r.key===a.key).mappedTo,b.key);
 assert.equal(db.published(Date.parse(start)+14400000).length,0);
 db.map({remove:id});assert.deepEqual(db.published(),before);
});
test('league aliases apply across sync and never mutate the imported league',()=>{
 const {db,a}=setup();
 const {id}=db.map({kind:'league',src:'EPL',target:'Premier League'});
 assert.equal(db.get(a.key).category,'EPL');
 assert.throws(()=>db.map({kind:'league',src:'Premier League',target:'EPL'}));
 db.sync('dx-sport',feeds[1][2],{items:[{id:'next',title:'EPL: Arsenal vs Chelsea',league:'EPL',starts_at:start}]});
 assert.equal(db.published().find(x=>x.id==='next').category,'Premier League');
 assert.equal(db.published().find(x=>x.id==='next').title,'Arsenal vs Chelsea');
 db.map({remove:id});assert.equal(db.published().find(x=>x.id==='next').category,'EPL');
});
test('stale edits, self-links, cycles, reused IDs and missing primary are safe',()=>{
 const {db,a,b,link,sync}=setup();
 assert.throws(()=>db.map({...link,srcVersion:42}));
 assert.throws(()=>db.map({...link,target:a.key}));
 db.map(link);
 assert.throws(()=>db.map({...link,src:b.key,target:a.key}));
 sync('Other vs Fixture');assert.equal(db.published().find(r=>r.key===a.key).title,'Other vs Fixture');
 sync();db.save(b.key,{version:b.version,hidden:true});
 assert.equal(db.published()[0].title,a.title);
});
