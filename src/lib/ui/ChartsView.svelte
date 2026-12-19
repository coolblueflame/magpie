<!-- Charts: one range row scopes everything below it; each chart has a table twin (spec §6, §10). -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { computeBudget } from '../domain/budget';
  import { assignedSpentSeries, categorySpendSeries, incomeSpendSeries, investmentIncomeSeries, lastMonths, netWorthSeries, topSpenders } from '../domain/charts';
  import { categoryStats } from '../domain/stats';
  import { monthsBetween, monthOf } from '../domain/month';
  import { visibleCategories } from '../domain/goals';
  import LineChart from './charts/LineChart.svelte';
  import BarChart from './charts/BarChart.svelte';

  const RANGES = [{ key: '12', label: '12 months', n: 12 }, { key: '24', label: '24 months', n: 24 }, { key: 'all', label: 'All time', n: 0 }];
  let range = $state('24');
  let categoryId = $state('');

  const firstMonth = $derived(app.transactionsSnap.reduce((m, t) => (monthOf(t.date) < m ? monthOf(t.date) : m), app.currentMonth));
  const months = $derived(range === 'all' ? monthsBetween(firstMonth, app.currentMonth) : lastMonths(app.currentMonth, Number(range)));
  const net = $derived(netWorthSeries(app.accountsSnap, app.transactionsSnap, months));
  const flow = $derived(incomeSpendSeries(app.accountsSnap, app.transactionsSnap, months));
  const invest = $derived(investmentIncomeSeries(app.accountsSnap, app.transactionsSnap, months));
  const hasInvestments = $derived(app.state.accounts.some((a) => a.kind === 'investment'));
  const budget = $derived(computeBudget({ accounts: app.accountsSnap, categories: app.categoriesSnap, assignments: app.assignmentsSnap, transactions: app.transactionsSnap, history: app.historySnap, currentMonth: app.currentMonth, cutoverMonth: app.state.settings.cutoverMonth }, app.currentMonth));
  // Grouped in budget order, like every other category picker.
  const groupsInOrder = $derived([...app.state.groups].filter((g) => !g.hidden).sort((a, b) => a.sortOrder - b.sortOrder));
  const visible = $derived(visibleCategories(app.state.categories, app.state.groups));
  const catsOf = (gid: string) => visible.filter((c) => c.groupId === gid).sort((a, b) => a.sortOrder - b.sortOrder);
  const cats = $derived(groupsInOrder.flatMap((g) => catsOf(g.id)));
  const category = $derived(app.state.categories.find((c) => c.id === categoryId) ?? cats[0]);
  const catSeries = $derived(category ? categorySpendSeries(budget.activityByCategory.get(category.id), months) : []);
  const catStats = $derived(category ? categoryStats(budget.activityByCategory.get(category.id), app.currentMonth) : null);
  const catRefs = $derived([
    ...(catStats?.trailing12Avg ? [{ label: '12-month average', value: -catStats.trailing12Avg }] : []),
    ...(category?.goal ? [{ label: 'Goal', value: category.goal }] : []),
  ]);

  // Several categories side by side: the six that spent most over the range, until the user ticks others.
  let picked = $state<string[] | null>(null);
  const shownIds = $derived(picked ?? topSpenders(budget.activityByCategory, cats.map((c) => c.id), months, 6));
  const multiples = $derived(cats.filter((c) => shownIds.includes(c.id)).map((c) => ({ c, points: categorySpendSeries(budget.activityByCategory.get(c.id), months) }))
    .sort((a, b) => shownIds.indexOf(a.c.id) - shownIds.indexOf(b.c.id)));
  // One scale for all of them, so heights compare across charts.
  const multiplesMax = $derived(Math.max(0, ...multiples.flatMap((m) => m.points.map((p) => p.value))));
  function toggleMultiple(id: string, on: boolean) {
    const now = shownIds.filter((x) => x !== id);
    picked = on ? [...now, id] : now;
  }
  // Assigned against spent: one category, or the whole budget ('').
  let assignedId = $state('');
  const assignedSeries = $derived(assignedSpentSeries(
    { assignments: app.assignmentsSnap, history: app.historySnap, activityByCategory: budget.activityByCategory, cutoverMonth: app.state.settings.cutoverMonth },
    assignedId ? new Set([assignedId]) : null, months));
  const assignedName = $derived(assignedId ? app.state.categories.find((c) => c.id === assignedId)?.name ?? '' : 'Whole budget');
</script>

<section class="charts">
  <div class="filters">
    <h2>Charts</h2>
    <div class="range" role="radiogroup" aria-label="Range">
      {#each RANGES as r (r.key)}<button class:on={range === r.key} data-testid={`range-${r.key}`} onclick={() => (range = r.key)}>{r.label}</button>{/each}
    </div>
  </div>
  <div class="grid">
    <LineChart testid="chart-networth" title="Net worth at month end" series={[
      { name: 'Total', points: net.total, slot: 1 }, { name: 'Budget accounts', points: net.budget, slot: 3 }, { name: 'Tracking accounts', points: net.tracking, slot: 2 },
    ]} />
    <BarChart testid="chart-flow" title="Income and spending by month" series={[{ name: 'Income', points: flow.income, slot: 1 }, { name: 'Spending', points: flow.spending, slot: 2 }]} />
    <div class="catpick">
      <label>Category <select data-testid="chart-category-pick" value={category?.id ?? ''} onchange={(e) => (categoryId = e.currentTarget.value)}>
        {#each groupsInOrder as g (g.id)}<optgroup label={g.name}>{#each catsOf(g.id) as c (c.id)}<option value={c.id}>{c.name}</option>{/each}</optgroup>{/each}
      </select></label>
    </div>
    {#if category}
      <BarChart testid="chart-category" title={`${category.name}: spending by month`} series={[{ name: 'Spent', points: catSeries, slot: 1 }]} refs={catRefs} />
    {/if}
    <div class="catpick">
      <label>Assigned and spent for <select data-testid="chart-assigned-pick" value={assignedId} onchange={(e) => (assignedId = e.currentTarget.value)}>
        <option value="">Whole budget</option>
        {#each groupsInOrder as g (g.id)}<optgroup label={g.name}>{#each catsOf(g.id) as c (c.id)}<option value={c.id}>{c.name}</option>{/each}</optgroup>{/each}
      </select></label>
    </div>
    <BarChart testid="chart-assigned" title={`${assignedName}: assigned and spent by month`} series={[{ name: 'Assigned', points: assignedSeries.assigned, slot: 1 }, { name: 'Spent', points: assignedSeries.spent, slot: 2 }]} />
    <section class="multiples" data-testid="chart-multiples">
      <div class="mhead">
        <h3>Spending by category, side by side</h3>
        <details data-testid="multiples-pick">
          <summary>Choose categories</summary>
          <div class="mlist">
            {#each groupsInOrder as g (g.id)}
              <div class="mgroup"><span class="dim">{g.name}</span>
                {#each catsOf(g.id) as c (c.id)}
                  <label><input type="checkbox" data-testid={`multiples-cat-${c.id}`} checked={shownIds.includes(c.id)} onchange={(e) => toggleMultiple(c.id, e.currentTarget.checked)} /> {c.name}</label>
                {/each}
              </div>
            {/each}
          </div>
        </details>
      </div>
      {#if multiples.length}
        <div class="mgrid">
          {#each multiples as m (m.c.id)}
            <BarChart testid={`chart-multi-${m.c.id}`} title={m.c.name} height={150} scaleMax={multiplesMax} series={[{ name: 'Spent', points: m.points, slot: 1 }]} />
          {/each}
        </div>
      {:else}
        <p class="dim">No category spent anything in this range. Choose categories to compare.</p>
      {/if}
    </section>
    {#if hasInvestments}
      <LineChart testid="chart-invest" title="Investment income, running total" series={[{ name: 'Running total', points: invest.cumulative, slot: 3 }]} />
    {/if}
  </div>
</section>

<style>
  .charts { max-width: 1200px; margin: 0 auto; padding: 16px 24px; }
  .filters { display: flex; align-items: center; gap: 16px; margin-bottom: 12px; }
  h2 { margin: 0; }
  .range { display: flex; gap: 6px; }
  .range button.on { border-color: var(--blue); color: var(--blue); }
  .grid { display: grid; gap: 14px; }
  .multiples { display: grid; gap: 10px; }
  .mhead { display: flex; align-items: baseline; gap: 16px; }
  .mhead h3 { margin: 0; font-size: 1rem; }
  .mhead details { color: var(--dim); }
  .mlist { display: flex; gap: 24px; flex-wrap: wrap; padding: 6px 0; }
  .mgroup { display: grid; gap: 2px; }
  .mgroup label { color: var(--text); }
  .mgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
  .dim { color: var(--dim); }
  .catpick label { color: var(--dim); display: flex; gap: 8px; align-items: center; }
  select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; padding: 3px 6px; }
</style>
