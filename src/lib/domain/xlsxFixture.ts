/**
 * Synthetic xlsx files for tests: a minimal workbook of one sheet, written as a zip whose
 * entries are stored or deflated, so the reader is tested on both kinds real files use.
 */

const enc = new TextEncoder();

function u16(n: number): number[] { return [n & 0xff, (n >>> 8) & 0xff]; }
function u32(n: number): number[] { return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]; }

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * A zip of the given text entries. The CRC is left 0: the reader does not check it.
 * @param deflate Compress each entry (method 8) instead of storing it (method 0).
 * @param zip64 Write the central directory's sizes as 0xFFFFFFFF with the real ones in a zip64 extra field.
 */
export async function zipBytes(entries: Record<string, string>, deflate = false, zip64 = false): Promise<Uint8Array> {
  const local: number[] = [];
  const central: number[] = [];
  let count = 0;
  for (const [name, text] of Object.entries(entries)) {
    const raw = enc.encode(text);
    const data = deflate ? await deflateRaw(raw) : raw;
    const nameBytes = [...enc.encode(name)];
    const offset = local.length;
    const method = deflate ? 8 : 0;
    local.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(method), ...u16(0), ...u16(0), ...u32(0),
      ...u32(data.length), ...u32(raw.length), ...u16(nameBytes.length), ...u16(0), ...nameBytes, ...data);
    const extra = zip64 ? [...u16(0x0001), ...u16(16), ...u32(raw.length), ...u32(0), ...u32(data.length), ...u32(0)] : [];
    const size = (n: number) => (zip64 ? u32(0xffffffff) : u32(n));
    central.push(...u32(0x02014b50), ...u16(45), ...u16(45), ...u16(0), ...u16(method), ...u16(0), ...u16(0), ...u32(0),
      ...size(data.length), ...size(raw.length), ...u16(nameBytes.length), ...u16(extra.length), ...u16(0), ...u16(0), ...u16(0), ...u32(0),
      ...u32(offset), ...nameBytes, ...extra);
    count++;
  }
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(count), ...u16(count), ...u32(central.length), ...u32(local.length), ...u16(0)];
  return new Uint8Array([...local, ...central, ...end]);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

/** The workbook parts around one sheet's XML and its shared strings. */
export function workbookEntries(sheetXml: string, sharedXml?: string): Record<string, string> {
  return {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Activity" sheetId="1" r:id="rId7"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/data.xml"/></Relationships>',
    'xl/worksheets/data.xml': sheetXml,
    ...(sharedXml ? { 'xl/sharedStrings.xml': sharedXml } : {}),
  };
}

/**
 * An xlsx of one sheet: strings go to the shared strings table, numbers stay numeric cells,
 * '' leaves the cell out (as spreadsheet programs do).
 */
export async function xlsxBytes(rows: (string | number)[][], opts: { deflate?: boolean } = {}): Promise<Uint8Array> {
  const shared: string[] = [];
  const index = new Map<string, number>();
  const body = rows.map((row, r) => {
    const cells = row.map((v, c) => {
      const ref = `${colName(c)}${r + 1}`;
      if (v === '') return '';
      if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
      if (!index.has(v)) { index.set(v, shared.length); shared.push(v); }
      return `<c r="${ref}" t="s"><v>${index.get(v)}</v></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
  const sst = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}">${shared.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`;
  return zipBytes(workbookEntries(sheet, sst), opts.deflate ?? true);
}
