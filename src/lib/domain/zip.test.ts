import { describe, expect, test } from 'vitest';
import { crc32, storedZip } from './zip';

const ascii = (s: string) => new TextEncoder().encode(s);

/** A minimal reader: walks the central directory from the end record and checks each local header. */
function readZip(zip: Uint8Array) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out: { name: string; method: number; flags: number; crc: number; data: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const nameLen = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const size = v.getUint32(local + 18, true);
    expect(v.getUint32(local + 22, true)).toBe(size);
    expect(v.getUint32(p + 20, true)).toBe(size);
    const lName = v.getUint16(local + 26, true), lExtra = v.getUint16(local + 28, true);
    const start = local + 30 + lName + lExtra;
    out.push({ name, method: v.getUint16(local + 8, true), flags: v.getUint16(local + 6, true), crc: v.getUint32(local + 14, true), data: zip.slice(start, start + size) });
    expect(v.getUint32(p + 16, true)).toBe(out[i]!.crc);
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

describe('crc32', () => {
  test('the standard check value, and zero for nothing', () => {
    expect(crc32(ascii('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe('storedZip', () => {
  test('entries read back stored, with their CRC, sizes and UTF-8 names', () => {
    const photo = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
    const entries = readZip(storedZip([{ name: 'Report.pdf', data: ascii('%PDF-1.4') }, { name: 'Receipts/' }, { name: 'Receipts/Café.jpg', data: photo }], new Date(2026, 10, 26, 14, 30)));
    expect(entries.map((e) => e.name)).toEqual(['Report.pdf', 'Receipts/', 'Receipts/Café.jpg']);
    for (const e of entries) {
      expect(e.method).toBe(0);
      expect(e.flags & 0x800).toBe(0x800);
      expect(e.crc).toBe(crc32(e.data));
    }
    expect([...entries[2]!.data]).toEqual([...photo]);
    expect(entries[1]!.data.length).toBe(0);
  });
});
