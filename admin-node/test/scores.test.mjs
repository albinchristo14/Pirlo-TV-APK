import test from 'node:test';
import assert from 'node:assert/strict';
import {result,scoreboard,windowed} from '../scores.mjs';
const now=Date.now(),start=new Date(now).toISOString();
const game={key:'1',kind:'event',title:'FC Bayern vs Dortmund',category:'Bundesliga',start,expiresAt:now+7200000};
const row={matchDateTimeUTC:start,team1:{teamName:'Dortmund'},team2:{teamName:'Bayern'},matchResults:[{resultTypeID:2,pointsTeam1:1,pointsTeam2:3}]};
test('only an unambiguous match with a reported score is shown',()=>{
 assert.deepEqual(result(game,[row]),{home:3,away:1,kickoff:now});
 assert.equal(result(game,[row,row]),undefined);
 assert.equal(result(game,[{...row,matchResults:[]}]),undefined);
 assert.equal(result(game,[{...row,matchDateTimeUTC:'2000-01-01'}]),undefined);
 assert.equal(result({...game,title:'Bayern vs Hamburg'},[row]),undefined);
});
test('hide all playback options until exactly one hour before kickoff',()=>{
 const r={...game,streams:[1],sources:[2],routes:[3],playback:'private'};
 const [locked]=windowed([r],now-3600001);
 assert.equal(locked.opensAt,now-3600000);
 assert.equal(windowed([{...r,start:''}],now)[0].playback,'');
 assert.equal(locked.routes,undefined);assert.equal(locked.playback,'');
 assert.deepEqual(locked.streams,[]);assert.deepEqual(locked.sources,[]);
 assert.deepEqual(windowed([r],now-3600000),[r]);
 assert.equal(windowed([{...r,kind:'channel'}],0)[0].playback,'private');
});
test('cache league polls centrally, hide stale and expired scores',async()=>{
 let calls=0;
 const board=scoreboard({list:()=>[game,{...game,key:'2'}]},async()=>{calls++;return {ok:true,json:async()=>[row]}});
 board(now);board(now+1);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(board(now+12000).scores['1'].home,3);assert.equal(calls,1);
 assert.equal(board(now+200000).scores['1'],undefined);
 assert.equal(board(game.expiresAt).scores['1'],undefined);
});
test('editor overrides respect expiry, visibility and scheduled start',()=>{
 const board=scoreboard({list:()=>[{...game,score:'0-0',scoreAt:now,category:'Other'},{...game,key:'2',score:'1-0',hidden:true,scoreAt:now}]});
 assert.equal(board(now-20000).scores['1'],undefined);
 assert.equal(board(now).scores['1'].home,0);
 assert.equal(board(now).scores['2'],undefined);
 assert.equal(board(now+1800000).scores['1'],undefined);
});
