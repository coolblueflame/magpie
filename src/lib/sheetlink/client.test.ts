import { afterEach, describe, expect, test, vi } from 'vitest';
import { SheetLinkClient } from './client';

const URL_ = 'https://script.google.com/macros/s/DEPLOYMENT123/exec';

/** A fetch answer with the fields the client reads; `redirected` and `url` are what a browser reports after following redirects. */
function answer(body: unknown, opts: { redirected?: boolean; url?: string; status?: number } = {}) {
  return { ok: (opts.status ?? 200) < 400, status: opts.status ?? 200, redirected: opts.redirected ?? false, url: opts.url ?? URL_, json: async () => body } as unknown as Response;
}

afterEach(() => vi.unstubAllGlobals());

describe('SheetLinkClient', () => {
  test('a "use POST" answer says which call it was and where Google answered it, with the deployment id hidden', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer({ ok: false, error: 'use POST' }, { redirected: true, url: 'https://script.google.com/macros/u/1/s/DEPLOYMENT123/exec?x=1' })));
    const res = await new SheetLinkClient({ url: URL_, secret: 's' }).send({ op: 'apply', changes: [] });
    expect(res.ok).toBe(false);
    const error = res.ok ? '' : res.error;
    expect(error).toContain('apply');
    expect(error).toContain('script.google.com/macros/u/1/s/…/exec');
    expect(error).toContain('after a redirect');
    expect(error).not.toContain('DEPLOYMENT123');
    expect(error).not.toContain('x=1');
  });

  test('a "use POST" answer with no redirect says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer({ ok: false, error: 'use POST' })));
    const res = await new SheetLinkClient({ url: URL_, secret: 's' }).send({ op: 'read', years: ['2026'] });
    const error = res.ok ? '' : res.error;
    expect(error).toContain('read');
    expect(error).toContain('with no redirect');
  });

  test('any other answer passes through unchanged', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer({ ok: false, error: 'busy' }, { redirected: true })));
    expect(await new SheetLinkClient({ url: URL_, secret: 's' }).send({ op: 'read', years: ['2026'] })).toEqual({ ok: false, error: 'busy' });
  });
});
