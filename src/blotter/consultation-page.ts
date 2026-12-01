import { runtimeBindings, type Bindings } from '../auth.server';
import { consultationTime } from './consultation-time';
import { Fault, insist, type Data } from './model';
import { bookConsultation, consultationChoices } from './prospects';

const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const time = (slot: Data) => escape(consultationTime(slot.starts_at, slot.ends_at, slot.time_zone));

async function selection(request: Request) {
  insist(request.headers.get('content-type')?.split(';')[0] === 'application/x-www-form-urlencoded', 'Supply the consultation form');
  const reader = request.body?.getReader();
  insist(reader, 'Supply the consultation form');
  const decoder = new TextDecoder();
  let bytes = 0, body = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    bytes += chunk.value.length;
    if (bytes > 1024) {
      void reader.cancel().catch(() => {});
      throw new Fault('Submission too large', 413);
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
  const form = new URLSearchParams(body + decoder.decode());
  return { slot: form.get('slot'), revision: form.get('revision') };
}

export async function consultationResponse(request: Request, original: Bindings): Promise<Response | null> {
  const url = new URL(request.url), match = /^\/consultation(?:\/([^/]*))?$/.exec(url.pathname);
  if (!match) return null;
  const env = runtimeBindings(original), token = match[1] ?? '';
  let status = 200, error = '', confirmed = false, choices;
  try {
    insist(url.origin === env.AUTH_ORIGIN, 'Invalid host', 403);
    insist(['GET', 'POST'].includes(request.method), 'Method not allowed', 405);
    if (request.method === 'POST') {
      insist(request.headers.get('origin') === env.AUTH_ORIGIN && request.headers.get('sec-fetch-site') !== 'cross-site', 'Invalid request origin', 403);
      try {
        await bookConsultation(env.DB, token, await selection(request));
        confirmed = true;
      } catch (e) {
        if (!(e instanceof Fault) || ![400, 409].includes(e.status)) throw e;
        error = e.message;
        status = e.status;
      }
    }
    choices = await consultationChoices(env.DB, token);
  } catch (e) {
    if (!(e instanceof Fault)) throw e;
    error = e.message;
    status = e.status;
  }
  const { booked, available } = choices ?? { available: [], booked: undefined };
  const form = available.length ? `<form method="post">
    <input type="hidden" name="revision" value="${booked?.revision ?? 0}">
    <label class="field">Consultation time<select name="slot" required>
      <option value="">Choose a time</option>
      ${available.map(slot => `<option value="${escape(slot.id)}">${time(slot)}</option>`).join('')}
    </select></label>
    <button type="submit">${booked ? 'Move consultation' : 'Book consultation'}</button>
    </form>` : choices && !booked ? '<p>No consultation times are available. Please check back or contact the firm.</p>'
      : booked && booked.starts_at > new Date().toISOString() ? '<p>No other consultation times are available.</p>' : '';
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Prospect consultation · Blotter</title><link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="/rer-theme.css"><link rel="stylesheet" href="/app/base.css"></head><body><div class="portal"><main><section class="panel"><h1>Prospect consultation</h1>
    ${error ? `<p role="alert">${escape(error)}</p>` : ''}
    ${booked ? `<p${confirmed ? ' role="status"' : ''}>Your consultation is booked for ${time(booked)}.</p>` : ''}
    ${form}</section></main></div></body></html>`, {
    status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'origin',
      'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': "default-src 'none'; style-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" },
  });
}
