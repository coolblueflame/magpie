import { describe, expect, it } from 'vitest';
import { mergeReads, readReceipt, type OcrLine, type ReceiptRead } from './receiptText';

const TODAY = '2026-12-13';
const lines = (...texts: string[]): OcrLine[] => texts.map((text) => ({ text, confidence: 80 }));
const read = (texts: string[], cards = ['4321']) => readReceipt(lines(...texts), cards, TODAY);

describe('card ending', () => {
  it('reads a masked card number that is one of the cards', () => {
    expect(read(['CARD: ************4321']).card).toMatchObject({ value: '4321', sure: true });
  });

  it('reads the mask whatever OCR made of the asterisks', () => {
    expect(read(['ACCOUNT#: =xxxxaxxxxxx4321 $12.00']).card).toMatchObject({ value: '4321', sure: true });
    expect(read(['RRkkRkkkxk%%k4321 P']).card).toMatchObject({ value: '4321', sure: true });
  });

  it('joins a mask OCR split with spaces on a card line', () => {
    expect(read(['Account #: KKK KAKHAKKA KOT 21'], ['0121']).card).toMatchObject({ value: '0121', sure: true });
  });

  it('ignores merchant and terminal numbers', () => {
    expect(read(['MERCHANT # xxxxxxxx5990', 'TERMINAL # xxxx8325']).card).toMatchObject({ value: null, sure: false, why: 'no card number found' });
  });

  it('offers a stored card one digit away, unsure', () => {
    expect(read(['CARD: ************4322']).card).toMatchObject({ value: '4321', sure: false, why: 'close to your card 4321' });
  });

  it('reads a brand followed by four digits', () => {
    expect(read(['Visa 4321']).card).toMatchObject({ value: '4321', sure: true });
  });

  it('is unsure of a card that is not one of the cards', () => {
    expect(read(['Visa 9999']).card).toMatchObject({ value: '9999', sure: false, why: 'not one of your cards' });
    expect(read(['CARD: XXXXXXXXXXXX9999']).card).toMatchObject({ value: '9999', sure: false, why: 'not one of your cards' });
  });

  it('needs a mask to look like one', () => {
    expect(read(['Store: 03 - Cowtown 3366']).card.value).toBeNull();
  });
});

describe('date', () => {
  it('reads a year-first date as sure', () => {
    expect(read(['AUTH #: 5317 2026/08/05 10:43:50']).date).toMatchObject({ value: '2026-08-05', sure: true });
  });

  it('is unsure of a date that reads either way round', () => {
    const d = read(['07/11/2026 4:12 PM']).date;
    expect(d.sure).toBe(false);
    expect([d.value, ...d.alternatives].sort()).toEqual(['2026-07-11', '2026-11-07']);
    expect(d.why).toBe('could be 2026-07-11 or 2026-11-07');
  });

  it('says the print was unclear when a pieced-together date has no rival', () => {
    expect(read(['DATE 2026-0806 12:01']).date).toMatchObject({ value: '2026-08-06', sure: false, why: 'part of the date was unclear' });
  });

  it('puts month first ahead of day first, as Canadian card terminals print it', () => {
    expect(read(['11/07/2026']).date).toMatchObject({ value: '2026-11-07', sure: false, alternatives: ['2026-07-11'] });
  });

  it('settles a two-way date that another line prints plainly', () => {
    expect(read(['08/04/2026 2:46 PM', 'Date: 2026/08/04']).date).toMatchObject({ value: '2026-08-04', sure: true });
  });

  it('skips return-by dates and promotion ranges', () => {
    const d = read(['Return By: 10/03/2026', '8/17/2026 - 8/26/2026', 'DATE/TIME: 2026/08/05']).date;
    expect(d).toMatchObject({ value: '2026-08-05', sure: true });
  });

  it('reads a month name with one wrong letter, unsure', () => {
    expect(read(['lug 06,2026 09:36:05']).date).toMatchObject({ value: '2026-08-06', sure: false });
  });

  it('reads a month name', () => {
    expect(read(['Oct 22,2026 16:36:07']).date).toMatchObject({ value: '2026-10-22', sure: true });
  });

  it('is unsure when another date on the receipt was misread', () => {
    const d = read(['13:31:43 Thu., Sept. 10 2028', 'DATE/TIME: 26/09/10 13:31:31']).date;
    expect(d).toMatchObject({ value: '2026-09-10', sure: false, why: 'a date on it was misread' });
  });

  it('ignores dates in the future or years old', () => {
    expect(read(['2027/01/05']).date).toMatchObject({ value: null, why: 'a date on it was misread' });
    expect(read(['nothing here']).date).toMatchObject({ value: null, why: 'no date found' });
  });
});

describe('amount', () => {
  it('is sure when a tender line and a total line agree', () => {
    expect(read(['AMOUNT: $42.10', 'TOTAL $42.10']).amount).toMatchObject({ value: 4210, sure: true });
  });

  it('is unsure of an amount seen once', () => {
    expect(read(['Total $33.29']).amount).toMatchObject({ value: 3329, sure: false, why: 'seen once' });
  });

  it('takes nothing from a value whose decimal point was lost', () => {
    expect(read(['Amount $398']).amount).toMatchObject({ value: null, why: 'no total found' });
  });

  it('ignores subtotal, tax, item counts and return amounts', () => {
    const a = read(['SUBTOTAL 106.87', 'TOTAL TAX 15.90', 'Return Amount $0.90', 'AMOUNT: $122.77', 'Mastercard 122.77']).amount;
    expect(a).toMatchObject({ value: 12277, sure: true });
  });

  it('takes the card charge when a tip was added', () => {
    const a = read(['TOTAL $20.69', 'Total due $20.86', 'MASTERCARD $22.36', 'TIP $1.50', 'PURCHASE AMOUNT : $20.86', 'TIP :$1.50 TOTAL: $22.36']).amount;
    expect(a).toMatchObject({ value: 2236, sure: true });
  });

  it('reads a comma as the decimal point', () => {
    expect(read(['Total CAD$ 295,40', 'AMOUNT $295.40']).amount).toMatchObject({ value: 29540, sure: true });
  });
});

describe('two subtotals', () => {
  it('flags two subtotal lines and leaves the amount unsure', () => {
    const r = read(['SUBTOTAL 224.80', 'TOTAL 224.80', 'SUBTOTAL 894.14', 'AMOUNT: $934.93', 'MasterCard 934.93']);
    expect(r.twoTotals).toBe(true);
    expect(r.amount).toMatchObject({ value: 93493, sure: false, why: 'two subtotals' });
  });

  it('flags a pre-scanned section', () => {
    expect(read(['**START OF PRE-SCANNED ITEMS**', 'AMOUNT: $10.00']).twoTotals).toBe(true);
  });

  it('does not flag one subtotal', () => {
    expect(read(['SUBTOTAL 10.00', 'TOTAL 10.50', 'VISA 10.50']).twoTotals).toBe(false);
  });
});

describe('mergeReads', () => {
  const sure = read(['CARD: ************4321', 'DATE 2026/08/05', 'AMOUNT: $42.10', 'TOTAL $42.10']);
  const empty = read(['smudge']);

  it('keeps the surer of readings that agree, and fills from a reading that found more', () => {
    const m = mergeReads([empty, sure]);
    expect(m.card).toMatchObject({ value: '4321', sure: true });
    expect(m.amount).toMatchObject({ value: 4210, sure: true });
  });

  it('leaves a field unsure when readings disagree, offering the other value', () => {
    const other: ReceiptRead = { ...sure, amount: { value: 4170, sure: true, why: 'read', alternatives: [] } };
    expect(mergeReads([sure, other]).amount).toMatchObject({ value: 4210, sure: false, why: 'the two readings disagree', alternatives: [4170] });
  });

  it('carries the two-subtotal flag from any reading', () => {
    expect(mergeReads([sure, { ...empty, twoTotals: true }]).twoTotals).toBe(true);
  });
});
