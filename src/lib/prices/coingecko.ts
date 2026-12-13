/**
 * CAD prices from CoinGecko's keyless public API. The request carries coin ids and the
 * currency only: no key, no account, nothing about the owner. The endpoint answers with
 * `access-control-allow-origin: *`, so a static page can call it directly. Its keyless tier
 * is rate limited (roughly 5 calls a minute) and requires attribution beside the data.
 */

export const COINGECKO_PRICE_URL = 'https://api.coingecko.com/api/v3/simple/price';

/**
 * One request for every coin's CAD price.
 * @param coinIds CoinGecko ids; duplicates are dropped and the rest sorted, so the URL is stable.
 * @param fetchImpl The fetch to use; tests pass a fake.
 * @returns Each id with a numeric CAD price. An id CoinGecko does not know is simply absent.
 * @throws Error with a plain-words message when CoinGecko cannot be reached or answers badly.
 */
export async function fetchCadPrices(coinIds: string[], fetchImpl: typeof fetch = fetch): Promise<Map<string, number>> {
  const ids = [...new Set(coinIds)].sort();
  const prices = new Map<string, number>();
  if (!ids.length) return prices;
  const url = `${COINGECKO_PRICE_URL}?${new URLSearchParams({ ids: ids.join(','), vs_currencies: 'cad' })}`;
  let res: Response;
  try { res = await fetchImpl(url); } catch { throw new Error('Could not reach CoinGecko.'); }
  if (res.status === 429) throw new Error('CoinGecko is busy; try again in a minute.');
  if (!res.ok) throw new Error(`CoinGecko answered ${res.status}.`);
  let body: unknown;
  try { body = await res.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('CoinGecko sent an answer Magpie could not read.');
  for (const [id, entry] of Object.entries(body as Record<string, unknown>)) {
    const cad = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).cad : undefined;
    if (typeof cad === 'number') prices.set(id, cad);
  }
  return prices;
}
