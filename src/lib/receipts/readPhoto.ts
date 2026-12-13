/**
 * Reading a receipt photo in the browser: decode it (HEIC through libheif, anything else through
 * the browser), scale it, find the paper, and run OCR on both the whole photo and the paper alone.
 * The two passes fail on different receipts (the wood around a receipt drags the whole photo's
 * threshold; a crop can cut a tilted edge), so both are read and merged. Everything here runs
 * on this device; nothing is uploaded.
 */
import type { Worker as OcrWorker } from 'tesseract.js';
import { greyStretch, paperBox, type Pixels } from '../domain/receiptPaper';
import { mergeReads, readReceipt, type OcrLine, type ReceiptRead } from '../domain/receiptText';
import type { IsoDate } from '../domain/types';

/** What one photo gave: the fields (null when it could not be read) and a JPEG to show. */
export interface PhotoRead { read: ReceiptRead | null; previewUrl: string; error?: string }

/**
 * The whole photo is read at this size: larger only slows OCR down and lets wood grain and
 * shadows read as text. The paper alone is cut from the full-resolution photo, where the print of
 * a long receipt is still large enough to read. Both sizes are what the receipt rules were tuned on.
 */
const WHOLE_SIDE = 1600;
/** The photo shown beside the form: enough to zoom into a long receipt's print. */
const SHOW_SIDE = 3000;
/** Paper is found on a small copy: the search samples cells anyway. */
const FIND_SIDE = 600;
/** Below this page confidence a read is mostly noise, often because the photo is upside down. */
const TURN_BELOW = 60;

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

/** `source` drawn into a new canvas whose longer side is at most `max`. */
function scaled(source: CanvasImageSource & { width: number; height: number }, max: number): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(source.width, source.height));
  const c = canvasOf(Math.round(source.width * k), Math.round(source.height * k));
  c.getContext('2d')!.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

/** The photo at full resolution. */
async function decode(file: File): Promise<HTMLCanvasElement> {
  if (/\.(heic|heif)$/i.test(file.name)) {
    // Loaded on first use: the decoder is 2 MB that nothing else in the app needs.
    const libheif = await (await import('libheif-js/libheif-wasm/libheif-bundle.mjs')).default();
    const images = new libheif.HeifDecoder().decode(new Uint8Array(await file.arrayBuffer()));
    const image = images[0];
    if (!image) throw new Error('No picture in this HEIC file');
    try {
      const full = canvasOf(image.get_width(), image.get_height());
      const ctx = full.getContext('2d')!;
      const pixels = ctx.createImageData(full.width, full.height);
      await new Promise<void>((resolve, reject) => image.display(pixels, (r) => (r ? resolve() : reject(new Error('Could not decode this HEIC file')))));
      ctx.putImageData(pixels, 0, 0);
      return full;
    } finally {
      for (const i of images) i.free?.();
    }
  }
  const bitmap = await createImageBitmap(file);
  try { return scaled(bitmap, Infinity); } finally { bitmap.close(); }
}

/** The receipt alone, in grey with its tones stretched. */
function paperOnly(photo: HTMLCanvasElement): HTMLCanvasElement {
  const small = scaled(photo, FIND_SIDE);
  const box = paperBox(small.getContext('2d')!.getImageData(0, 0, small.width, small.height));
  const k = photo.width / small.width;
  const x = Math.floor(box.x * k), y = Math.floor(box.y * k);
  const w = Math.min(photo.width - x, Math.ceil(box.width * k)), h = Math.min(photo.height - y, Math.ceil(box.height * k));
  const img: Pixels = photo.getContext('2d')!.getImageData(x, y, w, h);
  const grey = greyStretch(img, { x: 0, y: 0, width: w, height: h });
  const c = canvasOf(w, h);
  // greyStretch allocates its own ArrayBuffer, never a shared one.
  c.getContext('2d')!.putImageData(new ImageData(grey.data as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  return c;
}

function toJpegUrl(c: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(URL.createObjectURL(b)) : reject(new Error('Could not show this photo'))), 'image/jpeg', 0.85));
}

/**
 * A reader for one quick-add visit: one OCR worker, started on the first photo and kept until
 * `dispose`.
 * @param cards The owner's card endings, read at each photo so a card added mid-visit counts.
 * @param today Today's date, read at each photo.
 */
export function createPhotoReader(cards: () => string[], today: () => IsoDate) {
  let worker: Promise<OcrWorker> | null = null;
  const base = new URL(`${import.meta.env.BASE_URL}ocr/`, location.href).href;
  const ocr = () => (worker ??= import('tesseract.js').then(({ createWorker }) =>
    // Absolute URLs: the worker runs from a blob URL, against which relative paths resolve to nothing.
    createWorker('eng', 1, { workerPath: `${base}worker.min.js`, corePath: base, langPath: base.replace(/\/$/, ''), gzip: true })));

  /** One OCR pass, turned over and read again when the first pass is mostly noise. */
  async function recognise(image: HTMLCanvasElement): Promise<OcrLine[]> {
    const w = await ocr();
    const lines = (page: { blocks: { paragraphs: { lines: { text: string; confidence: number }[] }[] }[] | null }) =>
      (page.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.map((l) => ({ text: l.text.trim(), confidence: Math.round(l.confidence) }))));
    // rotateAuto straightens a photo taken at a slight angle; without it tilted lines break apart.
    let { data } = await w.recognize(image, { rotateAuto: true }, { text: true, blocks: true });
    if (data.confidence < TURN_BELOW) {
      const turned = (await w.recognize(image, { rotateRadians: Math.PI }, { text: true, blocks: true })).data;
      if (turned.confidence > data.confidence) data = turned;
    }
    return lines(data);
  }

  return {
    /** Reads one photo. Never throws: a photo that cannot be read comes back with `error`. */
    async read(file: File): Promise<PhotoRead> {
      let previewUrl = '';
      try {
        const photo = await decode(file);
        previewUrl = await toJpegUrl(scaled(photo, SHOW_SIDE));
        const reads = [];
        for (const image of [scaled(photo, WHOLE_SIDE), paperOnly(photo)]) reads.push(readReceipt(await recognise(image), cards(), today()));
        return { read: mergeReads(reads), previewUrl };
      } catch (e) {
        return { read: null, previewUrl, error: (e as Error).message || 'Could not read this photo' };
      }
    },
    /** Ends the OCR worker. */
    async dispose(): Promise<void> {
      const w = worker;
      worker = null;
      if (w) await (await w).terminate();
    },
  };
}
