import { describe, expect, test } from 'vitest';
import type { CategoryLine } from './categoryView';
import { photoFileNames, reportProblems, reportRows, reportTitle, safeFileName, selectForReport, type ReportLine } from './expenseReport';

const cl = (key: string, date: string, amount: number): CategoryLine => ({ key, txId: key.split(':')[0]!, lineIndex: 0, date, accountId: 'a', memo: '', amount });
const rl = (over: Partial<ReportLine> = {}): ReportLine => ({ key: 't1:0', txId: 't1', date: '2026-11-22', supplier: 'Corner Grocer', description: 'Snacks', amount: -6255, tax: { gst: 245, pst: 294 }, photoIds: ['ph1'], ...over });

describe('selectForReport', () => {
  const rows = [cl('c:0', '2026-11-20', -300), cl('b:0', '2026-11-05', 400), cl('a:0', '2026-11-02', -100), cl('z:0', '2026-10-30', -900)];
  test('ticked rows win, oldest first, refunds included', () => {
    expect(selectForReport(rows, new Set(['c:0', 'b:0', 'z:0']), '2026-11').map((r) => r.key)).toEqual(['z:0', 'b:0', 'c:0']);
  });
  test('none ticked takes the month\'s outflows; none ticked in All time takes nothing', () => {
    expect(selectForReport(rows, new Set(), '2026-11').map((r) => r.key)).toEqual(['a:0', 'c:0']);
    expect(selectForReport(rows, new Set(), undefined)).toEqual([]);
  });
});

describe('reportRows', () => {
  test('an outflow splits into subtotal, GST and PST; a refund prints negative and the totals net it', () => {
    const { rows, totals } = reportRows([rl(), rl({ key: 't2:0', amount: 1000, tax: { gst: 50, pst: 60 } }), rl({ key: 't3:0', amount: -500, tax: undefined })]);
    expect(rows[0]).toEqual({ date: '2026-11-22', supplier: 'Corner Grocer', description: 'Snacks', subtotal: 5716, gst: 245, pst: 294, total: 6255 });
    expect(rows[1]).toMatchObject({ subtotal: -890, gst: -50, pst: -60, total: -1000 });
    expect(rows[2]).toMatchObject({ subtotal: 500, gst: 0, pst: 0, total: 500 });
    expect(totals).toEqual({ subtotal: 5326, gst: 195, pst: 234, total: 5755 });
  });
});

describe('reportProblems', () => {
  test('each kind is named with the date and supplier', () => {
    expect(reportProblems([rl({ photoIds: [] })], new Set())).toEqual([{ kind: 'noPhoto', key: 't1:0', text: 'No photo: Nov 22, 2026 Corner Grocer' }]);
    expect(reportProblems([rl({ tax: undefined })], new Set())).toEqual([{ kind: 'noTax', key: 't1:0', text: 'No tax entered: Nov 22, 2026 Corner Grocer' }]);
    expect(reportProblems([rl({ reportedOn: '2026-11-26' })], new Set())).toEqual([{ kind: 'reported', key: 't1:0', text: 'Already in the report of Nov 26, 2026: Nov 22, 2026 Corner Grocer' }]);
    expect(reportProblems([rl()], new Set(['ph1']))).toEqual([{ kind: 'photoMissing', key: 't1:0', text: 'Photo not on this device yet: Nov 22, 2026 Corner Grocer' }]);
    expect(reportProblems([rl()], new Set(), true)).toEqual([{ kind: 'signatureMissing', key: 'signature', text: 'Signature not on this device yet: the report will be unsigned' }]);
  });
  test('tax of zero is entered, and a clean line has no problem', () => {
    expect(reportProblems([rl({ tax: { gst: 0, pst: 0 } }), rl()], new Set())).toEqual([]);
  });
});

describe('reportTitle', () => {
  test('names the months the rows cover', () => {
    expect(reportTitle('Example Org', 'Pat Example', ['2026-11-22', '2026-11-26'])).toBe('Example Org - Pat Example Nov 2026');
    expect(reportTitle('Example Org', 'Pat Example', ['2026-11-22', '2026-10-03'])).toBe('Example Org - Pat Example Oct-Nov 2026');
    expect(reportTitle('Example Org', 'Pat Example', ['2026-01-02', '2025-12-30'])).toBe('Example Org - Pat Example Dec 2025-Jan 2026');
  });
});

describe('file names', () => {
  test('photos are numbered by row, named by supplier, a second photo of a row counted', () => {
    const lines = [rl({ supplier: "D'Lish: By/Tish", photoIds: ['p1', 'p2'] }), rl({ key: 't2:0', supplier: 'Paper Shop', photoIds: ['p3'] })];
    expect(photoFileNames(lines)).toEqual([
      { photoId: 'p1', name: '01 - DLish ByTish.jpg' }, { photoId: 'p2', name: '01 - DLish ByTish (2).jpg' }, { photoId: 'p3', name: '02 - Paper Shop.jpg' },
    ]);
  });
  test('a transaction with two lines in the report puts its photos in once, under its first line', () => {
    const lines = [rl({ key: 't1:0', photoIds: ['p1', 'p2'] }), rl({ key: 't1:1', supplier: 'Corner Grocer', photoIds: ['p1', 'p2'] }), rl({ key: 't2:0', txId: 't2', supplier: 'Paper Shop', photoIds: ['p3'] })];
    expect(photoFileNames(lines)).toEqual([
      { photoId: 'p1', name: '01 - Corner Grocer.jpg' }, { photoId: 'p2', name: '01 - Corner Grocer (2).jpg' }, { photoId: 'p3', name: '03 - Paper Shop.jpg' },
    ]);
  });
  test('a supplier with nothing usable is a Receipt; accents stay; 100 rows pad to three digits', () => {
    expect(photoFileNames([rl({ supplier: '☕' })])[0]!.name).toBe('01 - Receipt.jpg');
    expect(photoFileNames([rl({ supplier: 'Café Été' })])[0]!.name).toBe('01 - Café Été.jpg');
    expect(photoFileNames([rl({ supplier: 'A&B Hardware (East), Inc.' })])[0]!.name).toBe('01 - AB Hardware East Inc.jpg');
    const many = Array.from({ length: 100 }, (_, i) => rl({ key: `t${i}:0`, photoIds: [`p${i}`] }));
    expect(photoFileNames(many)[0]!.name).toBe('001 - Corner Grocer.jpg');
  });
  test('safeFileName drops what Windows refuses and trailing dots or spaces', () => {
    expect(safeFileName('a/b:c*?"<>|. ')).toBe('abc');
  });
});
