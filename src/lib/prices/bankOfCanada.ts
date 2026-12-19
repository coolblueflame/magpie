/**
 * USD/CAD daily rates from the Bank of Canada's Valet API. The request carries a date range
 * only: no key, no account, nothing about the owner. Valet declares no authentication and
 * answers with `Access-Control-Allow-Origin: *`, so a static page can call it directly. Its
 * terms ask that the Bank be credited as the source. Rates exist for business days only.
 */
import type { IsoDate } from '../domain/types';

export const VALET_USDCAD_URL = 'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json';

/**
 * Every published USD/CAD rate (Canadian dollars per US dollar) from `start` to `end`.
 * @param fetchImpl The fetch to use; tests pass a fake.
 * @returns Each business day's rate by date. A day without a readable value is absent.
 * @throws Error with a plain-words message when the Bank cannot be reached or answers badly.
 */
export async function fetchUsdCad(start: IsoDate, end: IsoDate, fetchImpl: typeof fetch = fetch): Promise<Map<IsoDate, number>> {
  const url = `${VALET_USDCAD_URL}?${new URLSearchParams({ start_date: start, end_date: end })}`;
  let res: Response;
  try { res = await fetchImpl(url); } catch { throw new Error('Could not reach the Bank of Canada.'); }
  if (!res.ok) throw new Error(`The Bank of Canada answered ${res.status}.`);
  let body: unknown;
  try { body = await res.json(); } catch { body = null; }
  const observations = body && typeof body === 'object' ? (body as { observations?: unknown }).observations : undefined;
  if (!Array.isArray(observations)) throw new Error('The Bank of Canada sent an answer Magpie could not read.');
  const rates = new Map<IsoDate, number>();
  for (const o of observations as { d?: unknown; FXUSDCAD?: { v?: unknown } }[]) {
    const rate = Number(o?.FXUSDCAD?.v);
    if (typeof o?.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.d) && typeof o.FXUSDCAD?.v === 'string' && Number.isFinite(rate) && rate > 0) rates.set(o.d, rate);
  }
  return rates;
}

/**
 * The rate for `date`: that day's, or the latest published before it (a weekend or holiday
 * takes the last business day's).
 * @returns null when no rate in `rates` is on or before `date`.
 */
export function rateOn(rates: Map<IsoDate, number>, date: IsoDate): number | null {
  let best: IsoDate | null = null;
  for (const d of rates.keys()) if (d <= date && (best === null || d > best)) best = d;
  return best === null ? null : rates.get(best)!;
}
