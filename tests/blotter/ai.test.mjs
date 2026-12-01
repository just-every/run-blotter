import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {harness} from './harness.mjs';
import {aiBindings,aiEdge,aiFixture,noticeText,invoiceText,statementText} from './ai-fixture.mjs';
import {aiJourney} from './ai-ui.mjs';
import {replyFixture,replyReviewJourney,sha256} from './ai-reply-fixture.mjs';
const archiveRows=(text,table)=>text.trim().split('\n').map(JSON.parse).flatMap(p=>p.items??[]).filter(x=>x.table===table).map(x=>x.row);

test('AI assistance requires owner enablement, an authorized explicit click and masked selected source, retaining metadata and only human-saved output',async()=>{
 const h=await harness({bindings:aiBindings,aiResponse:aiEdge});try{
  const s=await aiFixture(h),before=h.mails.length;
  assert.equal((await h.json('/ai/settings',undefined,h.owner)).enabled,false);
  await s.request('summary',s.prep,{},403);assert.equal(h.aiCalls.length,0);
  await h.json('/ai/settings',{enabled:true,attestationRef:''},h.owner,400);
  await h.json('/ai/settings',{enabled:true,attestationRef:'synthetic-blotter-3'},s.reviewer,403);await s.enable(true,1);
  await s.request('summary',s.prep,{confirm:false},400);assert.equal(h.aiCalls.length,0);
  await h.json(`/jobs/${s.j.id}/threads`,{title:'Internal private discussion',body:'synthetic-blotter-private-thread',anchor:'job'},s.prep);
  const outside=await s.start(s.outside.id);await h.json(`/jobs/${outside.id}/portal/messages`,{body:'synthetic-blotter-outside-context'},s.prep);
  await h.json(`/clients/${s.client.id}/credentials`,{label:'Private bank portal',url:'https://bank.example.test',username:'synthetic-blotter-6',password:'synthetic-blotter-7',notes:'Private vault context'},h.owner);
  const state=await h.json(`/jobs/${s.j.id}/ai`,undefined,s.prep);assert.ok(!JSON.stringify(state).includes('private-thread'));assert.equal(h.aiCalls.length,0);
  const r=await s.request(),payload=h.aiCalls[0],wire=JSON.stringify(payload),source=JSON.parse(payload.messages[1].content).source;
  for(const forbidden of ['123-45-6789','12-3456789','123456789012','987-65-4321','7654321','GB82 WEST','private-thread','outside-context','synthetic-blotter-7'])assert.ok(!wire.includes(forbidden));
  assert.ok(source.includes('2027-02-28'));assert.equal(payload.store,false);assert.equal(payload.tools,undefined);
  const metadata=await h.db.prepare('SELECT * FROM b_ai_requests WHERE id=?').bind(r.requestId).first();
  assert.equal(metadata.input_hash,createHash('sha256').update(source).digest('hex'));assert.equal(metadata.input_bytes,Buffer.byteLength(source));assert.equal(metadata.requested_by,'prep@example.test');
  assert.deepEqual(JSON.parse(metadata.source_ids),[s.file.id]);assert.equal(metadata.provider,'openai');assert.ok(metadata.model);assert.ok(metadata.requested_at);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM b_ai_drafts').first()).n,0);
  const audits=(await h.json('/team',undefined,h.owner)).audit.filter(a=>a.action==='ai.request');assert.equal(audits.length,1);assert.equal(audits[0].actor,'prep@example.test');assert.ok(!JSON.stringify(audits).includes('CP2000'));
  const draft=await h.json(`/ai/requests/${r.requestId}/draft`,{output:{...r.output,reply:'My reviewed reply, still a draft.'}},s.prep);
  assert.equal(draft.output.reply,'My reviewed reply, still a draft.');assert.equal(h.mails.length,before);
  await h.json(`/ai/drafts/${draft.id}/reply-review`,{decision:'reject',value:draft.output.reply,textSha256:sha256(draft.output.reply),sourceFingerprint:draft.source_fingerprint,recipients:[],attachments:[]},s.prep);assert.equal(h.mails.length,before);
  await s.request('summary',s.prep,{},409);assert.equal(h.aiCalls.length,1,'Exhausted approval never sends another request');
  await s.enable(false);await s.request('summary',s.prep,{},403);assert.equal(h.aiCalls.length,1);
  await replyReviewJourney(h,s);
 }finally{await h.close();}
});

test('AI-001: a separate portal send delivers the exact reviewed reply once to its contact under live access',async()=>{
 const h=await harness({bindings:aiBindings,aiResponse:aiEdge});try{
  const s=await aiFixture(h,'other@example.test');await s.enable(true,10);
  const f=await replyFixture(h,s);
  await h.json(`/requests/${s.d.requests[0].id}/decide`,{decision:'return',note:'Please provide the requested-period original.'},s.prep);
  const linkFor=async (contactId,jobId=s.j.id)=>new URL((await h.json(`/jobs/${jobId}/reminders`,{contactId,message:'Open this job in the portal.'},s.prep)).portalUrl).pathname;
  const primary=await linkFor(f.primary.id),second=await linkFor(f.second.id);
  const outsideJob=await s.start(s.outside.id,'2027-01-01');
  const outsideContact=await h.json(`/clients/${s.outside.id}/contacts`,{name:'Same address, separate entity',email:f.primary.email,authorized:true,portal:true,emailConsent:true,requestConsent:true},h.owner);
  const outside=await linkFor(outsideContact.id,outsideJob.id);
  const view=(path,status=200)=>h.json(path,undefined,'',status);
  const send=(draft,review,who=s.prep,status=200)=>h.json(`/ai/drafts/${draft.id}/send-to-portal`,{reviewId:review.id},who,status);
  await h.json(`/jobs/${s.j.id}/portal/messages`,{body:noticeText},s.prep);

  // An existing grant can reference an original on another job on this same entity.
  const otherJob=await s.start(s.client.id,'2027-01-01'),request=(await s.detail(otherJob.id)).requests[0];
  const original='Original bytes already shared with both contacts.';
  const file=await h.json(`/requests/${request.id}/files`,{name:'Shared original.txt',mime:'text/plain',contentBase64:Buffer.from(original).toString('base64')},s.prep);
  const access=await f.grant(file.id,[f.primary.id,f.second.id]);
  const draft=await f.prepare({sourceKind:'portal',sourceId:s.j.id});
  const intent=await f.intent(draft);
  intent.recipients=intent.recipients.filter(c=>c.id===f.primary.id);
  intent.attachments=[{id:file.id,sha256:sha256(original),accessRevision:access.revision}];
  intent.value='Please confirm the first amount.\n\nKeep the original for your records.';
  intent.textSha256=sha256(intent.value);
  const review=(await f.review(draft,intent)).review;
  assert.deepEqual((await view(primary)).messages.map(m=>m.body),[noticeText]);
  await send(draft,review,s.reviewer,403);
  await send(draft,{id:'different-review'},s.prep,409);
  const mailCount=h.mails.length,providerCalls=h.aiCalls.length;
  const [first,retry]=await Promise.all([send(draft,review),send(draft,review)]);
  assert.deepEqual(first.delivery,retry.delivery);
  assert.deepEqual([first.replayed,retry.replayed].sort(),[false,true]);
  assert.deepEqual((await h.json(`/ai/drafts/${draft.id}/reply-review`,undefined,s.prep)).delivery,first.delivery);
  assert.equal(h.mails.length,mailCount);assert.equal(h.aiCalls.length,providerCalls);
  assert.equal((await h.json(`/documents/${file.id}/access`,undefined,h.owner)).revision,access.revision);
  const messages=(await view(primary)).messages, delivered=messages.find(m=>m.id===first.delivery.id);
  assert.equal(messages.filter(m=>m.body===intent.value).length,1);
  assert.equal(delivered.body,intent.value);
  assert.deepEqual(delivered.files.map(f=>f.name),['Shared original.txt']);
  assert.deepEqual((await view(second)).messages.map(m=>m.body),[noticeText]);
  assert.deepEqual((await view(outside)).messages,[]);
  const attachment=`/messages/${delivered.id}/files/${delivered.files[0].ordinal}`;
  const download=path=>h.request('/api/blotter'+path+attachment);
  const bytes=await download(primary);
  assert.equal(bytes.status,200);assert.equal(await bytes.text(),original);
  assert.equal((await download(second)).status,404);
  assert.equal((await download(outside)).status,404);
  const sent=(await h.json('/team',undefined,h.owner)).audit.filter(a=>a.action==='ai.reply_sent');
  assert.deepEqual(sent.map(a=>[a.actor,a.object_id]),[['prep@example.test',delivered.id]]);
  const history=(await h.json(`/clients/${s.client.id}/history?kind=messages`,undefined,s.prep)).history;
  assert.deepEqual(history.filter(e=>e.action==='ai.reply_sent').map(e=>[e.actor,e.job_id,e.object_id]),[['prep@example.test',s.j.id,delivered.id]]);
  assert.equal((await h.json(`/ai/drafts/${draft.id}`,undefined,s.prep)).source.text,draft.source.text);

  const colleague=await h.login('other@example.test');
  const colleagueJob=await h.json(`/jobs/${s.j.id}`,undefined,colleague);
  assert.equal(colleagueJob.job.access,'task');
  assert.equal(colleagueJob.portal,null);
  const colleagueReview=await h.json(`/ai/drafts/${draft.id}/reply-review`,undefined,colleague);
  assert.equal(colleagueReview.delivery,null);
  assert.ok(colleagueReview.recipients.every(c=>!c.hasPortalLink));
  const searchPath='/search?type=portal%20message&q=Keep%20the%20original%20for%20your%20records';
  assert.ok((await h.json(searchPath,undefined,s.prep)).results.some(r=>r.id===delivered.id));
  assert.ok(!(await h.json(searchPath,undefined,colleague)).results.some(r=>r.id===delivered.id));
  assert.ok(!(await h.json(`/clients/${s.client.id}/history?kind=messages`,undefined,colleague)).history.some(e=>e.object_id===delivered.id));

  const multiple=await f.prepare();
  const multiReview=(await f.review(multiple,await f.intent(multiple))).review;
  assert.equal(multiReview.recipients.length,2);
  await send(multiple,multiReview,s.prep,409);
  const rejected=await f.prepare();
  const rejection=await f.intent(rejected,{decision:'reject',recipients:[],attachments:[]});
  await send(rejected,(await f.review(rejected,rejection)).review,s.prep,409);
  const pending=await f.prepare();
  const pendingReview=(await f.review(pending,await f.intent(pending,{recipients:intent.recipients,attachments:intent.attachments}))).review;
  await f.grant(file.id,[f.second.id]);
  await send(pending,pendingReview,s.prep,409);
  assert.deepEqual((await view(primary)).messages.find(m=>m.id===delivered.id).files,[]);
  assert.equal((await download(primary)).status,404);

  const withdrawn=await f.prepare();
  const withdrawnReview=(await f.review(withdrawn,await f.intent(withdrawn,{recipients:intent.recipients,attachments:[]}))).review;
  const current=await h.json(`/clients/${s.client.id}/contacts`,{id:f.primary.id,revision:f.primary.revision,portal:false},h.owner);
  await send(withdrawn,withdrawnReview,s.prep,409);
  await view(primary,404);
  await h.json(`/clients/${s.client.id}/contacts`,{id:current.id,revision:current.revision,portal:true},h.owner);
  const renewed=await linkFor(current.id);
  assert.deepEqual((await view(renewed)).messages.map(m=>m.body),[noticeText]);
  assert.deepEqual((await view(second)).messages.map(m=>m.body),[noticeText]);
  assert.equal((await h.json('/team',undefined,h.owner)).audit.filter(a=>a.action==='ai.reply_sent').length,1);
  const handover={jobIds:[s.j.id],preparerEmail:'other@example.test'};
  const preview=await h.json('/bulk/reassign/preview',handover,h.owner);
  await h.json('/bulk/reassign',{...handover,fingerprint:preview.fingerprint},h.owner);
  await h.json(`/jobs/${otherJob.id}`,undefined,colleague,404);
  const staffAttachments=async who=>{
   const {portal}=await h.json(`/jobs/${s.j.id}`,undefined,who);
   return JSON.parse(portal.messages.find(m=>m.id===delivered.id).attachments);
  };
  assert.deepEqual((await staffAttachments(h.owner)).map(file=>file.name),['Shared original.txt']);
  assert.deepEqual(await staffAttachments(colleague),[]);
 }finally{await h.close();}
});

test('Document proposals require individual review, retain the source, copy only to an authorized same-job request and name unreadable sources',async()=>{
 const h=await harness({bindings:aiBindings,aiResponse:aiEdge});try{
  const s=await aiFixture(h);await s.enable(true,3,0.95);const original=await(await h.request(`/api/blotter/documents/${s.file.id}/file`,undefined,s.prep)).text();
  const r=await s.request('document');assert.match(r.output.validation[0],/2024.*2026/);assert.equal(r.review.needsReview,true);assert.equal(r.review.personRequired,true);
  const draft=await h.json(`/ai/requests/${r.requestId}/draft`,{output:r.output},s.prep);
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'name',decision:'accept',value:'Reviewed-2024-notice.txt'},s.prep);
  const outside=await s.start(s.outside.id),other=(await s.detail(outside.id)).requests[0];
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'routing',decision:'accept',targetRequestId:other.id},s.prep,404);
  const copied=await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'routing',decision:'accept',targetRequestId:s.d.requests[0].id},s.prep);
  const copyId=copied.decisions.find(d=>d.field==='routing').result_id;
  assert.equal(await(await h.request(`/api/blotter/documents/${copyId}/file`,undefined,s.prep)).text(),original);
  const d=await s.detail(s.j.id),copy=d.requests[0].files.find(f=>f.id===copyId);assert.equal(copy.name,'Reviewed-2024-notice.txt');assert.equal(d.requests[0].files.find(f=>f.id===s.file.id).name,'synthetic-blotter-notice.txt');
  assert.equal((await h.json(`/documents/${copyId}/access`,undefined,h.owner)).visibility,'internal');
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'routing',decision:'accept',targetRequestId:s.d.requests[0].id},s.prep,409);
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'validation:0',decision:'reject'},s.prep);
  const unreadable=await h.json(`/requests/${s.d.requests[0].id}/files`,{name:'illegible.png',mime:'image/png',contentBase64:Buffer.from('synthetic-blotter-4 unreadable scan').toString('base64')},s.prep);
  const failure=await s.request('document',s.prep,{sourceId:unreadable.id},422);assert.match(failure.error,/Unsupported or unreadable document: illegible.png/);assert.equal(h.aiCalls.length,1);
  const statement=await h.json(`/requests/${s.d.requests[0].id}/files`,{name:'wrong-period.txt',mime:'text/plain',contentBase64:Buffer.from(statementText).toString('base64')},s.prep);
  const wrong=await s.request('document',s.prep,{sourceId:statement.id});assert.match(wrong.output.validation[0],/Wrong-period/);assert.equal(wrong.source.expected.period,s.d.job.period_label);
  const wrongDraft=await h.json(`/ai/requests/${wrong.requestId}/draft`,{output:wrong.output},s.prep);await h.json(`/ai/drafts/${wrongDraft.id}/decisions`,{field:'validation:0',decision:'reject'},s.prep);
  assert.equal((await s.detail(s.j.id)).requests[0].status,'received','Mismatched evidence remains unaccepted for human review');
  const invoice=await h.json(`/requests/${s.d.requests[0].id}/files`,{name:'invoice.txt',mime:'text/plain',contentBase64:Buffer.from(invoiceText).toString('base64')},s.prep);
  const correct=await s.request('document',s.prep,{sourceId:invoice.id});assert.equal(correct.output.extraction.find(e=>e.field==='Period').value,'2026');assert.equal(correct.review.needsReview,false);assert.equal(correct.review.personRequired,true);
  const invoiceDraft=await h.json(`/ai/requests/${correct.requestId}/draft`,{output:correct.output},s.prep);
  await h.json(`/ai/drafts/${invoiceDraft.id}/decisions`,{field:'extraction:2',decision:'accept',value:'2025'},s.prep,400);
  await h.json(`/ai/drafts/${invoiceDraft.id}/decisions`,{field:'extraction:2',decision:'accept'},s.prep);await h.json(`/ai/drafts/${invoiceDraft.id}/decisions`,{field:'name',decision:'reject'},s.prep);
  assert.equal(await(await h.request(`/api/blotter/documents/${invoice.id}/file`,undefined,s.prep)).text(),invoiceText);assert.equal((await s.detail(s.j.id)).requests[0].files.length,5,'Only the explicitly accepted routing created a copy');
  const otherLogin=await h.login('other@example.test');await s.request('document',otherLogin,{},404);await h.json(`/ai/drafts/${draft.id}`,undefined,otherLogin,404);
  const key=await h.json('/keys',{label:'No model authority'},h.owner);await h.json(`/jobs/${s.j.id}/ai`,{purpose:'summary',sourceKind:'document',sourceId:s.file.id,confirm:true},'',401,{authorization:'Bearer '+key.key});
  assert.equal(await(await h.request(`/api/blotter/documents/${s.file.id}/file`,undefined,s.prep)).text(),noticeText);
  await h.json(`/files/${invoice.id}/erase`,{confirm:'invoice.txt',reason:'Withdraw this source and its derived draft'},h.owner);
  await h.json(`/ai/drafts/${invoiceDraft.id}`,undefined,h.owner,404);
 }finally{await h.close();}
});

test('Notice reading is practitioner-only, quotes each extracted value, records question choices and never changes deadlines or sends',async()=>{
 const h=await harness({bindings:aiBindings,aiResponse:aiEdge});try{
  const s=await aiFixture(h);await s.enable();const before=h.mails.length;
  await s.request('notice',s.prep,{},403);assert.equal(h.aiCalls.length,0);
  await h.json(`/clients/${s.client.id}/authorizations`,{kind:'2848',representative:'synthetic-blotter-practitioner',matters:[{form:'1040',from:2024,to:2024}]},h.owner);
  const r=await s.request('notice',s.reviewer);for(const item of r.output.extraction){assert.ok(noticeText.includes(item.quote));assert.ok(item.quote.includes(item.value));}
  assert.deepEqual(r.noticeContext.recordedAuthorizations,[],'A draft authorization never becomes recorded authority');assert.match(r.noticeContext.transcripts,/Unavailable/);assert.ok(!JSON.stringify(h.aiCalls).includes('synthetic-blotter-practitioner'));
  const draft=await h.json(`/ai/requests/${r.requestId}/draft`,{output:r.output},s.reviewer);
  await h.json(`/ai/drafts/${draft.id}`,undefined,s.prep,403);
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'question:0',decision:'accept'},s.reviewer);
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'question:1',decision:'reject'},s.reviewer);
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'plan:0',decision:'accept'},s.reviewer);
  const reviewed=await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'plan:1',decision:'reject'},s.reviewer);
  assert.deepEqual(reviewed.decisions.filter(d=>d.field.startsWith('plan:')).map(d=>({field:d.field,decision:d.decision,value:d.value})).sort((a,b)=>a.field.localeCompare(b.field)),r.output.plan.map((value,index)=>({field:`plan:${index}`,decision:index===0?'accept':'reject',value})));
  assert.equal(h.mails.length,before);assert.equal((await s.detail(s.j.id)).job.due_date,'2027-04-15');assert.equal((await h.json('/notices',undefined,h.owner)).length,0);
  assert.equal((await h.json(`/jobs/${s.j.id}/ai`,undefined,s.prep)).drafts.some(d=>d.id===draft.id),false);
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'extraction:2',decision:'accept'},s.reviewer);
  await h.json(`/ai/drafts/${draft.id}/decisions`,{field:'extraction:3',decision:'accept'},s.reviewer);
  assert.equal((await h.json('/notices',undefined,h.owner)).length,0,'Even reviewed fields remain proposals until a separate native staff action');
  const opened=await h.json('/notices',{fileId:s.file.id,agency:'IRS',jurisdiction:'federal',noticeType:r.output.extraction[0].value,taxPeriod:r.output.extraction[1].value,noticeDate:'2027-01-15',responseDue:r.output.extraction[3].value,assigneeEmail:'reviewer@example.test',plan:r.output.plan.join('\n')},s.reviewer);
  assert.equal(opened.source.id,s.file.id);assert.equal(opened.notice.due_verified_at,null);
  const agentKey=await h.json('/keys',{label:'Synthetic notice preparation'},h.owner);
  await h.json(`/notices/${opened.notice.id}/deadline`,{responseDue:'2027-03-01'},'',401,{authorization:'Bearer '+agentKey.key});
  const verified=await h.json(`/notices/${opened.notice.id}/deadline`,{responseDue:'2027-03-01'},s.reviewer);assert.equal(verified.notice.due_verified_by,'reviewer@example.test');assert.equal(verified.notice.response_due,'2027-03-01');
  const sent=await h.json(`/jobs/${s.j.id}/portal/messages`,{body:r.output.questions[0]},s.reviewer);assert.ok(sent.messages.some(m=>m.body===r.output.questions[0]));assert.ok(!sent.messages.some(m=>m.body===r.output.questions[1]));
  assert.equal(h.mails.length,before,'The human portal post never sends an email or contacts an agency');assert.equal(h.aiCalls.length,1);
 }finally{await h.close();}
});

test('Revoking firm enablement during a provider request discards its result and retains one attributed failed attempt without retry',async()=>{
 let s;
 const h=await harness({bindings:aiBindings,aiResponse:async payload=>{await s.enable(false);return aiEdge(payload);}});try{
  s=await aiFixture(h);await s.enable();const result=await s.request('summary',s.prep,{},409);
  assert.equal(result.output,undefined);assert.equal(h.aiCalls.length,1);
  assert.equal((await h.db.prepare('SELECT status FROM b_ai_requests').first()).status,'failed');
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM b_ai_drafts').first()).n,0);
  assert.equal((await h.db.prepare("SELECT COUNT(*) n FROM b_audit WHERE action='ai.request'").first()).n,1);
 }finally{await h.close();}
});

test('AI drafts travel with attributed history, restore disabled, honor holds and erasure, and fence stale restores',async()=>{
 const h=await harness({bindings:aiBindings,aiResponse:aiEdge}),copies=[];try{
  const s=await aiFixture(h);await s.enable();const f=await replyFixture(h,s),draft=await f.prepare(),r={output:draft.output};
  const intent=await f.intent(draft);intent.attachments=intent.attachments.filter(a=>a.id===f.file.id);
  intent.recipients=intent.recipients.filter(c=>c.id===f.primary.id);
  const review=(await f.review(draft,intent)).review;
  const sendPath=`/ai/drafts/${draft.id}/send-to-portal`,sendBody={reviewId:review.id};
  await h.json(sendPath,sendBody,s.prep,409);
  await h.json(`/requests/${s.d.requests[0].id}/decide`,{decision:'return',note:'Please provide the requested-period original.'},s.prep);
  const link=await h.json(`/jobs/${s.j.id}/reminders`,{contactId:f.primary.id,message:'Open the job in the portal.'},s.prep);
  const {delivery}=await h.json(sendPath,sendBody,s.prep);
  const download=await h.request('/api/blotter/backup',undefined,h.owner),archive=await download.text();assert.equal(download.status,200,archive.slice(0,1000));
  const sentRow=archiveRows(archive,'b_portal_items').find(row=>row.id===delivery.id);
  assert.deepEqual([sentRow.recipient_contact_id,sentRow.recipient_contact_revision,sentRow.ai_reply_review_id],[f.primary.id,f.primary.revision,review.id]);
  assert.deepEqual(archiveRows(archive,'b_portal_links'),[]);
  const restored=await harness({bindings:aiBindings,aiResponse:aiEdge});copies.push(restored);
  await restored.json('/restore',{archive,confirm:'RESTORE',acknowledge:'erasure history unverified: supply your latest erasure journal'},restored.owner);
  assert.equal((await restored.json('/ai/settings',undefined,restored.owner)).enabled,false);
  assert.equal((await restored.json(`/ai/drafts/${draft.id}`,undefined,restored.owner)).output.summary,r.output.summary);
  const historical=(await restored.json(`/ai/drafts/${draft.id}/reply-review`,undefined,restored.owner)).review;
  assert.deepEqual(historical,{...review,restored:1,historical:true});
  assert.deepEqual((await restored.json(`/ai/drafts/${draft.id}/reply-review`,undefined,restored.owner)).delivery,delivery);
  await restored.json(sendPath,sendBody,restored.owner,409);
  await restored.json(new URL(link.portalUrl).pathname,undefined,'',404);
  await restored.json(`/ai/drafts/${draft.id}/reply-review`,intent,restored.owner,409);
  const restoredArchive=await(await restored.request('/api/blotter/backup',undefined,restored.owner)).text();
  assert.deepEqual(archiveRows(restoredArchive,'b_ai_reply_reviews'),archiveRows(archive,'b_ai_reply_reviews'));
  assert.deepEqual(archiveRows(restoredArchive,'b_portal_items'),archiveRows(archive,'b_portal_items'));
  const restoredLink=async contactId=>new URL((await restored.json(`/jobs/${s.j.id}/reminders`,{contactId,message:'Open the restored job in the portal.'},restored.owner)).portalUrl).pathname;
  const intended=await restoredLink(f.primary.id),other=await restoredLink(f.second.id);
  const messages=(await restored.json(intended)).messages;
  assert.deepEqual(messages.map(m=>m.body),[intent.value]);
  assert.deepEqual((await restored.json(other)).messages,[]);
  const restoredFile=await restored.request(`/api/blotter${intended}/messages/${delivery.id}/files/1`);
  assert.equal(restoredFile.status,200);assert.equal(await restoredFile.text(),'synthetic-blotter-8: original attachment bytes');
  await restored.json(`/jobs/${s.j.id}/ai`,{purpose:'summary',sourceKind:'document',sourceId:s.file.id,confirm:true},restored.owner,403);assert.equal(restored.aiCalls.length,0);
  assert.deepEqual(archiveRows(await(await restored.request('/api/blotter/backup',undefined,restored.owner)).text(),'b_ai_requests'),archiveRows(archive,'b_ai_requests'));
  await h.json(`/requests/${s.d.requests[0].id}/files`,{name:'Requested-period original.txt',mime:'text/plain',contentBase64:Buffer.from('The original for the requested period.').toString('base64')},s.prep);
  await h.json(`/requests/${s.d.requests[0].id}/decide`,{decision:'accept'},s.prep);await h.json(`/jobs/${s.j.id}/steps`,{ordinal:1,done:true},s.prep);
  const d=await h.json(`/jobs/${s.j.id}/submit`,{revision:(await s.detail(s.j.id)).job.revision},s.prep);await h.json(`/jobs/${s.j.id}/review`,{revision:d.job.revision,decision:'signoff',note:'Reviewed original'},s.reviewer);
  const hold=await h.json(`/clients/${s.client.id}/retention`,{scope:'class',class:'derived_ai',kind:'hold',owner:'owner@example.test',reviewDate:'2999-01-01',reason:'Retain draft during review'},h.owner);
  await h.json(`/clients/${s.client.id}/lifecycle`,{revision:(await h.json(`/clients/${s.client.id}/detail`,undefined,h.owner)).revision,lifecycle:'archived'},h.owner);
  let preview=await h.json(`/clients/${s.client.id}/erasure/preview`,undefined,h.owner);assert.ok(preview.classes.find(c=>c.class==='derived_ai').held>0);assert.ok(preview.externalCopies.some(c=>c.source==='ai-provider'));
  assert.ok(preview.held.some(e=>e.table==='b_ai_reply_reviews'&&e.count===1));
  await h.json(`/files/${s.file.id}/erase`,{confirm:'synthetic-blotter-notice.txt',reason:'Attempt source erasure while its review class is held'},h.owner,409);
  await h.json(`/retention/${hold.id}/release`,{reason:'Review complete'},h.owner);
  const fileHold=await h.json(`/clients/${s.client.id}/retention`,{scope:'file',targetId:s.file.id,kind:'hold',owner:'owner@example.test',reviewDate:'2999-01-01',reason:'Preserve notice-derived evidence'},h.owner);
  preview=await h.json(`/clients/${s.client.id}/erasure/preview`,undefined,h.owner);assert.ok(preview.held.some(e=>e.table==='b_ai_drafts'&&e.count===1));
  await h.json(`/retention/${fileHold.id}/release`,{reason:'Source review complete'},h.owner);
  const principal=(await h.db.prepare("SELECT email FROM oa_operators WHERE role='owner'").first()).email;
  const attachmentHold=await h.json(`/clients/${s.client.id}/retention`,{scope:'file',targetId:f.file.id,kind:'hold',owner:principal,reviewDate:'2999-01-01',reason:'Preserve reviewed original membership'},h.owner);
  preview=await h.json(`/clients/${s.client.id}/erasure/preview`,undefined,h.owner);
  assert.ok(preview.held.some(e=>e.table==='b_ai_reply_reviews'&&e.count===1));
  assert.ok(preview.held.some(e=>e.table==='b_ai_drafts'&&e.count===1));
  const heldArchive=await(await h.request('/api/blotter/backup',undefined,h.owner)).text();
  const refused=await h.json(`/files/${s.file.id}/erase`,{confirm:'synthetic-blotter-notice.txt',reason:'Attempt separate source erasure while the selected attachment is held'},h.owner,409);
  assert.ok(refused.error.includes(attachmentHold.id.slice(0,8)),'Refusal names the attachment hold');
  assert.equal(await(await h.request(`/api/blotter/documents/${s.file.id}/file`,undefined,h.owner)).text(),noticeText);
  assert.equal(await(await h.request(`/api/blotter/documents/${f.file.id}/file`,undefined,h.owner)).text(),'synthetic-blotter-8: original attachment bytes');
  const afterRefusal=await(await h.request('/api/blotter/backup',undefined,h.owner)).text();
  for(const table of ['b_ai_reply_reviews','b_ai_drafts','b_ai_decisions','b_files'])assert.deepEqual(archiveRows(afterRefusal,table),archiveRows(heldArchive,table),table);
  assert.equal((await h.json(`/clients/${s.client.id}/retention`,undefined,h.owner)).marks.find(m=>m.id===attachmentHold.id).released_at,null);
  await h.json(`/retention/${attachmentHold.id}/release`,{reason:'Attachment review complete'},h.owner);
  preview=await h.json(`/clients/${s.client.id}/erasure/preview`,undefined,h.owner);assert.equal(preview.eligible,true,JSON.stringify(preview.blockers));assert.ok(preview.erase.some(e=>e.table==='b_ai_drafts'&&e.count===1));
  const receipt=await h.json(`/clients/${s.client.id}/erasure`,{planHash:preview.planHash,confirm:s.client.name,reason:'Erase derived drafts'},h.owner);assert.ok(receipt.steps.some(e=>e.table==='b_ai_drafts'&&e.count===1));
  assert.ok(receipt.steps.some(e=>e.table==='b_ai_reply_reviews'&&e.count===1));
  assert.ok(receipt.steps.some(e=>e.table==='b_portal_items'&&e.count===1));
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM b_ai_reply_reviews').first()).n,0);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM b_ai_drafts').first()).n,0);await h.json(`/ai/drafts/${draft.id}`,undefined,h.owner,404);
  const later=await(await h.request('/api/blotter/backup',undefined,h.owner)).text(),denied=await harness();copies.push(denied);
  const erasedMessage=archiveRows(later,'b_portal_items').find(row=>row.id===delivery.id);
  assert.equal(erasedMessage.body,'[erased]');assert.deepEqual(JSON.parse(erasedMessage.attachments),[]);
  assert.equal(erasedMessage.ai_reply_review_id,review.id);
  await denied.json('/restore',{archive,journal:later,confirm:'RESTORE'},denied.owner,409);
  const restoredHold=await restored.json(`/clients/${s.client.id}/retention`,{scope:'file',targetId:f.file.id,kind:'hold',owner:principal,reviewDate:'2999-01-01',reason:'Preserve historical reviewed attachment'},restored.owner);
  await restored.json(`/files/${s.file.id}/erase`,{confirm:'synthetic-blotter-notice.txt',reason:'Attempt source erasure with historical held evidence'},restored.owner,409);
  assert.deepEqual((await restored.json(`/ai/drafts/${draft.id}/reply-review`,undefined,restored.owner)).review,historical);
  await restored.json(`/retention/${restoredHold.id}/release`,{reason:'Historical review complete'},restored.owner);
  await restored.json(`/files/${s.file.id}/erase`,{confirm:'synthetic-blotter-notice.txt',reason:'Erase an unheld source and its historical derived review'},restored.owner);
  await restored.json(`/ai/drafts/${draft.id}`,undefined,restored.owner,404);
  assert.equal(archiveRows(await(await restored.request('/api/blotter/backup',undefined,restored.owner)).text(),'b_ai_reply_reviews').length,0);
 }finally{await h.close();for(const copy of copies)await copy.close();}
});

test('Staff AI settings, selected-source proposals, saved decisions and portal disclosure work at desktop and phone widths',async()=>{
 const h=await harness({bindings:aiBindings,aiResponse:aiEdge});try{const s=await aiFixture(h);await aiJourney(h,s);}finally{await h.close();}
});
