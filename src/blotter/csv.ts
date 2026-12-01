const formula = /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/;

/** Quote every field and neutralize spreadsheet formulas, including leading whitespace. */
export function spreadsheetCell(value: unknown, reversible = false) {
  let text = String(value ?? '');
  if (formula.test(text) || (reversible && text.startsWith("'"))) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

// A format marker lets client-list import reverse the escape without changing ordinary CSVs.
export const SEGMENT_CSV_FORMAT = 'blotter_segment_csv_v1';
