import { Buffer } from 'node:buffer';
import { unzipSync, zipSync } from 'fflate';
import readWorkbook, { type Row, type Sheet } from 'read-excel-file/universal';
import type { Diagnostic } from '../../modules/import-kit/src/d1/index';
import { Fault, insist } from '../model';
import { normalizedPhone } from '../client-contacts';

export const KARBON_FORMAT = 'karbon-contacts';
const MAX_FILE_BYTES = 1_000_000;
const MAX_SOURCE_ROWS = 2_000;
const MAX_XML_BYTES = 8_000_000;
const MAX_GRID_CELLS = 1_500_000;

const text = (cell: Row[number] | undefined) => typeof cell === 'string' || typeof cell === 'number' ? String(cell).trim() : '';
const columns = (header: string[], ...names: string[]) => names.map(name => header.indexOf(name.toLowerCase())).find(index => index >= 0) ?? -1;

async function sheetsFrom(bytes: Uint8Array): Promise<Sheet[]> {
  try {
    let xmlBytes = 0;
    const files = unzipSync(bytes, { filter: entry => {
      if (!/\.xml(?:\.rels)?$/.test(entry.name)) return false;
      xmlBytes += entry.originalSize;
      insist(xmlBytes <= MAX_XML_BYTES, 'The Karbon workbook expands beyond 8 MB');
      return true;
    } });
    let rowTags = 0;
    let gridCells = 0;
    for (const file of Object.values(files)) {
      const xml = new TextDecoder('utf-8', { fatal: true }).decode(file);
      let lastRow = 0;
      let lastColumn = 0;
      // The workbook reader fills gaps between cells. Bound coordinates before it allocates rows.
      for (const tag of xml.matchAll(/<(?:[\w.-]+:)?(row|c)\b([^>]*)>/g)) {
        if (tag[1] === 'row') rowTags++;
        const ref = tag[2].match(/(?:^|\s)r\s*=\s*(['"])(.*?)\1/)?.[2];
        if (tag[1] === 'row' && ref === undefined) continue;
        const address = ref?.match(tag[1] === 'row' ? /^()(\d+)$/ : /^([A-Z]{1,2})(\d+)$/);
        const row = Number(address?.[2]);
        insist(address && row >= 1 && row <= MAX_SOURCE_ROWS + 1, 'Use a Karbon workbook with at most 2,001 rows and columns A–ZZ on each sheet');
        lastRow = Math.max(lastRow, row);
        const column = [...address[1]].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0);
        lastColumn = Math.max(lastColumn, column);
      }
      gridCells += lastRow * lastColumn;
      insist(gridCells <= MAX_GRID_CELLS, 'The Karbon workbook has too many worksheet cells');
    }
    insist(rowTags <= (MAX_SOURCE_ROWS + 1) * 4, 'The Karbon workbook has too many worksheet rows');
    // A stored ZIP uses no decompression workers in the Workers runtime.
    return await readWorkbook(zipSync(files, { level: 0 }));
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault('Could not read this Excel workbook. Choose the .xlsx contact details export from Karbon.');
  }
}

export async function readKarbonContacts(base64: unknown, filename: unknown) {
  insist(typeof base64 === 'string' && base64.length <= Math.ceil(MAX_FILE_BYTES / 3) * 4, 'Choose a Karbon .xlsx workbook of at most 1 MB');
  const bytes = Buffer.from(base64, 'base64');
  insist(bytes.length > 0 && bytes.length <= MAX_FILE_BYTES && bytes.toString('base64') === base64, 'Choose a valid Karbon .xlsx workbook of at most 1 MB');
  const name = typeof filename === 'string' && filename.trim() ? filename.trim().slice(0, 200) : 'Karbon contacts.xlsx';
  const sheets = await sheetsFrom(bytes);
  const diagnostics: Diagnostic[] = [], ignoredColumns: string[] = [];
  const rows: { line: number; sheet: string; value: Record<string, string> }[] = [];
  insist(sheets.some(({ sheet }) => sheet === 'Organizations' || sheet === 'People'), 'The Karbon contacts workbook needs an Organizations or People sheet');
  let sourceRows = 0;
  for (const { sheet, data } of sheets) {
    if (sheet !== 'Organizations' && sheet !== 'People') {
      const omitted = data.slice(1).filter(cells => cells.some(cell => cell !== null && cell !== '')).length;
      diagnostics.push({ severity: 'warning', code: 'UNMAPPED_SHEET', message: `${sheet}: ${omitted} data rows outside the contacts import.`, location: { artifact: name } });
      continue;
    }
    if (!data.length) continue;
    const people = sheet === 'People';
    const titles = data[0].map(text), header = titles.map(title => title.toLowerCase());
    const key = columns(header, 'Client Key', people ? 'Contact Key' : 'Organization Key', 'Key');
    const entity = people ? columns(header, 'Full Name', 'Contact Name', 'Name') : columns(header, 'Organization Name', 'Organization', 'Name', 'Full Name');
    const first = people ? columns(header, 'First Name') : -1;
    const middle = people ? columns(header, 'Middle Name') : -1;
    const last = people ? columns(header, 'Last Name') : -1;
    const email = columns(header, 'Email Address', 'Email', 'Primary Email', 'Work Email');
    const phone = columns(header, 'Phone Number', 'Phone', 'Work Phone', 'Mobile Phone', 'Mobile');
    const access = columns(header, 'Restriction Level', 'Privacy Level', 'Privacy');
    insist(key >= 0 && (entity >= 0 || first >= 0 || last >= 0), `${sheet}: expected a Client Key and ${people ? 'person name' : 'organization name'} columns`);
    insist(new Set(header.filter(Boolean)).size === header.filter(Boolean).length, `${sheet}: column names must be unique`);
    const used = new Set([key, entity, first, middle, last, email, phone, access]);
    const unused = titles.flatMap((title, index) => {
      if (used.has(index) || (!title && !data.some(cells => cells[index] != null && cells[index] !== ''))) return [];
      return [`${sheet}: ${title || `unlabelled column ${index + 1}`}`];
    });
    ignoredColumns.push(...unused);
    if (unused.length) diagnostics.push({ severity: 'warning', code: 'UNMAPPED_COLUMNS', message: `${sheet}: columns outside the contacts import: ${unused.map(title => title.slice(sheet.length + 2)).join(', ')}`, location: { artifact: name } });
    const restricted = new Set(data.slice(1).filter(cells => {
      const restriction = text(cells[access]).toLowerCase();
      return restriction && restriction !== 'public';
    }).map(cells => text(cells[key])));
    for (const [index, cells] of data.entries()) {
      if (index === 0 || !cells.some(cell => cell !== null && cell !== '')) continue;
      const line = index + 1;
      sourceRows++;
      const clientKey = text(cells[key]);
      if (!clientKey || clientKey.includes('\0') || clientKey.length > 150) {
        diagnostics.push({ severity: 'error', code: 'BAD_KARBON_KEY', message: `${sheet} row ${line}: Client Key is required (at most 150 characters).`, location: { artifact: name, row: line } });
        continue;
      }
      if (restricted.has(clientKey)) {
        diagnostics.push({ severity: 'warning', code: 'RESTRICTED_KARBON_CLIENT', message: `${sheet} row ${line}: skipped because this client has a restricted or unrecognized visibility setting.`, location: { artifact: name, row: line } });
        continue;
      }
      const clientName = text(cells[entity]) || [first, middle, last].map(column => text(cells[column])).filter(Boolean).join(' ');
      const address = text(cells[email]), number = text(cells[phone]);
      let normalized = '';
      try {
        if (/^\(?0/.test(number)) throw new Fault('Country code missing');
        normalized = normalizedPhone(number);
      } catch {
        diagnostics.push({ severity: 'warning', code: 'UNMAPPED_KARBON_PHONE', message: `${sheet} row ${line}: phone omitted. Add it in Clients with a + country code.`, location: { artifact: name, row: line } });
      }
      rows.push({ line, sheet, value: {
        client_id: `karbon:${people ? 'person' : 'organization'}:${clientKey}`,
        client_name: clientName,
        entity_type: people ? 'individual' : 'business',
        contact_name: address || normalized ? clientName : '',
        contact_first_name: text(cells[first]),
        contact_last_name: text(cells[last]),
        contact_email: address,
        contact_phone: normalized,
      } });
    }
  }
  insist(sourceRows > 0 && sourceRows <= MAX_SOURCE_ROWS, 'Import between 1 and 2,000 Karbon contact rows per workbook');
  return { bytes, name, rows, sourceRows, diagnostics, ignoredColumns };
}
