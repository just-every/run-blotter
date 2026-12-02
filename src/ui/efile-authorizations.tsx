import { useEffect, useState } from 'react';
import { api, Field, Form, readFile, when, type Row, type Run } from './common';

export function EfileAuthorizations({ detail, actor, run, tick }: { detail: Row; actor: Row; run: Run; tick: number }) {
  const [view, setView] = useState<Row>();
  const job = detail.job, path = `/jobs/${job.id}/efile-authorization`;
  useEffect(() => { setView(undefined); api(path).then(setView).catch(() => setView(undefined)); }, [job.id, tick]);
  if (!view?.eligible) return null;
  const files = detail.requests.flatMap((r: Row) => r.files ?? []).filter((f: Row) => !f.erased_at && f.mime === 'application/pdf');
  const signed = view.record?.signed;
  return <section className="panel" aria-label="Form 8879 authorization">
    <h2>Form 8879 authorization</h2>
    <p>1040 · tax year {view.taxYear} · married filing jointly</p>
    <p>Practitioner-recorded Form 8879 and required spouse roster. Tax-software provenance and signer identity are not verified.</p>
    <p className="notice" style={{ borderWidth: 1 }}>{view.readyToFile
      ? 'Filing review recorded. The job can move to Ready to file.'
      : 'Ready to file is blocked.'}</p>
    {view.reasons.length > 0 && <ul>{view.reasons.map((reason: string) => <li key={reason}>{reason}</li>)}</ul>}
    {view.record ? <>
      <p>{view.record.restored ? 'Restored historical authorization' : <a href={`/api/blotter${path}/original`}>Download unsigned original</a>} · {view.record.fileName}</p>
      <details><summary>Original digest and attribution</summary><p style={{ overflowWrap: 'anywhere' }}>SHA-256 {view.record.sha256}</p><p>Recorded by {view.record.recordedBy} · {when(view.record.recordedAt)}</p></details>
      {signed && <details><summary>Returned PDF and attribution</summary>
        <p>{view.record.canDownloadSigned ? <a href={`/api/blotter${path}/signed/${signed.id}`}>Download returned signed PDF</a> : signed.fileName}</p>
        <p style={{ overflowWrap: 'anywhere' }}>SHA-256 {signed.sha256}</p><p>Attached by {signed.attachedBy} · {when(signed.attachedAt)}</p>
        {signed.reviewedAt && <p>Filing review by {signed.reviewedBy} · {when(signed.reviewedAt)}</p>}
      </details>}
      {view.record.earlierSigned.length > 0 && <details><summary>Earlier returned PDFs</summary>
        <ul>{view.record.earlierSigned.map((pdf: Row) => <li key={pdf.id}>
          {view.record.canDownloadSigned ? <a href={`/api/blotter${path}/signed/${pdf.id}`}>Download version {pdf.version} · {pdf.fileName}</a> : `Version ${pdf.version} · ${pdf.fileName}`}
          <p style={{ overflowWrap: 'anywhere' }}>SHA-256 {pdf.sha256}</p><p>Attached by {pdf.attachedBy} · {when(pdf.attachedAt)}</p>
        </li>)}</ul>
      </details>}
      {view.canCollect && <details><summary>{signed ? 'Replace returned signed PDF' : 'Attach returned signed PDF'}</summary>
        <p>Download the unsigned original and have both spouses sign it by hand. Verify each spouse on the returned PDF. A replacement PDF needs both verifications again.</p>
        <Form label="Save returned PDF" submit={async data => run(async () => api(`${path}/signed`, {
          file: await readFile(data.signedPdf), previousId: signed?.id ?? null, matchesOriginal: data.matchesOriginal === 'on',
        }), 'Returned Form 8879 PDF attached')}>
          <Field label="Returned signed PDF" name="signedPdf"><input name="signedPdf" type="file" accept="application/pdf" required /></Field>
          <Field label="I compared this returned form with the original for this client and tax year" name="matchesOriginal" type="checkbox" />
        </Form>
      </details>}
      <ul>{view.record.signers.map((signer: Row) => <li key={signer.contactId}><strong>{signer.name}</strong> · required spouse, practitioner-recorded
        <p>{signer.verification
          ? `Handwritten signature verified by ${signer.verification.by} · ${when(signer.verification.at)}`
          : signed ? 'Awaiting handwritten signature verification.' : 'Signature: unavailable. KBA: unavailable.'}
          {!signer.currentAuthority && ' Current contact authority changed or was revoked.'}</p>
        {signed && view.canCollect && !signer.verification && <Form label={`Verify signature for ${signer.name}`} submit={async data => run(() => api(`${path}/verify`, {
          signedId: signed.id, contactId: signer.contactId, confirmed: data.confirmed === 'on',
        }), 'Handwritten signature verified')}>
          <Field label={`I checked ${signer.name}’s handwritten signature on this PDF`} name="confirmed" type="checkbox" />
        </Form>}
      </li>)}</ul>
      {view.canReview && <Form label="Approve filing review" submit={async data => run(() => api(`/jobs/${job.id}/review`, {
        decision: 'efile_ready', revision: job.revision, signedId: signed.id, note: data.note,
      }), 'Filing review approved. Move the job to Ready to file.')}>
        <Field label="Filing review note" name="note"><textarea name="note" rows={3} required /></Field>
      </Form>}
    </> : !actor.readOnly && job.status === 'open' && <details><summary>Review unsigned 8879 intake</summary>
      <p>First add the final PDF to this job’s Client documents. Then review that exact original and select both required spouses. This does not send the form.</p>
      {detail.requests.length > 0 && <label className="upload">Add final PDF<input aria-label="Final unsigned 8879 PDF" type="file" accept="application/pdf" onChange={e => {
        const file = e.target.files?.[0]; if (file) run(async () => api(`/requests/${detail.requests[0].id}/files`, await readFile(file)), 'Original added; review it below');
      }} /></label>}
      {files.length > 0 && <Form label="Record unsigned Form 8879" submit={async data => run(() => api(path, {
        jobId: job.id, clientId: view.clientId, taxYear: view.taxYear, form: view.form, filingStatus: view.filingStatus,
        fileId: data.fileId, spouseContactIds: [data.firstSpouse, data.secondSpouse],
        spouseContactRevisions: [data.firstSpouse, data.secondSpouse].map(contactId => view.contacts.find((c: Row) => c.id === contactId)?.revision),
        reviewedFinalUnsigned: data.reviewedFinalUnsigned === 'on', reviewedRequiredSigners: data.reviewedRequiredSigners === 'on',
      }), 'Unsigned original and reviewed spouse roster recorded')}>
        <Field label="Final unsigned original" name="fileId"><select name="fileId">{files.map((f: Row) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Field>
        <div className="row">{[['firstSpouse','First required spouse'],['secondSpouse','Second required spouse']].map(([name,label]) => <Field key={name} label={label} name={name}><select name={name} defaultValue="" required><option value="" disabled>Choose a current authorized signer</option>{view.contacts.map((c: Row) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>)}</div>
        <Field label="I reviewed this exact final PDF as unsigned Form 8879" name="reviewedFinalUnsigned" type="checkbox" />
        <Field label="I reviewed both contacts as the required spouses for this client and tax year" name="reviewedRequiredSigners" type="checkbox" />
      </Form>}
    </details>}
  </section>;
}
