import { describe, expect, test } from 'vitest';
import { computeBudget, type BudgetInput } from './budget';
import { addMonths } from './month';
import { seedData } from './seed';
import { assignmentId, RTA, type Account, type Assignment, type Category, type CategoryGroup, type Cents, type MonthKey, type Transaction } from './types';
import {
  assumptions, changeProblem, firstNegative, newNegatives, project, projectionInput, projectionMonths, TOTAL,
  type Basis, type Change, type ProjectedMonth,
} from './whatIf';

const NOW = '2026-10';
const base = { updatedAt: 1, deleted: false } as const;
const chq: Account = { ...base, id: 'chq', name: 'Chequing', kind: 'chequing', onBudget: true, closed: false, sortOrder: 0, note: '' };
const groups: CategoryGroup[] = [{ ...base, id: 'g', name: 'G', sortOrder: 0, hidden: false }];
const cat = (id: string, goal = 0, over: Partial<Category> = {}): Category =>
  ({ ...base, id, groupId: 'g', name: id, goal, sortOrder: 0, hidden: false, note: '', ...over });
const asg = (categoryId: string, month: MonthKey, amount: Cents): Assignment => ({ ...base, id: assignmentId(categoryId, month), categoryId, month, amount });
let n = 0;
const tx = (date: string, categoryId: string | undefined, amount: Cents): Transaction => ({
  ...base, id: `t${++n}`, accountId: 'chq', date, memo: '', amount, cleared: 'cleared', status: categoryId ? 'ok' : 'new',
  source: { kind: 'manual', batchId: 'b' }, lines: [{ ...(categoryId ? { categoryId } : {}), amount, memo: '' }],
});
const input = (over: Partial<BudgetInput> = {}): BudgetInput =>
  ({ accounts: [chq], categories: [cat('groc'), cat('fun')], assignments: [], transactions: [], history: [], currentMonth: NOW, ...over });

const run = (real: BudgetInput, changes: Change[] = [], basis: Basis = 'planned'): ProjectedMonth[] =>
  project(projectionInput(real, groups, basis, changes), projectionMonths(real));
const line = (p: ProjectedMonth[], id: string) => p.map((m) => m.available.get(id));
const at = (p: ProjectedMonth[], month: MonthKey) => p.find((m) => m.month === month)!;

/** Every value a projection or its input holds, to check that cents stay whole. */
const numbersIn = (v: unknown): number[] =>
  typeof v === 'number' ? [v] : v instanceof Map ? [...v.values()].flatMap(numbersIn)
    : v && typeof v === 'object' ? Object.values(v).flatMap(numbersIn) : [];

/** The seed budget ending at NOW: rollovers, transfers, an overspend, uncategorised rows. */
function seeded(): { real: BudgetInput; groups: CategoryGroup[] } {
  const s = seedData(NOW);
  return { real: { accounts: s.accounts, categories: s.categories, assignments: s.assignments, transactions: s.transactions, history: [], currentMonth: NOW }, groups: s.groups };
}

describe('the months shown', () => {
  test('twelve, from the current month, across the year boundary', () => {
    const months = projectionMonths(input());
    expect(months).toHaveLength(12);
    expect([months[0], months[2], months[3], months[11]]).toEqual(['2026-10', '2026-12', '2027-01', '2027-09']);
  });
  test('start at the cutover when it is ahead of the clock', () => {
    expect(projectionMonths(input({ cutoverMonth: '2026-11' }))[0]).toBe('2026-11');
  });
});

describe('the baseline is the real budget', () => {
  test('with nothing to assume, every month matches computeBudget on the real rows', () => {
    // No goals and no complete month of history, so neither a plan nor an average adds anything.
    const real = input({
      transactions: [tx('2026-10-01', RTA, 100000), tx('2026-10-02', 'groc', -7000), tx('2026-10-03', undefined, -4200)],
      assignments: [asg('groc', NOW, 5000)],
    });
    const p = run(real, [], 'average');
    for (const m of p) {
      const b = computeBudget(real, m.month);
      expect(Object.fromEntries(m.available)).toEqual(Object.fromEntries([...b.rows].map(([id, r]) => [id, r.available])));
      expect([m.total, m.rta]).toEqual([b.onBudgetTotal, b.rta]);
    }
    expect(line(p, 'groc')).toEqual(Array(12).fill(-2000));
  });

  test.each<Basis>(['planned', 'average'])('an empty scenario exactly matches the baseline (%s)', (basis) => {
    const { real, groups: g } = seeded();
    const months = projectionMonths(real);
    const baseline = project(projectionInput(real, g, basis, []), months);
    const once: Change = { id: 'x', kind: 'once', direction: 'out', amount: 12345, month: '2027-01', categoryId: 'cat_fun' };
    // A change that adds nothing is as empty as no change: zero amounts, and a slider left on the plan.
    const idle: Change[] = [
      { ...once, amount: 0 },
      { id: 'y', kind: 'recurring', direction: 'in', amount: 0, start: NOW, categoryId: RTA },
      { id: 'z', kind: 'budget', categoryId: 'cat_groc', amount: 60000 },
    ];
    expect(project(projectionInput(real, g, basis, idle), months)).toEqual(baseline);
    // The comparison can fail: the same change with an amount does move the projection.
    expect(project(projectionInput(real, g, basis, [once]), months)).not.toEqual(baseline);
  });

  test('the baseline is what the budget shows once the plan has really happened', () => {
    const { real, groups: g } = seeded();
    // The same twelve months lived for real: goals filled, spent in full, the usual pay arriving.
    const lived: BudgetInput = { ...real, assignments: [...real.assignments], transactions: [...real.transactions] };
    const own = (m: MonthKey, id: string, amount: Cents) => { if (amount) lived.transactions.push({ ...tx(`${m}-20`, id, amount), accountId: 'acc_chq' }); };
    const spentThisMonth: Record<string, Cents> = { cat_groc: 12345, cat_rent: 150000 };
    for (let i = 0; i < 12; i++) {
      const m = addMonths(NOW, i);
      for (const c of real.categories) {
        if (!lived.assignments.some((a) => a.categoryId === c.id && a.month === m)) lived.assignments.push(asg(c.id, m, c.goal));
        own(m, c.id, -(c.goal - (i ? 0 : spentThisMonth[c.id] ?? 0)));
      }
      if (i) own(m, RTA, 400000);
    }
    const p = project(projectionInput(real, g, 'planned', []), projectionMonths(real));
    for (const m of p) {
      const b = computeBudget(lived, m.month);
      expect([...m.available]).toEqual([...b.rows].map(([id, r]) => [id, r.available]));
    }
    const end = computeBudget(lived, '2027-09');
    expect([at(p, '2027-09').total, at(p, '2027-09').rta]).toEqual([end.onBudgetTotal, end.rta]);
  });

  test('the real rows are not modified', () => {
    const { real, groups: g } = seeded();
    const before = structuredClone(real);
    const frozen = Object.freeze({ ...real, assignments: Object.freeze(real.assignments.map(Object.freeze)), transactions: Object.freeze(real.transactions.map(Object.freeze)) }) as unknown as BudgetInput;
    project(projectionInput(frozen, g, 'planned', [{ id: 'b', kind: 'budget', categoryId: 'cat_groc', amount: 1 }]), projectionMonths(frozen));
    expect(real).toEqual(before);
  });
});

describe('planned budgets', () => {
  test('a category spends what it is budgeted, so its balance holds and the total moves by income less plans', () => {
    const real = input({
      categories: [cat('groc', 60000), cat('fun', 10000)],
      // One complete month of income: the average is 100000.
      transactions: [tx('2026-09-01', RTA, 100000)],
    });
    const p = run(real);
    expect(line(p, 'groc')).toEqual(Array(12).fill(0));
    expect(p.map((m) => m.total)).toEqual(Array.from({ length: 12 }, (_, i) => 100000 + 30000 * (i + 1)));
    expect(at(p, '2027-09').rta).toBe(at(p, '2027-09').total);
  });
  test('the current month counts what is already spent and earned, plus the rest of the plan', () => {
    const real = input({
      categories: [cat('groc', 60000), cat('fun', 10000)],
      assignments: [asg('groc', NOW, 50000)],
      transactions: [tx('2026-09-01', RTA, 100000), tx('2026-10-01', RTA, 40000), tx('2026-10-02', 'groc', -20000), tx('2026-10-03', 'fun', -15000)],
    });
    const p = run(real);
    // Groceries: the goal of 600 will be filled, 200 spent, 400 to go. Fun: its goal of 100 is still to be filled, 150 already spent.
    expect(at(p, NOW).available.get('groc')).toBe(0);
    expect(at(p, NOW).available.get('fun')).toBe(-5000);
    expect(at(p, NOW).total).toBe(100000 + 100000 - 60000 - 15000);
    expect(at(p, '2026-11').available.get('fun')).toBe(-5000);
  });
  test('an amount already assigned to a later month stands, unless "Fill all goals" would raise it', () => {
    const real = input({ categories: [cat('groc', 60000)], assignments: [asg('groc', '2026-12', 75000), asg('groc', '2027-01', 0), asg('groc', '2027-02', 10000), asg('groc', '2027-03', -4000)] });
    const rows = projectionInput(real, groups, 'planned', []).assignments;
    const planned = (m: MonthKey) => rows.filter((a) => a.categoryId === 'groc' && a.month === m).map((a) => a.amount);
    expect(['2026-11', '2026-12', '2027-01', '2027-02', '2027-03'].map(planned)).toEqual([[60000], [75000], [60000], [60000], [60000]]);
  });
  test('money moved out of a category is budgeted, never spent as a negative', () => {
    const real = input({ categories: [cat('fun')], transactions: [tx('2026-09-01', 'fun', 9000)], assignments: [asg('fun', NOW, -4000)] });
    expect(line(run(real), 'fun')).toEqual(Array(12).fill(5000));
  });
  test('a post-dated row counts toward its month rather than on top of the plan', () => {
    const real = input({ categories: [cat('groc', 60000)], transactions: [tx('2026-12-01', 'groc', -60000)] });
    expect(line(run(real), 'groc')).toEqual(Array(12).fill(0));
  });
  test('a hidden category keeps its balance and is given no plan or average', () => {
    const real = input({ categories: [cat('old', 5000, { hidden: true })], transactions: [tx('2026-09-01', 'old', -700)], assignments: [asg('old', NOW, 5000)] });
    expect(line(run(real), 'old')).toEqual(Array(12).fill(4300));
    expect(line(run(real, [], 'average'), 'old')).toEqual(Array(12).fill(4300));
  });
});

describe('average past spending', () => {
  test('spending is the 12-month average whatever is budgeted, so a short budget runs down', () => {
    const real = input({
      categories: [cat('groc', 10000)],
      transactions: [tx('2026-08-10', 'groc', -10000), tx('2026-09-10', 'groc', -20000)],
      assignments: [asg('groc', '2026-09', 40000)],
    });
    // Average 150 a month against a goal of 100: 100 left after September, 50 less each month.
    expect(line(run(real, [], 'average'), 'groc').slice(0, 4)).toEqual([5000, 0, -5000, -10000]);
  });
  test('a category that took in more than it spent is not assumed to bring money in', () => {
    const real = input({ transactions: [tx('2026-09-01', 'fun', 20000)] });
    expect(line(run(real, [], 'average'), 'fun')).toEqual(Array(12).fill(20000));
    expect(assumptions(real, groups).averageOf('fun')).toBe(0);
  });
  test('averages stay whole cents', () => {
    const real = input({
      categories: [cat('groc', 3333)],
      transactions: [tx('2026-07-10', 'groc', -1000), tx('2026-08-10', 'groc', -1), tx('2026-09-01', RTA, 100001), tx('2026-08-01', RTA, 1)],
    });
    for (const basis of ['planned', 'average'] as const) {
      const i = projectionInput(real, groups, basis, [{ id: 'r', kind: 'recurring', direction: 'out', amount: 777, start: NOW, categoryId: 'groc' }]);
      expect(numbersIn([i, project(i, projectionMonths(real))]).filter((v) => !Number.isInteger(v))).toEqual([]);
    }
  });
});

describe('changes', () => {
  const real = () => input({ categories: [cat('groc', 60000), cat('fun', 10000)], transactions: [tx('2026-09-01', RTA, 200000)], assignments: [asg('fun', '2026-09', 30000)] });
  const diff = (changes: Change[], id: string, basis: Basis = 'planned') => {
    const a = run(real(), [], basis), b = run(real(), changes, basis);
    return b.map((m, i) => (id === TOTAL ? m.total - a[i]!.total : id === RTA ? m.rta - a[i]!.rta : m.available.get(id)! - a[i]!.available.get(id)!));
  };

  test('a purchase lowers its category and the total from its month on, across the year end', () => {
    const c: Change = { id: 'c', kind: 'once', direction: 'out', amount: 50000, month: '2027-01', categoryId: 'fun' };
    expect(diff([c], 'fun')).toEqual([0, 0, 0, ...Array(9).fill(-50000)]);
    expect(diff([c], TOTAL)).toEqual([0, 0, 0, ...Array(9).fill(-50000)]);
    expect(diff([c], RTA)).toEqual(Array(12).fill(0));
  });
  test('income goes to Ready to Assign, or to the category chosen', () => {
    const c: Change = { id: 'c', kind: 'once', direction: 'in', amount: 50000, month: NOW, categoryId: RTA };
    expect(diff([c], RTA)).toEqual(Array(12).fill(50000));
    expect(diff([{ ...c, categoryId: 'fun' }], 'fun')).toEqual(Array(12).fill(50000));
    expect(diff([{ ...c, categoryId: 'fun' }], RTA)).toEqual(Array(12).fill(0));
  });
  test('a recurring cost adds up month by month and stops after its last month', () => {
    const c: Change = { id: 'c', kind: 'recurring', direction: 'out', amount: 1500, start: '2026-12', end: '2027-02', categoryId: 'fun' };
    expect(diff([c], 'fun')).toEqual([0, 0, -1500, -3000, ...Array(8).fill(-4500)]);
    expect(diff([{ ...c, end: undefined }], 'fun')).toEqual(Array.from({ length: 12 }, (_, i) => (i < 2 ? 0 : -1500 * (i - 1))));
  });
  test('a recurring change that began earlier counts from the current month, not before', () => {
    const c: Change = { id: 'c', kind: 'recurring', direction: 'out', amount: 1000, start: '2026-01', categoryId: 'fun' };
    expect(diff([c], 'fun')[0]).toBe(-1000);
  });
  test('a budget change starts next month; planned spending follows it and average spending does not', () => {
    const c: Change = { id: 'c', kind: 'budget', categoryId: 'groc', amount: 40000 };
    const up = Array.from({ length: 12 }, (_, i) => 20000 * i);
    expect(diff([c], 'groc')).toEqual(Array(12).fill(0));
    expect(diff([c], TOTAL)).toEqual(up);
    expect(diff([c], RTA)).toEqual(up);
    expect(diff([c], 'groc', 'average')).toEqual(up.map((v) => 0 - v));
    expect(diff([c], TOTAL, 'average')).toEqual(Array(12).fill(0));
    expect(diff([c], RTA, 'average')).toEqual(up);
  });
  test('every month still balances: total = categories + Ready to Assign + uncategorised', () => {
    const { real: r, groups: g } = seeded();
    const changes: Change[] = [
      { id: 'a', kind: 'once', direction: 'out', amount: 99999, month: '2026-12', categoryId: 'cat_fun' },
      { id: 'b', kind: 'recurring', direction: 'in', amount: 2500, start: '2027-01', categoryId: RTA },
      { id: 'c', kind: 'budget', categoryId: 'cat_groc', amount: 71000 },
    ];
    for (const basis of ['planned', 'average'] as const) {
      for (const m of project(projectionInput(r, g, basis, changes), projectionMonths(r))) {
        expect(m.total).toBe([...m.available.values()].reduce((s, v) => s + v, 0) + m.rta - 5755);
      }
    }
  });
});

describe('negative balances', () => {
  test('a balance that goes negative in December stays negative into January and keeps falling', () => {
    const real = input({ categories: [cat('fun')], transactions: [tx('2026-09-01', 'fun', 2500)] });
    const p = run(real, [{ id: 'c', kind: 'recurring', direction: 'out', amount: 1000, start: NOW, categoryId: 'fun' }]);
    expect(p.slice(0, 5).map((m) => [m.month, m.available.get('fun')])).toEqual([
      ['2026-10', 1500], ['2026-11', 500], ['2026-12', -500], ['2027-01', -1500], ['2027-02', -2500],
    ]);
    expect(firstNegative(p, ['fun'])).toEqual({ month: '2026-12', ids: ['fun', TOTAL] });
  });
  test('an overspend from before the window carries in and is never forgiven', () => {
    const real = input({ categories: [cat('fun', 3000)], assignments: [asg('fun', '2026-08', 1000)], transactions: [tx('2026-08-05', 'fun', -5000)] });
    expect(line(run(real), 'fun')).toEqual(Array(12).fill(-4000));
  });
  test('carried-in balances and YNAB history before a cutover are respected', () => {
    const real = input({
      cutoverMonth: '2026-09', categories: [cat('fun', 0, { carriedIn: -1200 })], transactions: [tx('2026-08-05', 'fun', -9999)],
      history: [{ ...base, id: 'h', categoryId: 'fun', month: '2026-08', assigned: 1, activity: -9999, available: -7777 }],
    });
    expect(line(run(real), 'fun')).toEqual(Array(12).fill(-1200));
  });
  test('zero is not negative, and nothing negative is null', () => {
    const real = input({ categories: [cat('fun')], transactions: [tx('2026-09-01', 'fun', 1000)] });
    const c: Change = { id: 'c', kind: 'once', direction: 'out', amount: 1000, month: '2026-12', categoryId: 'fun' };
    expect(firstNegative(run(real, [c]), ['fun'])).toBeNull();
    expect(firstNegative(run(real, [{ ...c, amount: 1001 }]), ['fun'])).toEqual({ month: '2026-12', ids: ['fun', TOTAL] });
  });
  test('only the categories asked about are reported', () => {
    const real = input({ categories: [cat('fun')], transactions: [tx('2026-09-01', RTA, 5000), tx('2026-09-02', 'fun', -100)] });
    expect(firstNegative(run(real), [])).toBeNull();
    expect(firstNegative(run(real), ['fun'])).toEqual({ month: NOW, ids: ['fun'] });
  });
  test('what the scenario causes is told apart from what was negative anyway', () => {
    const real = input({
      categories: [cat('old'), cat('fun'), cat('groc')],
      transactions: [tx('2026-09-01', RTA, 900000), tx('2026-09-02', 'old', -100), tx('2026-09-02', 'fun', 2000), tx('2026-09-02', 'groc', -300)],
    });
    const changes: Change[] = [
      { id: 'a', kind: 'once', direction: 'out', amount: 2100, month: '2027-01', categoryId: 'fun' },
      { id: 'b', kind: 'once', direction: 'in', amount: 300, month: NOW, categoryId: 'groc' },
    ];
    const ids = ['old', 'fun', 'groc'];
    expect(newNegatives(run(real), run(real, changes), ids)).toEqual([{ id: 'fun', month: '2027-01' }]);
    expect(newNegatives(run(real), run(real), ids)).toEqual([]);
  });
  test('a category negative now that recovers in the baseline still counts when the scenario sinks it later', () => {
    const real = input({ categories: [cat('fun', 1000)], transactions: [tx('2026-08-01', RTA, 900000), tx('2026-07-01', 'fun', -100), tx('2026-09-30', 'fun', -2400)], assignments: [] });
    // Average 833 against a goal of 1000: 167 better each month, so the baseline climbs out in the end.
    const deep = input({ ...real, assignments: [asg('fun', '2026-09', 2100)] });
    const b = run(deep, [], 'average');
    expect([b[0]!.available.get('fun')! < 0, b[11]!.available.get('fun')! > 0]).toEqual([true, true]);
    const s = run(deep, [{ id: 'c', kind: 'once', direction: 'out', amount: 500000, month: '2027-05', categoryId: 'fun' }], 'average');
    expect(newNegatives(b, s, ['fun'])).toEqual([{ id: 'fun', month: '2027-05' }]);
  });
  test('something the scenario pushes below zero sooner counts, and later does not', () => {
    const real = input({ categories: [cat('fun', 1000)], transactions: [tx('2026-09-01', RTA, 900000), tx('2026-09-02', 'fun', -2000)], assignments: [asg('fun', '2026-09', 6500)] });
    const drain = (amount: Cents, direction: 'in' | 'out'): Change => ({ id: 'd', kind: 'once', direction, amount, month: NOW, categoryId: 'fun' });
    const b = run(real, [], 'average');
    expect(firstNegative(b, ['fun'])!.month).toBe('2027-02');
    expect(newNegatives(b, run(real, [drain(2000, 'out')], 'average'), ['fun'])).toEqual([{ id: 'fun', month: '2026-12' }]);
    expect(newNegatives(b, run(real, [drain(2000, 'in')], 'average'), ['fun'])).toEqual([]);
  });
});

describe('changes that cannot count', () => {
  const real = input();
  const problem = (c: Change, all: Change[] = [c]) => changeProblem(c, all, real, groups);
  const once: Change = { id: 'o', kind: 'once', direction: 'out', amount: 100, month: NOW, categoryId: 'fun' };
  const rec: Change = { id: 'r', kind: 'recurring', direction: 'out', amount: 100, start: NOW, categoryId: 'fun' };

  test('a month gone by, a month beyond the twelve, and an end before the start', () => {
    expect(problem(once)).toBeNull();
    expect(problem({ ...once, month: '2026-09' })).toBe('past');
    expect(problem({ ...once, month: '2027-10' })).toBe('later');
    expect(problem(rec)).toBeNull();
    expect(problem({ ...rec, end: '2026-09', start: '2026-01' })).toBe('past');
    expect(problem({ ...rec, start: '2027-10' })).toBe('later');
    expect(problem({ ...rec, start: '2027-02', end: '2027-01' })).toBe('backwards');
  });
  test('a deleted category moves nothing, not even the total', () => {
    const gone: Change = { ...once, categoryId: 'nope' };
    expect(problem(gone)).toBe('no-category');
    expect(run(real, [gone])).toEqual(run(real));
    expect(problem({ ...once, categoryId: RTA })).toBeNull();
  });
  test('nor does a hidden one, which has no row to show it in', () => {
    const hid = input({ categories: [cat('fun', 0, { hidden: true })] });
    expect(changeProblem(once, [once], hid, groups)).toBe('no-category');
    expect(run(hid, [once])).toEqual(run(hid));
  });
  test('a slider not moved yet changes nothing, whatever is already assigned ahead', () => {
    const uneven = input({ categories: [cat('fun', 60000)], assignments: [asg('fun', '2026-11', 90000)] });
    const c: Change = { id: 'b', kind: 'budget', categoryId: 'fun' };
    expect(changeProblem(c, [c], uneven, groups)).toBe('unset');
    for (const basis of ['planned', 'average'] as const) expect(run(uneven, [c], basis)).toEqual(run(uneven, [], basis));
    expect(run(uneven, [{ ...c, amount: 60000 }])).not.toEqual(run(uneven));
  });
  test('of two budgets for one category only the last counts', () => {
    const a: Change = { id: 'a', kind: 'budget', categoryId: 'fun', amount: 100 };
    const b: Change = { id: 'b', kind: 'budget', categoryId: 'fun', amount: 200 };
    expect([problem(a, [a, b]), problem(b, [a, b])]).toEqual(['replaced', null]);
    expect(run(real, [a, b])).toEqual(run(real, [b]));
    expect(run(real, [a, b])).not.toEqual(run(real, [a]));
  });
});

describe('an income figure of the user\'s own', () => {
  // One complete month of 100000, so that is the average; 30000 has arrived this month.
  const real = input({ transactions: [tx('2026-09-01', RTA, 100000), tx('2026-10-01', RTA, 30000)] });
  const rta = (income: Cents | null, changes: Change[] = [], basis: Basis = 'planned') =>
    project(projectionInput(real, groups, basis, changes, income), projectionMonths(real)).map((m) => m.rta);

  test('replaces the average in every month, this one counting what has arrived', () => {
    for (const basis of ['planned', 'average'] as const) {
      expect(rta(null, [], basis).slice(0, 3)).toEqual([200000, 300000, 400000]);
      expect(rta(250050, [], basis).slice(0, 3)).toEqual([350050, 600100, 850150]);
    }
  });
  test('zero means no more income, not the average', () => {
    expect(rta(0)).toEqual(Array(12).fill(130000));
  });
  test('less than has already arrived this month takes nothing back', () => {
    expect(rta(10000).slice(0, 2)).toEqual([130000, 140000]);
  });
  test('an income change in a scenario comes on top of it', () => {
    const raise: Change = { id: 'r', kind: 'recurring', direction: 'in', amount: 5000, start: '2026-11', categoryId: RTA };
    expect(rta(50000, [raise]).slice(0, 3)).toEqual([150000, 205000, 260000]);
  });
});

describe('what the screen states', () => {
  test('average income, and the categories the plan has nothing for', () => {
    const real = input({
      categories: [cat('groc', 60000), cat('fun'), cat('ahead'), cat('old', 0, { hidden: true })],
      transactions: [tx('2026-08-01', RTA, 100000), tx('2026-09-01', RTA, 200000), tx('2026-10-01', RTA, 999)],
      assignments: [asg('ahead', addMonths(NOW, 2), 500)],
    });
    expect(assumptions(real, groups)).toMatchObject({ income: 150000, unplanned: ['fun'] });
    expect(assumptions(input(), groups).income).toBe(0);
  });
  test('the range of a budget already assigned unevenly ahead', () => {
    const real = input({ categories: [cat('groc', 60000)], assignments: [asg('groc', '2026-11', 90000), asg('groc', NOW, 99999)] });
    expect(assumptions(real, groups).rangeOf('groc')).toEqual([60000, 90000]);
  });
  test('money not categorised yet', () => {
    expect(assumptions(input({ transactions: [tx('2026-10-03', undefined, -4200)] }), groups).uncategorised).toBe(-4200);
  });
  test("next month's budget and average spending per category, for the slider", () => {
    const real = input({ categories: [cat('groc', 60000)], transactions: [tx('2026-09-02', 'groc', -45000)], assignments: [asg('groc', '2026-11', 61000)] });
    const a = assumptions(real, groups);
    expect([a.budgetOf('groc'), a.averageOf('groc')]).toEqual([61000, 45000]);
    expect([a.budgetOf('nope'), a.averageOf('nope')]).toEqual([0, 0]);
  });
});
