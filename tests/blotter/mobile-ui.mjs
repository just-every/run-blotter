import assert from 'node:assert/strict';
import {chromium, expect} from '@playwright/test';
import {PDFDocument, PDFDict, PDFName, PDFNumber, PDFRawStream} from 'pdf-lib';
import {readFile, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {harness} from './harness.mjs';

const launch = (args=[]) => chromium.launch({headless:true, ...(process.env.BLOTTER_CHROMIUM_PATH ? {executablePath:process.env.BLOTTER_CHROMIUM_PATH} : {}), args:['--no-sandbox','--use-mock-keychain','--password-store=basic',...args]});
const cookies = (h,cookie) => cookie.split('; ').map(c => {const at=c.indexOf('=');return {name:c.slice(0,at),value:c.slice(at+1),url:h.origin};});
async function fixture() {
 const h=await harness();
 await h.json('/team',{email:'mobile@example.test',name:'Mobile preparer',role:'preparer'},h.owner);
 await h.json('/team/invite',{email:'mobile@example.test'},h.owner);
 h.prep=await h.login('mobile@example.test');
 const client=await h.json('/clients',{name:'synthetic-blotter-971',contactName:'Synthetic client',contactEmail:'mobile-client@example.test'},h.owner);
 const template=await h.json('/templates',{name:'Phone close',recurrence:'monthly',steps:'Review statement',requests:'Statement'},h.owner);
 const job=await h.json('/jobs',{clientId:client.id,templateId:template.id,periodStart:'2034-04-01',dueDate:'2034-05-15',dueNote:'Client agreement',preparerEmail:'mobile@example.test',reviewerEmail:'owner@example.test'},h.owner);
 await h.json('/team/rates',{scope:'client',clientId:client.id,rateCents:18000,effectiveFrom:'2000-01-01'},h.owner);
 return {h,job};
}
async function ready(h,context,page) {
 await context.addCookies(cookies(h,h.owner));await page.goto(h.origin+'/app');
 if(new URL(page.url()).pathname==='/setup'){await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup'}).click();await page.waitForURL('**/app');}
}
const panel = (page,title) => page.locator('section.panel').filter({has:page.getByRole('heading',{name:title,exact:true})}).first();
async function proof(page,name,region) {
 if(process.env.BLOTTER_MOBILE_EVIDENCE){
  await mkdir(process.env.BLOTTER_MOBILE_EVIDENCE,{recursive:true});
  for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await region.scrollIntoViewIfNeeded();await region.screenshot({path:`${process.env.BLOTTER_MOBILE_EVIDENCE}/${name}-${width}.png`});}
 }
 await page.setViewportSize({width:390,height:1000});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Phone screen has no horizontal overflow');
}
async function keyboard(locator,value) {
 await locator.focus();await expect(locator).toBeFocused();
 const focus=await locator.evaluate(el=>{const s=getComputedStyle(el);return s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>0||s.boxShadow!=='none';});
 assert.equal(focus,true,'Keyboard control has a visible focus indicator');
 if(value!==undefined)await locator.pressSequentially(value);else await locator.press('Enter');
}
async function accessibility(page) {
 await page.addScriptTag({content:await readFile('node_modules/axe-core/axe.min.js','utf8')});
 const failures=await page.evaluate(async()=> (await axe.run(document.querySelector('main'),{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]));
 assert.deepEqual(failures,[],'Phone main content meets automated WCAG AA checks');
}
async function tooltips(page) {
 for(const [control,label] of [[page.getByRole('button',{name:'Search',exact:true}),'Search workspace'],[page.locator('summary[aria-label]').first(),'Account menu']]){
  await control.focus();await expect(page.getByRole('tooltip')).toHaveText(label);
  await control.press('Escape');await expect(page.getByRole('tooltip')).toHaveCount(0);
  await control.blur();await control.hover();await expect(page.getByRole('tooltip')).toHaveText(label);await page.mouse.move(0,0);
 }
}

/** Invoked unconditionally by the existing timer flow in push Verify. */
export async function mobileTimeJourney() {
 const {h,job}=await fixture(),browser=await launch();
 try{
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:1000}});
  let page=await context.newPage();await ready(h,context,page);await context.clearCookies();await context.addCookies(cookies(h,h.prep));
  const open=async()=>{await page.goto(h.origin+'/app?job='+job.id);await page.getByRole('heading',{name:'synthetic-blotter-971 · Phone close',exact:true}).waitFor();};
  await open();await tooltips(page);
  let time=panel(page,'Time'),start=time.locator('form').filter({has:page.getByRole('button',{name:'Start timer',exact:true})});
  await keyboard(start.getByLabel('What you are working on'),'Phone reconciliation');
  await page.keyboard.press('Tab');await expect(start.getByLabel('Task (optional)')).toBeFocused();
  await start.getByLabel('Task (optional)').selectOption('1');await keyboard(start.getByRole('button',{name:'Start timer',exact:true}));
  await expect(time.getByText(/Timer running since/)).toBeVisible();
  const started=(await h.json('/jobs/'+job.id,undefined,h.prep)).timer;
  await page.close();page=await context.newPage();await open();time=panel(page,'Time');
  await expect(time.getByText(/Phone reconciliation/)).toBeVisible();await keyboard(time.getByRole('button',{name:'Stop timer',exact:true}));
  await expect(page.getByRole('status').filter({hasText:'Timer stopped'})).toBeVisible();
  const manual=time.locator('form').filter({has:page.getByRole('button',{name:'Record time',exact:true})});
  await manual.getByLabel('Date',{exact:true}).fill('2034-04-10');await keyboard(manual.getByLabel('Minutes',{exact:true}),'30');await keyboard(manual.getByLabel('Description',{exact:true}),'Phone manual entry');await manual.getByLabel('Task (optional)').selectOption('1');
  await keyboard(manual.getByRole('button',{name:'Record time',exact:true}));await expect(page.getByRole('status').filter({hasText:'Time recorded'})).toBeVisible();
  let detail=await h.json('/jobs/'+job.id,undefined,h.prep);
  assert.deepEqual(detail.time.map(t=>[t.description,t.minutes,t.rate_cents,t.amount_cents,t.step_ordinal]).sort(),[['Phone manual entry',30,18000,9000,1],['Phone reconciliation',1,18000,300,1]],'Timer and manual entry each sync exactly once with the snapshotted rate and task');
  assert.equal(detail.time.find(t=>t.description==='Phone reconciliation').date,started.started_at.slice(0,10));
  await h.json('/timer/stop',{},h.prep,404);
  await h.json('/team/rates',{scope:'client',clientId:detail.client.id,rateCents:24000,effectiveFrom:'2000-01-01'},h.owner);
  await page.reload();await expect(panel(page,'Time').locator('tbody tr')).toHaveCount(2);
  for(const [description,amount] of [['Phone reconciliation','USD 3.00'],['Phone manual entry','USD 90.00']]){
   const row=panel(page,'Time').locator('tbody tr').filter({hasText:description});
   await expect(row).toHaveCount(1);await expect(row).toContainText('USD 180.00/h');await expect(row).toContainText(amount);
  }
  assert.deepEqual((await h.json('/jobs/'+job.id,undefined,h.prep)).time.map(t=>t.rate_cents),[18000,18000],'Rate changes preserve both snapshots');
  await proof(page,'phone-time',panel(page,'Time'));await accessibility(page);
  // Close a broad fixed period in this isolated practice; no midnight boundary can escape it.
  for(const date of new Set(detail.time.map(t=>t.date))){const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));await h.json('/timesheets/submit',{weekStart:d.toISOString().slice(0,10)},h.prep);}
  for(const t of detail.time)await h.json(`/time/${t.id}/review`,{decision:'approve'},h.owner);
  await h.json('/periods/close',{startDate:'2000-01-01',endDate:'2099-12-31',note:'Approved close'},h.owner);
  await page.reload();time=panel(page,'Time');start=time.locator('form').filter({has:page.getByRole('button',{name:'Start timer',exact:true})});
  await start.getByLabel('What you are working on').fill('Locked timer');await start.getByRole('button',{name:'Start timer',exact:true}).click();await time.getByRole('button',{name:'Stop timer',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('closed');
  await expect(time.getByRole('button',{name:'Stop timer',exact:true})).toBeVisible();
  const locked=time.locator('form').filter({has:page.getByRole('button',{name:'Record time',exact:true})});
  await locked.getByLabel('Date',{exact:true}).fill('2034-04-10');await locked.getByLabel('Minutes',{exact:true}).fill('10');await locked.getByLabel('Description',{exact:true}).fill('Locked manual');await locked.getByRole('button',{name:'Record time',exact:true}).click();await expect(page.getByRole('alert')).toContainText('closed');
  assert.equal((await h.json('/jobs/'+job.id,undefined,h.prep)).time.length,2,'Locked writes create no time');
  await proof(page,'phone-time-locked',time);
  // End this exact browser session through the public sign-out door, then attempt its queued write.
  assert.equal((await page.request.post(h.origin+'/auth/signout',{headers:{origin:h.origin},data:{}})).status(),204);
  await context.addCookies(cookies(h,h.prep));
  await time.getByRole('button',{name:'Stop timer',exact:true}).click();await expect(page.getByRole('alert')).toContainText(/Sign in|session/i);
  assert.equal((await h.json('/jobs/'+job.id,undefined,h.owner)).time.length,2,'Revoked browser session cannot sync new time');
  await context.close();
 }finally{await browser.close();await h.close();}
}

/** Completes the actual client to-do and staff review in the existing portal flow. */
export async function mobileTaskJourney(h,{token,work,preparer,reviewer,phase}) {
 const browser=await launch();
 try{
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:1000}}),page=await context.newPage();await ready(h,context,page);await context.clearCookies();
  if(phase==='complete'){
   await page.goto(h.origin+'/portal/'+token);const todos=panel(page,'Your to-dos');
   await keyboard(todos.getByLabel('Reply (optional)'),'New BSB 062-000');await page.keyboard.press('Tab');await expect(todos.getByRole('button',{name:'Mark done',exact:true})).toBeFocused();await page.keyboard.press('Enter');
   await expect(page.getByRole('status')).toContainText('To-do completed');await expect(todos.getByRole('button',{name:'Mark done',exact:true})).toHaveCount(0);
   await proof(page,'client-task',todos);await accessibility(page);
   await context.addCookies(cookies(h,preparer));await page.goto(h.origin+'/app?job='+work.id);await expect(panel(page,'Client link').getByText(/completed .*New BSB 062-000/)).toBeVisible();await proof(page,'staff-task',panel(page,'Client link'));
  }else{
   await context.addCookies(cookies(h,reviewer));await page.goto(h.origin+'/app?job='+work.id);
   const review=page.locator('.review');await review.getByLabel('Review note').fill('Client response and statement checked');
   await proof(page,'staff-review',panel(page,'Checklist'));await keyboard(review.getByRole('button',{name:'Record decision',exact:true}));
   await expect(page.getByRole('status').filter({hasText:'Job signed off'})).toBeVisible();
   assert.equal((await h.json('/jobs/'+work.id,undefined,reviewer)).job.status,'signed_off');
   await accessibility(page);
   await context.clearCookies();await page.goto(h.origin+'/portal/'+token);await expect(page.getByRole('alert')).toBeVisible();await expect(page.getByRole('button',{name:'Mark done',exact:true})).toHaveCount(0);
   assert.equal((await h.request(`/api/blotter/portal/${token}/messages`,{body:'Revoked work'})).status,404,'Closed client link cannot sync new work');
  }
  await context.close();
 }finally{await browser.close();}
}

/** Runs in push Verify through mobile-upload.test.mjs; asserts phone behavior once. */
export async function mobileUploadJourney(h,f,bytes) {
 const browser=await launch();
 try{
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:1000}}),page=await context.newPage();
  let interrupted=false,completionLost=false;
  await page.route('**/packet-uploads/*/chunks',async route=>{
   if(!interrupted){interrupted=true;const response=await route.fetch();assert.equal(response.status(),200);await route.abort('connectionreset');}
   else await route.continue();
  });
  await page.route('**/packet-uploads/*/complete',async route=>{
   if(!completionLost){completionLost=true;const response=await route.fetch();assert.equal(response.status(),200);await route.abort('connectionreset');}
   else await route.continue();
  });
  await page.goto(h.origin+'/portal/'+f.token);
  const request=panel(page,'Multi-page statement'),select=request.locator('input[type=file]');
  const original={name:'synthetic-blotter-982.pdf',mimeType:'application/pdf',buffer:bytes};
  await select.setInputFiles(original);await request.getByLabel('Page count',{exact:true}).fill('8');
  await page.keyboard.press('Tab');await keyboard(request.getByRole('button',{name:'Upload file',exact:true}));
  await expect(request.getByRole('alert')).toContainText('Confirmed chunks remain');
  await expect(request.getByText(new RegExp('262144 of '+bytes.length+' bytes confirmed')).last()).toBeVisible();
  const staged=await h.json(f.path);assert.equal(staged.length,1);assert.equal(staged[0].receivedBytes,262144);
  await page.reload();await expect(request.getByRole('button',{name:'Retry upload',exact:true})).toBeVisible();
  await expect(request.getByRole('button',{name:'Retry upload',exact:true})).toBeDisabled();
  await select.setInputFiles({...original,buffer:Buffer.alloc(bytes.length,1)});
  await request.getByRole('button',{name:'Retry upload',exact:true}).click();
  await expect(request.getByRole('alert')).toContainText('different file');
  assert.equal((await h.json(f.path))[0].receivedBytes,262144,'Wrong original sends no new bytes');
  await proof(page,'portal-upload-paused',request);await accessibility(page);
  await select.setInputFiles(original);await page.keyboard.press('Tab');await keyboard(request.getByRole('button',{name:'Retry upload',exact:true}));
  await expect(request.getByRole('status')).toContainText('Filed');
  await expect(request.getByRole('button',{name:'Retry upload',exact:true})).toHaveCount(0);
  assert.equal(interrupted,true);assert.equal(completionLost,true);
  const files=(await h.json('/jobs/'+f.job.id,undefined,h.owner)).requests.flatMap(r=>r.files);
  assert.equal(files.length,1,'Reload and lost completion response file exactly one original');
  assert.deepEqual(Buffer.from(await(await h.request('/api/blotter/files/'+files[0].id,undefined,h.owner)).arrayBuffer()),bytes);
  assert.equal(files[0].uploaded_by,'portal contact '+f.client.contacts[0].id);
  await proof(page,'portal-upload-filed',request);await accessibility(page);
  await context.close();
 }finally{await browser.close();}
}

// Two synthetic camera pages. Distinct gray headers identify them, a dark left
// margin shows whether the crop removed pixels, and patterned bodies span chunks.
async function cameraFixture(path) {
 const width=960,height=1280;
 const frame=header=>{
  const pixels=Buffer.alloc(width*height*3/2,128);let noise=header;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   noise^=noise<<13;noise^=noise>>>17;noise^=noise<<5;
   pixels[y*width+x]=x<width/5?16:y<height/8?header:16+(noise>>>24)%220;
  }
  return Buffer.concat([Buffer.from('FRAME\n'),pixels]);
 };
 const first=frame(210),second=frame(68);
 await writeFile(path,Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F1:1 Ip A0:0 C420\n`),...Array(4).fill(first),...Array(4).fill(second)]));
}

/** Exercises the scanner through the portal and opens the result through the staff door. */
export async function mobileScanJourney(h,f) {
 const directory=await mkdtemp(join(tmpdir(),'blotter-camera-'));
 let browser;
 try{
  const videoPath=join(directory,'statement.y4m');await cameraFixture(videoPath);
  browser=await launch(['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--use-file-for-fake-video-capture='+videoPath]);
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:1000},permissions:['camera']});
  const page=await context.newPage();
  await page.addInitScript(()=>{
   const devices=navigator.mediaDevices,getCamera=devices.getUserMedia.bind(devices);
   devices.getUserMedia=()=>{
    devices.getUserMedia=getCamera;
    return new Promise(resolve=>{
     window.answerCameraPrompt=()=>{
      const stream=document.createElement('canvas').captureStream();
      window.lateCameraTrack=stream.getVideoTracks()[0];
      resolve(stream);
     };
    });
   };
  });
  await page.goto(h.origin+'/portal/'+f.token);
  const request=panel(page,'Multi-page statement');
  const scan=request.getByRole('button',{name:'Scan with camera',exact:true});
  await expect(scan).toBeEnabled();
  await keyboard(scan);
  const open=request.getByRole('button',{name:'Open camera',exact:true});
  await keyboard(open);
  await expect(request.getByRole('button',{name:'Close camera',exact:true})).toBeVisible();
  const picker=request.getByLabel('Take or choose a page photo');
  await expect(picker).toBeEnabled();
  const jpeg=await page.evaluate(()=>document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]);
  await picker.setInputFiles({name:'page.jpg',mimeType:'image/jpeg',buffer:Buffer.from(jpeg,'base64')});
  await expect(request.getByRole('img',{name:'Photo of page 1',exact:true})).toBeVisible();
  await page.evaluate(()=>window.answerCameraPrompt());
  await page.waitForFunction(()=>window.lateCameraTrack?.readyState==='ended');
  await expect(request.locator('video')).toHaveCount(0);
  await keyboard(request.getByRole('button',{name:'Remove page 1',exact:true}));
  await keyboard(open);
  const take=request.getByRole('button',{name:'Take photo',exact:true});
  await expect(take).toBeEnabled();
  const track=await request.locator('video').evaluateHandle(video=>video.srcObject.getVideoTracks()[0]);
  for(const [n,light] of [[1,true],[2,false]]){
   await page.waitForFunction(light=>{
    const video=document.querySelector('video');
    if(!video?.videoWidth)return false;
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(video,video.videoWidth/2,video.videoHeight/16,1,1,0,0,1,1);
    return (ctx.getImageData(0,0,1,1).data[0]>150)===light;
   },light);
   await take.press('Enter');
   await expect(request.getByRole('img',{name:`Photo of page ${n}`,exact:true})).toBeVisible();
  }
  const left=request.getByRole('group',{name:'Page 1',exact:true}).getByRole('slider',{name:'Crop left',exact:true});
  await left.fill('20');await expect(left).toHaveValue('20');
  await keyboard(request.getByRole('button',{name:'Move page 2 earlier',exact:true}));
  await expect(request.getByRole('group',{name:'Page 2',exact:true}).getByRole('slider',{name:'Crop left',exact:true})).toHaveValue('20');
  await proof(page,'portal-scanned-statement',request);
  await accessibility(page);
  await keyboard(request.getByRole('button',{name:'Save as PDF',exact:true}));
  await expect(request.getByText('Scanned statement.pdf · Pages: 2')).toBeVisible();
  assert.equal(await track.evaluate(track=>track.readyState),'ended','Saving releases the camera');
  await track.dispose();
  const downloadEvent=page.waitForEvent('download');
  await keyboard(request.getByRole('link',{name:'Download PDF',exact:true}));
  const download=await downloadEvent,saved=await readFile(await download.path());
  assert.equal(download.suggestedFilename(),'Scanned statement.pdf');
  assert.ok(saved.length>262144,'The scanned PDF spans multiple chunks');
  const statusUrl=h.origin+'/api/blotter'+f.path;
  const loseStatus=async route=>{
   if(route.request().method()==='GET')await route.abort('connectionreset');
   else await route.fallback();
  };
  const loseResponse=async route=>{
   const response=await route.fetch();assert.equal(response.status(),200);await route.abort('connectionreset');
  };
  await page.route(statusUrl,loseStatus);
  await page.route('**/packet-uploads/*/chunks',loseResponse,{times:1});
  await keyboard(request.getByRole('button',{name:'Upload file',exact:true}));
  await expect(request.getByRole('alert')).toContainText('Confirmed chunks remain');
  const refresh=request.getByRole('button',{name:'Check upload status',exact:true});
  await expect(refresh).toBeVisible();
  await expect(request.getByRole('button',{name:'Upload file',exact:true})).toBeDisabled();
  await page.unroute(statusUrl,loseStatus);
  await keyboard(refresh);
  const retry=request.getByRole('button',{name:'Retry upload',exact:true});
  await expect(retry).toBeEnabled();
  await expect(request.getByRole('status')).toContainText('262144 of');
  const [staged,...otherUploads]=await h.json(f.path);
  assert.deepEqual(otherUploads,[]);
  assert.deepEqual([staged.name,staged.pageCount,staged.receivedBytes],['Scanned statement.pdf',2,262144]);
  await page.reload();
  await expect(retry).toBeDisabled();
  await request.getByLabel('Reselect the exact original to resume').setInputFiles({name:staged.name,mimeType:'application/pdf',buffer:saved});
  await page.route(statusUrl,loseStatus);
  await page.route('**/packet-uploads/*/complete',loseResponse,{times:1});
  await keyboard(retry);
  await expect(refresh).toBeVisible();
  await page.unroute(statusUrl,loseStatus);
  await keyboard(refresh);
  await expect(request.getByRole('status')).toContainText('Filed');
  await expect(request.getByRole('button',{name:'Upload file',exact:true})).toBeDisabled();

  await ready(h,context,page);await page.goto(h.origin+'/app?job='+f.job.id);
  const detail=await h.json('/jobs/'+f.job.id,undefined,h.owner);
  assert.deepEqual(detail.requests.map(r=>r.files.map(file=>[file.name,file.uploaded_by])),[[[staged.name,'portal contact '+f.client.contacts[0].id]],[]]);
  // Custody and packets load separately and also link the original filed on the request.
  const fileId=detail.requests[0].files[0].id;
  const originalIn=title=>panel(page,title).getByRole('link',{name:staged.name,exact:true});
  const link=originalIn('Client documents');
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute('href',`/api/blotter/files/${fileId}`);
  for(const title of ['Document custody','Document packets']){
   const copy=originalIn(title);
   await expect(copy).toHaveCount(1);
   await expect(copy).toHaveAttribute('href',`/api/blotter/documents/${encodeURIComponent(fileId)}/file`);
  }
  const response=await page.request.get(new URL(await link.getAttribute('href'),h.origin).href);
  assert.equal(response.status(),200);assert.equal(response.headers()['content-type'],'application/pdf');
  const received=await response.body();assert.deepEqual(received,saved);

  const pdf=await PDFDocument.load(received);
  assert.equal(pdf.getPageCount(),2);
  const photos=pdf.getPages().map(page=>{
   const images=page.node.Resources().lookup(PDFName.of('XObject'),PDFDict);
   assert.equal(images.keys().length,1);
   const image=images.lookup(images.keys()[0],PDFRawStream);
   return {width:image.dict.lookup(PDFName.of('Width'),PDFNumber).asNumber(),height:image.dict.lookup(PDFName.of('Height'),PDFNumber).asNumber(),jpeg:Buffer.from(image.getContents()).toString('base64')};
  });
  assert.deepEqual(photos.map(({width,height})=>[width,height]),[[960,1280],[768,1280]],'Only the page moved to second is cropped');
  const levels=await page.evaluate(async photos=>{
   const samples=[];
   for(const {jpeg} of photos){
    const image=new Image();image.src='data:image/jpeg;base64,'+jpeg;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
    samples.push([0.05,0.5].map(x=>ctx.getImageData(Math.floor(x*image.width),64,1,1).data[0]));
   }
   return samples;
  },photos);
  assert.ok(levels[0][0]<35&&levels[0][1]>35&&levels[0][1]<110,'Second capture is first, with its dark margin');
  assert.ok(levels[1].every(level=>level>165),'First capture is second, with the dark margin removed');
  await context.close();
 }finally{await browser?.close();await rm(directory,{recursive:true,force:true});}
}
