import type { Snapshot } from '../storage/repo';
import { ConflictError, type RemoteFileEntry } from './githubClient';

/** The photo half of a fake data repo: `receipts/<id>.jpg` files, listed as one directory. */
export class FakePhotoFiles {
  bytes = new Map<string, { data: Uint8Array; sha: string }>();
  log: string[] = [];
  conflictOnce = new Set<string>();
  private n = 0;
  /** The root listing's entry for `receipts/`, present once a file is in it. */
  dirEntries(): RemoteFileEntry[] { return this.bytes.size ? [{ path: 'receipts', sha: `tree${this.n}`, type: 'dir' }] : []; }
  async listTree(sha: string): Promise<RemoteFileEntry[]> {
    this.log.push(`tree ${sha}`);
    return [...this.bytes].map(([path, f]) => ({ path: path.replace('receipts/', ''), sha: f.sha }));
  }
  async putBytes(path: string, data: Uint8Array): Promise<void> {
    if (this.conflictOnce.delete(path)) throw new ConflictError(`conflict ${path}`);
    this.log.push(`put ${path}`);
    if (!this.bytes.has(path)) this.bytes.set(path, { data: data.slice(), sha: `b${++this.n}` });
  }
  async getBytes(path: string): Promise<Uint8Array | null> { this.log.push(`get ${path}`); return this.bytes.get(path)?.data.slice() ?? null; }
  async deleteFile(path: string, sha: string): Promise<void> {
    this.log.push(`delete ${path}`);
    if (this.bytes.get(path)?.sha === sha) this.bytes.delete(path);
  }
}

export const NOW = new Date('2026-09-05T12:00:00Z');
export const fresh = NOW.getTime() - 1000;
export const stamp = { updatedAt: fresh, editedAt: fresh, deleted: false };

/** One row per table with every optional field populated, so a field the layout forgot shows up as a diff. */
export function fullSnapshot(): Snapshot {
  return {
    accounts: [{ ...stamp, id: 'a1', name: 'Chequing', kind: 'chequing', onBudget: true, closed: false, sortOrder: 0, note: 'n', externalRef: 'deadbeef', crypto: { coinId: 'bitcoin', units: 0.5, payeeName: 'The Ether', categoryId: 'c1' } }],
    groups: [{ ...stamp, id: 'g1', name: 'Everyday', sortOrder: 0, hidden: false }],
    categories: [{ ...stamp, id: 'c1', groupId: 'g1', name: 'Groceries', goal: 60000, sortOrder: 0, hidden: false, note: 'x', carriedIn: 1234 }],
    assignments: [{ ...stamp, id: 'asg_c1_2026-09', categoryId: 'c1', month: '2026-09', amount: 60000 }],
    transactions: [
      { ...stamp, id: 't1', accountId: 'a1', date: '2026-09-03', payeeId: 'p1', memo: 'm', amount: -1000, cleared: 'cleared', status: 'ok', externalId: 'fitid:1', source: { kind: 'ofx', profileId: 'pr1', batchId: 'b' }, shared: { accountId: 'a1', percent: 35 },
        lines: [{ categoryId: 'c1', amount: -650, memo: 'l' }, { transferAccountId: 'a1', amount: -350, memo: '', farCleared: 'uncleared', farExternalId: 'fitid:9' }] },
      { ...stamp, id: 't2', accountId: 'a1', date: '2025-12-31', memo: '', amount: 500, cleared: 'uncleared', status: 'new', source: { kind: 'manual', batchId: 'b' }, lines: [{ amount: 500, memo: '' }] },
    ],
    payees: [{ ...stamp, id: 'p1', name: 'Grocer', aliases: ['grocer mart'], note: '' }],
    claims: [{ ...stamp, id: 'k1', date: '2026-09-01', total: 10000, paid: 10000, percent: 35, description: 'Grocer', categoryHint: 'Groceries', status: 'applied', transactionId: 't1' }],
    profiles: [{ ...stamp, id: 'pr1', headerSignature: 'date|desc|amount', name: 'Bank', mapping: { date: 'Date', payee: 'Desc', memo: 'Memo', id: 'Ref', amount: 'Amount' }, dateFormat: 'YYYY-MM-DD', amountMode: 'signed', accountId: 'a1' }],
    history: [{ ...stamp, id: 'yh_c1_2026-08', categoryId: 'c1', month: '2026-08', assigned: 1, activity: -2, available: 3 }],
    photos: [{ ...stamp, id: 'ph1', transactionId: 't1', kind: 'receipt', width: 1800, height: 2400, bytes: 412345, addedAt: 5 }],
    sheetRows: [{ ...stamp, id: 'mg_t1', year: '2026', owner: 'magpie', transactionId: 't1', claimId: 'k1', pushed: 'h1', seen: 'h0' }],
    settings: { cutoverMonth: '2026-09', sheet: { mineFirst: true, personAccountId: 'a1' } },
    settingsUpdatedAt: fresh,
  };
}
