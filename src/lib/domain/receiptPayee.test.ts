import { describe, expect, it } from 'vitest';
import { readPayee, receiptHeader, receiptKeys, rememberKeys, type PayeeHint } from './receiptPayee';
import type { OcrLine } from './receiptText';

const lines = (...texts: string[]): OcrLine[] => texts.map((text) => ({ text, confidence: 80 }));
const hint = (id: string, name: string, more: Partial<PayeeHint> = {}): PayeeHint => ({ id, name, aliases: [], learned: [], uses: 1, ...more });
const PAYEES = [
  hint('grocer', 'Corner Grocer'),
  hint('paper', 'Paper Shop', { aliases: ['paper shop #12 springfield'] }),
  hint('bigbox', 'Bigbox', { aliases: ['bigbox wholesale w152'] }),
  hint('card', 'Mastercard'),
];

describe('receiptHeader', () => {
  it('is the lines above the first price', () => {
    expect(receiptHeader(lines('CORNER GROCER', '12 Example Street', 'MILK 4.99', 'TOTAL 4.99'))).toEqual(['CORNER GROCER', '12 Example Street']);
  });

  it('is at most 15 lines when no price is read', () => {
    expect(receiptHeader(lines(...Array.from({ length: 20 }, (_, i) => `line ${i}`)))).toHaveLength(15);
  });

  it('does not take a phone number for a price', () => {
    expect(receiptHeader(lines('PAPER SHOP', 'Tel 306.555.0199', 'PENS 3.50'))).toEqual(['PAPER SHOP', 'Tel 306.555.0199']);
  });
});

describe('readPayee', () => {
  it('is sure of the one payee whose name is printed in the header', () => {
    expect(readPayee(['~~ ee', 'CORNER GROCER', '12 Example Street'], PAYEES)).toMatchObject({ value: 'grocer', sure: true });
  });

  it('matches on a bank descriptor the payee already has', () => {
    expect(readPayee(['PAPER SHOP #12', 'SPRINGFIELD'], [hint('paper', 'The Stationers', { aliases: ['paper shop #12 springfield'] })]))
      .toMatchObject({ value: 'paper', sure: true });
  });

  it('suggests a name glued to stray letters, with a warning saying what was read', () => {
    expect(readPayee(['Wcornergrocer *', 'Trans. Type: PURCHASE'], PAYEES))
      .toMatchObject({ value: 'grocer', sure: false, why: 'read as "Wcornergrocer *"' });
  });

  it('suggests a name one letter off, with a warning', () => {
    expect(readPayee(['C0RNER GROCFR'], PAYEES)).toMatchObject({ value: 'grocer', sure: false });
  });

  it('does not take a smudge for a longer word', () => {
    expect(readPayee(['RE A as HEAT RE'], [hint('h', 'Hearth Cafe')])).toMatchObject({ value: null });
    expect(readPayee(['HEARTH CAFF'], [hint('h', 'Hearth Cafe')])).toMatchObject({ value: 'h', sure: false });
  });

  it('suggests a payee from one long word of its name, with a warning', () => {
    expect(readPayee(["LEOPOLD'S", 'STAVEAN'], [hint('l', "Leopold's Tavern")])).toMatchObject({ value: 'l', sure: false, why: `read as "LEOPOLD'S"` });
  });

  it('never matches on a country or province, which many receipts print', () => {
    expect(readPayee(['Proudly Canadian', 'Ontario CANADA'], [hint('c', 'CANADA'), hint('o', 'Ontario Hydro')])).toMatchObject({ value: null });
  });

  it('names at most three payees it could be', () => {
    const many = ['Grocer One', 'Grocer Two', 'Grocer Three', 'Grocer Four'].map((n, i) => hint(`g${i}`, n));
    expect(readPayee(['GROCER ONE TWO THREE FOUR'], many).why).toBe('could be Grocer Four, Grocer One, Grocer Three or another');
  });

  it('leaves the payee empty when nothing in the header is a known payee', () => {
    expect(readPayee(['NEW PLACE', '1 Unknown Road'], PAYEES)).toMatchObject({ value: null, sure: false });
  });

  it('looks only above the first price, so a store named among the items is not the payee', () => {
    expect(readPayee(receiptHeader(lines('CORNER GROCER', 'MILK 4.99', 'PAPER SHOP GIFT CARD 10.00')), PAYEES)).toMatchObject({ value: 'grocer', sure: true });
    expect(readPayee(receiptHeader(lines('PAPER SHOP', 'MILK 4.99')), PAYEES)).toMatchObject({ value: 'paper', sure: true });
  });

  it('never suggests a payee named only by words every receipt prints', () => {
    expect(readPayee(['MASTERCARD', 'SALE'], PAYEES)).toMatchObject({ value: null });
  });

  it('is unsure when two payees are printed', () => {
    const p = readPayee(['CORNER GROCER', 'inside PAPER SHOP'], PAYEES);
    expect(p).toMatchObject({ sure: false, why: 'could be Corner Grocer or Paper Shop' });
    expect([p.value, ...p.alternatives].sort()).toEqual(['grocer', 'paper']);
  });

  it('does not count one word of a longer descriptor', () => {
    expect(readPayee(['==WHOLESALE'], PAYEES)).toMatchObject({ value: null });
  });

  it('prefers the more used payee when two match equally', () => {
    const two = [hint('a', 'Corner Grocer', { uses: 2 }), hint('b', 'Corner Grocer East', { uses: 9 })];
    expect(readPayee(['C0RNER GROCER EAST'], two)).toMatchObject({ value: 'b' });
  });
});

describe('remembered receipt lines', () => {
  it('keeps the lines with enough words to identify a store', () => {
    expect(receiptKeys(['2 Sr Gar', '==WHOLESALE', 'Toronto #152', '115 Marquis Drive W', 'SALE'])).toEqual(['wholesale', '115 marquis']);
  });

  it('suggests the payee from its address after one receipt, without a warning', () => {
    const header = ['~~ logo ~~', '==WHOLESALE', '115 Marquis Drive W'];
    expect(readPayee(header, PAYEES)).toMatchObject({ value: null });
    const learned = PAYEES.map((p) => (p.id === 'bigbox' ? { ...p, learned: receiptKeys(header) } : p));
    expect(readPayee(['% logo %', '115 MARQUIS DRIVE WEST', 'Springfield'], learned)).toMatchObject({ value: 'bigbox', sure: true });
  });
});

describe('rememberKeys', () => {
  it('adds new keys after the old ones, once each', () => {
    expect(rememberKeys(['a b', 'c d'], ['c d', 'e f'])).toEqual(['a b', 'c d', 'e f']);
  });

  it('keeps the newest when there are too many, counting a key seen again as new', () => {
    expect(rememberKeys(['a b', 'c d', 'e f'], ['a b', 'g h'], 3)).toEqual(['e f', 'a b', 'g h']);
  });
});
