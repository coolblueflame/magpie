import { describe, expect, it } from 'vitest';
import { photoKey, photoQueue } from './receiptQueue';

const file = (name: string, size = 100, lastModified = 1) => ({ name, size, lastModified });

describe('photoQueue', () => {
  it('keeps only photos, in the order they were taken', () => {
    const files = [file('notes.txt'), file('IMG_10.HEIC'), file('clip.MOV'), file('IMG_9.jpg'), file('scan.PNG'), file('b.jpeg'), file('c.heif')];
    expect(photoQueue(files, new Set()).map((f) => f.name)).toEqual(['b.jpeg', 'c.heif', 'IMG_9.jpg', 'IMG_10.HEIC', 'scan.PNG']);
  });

  it('leaves out photos already finished', () => {
    const done = file('IMG_1.jpg');
    expect(photoQueue([done, file('IMG_2.jpg')], new Set([photoKey(done)])).map((f) => f.name)).toEqual(['IMG_2.jpg']);
  });

  it('treats a changed file under a finished name as new', () => {
    const done = new Set([photoKey(file('IMG_1.jpg', 100, 1))]);
    expect(photoQueue([file('IMG_1.jpg', 200, 2)], done)).toHaveLength(1);
  });
});

describe('photoKey', () => {
  it('is the name, size and modified time', () => {
    expect(photoKey(file('IMG_1.HEIC', 2048, 1700000000000))).toBe('IMG_1.HEIC|2048|1700000000000');
  });
});
