/** Hash router. #/ and #/budget/<YYYY-MM> show the budget; #/settings the settings; #/add the quick add; #/inbox the receipt inbox; #/what-if the What If mode; #/category/<id>[/<YYYY-MM>] one category's transactions. */
import type { MonthKey } from '../domain/types';

export type Route =
  | { name: 'budget'; month?: MonthKey } | { name: 'settings' } | { name: 'import'; accountId?: string }
  | { name: 'accounts' } | { name: 'account'; id: string; focus?: string } | { name: 'review' } | { name: 'payees' } | { name: 'loans' } | { name: 'charts' } | { name: 'search'; q?: string } | { name: 'add' } | { name: 'inbox' } | { name: 'what-if' }
  | { name: 'category'; id: string; month?: MonthKey };

/** decodeURIComponent, or the text as typed when it holds a malformed escape (a stray %), so a bad link can't stop the app loading. */
function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'settings') return { name: 'settings' };
  if (parts[0] === 'import') return parts[1] ? { name: 'import', accountId: parts[1] } : { name: 'import' };
  if (parts[0] === 'accounts') return { name: 'accounts' };
  if (parts[0] === 'account' && parts[1]) return parts[2] ? { name: 'account', id: parts[1], focus: parts[2] } : { name: 'account', id: parts[1] };
  if (parts[0] === 'review') return { name: 'review' };
  if (parts[0] === 'payees') return { name: 'payees' };
  if (parts[0] === 'loans') return { name: 'loans' };
  if (parts[0] === 'charts') return { name: 'charts' };
  if (parts[0] === 'add') return { name: 'add' };
  if (parts[0] === 'inbox') return { name: 'inbox' };
  if (parts[0] === 'what-if') return { name: 'what-if' };
  if (parts[0] === 'category' && parts[1]) {
    const id = safeDecode(parts[1]);
    return parts[2] && /^\d{4}-\d{2}$/.test(parts[2]) ? { name: 'category', id, month: parts[2] } : { name: 'category', id };
  }
  if (parts[0] === 'search') return parts[1] ? { name: 'search', q: safeDecode(parts.slice(1).join('/')) } : { name: 'search' };
  if (parts[0] === 'budget' && parts[1] && /^\d{4}-\d{2}$/.test(parts[1])) return { name: 'budget', month: parts[1] };
  return { name: 'budget' };
}

export function toHash(r: Route): string {
  if (r.name === 'settings') return '#/settings';
  if (r.name === 'import') return r.accountId ? `#/import/${r.accountId}` : '#/import';
  if (r.name === 'accounts') return '#/accounts';
  if (r.name === 'account') return r.focus ? `#/account/${r.id}/${r.focus}` : `#/account/${r.id}`;
  if (r.name === 'review') return '#/review';
  if (r.name === 'payees') return '#/payees';
  if (r.name === 'loans') return '#/loans';
  if (r.name === 'charts') return '#/charts';
  if (r.name === 'add') return '#/add';
  if (r.name === 'inbox') return '#/inbox';
  if (r.name === 'what-if') return '#/what-if';
  if (r.name === 'category') return `#/category/${encodeURIComponent(r.id)}${r.month ? `/${r.month}` : ''}`;
  if (r.name === 'search') return r.q ? `#/search/${encodeURIComponent(r.q)}` : '#/search';
  return r.month ? `#/budget/${r.month}` : '#/';
}

class Router {
  current: Route = $state({ name: 'budget' });
  constructor() {
    if (typeof window !== 'undefined') {
      this.current = parse(window.location.hash);
      window.addEventListener('hashchange', () => { this.current = parse(window.location.hash); });
    }
  }
}

export const router = new Router();

/** The route a hash names; exported for tests. */
export { parse as parseHash };

export function navigate(r: Route): void {
  window.location.hash = toHash(r);
}
