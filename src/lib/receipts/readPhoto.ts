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
import { receiptHeader } from '../domain/receiptPayee';
import type { IsoDate } from '../domain/types';

/**
 * What one photo gave: the fields (null when it could not be read), a JPEG to show, and the
 * header lines of each reading (receiptHeader). The payee is matched at show time, not here,
 * because a photo is read ahead while the one before it can still teach a payee.
 */
export interface PhotoRead {
  read: ReceiptRead | null;
  previewUrl: string;
  /** `paper` is the paper-only reading's, the cleaner one, and the one remembered on a payee. */
  header: { photo: string[]; paper: string[] };
  error?: string;
}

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
/**
 * With fewer clearly read words than this, the photo may be the wrong way up: a phone pointed
 * straight down can save it upside down or on its side. Words, not page confidence, decide the
 * way up: measured on real photos, a turned reading of noise can score a higher confidence than
 * a noisy upright one, while clearly read words come only from upright print (12 to 41 of them
 * upright, 0 to 2 in the other three turns).
 */
const TURN_BELOW = 8;
/** A clearly read word: three or more letters at this word confidence or above. */
const CLEAR_WORD = 80;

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

/** `source` turned clockwise by `quarters` quarter turns. */
function turned(source: HTMLCanvasElement, quarters: number): HTMLCanvasElement {
  const odd = quarters % 2 === 1;
  const c = canvasOf(odd ? source.height : source.width, odd ? source.width : source.height);
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((quarters * Math.PI) / 2);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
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

  /** One OCR pass: its lines and how many words it read clearly. */
  async function recognise(image: HTMLCanvasElement): Promise<{ lines: OcrLine[]; clear: number }> {
    const w = await ocr();
    // rotateAuto straightens a photo taken at a slight angle; without it tilted lines break apart.
    const { data } = await w.recognize(image, { rotateAuto: true }, { text: true, blocks: true });
    const read = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
    const clear = read.flatMap((l) => l.words).filter((x) => x.confidence >= CLEAR_WORD && /^[A-Za-z]{3,}$/.test(x.text)).length;
    return { lines: read.map((l) => ({ text: l.text.trim(), confidence: Math.round(l.confidence) })), clear };
  }

  /**
   * The whole photo's reading, the way up it reads best: as saved, or when that reads few words
   * clearly, turned a quarter, a half and three quarters until one does. A turn is kept only when
   * it reads more words clearly; a photo nothing reads clearly stays as saved.
   * @returns The reading and how many quarter turns it took.
   */
  async function upright(photo: HTMLCanvasElement) {
    const small = scaled(photo, WHOLE_SIDE);
    let best = { ...(await recognise(small)), quarters: 0 };
    for (let q = 1; q <= 3 && best.clear < TURN_BELOW; q++) {
      const r = await recognise(turned(small, q));
      if (r.clear > best.clear) best = { ...r, quarters: q };
    }
    return best;
  }

  return {
    /** Reads one photo. Never throws: a photo that cannot be read comes back with `error`. */
    async read(file: File): Promise<PhotoRead> {
      let previewUrl = '';
      try {
        const saved = await decode(file);
        const { lines: whole, quarters } = await upright(saved);
        const photo = quarters ? turned(saved, quarters) : saved;
        previewUrl = await toJpegUrl(scaled(photo, SHOW_SIDE));
        const { lines: paper } = await recognise(paperOnly(photo));
        const read = mergeReads([whole, paper].map((lines) => readReceipt(lines, cards(), today())));
        return { read, previewUrl, header: { photo: receiptHeader(whole), paper: receiptHeader(paper) } };
      } catch (e) {
        return { read: null, previewUrl, header: { photo: [], paper: [] }, error: (e as Error).message || 'Could not read this photo' };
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
