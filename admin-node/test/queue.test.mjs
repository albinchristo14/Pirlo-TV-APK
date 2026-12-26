import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';

test('schedule, cancel and invalidate future FCM delivery in an isolated service',async()=>{
 const base='http://127.0.0.1:3198';
 const dir=mkdtempSync(join(tmpdir(),'deportesx-test-'));
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{env:{...process.env,
   SKIP_SYNC:'1',DB_FILE:':memory:',PORT:'3198',ORIGIN:base,DX_PUSH:'1',CREDENTIALS_DIRECTORY:dir,
   DX_HASH:createHash('sha256').update('local-test').digest('hex')}});
 try{
   await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('Test server unavailable')})]);
   const headers={Origin:base,'Content-Type':'application/json'};
   const post=(name,data)=>fetch(base+'/admin/'+name,{method:'POST',headers,body:JSON.stringify(data)});
   const login=await post('login',{password:'local-test'});
   headers.Cookie=login.headers.get('set-cookie').split(';')[0];
   const settings={alerts:true,push:true,notice:'Future',notes:'',sponsor:'',cap:2,code:8,publishAt:Date.now()+86400000};
   const {campaign}=await (await post('operations',settings)).json();
   assert.ok(campaign);
   assert.equal((await (await fetch(base+'/v1/settings')).json()).notice,undefined);
   assert.equal((await post('push',{campaign})).status,409);
   assert.equal((await (await post('push',{campaign,schedule:true})).json()).queued,campaign);
   const queued=async()=>(await (await fetch(base+'/admin/data',{headers})).json()).queued;
   assert.equal(await queued(),campaign);
   const isolated=await (await post('operations',{section:'analytics',analytics:true,notice:'Ignore',alerts:false})).json();
   assert.equal(isolated.campaign,campaign);
   assert.equal(isolated.notice,settings.notice);
   assert.equal(await queued(),campaign);
   assert.equal((await post('operations',{section:'notifications',previous:'old',notice:'Stale'})).status,409);
   assert.equal((await post('push',{campaign,cancel:true})).status,200);
   assert.equal(await queued(),undefined);
   await post('push',{campaign,schedule:true});
   await post('operations',{...settings,notice:'Revised'});
   assert.equal(await queued(),undefined);
   assert.equal((await post('push',{campaign,schedule:true})).status,409);
 }finally{child.kill();rmdirSync(dir);}
});