/**
 * Talks to the script bound to the shared sheet (scripts/sheet-link.js). POST with
 * `text/plain` keeps the request "simple" in CORS terms, so the browser sends no
 * preflight the script could not answer; measured working from the live origin on
 * 2026-12-12, though Google does not document cross-origin calls to web apps.
 */
import type { ApplyRequest, ReadRequest, ScriptResponse } from './protocol';

export interface SheetLinkConfig { url: string; secret: string }

/** A request as the engine builds it; the client adds the secret. */
export type SheetRequest = Omit<ReadRequest, 'secret'> | Omit<ApplyRequest, 'secret'>;

/** Structural seam so tests and e2e can stand in for the script. */
export interface SheetClientLike { send(req: SheetRequest): Promise<ScriptResponse> }

export class SheetLinkClient implements SheetClientLike {
  constructor(private cfg: SheetLinkConfig) {}

  /**
   * Throws TypeError when the network or the browser refuses; an HTTP error or a non-JSON page becomes `{ ok: false }`.
   * A read whose answer Google loses on the way back is sent once more; a write is not (see `lostAnswer`).
   */
  async send(req: SheetRequest): Promise<ScriptResponse> {
    const first = await this.post(req);
    if (!('lost' in first)) return first;
    if (req.op === 'apply') {
      // The script ran the write before Google lost its answer, or may have. Sending it again
      // would write over rows it already changed; the next sync's read shows what landed, and
      // the planner records a row that matches what Magpie meant to write.
      return { ok: false, error: `Google lost the sheet's answer to a write, which may have gone through; the next sync reads the sheet and records what it holds. Google answered "use POST" from ${first.lost} after a redirect.` };
    }
    const second = await this.post(req);
    if (!('lost' in second)) return second;
    return { ok: false, error: `Google ran the read as a page load, not a post ("use POST"), tried twice; answered from ${second.lost} after a redirect` };
  }

  /**
   * One POST. `{ lost }` (where Google answered) when the script's doGet answered "use POST"
   * after a redirect: Google ran the post, then sent the browser from its answer page back to
   * the script's address, which the browser follows as a GET with no body. Measured in a
   * Firefox network log on 2026-12-13; the next refresh answered normally.
   */
  private async post(req: SheetRequest): Promise<ScriptResponse | { lost: string }> {
    const res = await fetch(this.cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...req, secret: this.cfg.secret }),
    });
    if (!res.ok) return { ok: false, error: `The sheet's script answered ${res.status}.` };
    let body: ScriptResponse;
    try {
      body = (await res.json()) as ScriptResponse;
    } catch {
      return { ok: false, error: "The sheet's script did not answer with data. Check the web address." };
    }
    if (!body.ok && body.error === 'use POST') {
      if (res.redirected) return { lost: answeredFrom(res.url) };
      // With no redirect the post itself reached the script as a page load: nothing was lost
      // on the way back, so sending it again would meet the same answer.
      return { ok: false, error: `Google ran the ${req.op} as a page load, not a post ("use POST"); answered from ${answeredFrom(res.url)} with no redirect` };
    }
    return body;
  }
}

/** Host and path of the address that answered, the deployment id and the query left out. */
function answeredFrom(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.replace(/\/s\/[^/]+/, '/s/…')}`;
  } catch {
    return 'an unknown address';
  }
}
