/**
 * Which photos in a folder of receipts are left to work through, and in what order. A finished
 * photo is remembered by its name, size and modified time, never its content: enough to know it
 * again in the same folder, and a file replaced under the same name counts as new.
 */

/** The parts of a File the queue uses. */
export interface PhotoFile { name: string; size: number; lastModified: number }

/** What identifies a photo once it is finished. */
export function photoKey(f: PhotoFile): string {
  return `${f.name}|${f.size}|${f.lastModified}`;
}

const PHOTO = /\.(heic|heif|jpe?g|png)$/i;

/**
 * The photos among `files` not in `done`, by name with numbers compared as numbers (phones name
 * photos in the order they were taken, and IMG_10 comes after IMG_9).
 */
export function photoQueue<F extends PhotoFile>(files: F[], done: ReadonlySet<string>): F[] {
  return files
    .filter((f) => PHOTO.test(f.name) && !done.has(photoKey(f)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}
