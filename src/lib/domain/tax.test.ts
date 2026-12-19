import { describe, expect, test } from 'vitest';
import { sharedLines } from './shares';
import { carryTax, shareReceiptTax, subtotalOf, taxProblem } from './tax';
import type { Line } from './types';

describe('carryTax', () => {
  test('keeps a one-line tax when the amount is unchanged, even with a new category', () => {
    const before: Line[] = [{ amount: -6255, memo: '', categoryId: 'c', tax: { gst: 245, pst: 294 } }];
    const after = carryTax(before, [{ amount: -6255, memo: '', categoryId: 'd' }]);
    expect(after[0]!.tax).toEqual({ gst: 245, pst: 294 });
  });
  test('scales by the new amount over the old', () => {
    const before: Line[] = [{ amount: -10000, memo: '', categoryId: 'c', tax: { gst: 500, pst: 700 } }];
    const after = carryTax(before, sharedLines(-10000, 10000, 40, 'c', 'acc_p'));
    expect(after[0]).toMatchObject({ amount: -6000, tax: { gst: 300, pst: 420 } });
    expect(after[1]!.tax).toBeUndefined();
  });
  test('rounds a scaled tax to the cent', () => {
    const before: Line[] = [{ amount: -1000, memo: '', categoryId: 'c', tax: { gst: 50, pst: 0 } }];
    expect(carryTax(before, [{ amount: -333, memo: '', categoryId: 'c' }])[0]!.tax).toEqual({ gst: 17, pst: 0 });
  });
  test('matches split lines by category', () => {
    const before: Line[] = [
      { amount: -800, memo: '', categoryId: 'c1', tax: { gst: 40, pst: 48 } },
      { amount: -400, memo: '', categoryId: 'c2', tax: { gst: 20, pst: 0 } },
    ];
    const after = carryTax(before, [{ amount: -400, memo: '', categoryId: 'c2' }, { amount: -800, memo: '', categoryId: 'c1' }]);
    expect(after.map((l) => l.tax)).toEqual([{ gst: 20, pst: 0 }, { gst: 40, pst: 48 }]);
  });
  test('drops a tax with no matching line', () => {
    const before: Line[] = [
      { amount: -800, memo: '', categoryId: 'c1', tax: { gst: 40, pst: 48 } },
      { amount: -400, memo: '', categoryId: 'c2' },
    ];
    const after = carryTax(before, [{ amount: -1000, memo: '', categoryId: 'c3' }, { amount: -200, memo: '', transferAccountId: 'acc_p' }]);
    expect(after.every((l) => l.tax === undefined)).toBe(true);
  });
  test('leaves a line that already has tax alone', () => {
    const before: Line[] = [{ amount: -1000, memo: '', categoryId: 'c', tax: { gst: 50, pst: 70 } }];
    expect(carryTax(before, [{ amount: -1000, memo: '', categoryId: 'c', tax: { gst: 1, pst: 2 } }])[0]!.tax).toEqual({ gst: 1, pst: 2 });
  });
  test('changes nothing when no line before had tax', () => {
    const after: Line[] = [{ amount: -1000, memo: '', categoryId: 'c' }];
    expect(carryTax([{ amount: -1000, memo: '', categoryId: 'c' }], after)).toEqual(after);
  });
});

describe('shareReceiptTax', () => {
  test('a lone line\'s tax is the receipt\'s: the share takes it over the receipt\'s total, not what the row paid', () => {
    const before: Line[] = [{ amount: -4000, memo: '', categoryId: 'c', tax: { gst: 500, pst: 0 } }];
    const after: Line[] = [{ amount: -6500, memo: '', categoryId: 'c' }, { amount: 2500, memo: '', transferAccountId: 'p' }];
    expect(shareReceiptTax(before, after, 10000)[0]!.tax).toEqual({ gst: 325, pst: 0 });
    expect(shareReceiptTax(before, after, 10000)[1]!.tax).toBeUndefined();
  });
  test('a row already split carries its lines\' tax as carryTax does', () => {
    const before: Line[] = [{ amount: -6000, memo: '', categoryId: 'c', tax: { gst: 300, pst: 0 } }, { amount: -4000, memo: '', transferAccountId: 'p' }];
    const after: Line[] = [{ amount: -5000, memo: '', categoryId: 'c' }, { amount: -5000, memo: '', transferAccountId: 'p' }];
    expect(shareReceiptTax(before, after, 10000)).toEqual(carryTax(before, after));
  });
});

describe('taxProblem', () => {
  test('a negative tax', () => expect(taxProblem({ gst: -1, pst: 0 }, -6000)).toBe("Tax can't be negative."));
  test('more than the amount, either sign', () => {
    expect(taxProblem({ gst: 5000, pst: 2000 }, -6000)).toBe('GST and PST add up to more than the amount.');
    expect(taxProblem({ gst: 5000, pst: 2000 }, 6000)).toBe('GST and PST add up to more than the amount.');
  });
  test('zero or none is fine', () => {
    expect(taxProblem({ gst: 0, pst: 0 }, -6000)).toBeNull();
    expect(taxProblem(undefined, -6000)).toBeNull();
    expect(taxProblem({ gst: 3000, pst: 3000 }, -6000)).toBeNull();
  });
});

describe('subtotalOf', () => {
  test('total less both taxes, signed as the total', () => {
    expect(subtotalOf(6255, { gst: 245, pst: 294 })).toBe(5716);
    expect(subtotalOf(-1000, { gst: 50, pst: 60 })).toBe(-890);
    expect(subtotalOf(500, undefined)).toBe(500);
  });
});
