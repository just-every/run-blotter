// Make a reviewed Blotter call with locally saved Xero responses. The responses stay in their original files.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function xeroMoveInput(path) {
  const manifest = await readJson(path);
  if (!Array.isArray(manifest?.files) || manifest.files.length === 0 || manifest.files.length > 50 ||
      manifest.files.some(file => typeof file !== 'string' || !file)) {
    throw new Error('The move-in manifest must list 1 to 50 Xero JSON files');
  }
  const files = await Promise.all(manifest.files.map(file => readJson(resolve(dirname(path), file))));
  return { organizationId: manifest.organizationId, currentStaff: manifest.currentStaff, files };
}

async function run() {
  const { values } = parseArgs({ options: {
    origin: { type: 'string' }, 'session-file': { type: 'string' }, manifest: { type: 'string' },
    approve: { type: 'string' }, receipt: { type: 'string' },
  } });
  if (!values.origin || !values['session-file'] || !values.manifest) {
    throw new Error('Use --origin URL --session-file PATH --manifest PATH [--approve FINGERPRINT] [--receipt PATH]');
  }
  const base = new URL(values.origin);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (base.username || base.password || base.href !== base.origin + '/' ||
      (base.protocol !== 'https:' && !(loopback && base.protocol === 'http:'))) {
    throw new Error('Use an HTTPS installation origin or a local loopback HTTP origin');
  }
  if (values.approve !== undefined && !/^[a-f0-9]{64}$/.test(values.approve)) {
    throw new Error('Use the exact fingerprint from the reviewed preview');
  }
  const started = performance.now();
  const input = await xeroMoveInput(values.manifest);
  const cookie = (await readFile(values['session-file'], 'utf8')).trim();
  if (!cookie || /[\r\n]/.test(cookie)) throw new Error('The session file must contain one Cookie header value');
  const phase = values.approve === undefined ? 'preview' : 'commit';
  if (values.approve !== undefined) input.fingerprint = values.approve;
  const response = await fetch(base.origin + '/api/blotter/import/xero-' + phase, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { 'content-type': 'application/json', origin: base.origin, cookie },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(`Xero ${phase} returned HTTP ${response.status}${problem.error ? ': ' + problem.error : ''}`);
  }
  const receipt = await response.json();
  if (values.receipt) {
    await writeFile(values.receipt, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } else {
    console.log(JSON.stringify(receipt, null, 2));
  }
  const { fingerprint, counts, wouldCreate, created } = receipt;
  console.log(JSON.stringify({ phase, finishedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - started),
    fingerprint, counts, wouldCreate, created, receipt: values.receipt }));
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try { await run(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
