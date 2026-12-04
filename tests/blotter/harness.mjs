// Runs the built Worker (dist/) in Miniflare with real D1 and migrations.
// Only paid mail, AI and payment provider boundaries may be replaced; routes and D1 stay real.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,readdir,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:net';
import {randomBytes,randomUUID} from 'node:crypto';
import {ownerSigninDigest} from '../../src/modules/operator-auth/owner-signin-grant.mjs';
const require=createRequire(await realpath('node_modules/wrangler/package.json'));
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {unstable_splitSqlQuery:splitSql}=require('wrangler');
// `bindings` adds Worker bindings; with RER_DEMO the owner keeps the bootstrap session (demo mail sends nothing).
// A probed free port can be taken by another runtime before Miniflare binds it (parallel
// test files start several); a start that loses that race tries again on a fresh port.
export async function harness(settings={}){
 for(let attempt=0;;attempt++){
  try{return await start(settings);}
  catch(e){if(e?.code!=='ERR_ADDRESS_IN_USE'||attempt>=3)throw e;}
 }
}
async function start({bindings={},mailResponse,aiResponse,stripeResponse,webhookResponse,identityResponse,clock,dist='dist'}={}){
 const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
 const directory=await mkdtemp(join(tmpdir(),'blotter-http-')),origin=`https://127.0.0.1:${port}`,mails=[],aiCalls=[];
 const server=resolve(dist,'server');
 const config=JSON.parse(await readFile(join(server,'wrangler.json'),'utf8'));
 const mailOff=bindings.MAIL_PROVIDER==='none';
 const mailSettings=mailOff?{}:{MAIL_FROM:'auth@example.test',MAIL_API_KEY:'test-only-provider-key'};
 const vars={AUTH_LOCAL:'false',AUTH_ORIGIN:origin,OWNER_EMAIL:'owner@example.test',SESSION_SECRET:randomBytes(32).toString('hex'),VAULT_KEY:randomBytes(32).toString('hex'),SETUP_TOKEN:randomBytes(32).toString('hex'),MAIL_PROVIDER:'resend',...mailSettings,...bindings};
 const modules=[config.main,...(await readdir(join(server,'assets'))).filter(f=>f.endsWith('.js')).map(f=>'assets/'+f)].map(f=>({type:'ESModule',path:join(server,f)}));
 if(clock !== undefined) {
  // The first dependency sets the test Worker’s clock before the built entry loads.
  modules.unshift({type:'ESModule',path:join(server,'test-entry.mjs'),contents:
    `import './test-clock.mjs'; export {default} from ${JSON.stringify('./'+config.main)};`},
  {type:'ESModule',path:join(server,'test-clock.mjs'),contents:`
    const NativeDate = globalThis.Date;
    globalThis.Date = class TestDate extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [${clock}])); }
      static now() { return ${clock}; }
    };`});
 }
 const options={...convertV4MiniflareOptions({
  host:'127.0.0.1',port,https:true,modulesRoot:server,modules,
  compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,
  assets:{directory:resolve(dist,'client'),routerConfig:{has_user_worker:true}},d1Databases:{DB:'blotter-test'},bindings:vars,
  // Paid provider boundaries only; the built application stays unchanged.
  outboundService:async request=>{if(identityResponse&&['login.microsoftonline.com','graph.microsoft.com'].includes(new URL(request.url).hostname))return identityResponse(request);if(request.url.startsWith('https://hooks.zapier.com/')&&webhookResponse)return webhookResponse(request);if(request.url.startsWith('https://api.stripe.com/v1/') && stripeResponse)return stripeResponse(request);if(request.url==='https://api.openai.com/v1/chat/completions' && aiResponse){const payload=await request.clone().json();aiCalls.push(payload);return aiResponse(payload,request);}if(request.url==='https://challenges.cloudflare.com/turnstile/v0/siteverify'){const data=await request.formData();return Response.json({success:data.get('response')==='test-accepted-challenge'});}assert.equal(request.url,'https://api.resend.com/emails');mails.push(await request.json());return mailResponse ? mailResponse(mails.at(-1),mails,request) : Response.json({id:'test-mail-'+mails.length});},
 }),resourcePersistencePath:join(directory,'state')};
 let mf=new Miniflare(options);
 const send=async(path,body,cookie='',extra={},method=body===undefined?'GET':'POST')=>{
  const multipart=body instanceof FormData ? new Request(origin+path,{method:'POST',body}) : null;
  return mf.dispatchFetch(origin+path,{redirect:'manual',method,headers:{origin,host:new URL(origin).host,'CF-Connecting-IP':'192.0.2.1',...(multipart?{'content-type':multipart.headers.get('content-type')}:body===undefined?{}:{'content-type':'application/json'}),...(cookie?{cookie}:{}),...extra},...(body===undefined?{}:{body:multipart?await multipart.arrayBuffer():JSON.stringify(body)})});
 };

 // Sensitive administration and exports need a fresh step-up from installation (ACCESS-002). Tests that are not about the factor
 // record that confirmation for the session directly; the step-up and MFA journeys use the real enrollment and confirmation doors.
 const sessions=new Map();
 const remember=async(cookie,address)=>{const row=await(await mf.getD1Database('DB')).prepare('SELECT s.id FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id WHERE o.email=? ORDER BY s.created_at DESC,s.rowid DESC LIMIT 1').bind(address).first();sessions.set(cookie,{id:row.id,email:address});};
 const stepUp=async cookie=>{const {id,email}=sessions.get(cookie);await(await mf.getD1Database('DB')).prepare("INSERT OR REPLACE INTO b_access_stepups(session_id,email,method,verified_at) VALUES(?,?,'test harness',?)").bind(id,email,new Date().toISOString()).run();};
 // `request` confirms the step-up for a known session and retries once; `send` shows the refusal itself.
 const request=async(path,body,cookie='',extra={})=>{let r=await send(path,body,cookie,extra);
  if(r.status===403&&sessions.has(cookie)&&(await r.clone().json().catch(()=>({}))).mfa==='step-up'){await stepUp(cookie);r=await send(path,body,cookie,extra);}
  return r;};
 // Base replaces a refused upload larger than 64 KB with a plain 413, so a large archive meeting the step-up door arrives as that.
 const read=async r=>{const text=await r.text();try{return JSON.parse(text);}catch{return {error:text};}};
 const json=async(path,body,cookie,expected=200,extra={})=>{let r=await send('/api/blotter'+path,body,cookie,extra),b=await read(r);
  if((r.status===413||(r.status===403&&b.mfa==='step-up'))&&![403,413].includes(expected)&&sessions.has(cookie)){await stepUp(cookie);r=await send('/api/blotter'+path,body,cookie,extra);b=await read(r);}
  assert.equal(r.status,expected,JSON.stringify(b));return b;};
 async function login(email){
  assert.equal((await request('/auth/magic-link',{email})).status,202);
  const message=mails.toReversed().find(m=>m.to.includes(email));
  assert.ok(message,'Provider accepted a confirmation link');
  const token=(message.text??message.html).match(/\/auth\/confirm\?token=([^\s"&<]+)/)?.[1];
  assert.ok(token,'Mail includes a confirmation token');
  const result=await request('/auth/confirm',{token});assert.equal(result.status,303);
  const cookie=result.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');await remember(cookie,email);return cookie;
 }
 async function ownerSignin(db){
  // Stand in for the authorised D1 write from the deploy operator's `rer signin`.
  const token=randomBytes(32).toString('base64url'),now=Date.now();
  const written=await db.prepare(`INSERT INTO oa_owner_signins(id,token_hash,operator_id,operator_version,created_at,expires_at)
   SELECT ?,?,id,version,?,? FROM oa_operators WHERE email=? AND role='owner' AND status='active'`)
   .bind(randomUUID(),await ownerSigninDigest(token),now,now+60_000,vars.OWNER_EMAIL).run();
  assert.equal(written.meta.changes,1);
  const result=await request('/auth/owner-signin',{token});assert.equal(result.status,303);
  assert.equal((await request('/auth/owner-signin',{token})).status,400);
  const cookie=result.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');
  await remember(cookie,vars.OWNER_EMAIL);return cookie;
 }
 try{
  await mf.ready;let db=await mf.getD1Database('DB');
  for(const file of (await readdir('migrations/core')).filter(f=>f.endsWith('.sql')).sort())for(const sql of splitSql(await readFile(join('migrations/core',file),'utf8')))await db.prepare(sql).run();
  assert.equal((await request('/health')).status,200);
  const boot=await request('/auth/bootstrap',{token:vars.SETUP_TOKEN,displayName:'Principal'});assert.equal(boot.status,303,await boot.text());
  const owner=vars.RER_DEMO?boot.headers.getSetCookie().map(s=>s.split(';')[0]).join('; '):mailOff?await ownerSignin(db):await login(vars.OWNER_EMAIL);
  if(vars.RER_DEMO)await remember(owner,vars.OWNER_EMAIL);
  // The Worker's Cron Trigger door, fired as of a chosen time.
  const scheduled=async at=>(await mf.getWorker()).scheduled({scheduledTime:new Date(at),cron:'17 * * * *'});
  return {origin,owner,request,send,json,login,stepUp,mails,aiCalls,scheduled,get db(){return db;},restart:async()=>{await mf.dispose();for(let attempt=0;;attempt++){mf=new Miniflare(options);try{await mf.ready;db=await mf.getD1Database('DB');return;}catch(e){await mf.dispose();if(e?.code!=='ERR_ADDRESS_IN_USE'||attempt>=5)throw e;await new Promise(r=>setTimeout(r,250));}}},close:async()=>{await mf.dispose();await rm(directory,{recursive:true,force:true});}};
 }catch(e){await mf.dispose();await rm(directory,{recursive:true,force:true});throw e;}
}
