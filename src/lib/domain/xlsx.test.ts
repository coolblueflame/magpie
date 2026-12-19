import { describe, expect, test } from 'vitest';
import { isOldExcel, isXlsx, looksLikeZip, readXlsx, readXlsxBook } from './xlsx';
import { workbookEntries, xlsxBytes, zipBytes } from './xlsxFixture';

describe('readXlsx', () => {
  test('reads strings, numbers and left-out cells by their references, stored or deflated', async () => {
    const rows = [['Date', 'Amount', 'Note'], [46000, -12.5, ''], ['', 3, 'x']];
    for (const deflate of [false, true]) {
      expect(await readXlsx(await xlsxBytes(rows, { deflate }))).toEqual([['Date', 'Amount', 'Note'], ['46000', '-12.5', ''], ['', '3', 'x']]);
    }
  });

  test('shared strings join rich-text runs, skip phonetic runs and decode entities; inline strings read too', async () => {
    const sst = '<sst><si><r><t>Fish </t></r><r><rPr><b/></rPr><t xml:space="preserve">&amp; Chips</t></r><rPh><t>skip</t></rPh></si><si><t>A&lt;B &#38; &#x43;</t></si><si><t/></si></sst>';
    const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>'
      + '<row r="2"><c r="A2" t="inlineStr"><is><t>inline</t></is></c><c r="B2" t="b"><v>1</v></c><c r="C2" t="s"><v>2</v></c></row></sheetData></worksheet>';
    expect(await readXlsx(await zipBytes(workbookEntries(sheet, sst), true))).toEqual([['Fish & Chips', '', 'A<B & C'], ['inline', '1', '']]);
  });

  test('a sheet with no shared strings and columns past Z', async () => {
    const sheet = '<worksheet><sheetData><row r="1"><c r="AB1" t="str"><v>far</v></c></row><row r="2"/></sheetData></worksheet>';
    const rows = await readXlsx(await zipBytes(workbookEntries(sheet)));
    expect(rows[0]![27]).toBe('far');
    expect(rows[0]).toHaveLength(28);
  });

  test('isXlsx is true for a workbook and false for another zip or plain text', async () => {
    expect(isXlsx(await xlsxBytes([['a']]))).toBe(true);
    expect(isXlsx(await zipBytes({ 'a.txt': 'hi' }))).toBe(false);
    expect(isXlsx(new TextEncoder().encode('Date,Amount\n'))).toBe(false);
  });

  test('a damaged file says so', async () => {
    const bytes = await xlsxBytes([['a']]);
    await expect(readXlsx(bytes.slice(0, bytes.length - 30))).rejects.toThrow('That spreadsheet could not be read.');
  });

  test('namespace-prefixed elements and self-closing strings read in place', async () => {
    const sst = '<x:sst><x:si/><x:si><x:t>B</x:t></x:si><x:si><x:t>C</x:t></x:si></x:sst>';
    const sheet = '<x:worksheet><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="s"><x:v>1</x:v></x:c><x:c r="C1" t="s"><x:v>2</x:v></x:c></x:row></x:sheetData></x:worksheet>';
    const files = workbookEntries(sheet, sst);
    files['xl/workbook.xml'] = files['xl/workbook.xml']!.replace(/<(\/?)(workbook|sheets|sheet)\b/g, '<$1x:$2');
    expect(await readXlsx(await zipBytes(files))).toEqual([['', 'B', 'C']]);
  });

  test('a workbook on the 1904 date system says so', async () => {
    const files = workbookEntries('<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>');
    files['xl/workbook.xml'] = files['xl/workbook.xml']!.replace('<sheets>', '<workbookPr date1904="1"/><sheets>');
    expect(await readXlsxBook(await zipBytes(files))).toEqual({ rows: [['1']], date1904: true });
    expect((await readXlsxBook(await xlsxBytes([['a']]))).date1904).toBe(false);
  });

  test('zip64 sizes in the central directory are read from the extra field', async () => {
    const bytes = await zipBytes(workbookEntries('<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>z</v></c></row></sheetData></worksheet>'), true, true);
    expect(await readXlsx(bytes)).toEqual([['z']]);
  });

  test('a zip that is no workbook, or a damaged one, still names the problem', async () => {
    expect(looksLikeZip(await zipBytes({ 'a.txt': 'x' }))).toBe(true);
    expect(looksLikeZip(new TextEncoder().encode('a,b'))).toBe(false);
    expect(isOldExcel(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toBe(true);
  });
});
