// The principal sets the public brand shared by the portal and document links.
// Only the saved presentation values are exposed before client sign-in.
import { decodeFile } from './documents';
import { atomic, audit, digest, human, insist, need, now, optional, stmt, type Actor, type Data } from './model';

const MAX_LOGO = 262_144;
const kindOf = (bytes: Uint8Array) => bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? 'image/png'
  : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg' : null;

export type PortalBranding = { logo: string | null; accent: string | null; displayName: string | null; welcomeMessage: string | null; name: string | null; uploadNote?: string };

export async function portalBranding(db: D1Database, includeUploadNote = false): Promise<PortalBranding> {
  const [b, firm] = await Promise.all([
    stmt(db, `SELECT logo_sha256,accent,display_name,welcome_message${includeUploadNote ? ',upload_note' : ''} FROM b_portal_branding WHERE id=1`).first<Data>(),
    stmt(db, 'SELECT name FROM b_firm WHERE id=1').first<{ name: string }>(),
  ]);
  return {
    name: firm?.name || null,
    ...(includeUploadNote ? { uploadNote: String(b?.upload_note ?? '') } : {}),
    logo: b?.logo_sha256 ? `/api/blotter/client/branding/logo?v=${String(b.logo_sha256).slice(0, 16)}` : null,
    accent: b?.accent ?? null, displayName: b?.display_name ?? null, welcomeMessage: b?.welcome_message ?? null,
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
  const displayName = optional(body.displayName, 'Public display name', 80) || null;
  const welcomeMessage = optional(body.welcomeMessage, 'Welcome message', 280) || null;
  const uploadNote = optional(body.uploadNote, 'Upload instructions', 500);
  const logoChanged = body.removeLogo === true || !!body.logo;
  let logo: { base64: string | null; mime: string | null; sha256: string | null } = { base64: null, mime: null, sha256: null };
  if (body.removeLogo !== true && body.logo) {
    const file = decodeFile(body.logo), mime = kindOf(file.bytes);
    insist(mime, 'Upload the logo as a PNG or JPEG image', 400);
    insist(file.bytes.length <= MAX_LOGO, 'The logo must be 256 KiB or smaller', 413);
    logo = { base64: file.encoded, mime, sha256: await digest(file.bytes) };
  }
  const columns = ['set_by', 'set_at',
    ...(logoChanged ? ['logo_base64', 'logo_mime', 'logo_sha256'] : []),
    ...(body.accent !== undefined ? ['accent'] : []),
    ...(body.displayName !== undefined ? ['display_name'] : []),
    ...(body.welcomeMessage !== undefined ? ['welcome_message'] : []),
    ...(body.uploadNote !== undefined ? ['upload_note'] : []),
  ];
  await atomic(db, actor, [stmt(db, `INSERT INTO b_portal_branding(id,logo_base64,logo_mime,logo_sha256,accent,display_name,welcome_message,upload_note,set_by,set_at) VALUES(1,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET ${columns.map(column => `${column}=excluded.${column}`).join(',')}`,
    logo.base64, logo.mime, logo.sha256, accent, displayName, welcomeMessage, uploadNote, actor.email, now()),
    audit(db, actor, 'portal.branding_set', 'portal-branding', [
      `logo ${logoChanged ? logo.sha256?.slice(0, 12) ?? 'none' : 'kept'}`,
      `accent ${body.accent === undefined ? 'kept' : accent ?? 'none'}`,
      `display name ${body.displayName === undefined ? 'kept' : displayName ? 'set' : 'cleared'}`,
      `welcome message ${body.welcomeMessage === undefined ? 'kept' : welcomeMessage ? 'set' : 'cleared'}`,
      `upload instructions ${body.uploadNote === undefined ? 'kept' : uploadNote ? 'set' : 'cleared'}`,
    ].join('; '))]);
  return portalBranding(db, true);
}

/** The logo bytes, as an image only: no script can run from it. */
export async function brandingLogo(db: D1Database) {
  const b = await stmt(db, 'SELECT logo_base64,logo_mime FROM b_portal_branding WHERE id=1').first<Data>();
  insist(b?.logo_base64, 'Not found', 404);
  return new Response(Uint8Array.from(atob(b.logo_base64), c => c.charCodeAt(0)), { headers: { 'content-type': b.logo_mime, 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'", 'cache-control': 'public, max-age=300' } });
}
