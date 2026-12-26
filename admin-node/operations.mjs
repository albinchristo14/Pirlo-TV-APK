import {check} from './catalog.mjs';
import {randomUUID} from 'node:crypto';

export function operations(catalog){
 const sql=catalog.db;
 sql.exec(`
 CREATE TABLE IF NOT EXISTS app_settings(id INTEGER PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS app_counts(day TEXT,metric TEXT,total INTEGER,PRIMARY KEY(day,metric));
 DELETE FROM app_counts WHERE day<date('now','-29 days');`);
 const read=()=>JSON.parse(sql.prepare('SELECT body FROM app_settings WHERE id=1').get()?.body||'{}');
 let current=read();
 const scopes={
   analytics:['analytics'],
   notifications:['alerts','notice','noticeEn','alertKey','push','publishAt','expireAt'],
   advertising:['ads','sponsor','cap','admob','appodeal','banner','watchBanner','playerEntry','eventsNative','channelsNative','appOpen','playerReturn','rewarded','rewardReturn','adCap','nativeCap','fullCap','adGap','largeAnchor','collapsible'],
   operations:['updates','notes','code','minimum','rollout','paused','maintenance','updateMode','forceUpdate']
 };
 function available(key,when){
   if(!key)return true;
   try{
     const row=catalog.effective?catalog.effective().find(r=>r.key===key):catalog.get(key);
     return !row.hidden&&!row.deleted&&!row.missing&&(row.expiresAt==null||row.expiresAt>when);
   }catch{return false}
 }
 const limits=new Map();
 const metrics=['open','select','frame','failure','sponsor','alert','banner','watchBanner','playerEntry','eventsNative','channelsNative','appOpen','playerReturn','rewarded','rewardReturn','earned'];
 const placements=metrics.slice(metrics.indexOf('banner'),metrics.indexOf('earned'));
 metrics.push('fastStart','slowStart','stall','watchSec','dashStart','hlsStart','entryPlay','entryFrame');
 for(const key of placements)metrics.push('req.'+key,'fill.'+key,'usd.'+key);
 setInterval(()=>limits.clear(),60000).unref();
 return {
  settings:()=>current,
  publicSettings(now=Date.now()){
   if(!current.alerts||(available(current.alertKey,now)&&(!current.publishAt||current.publishAt<=now)&&(!current.expireAt||now<current.expireAt)))return current;
   const {notice,noticeEn,campaign,alertKey,...rest}=current;
   return {...rest,alerts:false,push:false};
  },
  boundary(now){
   return Math.min(...[current.publishAt,current.expireAt].filter(t=>t>now));
  },
  save(data){
   const section=data.section;
   if(section!==undefined){
     check(Object.hasOwn(scopes,section),'Invalid settings section.');
     if(section==='notifications')check((data.previous||null)===(current.campaign||null),'Campaign changed. Reload Notifications before saving.',409);
     const changes=Object.fromEntries(scopes[section].filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]]));
     data={notice:'',sponsor:'',notes:'',cap:2,code:8,...current,...changes};
   }
   const next={};
   for(const key of ['sponsor','notice','notes']){
    check(typeof data[key]==='string'&&data[key].length<=(key==='sponsor'?80:200),'Please shorten '+key);
    next[key]=data[key].trim();
   }
   for(const key of ['ads','alerts','analytics','updates'])next[key]=data[key]===true;
   next.push=next.alerts&&data.push===true;
   next.admob=data.admob===true;
   next.appodeal=data.appodeal===true;
   for(const slot of ['largeAnchor','collapsible','banner','watchBanner','playerEntry','eventsNative','channelsNative','appOpen','playerReturn','rewarded','rewardReturn']){
     next[slot]=data[slot]??current[slot]??true;
     check(typeof next[slot]==='boolean','Invalid placement');
   }
   for(const [key,min,max,base] of [['nativeCap',1,100,10],['fullCap',1,30,5],['adGap',60,3600,180]]){
     next[key]=data[key]??current[key]??base;
     check(Number.isInteger(next[key])&&next[key]>=min&&next[key]<=max,'Invalid '+key);
   }
   next.paused=data.paused===true;
   next.maintenance=String(data.maintenance??'').trim();
   check(next.maintenance.length<=150&&(!next.paused||next.maintenance),'Enter a maintenance message up to 150 characters.');
   next.rollout=data.rollout??100;
   check(Number.isInteger(next.rollout)&&next.rollout>=0&&next.rollout<=100,'Invalid rollout percentage');
   next.adCap=data.adCap??3;
   check(Number.isInteger(next.adCap)&&next.adCap>=1&&next.adCap<=20,'Invalid banner cap');
   for(const [key,max] of [['code',99999],['cap',20]]){
    check(Number.isInteger(data[key])&&data[key]>=1&&data[key]<=max,'Invalid '+key);
    next[key]=data[key];
   }
   check(!next.ads||next.sponsor,'Enter sponsor text.');
   check(!next.alerts||next.notice,'Enter alert text.');
   next.noticeEn=String(data.noticeEn||'').trim();
   next.alertKey=String(data.alertKey||'').trim();
   check(next.noticeEn.length<=200&&next.alertKey.length<=300,'Shorten the translation or listing key.');
   
   for(const k of ['publishAt','expireAt']){
     next[k]=data[k]??0;
     check(Number.isSafeInteger(next[k])&&next[k]>=0&&next[k]<8640000000000000,'Invalid campaign time');
   }
   check(!next.expireAt||next.expireAt>next.publishAt,'Expiry must be after publication.');
   if(next.alerts&&(!section||section==='notifications')){
     const when=Math.max(Date.now(),next.publishAt);
     if(next.alertKey)check(available(next.alertKey,when),'Select a published match that is available at delivery time.');
     if(section==='notifications')check(!next.expireAt||next.expireAt>when,'Expiry must be in the future.');
   }
   const revised=next.notice!==current.notice||next.noticeEn!==(current.noticeEn||'')||
      next.alertKey!==(current.alertKey||'')||next.publishAt!==(current.publishAt||0);
   next.campaign=next.alerts&&(revised||!current.alerts)?randomUUID():current.campaign;
   next.minimum=data.minimum??0;
   check(Number.isInteger(next.minimum)&&next.minimum>=0&&next.minimum<=next.code,'Minimum version cannot exceed published version.');
   next.updateMode=data.updateMode==='in_app'?'in_app':'store';
   next.forceUpdate=data.forceUpdate===true;
   sql.prepare('INSERT OR REPLACE INTO app_settings VALUES(1,?)').run(JSON.stringify(next));
   current=next;
   catalog.audit('App settings','Updated '+(section||'viewer controls'));
   return current;
  },
  record(metric,ip,value=1){
   check(metrics.includes(metric),'Unknown metric');
   const max=metric==='watchSec'?86400:metric.startsWith('usd.')?100000000:1;
   check(Number.isSafeInteger(value)&&value>=1&&value<=max,'Invalid value');
   if(!current.analytics)return;
   const count=limits.get(ip)||0;
   check(count<120&&limits.size<20000,'Try later',429);
   limits.set(ip,count+1);
   sql.prepare("INSERT INTO app_counts VALUES(date('now'),?,?) ON CONFLICT(day,metric) DO UPDATE SET total=total+excluded.total").run(metric,value);
  },
  daily(){
   return sql.prepare("SELECT day,metric,total FROM app_counts WHERE day>=date('now','-6 days') ORDER BY day").all();
  },
  report(){
   return Object.fromEntries(sql.prepare("SELECT metric,sum(total) AS n FROM app_counts WHERE day>=date('now','-6 days') GROUP BY metric").all().map(x=>[x.metric,x.n]));
  }
 };
}
