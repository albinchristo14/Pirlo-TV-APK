import {readFileSync} from 'node:fs';
import {sign} from 'node:crypto';
import {appListingId} from './catalog.mjs';

// Pirlo TV Firebase project; the payload matches MatchMessagingService in the app.
const project=process.env.PIRLO_PUSH_PROJECT||'pirlotv-98e94';
const sender=process.env.PIRLO_PUSH_SENDER||'firebase-adminsdk-fbsvc@'+project+'.iam.gserviceaccount.com';
const topic=process.env.PIRLO_PUSH_TOPIC||'pirlo_match_alerts';
const updateTopic=process.env.PIRLO_UPDATE_TOPIC||'pirlo_updates';
const tokenUrl='https://oauth2.googleapis.com/token';
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
async function post(url,body,headers){
 const result=await fetch(url,{method:'POST',body,headers,signal:AbortSignal.timeout(7000),redirect:'error'});
 if(!result.ok)throw Error('Google HTTP '+result.status);
 return result.json();
}
function pirloMatchId(key){
 return key ? appListingId(key,'event') : '';
}
export async function sendUpdatePush(file,{title,body}){
 const iat=Math.floor(Date.now()/1000);
 const claims={iss:sender,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:tokenUrl,iat,exp:iat+900};
 const jwt=encode({alg:'RS256',typ:'JWT'})+'.'+encode(claims);
 const signature=sign('RSA-SHA256',Buffer.from(jwt),readFileSync(file)).toString('base64url');
 const token=await post(tokenUrl,new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:jwt+'.'+signature}));
 const message={topic:updateTopic,data:{type:'update',title,body},android:{priority:'high',ttl:'86400s',collapse_key:'pirlo-update'}};
 const headers={'content-type':'application/json',authorization:'Bearer '+token.access_token};
 await post('https://fcm.googleapis.com/v1/projects/'+project+'/messages:send',
   JSON.stringify({message}),headers);
 // Legacy bridge: 1.0.14 devices only subscribe to the alerts topic. The shared
 // collapse key replaces the duplicate on devices subscribed to both.
 try{
   await post('https://fcm.googleapis.com/v1/projects/'+project+'/messages:send',
     JSON.stringify({message:{...message,topic}}),headers);
 }catch{/* legacy topic is best-effort during the transition */}
}
export async function sendPush(file,campaign,settings={},validate=false){
 const iat=Math.floor(Date.now()/1000);
 const claims={iss:sender,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:tokenUrl,iat,exp:iat+900};
 const jwt=encode({alg:'RS256',typ:'JWT'})+'.'+encode(claims);
 const signature=sign('RSA-SHA256',Buffer.from(jwt),readFileSync(file)).toString('base64url');
 const token=await post(tokenUrl,new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:jwt+'.'+signature}));
 const notice=String(settings.notice||'').trim();
 const message={topic,data:{
   title:notice,
   body:String(settings.noticeEn||'').trim()||notice,
   match_id:pirloMatchId(settings.alertKey),
   alert_id:String(campaign).replace(/-/g,'')
 },android:{priority:'high',ttl:'1800s',collapse_key:'pirlo-alert'}};
 await post('https://fcm.googleapis.com/v1/projects/'+project+'/messages:send',
   JSON.stringify({validate_only:validate,message}),{'content-type':'application/json',authorization:'Bearer '+token.access_token});
}
