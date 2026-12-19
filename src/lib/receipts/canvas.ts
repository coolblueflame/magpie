/**
 * Canvas helpers shared by the receipt reader and the photo keeper: decode a photo (HEIC through
 * libheif, anything else through the browser, which applies the photo's orientation), scale it and
 * turn it. Everything runs on this device.
 */

/** A blank canvas of the given size. */
export function canvasOf(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

/** `source` drawn on white into a new canvas whose longer side is at most `max`. */
export function scaled(source: CanvasImageSource & { width: number; height: number }, max: number): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(source.width, source.height));
  const c = canvasOf(Math.round(source.width * k), Math.round(source.height * k));
  const g = c.getContext('2d')!;
  // A JPEG has no transparency and encodes a clear pixel as black: a signature or screenshot saved
  // as a transparent PNG would come out as a black box.
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

/** The photo at full resolution. */
export async function decode(file: File): Promise<HTMLCanvasElement> {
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

/** `source` turned clockwise by `quarters` quarter turns. */
export function turned(source: HTMLCanvasElement, quarters: number): HTMLCanvasElement {
  const odd = quarters % 2 === 1;
  const c = canvasOf(odd ? source.height : source.width, odd ? source.width : source.height);
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((quarters * Math.PI) / 2);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return c;
}
