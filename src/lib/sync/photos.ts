/**
 * Photo files in the data repo: each photo's JPEG at `receipts/<id>.jpg`, written once (ids are
 * random) and deleted when its row is removed. The rows themselves sync in active.json; this
 * decides which files to send and which to delete.
 */
import type { Photo } from '../domain/types';

export const PHOTO_DIR = 'receipts';

/** Where a photo's JPEG lives in the data repo. */
export const photoPath = (id: string): string => `${PHOTO_DIR}/${id}.jpg`;

/**
 * The file work one sync cycle owes.
 * @param rows Every photo row, tombstones included.
 * @param here Ids of photos whose JPEG this device holds.
 * @param remote The repo's photo files: id to blob sha.
 * @returns `upload`: live photos held here that the repo lacks (a photo brought back by undo after
 *   its file was deleted comes back this way). `remove`: deleted photos whose file is still there.
 */
export function planPhotoSync(rows: readonly Photo[], here: ReadonlySet<string>, remote: ReadonlyMap<string, string>): { upload: string[]; remove: { id: string; sha: string }[] } {
  const upload: string[] = [];
  const remove: { id: string; sha: string }[] = [];
  for (const p of rows) {
    const sha = remote.get(p.id);
    if (!p.deleted && sha === undefined && here.has(p.id)) upload.push(p.id);
    if (p.deleted && sha !== undefined) remove.push({ id: p.id, sha });
  }
  return { upload, remove };
}
