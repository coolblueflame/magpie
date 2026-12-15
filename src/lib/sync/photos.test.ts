import { describe, expect, test } from 'vitest';
import { photoPath, planPhotoSync } from './photos';
import type { Photo } from '../domain/types';

const row = (id: string, deleted = false): Photo => ({ id, transactionId: 't', kind: 'receipt', width: 1, height: 1, bytes: 1, updatedAt: 1, deleted });

describe('planPhotoSync', () => {
  test('uploads a live photo held here that the repo lacks, and nothing else', () => {
    const plan = planPhotoSync([row('new'), row('there'), row('elsewhere')], new Set(['new', 'there']), new Map([['there', 'sha1']]));
    expect(plan).toEqual({ upload: ['new'], remove: [] });
  });
  test('removes the file of a deleted photo, never of a live one', () => {
    const plan = planPhotoSync([row('gone', true), row('live'), row('never-uploaded', true)], new Set(['gone', 'live']), new Map([['gone', 'sha1'], ['live', 'sha2']]));
    expect(plan).toEqual({ upload: [], remove: [{ id: 'gone', sha: 'sha1' }] });
  });
  test('a photo brought back after its file was deleted uploads again', () => {
    expect(planPhotoSync([row('back')], new Set(['back']), new Map()).upload).toEqual(['back']);
  });
  test('files live under receipts/', () => {
    expect(photoPath('abc')).toBe('receipts/abc.jpg');
  });
});
