// RFC 4180 reader from just-every/run-satchel src/satchel/imports/csv.ts (MIT).
import { insist } from '../model';
import { SEGMENT_CSV_FORMAT } from '../csv';
import { profileCsvMarker, readProfileCsvCell } from '../export-csv';



/** RFC 4180 fields, including quoted newlines and escaped quotes. */
export function parseCsv(raw: string) {
  const lines: { cells: string[]; line: number }[] = [];
  let cells: string[] = [], field = '', physicalLine = 1, rowLine = 1;
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  const endField = () => { cells.push(field); field = ''; state = 'plain'; };
  const endRow = () => {
    endField();
    if (cells.some(value => value.trim())) lines.push({ cells, line: rowLine });
    cells = [];
  };
  const input = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  for (let n = 0; n < input.length; n++) {
    const c = input[n];
    if (state === 'quoted') {
      if (c === '"') {
        if (input[n + 1] === '"') { field += '"'; n++; }
        else state = 'closed';
      } else {
        field += c;
        if (c === '\n' || (c === '\r' && input[n + 1] !== '\n')) physicalLine++;
      }
    } else if (c === ',') endField();
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && input[n + 1] === '\n') n++;
      endRow(); physicalLine++; rowLine = physicalLine;
    } else {
      insist(state !== 'closed', `Unexpected characters after a closing quote on CSV line ${physicalLine}`);
      if (c === '"') { insist(field === '', `Unexpected quote on CSV line ${physicalLine}`); state = 'quoted'; }
      else field += c;
    }
  }
  insist(state !== 'quoted', 'A quoted CSV field is never closed');
  endRow();
  const headers = (lines.shift()?.cells ?? []).map(value => value.trim());
  insist(headers.length > 0 && headers.every(Boolean) && new Set(headers).size === headers.length, 'The CSV needs unique, nonempty column names');
  return {
    headers,
    rows: lines.map(({ cells, line }) => {
      insist(cells.length === headers.length, `CSV line ${line} has ${cells.length} columns; the header has ${headers.length}`);
      return { line, value: Object.fromEntries(headers.map((header, i) => [header, cells[i]])) };
    }),
  };
}

/** Keep raw source rows for the journal and decode the two native export formats. */
export function clientCsv(raw: string) {
  const { headers, rows } = parseCsv(raw);
  const segment = headers.includes(SEGMENT_CSV_FORMAT);
  const profile = headers.includes(profileCsvMarker);
  insist(!segment || !profile, 'Choose a CSV with one Blotter export format marker');
  const marker = segment ? SEGMENT_CSV_FORMAT : profile ? profileCsvMarker : undefined;
  if (!marker) return { headers, rows: rows.map(row => ({ ...row, decoded: row.value })) };
  const fields = headers.filter(header => header !== marker);
  if (profile) insist(fields.includes('client_id') && fields.includes('client_name'), 'Invalid Blotter client profiles CSV format');
  return {
    headers: fields,
    rows: rows.map(({ line, value }) => {
      insist(value[marker] === '1', `CSV line ${line}: invalid Blotter export format marker`);
      const decoded = Object.fromEntries(fields.map(key => {
        const cell = value[key];
        if (segment) return [key, cell.startsWith("'") ? cell.slice(1) : cell];
        return [key, key === 'client_id' || key === 'client_name' || key.startsWith('field:') ? readProfileCsvCell(cell) : cell];
      }));
      return { line, value, decoded };
    }),
  };
}
