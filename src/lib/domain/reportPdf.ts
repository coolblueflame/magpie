import type { ReportRow, Totals } from './expenseReport';
import { formatCents } from './money';
import { dayLabel } from './month';
import type { IsoDate } from './types';

/** The width of `text` in points, set in Helvetica (bold or not) at `size`. */
export type Measure = (text: string, bold: boolean, size: number) => number;

export interface ReportDoc {
  heading: string;
  subheading: string;
  name: string;
  rows: ReportRow[];
  totals: Totals;
  signedOn: IsoDate;
  /** A baseline JPEG in RGB, drawn on the signature line. */
  signature?: { jpeg: Uint8Array; width: number; height: number };
}

// Landscape letter, measured from the top-left; PDF counts y up from the bottom, so `y()` flips it.
const PAGE_W = 792;
const PAGE_H = 612;
const LEFT = 50;
const RIGHT = 710;
/** Column widths as fractions of the table: Date, Supplier, Description, Subtotal, GST, PST, Total. */
const FRACTIONS = [0.111, 0.221, 0.241, 0.121, 0.092, 0.094, 0.12];
const HEADERS = ['Date', 'Supplier', 'Description', 'Subtotal', 'GST', 'PST', 'Total'];
const ROWS_PER_PAGE = 18;
const HEADER_TOP = 100;
const HEADER_H = 15;
const ROW_H = 15.5;
const INSET = 3;
const BODY_SIZE = 8.5;

const COLS = (() => {
  const width = RIGHT - LEFT;
  let x = LEFT;
  return FRACTIONS.map((f, i) => {
    const left = x;
    x = i === FRACTIONS.length - 1 ? RIGHT : x + f * width;
    return { left, right: x };
  });
})();

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Characters 0x80-0x9F in Windows-1252, the only place WinAnsi differs from Latin-1. */
const WIN_EXTRAS: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a,
  '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

/**
 * `s` in WinAnsiEncoding, the encoding of the PDF's built-in fonts: printable ASCII and Latin-1
 * as themselves, the Windows extras (curly quotes, the euro) to their byte, anything else "?".
 * Escaping for a PDF string is the writer's step, not this one.
 */
export function winAnsi(s: string): Uint8Array {
  const out: number[] = [];
  // NFC first, so an accent typed as a separate mark joins its letter. for..of walks code points,
  // so an emoji outside the basic plane is one "?", not two.
  for (const ch of s.normalize('NFC')) {
    const c = ch.codePointAt(0)!;
    if (c === 0x09 || c === 0x0a || c === 0x0d) out.push(0x20);
    else if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff)) out.push(c);
    else out.push(WIN_EXTRAS[ch] ?? 0x3f);
  }
  return new Uint8Array(out);
}

const WIN_BYTE_CHAR = new Map(Object.entries(WIN_EXTRAS).map(([ch, b]) => [b, ch]));

/** `s` as it prints in WinAnsi, back in Unicode: what to measure and cut, so widths match the page. */
export function printable(s: string): string {
  return Array.from(winAnsi(s), (b) => WIN_BYTE_CHAR.get(b) ?? String.fromCharCode(b)).join('');
}

/** A PDF literal string's body, as one char per byte. */
function pdfString(s: string): string {
  return Array.from(winAnsi(s), (b) => String.fromCharCode(b)).join('').replace(/[\\()]/g, (m) => `\\${m}`);
}

/** A number as PDF writes it: at most two decimals, no trailing zeros. */
const num = (n: number) => String(Math.round(n * 100) / 100);
const y = (top: number) => PAGE_H - top;
const money = (c: number) => (c === 0 ? '-' : formatCents(c));
const longDate = (d: IsoDate) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)}`;

/**
 * The expense report as a PDF 1.4: the heading, the name, a table of rows (18 to a page, the
 * header row on each), the totals and the signature block on the last page. Uses only the
 * built-in Helvetica fonts, so nothing is embedded but the signature image.
 *
 * @param measure Text widths, for right-aligned amounts and cutting text to its cell.
 */
export function reportPdf(doc: ReportDoc, measure: Measure): Uint8Array {
  const pageRows: ReportRow[][] = [];
  for (let i = 0; i < doc.rows.length; i += ROWS_PER_PAGE) pageRows.push(doc.rows.slice(i, i + ROWS_PER_PAGE));
  if (pageRows.length === 0) pageRows.push([]);

  const contents = pageRows.map((rows, p) => pageContent(doc, rows, p === pageRows.length - 1, measure));

  // Object ids: 1 catalog, 2 page tree, 3 and 4 the fonts, 5 the signature when there is one,
  // then a page and its content stream for each page.
  const objs: string[] = [];
  const imageId = doc.signature ? 5 : 0;
  const firstPage = doc.signature ? 6 : 5;
  const pageIds = contents.map((_, i) => firstPage + i * 2);
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  if (doc.signature) {
    const { jpeg, width, height } = doc.signature;
    const bytes = Array.from(jpeg, (b) => String.fromCharCode(b)).join('');
    objs[imageId] = `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n${bytes}\nendstream`;
  }
  contents.forEach((content, i) => {
    const id = pageIds[i]!;
    const last = i === contents.length - 1;
    const xobject = last && doc.signature ? ` /XObject << /Im1 ${imageId} 0 R >>` : '';
    objs[id] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobject} >> /Contents ${id + 1} 0 R >>`;
    objs[id + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  // One char per byte throughout, so string offsets are byte offsets.
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i);
  return bytes;
}

/** One page's drawing operators. */
function pageContent(doc: ReportDoc, rows: ReportRow[], last: boolean, measureUnicode: Measure): string {
  const ops: string[] = [];
  // Widths are of the text as printed: a "?" for what the font lacks, accents composed.
  const measure: Measure = (s, bold, size) => measureUnicode(printable(s), bold, size);
  const text = (x: number, baseline: number, s: string, bold: boolean, size: number) =>
    ops.push(`BT /F${bold ? 2 : 1} ${num(size)} Tf ${num(x)} ${num(y(baseline))} Td (${pdfString(s)}) Tj ET`);
  const box = (left: number, top: number, right: number, h: number) => ops.push(`${num(left)} ${num(y(top + h))} ${num(right - left)} ${num(h)} re S`);
  const rule = (left: number, right: number, at: number) => ops.push(`${num(left)} ${num(y(at))} m ${num(right)} ${num(y(at))} l S`);
  /** `s` cut to fit `width`, ending in an ellipsis when cut. */
  const fit = (s: string, bold: boolean, size: number, width: number) => {
    if (measure(s, bold, size) <= width) return s;
    const chars = [...printable(s)];
    while (chars.length && measure(`${chars.join('')}…`, bold, size) > width) chars.pop();
    return `${chars.join('')}…`;
  };
  const [date, supplier, description, subtotal, gst, , total] = COLS as [typeof COLS[0], typeof COLS[0], typeof COLS[0], typeof COLS[0], typeof COLS[0], typeof COLS[0], typeof COLS[0]];
  const right = (s: string, col: { right: number }, baseline: number, bold: boolean, size: number) =>
    text(col.right - INSET - measure(s, bold, size), baseline, s, bold, size);
  /** An amount as the owner's sheet prints it: "$" at the cell's left, the number at its right. */
  const amount = (v: number, col: { left: number; right: number }, baseline: number, size: number) => {
    text(col.left + INSET, baseline, '$', false, size);
    right(money(v), col, baseline, false, size);
  };

  ops.push('0.5 w 0 G 0 g');
  text(LEFT, 78, fit(doc.heading, true, 22, RIGHT - LEFT), true, 22);
  text(LEFT, 96, fit(doc.subheading, true, 12, subtotal.left - LEFT - 6), true, 12);
  text(subtotal.left, 96, 'Name:', true, 11);
  text(gst.left, 96, fit(doc.name, false, 11, RIGHT - gst.left), false, 11);

  ops.push(`0.8 g ${num(LEFT)} ${num(y(HEADER_TOP + HEADER_H))} ${num(RIGHT - LEFT)} ${num(HEADER_H)} re f 0 g`);
  COLS.forEach((c, i) => {
    box(c.left, HEADER_TOP, c.right, HEADER_H);
    const label = HEADERS[i]!;
    text((c.left + c.right) / 2 - measure(label, true, 11) / 2, HEADER_TOP + 11.5, label, true, 11);
  });

  let top = HEADER_TOP + HEADER_H;
  for (const r of rows) {
    const base = top + 10.5;
    COLS.forEach((c) => box(c.left, top, c.right, ROW_H));
    text(date.left + INSET, base, fit(dayLabel(r.date), false, BODY_SIZE, date.right - date.left - 2 * INSET), false, BODY_SIZE);
    text(supplier.left + INSET, base, fit(r.supplier, false, BODY_SIZE, supplier.right - supplier.left - 2 * INSET), false, BODY_SIZE);
    text(description.left + INSET, base, fit(r.description, false, BODY_SIZE, description.right - description.left - 2 * INSET), false, BODY_SIZE);
    [r.subtotal, r.gst, r.pst, r.total].forEach((v, i) => amount(v, COLS[3 + i]!, base, BODY_SIZE));
    top += ROW_H;
  }
  // Every page shows the full 18 rows, the empty ones with a nil total.
  for (let k = rows.length; k < ROWS_PER_PAGE; k++) {
    COLS.forEach((c) => box(c.left, top, c.right, ROW_H));
    amount(0, total, top + 10.5, BODY_SIZE);
    top += ROW_H;
  }
  if (!last) return ops.join('\n');

  const totalsBase = top + 11.5;
  right('TOTALS', description, totalsBase, true, 11);
  [doc.totals.subtotal, doc.totals.gst, doc.totals.pst, doc.totals.total].forEach((v, i) => {
    const c = COLS[3 + i]!;
    box(c.left, top, c.right, ROW_H);
    amount(v, c, totalsBase, 11);
  });
  top += ROW_H;

  // The signature stands on its rule, so the rule sits low enough below the table for the image.
  const line = top + 22 + 8;
  text(description.left - 4 - measure('Signature:', true, 11), line - 2, 'Signature:', true, 11);
  rule(description.left, subtotal.left, line);
  if (doc.signature) {
    const room = subtotal.left - description.left;
    const scale = Math.min(22 / doc.signature.height, room / doc.signature.width);
    const w = doc.signature.width * scale, h = doc.signature.height * scale;
    ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(description.left)} ${num(y(line - 1))} cm /Im1 Do Q`);
  }
  text(subtotal.left + 4, line - 2, 'Date:', true, 11);
  rule(gst.left, total.right, line);
  const signed = longDate(doc.signedOn);
  text((gst.left + total.right) / 2 - measure(signed, false, 11) / 2, line - 2, signed, false, 11);
  return ops.join('\n');
}
