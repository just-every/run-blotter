const MAX_CSV_BYTES = 1_000_000;

export async function readClientListFile(file: File) {
  const zipped = /\.zip$/i.test(file.name);
  const maxBytes = zipped ? 2 * MAX_CSV_BYTES : MAX_CSV_BYTES;
  if (file.size > maxBytes) throw new Error(zipped ? 'Choose an export ZIP of at most 2 MB.' : 'Choose a CSV of at most 1 MB.');

  let filename = file.name;
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (zipped) {
    const { unzipSync } = await import('fflate');
    let csvEntry: string | undefined;
    let expectedSize = 0;
    let issue = '';
    let entries;
    try {
      entries = unzipSync(bytes, {
        filter: entry => {
          if (!/\.csv$/i.test(entry.name) || entry.name.startsWith('__MACOSX/')) return false;
          if (csvEntry) issue = 'The ZIP contains multiple CSV files. Choose the Accounts CSV directly.';
          else if (entry.originalSize > MAX_CSV_BYTES) issue = 'Choose a CSV of at most 1 MB.';
          if (issue) throw new Error(issue);
          csvEntry = entry.name;
          expectedSize = entry.originalSize;
          return true;
        },
      });
    } catch {
      throw new Error(issue || 'Could not read the ZIP. Download the export again or choose the Accounts CSV directly.');
    }
    if (!csvEntry) throw new Error('The ZIP does not contain a CSV file.');
    filename = csvEntry.split('/').at(-1)!;
    bytes = entries[csvEntry];
    if (bytes.length !== expectedSize) throw new Error('The ZIP contains an incomplete CSV. Download the export again.');
  }

  try {
    const csv = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(bytes);
    return { filename, csv };
  } catch {
    throw new Error('The CSV must be encoded as UTF-8.');
  }
}
