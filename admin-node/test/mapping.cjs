const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base='http://127.0.0.1:3198';
const server=require('node:child_process').spawn(process.execPath,[require('node:path').join(__dirname,'..','server.mjs')],{env:{...process.env,SKIP_SYNC:'1',DB_FILE:':memory:',ORIGIN:base,PORT:'3198',DX_HASH:require('node:crypto').createHash('sha256').update('local-test').digest('hex')},stdio:['ignore','pipe','inherit']});
(async()=>{
 let browser;
 try{
 await new Promise((resolve,reject)=>{server.stdout.once('data',resolve);server.once('exit',reject)});
 browser=await chromium.launch();
 const page=await browser.newPage({viewport:{width:390,height:850}});
 page.setDefaultTimeout(7000);
 page.on('pageerror',e=>console.error(e.message));
 await page.goto(base);
 await page.fill('[name=password]','local-test');await page.click('#signin button');
 await page.waitForSelector('[data-nav=mapping]');
 const save=async body=>{
 const res=await page.request.post(base+'/admin/save',{data:{...body,kind:'event',start:'2035-01-01T16:00:00.000Z'},headers:{Origin:base}});
 assert.ok(res.ok());return res.json()};
 const a=await save({title:'Spurs vs Manchester City',category:'EPL'});
 const b=await save({title:'Tottenham vs Man City',category:'Premier League'});
 await page.click('[data-nav=mapping]');
 await page.selectOption('#alias','EPL');await page.fill('#canonical','Premier League');
 await page.click('#leagueMap button');await page.waitForSelector('.mapping-row');
 await page.fill('#secondarySearch','Spurs');await page.selectOption('#secondary',a.key);
 await page.selectOption('#primaryMatch',b.key);
 await page.click('#linkMatch');await page.waitForSelector('.mapping-row:nth-of-type(2)');
 const read=async()=> (await (await fetch(base+'/v1/catalog')).json()).items;
 assert.ok((await read()).every(x=>x.title===b.title&&x.category===b.category));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 page.on('dialog',dialog=>dialog.accept());
 await page.click('[data-unmap]');await page.waitForFunction(()=>document.querySelectorAll('[data-unmap]').length===1);
 assert.ok((await read()).some(x=>x.title===a.title));
 await page.click('[data-nav=event]');await page.click('[data-map-event="'+a.key+'"]');
 assert.equal(await page.inputValue('#secondary'),a.key);
 console.log('Mobile mapping, publishing, undo and event shortcut passed');
 }finally{await browser?.close();server.kill()}
})().catch(e=>{console.error(e);process.exitCode=1});
