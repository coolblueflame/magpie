import { describe, expect, test } from 'vitest';
import { fetchCadPrices } from './coingecko';

const answer = (status: number, body: unknown): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe('coingecko', () => {
  test('one request carrying sorted, distinct coin ids and the currency, nothing else', async () => {
    const urls: string[] = [];
    const f = (async (url: string) => { urls.push(url); return new Response(JSON.stringify({ bitcoin: { cad: 68646 }, litecoin: { cad: 57.71 } })); }) as typeof fetch;
    const prices = await fetchCadPrices(['litecoin', 'bitcoin', 'litecoin'], f);
    expect(urls).toEqual(['https://api.coingecko.com/api/v3/simple/price?ids=bitcoin%2Clitecoin&vs_currencies=cad']);
    expect([...prices]).toEqual([['bitcoin', 68646], ['litecoin', 57.71]]);
  });

  test('no ids, no request', async () => {
    let called = false;
    const f = (async () => { called = true; return new Response('{}'); }) as typeof fetch;
    expect((await fetchCadPrices([], f)).size).toBe(0);
    expect(called).toBe(false);
  });

  test('entries without a numeric CAD price are left out', async () => {
    const prices = await fetchCadPrices(['a', 'b', 'c'], answer(200, { a: { cad: 1.5 }, b: { usd: 2 }, c: 'x' }));
    expect([...prices]).toEqual([['a', 1.5]]);
  });

  test('failures come back in plain words', async () => {
    const offline = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    await expect(fetchCadPrices(['bitcoin'], offline)).rejects.toThrow('Could not reach CoinGecko.');
    await expect(fetchCadPrices(['bitcoin'], answer(429, {}))).rejects.toThrow('CoinGecko is busy; try again in a minute.');
    await expect(fetchCadPrices(['bitcoin'], answer(500, {}))).rejects.toThrow('CoinGecko answered 500.');
    await expect(fetchCadPrices(['bitcoin'], answer(200, [1]))).rejects.toThrow('CoinGecko sent an answer Magpie could not read.');
    const notJson = (async () => new Response('<html>')) as typeof fetch;
    await expect(fetchCadPrices(['bitcoin'], notJson)).rejects.toThrow('CoinGecko sent an answer Magpie could not read.');
  });
});
