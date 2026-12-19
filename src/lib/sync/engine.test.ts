import { describe, expect, test, vi } from 'vitest';
import { SyncEngine, type ClientLike, type FileCache } from './engine';
import { AuthError, ConflictError, GithubClient, RateLimitError, type RemoteFile, type RemoteFileEntry } from './githubClient';
import { fromFiles, SCHEMA_VERSION } from './files';
import { FakePhotoFiles, fullSnapshot } from './fixtures';
import type { Snapshot } from '../storage/repo';

/** In-memory Contents API: listing, get, put with optimistic shas, optional one-shot conflicts. */
class FakeClient implements ClientLike {
  files = new Map<string, { json: unknown; sha: string }>();
  puts: string[] = [];
  gets: string[] = [];
  conflictOnce = new Set<string>();
  private n = 0;
  photos = new FakePhotoFiles();
  async listFiles(): Promise<RemoteFileEntry[]> { return [...[...this.files].map(([path, f]) => ({ path, sha: f.sha })), ...this.photos.dirEntries()]; }
  listTree(sha: string) { return this.photos.listTree(sha); }
  putBytes(path: string, data: Uint8Array) { return this.photos.putBytes(path, data); }
  getBytes(path: string) { return this.photos.getBytes(path); }
  deleteFile(path: string, sha: string) { return this.photos.deleteFile(path, sha); }
  async getFile(path: string): Promise<RemoteFile | null> { this.gets.push(path); const f = this.files.get(path); return f ? { json: JSON.parse(JSON.stringify(f.json)), sha: f.sha } : null; }
  async putFile(path: string, json: unknown, sha?: string): Promise<string> {
    if (this.conflictOnce.delete(path)) throw new ConflictError(`conflict ${path}`);
    const existing = this.files.get(path);
    if (existing && existing.sha !== sha) throw new ConflictError(`stale sha ${path}`);
    const next = `sha${++this.n}`;
    this.files.set(path, { json: JSON.parse(JSON.stringify(json)), sha: next });
    this.puts.push(path);
    return next;
  }
}

function harness(local: Snapshot, client = new FakeClient(), here = new Map<string, Uint8Array>(), clock = { t: new Date('2026-09-05T12:00:00Z').getTime() }) {
  const state = { local };
  let cache: FileCache | null = null;
  const saved: Snapshot[] = [];
  const slept: number[] = [];
  const engine = new SyncEngine({
    client,
    loadLocal: async () => state.local,
    saveLocal: async (s) => { saved.push(s); state.local = s; },
    loadCache: async () => cache,
    saveCache: async (c) => { cache = c; },
    now: () => new Date(clock.t),
    sleep: async (ms) => { slept.push(ms); },
    debounceMs: 1,
    photoData: { ids: async () => new Set(here.keys()), read: async (id) => here.get(id) },
  });
  const statuses: string[] = [];
  engine.onStatus = (s, d) => statuses.push(d ? `${s}:${d}` : s);
  return { engine, client, state, saved, slept, statuses, cacheOf: () => cache };
}

describe('SyncEngine', () => {
  test('first sync pushes every file; an unchanged second sync pushes nothing and downloads nothing', async () => {
    const h = harness(fullSnapshot());
    await h.engine.syncNow();
    expect(h.client.puts.sort()).toEqual(['active.json', 'assignments.json', 'history.json', 'meta.json', 'tx-2025.json', 'tx-2026.json']);
    expect(h.statuses).toEqual(['syncing', 'idle']);
    expect(h.engine.lastSyncAt).not.toBeNull();
    const before = h.client.puts.length;
    await h.engine.syncNow();
    expect(h.client.puts.length).toBe(before);
    expect(h.client.gets).toEqual([]);   // shas matched the cache, so nothing was re-fetched
    expect(h.saved).toEqual([]);
  });
  test('a remote-newer row is persisted locally without a push; a local-newer row is pushed', async () => {
    const client = new FakeClient();
    const a = harness(fullSnapshot(), client);
    await a.engine.syncNow();
    // Another device renames the payee with a newer stamp.
    const remote = JSON.parse(JSON.stringify(client.files.get('active.json')!.json)) as { payees: { name: string; updatedAt: number }[] };
    remote.payees[0]!.name = 'Grocer Co';
    remote.payees[0]!.updatedAt += 10;
    client.files.set('active.json', { json: remote, sha: 'other-device' });
    const putsBefore = client.puts.length;
    await a.engine.syncNow();
    expect(a.saved).toHaveLength(1);
    expect(a.state.local.payees[0]!.name).toBe('Grocer Co');
    expect(client.puts.length).toBe(putsBefore);
    // Now a local edit to a category goes up, and only active.json moves.
    a.state.local = { ...a.state.local, categories: [{ ...a.state.local.categories[0]!, goal: 1, updatedAt: a.state.local.categories[0]!.updatedAt + 20 }] };
    await a.engine.syncNow();
    expect(client.puts.slice(putsBefore)).toEqual(['active.json']);
  });
  test('a sha conflict re-pulls and retries with backoff, then succeeds', async () => {
    const h = harness(fullSnapshot());
    h.client.conflictOnce.add('assignments.json');
    await h.engine.syncNow();
    expect(h.slept).toEqual([500]);
    expect(h.engine.status).toBe('idle');
    expect(h.client.files.has('assignments.json')).toBe(true);
    // Files that landed before the conflict were remembered, so the retry did not re-download them.
    expect(h.cacheOf()!['meta.json']).toBeDefined();
  });
  test('failures park the engine and leave local data alone', async () => {
    const client = new FakeClient();
    client.files.set('meta.json', { json: { schema: SCHEMA_VERSION + 1 }, sha: 's' });
    const h = harness(fullSnapshot(), client);
    await h.engine.syncNow();
    expect(h.engine.status).toBe('error');
    expect(h.engine.statusDetail).toMatch(/newer Magpie/);
    expect(h.saved).toEqual([]);
    expect(client.puts).toEqual([]);
    const auth = harness(fullSnapshot(), Object.assign(new FakeClient(), { listFiles: async () => { throw new AuthError('GitHub auth failed (401)'); } }));
    await auth.engine.syncNow();
    expect(auth.engine.status).toBe('error');
    const offline = harness(fullSnapshot(), Object.assign(new FakeClient(), { listFiles: async () => { throw new TypeError('Failed to fetch'); } }));
    await offline.engine.syncNow();
    expect(offline.engine.status).toBe('offline');
  });
  test('a rate limit says so and holds every request until GitHub says to try again', async () => {
    const clock = { t: new Date('2026-09-05T12:00:00Z').getTime() };
    const client = new FakeClient();
    let calls = 0;
    const list = client.listFiles.bind(client);
    client.listFiles = async () => { calls++; if (calls === 1) throw new RateLimitError(clock.t + 90_000); return list(); };
    const h = harness(fullSnapshot(), client, new Map(), clock);
    await h.engine.syncNow();
    expect(h.engine.status).toBe('error');
    expect(h.engine.statusDetail).toMatch(/rate limit/);
    expect(h.engine.statusDetail).not.toMatch(/auth/i);
    // An edit before the time asks nothing of GitHub.
    clock.t += 60_000;
    await h.engine.syncNow();
    expect(calls).toBe(1);
    // After it, sync runs again.
    clock.t += 31_000;
    await h.engine.syncNow();
    expect(calls).toBe(2);
    expect(h.engine.status).toBe('idle');
    h.engine.dispose();
  });

  test('a cycle disposed mid-fetch touches neither storage nor the remote afterwards', async () => {
    const client = new FakeClient();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    client.listFiles = async () => { await gate; return []; };
    const h = harness(fullSnapshot(), client);
    const running = h.engine.syncNow();
    h.engine.dispose();
    release();
    await running;
    expect(h.saved).toEqual([]);
    expect(client.puts).toEqual([]);
    expect(h.cacheOf()).toBeNull();
  });
  test('a tombstone the remote still holds is pushed however old, so both sides converge', async () => {
    const client = new FakeClient();
    const now = new Date('2026-09-05T12:00:00Z').getTime();
    // Device B pushed a live payee long ago; device A holds a 100-day-old tombstone for it.
    const b = harness({ ...fullSnapshot(), payees: [{ id: 'p-old', name: 'Gone', aliases: [], note: '', updatedAt: now - 200 * 86_400_000, deleted: false }] }, client);
    await b.engine.syncNow();
    const a = harness({ ...fullSnapshot(), payees: [{ id: 'p-old', name: 'Gone', aliases: [], note: '', updatedAt: now - 100 * 86_400_000, deleted: true }] }, client);
    await a.engine.syncNow();
    const active = client.files.get('active.json')!.json as { payees: { id: string; deleted: boolean }[] };
    expect(active.payees.find((p) => p.id === 'p-old')).toMatchObject({ deleted: true });
    const putsBefore = client.puts.length;
    await b.engine.syncNow();   // B receives the tombstone and has nothing to push back
    expect(b.state.local.payees.find((p) => p.id === 'p-old')!.deleted).toBe(true);
    expect(client.puts.length).toBe(putsBefore);
  });

  test('a disposed engine neither syncs nor reports', async () => {
    const h = harness(fullSnapshot());
    h.engine.dispose();
    await h.engine.syncNow();
    expect(h.statuses).toEqual([]);
    expect(h.client.puts).toEqual([]);
  });
  test('an empty remote merges to the local snapshot exactly', async () => {
    const h = harness(fullSnapshot());
    await h.engine.syncNow();
    const files = Object.fromEntries([...h.client.files].map(([p, f]) => [p, f.json]));
    expect(fromFiles(files).transactions).toHaveLength(2);
  });
});

describe('SyncEngine: photos', () => {
  const photo = (id: string, deleted = false) => ({ id, transactionId: 't1', kind: 'receipt' as const, width: 1, height: 1, bytes: 3, updatedAt: Date.parse('2026-09-05T11:00:00Z'), deleted });
  const withPhotos = (...photos: ReturnType<typeof photo>[]) => ({ ...fullSnapshot(), photos });

  test('a new photo uploads after the JSON push, and a second cycle uploads nothing', async () => {
    const here = new Map([['ph1', new Uint8Array([0xff, 0xd8, 7])], ['ph9', new Uint8Array([1])]]);
    const h = harness(withPhotos(photo('ph1')), new FakeClient(), here);
    await h.engine.syncNow();
    expect(h.client.puts).toContain('active.json');
    expect([...h.client.photos.bytes.keys()]).toEqual(['receipts/ph1.jpg']);   // ph9 has data but no row
    expect([...h.client.photos.bytes.get('receipts/ph1.jpg')!.data]).toEqual([0xff, 0xd8, 7]);
    const log = h.client.photos.log.length;
    await h.engine.syncNow();
    expect(h.client.photos.log.slice(log).filter((l) => l.startsWith('put'))).toEqual([]);
    expect(h.statuses.at(-1)).toBe('idle');
  });

  test('a removed photo has its file deleted from the repo', async () => {
    const here = new Map([['ph1', new Uint8Array([1])], ['ph2', new Uint8Array([2])]]);
    const h = harness(withPhotos(photo('ph1'), photo('ph2')), new FakeClient(), here);
    await h.engine.syncNow();
    h.state.local = { ...h.state.local, photos: [photo('ph1'), { ...photo('ph2', true), updatedAt: Date.parse('2026-09-05T11:30:00Z') }] };
    await h.engine.syncNow();
    expect([...h.client.photos.bytes.keys()]).toEqual(['receipts/ph1.jpg']);
  });

  test('with no photo rows the engine never lists receipts', async () => {
    const h = harness(fullSnapshot(), new FakeClient(), new Map([['stray', new Uint8Array([1])]]));
    await h.engine.syncNow();
    await h.engine.syncNow();
    expect(h.client.photos.log).toEqual([]);
  });

  test('an edit made during the photo uploads is pushed before the rest of the photos', async () => {
    const here = new Map(['ph1', 'ph2', 'ph3'].map((id) => [id, new Uint8Array([1])] as [string, Uint8Array]));
    const client = new FakeClient();
    const order: string[] = [];
    const h = harness(withPhotos(photo('ph1'), photo('ph2'), photo('ph3')), client, here);
    const putFile = client.putFile.bind(client);
    client.putFile = async (path, json, sha) => { order.push(path); return putFile(path, json, sha); };
    const putBytes = client.putBytes.bind(client);
    let edited = false;
    client.putBytes = async (path, data) => {
      order.push(path);
      await putBytes(path, data);
      // The person edits while the first photo uploads: a new photo row changes active.json.
      if (!edited) {
        edited = true;
        here.set('ph4', new Uint8Array([4]));
        h.state.local = { ...h.state.local, photos: [...h.state.local.photos, { ...photo('ph4'), updatedAt: Date.parse('2026-09-05T11:30:00Z') }] };
        void h.engine.syncNow();
      }
    };
    await h.engine.syncNow();
    await vi.waitFor(() => expect(client.photos.bytes.size).toBe(4));
    const firstPhoto = order.indexOf('receipts/ph1.jpg');
    const secondPush = order.indexOf('active.json', firstPhoto);
    expect(secondPush).toBeGreaterThan(firstPhoto);
    expect(order.indexOf('receipts/ph2.jpg')).toBeGreaterThan(secondPush);
  });

  test('edits arriving every cycle still let each cycle upload one photo', async () => {
    const here = new Map(['ph1', 'ph2'].map((id) => [id, new Uint8Array([1])] as [string, Uint8Array]));
    const client = new FakeClient();
    const h = harness(withPhotos(photo('ph1'), photo('ph2')), client, here);
    // A sync is asked for during every JSON push, as steady editing on a slow repo would.
    const putFile = client.putFile.bind(client);
    client.putFile = async (path, json, sha) => { void h.engine.syncNow(); return putFile(path, json, sha); };
    await h.engine.syncNow();
    expect(client.photos.bytes.size).toBeGreaterThanOrEqual(1);
  });

  test('a conflict on an upload leaves the sync idle, and the next cycle uploads it', async () => {
    const h = harness(withPhotos(photo('ph1')), new FakeClient(), new Map([['ph1', new Uint8Array([1])]]));
    h.client.photos.conflictOnce.add('receipts/ph1.jpg');
    await h.engine.syncNow();
    expect(h.statuses.at(-1)).toBe('idle');
    expect(h.client.photos.bytes.size).toBe(0);
    await h.engine.syncNow();
    expect([...h.client.photos.bytes.keys()]).toEqual(['receipts/ph1.jpg']);
  });
});

describe('GithubClient against a mocked fetch', () => {
  const cfg = { owner: 'o', repo: 'r', token: 't' };
  const respond = (routes: Record<string, () => Response>) => vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(url)}`;
    const hit = Object.entries(routes).find(([k]) => key.startsWith(k));
    if (!hit) throw new Error(`unrouted ${key}`);
    return hit[1]();
  }));
  test('a 404 root is empty only when the repo itself answers', async () => {
    respond({ 'GET https://api.github.com/repos/o/r/contents/': () => new Response('', { status: 404 }), 'GET https://api.github.com/repos/o/r': () => new Response('{}', { status: 200 }) });
    expect(await new GithubClient(cfg).listFiles()).toEqual([]);
    respond({ 'GET https://api.github.com/repos/o/r/contents/': () => new Response('', { status: 404 }), 'GET https://api.github.com/repos/o/r': () => new Response('', { status: 404 }) });
    await expect(new GithubClient(cfg).listFiles()).rejects.toBeInstanceOf(AuthError);
  });
  test('a file over 1 MB comes back empty inline and is fetched from the blob endpoint', async () => {
    respond({
      'GET https://api.github.com/repos/o/r/contents/tx-2026.json': () => new Response(JSON.stringify({ content: '', encoding: 'none', sha: 'big', size: 2000000 }), { status: 200 }),
      'GET https://api.github.com/repos/o/r/git/blobs/big': () => new Response(JSON.stringify({ schema: 1, transactions: [] }), { status: 200 }),
    });
    expect(await new GithubClient(cfg).getFile('tx-2026.json')).toEqual({ json: { schema: 1, transactions: [] }, sha: 'big' });
    vi.unstubAllGlobals();
  });
  /** fetch replaced by a recorder that answers each request in turn; returns the requests made. */
  function record(...answers: Response[]) {
    const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body as string | undefined });
      const next = answers.shift();
      if (!next) throw new Error(`unanswered ${String(url)}`);
      return next;
    }));
    return calls;
  }

  test('a rate limit is told apart from a refused token, with the time to wait', async () => {
    const now = Date.now();
    const client = () => new GithubClient(cfg);
    // Secondary limit with Retry-After (403 or 429 per GitHub's docs).
    record(new Response('{"message":"You have exceeded a secondary rate limit."}', { status: 403, headers: { 'retry-after': '120' } }));
    let e = await client().listFiles().catch((x) => x);
    expect(e).toBeInstanceOf(RateLimitError);
    expect((e as RateLimitError).retryAt).toBeGreaterThanOrEqual(now + 120_000);
    // Primary limit: remaining 0, wait until the reset time.
    const reset = Math.floor(now / 1000) + 600;
    record(new Response('{}', { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } }));
    e = await client().getFile('active.json').catch((x) => x);
    expect(e).toBeInstanceOf(RateLimitError);
    expect((e as RateLimitError).retryAt).toBe(reset * 1000);
    // A secondary limit with no headers: at least a minute.
    record(new Response('{"message":"You have exceeded a secondary rate limit"}', { status: 403 }));
    e = await client().putBytes('receipts/x.jpg', new Uint8Array([1])).catch((x) => x);
    expect(e).toBeInstanceOf(RateLimitError);
    expect((e as RateLimitError).retryAt).toBeGreaterThanOrEqual(now + 60_000);
    // A 403 that is not a limit is still a refused token.
    record(new Response('{"message":"Resource not accessible by personal access token"}', { status: 403 }));
    await expect(client().listFiles()).rejects.toBeInstanceOf(AuthError);
    vi.unstubAllGlobals();
  });

  test('the root listing includes directories, typed', async () => {
    record(new Response(JSON.stringify([{ path: 'active.json', sha: 'a', type: 'file' }, { path: 'receipts', sha: 't', type: 'dir' }]), { status: 200 }));
    expect(await new GithubClient(cfg).listFiles()).toEqual([{ path: 'active.json', sha: 'a', type: 'file' }, { path: 'receipts', sha: 't', type: 'dir' }]);
    vi.unstubAllGlobals();
  });

  test('putBytes creates the file from base64 of its bytes, with no sha', async () => {
    const calls = record(new Response(JSON.stringify({ content: { sha: 'n' } }), { status: 201 }));
    await new GithubClient(cfg).putBytes('receipts/x.jpg', new Uint8Array([0xff, 0xd8, 0x00, 0xff]));
    expect(calls[0]!.method).toBe('PUT');
    expect(calls[0]!.url).toBe('https://api.github.com/repos/o/r/contents/receipts/x.jpg');
    const body = JSON.parse(calls[0]!.body!) as { content: string; sha?: string };
    expect(body.content).toBe(btoa(String.fromCharCode(0xff, 0xd8, 0x00, 0xff)));
    expect(body.sha).toBeUndefined();
    vi.unstubAllGlobals();
  });

  test('putBytes counts a 422 as done only when the file is there', async () => {
    record(new Response('{}', { status: 422 }), new Response(JSON.stringify({ sha: 's', content: '' }), { status: 200 }));
    await expect(new GithubClient(cfg).putBytes('receipts/x.jpg', new Uint8Array([1]))).resolves.toBeUndefined();
    // A 422 with the file not found may be GitHub's stale read right after a write: retried quietly next cycle.
    record(new Response('{}', { status: 422 }), new Response('', { status: 404 }));
    await expect(new GithubClient(cfg).putBytes('receipts/x.jpg', new Uint8Array([1]))).rejects.toBeInstanceOf(ConflictError);
    record(new Response('', { status: 409 }));
    await expect(new GithubClient(cfg).putBytes('receipts/x.jpg', new Uint8Array([1]))).rejects.toBeInstanceOf(ConflictError);
    vi.unstubAllGlobals();
  });

  test('getBytes asks for the raw file and returns its bytes; a missing file is null', async () => {
    const calls = record(new Response(new Uint8Array([0xff, 0xd8, 9]), { status: 200 }), new Response('', { status: 404 }));
    const c = new GithubClient(cfg);
    expect([...(await c.getBytes('receipts/x.jpg'))!]).toEqual([0xff, 0xd8, 9]);
    expect(calls[0]!.headers.Accept).toBe('application/vnd.github.raw+json');
    expect(await c.getBytes('receipts/y.jpg')).toBeNull();
    vi.unstubAllGlobals();
  });

  test('deleteFile sends the sha; a file already gone is fine', async () => {
    const calls = record(new Response('{}', { status: 200 }), new Response('', { status: 404 }), new Response('', { status: 409 }));
    const c = new GithubClient(cfg);
    await c.deleteFile('receipts/x.jpg', 'abc');
    expect(calls[0]!.method).toBe('DELETE');
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ sha: 'abc' });
    await expect(c.deleteFile('receipts/x.jpg', 'abc')).resolves.toBeUndefined();
    await expect(c.deleteFile('receipts/x.jpg', 'abc')).rejects.toBeInstanceOf(ConflictError);
    vi.unstubAllGlobals();
  });

  test('listTree lists blobs by name and refuses a truncated tree', async () => {
    const calls = record(
      new Response(JSON.stringify({ tree: [{ path: 'a.jpg', sha: '1', type: 'blob' }, { path: 'sub', sha: '2', type: 'tree' }], truncated: false }), { status: 200 }),
      new Response(JSON.stringify({ tree: [], truncated: true }), { status: 200 }),
    );
    const c = new GithubClient(cfg);
    expect(await c.listTree('t1')).toEqual([{ path: 'a.jpg', sha: '1' }]);
    expect(calls[0]!.url).toBe('https://api.github.com/repos/o/r/git/trees/t1');
    await expect(c.listTree('t2')).rejects.toThrow();
    vi.unstubAllGlobals();
  });
});
