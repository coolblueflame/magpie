/**
 * What If: hypothetical changes laid over the budget and projected over twelve months.
 *
 * There is no rollover here. A projection builds a copy of the budget's rows with made-up ones
 * added, and hands it to `computeBudget`; every balance comes out of that. See docs/what-if.md.
 */
import { computeBudget, type BudgetInput } from './budget';
import { isVisibleCategory } from './goals';
import { addMonths, maxMonth, monthOf, monthsBetween } from './month';
import { categoryStats } from './stats';
import { assignmentId, RTA, type Account, type Assignment, type Category, type CategoryGroup, type Cents, type MonthKey, type Transaction } from './types';

/** What the baseline takes future spending to be: exactly the budget, or each category's 12-month average. */
export type Basis = 'planned' | 'average';

/** A hypothetical change. Amounts are positive cents; `direction` says which way the money goes. */
export type Change =
  | { id: string; kind: 'once'; direction: 'out' | 'in'; amount: Cents; month: MonthKey; categoryId: string }
  | { id: string; kind: 'recurring'; direction: 'out' | 'in'; amount: Cents; start: MonthKey; end?: MonthKey; categoryId: string }
  /** The category's monthly budget from next month on. */
  | { id: string; kind: 'budget'; categoryId: string; amount: Cents };

export interface Scenario { id: string; name: string; changes: Change[] }

export interface ProjectedMonth {
  month: MonthKey;
  /** Every on-budget account together, at the month's end. */
  total: Cents;
  /** Ready to Assign as of the month's end: money assigned to later months is not taken off yet. */
  rta: Cents;
  /** Available per category, hidden ones included. */
  available: Map<string, Cents>;
}

/** The total's key beside category ids and RTA, wherever balances are listed together. */
export const TOTAL = 'total';
export const MONTHS_SHOWN = 12;

/** The made-up account that made-up rows sit in, so no real account is involved. */
const ACCOUNT: Account = { id: 'whatif', name: 'What If', kind: 'other', onBudget: true, closed: false, sortOrder: 0, note: '', updatedAt: 0, deleted: false };

/** The twelve months shown, from the current one (or the cutover, when that is still ahead). */
export function projectionMonths(real: Pick<BudgetInput, 'currentMonth' | 'cutoverMonth'>): MonthKey[] {
  const first = maxMonth(real.currentMonth, real.cutoverMonth ?? real.currentMonth);
  return monthsBetween(first, addMonths(first, MONTHS_SHOWN - 1));
}

export type ChangeProblem = 'past' | 'later' | 'backwards' | 'no-category' | 'replaced';

/** Why a change has no effect on the months shown, or null when it counts. */
export function changeProblem(change: Change, all: Change[], real: Pick<BudgetInput, 'categories' | 'currentMonth' | 'cutoverMonth'>): ChangeProblem | null {
  const months = projectionMonths(real);
  const first = months[0]!, last = months[months.length - 1]!;
  const known = change.categoryId === RTA || real.categories.some((c) => c.id === change.categoryId && !c.deleted);
  if (!known) return 'no-category';
  if (change.kind === 'budget') {
    const sliders = all.filter((c) => c.kind === 'budget' && c.categoryId === change.categoryId);
    return sliders[sliders.length - 1]?.id === change.id ? null : 'replaced';
  }
  const start = change.kind === 'once' ? change.month : change.start;
  const end = change.kind === 'once' ? change.month : change.end;
  if (end && end < start) return 'backwards';
  if (end && end < first) return 'past';
  return start > last ? 'later' : null;
}

/** What the baseline takes for granted, worked out once from the real rows. */
export interface Assumptions {
  months: MonthKey[];
  /** Average monthly income into Ready to Assign. */
  income: Cents;
  /** Visible categories with no goal and nothing assigned to a later month: the plan has them at $0. */
  unplanned: string[];
  /** What the baseline budgets for a category next month. */
  budgetOf: (categoryId: string) => Cents;
  /** A category's average monthly spending, as a positive amount; 0 when it has none. */
  averageOf: (categoryId: string) => Cents;
}

interface Plan {
  months: MonthKey[];
  categories: Category[];
  /** Real activity per category and month, Ready to Assign included. */
  activity: Map<string, Map<MonthKey, Cents>>;
  assigned: (categoryId: string, month: MonthKey) => Cents;
  budget: (categoryId: string, month: MonthKey) => Cents;
  /** Signed average monthly activity; 0 for a hidden category. */
  average: (categoryId: string) => Cents;
}

function planOf(real: BudgetInput, groups: CategoryGroup[]): Plan {
  const months = projectionMonths(real);
  const activity = computeBudget(real, months[0]!).activityByCategory;
  const amounts = new Map(real.assignments.filter((a) => !a.deleted).map((a) => [`${a.categoryId}|${a.month}`, a.amount]));
  const groupsById = new Map(groups.map((g) => [g.id, g]));
  const visible = new Map(real.categories.filter((c) => isVisibleCategory(c, groupsById)).map((c) => [c.id, c]));
  const assigned = (id: string, m: MonthKey) => amounts.get(`${id}|${m}`) ?? 0;
  return {
    months, activity, assigned,
    categories: real.categories.filter((c) => !c.deleted),
    budget: (id, m) => assigned(id, m) || Math.max(0, visible.get(id)?.goal ?? 0),
    average: (id) => (id === RTA || visible.has(id) ? categoryStats(activity.get(id), real.currentMonth).trailing12Avg ?? 0 : 0),
  };
}

export function assumptions(real: BudgetInput, groups: CategoryGroup[]): Assumptions {
  const p = planOf(real, groups);
  const groupsById = new Map(groups.map((g) => [g.id, g]));
  const ids = new Set(p.categories.map((c) => c.id));
  return {
    months: p.months,
    income: Math.max(0, p.average(RTA)),
    unplanned: p.categories.filter((c) => isVisibleCategory(c, groupsById) && p.months.slice(1).every((m) => p.budget(c.id, m) === 0)).map((c) => c.id),
    budgetOf: (id) => (ids.has(id) ? p.budget(id, p.months[1]!) : 0),
    averageOf: (id) => Math.max(0, 0 - p.average(id)),
  };
}

/**
 * What is left of an expected signed amount once `actual` has happened. Going past it leaves
 * nothing, and expecting nothing adds nothing: money already spent is never handed back.
 */
function remaining(expected: Cents, actual: Cents): Cents {
  if (!expected) return 0;
  return expected < 0 ? Math.min(0, expected - actual) : Math.max(0, expected - actual);
}

/**
 * The budget's rows plus what is assumed and what the scenario changes, as a new input for
 * `computeBudget`. The real rows are shared, never modified; no changes gives the baseline.
 *
 * Each month a category is budgeted what is assigned to it already, or its goal. Its spending is
 * that same amount (`planned`) or its average (`average`). Income is the past average either way.
 * Rows already dated in a month count toward the assumed amount, so only the rest is added.
 */
export function projectionInput(real: BudgetInput, groups: CategoryGroup[], basis: Basis, changes: Change[]): BudgetInput {
  const p = planOf(real, groups);
  const live = changes.filter((c) => !changeProblem(c, changes, real));
  const sliders = new Map(live.flatMap((c) => (c.kind === 'budget' ? [[c.categoryId, c.amount] as const] : [])));

  const assignments: Assignment[] = [];
  const transactions: Transaction[] = [];
  const add = (categoryId: string, month: MonthKey, amount: Cents) => {
    // The day is any that every month has: balances are read at the month's end.
    if (amount) transactions.push({
      id: `whatif_${transactions.length}`, accountId: ACCOUNT.id, date: `${month}-28`, memo: '', amount, cleared: 'uncleared', status: 'ok',
      source: { kind: 'manual', batchId: 'whatif' }, lines: [{ categoryId, amount, memo: '' }], updatedAt: 0, deleted: false,
    });
  };

  for (const month of p.months) {
    for (const c of p.categories) {
      const slid = month > p.months[0]! ? sliders.get(c.id) : undefined;
      const budget = slid ?? p.budget(c.id, month);
      if (budget !== p.assigned(c.id, month)) assignments.push({ id: assignmentId(c.id, month), categoryId: c.id, month, amount: budget, updatedAt: 0, deleted: false });
      // A negative budget is money moved out of the category, which nobody spends.
      const expected = basis === 'planned' ? 0 - Math.max(0, budget) : p.average(c.id);
      add(c.id, month, remaining(expected, p.activity.get(c.id)?.get(month) ?? 0));
    }
    add(RTA, month, remaining(Math.max(0, p.average(RTA)), p.activity.get(RTA)?.get(month) ?? 0));
    for (const c of live) {
      if (c.kind === 'budget') continue;
      const applies = c.kind === 'once' ? c.month === month : c.start <= month && (!c.end || month <= c.end);
      if (applies) add(c.categoryId, month, c.direction === 'out' ? 0 - c.amount : c.amount);
    }
  }

  const replaced = new Set(assignments.map((a) => a.id));
  return {
    ...real,
    accounts: [...real.accounts, ACCOUNT],
    assignments: [...real.assignments.filter((a) => !replaced.has(assignmentId(a.categoryId, a.month))), ...assignments],
    transactions: [...real.transactions, ...transactions],
  };
}

/**
 * Balances at the end of each month: what `computeBudget` says when nothing dated later exists yet.
 * Cutting later rows off is what makes the total and Ready to Assign belong to that month, since
 * `computeBudget` gives both as of its last row.
 */
export function project(input: BudgetInput, months: MonthKey[]): ProjectedMonth[] {
  return months.map((month) => {
    const b = computeBudget({
      ...input, currentMonth: month,
      assignments: input.assignments.filter((a) => a.month <= month),
      transactions: input.transactions.filter((t) => monthOf(t.date) <= month),
    }, month);
    return { month, total: b.onBudgetTotal, rta: b.rta, available: new Map([...b.rows].map(([id, r]) => [id, r.available])) };
  });
}

/** One balance of a projected month: a category's, Ready to Assign's or the total's. */
export function balanceOf(m: ProjectedMonth, id: string): Cents {
  return id === TOTAL ? m.total : id === RTA ? m.rta : m.available.get(id) ?? 0;
}

/** The first month a balance is below zero, or null. */
export function negativeFrom(projection: ProjectedMonth[], id: string): MonthKey | null {
  return projection.find((m) => balanceOf(m, id) < 0)?.month ?? null;
}

/** The first month anything is below zero (the given categories, Ready to Assign, the total), and what is. */
export function firstNegative(projection: ProjectedMonth[], categoryIds: string[]): { month: MonthKey; ids: string[] } | null {
  for (const m of projection) {
    const ids = [...categoryIds, RTA, TOTAL].filter((id) => balanceOf(m, id) < 0);
    if (ids.length) return { month: m.month, ids };
  }
  return null;
}

/** What goes below zero because of the scenario: not at all in the baseline, or later there. Soonest first. */
export function newNegatives(baseline: ProjectedMonth[], scenario: ProjectedMonth[], categoryIds: string[]): { id: string; month: MonthKey }[] {
  return [...categoryIds, RTA, TOTAL].flatMap((id) => {
    const month = negativeFrom(scenario, id), before = negativeFrom(baseline, id);
    return month && (!before || month < before) ? [{ id, month }] : [];
  }).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
}
