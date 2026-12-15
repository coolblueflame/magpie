/**
 * A photo converted for keeping with a transaction: decoded, turned upright, scaled and encoded
 * again as a JPEG through a canvas. A canvas holds pixels only, so location, camera and every other
 * metadata field are left behind, and the moving part of a live photo is never read.
 */
import type { KeptPhoto } from '../domain/photos';
import { decode, scaled, turned } from './canvas';

/** Longest side of a kept photo: enough to read a long receipt's print when zoomed in. */
const KEEP_SIDE = 2400;
/** JPEG quality of a kept photo. */
const KEEP_QUALITY = 0.85;

/**
 * Converts one photo for keeping.
 * @param file Any image the receipt reader takes, HEIC included.
 * @param quarters Quarter turns clockwise to apply (what the reader needed to read it upright).
 * @returns The JPEG's bytes and its size in pixels.
 * @throws Error('Could not read this image') when the file does not decode.
 */
export async function convertPhoto(file: File, quarters = 0): Promise<KeptPhoto> {
  let photo: HTMLCanvasElement;
  try {
    photo = await decode(file);
  } catch {
    throw new Error('Could not read this image');
  }
  const upright = quarters % 4 ? turned(photo, quarters % 4) : photo;
  const out = scaled(upright, KEEP_SIDE);
  const blob = await new Promise<Blob>((resolve, reject) =>
    out.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read this image'))), 'image/jpeg', KEEP_QUALITY));
  return { data: new Uint8Array(await blob.arrayBuffer()), width: out.width, height: out.height };
}
