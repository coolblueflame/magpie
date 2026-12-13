import { describe, expect, it } from 'vitest';
import { greyStretch, paperBox, type Pixels } from './receiptPaper';

const BROWN: [number, number, number] = [160, 110, 60];
const WHITE: [number, number, number] = [235, 235, 230];

/** A brown image with a white rectangle on it, as RGBA. */
function photo(width: number, height: number, paper?: { x: number; y: number; width: number; height: number }): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inside = paper && x >= paper.x && x < paper.x + paper.width && y >= paper.y && y < paper.y + paper.height;
    const [r, g, b] = inside ? WHITE : BROWN;
    data.set([r, g, b, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

describe('paperBox', () => {
  it('crops to a receipt on a wooden table, keeping margin each side', () => {
    const strip = { x: 80, y: 40, width: 40, height: 200 };
    const box = paperBox(photo(200, 300, strip));
    expect(box.x).toBeLessThanOrEqual(strip.x);
    expect(box.x + box.width).toBeGreaterThanOrEqual(strip.x + strip.width);
    expect(box.y).toBeLessThanOrEqual(strip.y);
    expect(box.y + box.height).toBeGreaterThanOrEqual(strip.y + strip.height);
    expect(box.width).toBeLessThan(150);
    expect(box.height).toBeLessThan(260);
  });

  it('keeps the whole photo when there is no paper', () => {
    expect(paperBox(photo(120, 90))).toEqual({ x: 0, y: 0, width: 120, height: 90 });
  });

  it('joins a receipt that dark print splits into pieces', () => {
    const img = photo(200, 300, { x: 80, y: 40, width: 40, height: 200 });
    // Dense print: every fourth column of the receipt dark from top to bottom.
    for (let y = 40; y < 240; y++) for (let x = 80; x < 120; x += 4) img.data.set([20, 20, 20, 255], (y * 200 + x) * 4);
    const box = paperBox(img);
    expect(box.x).toBeLessThanOrEqual(80);
    expect(box.x + box.width).toBeGreaterThanOrEqual(120);
  });
});

describe('greyStretch', () => {
  it('crops, greys, and stretches the tones to the full range', () => {
    const img = photo(10, 10);
    for (let i = 0; i < 100; i++) { const v = 50 + Math.round((150 * i) / 99); img.data.set([v, v, v, 255], i * 4); }
    const out = greyStretch(img, { x: 0, y: 0, width: 10, height: 10 });
    expect(out.width).toBe(10);
    expect(out.data[0]).toBe(0);
    expect(out.data[99 * 4]).toBe(255);
    expect(out.data[1]).toBe(out.data[0]);
    expect(out.data[3]).toBe(255);
  });

  it('returns only the box', () => {
    const out = greyStretch(photo(20, 20), { x: 5, y: 6, width: 4, height: 3 });
    expect([out.width, out.height, out.data.length]).toEqual([4, 3, 48]);
  });
});
