import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { promisify } from 'node:util';

const execute = promisify(execFile);

// Trust just the certificate of this test's private Miniflare listener in the CLI process.
async function workerCertificate(origin) {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: url.hostname, port: Number(url.port), rejectUnauthorized: false }, () => {
      const cert = socket.getPeerX509Certificate();
      socket.destroy();
      resolve(cert.toString());
    });
    socket.on('error', reject);
  });
}

export async function checkXeroCli(h, organizationId) {
  const dir = await mkdtemp(join(tmpdir(), 'blotter-xero-cli-'));
  const certificate = join(dir, 'worker.pem'), manifest = join(dir, 'manifest.json');
  const source = join(dir, 'contacts.json'), receipt = join(dir, 'receipt.json');
  async function run(...options) {
    // Give the CLI a real POSIX pipe as its session file. No cookie is stored on disk.
    const command = execute('sh', ['-c', 'cat | "$@"', 'xero-test', process.execPath, 'scripts/import-xero.mjs', '--origin', h.origin, '--session-file', '/dev/stdin',
      '--manifest', manifest, ...options], { env: { ...process.env, NODE_EXTRA_CA_CERTS: certificate } });
    command.child.stdin.end(h.owner);
    return command;
  }
  try {
    await writeFile(certificate, await workerCertificate(h.origin));
    await writeFile(manifest, JSON.stringify({ organizationId, files: ['contacts.json'] }));
    await writeFile(source, JSON.stringify({ Contacts: [{ ContactID: '11111111-2222-4333-a444-555555555555', Name: 'CLI practice', ContactStatus: 'ACTIVE' }] }));
    const preview = await run();
    await run('--receipt', receipt);
    const saved = await readFile(receipt, 'utf8');
    assert.deepEqual(JSON.parse(preview.stdout), JSON.parse(saved));
    await h.stepUp(h.owner);
    await assert.rejects(run('--approve', JSON.parse(saved).fingerprint, '--receipt', receipt));
    const createdOnFailure = await h.db.prepare("SELECT count(*) FROM b_clients WHERE name='CLI practice'").first('count(*)');
    assert.equal(await readFile(receipt, 'utf8'), saved);
    const applied = join(dir, 'applied.json');
    await run('--approve', JSON.parse(saved).fingerprint, '--receipt', applied);
    assert.equal(JSON.parse(await readFile(applied, 'utf8')).created.clients, 1);
    assert.equal(JSON.parse((await run('--approve', JSON.parse(saved).fingerprint)).stdout).created.clients, 0);
    await writeFile(source, 'Private source contents should stay local');
    const invalid = await run().catch(error => error);
    assert.equal(createdOnFailure, 0);
    assert.equal(invalid.code, 1);
    assert.ok(!invalid.stderr.includes('Private'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
