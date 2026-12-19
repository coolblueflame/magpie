import { describe, expect, test } from 'vitest';
import type { ReportRow } from './expenseReport';
import { reportPdf, winAnsi, type ReportDoc } from './reportPdf';

const measure = (text: string, _bold: boolean, size: number) => 0.5 * size * [...text].length;
const row = (over: Partial<ReportRow> = {}): ReportRow => ({ date: '2026-11-22', supplier: 'Corner Grocer', description: 'Snacks', subtotal: 5716, gst: 245, pst: 294, total: 6255, ...over });
const doc = (rows: ReportRow[], over: Partial<ReportDoc> = {}): ReportDoc => ({
  heading: 'Example Org', subheading: 'Expense report', name: 'Pat Example', rows,
  totals: { subtotal: 0, gst: 0, pst: 0, total: 0 }, signedOn: '2026-11-26', ...over,
});
const text = (pdf: Uint8Array) => Array.from(pdf, (b) => String.fromCharCode(b)).join('');
/** Each page's content stream, in page order. */
function pages(s: string): string[] {
  const kids = /\/Kids \[([^\]]*)\]/.exec(s)![1]!.match(/\d+ 0 R/g)!.map((r) => Number(r.split(' ')[0]));
  return kids.map((id) => {
    const contents = new RegExp(`(?:^|\\n)${id} 0 obj[^]*?/Contents (\\d+) 0 R`).exec(s)![1];
    return new RegExp(`(?:^|\\n)${contents} 0 obj\\n<< /Length \\d+ >>\\nstream\\n([^]*?)\\nendstream`).exec(s)![1]!;
  });
}

describe('reportPdf', () => {
  test('is a PDF 1.4 whose cross-reference table points at each object', () => {
    const s = text(reportPdf(doc([row()]), measure));
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    const start = Number(/startxref\n(\d+)\n%%EOF/.exec(s)![1]);
    expect(s.slice(start, start + 4)).toBe('xref');
    const offsets = s.slice(start).split('\n').filter((l) => / 00000 n $/.test(l)).map((l) => Number(l.slice(0, 10)));
    expect(offsets.length).toBeGreaterThan(3);
    offsets.forEach((o, i) => expect(s.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  });
  test('18 rows make one page; 19 make two, with TOTALS only on the second', () => {
    expect(text(reportPdf(doc(Array.from({ length: 18 }, () => row())), measure))).toContain('/Count 1');
    const s = text(reportPdf(doc(Array.from({ length: 19 }, () => row())), measure));
    expect(s).toContain('/Count 2');
    const [first, second] = pages(s);
    expect(first).not.toContain('(TOTALS) Tj');
    expect(second!.match(/\(TOTALS\) Tj/g)).toHaveLength(1);
  });
  test('dates read in words; amounts sit right in their cells; zero is a dash, a refund negative', () => {
    const s = text(reportPdf(doc([row(), row({ subtotal: -890, gst: 0, pst: -60, total: -1000 })]), measure));
    expect(s).toContain('(Nov 22, 2026) Tj');
    // Total runs 590.8 to 710 on a 660-wide table from 50; right-aligned 3 in from its right edge.
    const td = new RegExp(`([\\d.]+) [\\d.]+ Td \\(62.55\\) Tj`).exec(s)!;
    expect(Number(td[1])).toBeCloseTo(710 - 3 - measure('62.55', false, 8.5), 1);
    expect(s).toContain('(-) Tj');
    expect(s).toContain('(-10.00) Tj');
  });
  test('each page fills to 18 rows, the empty ones showing a dash for their total, and every amount has its dollar sign', () => {
    const s = text(reportPdf(doc([row()], { totals: { subtotal: 5716, gst: 245, pst: 294, total: 6255 } }), measure));
    expect(s.match(/\(-\) Tj/g)).toHaveLength(17);
    // Four on the row, one on each of the 17 empty rows' totals, four on TOTALS.
    expect(s.match(/\(\$\) Tj/g)).toHaveLength(25);
    const dollar = /([\d.]+) [\d.]+ Td \(\$\) Tj/.exec(s)!;
    expect(Number(dollar[1])).toBeCloseTo(50 + 660 * (0.111 + 0.221 + 0.241) + 3, 1);
  });
  test('text longer than its cell is cut with an ellipsis, and brackets and backslashes are escaped', () => {
    const s = text(reportPdf(doc([row({ supplier: 'A (b) \\', description: 'x'.repeat(80) })]), measure));
    expect(s).toContain('(A \\(b\\) \\\\) Tj');
    expect(s).toMatch(/\(x+\x85\) Tj/);
    expect(s).not.toContain(`(${'x'.repeat(80)}) Tj`);
  });
  test('a signature is a JPEG image drawn as given; none means no image at all', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0x10, 0x20, 0xff, 0xd9]);
    const s = text(reportPdf(doc([row()], { signature: { jpeg, width: 300, height: 100 } }), measure));
    expect(s).toMatch(/\/Subtype \/Image \/Width 300 \/Height 100 [^>]*\/Filter \/DCTDecode/);
    expect(s).toContain(`stream\n${text(jpeg)}\nendstream`);
    expect(text(reportPdf(doc([row()]), measure))).not.toContain('/XObject');
  });
  test('both fonts are Helvetica in WinAnsi', () => {
    const s = text(reportPdf(doc([row()]), measure));
    expect(s).toContain('/BaseFont /Helvetica /Encoding /WinAnsiEncoding');
    expect(s).toContain('/BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding');
  });
});

describe('winAnsi', () => {
  test('Latin-1 and the Windows extras map to their byte; anything else is a question mark', () => {
    expect([...winAnsi('Café (x) \\ ☕')]).toEqual([...'Caf'].map((c) => c.charCodeAt(0)).concat([0xe9], [...' (x) \\ ?'].map((c) => c.charCodeAt(0))));
    expect([...winAnsi('é')]).toEqual([0xe9]);
    expect([...winAnsi('€')]).toEqual([0x80]);
    expect([...winAnsi('☕')]).toEqual([0x3f]);
    expect([...winAnsi('😀')]).toEqual([0x3f]);
  });
  test('an accent typed as a separate mark prints as the accented letter', () => {
    expect([...winAnsi('Cafe\u0301')]).toEqual([...winAnsi('Café')]);
  });
});

describe('reportPdf measuring', () => {
  test('text is measured as it prints: composed, and with each unprintable character as one "?"', () => {
    const seen: string[] = [];
    reportPdf(doc([row({ supplier: 'Cafe\u0301 😀\tbar', description: 'Tea' })]), (t, b, z) => { seen.push(t); return measure(t, b, z); });
    expect(seen.some((t) => t.includes('Café ?'))).toBe(true);
    expect(seen.some((t) => /\u0301|😀|\t/u.test(t))).toBe(false);
  });
});
