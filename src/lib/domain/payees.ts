import { letterRatio, nameTokens, similarity } from './matcher';
import type { Account, IsoDate, Payee, Transaction } from './types';

/** The alias key for a raw descriptor or a payee name: trimmed, single-spaced, case-folded. */
export function normalisePayeeKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The id a background writer (the interest sweep, a price refresh) gives a payee it
 * has to create. Derived from the name's key, so two devices that each create the
 * payee before syncing write the same row and the merge keeps one. Percent-encoding
 * keeps the mapping one-to-one and the id free of spaces and colons.
 * @param name The payee name as the writer would store it.
 * @returns `pay_auto_` followed by the encoded key.
 */
export function autoPayeeId(name: string): string {
  return `pay_auto_${encodeURIComponent(normalisePayeeKey(name))}`;
}

/**
 * The category to pre-fill for a payee: its newest confirmed transaction in an
 * on-budget account with a single categorised, non-transfer line (spec §4.5).
 */
export function payeeLastCategory(payeeId: string, transactions: Transaction[], accountsById: Map<string, Account>): string | undefined {
  let best: Transaction | undefined;
  for (const tx of transactions) {
    if (tx.deleted || tx.payeeId !== payeeId || tx.status !== 'ok' || tx.lines.length !== 1) continue;
    const line = tx.lines[0]!;
    if (!line.categoryId || line.transferAccountId || !accountsById.get(tx.accountId)?.onBudget) continue;
    if (!best || tx.date > best.date || (tx.date === best.date && tx.updatedAt > best.updatedAt)) best = tx;
  }
  return best?.lines[0]!.categoryId;
}

/** The pre-fill category for every payee at once, by the same rule as payeeLastCategory; one pass over the table. */
export function payeeLastCategories(transactions: Transaction[], accountsById: Map<string, Account>): Map<string, string> {
  const best = new Map<string, Transaction>();
  for (const tx of transactions) {
    if (tx.deleted || !tx.payeeId || tx.status !== 'ok' || tx.lines.length !== 1) continue;
    const line = tx.lines[0]!;
    if (!line.categoryId || line.transferAccountId || !accountsById.get(tx.accountId)?.onBudget) continue;
    const b = best.get(tx.payeeId);
    if (!b || tx.date > b.date || (tx.date === b.date && tx.updatedAt > b.updatedAt)) best.set(tx.payeeId, tx);
  }
  return new Map([...best].map(([id, tx]) => [id, tx.lines[0]!.categoryId!]));
}

/**
 * The existing payee a new statement descriptor most likely is. Bank importers
 * and statements name the same merchant differently, so a fresh raw payee with
 * no history usually has a twin among the payees that do. Only payees with a
 * history count as candidates, and the descriptor's own payee never does.
 */
export function suggestPayee(descriptor: string, payees: Payee[], hasHistory: (payeeId: string) => boolean, excludeId?: string, floor = 0.6): { payee: Payee; similarity: number } | null {
  let best: { payee: Payee; similarity: number } | null = null;
  for (const p of payees) {
    if (p.deleted || p.id === excludeId || !hasHistory(p.id)) continue;
    const s = similarity(descriptor, p.name);
    if (s >= floor && (!best || s > best.similarity)) best = { payee: p, similarity: s };
  }
  return best;
}

/** How often and how recently each payee appears. */
export function payeeUsage(transactions: Transaction[]): Map<string, { count: number; last: IsoDate }> {
  const out = new Map<string, { count: number; last: IsoDate }>();
  for (const tx of transactions) {
    if (tx.deleted || !tx.payeeId) continue;
    const u = out.get(tx.payeeId) ?? { count: 0, last: tx.date };
    u.count++;
    if (tx.date > u.last) u.last = tx.date;
    out.set(tx.payeeId, u);
  }
  return out;
}

/**
 * What setting one payee on several rows folds in: the ticked rows' payees other than the one
 * typed, each once, and how many rows not ticked move with them (a merge moves every row).
 *
 * @param intoId The payee typed, or undefined when it is new and has no rows yet.
 * @returns The payees to merge, each once, and the count of other rows they carry.
 */
export function payeeFold(transactions: Transaction[], txIds: string[], intoId: string | undefined): { oldIds: string[]; alsoMoves: number } {
  const ticked = new Set(txIds);
  const oldIds: string[] = [];
  for (const tx of transactions) {
    if (!ticked.has(tx.id) || tx.deleted || !tx.payeeId || tx.payeeId === intoId || oldIds.includes(tx.payeeId)) continue;
    oldIds.push(tx.payeeId);
  }
  const old = new Set(oldIds);
  const alsoMoves = transactions.filter((t) => !t.deleted && !ticked.has(t.id) && t.payeeId && old.has(t.payeeId)).length;
  return { oldIds, alsoMoves };
}

/** A name as `likePayees` compares it: its key, its meaningful words, and its letters alone (digits and punctuation dropped). */
type Likeness = { key: string; words: Set<string>; letters: string };
/**
 * Words that say how money moved, not to whom: a bank's "e-transfer sent" descriptor would otherwise
 * hold every "e-transfer sent to <person>" as one of its words' supersets.
 */
const MOVEMENT_WORDS = new Set(['interac', 'etransfer', 'transfer', 'trf', 'sent', 'received', 'payment', 'deposit', 'withdrawal', 'debit', 'credit', 'preauthorized', 'autopay']);
const likeness = (name: string): Likeness => ({
  key: normalisePayeeKey(name),
  words: new Set([...nameTokens(name)].filter((w) => !MOVEMENT_WORDS.has(w))),
  letters: name.toLowerCase().replace(/[^a-z]/g, ''),
});

function alike(a: Likeness, b: Likeness): boolean {
  // The same name (two devices that each typed it before syncing): short names have no words to compare.
  if (a.key && a.key === b.key) return true;
  if (a.words.size && b.words.size) {
    let shared = 0;
    for (const w of a.words) if (b.words.has(w)) shared++;
    // Every word of the shorter name is in the longer, which has at most twice as many: "Alex Smith"
    // and "Alex Jones" share most words but are different people.
    if (shared === Math.min(a.words.size, b.words.size) && shared / (a.words.size + b.words.size - shared) >= 0.5) return true;
  }
  // The four-letter gate is cheap and keeps the ratio, which is slow on long names, to likely pairs.
  return a.letters.length >= 4 && a.letters.slice(0, 4) === b.letters.slice(0, 4) && letterRatio(a.letters, b.letters) >= 0.9;
}

/**
 * Whether two payee names are likely one place: the same name; or every meaningful word of one is
 * in the other, which has at most twice as many; or they start alike and their letters, digits
 * dropped, nearly match (store and order numbers). Whole names, not the matcher's 14-letter
 * prefix, which joins e-transfers to different people.
 */
export function likePayees(a: string, b: string): boolean {
  return alike(likeness(a), likeness(b));
}

/** Most used first, then by name. */
function byUse(usage: Map<string, { count: number }>) {
  return (a: Payee, b: Payee) => (usage.get(b.id)?.count ?? 0) - (usage.get(a.id)?.count ?? 0) || a.name.localeCompare(b.name);
}

/**
 * The living payees likely the same place as `payee`, most used first.
 * @param limit At most this many.
 */
export function similarPayees(payee: Payee, payees: Payee[], usage: Map<string, { count: number }>, limit = 10): Payee[] {
  const me = likeness(payee.name);
  return payees.filter((p) => !p.deleted && p.id !== payee.id && !keptApart(payee, p) && alike(me, likeness(p.name))).sort(byUse(usage)).slice(0, limit);
}

/** Whether the user said these two payees are different places: either one listing the other is enough. */
export function keptApart(a: Payee, b: Payee): boolean {
  return !!a.apart?.includes(b.id) || !!b.apart?.includes(a.id);
}

/** Each payee's `apart` list once every member of `group` is kept apart from every other. */
export function apartWhenKept(group: Payee[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const p of group) {
    const have = p.apart ?? [];
    const add = group.filter((o) => o.id !== p.id && !have.includes(o.id)).map((o) => o.id);
    if (add.length) out.set(p.id, [...have, ...add]);
  }
  return out;
}

/** The `apart` lists that change when two payees are no longer kept apart. */
export function apartWhenParted(a: Payee, b: Payee): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (a.apart?.includes(b.id)) out.set(a.id, a.apart.filter((id) => id !== b.id));
  if (b.apart?.includes(a.id)) out.set(b.id, b.apart.filter((id) => id !== a.id));
  return out;
}

/**
 * The `apart` lists that change when `goneIds` merge into `survivorId`: the survivor takes the merged
 * payees' lists, and a list naming a merged payee names the survivor instead. A pair that is now one
 * payee is dropped.
 */
export function apartAfterMerge(payees: Payee[], goneIds: string[], survivorId: string): Map<string, string[]> {
  const gone = new Set(goneIds);
  const out = new Map<string, string[]>();
  const settle = (p: Payee, list: string[]) => {
    const next = [...new Set(list.map((id) => (gone.has(id) ? survivorId : id)))].filter((id) => id !== p.id && !gone.has(id));
    const before = p.apart ?? [];
    if (next.length !== before.length || next.some((id, i) => id !== before[i])) out.set(p.id, next);
  };
  for (const p of payees) {
    if (p.deleted || gone.has(p.id)) continue;
    if (p.id === survivorId) settle(p, [...(p.apart ?? []), ...payees.filter((g) => gone.has(g.id)).flatMap((g) => g.apart ?? [])]);
    else if (p.apart?.some((id) => gone.has(id))) settle(p, p.apart);
  }
  return out;
}

/**
 * Likely duplicates among the living payees, for a cleanup sitting. Each group is a star: the
 * most-used payee not yet grouped, with every ungrouped payee directly like it, then by use. Never
 * transitive: chaining likeness joins unrelated places through middlemen.
 * @returns Groups of two or more, biggest first.
 */
export function duplicateGroups(payees: Payee[], usage: Map<string, { count: number }>): Payee[][] {
  const live = payees.filter((p) => !p.deleted).sort(byUse(usage));
  const looks = new Map(live.map((p) => [p.id, likeness(p.name)]));
  const taken = new Set<string>();
  const groups: Payee[][] = [];
  for (const seed of live) {
    if (taken.has(seed.id)) continue;
    // Merging a group merges its members with each other too, so none may be kept apart from another.
    const group = [seed];
    for (const p of live) {
      if (p !== seed && !taken.has(p.id) && alike(looks.get(seed.id)!, looks.get(p.id)!) && !group.some((g) => keptApart(g, p))) group.push(p);
    }
    if (group.length < 2) continue;
    for (const p of group) taken.add(p.id);
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length);
}
