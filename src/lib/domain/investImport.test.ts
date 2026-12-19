import { describe, expect, test } from 'vitest';
import { activityAccounts, activityRows, candidatesFromActivity, isActivityHeader, NO_ACCOUNT, rateOn, usdRange } from './investImport';

const HEADER = ['Transaction Date', 'Settlement Date', 'Action', 'Symbol', 'Description', 'Quantity', 'Price', 'Gross Amount', 'Commission', 'Net Amount', 'Currency', 'Account #', 'Activity Type', 'Account Type'];
type Cells = Partial<Record<(typeof HEADER)[number], string>>;
const row = (c: Cells) => HEADER.map((h) => c[h] ?? '');
const file = (...rows: Cells[]) => [['Activities for the period'], HEADER, ...rows.map(row)];
const RATES = new Map([['2026-11-06', 1.4113]]);

describe('investImport', () => {
  test('the header is found by its columns, below any title rows', () => {
    expect(isActivityHeader(HEADER)).toBe(true);
    expect(isActivityHeader(['Date', 'Amount'])).toBe(false);
    expect(activityRows(file({ Action: 'DEP' }))).toHaveLength(1);
    expect(activityRows([['Date', 'Amount']])).toBeNull();
  });

  test('cash rows book their net amount; the payee is the description, else the action', () => {
    const c = candidatesFromActivity(file(
      { 'Transaction Date': '2026-11-02', Action: 'DEP', Description: 'Contribution', 'Net Amount': '500', Currency: 'CAD', 'Activity Type': 'Deposits' },
      { 'Transaction Date': '2026-11-03', Action: 'FCH', Description: '', 'Net Amount': '-4.95', Currency: 'CAD', 'Activity Type': 'Fees and rebates' },
    ), { batchId: 'b' });
    expect(c.map((x) => [x.date, x.amount, x.descriptor, x.memo])).toEqual([['2026-11-02', 50000, 'Contribution', ''], ['2026-11-03', -495, 'FCH', '']]);
    expect(c[0]!.source).toEqual({ kind: 'csv', batchId: 'b' });
  });

  test('buys and sells book no amount and say what was traded, in US dollars where the row is', () => {
    const c = candidatesFromActivity(file(
      { 'Transaction Date': '2026-11-04', Action: 'Buy', Symbol: 'XYZ', Description: 'XYZ CORP', Quantity: '10', Price: '52.1', 'Net Amount': '-521', Currency: 'CAD', 'Activity Type': 'Trades' },
      { 'Transaction Date': '2026-11-05', Action: 'Sell', Symbol: 'ABC', Description: 'ABC INC', Quantity: '-5', Price: '60', 'Net Amount': '300', Currency: 'USD', 'Activity Type': 'Trades' },
      { 'Transaction Date': '2026-11-05', Action: 'BUY', Symbol: 'QQQ', Quantity: '2', Price: '1.23456', 'Net Amount': '-2.47', Currency: 'CAD' },
    ), { batchId: 'b' });
    expect(c.map((x) => [x.amount, x.memo])).toEqual([[0, 'Bought 10 XYZ at 52.10'], [0, 'Sold 5 ABC at US$60.00'], [0, 'Bought 2 QQQ at 1.2346']]);
  });

  test('a US-dollar cash row is converted at the date\'s rate (a weekend takes Friday\'s), the US amount kept in the note', () => {
    const c = candidatesFromActivity(file(
      { 'Transaction Date': '2026-11-08', Action: 'DIV', Symbol: 'ABC', Description: 'ABC INC DIVIDEND', Quantity: '0', 'Net Amount': '12.34', Currency: 'USD', 'Activity Type': 'Dividends' },
    ), { batchId: 'b', rates: RATES });
    expect(c.map((x) => [x.amount, x.memo])).toEqual([[1742, 'US$12.34 at 1.4113']]);
    expect(() => candidatesFromActivity(file({ 'Transaction Date': '2026-11-08', Action: 'DIV', 'Net Amount': '1', Currency: 'USD' }), { batchId: 'b' }))
      .toThrow('Row 3: no Bank of Canada rate for 2026-11-08.');
  });

  test('dates read as day counts or as text', () => {
    const c = candidatesFromActivity(file(
      { 'Transaction Date': '46328', Action: 'DEP', 'Net Amount': '1', Currency: 'CAD' },
      { 'Transaction Date': '2026-11-02 12:00:00 AM', Action: 'DEP', 'Net Amount': '1', Currency: 'CAD' },
    ), { batchId: 'b' });
    expect(c.map((x) => x.date)).toEqual(['2026-11-02', '2026-11-02']);
    expect(() => candidatesFromActivity(file({ 'Transaction Date': 'soon', Action: 'DEP', 'Net Amount': '1' }), { batchId: 'b' })).toThrow('Row 3: cannot read the date "soon".');
    expect(() => candidatesFromActivity(file({ 'Transaction Date': '2026-11-02', Action: 'DEP', 'Net Amount': 'lots' }), { batchId: 'b' })).toThrow('Row 3: cannot read the net amount "lots".');
  });

  test('ids are stable across imports and two identical rows stay two', () => {
    const r = { 'Transaction Date': '2026-11-02', Action: 'DEP', 'Net Amount': '1', Currency: 'CAD' };
    const a = candidatesFromActivity(file(r, r), { batchId: 'a' }).map((x) => x.externalId);
    const b = candidatesFromActivity(file(r, r), { batchId: 'b' }).map((x) => x.externalId);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(2);
    expect(a[0]).toMatch(/^inv:/);
  });

  test('a file of several accounts lists them, and one is imported at a time', () => {
    const f = file(
      { 'Transaction Date': '2026-11-02', Action: 'DEP', 'Net Amount': '1', Currency: 'CAD', 'Account #': '111' },
      { 'Transaction Date': '2026-11-03', Action: 'DEP', 'Net Amount': '2', Currency: 'USD', 'Account #': '222' },
    );
    expect(activityAccounts(f)).toEqual(['111', '222']);
    expect(candidatesFromActivity(f, { batchId: 'b', accountNo: '111' }).map((x) => x.amount)).toEqual([100]);
    expect(usdRange(f, '111')).toBeNull();
    expect(usdRange(f, '222')).toEqual({ start: '2026-10-24', end: '2026-11-03' });
  });

  test('usdRange counts only US-dollar cash rows: a US trade needs no rate', () => {
    expect(usdRange(file({ 'Transaction Date': '2026-11-05', Action: 'Sell', Symbol: 'ABC', Quantity: '-5', Price: '60', 'Net Amount': '300', Currency: 'USD', 'Activity Type': 'Trades' }))).toBeNull();
  });
  test('rateOn takes the date\'s rate, or the latest before it (a weekend takes Friday\'s); none before is null', () => {
    const rates = new Map([['2026-11-05', 1.3989], ['2026-11-06', 1.4113], ['2026-11-09', 1.4]]);
    expect(rateOn(rates, '2026-11-06')).toBe(1.4113);
    expect(rateOn(rates, '2026-11-08')).toBe(1.4113);
    expect(rateOn(rates, '2026-11-04')).toBeNull();
  });

  test('a row keeps its id when the broker adds or moves columns, or stores a date or number differently', () => {
    const one = candidatesFromActivity(file({ 'Transaction Date': '2026-11-02', Action: 'DEP', 'Net Amount': '500', Currency: 'CAD', Description: 'IN' }), { batchId: 'b' })[0]!.externalId;
    const moved = [['Currency', 'Net Amount', 'Extra', 'Action', 'Transaction Date', 'Description'], ['CAD', '500.00', 'new', 'DEP', '46328', 'IN']];
    expect(candidatesFromActivity(moved, { batchId: 'b' })[0]!.externalId).toBe(one);
  });

  test('YYYYMMDD and ISO dates with a time read as dates, not as day counts; a 1904 workbook counts from 1904', () => {
    const at = (d: string, date1904 = false) => candidatesFromActivity(file({ 'Transaction Date': d, Action: 'DEP', 'Net Amount': '1', Currency: 'CAD' }), { batchId: 'b', date1904 })[0]!.date;
    expect(at('20261102')).toBe('2026-11-02');
    expect(at('2026-11-02T00:00:00')).toBe('2026-11-02');
    expect(at('44866', true)).toBe('2026-11-02');
    expect(() => at('9999999')).toThrow('Row 3: cannot read the date "9999999".');
  });

  test('rows with no Account # in a file with one are their own choice, never dropped', () => {
    const f = file(
      { 'Transaction Date': '2026-11-02', Action: 'DEP', 'Net Amount': '1', Currency: 'CAD', 'Account #': '111' },
      { 'Transaction Date': '2026-11-03', Action: 'DEP', 'Net Amount': '2', Currency: 'CAD' },
    );
    expect(activityAccounts(f)).toEqual(['111', NO_ACCOUNT]);
    expect(candidatesFromActivity(f, { batchId: 'b', accountNo: NO_ACCOUNT }).map((x) => x.amount)).toEqual([200]);
    expect(activityAccounts(file({ 'Transaction Date': '2026-11-03', Action: 'DEP', 'Net Amount': '2' }))).toEqual([]);
  });

  test('a fractional quantity prints without float noise', () => {
    const c = candidatesFromActivity(file({ 'Transaction Date': '2026-11-04', Action: 'Buy', Symbol: 'XYZ', Quantity: String(0.1 + 0.2), Price: '10', 'Net Amount': '-3', Currency: 'CAD', 'Activity Type': 'Trades' }), { batchId: 'b' });
    expect(c[0]!.memo).toBe('Bought 0.3 XYZ at 10.00');
  });

  test('a total or note row (no date, no action) is not activity and is passed over', () => {
    const c = candidatesFromActivity(file(
      { 'Transaction Date': '2026-11-02', Action: 'DEP', 'Net Amount': '5', Currency: 'CAD' },
      { 'Transaction Date': 'Total', 'Net Amount': '5' },
    ), { batchId: 'b' });
    expect(c.map((x) => x.amount)).toEqual([500]);
    expect(() => candidatesFromActivity(file({ 'Transaction Date': 'Total', Action: 'DEP', 'Net Amount': '5' }), { batchId: 'b' })).toThrow('Row 3: cannot read the date "Total".');
  });
});
