<!-- Loans (spec §4.8): terms, what is owed, the projection at the standard payment, and a lump-sum what-if. -->
<script lang="ts">
  import { sums } from './sums';
  import { app } from '../state/app.svelte';
  import { undoToast } from './toast.svelte';
  import { accountBalances } from '../domain/ledger';
  import { projectLoan, whatIf } from '../domain/loans';
  import { formatCents, formatMoney, parseCents } from '../domain/money';
  import { dayLabel, monthLabel, todayKey } from '../domain/month';
  import { repaymentNow, repaymentYears } from '../domain/repayment';
  import { DEFAULT_INTEREST_LABEL } from '../domain/loanImport';
  import type { Account, LoanTerms } from '../domain/types';
  import { navigate } from './router.svelte';
  import { loanSeries } from '../domain/charts';
  import LineChart from './charts/LineChart.svelte';
  const seriesOf = (a: Account) => {
    const cents = parseCents(lump[a.id] ?? '') ?? 0;
    const s = loanSeries($state.snapshot(a), app.transactionsSnap, app.currentMonth, cents > 0 ? cents : 0, todayKey());
    return [
      { name: 'Owed', points: s.history, slot: 1 as const },
      ...(s.projected.length ? [{ name: 'At the standard payment', points: s.projected, slot: 1 as const, dashed: true }] : []),
      ...(s.whatIf.length ? [{ name: 'With the lump sum', points: s.whatIf, slot: 3 as const, dashed: true }] : []),
    ];
  };

  const loans = $derived(app.state.accounts.filter((a) => a.kind === 'loan' && !a.closed).sort((a, b) => a.sortOrder - b.sortOrder));
  const balances = $derived(accountBalances(app.accountsSnap, app.transactionsSnap));
  const owedOf = (a: Account) => -(balances.get(a.id)?.working ?? 0);

  // Drafts of the terms per loan, as text, so a half-typed rate does not save.
  type Draft = {
    rate: string; payment: string; generate: boolean; day: string; every: 'month' | 'two-weeks'; anchor: string; compounding: 'monthly' | 'semiannual'; label: string;
    repay: boolean; firstYear: string; years: string;
  };
  let drafts = $state<Record<string, Draft>>({});
  let lump = $state<Record<string, string>>({});
  let errors = $state<Record<string, string>>({});
  const draftOf = (a: Account): Draft => drafts[a.id] ?? {
    rate: a.loan ? String(a.loan.annualRatePct) : '', payment: a.loan ? formatCents(a.loan.standardPayment) : '',
    generate: a.loan?.generateInterest ?? false, day: String(a.loan?.interestDay ?? 1),
    every: a.loan?.schedule?.every ?? 'month', anchor: a.loan?.schedule?.every === 'two-weeks' ? a.loan.schedule.anchor : '',
    compounding: a.loan?.compounding ?? 'monthly', label: a.loan?.interestLabel ?? DEFAULT_INTEREST_LABEL,
    repay: !!a.loan?.repayment, firstYear: a.loan?.repayment ? String(a.loan.repayment.firstYear) : '', years: String(a.loan?.repayment?.years ?? 15),
  };
  function edit(a: Account, patch: Partial<Draft>) {
    drafts[a.id] = { ...draftOf(a), ...patch };
  }
  async function save(a: Account) {
    const d = draftOf(a);
    const rate = Number(d.rate), payment = parseCents(d.payment), day = Number(d.day);
    if (!Number.isFinite(rate) || rate < 0 || payment === null || payment < 0 || !Number.isInteger(day) || day < 1 || day > 28) {
      errors[a.id] = 'Rate as a percentage, payment in dollars, interest day 1 to 28.';
      return;
    }
    if (d.every === 'two-weeks' && !/^\d{4}-\d{2}-\d{2}$/.test(d.anchor)) {
      errors[a.id] = 'A two-week schedule needs one payment date.';
      return;
    }
    const firstYear = Number(d.firstYear), years = Number(d.years);
    if (d.repay && (!Number.isInteger(firstYear) || firstYear < 1900 || firstYear > 2200 || !Number.isInteger(years) || years < 1 || years > 50)) {
      errors[a.id] = 'Yearly minimums need a first repayment year (like 2029) and a number of years from 1 to 50.';
      return;
    }
    delete errors[a.id];
    const terms: LoanTerms = {
      annualRatePct: rate, standardPayment: payment, generateInterest: d.generate, interestDay: day,
      ...(d.every === 'two-weeks' ? { schedule: { every: 'two-weeks', anchor: d.anchor } } : {}),
      ...(d.compounding === 'semiannual' ? { compounding: 'semiannual' } : {}),
      // Absent keeps the default label, so a later change of default reaches loans never customised.
      ...(d.label.trim() !== DEFAULT_INTEREST_LABEL ? { interestLabel: d.label.trim() } : {}),
      ...(d.repay ? { repayment: { firstYear, years } } : {}),
    };
    await app.setLoanTerms(a.id, terms);
    delete drafts[a.id];
    undoToast(`Loan terms for ${a.name}`);
  }
  // A loan repaid as yearly minimums has no regular payment, so its projection would read
  // "never falls"; it shows its window instead.
  const projectionOf = (a: Account) => (a.loan && !a.loan.repayment && owedOf(a) > 0 ? projectLoan(owedOf(a), a.loan, app.currentMonth, { today: todayKey() }) : null);
  const whatIfOf = (a: Account) => {
    const cents = parseCents(lump[a.id] ?? '');
    return a.loan && !a.loan.repayment && cents && cents > 0 && owedOf(a) > 0 ? whatIf(owedOf(a), a.loan, app.currentMonth, cents, todayKey()) : null;
  };
  /** The repayment window as of today: the year whose deadline is next, and whether an earlier year was missed. */
  const windowOf = (a: Account) => {
    const today = todayKey();
    const years = repaymentYears($state.snapshot(a), app.transactionsSnap, today);
    return { now: repaymentNow(years, today), missed: years.some((y) => y.missed), today };
  };
  const per = (a: Account) => (a.loan?.schedule?.every === 'two-weeks' ? 'every two weeks' : 'a month');
</script>

<section class="loans">
  <h2>Loans</h2>
  {#if !loans.length}
    <p class="dim">No loan accounts. Add one under <button onclick={() => navigate({ name: 'accounts' })}>Accounts</button> with kind "loan"; payments are transfers into it from a budget account.</p>
  {/if}
  {#each loans as a (a.id)}
    {@const d = draftOf(a)}
    {@const p = projectionOf(a)}
    {@const w = whatIfOf(a)}
    <article data-testid={`loan-${a.id}`}>
      <header>
        <h3><button class="link" onclick={() => navigate({ name: 'account', id: a.id })}>{a.name}</button></h3>
        <span class="dim">owed</span> <span class="money big neg" data-testid={`loan-owed-${a.id}`}>{formatMoney(owedOf(a))}</span>
      </header>
      <div class="terms">
        <label>Annual rate % <input data-testid={`loan-rate-${a.id}`} use:sums={'number'} value={d.rate} oninput={(e) => edit(a, { rate: e.currentTarget.value })} /></label>
        <label>Standard payment <input data-testid={`loan-payment-${a.id}`} use:sums class="money" value={d.payment} oninput={(e) => edit(a, { payment: e.currentTarget.value })} /></label>
        <label>Paid
          <select data-testid={`loan-every-${a.id}`} value={d.every} onchange={(e) => edit(a, { every: e.currentTarget.value as Draft['every'] })}>
            <option value="month">every month</option>
            <option value="two-weeks">every two weeks</option>
          </select>
        </label>
        {#if d.every === 'two-weeks'}
          <label>A payment date <input type="date" data-testid={`loan-anchor-${a.id}`} value={d.anchor} oninput={(e) => edit(a, { anchor: e.currentTarget.value })} /></label>
        {/if}
        <label>Interest compounds
          <select data-testid={`loan-compounding-${a.id}`} value={d.compounding} onchange={(e) => edit(a, { compounding: e.currentTarget.value as Draft['compounding'] })}>
            <option value="monthly">monthly</option>
            <option value="semiannual">twice a year (Canadian fixed mortgage)</option>
          </select>
        </label>
        <label class="check"><input type="checkbox" data-testid={`loan-generate-${a.id}`} checked={d.generate} onchange={(e) => edit(a, { generate: e.currentTarget.checked })} /> Post monthly interest (no statements for this loan)</label>
        {#if d.generate}
          <label>Interest day <input data-testid={`loan-day-${a.id}`} use:sums={'number'} value={d.day} oninput={(e) => edit(a, { day: e.currentTarget.value })} /></label>
        {:else}
          <label title="Statement rows that say this, then an amount, bring that amount in as an interest row. Leave empty to import payments whole.">Interest label in statements
            <input data-testid={`loan-label-${a.id}`} class="label" value={d.label} oninput={(e) => edit(a, { label: e.currentTarget.value })} /></label>
        {/if}
        <label class="check" title="Each year owes what is left divided by the years left, by day 60 of the next year, as an RRSP Home Buyers' Plan withdrawal does. Review warns from six months before each deadline.">
          <input type="checkbox" data-testid={`loan-repay-${a.id}`} checked={d.repay} onchange={(e) => edit(a, { repay: e.currentTarget.checked })} /> Yearly minimums (like the Home Buyers' Plan)</label>
        {#if d.repay}
          <label>First repayment year <input data-testid={`loan-repay-first-${a.id}`} use:sums={'number'} value={d.firstYear} placeholder="2029" oninput={(e) => edit(a, { firstYear: e.currentTarget.value })} /></label>
          <label>Over how many years <input data-testid={`loan-repay-years-${a.id}`} use:sums={'number'} value={d.years} oninput={(e) => edit(a, { years: e.currentTarget.value })} /></label>
        {/if}
        <button data-testid={`loan-save-${a.id}`} class="primary" onclick={() => void save(a)}>Save terms</button>
      </div>
      {#if errors[a.id]}<p class="error">{errors[a.id]}</p>{/if}
      {#if a.loan?.repayment}
        {@const r = windowOf(a)}
        <p class="repay" data-testid={`loan-repay-status-${a.id}`}>
          {#if !r.now}
            The repayment window ended in {a.loan.repayment.firstYear + a.loan.repayment.years - 1}.
          {:else}
            {#if r.today < `${a.loan.repayment.firstYear}-01-01`}Repayments start in {a.loan.repayment.firstYear}.{/if}
            {#if r.now.minimum > 0 && r.now.remaining === 0}
              {r.now.year} minimum met ({formatMoney(r.now.repaid)} repaid).
            {:else}
              {r.now.year} minimum: {formatMoney(r.now.minimum)}{#if r.now.repaid > 0}, {formatMoney(r.now.repaid)} repaid{/if}.
              {#if r.now.remaining > 0}<b>{formatMoney(r.now.remaining)}</b> still needed by <b>{dayLabel(r.now.deadline)}</b>, or it is added to your {r.now.year} income.
                {#if r.today < r.now.alertFrom}Review warns from {dayLabel(r.now.alertFrom)}.{/if}{/if}
            {/if}
          {/if}
          {#if r.missed}<span class="error">A missed year is waiting in Review.</span>{/if}
        </p>
      {/if}
      {#if p}
        <div class="projection" data-testid={`loan-projection-${a.id}`}>
          {#if p.stalls}
            <p class="error" data-testid={`loan-stalls-${a.id}`}>At {formatMoney(a.loan!.standardPayment)} {per(a)} the payment does not cover the interest; the balance would never fall.</p>
          {:else}
            <p>At {formatMoney(a.loan!.standardPayment)} {per(a)}: paid off in <b data-testid={`loan-months-${a.id}`}>{p.months}</b> months
              ({#if p.payoffMonth}<span data-testid={`loan-payoff-${a.id}`}>{monthLabel(p.payoffMonth)}</span>{/if}),
              with <span class="money neg" data-testid={`loan-interest-${a.id}`}>{formatMoney(p.totalInterest)}</span> of interest still to come.</p>
          {/if}
          <label>What if you paid a lump sum now? <input data-testid={`loan-lump-${a.id}`} use:sums class="money" placeholder="0.00" bind:value={lump[a.id]} /></label>
          {#if w}
            <p data-testid={`loan-saved-${a.id}`}>
              {#if w.withLump.months === 0}That clears the loan today and saves {formatMoney(w.interestSaved)} of interest.
              {:else}Paid off {w.monthsSaved} months sooner ({monthLabel(w.withLump.payoffMonth ?? app.currentMonth)}), saving {formatMoney(w.interestSaved)} of interest.{/if}
            </p>
          {/if}
        </div>
      {:else if a.loan && owedOf(a) <= 0}
        <p class="dim">Nothing owed.</p>
      {/if}
      {#if owedOf(a) > 0 || seriesOf(a)[0]!.points.length}
        <LineChart testid={`loan-chart-${a.id}`} title="Balance owed" series={seriesOf(a)} height={200} />
      {/if}
    </article>
  {/each}
</section>

<style>
  .loans { max-width: 960px; margin: 0 auto; padding: 16px 24px; }
  article { background: var(--bg1); border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; }
  header { display: flex; align-items: baseline; gap: 10px; }
  h3 { margin: 0; flex: 1; }
  .link { border: none; padding: 0; font: inherit; font-weight: 600; color: var(--blue); }
  .dim { color: var(--dim); }
  .big { font-size: 1.3rem; }
  .terms { display: flex; gap: 14px; align-items: end; flex-wrap: wrap; margin: 10px 0; }
  .terms label { display: grid; gap: 3px; color: var(--dim); font-size: 0.9rem; }
  .terms label.check { display: flex; align-items: center; gap: 6px; }
  .terms input { width: 120px; }
  .terms input.label { width: 160px; }
  /* A date input needs room for the date and its picker button; its natural width fits both. */
  .terms input[type='date'] { width: auto; }
  .terms input.money { text-align: right; font-family: var(--font-mono); }
  .primary { border-color: var(--blue); color: var(--blue); }
  .error { color: var(--red); }
  .repay { margin: 6px 0 10px; }
  /* Room between the lump-sum box and the chart's frame below it. */
  .projection { margin-bottom: 14px; }
  .projection label { display: flex; gap: 8px; align-items: center; color: var(--dim); }
  .projection input { width: 120px; text-align: right; font-family: var(--font-mono); }
</style>
