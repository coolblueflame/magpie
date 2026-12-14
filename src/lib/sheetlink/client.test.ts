import { afterEach, describe, expect, test, vi } from 'vitest';
import { SheetLinkClient } from './client';

const URL_ = 'https://script.google.com/macros/s/DEPLOYMENT123/exec';

/** A fetch answer with the fields the client reads; `redirected` and `url` are what a browser reports after following redirects. */
function answer(body: unknown, opts: { redirected?: boolean; url?: string; status?: number } = {}) {
  return { ok: (opts.status ?? 200) < 400, status: opts.status ?? 200, redirected: opts.redirected ?? false, url: opts.url ?? URL_, json: async () => body } as unknown as Response;
}

afterEach(() => vi.unstubAllGlobals());

describe('SheetLinkClient', () => {
  const lost = () => answer({ ok: false, error: 'use POST' }, { redirected: true, url: 'https://script.google.com/macros/u/1/s/DEPLOYMENT123/exec?x=1' });
  const tabs = { ok: true, version: 2, tabs: [], skipped: [] };

  test('a read whose answer Google lost is sent once more, and the second answer is used', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(lost()).mockResolvedValueOnce(answer(tabs));
    vi.stubGlobal('fetch', fetch);
    expect(await new SheetLinkClient({ url: URL_, secret: 's' }).send({ op: 'read', years: ['2026'] })).toEqual(tabs);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('a read lost twice says which call it was and where Google answered it, with the deployment id hidden', async () => {
    const fetch = vi.fn(async () => lost());
    vi.stubGlobal('fetch', fetch);
    const res = await new SheetLinkClient({ url: URL_, secret: 's' }).send({ op: 'read', years: ['2026'] });
    expect(fetch).toHaveBeenCalledTimes(2);
    const error = res.ok ? '' : res.error;
    expect(error).toContain('read');
    expect(error).toContain('tried twice');
    expect(error).toContain('script.google.com/macros/u/1/s/…/exec');
    expect(error).toContain('after a redirect');
    expect(error).not.toContain('DEPLOYMENT123');
    expect(error).not.toContain('x=1');
  });

  test('a write whose answer Google lost is not sent again: it may have gone through', async () => {
    const fetch = vi.fn(async () => lost());
    vi.stubGlobal('fetch', fetch);
    const res = await new SheetLinkClient({ url: URL_, secret: 's' }).send({ op: 'apply', changes: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
    const error = res.ok ? '' : res.error;
    expect(error).toContain('may have gone through');
    expect(error).toContain('next sync');
    expect(error).not.toContain('DEPLOYMENT123');
  });

  test('a "use POST" answer with no redirect says so, and is not sent again', async () => {
    const fetch = vi.fn(async () => answer({ ok: false, error: 'use POST' }));
    vi.stubGlobal('fetch', fetch);
    const res = await new SheetLinkClient({ url: URL_, secret: 's' }).send({ op: 'read', years: ['2026'] });
    expect(fetch).toHaveBeenCalledTimes(1);
    const error = res.ok ? '' : res.error;
    expect(error).toContain('read');
    expect(error).toContain('with no redirect');
  });

  test('any other answer passes through unchanged', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer({ ok: false, error: 'busy' }, { redirected: true })));
    expect(await new SheetLinkClient({ url: URL_, secret: 's' }).send({ op: 'read', years: ['2026'] })).toEqual({ ok: false, error: 'busy' });
  });
});
