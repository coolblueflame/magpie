/**
 * Photos follow their transaction: deleting a transaction deletes its photos in the same batch
 * (so one undo brings both back), and a row that replaces another takes over its photos.
 */
import type { Photo, Row } from './types';

/** A photo as converted for keeping: the JPEG's bytes and its size in pixels. */
export interface KeptPhoto {
  data: Uint8Array;
  width: number;
  height: number;
}

export type PhotoEdit = { table: 'photos'; id: string; patch: Partial<Photo> };

/**
 * Tombstones for the live photos of every transaction the edits tombstone.
 * @param edits A batch about to be written; a create or a patch that does not set `deleted: true` deletes nothing.
 * @param photos The photos to look through; deleted ones are skipped.
 * @returns One tombstone per photo, leaving out photos the batch already edits (a move, say).
 */
export function photosFollow(edits: readonly { table: string; id: string; patch?: Partial<Row> }[], photos: readonly Photo[]): PhotoEdit[] {
  const gone = new Set(edits.filter((e) => e.table === 'transactions' && e.patch?.deleted === true).map((e) => e.id));
  if (!gone.size) return [];
  const handled = new Set(edits.filter((e) => e.table === 'photos').map((e) => e.id));
  return photos
    .filter((p) => !p.deleted && p.transactionId !== undefined && gone.has(p.transactionId) && !handled.has(p.id))
    .map((p) => ({ table: 'photos', id: p.id, patch: { deleted: true } }));
}

/**
 * Moves every live photo of one transaction to another.
 * @param fromTx The transaction giving up its photos.
 * @param toTx The transaction taking them.
 * @param photos The photos to look through.
 * @returns One patch per moved photo.
 */
export function photosMove(fromTx: string, toTx: string, photos: readonly Photo[]): PhotoEdit[] {
  return photos
    .filter((p) => !p.deleted && p.transactionId === fromTx)
    .map((p) => ({ table: 'photos', id: p.id, patch: { transactionId: toTx } }));
}
