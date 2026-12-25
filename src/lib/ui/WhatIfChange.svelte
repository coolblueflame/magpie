<!-- One hypothetical change of a What If scenario, edited in place; a slider previews while it is dragged and saves when let go. -->
<script lang="ts">
  import { formatCents, formatMoney, parseCents } from '../domain/money';
  import { monthLabel } from '../domain/month';
  import { RTA, type Category, type CategoryGroup, type Cents, type MonthKey } from '../domain/types';
  import type { Basis, Change, ChangeProblem } from '../domain/whatIf';
  import { sums } from './sums';

  let { change, problem, basis, months, groups, categoriesOf, nameOf, budgetOf, rangeOf, averageOf, onPreview, onSave, onRemove }: {
    change: Change; problem: ChangeProblem | null; basis: Basis; months: MonthKey[]; groups: CategoryGroup[];
    categoriesOf: (groupId: string) => Category[]; nameOf: (id: string) => string;
    budgetOf: (id: string) => Cents; rangeOf: (id: string) => [Cents, Cents]; averageOf: (id: string) => Cents;
    onPreview: (c: Change) => void; onSave: (c: Change) => void; onRemove: () => void;
  } = $props();

  const PROBLEMS: Record<ChangeProblem, string> = {
    past: 'Not counted: that month has gone by.',
    later: 'Not counted: that is after the months shown.',
    backwards: 'Not counted: it ends before it starts.',
    'no-category': 'Not counted: that category was deleted or hidden.',
    replaced: 'Not counted: a later slider sets this budget.',
    unset: 'Move the slider or type an amount to try a different budget.',
  };
  /** What the amount field shows; a slider not moved yet stands at next month's budget. */
  const shown = $derived(change.kind === 'budget' ? change.amount ?? Math.max(0, budgetOf(change.categoryId)) : change.amount);
  const budgeted = $derived.by(() => {
    const [low, high] = rangeOf(change.categoryId);
    return low === high ? formatMoney(low) : `${formatMoney(low)} to ${formatMoney(high)}, depending on the month`;
  });
  let invalid = $state(false);
  // An undo or the slider replaces the text that was wrong.
  $effect(() => { void shown; invalid = false; });
  const listed = $derived(groups.flatMap((g) => categoriesOf(g.id)));

  function amountTyped(text: string) {
    const cents = parseCents(text);
    invalid = cents === null || cents < 0;
    if (!invalid) onSave({ ...change, amount: cents! });
  }
  /** Income starts out in Ready to Assign, and money going out in a category. */
  function turned(direction: 'out' | 'in') {
    if (change.kind === 'budget') return;
    const categoryId = direction === 'in' ? RTA : change.categoryId === RTA ? listed[0]?.id ?? RTA : change.categoryId;
    onSave({ ...change, direction, categoryId });
  }
  const picked = (categoryId: string) => onSave(change.kind === 'budget' ? { ...change, categoryId, amount: undefined } : { ...change, categoryId });
  /** The months to pick from, with the one already chosen kept when it is not among them. */
  const withOwn = (own: MonthKey | undefined) => (own && !months.includes(own) ? [own, ...months] : months);

  // The slider's end: room for twice the budget or the average, and never less while it is on screen,
  // or it would slide away from under the pointer as the amount comes down.
  let top = $state(0);
  let topFor = '';
  $effect.pre(() => {
    if (change.kind !== 'budget') return;
    const want = Math.ceil(Math.max(50000, 2 * budgetOf(change.categoryId), 2 * averageOf(change.categoryId), shown) / 10000) * 10000;
    top = topFor === change.categoryId ? Math.max(top, want) : want;
    topFor = change.categoryId;
  });
</script>

{#snippet amount()}
  <input class="amount" class:invalid data-testid={`change-amount-${change.id}`} aria-label="Amount" inputmode="decimal" use:sums value={formatCents(shown)}
    onchange={(e) => amountTyped(e.currentTarget.value)} onkeydown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
{/snippet}
{#snippet monthOptions(own: MonthKey | undefined)}
  {#each withOwn(own) as m (m)}<option value={m}>{monthLabel(m)}</option>{/each}
{/snippet}

<li data-testid={`change-${change.id}`} class:off={problem}>
  <div class="fields">
    {#if change.kind === 'budget'}
      <span>Budget</span>
    {:else}
      <select data-app-undo data-testid={`change-direction-${change.id}`} aria-label="Purchase or income" value={change.direction} onchange={(e) => turned(e.currentTarget.value as 'out' | 'in')}>
        <option value="out">{change.kind === 'once' ? 'Purchase' : 'Cost'}</option><option value="in">Income</option>
      </select>
      <span>of</span>{@render amount()}
    {/if}
    {#if change.kind === 'once'}
      <span>in</span>
      <select data-app-undo data-testid={`change-month-${change.id}`} aria-label="Month" value={change.month} onchange={(e) => onSave({ ...change, month: e.currentTarget.value })}>{@render monthOptions(change.month)}</select>
    {:else if change.kind === 'recurring'}
      <span>every month from</span>
      <select data-app-undo data-testid={`change-start-${change.id}`} aria-label="First month" value={change.start} onchange={(e) => onSave({ ...change, start: e.currentTarget.value })}>{@render monthOptions(change.start)}</select>
      <span>to</span>
      <select data-app-undo data-testid={`change-end-${change.id}`} aria-label="Last month" value={change.end ?? ''} onchange={(e) => onSave({ ...change, end: e.currentTarget.value || undefined })}>
        <option value="">no end</option>{@render monthOptions(change.end)}
      </select>
    {/if}
    {#if change.kind !== 'budget'}<span>{change.direction === 'in' ? 'into' : 'out of'}</span>{/if}
    <select data-app-undo data-testid={`change-category-${change.id}`} aria-label="Category" value={change.categoryId} onchange={(e) => picked(e.currentTarget.value)}>
      {#if change.kind !== 'budget'}<option value={RTA}>Ready to Assign</option>{/if}
      {#if change.categoryId !== RTA && !listed.some((c) => c.id === change.categoryId)}<option value={change.categoryId}>{nameOf(change.categoryId)}</option>{/if}
      {#each groups as g (g.id)}<optgroup label={g.name}>{#each categoriesOf(g.id) as c (c.id)}<option value={c.id}>{c.name}</option>{/each}</optgroup>{/each}
    </select>
    {#if change.kind === 'budget'}
      <span>at</span>{@render amount()}<span>a month from {monthLabel(months[1]!)}</span>
    {/if}
    <button class="remove" data-testid={`change-remove-${change.id}`} title="Remove this change" aria-label="Remove this change" onclick={onRemove}>×</button>
  </div>
  {#if change.kind === 'budget'}
    <input type="range" data-app-undo data-testid={`change-slider-${change.id}`} aria-label={`Monthly budget for ${nameOf(change.categoryId)}`} aria-valuetext={formatMoney(shown)}
      min="0" max={top} step={top > 500000 ? 2500 : 500} value={shown}
      oninput={(e) => onPreview({ ...change, amount: Number(e.currentTarget.value) })} onchange={(e) => onSave({ ...change, amount: Number(e.currentTarget.value) })} />
    <p class="note" data-testid={`change-note-${change.id}`}>
      Budgeted now: {budgeted} · Average spent: {formatMoney(averageOf(change.categoryId))} ·
      {basis === 'planned' ? 'spending follows the budget' : 'spending stays at its average'}
    </p>
  {/if}
  {#if problem}<p class="problem" data-testid={`change-problem-${change.id}`}>{PROBLEMS[problem]}</p>{/if}
</li>

<style>
  li { background: var(--bg1); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
  .fields { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
  .fields span { color: var(--dim); }
  .off .fields { opacity: 0.6; }
  .amount { width: 110px; text-align: right; font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
  .amount.invalid { outline: 1px solid var(--red); border-color: var(--red); }
  select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; padding: 3px 6px; max-width: 220px; }
  .remove { margin-left: auto; border: none; color: var(--dim); }
  .remove:hover { color: var(--red); }
  input[type='range'] { width: 100%; margin: 10px 0 2px; padding: 0; accent-color: var(--amber); }
  .note, .problem { margin: 2px 0 0; font-size: 0.85rem; color: var(--dim); }
  .problem { color: var(--amber); }
</style>
