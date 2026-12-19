/**
 * Reads the first sheet of an xlsx file as rows of text, without a library. An xlsx is a zip
 * of XML parts: the central directory names each part, deflated parts are inflated with the
 * platform's DecompressionStream, and the sheet's cells are pulled out with regular
 * expressions, which is enough for the plain tables a broker's export holds.
 */

const ERROR = 'That spreadsheet could not be read.';
const dec = new TextDecoder('utf-8');

interface ZipEntry { method: number; size: number; offset: number }

const u16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u32 = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;

/** Every entry in the zip's central directory, by name; null when there is no readable directory. */
function directory(b: Uint8Array): Map<string, ZipEntry> | null {
  // The end record sits in the last 22 bytes plus up to 65535 bytes of comment.
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (u32(b, i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) return null;
  const count = u16(b, end + 10);
  let p = u32(b, end + 16);
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || u32(b, p) !== 0x02014b50) return null;
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    let size = u32(b, p + 20);
    let offset = u32(b, p + 42);
    // Zip64: a field of all ones means the real value is in the zip64 extra field, which holds,
    // in this order and only for the fields so marked, the original size, the compressed size
    // and the local header's offset, each 8 bytes (files here are far below 4 GB, so the low 4).
    if (size === 0xffffffff || offset === 0xffffffff || u32(b, p + 24) === 0xffffffff) {
      for (let e = p + 46 + nameLen; e + 4 <= p + 46 + nameLen + extraLen; e += 4 + u16(b, e + 2)) {
        if (u16(b, e) !== 0x0001) continue;
        let at = e + 4;
        if (u32(b, p + 24) === 0xffffffff) at += 8;
        if (size === 0xffffffff) { size = u32(b, at); at += 8; }
        if (offset === 0xffffffff) offset = u32(b, at);
      }
    }
    out.set(name, { method: u16(b, p + 10), size, offset });
    p += 46 + nameLen + extraLen + u16(b, p + 32);
  }
  return out;
}

async function entryText(b: Uint8Array, e: ZipEntry): Promise<string> {
  // The local header repeats the name and may carry a different extra field than the directory.
  const start = e.offset + 30 + u16(b, e.offset + 26) + u16(b, e.offset + 28);
  const data = b.subarray(start, start + e.size);
  if (e.method === 0) return dec.decode(data);
  if (e.method !== 8) throw new Error(ERROR);
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return dec.decode(await new Response(stream).arrayBuffer());
}

/** True for anything that starts as a zip does, readable or not. */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && u32(bytes, 0) === 0x04034b50;
}

/** True for an Excel 97-2003 (.xls) file, which Magpie does not read. */
export function isOldExcel(bytes: Uint8Array): boolean {
  return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((v, i) => bytes[i] === v);
}

/** True for a zip that holds a workbook. */
export function isXlsx(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || u32(bytes, 0) !== 0x04034b50) return false;
  return !!directory(bytes)?.has('xl/workbook.xml');
}

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]!;
  });
}

/** The text of every <t> in a run of string XML, phonetic guides left out. */
function textOf(xml: string): string {
  const plain = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  return [...plain.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].map((m) => unescapeX(decodeXml(m[1] ?? ''))).join('');
}

/** Spreadsheet programs write characters XML can't carry as `_xHHHH_`. */
const unescapeX = (s: string) => s.replace(/_x([0-9a-f]{4})_/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/** Drops element prefixes (`<x:row>` → `<row>`), which some writers put on every element. */
const unprefix = (xml: string) => xml.replace(/<(\/?)[A-Za-z_][\w.-]*:(?=[A-Za-z_])/g, '<$1');

const attr = (attrs: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];

/** "AB12" → 27 (zero-based column). */
function column(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** The first sheet's path inside the zip: the workbook's first sheet through its relationship. */
async function firstSheet(b: Uint8Array, files: Map<string, ZipEntry>, book: string): Promise<string> {
  const rid = /<sheet\b[^>]*?\br:id="([^"]+)"/.exec(book)?.[1];
  const rels = files.get('xl/_rels/workbook.xml.rels');
  if (rid && rels) {
    const xml = unprefix(await entryText(b, rels));
    const rel = [...xml.matchAll(/<Relationship\b([^>]*)>?/g)].find((m) => attr(m[1]!, 'Id') === rid);
    const target = rel ? attr(rel[1]!, 'Target') : undefined;
    if (target) return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  }
  return 'xl/worksheets/sheet1.xml';
}

/**
 * The first sheet's rows, each cell as text: shared and inline strings as written, numbers
 * and dates as the number the file stores (a date is a day count, read by the caller), a
 * missing cell as ''. Rows come in file order, all as wide as the widest.
 * @throws Error('That spreadsheet could not be read.') for a damaged or unexpected file.
 */
export async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  return (await readXlsxBook(bytes)).rows;
}

/**
 * `readXlsx`, and whether the workbook counts days from 1904 (old Mac files) rather than 1900.
 * @throws Error('That spreadsheet could not be read.') for a damaged or unexpected file.
 */
export async function readXlsxBook(bytes: Uint8Array): Promise<{ rows: string[][]; date1904: boolean }> {
  try {
    const files = directory(bytes);
    if (!files?.has('xl/workbook.xml')) throw new Error(ERROR);
    const book = unprefix(await entryText(bytes, files.get('xl/workbook.xml')!));
    const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(book);
    const sheetEntry = files.get(await firstSheet(bytes, files, book));
    if (!sheetEntry) throw new Error(ERROR);
    const sharedEntry = files.get('xl/sharedStrings.xml');
    // A string with nothing in it may be written <si/>; it still holds its place in the list.
    const shared = sharedEntry ? [...unprefix(await entryText(bytes, sharedEntry)).matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => textOf(m[1] ?? '')) : [];
    const sheet = unprefix(await entryText(bytes, sheetEntry));
    const rows: string[][] = [];
    for (const r of sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const row: string[] = [];
      let next = 0;
      for (const c of (r[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]!;
        const inner = c[2] ?? '';
        const ref = attr(attrs, 'r');
        const at = ref ? column(ref) : next;
        next = at + 1;
        const type = attr(attrs, 't');
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        let text: string;
        if (type === 's') text = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') text = textOf(/<is>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? '');
        else text = v === undefined ? '' : unescapeX(decodeXml(v));
        while (row.length < at) row.push('');
        row[at] = text;
      }
      rows.push(row);
    }
    // A row the sheet lists but leaves empty is no row at all; the rest are padded to one width.
    const kept = rows.filter((row) => row.some((c) => c !== ''));
    const width = Math.max(0, ...kept.map((row) => row.length));
    return { rows: kept.map((row) => [...row, ...Array<string>(width - row.length).fill('')]), date1904 };
  } catch {
    throw new Error(ERROR);
  }
}
