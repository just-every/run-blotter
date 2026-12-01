const needsEscape = (text: string) => /^[\s\u0000-\u001f]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text);

// Quote every cell and neutralize spreadsheet formulas, including leading whitespace.
export function csvCell(value: unknown) {
  const text = String(value ?? '');
  return quote(needsEscape(text) ? "'" + text : text);
}

function quote(text: string) {
  return '"' + text.replace(/"/g, '""') + '"';
}

export const profileCsvMarker = 'blotter_profile_csv_v1';

// Escape literal apostrophes too, so Move in can reverse formula protection.
export function profileCsvCell(value: string) {
  return value.startsWith("'") ? quote("'" + value) : csvCell(value);
}

export function readProfileCsvCell(value: string) {
  const original = value.slice(1);
  return value.startsWith("'") && (original.startsWith("'") || needsEscape(original)) ? original : value;
}
