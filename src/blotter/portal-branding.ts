// PORTAL-002 firm branding for the client portal: the principal sets a PNG or JPEG logo
// (up to 256 KiB, checked by its bytes), accent colour and upload instructions.
import { decodeFile } from './documents';
import { atomic, audit, digest, human, insist, need, now, optional, stmt, type Actor, type Data } from './model';

const MAX_LOGO = 262_144;
const kindOf = (bytes: Uint8Array) => bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? 'image/png'
  : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg' : null;

export async function portalBranding(db: D1Database, includeUploadNote: boolean) {
  const [b, firm] = await Promise.all([
    stmt(db, 'SELECT logo_sha256,accent' + (includeUploadNote ? ',upload_note' : '') + ' FROM b_portal_branding WHERE id=1').first<Data>(),
    stmt(db, 'SELECT name FROM b_firm WHERE id=1').first<{ name: string }>(),
  ]);
  return {
    name: firm?.name || null,
    logo: b?.logo_sha256 ? `/api/blotter/client/branding/logo?v=${String(b.logo_sha256).slice(0, 16)}` : null,
    accent: (b?.accent ?? null) as string | null,
    ...(includeUploadNote ? { uploadNote: String(b?.upload_note ?? '') } : {}),
  };
}

export async function readPortalBranding(db: D1Database, actor: Actor) {
  human(actor); need(actor, 'owner');
  return portalBranding(db, true);
}

export async function setPortalBranding(db: D1Database, actor: Actor, body: Data) {
  human(actor); need(actor, 'owner');
  const accent = optional(body.accent, 'Accent colour', 7).toLowerCase() || null;
  insist(accent === null || /^#[0-9a-f]{6}$/.test(accent), 'Choose the accent colour as #rrggbb');
  const uploadNote = optional(body.uploadNote, 'Upload instructions', 500);
  let logo: { base64: string; mime: string; sha256: string } | undefined;
  if (body.removeLogo !== true && body.logo) {
    const file = decodeFile(body.logo), mime = kindOf(file.bytes);
    insist(mime, 'Upload the logo as a PNG or JPEG image', 400);
    insist(file.bytes.length <= MAX_LOGO, 'The logo must be 256 KiB or smaller', 413);
    logo = { base64: file.encoded, mime, sha256: await digest(file.bytes) };
  }
  const replaceLogo = Number(body.removeLogo === true || !!logo);
  await atomic(db, actor, [stmt(db, `INSERT INTO b_portal_branding(id,logo_base64,logo_mime,logo_sha256,accent,upload_note,set_by,set_at) VALUES(1,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET logo_base64=CASE WHEN ?8 THEN excluded.logo_base64 ELSE b_portal_branding.logo_base64 END,
      logo_mime=CASE WHEN ?8 THEN excluded.logo_mime ELSE b_portal_branding.logo_mime END,
      logo_sha256=CASE WHEN ?8 THEN excluded.logo_sha256 ELSE b_portal_branding.logo_sha256 END,
      accent=CASE WHEN ? THEN excluded.accent ELSE b_portal_branding.accent END,
      upload_note=CASE WHEN ? THEN excluded.upload_note ELSE b_portal_branding.upload_note END,set_by=excluded.set_by,set_at=excluded.set_at`,
    logo?.base64 ?? null, logo?.mime ?? null, logo?.sha256 ?? null, accent, uploadNote, actor.email, now(),
    replaceLogo, Number(body.accent !== undefined), Number(body.uploadNote !== undefined)),
    audit(db, actor, 'portal.branding_set', 'portal-branding', `logo ${logo?.sha256.slice(0, 12) ?? (replaceLogo ? 'removed' : 'unchanged')}; accent ${body.accent === undefined ? 'unchanged' : accent ?? 'none'}; upload instructions ${body.uploadNote === undefined ? 'unchanged' : 'updated'}`)]);
  return portalBranding(db, true);
}

/** The logo bytes, as an image only: no script can run from it. */
export async function brandingLogo(db: D1Database) {
  const b = await stmt(db, 'SELECT logo_base64,logo_mime FROM b_portal_branding WHERE id=1').first<Data>();
  insist(b?.logo_base64, 'Not found', 404);
  return new Response(Uint8Array.from(atob(b.logo_base64), c => c.charCodeAt(0)), { headers: { 'content-type': b.logo_mime, 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'", 'cache-control': 'public, max-age=300' } });
}
