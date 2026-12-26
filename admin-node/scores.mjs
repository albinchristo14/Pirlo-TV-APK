// OpenLigaDB results are kept apart from catalog metadata and streaming URLs.

const leagues=new Map([

 ['bundesliga','bl1'],['germany bundesliga','bl1'],['1 bundesliga','bl1'],

 ['2 bundesliga','bl2'],['germany 2 bundesliga','bl2'],

 ['premier league','pl'],['england premier league','pl'],['english premier league','pl'],

 ['champions league','ucl'],['uefa champions league','ucl'],['europe uefa champions league','ucl']

]);

const clean=s=>String(s||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();

const team=s=>clean(s).replace(/\b(fc|afc|cf|sc|sv|bsc|vfb|vfl)\b/g,'').replace(/ +/g,' ').trim();

const names=t=>[t?.teamName,t?.shortName,t?.tla].map(team).filter(x=>x.length>=3);

export function result(row,games){

 const pair=row.title.replace(/\s*\[(4k|hd|sd|uhd|fhd)\]$/i,'').split(':').at(-1).trim().split(/\s+(?:vs?\.?|at|[-–—])\s+/i).map(team);

 if(pair.length!==2||pair[0]===pair[1])return;

 const kickoff=Date.parse(row.start),found=[];

 for(const g of games){

   if(!(Math.abs(Date.parse(g.matchDateTimeUTC)-kickoff)<=900000))continue;

   const a=names(g.team1),b=names(g.team2);

   const forward=a.includes(pair[0])&&b.includes(pair[1]),reverse=a.includes(pair[1])&&b.includes(pair[0]);

   if(forward===reverse)continue;

   const tally=g.matchResults?.find(x=>x.resultTypeID===2);

   const goals=g.goals?.filter(x=>Number.isInteger(x.scoreTeam1)&&Number.isInteger(x.scoreTeam2))

     .sort((a,b)=>b.scoreTeam1+b.scoreTeam2-a.scoreTeam1-a.scoreTeam2);

   const home=tally?.pointsTeam1??goals?.[0]?.scoreTeam1,away=tally?.pointsTeam2??goals?.[0]?.scoreTeam2;

   if([home,away].every(x=>Number.isInteger(x)&&x>=0&&x<=999))found.push({kickoff,home:reverse?away:home,away:reverse?home:away});

 }

 if(found.length===1)return found[0];

}

export function windowed(rows,now){

 return rows.map(r=>{

   const opensAt=Date.parse(r.start)-3600000;

     if(r.kind!=='event'||r.playImmediately||opensAt<=now)return r;

   const {routes,...meta}=r;

   return {...meta,opensAt:Number.isFinite(opensAt)?opensAt:null,streams:[],sources:[],playback:''};

 });

}

export function scoreboard(catalog,request=fetch){

 const feeds=new Map();

 let memo,expires=0;

 function poll(code,now){

   const state=feeds.get(code)||{games:[],updated:0,next:0};

   feeds.set(code,state);

   if(!state.busy&&now>=state.next){

     state.next=now+60000+Math.random()*6000;

     state.busy=true;

     const headers={'User-Agent':'PirloTV/1.0 (https://pirlotvapp.live/)'};
     const endpoint=process.env.DX_SCORE_TOKEN?'https://deportesx-football-scores.albinchristo14.workers.dev/':'https://api.openligadb.de/getmatchdata/';
     if(process.env.DX_SCORE_TOKEN)headers.Authorization='Bearer '+process.env.DX_SCORE_TOKEN;
     request(endpoint+code,{signal:AbortSignal.timeout(14000),redirect:'error',headers})

      .then(async res=>{

        if(!res.ok)throw Error('Unavailable');

        const games=await res.json();

        if(!Array.isArray(games))throw Error('Invalid response');

        state.games=games;state.updated=Date.now();state.errors=0;expires=0;

      }).catch(()=>{

        state.errors=Math.min(5,(state.errors||0)+1);

        state.next=Date.now()+60000*2**state.errors;

      }).finally(()=>{state.busy=false});

   }

   return now-state.updated<150000?state.games:[];

 }

 return function scores(now=Date.now()){

   if(now<expires)return memo;

   const scores=Object.create(null);

   for(const r of (catalog.effective?catalog.effective():catalog.list())){

     const kickoff=Date.parse(r.start);

     if(r.kind!=='event'||r.hidden||r.deleted||r.missing||!(kickoff<=now)||r.expiresAt<=now)continue;

     if(r.score&&r.scoreAt>=kickoff&&now-r.scoreAt<1800000){

       const [home,away]=r.score.split('-').map(Number);

       scores[r.key]={home,away,kickoff};

       continue;

     }

     const code=leagues.get(clean(r.category));

     if(!code||now-kickoff>10800000)continue;

     const value=result(r,poll(code,now));

     if(value)scores[r.key]=value;

   }

   expires=now+10000;

   return memo={source:'OpenLigaDB (www.openligadb.de) · ODbL 1.0 / Pirlo TV',scores};

 };

}

