import { describe, expect, test } from 'vitest';
import { photosFollow, photosMove } from './photos';
import type { Photo } from './types';

const photo = (id: string, transactionId: string, deleted = false): Photo =>
  ({ id, transactionId, kind: 'receipt', width: 10, height: 20, bytes: 300, updatedAt: 1, deleted });

describe('photosFollow', () => {
  const photos = [photo('a', 't1'), photo('b', 't1'), photo('c', 't2'), photo('d', 't1', true)];
  test('a deleted transaction takes its live photos with it', () => {
    expect(photosFollow([{ table: 'transactions', id: 't1', patch: { deleted: true } }], photos)).toEqual([
      { table: 'photos', id: 'a', patch: { deleted: true } },
      { table: 'photos', id: 'b', patch: { deleted: true } },
    ]);
  });
  test('a photo the batch already handles is left to it', () => {
    const edits = [
      { table: 'transactions', id: 't1', patch: { deleted: true } },
      { table: 'photos', id: 'a', patch: { transactionId: 't2' } as Partial<Photo> },
    ];
    expect(photosFollow(edits, photos).map((e) => e.id)).toEqual(['b']);
  });
  test('an edit that does not delete, or deletes another table, takes nothing', () => {
    expect(photosFollow([{ table: 'transactions', id: 't1', patch: { memo: 'x' } as Partial<Photo> }], photos)).toEqual([]);
    expect(photosFollow([{ table: 'transactions', id: 't1', patch: { deleted: false } }], photos)).toEqual([]);
    expect(photosFollow([{ table: 'payees', id: 't1', patch: { deleted: true } }], photos)).toEqual([]);
    const create: { table: string; id: string; create: object }[] = [{ table: 'transactions', id: 't1', create: {} }];
    expect(photosFollow(create, photos)).toEqual([]);
  });
  test('only photos of the deleted transaction, never one already deleted', () => {
    expect(photosFollow([{ table: 'transactions', id: 't2', patch: { deleted: true } }], photos).map((e) => e.id)).toEqual(['c']);
  });
});

describe('photosMove', () => {
  test('moves the live photos of one transaction to another', () => {
    const photos = [photo('a', 't1'), photo('b', 't2'), photo('d', 't1', true)];
    expect(photosMove('t1', 't3', photos)).toEqual([{ table: 'photos', id: 'a', patch: { transactionId: 't3' } }]);
    expect(photosMove('t9', 't3', photos)).toEqual([]);
  });
});
