import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { harness } from './harness.mjs';
import { efileJourney, handwrittenEfileJourney } from './efile-authorizations-ui.mjs';
import { enroll } from './erasure-fixture.mjs';

const address = name => [name, 'example.test'].join(String.fromCharCode(64));
const owner = address('owner'), prepEmail = address('prep'), reviewerEmail = address('reviewer');
const door = j => `/jobs/${j.id}/efile-authorization`;
const detail = (h, j, who = h.owner) => h.json(`/jobs/${j.id}`, undefined, who);
const snapshotRows = (archive, table) => archive.trim().split('\n').map(JSON.parse).filter(p => p.kind === 'part').flatMap(p => p.items).filter(i => i.kind === 'row' && i.table === table).map(i => i.row);
async function fixture(h) {
  for (const [email, role] of [[prepEmail,'preparer'],[reviewerEmail,'reviewer'],[address('outside'),'preparer']]) {
    await h.json('/team', { email, name: email.split(String.fromCharCode(64))[0], role }, h.owner);
    await h.json('/team/invite', { email }, h.owner);
  }
  const prep = await h.login(prepEmail), reviewer = await h.login(reviewerEmail), outside = await h.login(address('outside'));
  const contact = name => ({ name, email: address(name.toLowerCase()), roles: ['tax'], authorized: true, signer: true, portal: true, requestConsent: true, emailConsent: true });
  const client = await h.json('/clients', { name: 'Synthetic married taxpayers', entityType: 'individual', contacts: [contact('Alex'),contact('Blair')] }, h.owner);
  const foreign = await h.json('/clients', { name: 'Synthetic foreign taxpayer', entityType: 'individual', contacts: [contact('Casey')] }, h.owner);
  await h.json('/deadlines/rules/us-1040/approve', {}, h.owner);
  const obligation = (await h.json(`/clients/${client.id}/obligations`, { ruleKey: 'us-1040', state: 'CA' }, h.owner)).id;
  const template = await h.json('/templates', { name: 'Synthetic 1040 return', recurrence: 'annual', steps: 'Review final return', requests: 'Practitioner originals' }, h.owner);
  const pdf = await PDFDocument.create(); pdf.addPage().drawText('Form 8879 final unsigned practitioner original');
  const bytes = Buffer.from(await pdf.save()), sha256 = createHash('sha256').update(bytes).digest('hex');
  const fileBody = { name: 'synthetic-blotter-101.pdf', mime: 'application/pdf', contentBase64: bytes.toString('base64') };
  const start = async year => {
    const j = await h.json('/jobs', { clientId: client.id, templateId: template.id, obligationId: obligation, periodStart: `${year}-01-01`, preparerEmail: prepEmail, reviewerEmail }, h.owner);
    const d = await detail(h, j), file = await h.json(`/requests/${d.requests[0].id}/files`, fileBody, prep);
    return { ...j, file, body: { jobId: j.id, clientId: client.id, taxYear: year, form: '8879', filingStatus: 'married_filing_jointly', fileId: file.id,
      spouseContactIds: client.contacts.map(c => c.id), spouseContactRevisions: client.contacts.map(c => c.revision), reviewedFinalUnsigned: true, reviewedRequiredSigners: true } };
  };
  const move = (j, sub, who = prep, expected = 200) => h.json(`/jobs/${j.id}/status`, { stage: 'in_progress', subStatusId: sub }, who, expected);
  return { client, foreign, prep, reviewer, outside, template, bytes, sha256, fileBody, start, move };
}

test('Unsigned 8879 intake through HTTP and browser: immutable original and reviewed spouses, once-only replay, live authority and protected readiness across direct, board, renamed, bulk and automation moves', async () => {
  const h = await harness(), copies = [];
  try {
    const s = await fixture(h), j = await s.start(2025), uiJob = await s.start(2024), raceJob = await s.start(2023);
    const read = (job = j, who = s.prep) => h.json(door(job), undefined, who);
    const before = await read(); assert.equal(before.record, null); assert.equal(before.readyToFile, false);
    for (const patch of [{clientId:s.foreign.id},{taxYear:2024},{jobId:uiJob.id},{form:'8878'},{fileId:uiJob.file.id}])
      await h.json(door(j), {...j.body,...patch}, s.prep, patch.fileId ? 404 : 409);
    await h.json(door(j), {...j.body,spouseContactIds:[s.client.contacts[0].id,s.foreign.contacts[0].id]}, s.prep, 409);
    await h.json(door(j), {...j.body,spouseContactIds:[s.client.contacts[0].id,s.client.contacts[0].id]}, s.prep, 400);
    await h.json(door(j), {...j.body,reviewedRequiredSigners:false}, s.prep, 400);
    await h.json(door(j), {...j.body,completed:true}, s.prep, 400);
    await h.json(door(j), j.body, s.outside, 404);
    const key = await h.json('/keys', {label:'Synthetic unsigned intake exclusion'}, h.owner);
    await h.json(door(j), j.body, '', 401, {authorization:'Bearer '+key.key});
    const mailCount=h.mails.length;
    const [one,two] = await Promise.all([h.json(door(j),j.body,s.prep),h.json(door(j),j.body,s.prep)]);
    assert.equal(h.mails.length,mailCount,'Unsigned intake creates no delivery or remote signing request');
    assert.deepEqual(one,two); assert.equal(one.record.sha256,s.sha256);
    assert.deepEqual(one.record.signers.map(c=>[c.contactId,c.name,c.signature,c.kba,c.currentAuthority]),s.client.contacts.map(c=>[c.id,c.name,'unavailable','unavailable',true]));
    assert.equal(one.record.recordedBy,prepEmail); assert.ok(one.record.recordedAt);
    const download = await h.request('/api/blotter'+door(j)+'/original',undefined,s.prep);
    assert.equal(download.status,200); assert.deepEqual(Buffer.from(await download.arrayBuffer()),s.bytes);
    assert.equal((await detail(h,j)).deadline.filing_recorded_at,null);
    await h.json(door(j),{...j.body,spouseContactIds:[...j.body.spouseContactIds].reverse(),spouseContactRevisions:[...j.body.spouseContactRevisions].reverse()},s.prep,409);
    const race = await Promise.all([h.request('/api/blotter'+door(raceJob),raceJob.body,s.prep),h.request('/api/blotter'+door(raceJob),{...raceJob.body,spouseContactIds:[...raceJob.body.spouseContactIds].reverse(),spouseContactRevisions:[...raceJob.body.spouseContactRevisions].reverse()},s.prep)]);
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
    const history = (await h.json(`/clients/${s.client.id}/history?kind=documents`,undefined,h.owner)).history.filter(e=>e.action==='efile.unsigned_recorded');
    for (const job of [j,raceJob]) assert.equal(history.filter(e=>e.object_id===job.id && e.actor===prepEmail).length,1);
    const protectedStatus = await h.json('/sub-statuses',{stage:'in_progress',name:'Ready to file',efileReady:true},h.owner);
    await s.move(j,protectedStatus.id,s.prep,409);
    await h.json(`/sub-statuses/${protectedStatus.id}`,{name:'Final preparation complete',clientLabel:'Prepared'},h.owner);
    await s.move(j,protectedStatus.id,s.prep,409);
    await h.json(`/sub-statuses/${protectedStatus.id}`,{efileReady:false},h.owner,409);
    await h.json(`/sub-statuses/${protectedStatus.id}/delete`,{},h.owner,409);
    await h.json(`/jobs/${j.id}/steps`,{ordinal:1,done:true},s.prep);
    await s.move(j,protectedStatus.id,s.prep,409);
    await h.json(`/jobs/${j.id}/status`,{stage:'completed'},s.prep,409);
    const signer = s.client.contacts[0], fields = [{type:'signature',contactId:signer.id,page:1,x:40,y:80,width:240,height:28,label:'Signature'}];
    await h.json(`/jobs/${j.id}/signatures`,{title:'Ordinary title',formKind:'general',mode:'parallel',contactIds:[signer.id],fields,file:s.fileBody},s.prep,409);
    const generalPdf=await PDFDocument.create();generalPdf.addPage().drawText('Synthetic general approval');
    const generalFile={...s.fileBody,name:'synthetic-blotter-102.pdf',contentBase64:Buffer.from(await generalPdf.save()).toString('base64')};
    await h.json(`/jobs/${j.id}/signatures`,{title:'Form 8879',formKind:'8879',mode:'parallel',contactIds:[signer.id],fields,file:generalFile},s.prep,409);
    const draft=await h.json(`/jobs/${j.id}/signatures`,{title:'Synthetic general approval',formKind:'general',mode:'parallel',contactIds:[signer.id],fields,file:generalFile},s.prep);
    const sent=await h.json(`/signatures/${draft.id}/send`,{revision:draft.revision},s.prep), token=new URL(sent.invitations[0].portalUrl).pathname.split('/').at(-1);
    const signing=await h.json(`/portal/${token}/signatures/${draft.id}`);
    await h.json(`/portal/${token}/signatures/${draft.id}/sign`,{revision:signing.revision,attempt:signing.attempt,consent:true,intent:true,consentVersion:signing.consentVersion,values:{[signing.fields[0].id]:signing.signerName}});
    assert.equal((await h.json(`/signatures/${draft.id}`,undefined,s.prep)).status,'completed');
    await s.move(j,protectedStatus.id,s.prep,409);
    const ordinary=await h.json('/sub-statuses',{stage:'in_progress',name:'Ready to file label only'},h.owner);
    await s.move(j,ordinary.id);await s.move(raceJob,ordinary.id);
    const plan=await h.json(`/sub-statuses/${ordinary.id}/delete/preview`,{toStage:'in_progress',toSubStatusId:protectedStatus.id},h.owner);
    assert.equal(plan.jobs.length,2);assert.match(plan.problems.join(' '),/individually after reviewing/);
    const priorJobs=await Promise.all([detail(h,j),detail(h,raceJob)]);
    await h.json(`/sub-statuses/${ordinary.id}/delete`,{toStage:'in_progress',toSubStatusId:protectedStatus.id,fingerprint:plan.fingerprint},h.owner,409);
    for(const [i,job] of [j,raceJob].entries())assert.deepEqual((await detail(h,job)).statusHistory,priorJobs[i].statusHistory);
    await h.json(`/sub-statuses/${ordinary.id}`,{efileReady:true},h.owner,409);
    const ruleBody={name:'Synthetic guarded readiness',clientIds:[s.client.id],trigger:{kind:'status',stage:'waiting'},action:{kind:'status',stage:'in_progress',subStatusId:protectedStatus.id},budget:5};
    const preview=await h.json('/automation/preview',ruleBody,h.owner);
    const rule=await h.json('/automation',{...ruleBody,fingerprint:preview.fingerprint},h.owner);
    await h.json(`/automation/${rule.id}/activate`,{},h.owner);
    await h.json(`/jobs/${j.id}/status`,{stage:'waiting'},s.prep);
    await h.json('/automation/run',{},h.owner);
    const attempts=(await h.json('/automation',undefined,h.owner)).attempts.filter(a=>a.rule_id===rule.id);
    assert.equal(attempts.length,1);assert.equal(attempts[0].status,'failed');assert.match(attempts[0].outcome,/staff session/);
    assert.equal((await detail(h,j)).job.open_stage,'waiting');
    // A designation racing a move cannot wrap an already-entered job or admit
    // a job through a target that became protected after its first read.
    const racingStatus=await h.json('/sub-statuses',{stage:'in_progress',name:'Synthetic designation race'},h.owner);
    const effects=await Promise.all([
      h.request(`/api/blotter/jobs/${j.id}/status`,{stage:'in_progress',subStatusId:racingStatus.id},s.prep),
      h.request(`/api/blotter/sub-statuses/${racingStatus.id}`,{efileReady:true},h.owner),
    ]);
    assert.deepEqual(effects.map(result=>result.status).sort(),[200,409]);
    const designation=(await h.json('/work-types',undefined,h.owner)).subStatuses.find(sub=>sub.id===racingStatus.id);
    const finalJob=(await detail(h,j)).job;
    assert.ok(designation.efile_ready ? finalJob.sub_status_id!==racingStatus.id : finalJob.sub_status_id===racingStatus.id);
    await efileJourney(h,{...s,job:uiJob,protectedStatus});
    for(const email of [prepEmail,reviewerEmail])await h.json('/access/people',{email,readOnly:false,clientIds:[s.client.id]},h.owner);
    await h.json(`/access/documents/${j.file.id}`,{classification:'Tax return',reason:'Current custodian only',emails:[reviewerEmail]},h.owner);
    await h.json(door(j),undefined,s.prep,404);
    await h.json(door(j),j.body,s.prep,404);
    assert.equal((await h.request('/api/blotter'+door(j)+'/original',undefined,s.prep)).status,404);
    assert.ok((await h.json(`/clients/${s.client.id}/history?kind=documents`,undefined,s.prep)).history.every(event=>event.object_id!==j.id||!event.action.startsWith('efile.')));
    await h.json(`/access/documents/${j.file.id}`,{classification:'Tax return',reason:'Restored staff custody',emails:[prepEmail,reviewerEmail]},h.owner);
    await h.json('/access/people',{email:prepEmail,readOnly:true,clientIds:[s.client.id]},h.owner);
    await h.json(door(j),j.body,s.prep,403);
    await h.json('/access/people',{email:prepEmail,readOnly:false,clientIds:[s.foreign.id]},h.owner);
    await h.json(door(j),undefined,s.prep,404);
    await h.json('/access/people',{email:prepEmail,readOnly:false,clientIds:[s.client.id]},h.owner);
    const staleJob=await s.start(2022);
    let current=(await h.json(`/clients/${s.client.id}/contacts`,undefined,h.owner)).find(c=>c.id===signer.id);
    const corrected=await h.json(`/clients/${s.client.id}/contacts`,{id:current.id,revision:current.revision,name:'Alex Corrected'},h.owner);
    await h.json(door(staleJob),staleJob.body,s.prep,409);
    assert.equal((await h.json(door(staleJob),undefined,s.prep)).record,null);
    const freshBody={...staleJob.body,spouseContactRevisions:[corrected.revision,staleJob.body.spouseContactRevisions[1]]};
    assert.equal((await h.json(door(staleJob),freshBody,s.prep)).record.signers[0].name,'Alex Corrected');
    current=corrected;
    await h.json(`/clients/${s.client.id}/contacts`,{id:current.id,revision:current.revision,signer:false},h.owner);
    assert.equal((await read()).record.signers[0].currentAuthority,false);
    await h.json(door(j),j.body,s.prep,409);
    assert.equal((await h.request('/api/blotter'+door(j)+'/original',undefined,s.prep)).status,409);
    const originalHistory = await h.json(`/clients/${s.client.id}/history?kind=documents`, undefined, s.reviewer);
    assert.ok(originalHistory.history.some(event => event.object_id === j.id && event.action === 'efile.unsigned_recorded'));
    const comparison = await h.json(`/clients/compare?a=${s.foreign.id}&b=${s.client.id}`, undefined, h.owner);
    const merge = await h.json('/clients/merge', {
      survivor: s.foreign.id, merged: s.client.id, authority: 'Confirmed duplicate synthetic filings',
      keep: Object.fromEntries(comparison.fields.filter(f => f.key !== 'source' && !f.same).map(f => [f.key, 'survivor'])),
      contactAuthority: Object.fromEntries([...comparison.a.contacts, ...comparison.b.contacts].map(c => [c.id, 'Confirmed authority on the merged synthetic client'])),
    }, h.owner);
    await h.json('/access/people', { email: reviewerEmail, readOnly: false, clientIds: [s.foreign.id] }, h.owner);
    assert.equal((await detail(h, j, s.reviewer)).job.client_id, s.foreign.id);
    await h.json(door(j), undefined, s.reviewer, 404);
    const mergedHistory = await h.json(`/clients/${s.foreign.id}/history?kind=documents`, undefined, s.reviewer);
    assert.ok(mergedHistory.history.every(event => !event.action.startsWith('efile.')));
    await h.json(`/clients/merges/${merge.id}/undo`, {}, h.owner);
    const codes=await enroll(h,h.owner),fresh=await h.login(owner);
    const refused=await h.send('/api/blotter'+door(uiJob),uiJob.body,fresh);
    assert.equal(refused.status,403);assert.equal((await refused.json()).mfa,'verify');
    await h.json('/mfa/verify',{recoveryCode:codes.recovery[0]},fresh);
    await h.json(door(uiJob),uiJob.body,fresh,409);
    await h.json('/team',{email:prepEmail,name:'Prep',role:'preparer',active:false},h.owner);
    assert.ok([401,403].includes((await h.send('/api/blotter'+door(j),undefined,s.prep)).status));
  } finally { await h.close(); for (const copy of copies) await copy.close(); }
});

test('Unsigned 8879 custody: classified previews, no invented signed clock, holds, original erasure receipts, exact inactive archive history and stale-restore refusal',async()=>{
  const h=await harness(),copies=[];
  try {
    const s=await fixture(h),j=await s.start(2025);
    const protectedStatus=await h.json('/sub-statuses',{stage:'in_progress',name:'Protected return release',efileReady:true},h.owner);
    await h.json(door(j),j.body,s.prep);
    const read=await h.json(door(j),undefined,s.prep);
    assert.equal((await h.request('/api/blotter'+door(j)+'/original',undefined,s.prep)).status,200);
    const archive=await(await h.request('/api/blotter/backup',undefined,h.owner)).text();
    const archived=snapshotRows(archive,'b_efile_authorizations');assert.equal(archived.length,1);
    assert.deepEqual(Buffer.from(archived[0].original_base64,'base64'),s.bytes);
    assert.deepEqual([archived[0].id,archived[0].file_sha256,archived[0].recorded_by,archived[0].recorded_at,archived[0].restored],[read.record.id,s.sha256,prepEmail,read.record.recordedAt,1]);
    assert.deepEqual(JSON.parse(archived[0].roster).map(c=>[c.contactId,c.name]),s.client.contacts.map(c=>[c.id,c.name]));
    const restored=await harness();copies.push(restored);
    await restored.json('/restore',{archive,confirm:'RESTORE',acknowledge:'erasure history unverified: supply your latest erasure journal'},restored.owner);
    const historical=await restored.json(door(j),undefined,restored.owner);
    assert.equal(historical.record.restored,true);assert.equal(historical.record.sha256,s.sha256);assert.equal(historical.readyToFile,false);
    assert.equal((await restored.json('/work-types',undefined,restored.owner)).subStatuses.find(row=>row.id===protectedStatus.id).efile_ready,1);
    await restored.json(`/jobs/${j.id}/status`,{stage:'in_progress',subStatusId:protectedStatus.id},restored.owner,409);
    await restored.json(door(j),j.body,restored.owner,409);
    assert.equal((await restored.request('/api/blotter'+door(j)+'/original',undefined,restored.owner)).status,409);
    let preview=await h.json(`/clients/${s.client.id}/erasure/preview`,undefined,h.owner);
    assert.ok(!preview.blockers.some(b=>/Unclassified/.test(b)));
    assert.equal(preview.classes.find(c=>c.class==='efile_auth').marker,1);
    assert.ok(!preview.records.some(r=>r.class==='efile_auth'),'Unsigned intake starts no signed-record retention clock');
    assert.ok(preview.externalCopies.some(c=>c.source==='efile-downloads'&&c.holder.includes(prepEmail)));
    const mark={kind:'hold',reason:'Practitioner original dispute',owner,reviewDate:'2999-01-01'};
    for(const scope of [{scope:'class',class:'efile_auth'},{scope:'job',targetId:j.id},{scope:'file',targetId:j.file.id}]) {
      const hold=await h.json(`/clients/${s.client.id}/retention`,{...mark,...scope},h.owner);
      preview=await h.json(`/clients/${s.client.id}/erasure/preview`,undefined,h.owner);
      assert.equal(preview.classes.find(c=>c.class==='efile_auth').held,1);
      await h.json(`/files/${j.file.id}/erase`,{confirm:s.fileBody.name,reason:'Held attempt'},h.owner,409);
      assert.equal((await h.json(door(j),undefined,h.owner)).record.sha256,s.sha256);
      await h.json(`/retention/${hold.id}/release`,{reason:'Reviewed and released'},h.owner);
    }
    await h.json(`/files/${j.file.id}/erase`,{confirm:s.fileBody.name,reason:'Practitioner requests original erasure'},h.owner);
    assert.equal((await h.json(door(j),undefined,h.owner)).record,null);
    assert.equal((await h.request('/api/blotter'+door(j)+'/original',undefined,h.owner)).status,404);
    await h.json(door(j),j.body,s.prep,404);
    const second=await s.start(2024);await h.json(door(second),second.body,s.prep);
    // Close through the existing independent review and explicit practitioner
    // acknowledgment doors, never by the unsigned record or a readiness override.
    for(const work of [j,second]) {
      let d=await detail(h,work);
      const ack=await h.json(`/requests/${d.requests[0].id}/files`,{name:'synthetic-blotter-103.txt',mime:'text/plain',contentBase64:Buffer.from('Synthetic practitioner agency acknowledgment').toString('base64')},s.prep);
      await h.json(`/requests/${d.requests[0].id}/decide`,{decision:'accept'},s.prep);
      await h.json(`/jobs/${work.id}/steps`,{ordinal:1,done:true},s.prep);
      assert.equal((await detail(h,work)).deadline.filing_recorded_at,null);
      await h.json(`/jobs/${work.id}/deadline/filing`,{fileId:ack.id,submissionId:'synthetic-blotter-104',acceptedOn:'2026-04-15'},s.prep);
      d=await detail(h,work);d=await h.json(`/jobs/${work.id}/submit`,{revision:d.job.revision},s.prep);
      await h.json(`/jobs/${work.id}/review`,{revision:d.job.revision,decision:'signoff',note:'Independent practitioner review'},s.reviewer);
    }
    const client=await h.json(`/clients/${s.client.id}/detail`,undefined,h.owner);
    await h.json(`/clients/${s.client.id}/lifecycle`,{lifecycle:'archived',revision:client.revision},h.owner);
    preview=await h.json(`/clients/${s.client.id}/erasure/preview`,undefined,h.owner);
    assert.equal(preview.eligible,true,preview.blockers.join(' '));
    assert.equal(preview.classes.find(c=>c.class==='efile_auth').marker,1);
    assert.ok(!preview.records.some(r=>r.class==='efile_auth'));
    const receipt=await h.json(`/clients/${s.client.id}/erasure`,{planHash:preview.planHash,confirm:s.client.name,reason:'Client requested whole-client erasure'},h.owner);
    assert.ok(receipt.steps.some(step=>step.table==='b_efile_authorizations'&&step.count===1));
    assert.ok((await h.json(`/erasures/${receipt.id}`,undefined,h.owner)).steps.some(step=>step.table==='b_efile_authorizations'&&step.count===1));
    await h.json(door(second),undefined,h.owner,404);
    const later=await(await h.request('/api/blotter/backup',undefined,h.owner)).text();
    const redacted=snapshotRows(later,'b_efile_authorizations').find(row=>row.id===read.record.id);
    assert.equal(redacted.original_base64,null);assert.equal(redacted.intent_sha256,null);assert.equal(redacted.roster,'[]');assert.equal(redacted.file_sha256,s.sha256);assert.ok(redacted.erased_at);
    const fenced=await harness();copies.push(fenced);
    await fenced.json('/restore',{archive,journal:later,confirm:'RESTORE'},fenced.owner,409);
  } finally {await h.close();for(const copy of copies)await copy.close();}
});

test('Handwritten 8879 completion through HTTP and browser: exact PDF, two spouses, independent review and retained evidence', async () => {
  const h = await harness(), copies = [];
  try {
    const s = await fixture(h), j = await s.start(2025), path = door(j);
    const protectedStatus = await h.json('/sub-statuses', { stage: 'in_progress', name: 'Ready to file', efileReady: true }, h.owner);
    await h.json(path, j.body, s.prep);
    const signedFile = async (...names) => {
      const pdf = await PDFDocument.load(s.bytes);
      names.forEach((name, index) => pdf.getPage(0).drawText(name, { x: 60, y: 600 - index * 35 }));
      return { name: 'returned-8879.pdf', mime: 'application/pdf', contentBase64: Buffer.from(await pdf.save()).toString('base64') };
    };
    const partial = await signedFile(s.client.contacts[0].name), complete = await signedFile(...s.client.contacts.map(c => c.name));
    const attach = { file: partial, previousId: null, matchesOriginal: true };
    await h.json(path + '/signed', attach, s.prep, 403);
    await h.json(path + '/signed', attach, h.owner, 403);
    await h.json(path + '/signed', attach, s.outside, 404);
    await h.json(path + '/signed', { ...attach, file: s.fileBody }, s.reviewer, 409);
    await h.json(path + '/signed', { ...attach, matchesOriginal: false }, s.reviewer, 400);
    const first = (await h.json(path + '/signed', attach, s.reviewer)).record.signed;
    const attest = { signedId: first.id, contactId: s.client.contacts[0].id, confirmed: true };
    await h.json(path + '/verify', { ...attest, contactId: s.foreign.contacts[0].id }, s.reviewer, 409);
    const one = await h.json(path + '/verify', attest, s.reviewer);
    assert.deepEqual(one.record.signers.map(c => c.signature), ['verified_handwritten', 'awaiting_verification']);
    assert.equal(one.readyToFile, false);
    assert.equal((await h.json(path + '/signed', attach, s.reviewer)).record.signed.id, first.id);
    await s.move(j, protectedStatus.id, s.prep, 409);
    const signatureAlerts = async () => (await h.json('/notifications', undefined, s.prep)).filter(n => n.job_id === j.id && n.kind === 'signature');
    assert.equal((await signatureAlerts()).length, 0);
    let work = await detail(h, j);
    const requestId = work.requests[0].id;
    await h.json(`/requests/${requestId}/decide`, { decision: 'accept' }, s.prep);
    await h.json(`/jobs/${j.id}/steps`, { ordinal: 1, done: true }, s.prep);
    const submit = async who => {
      const d = await detail(h, j, who);
      return h.json(`/jobs/${j.id}/submit`, { revision: d.job.revision }, who);
    };
    const review = (body, who, status = 200) => h.json(`/jobs/${j.id}/review`, body, who, status);
    work = await submit(s.prep);
    const decision = { decision: 'efile_ready', revision: work.job.revision, signedId: first.id, note: 'Independent filing review' };
    await review(decision, s.reviewer, 409);
    await review({ ...decision, decision: 'return' }, s.reviewer);
    await handwrittenEfileJourney(h, { ...s, job: j, protectedStatus, file: complete, submit: async () => {
      const before = await h.json(path, undefined, s.reviewer);
      assert.notEqual(before.record.signed.id, first.id);
      assert.deepEqual(before.record.signers.map(c => [c.signature, c.verification.by]), [
        ['verified_handwritten', reviewerEmail], ['verified_handwritten', reviewerEmail],
      ]);
      await h.json(path + '/verify', attest, s.reviewer, 409);
      await h.json(path + '/verify', { ...attest, signedId: before.record.signed.id }, s.reviewer);
      await s.move(j, protectedStatus.id, s.prep, 409);
      const ownSubmission = await submit(s.reviewer);
      const ownReview = { ...decision, revision: ownSubmission.job.revision, signedId: before.record.signed.id };
      await review(ownReview, s.reviewer, 403);
      await review({ ...ownReview, decision: 'return' }, s.reviewer);
      await submit(s.prep);
    } });
    const after = await h.json(path, undefined, s.reviewer), signed = after.record.signed;
    assert.equal(after.readyToFile, true);
    assert.equal(signed.reviewedBy, reviewerEmail);
    assert.equal((await detail(h, j)).job.sub_status_id, protectedStatus.id);
    assert.equal((await detail(h, j)).deadline.filing_recorded_at, null);
    const signedPath = id => '/api/blotter' + path + '/signed/' + id;
    assert.equal((await h.request(signedPath(signed.id), undefined, s.outside)).status, 404);
    const earlier = await h.request(signedPath(first.id), undefined, s.reviewer);
    assert.equal(earlier.status, 200);
    assert.equal(Buffer.from(await earlier.arrayBuffer()).toString('base64'), partial.contentBase64);
    await h.json(`/jobs/${j.id}/steps`, { ordinal: 1, done: false }, s.prep);
    const reopened = await detail(h, j);
    assert.equal(reopened.job.sub_status_id, null);
    assert.ok(reopened.statusHistory.some(e => e.from_sub_status_id === protectedStatus.id && e.to_sub_status_id === null));
    await h.json(`/jobs/${j.id}/steps`, { ordinal: 1, done: true }, s.prep);
    await s.move(j, protectedStatus.id, s.prep, 409);
    work = await submit(s.prep);
    await review({ ...decision, revision: work.job.revision, signedId: signed.id }, s.reviewer);
    await s.move(j, protectedStatus.id);
    const alerts = await signatureAlerts();
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].delivery, /in-app only/);
    assert.match(alerts[0].summary, /Both handwritten Form 8879 signatures verified/);
    await h.json(path + '/signed', { ...attach, previousId: signed.id }, s.reviewer, 409);
    await h.json(`/files/${signed.id}/erase`, { confirm: signed.fileName, reason: 'Early request' }, h.owner, 409);
    await h.json(`/files/${j.file.id}/erase`, { confirm: s.fileBody.name, reason: 'Early request' }, h.owner, 409);
    const expire = (id, status) => h.json('/retention/ready/confirm', { kind: 'efile_auth', id, reason: 'Confirm expiry' }, h.owner, status);
    await expire(signed.id, 409);
    await h.json('/retention/periods', { class: 'efile_auth', years: 3, reason: 'Use the recorded return retention floor' }, h.owner);

    const ordinaryJob = await s.start(2024);
    const ordinary = await h.json('/sub-statuses', { stage: 'in_progress', name: 'Preparing a return' }, h.owner);
    await s.move(ordinaryJob, ordinary.id);
    const archive = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    assert.equal(snapshotRows(archive, 'b_jobs').find(row => row.id === j.id).sub_status_id, protectedStatus.id);
    const restored = await harness();
    copies.push(restored);
    const restoredImport = await restored.json('/restore', { archive, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, restored.owner);
    assert.deepEqual(restoredImport.safetyChanges.find(c => c.table === 'b_jobs' && c.column === 'sub_status_id'),
      { table: 'b_jobs', column: 'sub_status_id', value: null, rows: 1 });
    const history = await restored.json(path, undefined, restored.owner);
    assert.deepEqual([history.record.restored, history.readyToFile, history.record.signed.sha256], [true, false, signed.sha256]);
    assert.equal((await detail(restored, j)).job.sub_status_id, null);
    assert.equal((await detail(restored, ordinaryJob)).job.sub_status_id, ordinary.id);
    assert.ok((await detail(restored, j)).statusHistory.some(e => e.to_sub_status_id === protectedStatus.id));
    await restored.json(`/jobs/${j.id}/status`, { stage: 'in_progress', subStatusId: protectedStatus.id }, restored.owner, 409);
    for (const [recordId, file] of [[signed.id, complete], [first.id, partial]]) {
      const response = await restored.request(signedPath(recordId), undefined, restored.owner);
      assert.equal(response.status, 200);
      assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'), file.contentBase64);
    }
    await restored.json(path + '/verify', { ...attest, signedId: signed.id }, restored.owner, 403);
    const contact = s.client.contacts[0];
    await h.json(`/clients/${s.client.id}/contacts`, { id: contact.id, revision: contact.revision, signer: false }, h.owner);
    assert.equal((await detail(h, j)).job.sub_status_id, null);
    await s.move(j, protectedStatus.id, s.prep, 409);

    const ack = await h.json(`/requests/${requestId}/files`, { name: 'irs-acknowledgment.txt', mime: 'text/plain', contentBase64: Buffer.from('Synthetic IRS acknowledgment').toString('base64') }, s.prep);
    await h.json(`/jobs/${j.id}/deadline/filing`, { fileId: ack.id, submissionId: 'synthetic-8879-return', acceptedOn: '2026-07-02' }, s.prep);
    work = await submit(s.prep);
    await review({ revision: work.job.revision, decision: 'signoff', note: 'Independent final sign-off' }, s.reviewer);
    const otherWork = await detail(h, ordinaryJob, s.prep);
    await h.json(`/requests/${otherWork.requests[0].id}/decide`, { decision: 'accept' }, s.prep);
    await h.json(`/jobs/${ordinaryJob.id}/steps`, { ordinal: 1, done: true }, s.prep);
    const otherSubmission = await h.json(`/jobs/${ordinaryJob.id}/submit`, {}, s.prep);
    await h.json(`/jobs/${ordinaryJob.id}/review`, { revision: otherSubmission.job.revision, decision: 'signoff', note: 'Independent final sign-off' }, s.reviewer);
    const client = await h.json(`/clients/${s.client.id}/detail`, undefined, h.owner);
    await h.json(`/clients/${s.client.id}/lifecycle`, { lifecycle: 'archived', revision: client.revision }, h.owner);
    const preview = await h.json(`/clients/${s.client.id}/erasure/preview`, undefined, h.owner);
    assert.equal(preview.eligible, true, preview.blockers.join(' '));
    assert.equal(preview.classes.find(c => c.class === 'efile_auth').retained, 2);
    assert.ok(preview.externalCopies.some(c => c.source === 'efile-signed-downloads' && c.holder.includes(reviewerEmail)));
    assert.ok(preview.externalCopies.some(c => c.source === 'archive-downloads'));
    const authorizationRecords = preview.records.filter(r => r.class === 'efile_auth');
    assert.equal(authorizationRecords.length, 2);
    for (const record of authorizationRecords) {
      assert.equal(record.clock, '2026-07-02');
      assert.equal(record.expiry, '2029-07-02');
    }
    await expire(signed.id, 409);

    await h.json(`/clients/${s.client.id}/erasure`, { planHash: preview.planHash, confirm: s.client.name, reason: 'Client requested erasure' }, h.owner);
    const later = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const archivedPdf = snapshotRows(later, 'b_efile_signed_pdfs').find(row => row.id === signed.id);
    assert.equal(archivedPdf.sha256, createHash('sha256').update(Buffer.from(complete.contentBase64, 'base64')).digest('hex'));
    assert.equal(archivedPdf.signed_base64, complete.contentBase64);
    assert.equal(archivedPdf.reviewed_by, reviewerEmail);
    assert.equal(JSON.parse(archivedPdf.verifications).length, 2);
    assert.ok(snapshotRows(later, 'b_efile_signed_pdfs').some(row => row.id === first.id && row.signed_base64 === partial.contentBase64));
    assert.equal((await h.request(signedPath(signed.id), undefined, s.reviewer)).status, 404);
    assert.equal((await h.request(signedPath(signed.id), undefined, h.owner)).status, 200);
    await expire(signed.id, 409);

    // Move only the source dates into the past to exercise confirmation without advancing the Worker clock.
    await h.db.batch([
      h.db.prepare('DROP TRIGGER b_jobs_signed_off'),
      h.db.prepare("UPDATE b_jobs SET due_date='2019-04-15' WHERE id=?").bind(j.id),
      h.db.prepare((await h.db.prepare("SELECT sql FROM sqlite_master WHERE name='b_jobs_signed_off'").first()).sql),
      h.db.prepare("UPDATE b_job_deadlines SET original_due='2019-04-15',relief_due=NULL,filing_accepted_on='2019-04-01' WHERE job_id=?").bind(j.id),
    ]);
    const ready = (await h.json('/retention/ready', undefined, h.owner)).ready.find(r => r.id === signed.id);
    assert.deepEqual([ready.clock, ready.expiry], ['2019-04-15', '2022-04-15']);
    const hold = await h.json(`/clients/${s.foreign.id}/retention`, {
      kind: 'hold', scope: 'class', class: 'efile_auth', firmWide: true, reason: 'Record preservation', owner, reviewDate: '2099-01-01',
    }, h.owner);
    await expire(signed.id, 409);
    await h.json(`/retention/${hold.id}/release`, { reason: 'Preservation reviewed' }, h.owner);
    assert.ok((await expire(signed.id, 200)).effects.some(e => e.table === 'b_efile_signed_pdfs' && e.count === 1));
    assert.ok((await expire(first.id, 200)).effects.some(e => e.table === 'b_efile_authorizations' && e.count === 1));
    const expired = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const erasedPdf = snapshotRows(expired, 'b_efile_signed_pdfs').find(row => row.id === signed.id);
    assert.deepEqual([erasedPdf.signed_base64, erasedPdf.verifications, erasedPdf.sha256, erasedPdf.reviewed_by], [null, '[]', signed.sha256, reviewerEmail]);
    assert.ok(erasedPdf.erased_at);
    assert.equal((await h.request(signedPath(signed.id), undefined, h.owner)).status, 404);
    const fenced = await harness();
    copies.push(fenced);
    await fenced.json('/restore', { archive: later, journal: expired, confirm: 'RESTORE' }, fenced.owner, 409);
  } finally { await h.close(); for (const copy of copies) await copy.close(); }
});
