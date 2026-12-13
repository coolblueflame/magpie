import { describe, expect, it, test } from 'vitest';
import { formatCents, formatMoney, parseCents, roundHalfAway, sumCents, sumOf } from './money';

describe('formatCents', () => {
  test('groups thousands and always shows two decimals', () => {
    expect(formatCents(0)).toBe('0.00');
    expect(formatCents(5)).toBe('0.05');
    expect(formatCents(123456)).toBe('1,234.56');
    expect(formatCents(-123456)).toBe('-1,234.56');
    expect(formatCents(-5)).toBe('-0.05');
  });
});

describe('roundHalfAway', () => {
  test('halves go away from zero, unlike Math.round', () => {
    expect(roundHalfAway(-500.5)).toBe(-501);
    expect(roundHalfAway(500.5)).toBe(501);
    expect(roundHalfAway(-500.4)).toBe(-500);
    expect(roundHalfAway(0)).toBe(0);
  });
});

describe('formatMoney', () => {
  test('puts the sign before the symbol', () => {
    expect(formatMoney(60655)).toBe('$606.55');
    expect(formatMoney(-4200)).toBe('-$42.00');
  });
});

describe('parseCents', () => {
  test('accepts the shapes people type and files contain', () => {
    expect(parseCents('1,234.56')).toBe(123456);
    expect(parseCents('$1,234.56')).toBe(123456);
    expect(parseCents('-12')).toBe(-1200);
    expect(parseCents('-$12.5')).toBe(-1250);
    expect(parseCents('(12.34)')).toBe(-1234);
    expect(parseCents(' 0.05 ')).toBe(5);
    expect(parseCents('.5')).toBe(50);
  });
  test('rejects what it cannot represent exactly', () => {
    expect(parseCents('')).toBeNull();
    expect(parseCents('abc')).toBeNull();
    expect(parseCents('12.345')).toBeNull();
    expect(parseCents('1.2.3')).toBeNull();
  });
  test('never goes through floating point', () => {
    expect(parseCents('0.29')).toBe(29);
    expect(parseCents('1000000.01')).toBe(100000001);
  });
});

describe('sumCents', () => {
  it('works out a sum typed into an amount', () => {
    expect(sumCents('500 - 200')).toBe(30000);
    expect(sumCents('$1,234.56-34.56')).toBe(120000);
    expect(sumCents('3 * 4.99 + 1')).toBe(1597);
    expect(sumCents('(10 + 20) / 4')).toBe(750);
    expect(sumCents('10 / 3')).toBe(333);
  });

  it('is null for a plain amount, so Enter still saves it', () => {
    expect(sumCents('42.10')).toBeNull();
    expect(sumCents('-42.10')).toBeNull();
    expect(sumCents('(42.10)')).toBeNull();
    expect(sumCents('')).toBeNull();
  });

  it('is null for something that is not a sum', () => {
    expect(sumCents('500 -')).toBeNull();
    expect(sumCents('5 / 0')).toBeNull();
    expect(sumCents('abc + 1')).toBeNull();
    expect(sumCents('(1 + 2')).toBeNull();
  });
});

describe('sumOf', () => {
  it('works out a sum of plain numbers, for percents and rates', () => {
    expect(sumOf('100 / 3')).toBeCloseTo(33.3333, 4);
    expect(sumOf('60 - 12.5')).toBe(47.5);
    expect(sumOf('12')).toBeNull();
  });
});
