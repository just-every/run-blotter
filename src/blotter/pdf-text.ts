// Text a search can match inside an uploaded document (SEARCH-001). Plain text
// and CSV files are read as UTF-8. A PDF's content streams (uncompressed or
// FlateDecode) are read for the strings its text operators show: literal
// strings with their escapes, and hex strings as single bytes; a line move or
// a wide TJ kerning gap reads as a space. Scanned images,
// other filters and custom font encodings yield no text; nothing is guessed.
function latin(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return text;
}

async function inflate(bytes: Uint8Array, maxBytes: number) {
  try {
    const stream = new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream('deflate'));
    if (maxBytes === Infinity) return latin(new Uint8Array(await new Response(stream).arrayBuffer()));
    const reader = stream.getReader();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text;
      if (text.length + value.length > maxBytes) {
        await reader.cancel();
        throw new RangeError('PDF content exceeds the extraction limit');
      }
      text += latin(value);
    }
  } catch (error) {
    if (error instanceof RangeError) throw error;
    return null;
  }
}

function literal(source: string, at: number): [string, number] {
  let out = '', depth = 1, i = at + 1;
  const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
  for (; i < source.length && depth > 0; i++) {
    const c = source[i];
    if (c === '\\') {
      const next = source[++i];
      if (next in escapes) out += escapes[next];
      else if (/[0-7]/.test(next)) { const oct = source.slice(i, i + 3).match(/^[0-7]{1,3}/)![0]; out += String.fromCharCode(parseInt(oct, 8)); i += oct.length - 1; }
    } else if (c === '(') { depth++; out += c; } else if (c === ')') { if (--depth) out += c; } else out += c;
  }
  return [out, i];
}

/** The strings shown by Tj, TJ, ' and " inside one content stream's text objects. */
function shown(content: string) {
  const parts: string[] = [];
  for (let start = content.indexOf('BT'); start >= 0;) {
    const end = content.indexOf('ET', start + 2);
    if (end < 0) break;
    const block = content.slice(start + 2, end);
    start = content.indexOf('BT', end + 2);
    for (let i = 0; i < block.length; i++) {
      if (block[i] === '(') { const [text, end] = literal(block, i); parts.push(text); i = end - 1; }
      else if (block[i] === '<' && block[i + 1] !== '<') { const end = block.indexOf('>', i); if (end < 0) break; const hex = block.slice(i + 1, end).replace(/\s/g, ''); parts.push(hex.match(/../g)?.map(h => String.fromCharCode(parseInt(h, 16))).join('') ?? ''); i = end; }
      else if (block[i] === 'T' && (block[i + 1] === '*' || block[i + 1] === 'd' || block[i + 1] === 'D')) parts.push(' ');
      // Inside a TJ array, a kerning adjustment of more than 150 thousandths of a unit stands for a word space.
      else if (block[i] === '-' && /^-\d/.test(block.slice(i, i + 2))) { const n = block.slice(i).match(/^-\d+(\.\d+)?/)![0]; if (Number(n) < -150) parts.push(' '); i += n.length - 1; }
    }
    parts.push('\n');
  }
  return parts.join('').replace(/[ \t]+/g, ' ');
}

export async function documentText(mime: string, name: string, bytes: Uint8Array, maxStreamBytes = Infinity) {
  if (/^text\//.test(mime) || /\.(txt|csv)$/i.test(name)) return new TextDecoder().decode(bytes);
  if (mime !== 'application/pdf' && !/\.pdf$/i.test(name)) return '';
  const source = latin(bytes), texts: string[] = [];
  const streams = />>[ \t\r\n]*stream(?:\r\n|\n|\r)/g;
  let count = 0;
  for (let match = streams.exec(source); match; match = streams.exec(source)) {
    if (++count > 128 && maxStreamBytes !== Infinity) throw new RangeError('PDF has too many streams to review automatically');
    const start = streams.lastIndex, end = source.indexOf('endstream', start);
    if (end < 0) break;
    streams.lastIndex = end + 'endstream'.length;
    const previousObject = source.lastIndexOf('endobj', match.index);
    const dictStart = source.indexOf('<<', previousObject < 0 ? 0 : previousObject + 'endobj'.length);
    if (dictStart < 0 || dictStart >= match.index) continue;
    const dict = source.slice(dictStart, match.index);
    const length = dict.match(/\/Length\s+(\d+)(?!\d)(?!\s+\d+\s+R)/)?.[1];
    let stop = length ? Math.min(start + Number(length), end) : end;
    if (!length) while (stop > start && (bytes[stop - 1] === 10 || bytes[stop - 1] === 13)) stop--;
    const raw = bytes.subarray(start, stop);
    if (/\/Subtype\s*\/Image\b/.test(dict)) continue;
    const body = /\/Filter\s*\/FlateDecode/.test(dict) ? await inflate(raw, maxStreamBytes) : /\/Filter/.test(dict) ? null : latin(raw);
    if (body) {
      maxStreamBytes -= body.length;
      if (maxStreamBytes < 0) throw new RangeError('PDF content exceeds the extraction limit');
      texts.push(shown(body));
    }
  }
  return texts.join('\n').trim();
}
