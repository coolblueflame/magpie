/**
 * Thin typed wrapper over the GitHub Contents API (spec §7, PB §2.6). CORS + the
 * Authorization preflight were verified against api.github.com on 2026-07-26.
 * Content is base64 of pretty-printed JSON so the data repo's git diffs stay
 * human-readable (each sync = one reviewable commit per changed file).
 */

export interface SyncConfig {
  owner: string;
  repo: string;
  token: string;
}

export interface RemoteFile {
  json: unknown;
  sha: string;
}

export interface RemoteFileEntry {
  path: string;
  sha: string;
  /** From the root listing: a file or a directory (`receipts/`). Absent in a tree listing, which lists files only. */
  type?: 'file' | 'dir';
}

/** PUT lost the optimistic-concurrency race — caller re-pulls, re-merges, retries. */
export class ConflictError extends Error {}

/** Anything auth-shaped (bad/expired/mis-scoped token, wrong repo). */
export class AuthError extends Error {}

/** GitHub's rate limit: nothing may be asked of it before `retryAt` (epoch ms). */
export class RateLimitError extends Error {
  constructor(readonly retryAt: number) {
    super('GitHub rate limit');
  }
}

/**
 * Throws for a refused request: RateLimitError for a rate limit, AuthError for anything else
 * auth-shaped. GitHub answers both limits with 403 or 429; the primary one sets
 * x-ratelimit-remaining to 0, a secondary one says so in its message. The wait is Retry-After's
 * seconds, else the reset time when nothing remains, else at least a minute (GitHub's docs, Rate
 * limits for the REST API).
 */
async function refused(res: Response): Promise<void> {
  if (res.status !== 401 && res.status !== 403 && res.status !== 429) return;
  const retryAfter = Number(res.headers.get('retry-after'));
  const remaining = res.headers.get('x-ratelimit-remaining');
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  const message = res.status === 401 ? '' : await res.text().catch(() => '');
  if (res.status === 429 || retryAfter > 0 || remaining === '0' || /rate limit/i.test(message)) {
    const now = Date.now();
    throw new RateLimitError(retryAfter > 0 ? now + retryAfter * 1000 : remaining === '0' && reset > 0 ? reset * 1000 : now + 60_000);
  }
  throw new AuthError(`GitHub auth failed (${res.status})`);
}

/** UTF-8-safe base64 (btoa alone chokes on non-Latin1 payee names). */
function toB64(s: string): string {
  return bytesToB64(new TextEncoder().encode(s));
}

/** Base64 of raw bytes, built in chunks: a photo is hundreds of kilobytes. */
function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromB64(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export class GithubClient {
  constructor(private cfg: SyncConfig) {}

  private headers(): HeadersInit {
    return {
      Authorization: `Bearer ${this.cfg.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  private url(path: string): string {
    return `https://api.github.com/repos/${this.cfg.owner}/${this.cfg.repo}/contents/${path}`;
  }

  /** Root listing: how the engine discovers which tx-<year> files exist, and the `receipts/` directory's tree sha. */
  async listFiles(): Promise<RemoteFileEntry[]> {
    const res = await fetch(this.url(''), { headers: this.headers() });
    if (res.status === 404) return this.confirmRepoIsEmpty();
    await refused(res);
    if (!res.ok) throw new Error(`GitHub list failed: ${res.status}`);
    const rows = (await res.json()) as Array<{ path: string; sha: string; type: string }>;
    return rows.filter((r) => r.type === 'file' || r.type === 'dir').map((r) => ({ path: r.path, sha: r.sha, type: r.type as 'file' | 'dir' }));
  }

  /**
   * A 404 on the contents listing is ambiguous. An empty repo answers 404 —
   * but so does a private repo this token can no longer SEE, because GitHub
   * hides private repos from unauthorized callers rather than admit they
   * exist (a fine-grained PAT whose repo grant lapsed stays valid, so the
   * 401/403 path never fires). Treating that as "empty" made an expired
   * grant read as a blank slate: the sync cycle dropped the whole file cache
   * and reported nothing wrong. One extra request on this rare path settles
   * it — repo metadata answers 200 for an empty-but-accessible repo.
   */
  private async confirmRepoIsEmpty(): Promise<RemoteFileEntry[]> {
    const res = await fetch(
      `https://api.github.com/repos/${this.cfg.owner}/${this.cfg.repo}`,
      { headers: this.headers() },
    );
    if (res.ok) return []; // genuinely an empty repo
    throw new AuthError(res.status === 404
      ? 'GitHub can’t see the data repo with this token — the token’s access may have expired or been revoked, or the repo was renamed. Reconnect in Settings.'
      : `GitHub auth failed (${res.status})`);
  }

  /**
   * Files over 1MB do not come back inline.
   *
   * The Contents API only base64-encodes content up to 1MB; past that it still
   * answers 200 with an EMPTY `content` and `encoding: "none"`, so decoding it
   * yields "" and JSON.parse dies with "unexpected end of data". That is not
   * hypothetical — a real import can push a file past the
   * line and broke syncing entirely.
   *
   * The blob endpoint serves the same object up to 100MB, and the listing we
   * already fetch hands us the sha, so the fallback costs one extra request
   * and only for the files that need it.
   */
  private async getBlobText(sha: string): Promise<string> {
    const res = await fetch(
      `https://api.github.com/repos/${this.cfg.owner}/${this.cfg.repo}/git/blobs/${sha}`,
      { headers: { ...this.headers(), Accept: 'application/vnd.github.raw' } },
    );
    await refused(res);
    if (!res.ok) throw new Error(`GitHub blob ${sha} failed: ${res.status}`);
    return res.text();
  }

  async getFile(path: string): Promise<RemoteFile | null> {
    const res = await fetch(this.url(path), { headers: this.headers() });
    if (res.status === 404) return null;
    await refused(res);
    if (!res.ok) throw new Error(`GitHub get ${path} failed: ${res.status}`);
    const body = (await res.json()) as {
      content?: string; encoding?: string; sha: string; size?: number;
    };
    // Keyed off the symptom (no content) rather than `encoding === 'base64'`:
    // that field is what the docs promise, but keying on its presence makes
    // every ordinary read depend on a header being exactly right, and sends
    // perfectly inline files down the blob path when it is not.
    const text = body.content ? fromB64(body.content) : await this.getBlobText(body.sha);
    if (text === '') {
      // Better than a bare JSON.parse error naming neither the file nor why.
      throw new Error(
        `GitHub returned no content for ${path} (${body.size ?? '?'} bytes). ` +
        'Files over 100MB cannot be synced through this API.',
      );
    }
    return { json: JSON.parse(text), sha: body.sha };
  }

  async putFile(path: string, json: unknown, sha?: string): Promise<string> {
    const res = await fetch(this.url(path), {
      method: 'PUT',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: `magpie: ${path}`,
        content: toB64(JSON.stringify(json, null, 2)),
        ...(sha ? { sha } : {}),
      }),
    });
    if (res.status === 409 || res.status === 422) throw new ConflictError(`sha conflict on ${path}`);
    await refused(res);
    if (!res.ok) throw new Error(`GitHub put ${path} failed: ${res.status}`);
    const body = (await res.json()) as { content: { sha: string } };
    return body.content.sha;
  }

  /**
   * The files in one directory, by name, through the Git Trees API: the Contents API lists at
   * most 1,000 entries a directory, the tree has no such ceiling.
   * @param sha The directory's tree sha, from the root listing.
   * @throws Error when GitHub truncates the tree.
   */
  async listTree(sha: string): Promise<RemoteFileEntry[]> {
    const res = await fetch(`https://api.github.com/repos/${this.cfg.owner}/${this.cfg.repo}/git/trees/${sha}`, { headers: this.headers() });
    await refused(res);
    if (!res.ok) throw new Error(`GitHub tree ${sha} failed: ${res.status}`);
    const body = (await res.json()) as { tree: { path: string; sha: string; type: string }[]; truncated?: boolean };
    if (body.truncated) throw new Error('The photo folder is too large for GitHub to list.');
    return body.tree.filter((e) => e.type === 'blob').map((e) => ({ path: e.path, sha: e.sha }));
  }

  /**
   * Create a binary file. Photo files are written once, so this never replaces one.
   * @throws ConflictError on a 409 (the branch moved), or a 422 for a file GitHub does not show
   *   yet; the next cycle retries either.
   */
  async putBytes(path: string, data: Uint8Array): Promise<void> {
    const res = await fetch(this.url(path), {
      method: 'PUT',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: `magpie: ${path}`, content: bytesToB64(data) }),
    });
    if (res.status === 409) throw new ConflictError(`conflict on ${path}`);
    await refused(res);
    // GitHub's docs don't say which status a create over an existing file returns; a 422 counts
    // as done only when the file is really there. Not found may be a stale read just after a
    // write, so it is retried next cycle rather than reported.
    if (res.status === 422) {
      const there = await fetch(this.url(path), { method: 'HEAD', headers: this.headers() });
      if (there.ok) return;
      throw new ConflictError(`GitHub refused ${path} (422) and does not show it yet`);
    }
    if (!res.ok) throw new Error(`GitHub put ${path} failed: ${res.status}`);
  }

  /** A binary file's bytes, or null when it is not there. */
  async getBytes(path: string): Promise<Uint8Array | null> {
    const res = await fetch(this.url(path), { headers: { ...this.headers(), Accept: 'application/vnd.github.raw+json' } });
    if (res.status === 404) return null;
    await refused(res);
    if (!res.ok) throw new Error(`GitHub get ${path} failed: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /**
   * Delete a file. One already gone counts as done.
   * @param sha The file's blob sha, from a listing.
   * @throws ConflictError on a 409 or 422 (stale sha or a moved branch; the next cycle retries).
   */
  async deleteFile(path: string, sha: string): Promise<void> {
    const res = await fetch(this.url(path), {
      method: 'DELETE',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: `magpie: remove ${path}`, sha }),
    });
    if (res.status === 404) return;
    if (res.status === 409 || res.status === 422) throw new ConflictError(`conflict deleting ${path}`);
    await refused(res);
    if (!res.ok) throw new Error(`GitHub delete ${path} failed: ${res.status}`);
  }

  /** Pre-flight for the Settings "connect" button. */
  async checkAuth(): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(`https://api.github.com/repos/${this.cfg.owner}/${this.cfg.repo}`, {
        headers: this.headers(),
      });
      if (res.ok) return { ok: true };
      if (res.status === 401) return { ok: false, error: 'Token rejected — check it was copied fully.' };
      if (res.status === 404) return { ok: false, error: 'Repo not found — check owner/name, and that the token can access it.' };
      return { ok: false, error: `GitHub answered ${res.status}` };
    } catch {
      return { ok: false, error: 'Network error — offline?' };
    }
  }
}
