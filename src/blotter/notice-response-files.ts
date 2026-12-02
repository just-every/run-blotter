import { strToU8, zipSync, type Zippable } from 'fflate';
import { breakTextIntoLines, PDFDocument, StandardFonts } from 'pdf-lib';
import { digest, insist, type Data } from './model';
import { unbase64 } from './signatures-pdf';

export async function printNoticeLetter(letter: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const size = 12, margin = 54, width = 612, height = 792, lineHeight = 17;
  const lines = letter.split('\n').flatMap(paragraph => {
    // Validate before approving so a printable letter never loses characters.
    try { font.encodeText(paragraph); } catch {
      insist(false, 'The printable letter contains characters unsupported by its font');
    }
    const measure = (value: string) => font.widthOfTextAtSize(value, size);
    const maxWidth = width - margin * 2;
    // Keep paragraph spacing and wrap long reference numbers as well as words.
    return paragraph ? breakTextIntoLines(paragraph, [' '], maxWidth, measure)
      .flatMap(line => measure(line) > maxWidth ? breakTextIntoLines(line, [''], maxWidth, measure) : [line]) : [''];
  });
  const linesPerPage = Math.floor((height - margin * 2) / lineHeight);
  for (let offset = 0; offset < lines.length; offset += linesPerPage) {
    const page = pdf.addPage([width, height]);
    lines.slice(offset, offset + linesPerPage).forEach((line, number) => {
      page.drawText(line, { x: margin, y: height - margin - number * lineHeight, font, size });
    });
  }
  pdf.setTitle('Tax notice response');
  return pdf.save();
}

export async function noticeHandoff(letter: Uint8Array, evidence: Data[], version: number, approvedAt: string) {
  const mtime = new Date(approvedAt);
  const files: Zippable = { 'response-letter.pdf': [letter, { mtime }] };
  const attachments = evidence.map((file, index) => {
    const path = `evidence/${index + 1}-${String(file.file_name).replace(/[^A-Za-z0-9._ -]/g, '_')}`;
    files[path] = [unbase64(file.file_base64), { mtime }];
    return { path, name: file.file_name, mime: file.file_mime, sha256: file.file_sha256 };
  });
  files['manifest.json'] = [strToU8(JSON.stringify({
    version, approvedAt, letter: { path: 'response-letter.pdf', sha256: await digest(letter) }, evidence: attachments,
    instructions: 'Submit manually through your authorized filing channel. Record the submission result and its evidence on the notice timeline.',
  }, null, 2) + '\n'), { mtime }];
  return zipSync(files, { level: 0 });
}
