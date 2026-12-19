import { describe, expect, test } from 'vitest';
import { fetchUsdCad, rateOn } from './bankOfCanada';

const answer = (status: number, body: unknown): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe('bankOfCanada', () => {
  test('one request for the date range, sending dates only, read as numbers by date', async () => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ terms: {}, seriesDetail: {}, observations: [{ d: '2026-11-02', FXUSDCAD: { v: '1.3978' } }, { d: '2026-11-03', FXUSDCAD: { v: '1.3994' } }] }));
    }) as typeof fetch;
    const rates = await fetchUsdCad('2026-11-02', '2026-11-06', f);
    expect(urls).toEqual(['https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=2026-11-02&end_date=2026-11-06']);
    expect([...rates]).toEqual([['2026-11-02', 1.3978], ['2026-11-03', 1.3994]]);
  });

  test('observations without a readable value are left out', async () => {
    const rates = await fetchUsdCad('2026-11-02', '2026-11-03', answer(200, { observations: [{ d: '2026-11-02', FXUSDCAD: { v: 'x' } }, { d: '2026-11-03' }, { d: '2026-11-04', FXUSDCAD: { v: '1.4' } }] }));
    expect([...rates]).toEqual([['2026-11-04', 1.4]]);
  });

  test('failures come back in plain words', async () => {
    const offline = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    await expect(fetchUsdCad('2026-11-02', '2026-11-03', offline)).rejects.toThrow('Could not reach the Bank of Canada.');
    await expect(fetchUsdCad('2026-11-02', '2026-11-03', answer(500, {}))).rejects.toThrow('The Bank of Canada answered 500.');
    await expect(fetchUsdCad('2026-11-02', '2026-11-03', answer(200, { nothing: 1 }))).rejects.toThrow('The Bank of Canada sent an answer Magpie could not read.');
  });

  test('rateOn takes the date\'s rate, or the latest before it (a weekend takes Friday\'s); none before is null', () => {
    const rates = new Map([['2026-11-05', 1.3989], ['2026-11-06', 1.4113], ['2026-11-09', 1.4]]);
    expect(rateOn(rates, '2026-11-06')).toBe(1.4113);
    expect(rateOn(rates, '2026-11-08')).toBe(1.4113);
    expect(rateOn(rates, '2026-11-04')).toBeNull();
  });
});
