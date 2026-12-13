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

  /** Throws TypeError when the network or the browser refuses; an HTTP error or a non-JSON page becomes `{ ok: false }`. */
  async send(req: SheetRequest): Promise<ScriptResponse> {
    const res = await fetch(this.cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...req, secret: this.cfg.secret }),
    });
    if (!res.ok) return { ok: false, error: `The sheet's script answered ${res.status}.` };
    try {
      return (await res.json()) as ScriptResponse;
    } catch {
      return { ok: false, error: "The sheet's script did not answer with data. Check the web address." };
    }
  }
}
