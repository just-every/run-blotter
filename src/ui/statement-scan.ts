export type Crop = { top: number; right: number; bottom: number; left: number };
export type PagePhoto = { jpeg: Blob; width: number; height: number };
export type ScanPage = PagePhoto & { url: string; crop: Crop };

const maxDimension = 2600;

async function jpegFromCanvas(source: CanvasImageSource, x: number, y: number, width: number, height: number, scale = 1): Promise<PagePhoto> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Canvas unavailable');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, x, y, width, height, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob(jpeg => {
    if (jpeg?.type === 'image/jpeg') resolve({ jpeg, width: canvas.width, height: canvas.height });
    else reject(new Error('JPEG unavailable'));
    canvas.width = canvas.height = 0;
  }, 'image/jpeg', 0.88));
}

export function pagePhoto(source: CanvasImageSource, width: number, height: number) {
  return jpegFromCanvas(source, 0, 0, width, height, Math.min(1, maxDimension / Math.max(width, height)));
}

async function openImage(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

export async function importPhoto(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const image = await openImage(url);
    return await pagePhoto(image, image.naturalWidth, image.naturalHeight);
  } finally { URL.revokeObjectURL(url); }
}

async function croppedPhoto(page: ScanPage) {
  const { left, top, right, bottom } = page.crop;
  if (!(left || top || right || bottom)) return page;
  const x = Math.round(page.width * left / 100), y = Math.round(page.height * top / 100);
  const endX = Math.round(page.width * (100 - right) / 100), endY = Math.round(page.height * (100 - bottom) / 100);
  return jpegFromCanvas(await openImage(page.url), x, y, Math.max(1, endX - x), Math.max(1, endY - y));
}

export async function statementPdf(pages: ScanPage[], filename: string) {
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  for (const page of pages) {
    const photo = await croppedPhoto(page);
    const image = await pdf.embedJpg(await photo.jpeg.arrayBuffer());
    const { width, height } = image.scaleToFit(612, 792);
    pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
  }
  const bytes = await pdf.save() as Uint8Array<ArrayBuffer>;
  return new File([bytes], filename, { type: 'application/pdf' });
}
