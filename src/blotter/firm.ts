// US-001: firm configuration and the local clock used by work and staff alerts.
import { currency } from './currency';
import { atomic, audit, date, human, insist, lines, need, now, optional, stmt, text, type Actor, type Data } from './model';

export const DEFAULT_FIRM = {
  currency: 'USD', locale: 'en-US', ein: '', entity: 'LLC', address: '', city: '', state: '', zip: '',
  fiscalYearEnd: '12-31', services: ['Bookkeeping', 'Tax'], timeZone: 'America/New_York',
  notificationStart: '00:00', notificationEnd: '00:00', calendars: [] as Data[],
};
type FirmRow = { name: string; settings: string };
const withDefaults = (row?: FirmRow | null) => ({ ...DEFAULT_FIRM, ...JSON.parse(row?.settings ?? '{}'), name: row?.name ?? '' });
export async function firmSettings(db: D1Database) {
  return withDefaults(await stmt(db, 'SELECT name,settings FROM b_firm WHERE id=1').first<FirmRow>());
}
export async function readFirm(db: D1Database, actor: Actor) { need(actor, 'owner'); return firmSettings(db); }
export const firmCurrency = async (db: D1Database, value: unknown) => currency(value ?? (await firmSettings(db)).currency);
const clock = (value: unknown, label: string) => {
  const v = text(value, label, 5); insist(/^([01]\d|2[0-3]):[0-5]\d$/.test(v), `${label}: use HH:MM`); return v;
};
const US_STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AS GU MP PR VI'.split(' '));
export function firmTimeZone(value: unknown) {
  const zone = text(value, 'Time zone', 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { insist(false, 'Use a valid IANA time zone'); }
  return zone;
}
const settingsFields = {
  currency,
  locale(value: unknown) {
    insist(value === 'en-US' || value === 'en-AU', 'Choose English (United States) or English (Australia)');
    return value;
  },
  timeZone: firmTimeZone,
  ein(value: unknown) {
    const ein = optional(value, 'Firm EIN', 20).replace(/[\s-]/g, '');
    insist(!ein || /^\d{9}$/.test(ein), 'Firm EIN must have nine digits');
    return ein;
  },
  entity(value: unknown) {
    const entity = text(value, 'Entity classification', 60);
    insist(['Sole proprietor', 'LLC', 'Partnership', 'S corporation', 'C corporation', 'Nonprofit', 'Trust'].includes(entity), 'Choose an entity classification');
    return entity;
  },
  state(value: unknown) {
    const state = optional(value, 'State or territory', 2).toUpperCase();
    insist(!state || US_STATES.has(state), 'Use a US state or territory abbreviation');
    return state;
  },
  zip(value: unknown) {
    const zip = optional(value, 'ZIP code', 10);
    insist(!zip || /^\d{5}(-\d{4})?$/.test(zip), 'Use a five-digit ZIP or ZIP+4');
    return zip;
  },
  address: (value: unknown) => optional(value, 'Street address', 200),
  city: (value: unknown) => optional(value, 'City', 100),
  fiscalYearEnd(value: unknown) {
    const end = text(value, 'Fiscal year end', 5);
    date('2024-' + end, 'Fiscal year end');
    return end;
  },
  services: (value: unknown) => lines(value, 'Service lines', 30),
  notificationStart: (value: unknown) => clock(value, 'Notification start'),
  notificationEnd: (value: unknown) => clock(value, 'Notification end'),
  calendars(value: unknown) {
    insist(Array.isArray(value) && value.length <= 100, 'Supply at most 100 recorded filing dates');
    return value.map((c: Data) => {
      insist(c && typeof c === 'object' && !Array.isArray(c), 'Each filing date is an object');
      return {
        name: text(c.name, 'Filing calendar name', 120), jurisdiction: text(c.jurisdiction, 'Jurisdiction', 120),
        dueDate: date(c.dueDate, 'Filing date'), source: text(c.source, 'Date source', 500),
      };
    });
  },
};
export async function saveFirm(db: D1Database, actor: Actor, body: Data) {
  human(actor); need(actor, 'owner');
  const name = Object.hasOwn(body, 'name') ? text(body.name, 'Firm name', 200) : null;
  const settings = Object.fromEntries(Object.entries(settingsFields)
    .filter(([key]) => Object.hasOwn(body, key)).map(([key, validate]) => [key, validate(body[key])]));
  const fields = [...(name === null ? [] : ['name']), ...Object.keys(settings)];
  insist(fields.length, 'Supply at least one firm setting');
  const [saved] = await atomic(db, actor, [stmt(db, `INSERT INTO b_firm(id,name,set_by,set_at,settings) VALUES(1,COALESCE(?,''),?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=COALESCE(?,b_firm.name),set_by=excluded.set_by,set_at=excluded.set_at,
      settings=json_patch(b_firm.settings,excluded.settings) RETURNING name,settings`,
    name, actor.email, now(), JSON.stringify(settings), name), audit(db, actor, 'firm.configured', 'firm', fields.join(', '))]);
  return withDefaults(saved.results[0] as FirmRow);
}
/** Date-only deadlines never shift; instants use the chosen zone and its DST rules. */
export function localClock(settings: Data, at: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat(settings.locale, { timeZone: settings.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).formatToParts(at).map(p => [p.type, p.value]));
  const localDate = `${parts.year}-${parts.month}-${parts.day}`, localTime = `${parts.hour}:${parts.minute}`;
  const start = settings.notificationStart, end = settings.notificationEnd;
  const notificationsAllowed = start === end || (start < end ? localTime >= start && localTime < end : localTime >= start || localTime < end);
  return { at: at.toISOString(), localDate, localTime, zone: parts.timeZoneName, timeZone: settings.timeZone, notificationsAllowed };
}
export async function firmClock(db: D1Database, actor: Actor, at?: string) {
  need(actor, 'owner'); const instant = at ? new Date(at) : new Date(); insist(Number.isFinite(instant.getTime()), 'Use a valid instant');
  return localClock(await firmSettings(db), instant);
}
