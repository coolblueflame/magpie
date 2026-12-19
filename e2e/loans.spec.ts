import { expect, test, type Page } from '@playwright/test';
import { pick, expectPicked } from './picker';

async function resetWithSeed(page: Page) {
  await page.goto('./');
  await page.evaluate(() => new Promise<void>((resolve) => {
    localStorage.setItem('magpie:seed', '1');
    const req = indexedDB.deleteDatabase('magpie');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }));
  await page.reload();
  await page.getByTestId('rta').waitFor();
}

const firstOfThisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };

test('a loan with generated interest: terms, an interest row, projection and what-if', async ({ page }) => {
  await resetWithSeed(page);
  await expect(page.getByTestId('nav-loans')).toHaveCount(0);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Family loan');
  await page.getByTestId('new-account-kind').selectOption('loan');
  await page.getByTestId('new-account-onbudget').uncheck();
  await page.getByTestId('new-account-save').click();
  await page.locator('tr', { hasText: 'Family loan' }).click();
  await page.getByTestId('add-tx').click();
  await page.getByTestId('ed-date').fill(firstOfThisMonth());
  await page.getByTestId('ed-payee').fill('Opening');
  await page.getByTestId('ed-outflow').fill('1000');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('ledger-working')).toHaveText('-$1,000.00');

  await page.getByTestId('nav-loans').click();
  const rate = page.locator('[data-testid^="loan-rate-"]');
  await rate.fill('12');
  await page.locator('[data-testid^="loan-payment-"]').fill('100');
  await page.locator('[data-testid^="loan-generate-"]').check();
  await page.locator('[data-testid^="loan-day-"]').fill('1');
  await page.locator('[data-testid^="loan-save-"]').click();
  await expect(page.locator('[data-testid^="loan-owed-"]')).toHaveText('$1,010.00');   // one month of interest posted
  await expect(page.locator('[data-testid^="loan-months-"]')).toHaveText('11');
  await expect(page.locator('[data-testid^="loan-interest-"]')).toBeVisible();
  await page.locator('[data-testid^="loan-lump-"]').fill('500');
  await expect(page.locator('[data-testid^="loan-saved-"]')).toContainText('months sooner');
  await page.locator('[data-testid^="loan-lump-"]').fill('1010');
  await expect(page.locator('[data-testid^="loan-saved-"]')).toContainText('clears the loan today');

  await page.goto('./#/accounts');
  await page.locator('tr', { hasText: 'Family loan' }).click();
  await expect(page.locator('tr', { hasText: 'Interest' })).toContainText('$10.00');
  await expect(page.locator('tr', { hasText: 'Interest' })).toHaveCount(1);
  await page.reload();
  await page.getByTestId('ledger-working').waitFor();
  await expect(page.locator('tr', { hasText: 'Interest' })).toHaveCount(1);   // the boot sweep posts nothing twice
});

test('a loan paid every two weeks projects payment by payment and keeps its terms', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('House');
  await page.getByTestId('new-account-kind').selectOption('loan');
  await page.getByTestId('new-account-onbudget').uncheck();
  await page.getByTestId('new-account-save').click();
  await page.locator('tr', { hasText: 'House' }).click();
  await page.getByTestId('add-tx').click();
  await page.getByTestId('ed-date').fill(firstOfThisMonth());
  await page.getByTestId('ed-payee').fill('Opening');
  await page.getByTestId('ed-outflow').fill('10000');
  await page.getByTestId('ed-save').click();

  await page.getByTestId('nav-loans').click();
  const label = page.locator('[data-testid^="loan-label-"]');
  await expect(label).toHaveValue('Interest Payment');   // statements bring interest unless it is generated
  await page.locator('[data-testid^="loan-generate-"]').check();
  await expect(label).toHaveCount(0);
  await page.locator('[data-testid^="loan-generate-"]').uncheck();
  await expect(page.locator('[data-testid^="loan-anchor-"]')).toHaveCount(0);   // only a two-week schedule needs a date

  await page.locator('[data-testid^="loan-rate-"]').fill('6');
  await page.locator('[data-testid^="loan-payment-"]').fill('500');
  await page.locator('[data-testid^="loan-save-"]').click();
  const months = page.locator('[data-testid^="loan-months-"]');
  await expect(page.locator('[data-testid^="loan-projection-"]')).toContainText('a month');
  const monthly = Number(await months.textContent());

  await page.locator('[data-testid^="loan-every-"]').selectOption('two-weeks');
  await page.locator('[data-testid^="loan-save-"]').click();
  await expect(page.locator('.error')).toContainText('payment date');   // a two-week schedule needs one
  await page.locator('[data-testid^="loan-anchor-"]').fill(firstOfThisMonth());
  await page.locator('[data-testid^="loan-compounding-"]').selectOption('semiannual');
  await page.locator('[data-testid^="loan-save-"]').click();
  await expect(page.locator('[data-testid^="loan-projection-"]')).toContainText('every two weeks');
  expect(Number(await months.textContent())).toBeLessThan(monthly);

  await page.reload();
  await expect(page.locator('[data-testid^="loan-every-"]')).toHaveValue('two-weeks');
  await expect(page.locator('[data-testid^="loan-anchor-"]')).toHaveValue(firstOfThisMonth());
  await expect(page.locator('[data-testid^="loan-compounding-"]')).toHaveValue('semiannual');
});

/** The Review badge's count; 0 when the badge is hidden. */
async function reviewCount(page: Page): Promise<number> {
  const badge = page.getByTestId('nav-review-count');
  return (await badge.count()) ? Number(await badge.textContent()) : 0;
}

/** The alerts bell's count; 0 when it shows none. */
async function alertCount(page: Page): Promise<number> {
  const badge = page.getByTestId('nav-alerts-count');
  return (await badge.count()) ? Number(await badge.textContent()) : 0;
}

/** Open the bell's list, which closes again on a click elsewhere or Escape. */
async function openAlerts(page: Page) {
  const bell = page.getByTestId('nav-alerts');
  if (!(await bell.evaluate((d) => (d as HTMLDetailsElement).open))) await bell.locator('summary').click();
}

/** An off-budget loan holding a $15,000 withdrawal, repaid over 15 years from 2029; returns its account id. */
async function addRepaymentLoan(page: Page): Promise<string> {
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('RRSP loan');
  await page.getByTestId('new-account-kind').selectOption('loan');
  await page.getByTestId('new-account-onbudget').uncheck();
  await page.getByTestId('new-account-save').click();
  await page.locator('tr', { hasText: 'RRSP loan' }).click();
  await page.getByTestId('add-tx').click();
  await page.getByTestId('ed-date').fill('2024-07-19');
  await page.getByTestId('ed-payee').fill('Withdrawal');
  await page.getByTestId('ed-outflow').fill('15000');
  await page.getByTestId('ed-save').click();
  await page.getByTestId('nav-loans').click();
  const id = (await page.locator('[data-testid^="loan-owed-"]').getAttribute('data-testid'))!.slice('loan-owed-'.length);
  await page.getByTestId(`loan-rate-${id}`).fill('0');
  await page.getByTestId(`loan-payment-${id}`).fill('0');
  await page.getByTestId(`loan-repay-${id}`).check();
  await page.getByTestId(`loan-repay-first-${id}`).fill('2029');
  await page.getByTestId(`loan-repay-years-${id}`).fill('15');
  await page.getByTestId(`loan-save-${id}`).click();
  return id;
}

test('a repayment window: the yearly minimum on Loans, a bell alert six months out that stays until paid', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2029, 7, 31, 12));
  await resetWithSeed(page);
  // The seed already has rows waiting in Review; alerts are counted apart from them.
  const seeded = await reviewCount(page);
  const id = await addRepaymentLoan(page);
  const status = page.getByTestId(`loan-repay-status-${id}`);
  await expect(status).toContainText('2029 minimum: $1,000.00');
  await expect(status).toContainText('Mar 1, 2030');
  // A loan with no regular payment shows its window, not a projection that never ends.
  await expect(page.getByTestId(`loan-projection-${id}`)).toHaveCount(0);
  await expect.poll(() => alertCount(page)).toBe(0);   // August 31: not six months out yet

  await page.clock.setFixedTime(new Date(2029, 8, 1, 12));
  await page.reload();
  await expect(page.getByTestId('nav-alerts-count')).toHaveText('1');
  await expect.poll(() => reviewCount(page)).toBe(seeded);
  await openAlerts(page);
  const due = page.getByTestId(`repay-due-${id}-2029`);
  await expect(due).toContainText('RRSP loan');
  await expect(due).toContainText('$1,000.00');
  await expect(due).toContainText('Mar 1, 2030');

  // A part payment leaves the alert up with what is left; the rest clears it.
  await page.goto(`./#/account/${id}`);
  for (const [date, amount] of [['2029-09-15', '400'], ['2030-01-10', '600']]) {
    await page.getByTestId('add-tx').click();
    await page.getByTestId('ed-date').fill(date!);
    await page.getByTestId('ed-payee').fill('Repayment');
    await page.getByTestId('ed-inflow').fill(amount!);
    await page.getByTestId('ed-save').click();
    if (amount === '400') {
      await openAlerts(page);
      await expect(due).toContainText('$600.00');
      await page.keyboard.press('Escape');
    }
  }
  await expect.poll(() => alertCount(page)).toBe(0);
  await page.getByTestId('nav-loans').click();
  await expect(status).toContainText('2029 minimum met');
});

test('a missed repayment year records as added to income, and undo brings the alert back', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2030, 2, 2, 12));
  await resetWithSeed(page);
  const id = await addRepaymentLoan(page);
  await expect(page.getByTestId('nav-alerts-count')).toHaveText('1');
  await openAlerts(page);
  const missed = page.getByTestId(`repay-missed-${id}-2029`);
  await expect(missed).toContainText('$1,000.00');
  await expect(missed).toContainText('2029 income');
  await page.getByTestId(`repay-record-${id}-2029`).click();
  await expect(missed).toHaveCount(0);
  await expect.poll(() => alertCount(page)).toBe(0);
  await page.getByTestId('nav-loans').click();
  await expect(page.getByTestId(`loan-owed-${id}`)).toHaveText('$14,000.00');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId(`loan-owed-${id}`)).toHaveText('$15,000.00');
  await expect(page.getByTestId('nav-alerts-count')).toHaveText('1');
});

test('an asset account is valued with Set balance and counts toward net worth', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  const worth = Number((await page.getByTestId('net-worth').textContent())!.replace(/[$,]/g, ''));
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('House');
  await page.getByTestId('new-account-kind').selectOption('asset');
  await page.getByTestId('new-account-onbudget').uncheck();
  await page.getByTestId('new-account-save').click();
  await page.locator('tr', { hasText: 'House' }).click();
  await page.getByTestId('set-balance').click();
  await expect(page.getByTestId('sb-payee')).toHaveValue('Balance adjustment');
  await page.getByTestId('sb-amount').fill('450000');
  await page.getByTestId('sb-save').click();
  await expect(page.getByTestId('ledger-working')).toHaveText('$450,000.00');
  await page.goto('./#/accounts');
  await expect(page.getByTestId('net-worth')).toHaveText(`$${(worth + 450000).toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
});

test('set balance on a tracking account writes the difference with a remembered payee', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/account/acc_inv');
  await page.getByTestId('ledger-working').waitFor();
  await expect(page.getByTestId('ledger-working')).toHaveText('$500.00');
  await page.getByTestId('set-balance').click();
  await expect(page.getByTestId('sb-amount')).toHaveValue('500.00');
  await page.getByTestId('sb-amount').fill('612.34');
  await page.getByTestId('sb-payee').fill('The Ether');
  await pick(page.getByTestId('sb-category'), 'cat:cat_save');
  await page.getByTestId('sb-save').click();
  await expect(page.getByTestId('ledger-working')).toHaveText('$612.34');
  await expect(page.locator('tr', { hasText: 'The Ether' })).toContainText('$112.34');
  await page.getByTestId('set-balance').click();
  await expect(page.getByTestId('sb-payee')).toHaveValue('The Ether');
  await expectPicked(page.getByTestId('sb-category'), 'cat:cat_save');

  // A loan starts from a plain adjustment, takes what is owed as the statement shows it, and
  // leaves the investment memory alone.
  await page.getByTestId('sb-cancel').click();
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('House');
  await page.getByTestId('new-account-kind').selectOption('loan');
  await page.getByTestId('new-account-onbudget').uncheck();
  await page.getByTestId('new-account-save').click();
  await page.locator('tr', { hasText: 'House' }).click();
  await page.getByTestId('set-balance').click();
  await expect(page.getByTestId('sb-payee')).toHaveValue('Balance adjustment');
  await expectPicked(page.getByTestId('sb-category'), '');
  await page.getByTestId('sb-amount').fill('2500');
  await page.getByTestId('sb-save').click();
  await expect(page.getByTestId('ledger-working')).toHaveText('-$2,500.00');
  await page.goto('./#/account/acc_inv');
  await page.getByTestId('set-balance').click();
  await expect(page.getByTestId('sb-payee')).toHaveValue('The Ether');
});

test('set balance starts from today\'s balance, so saving it unchanged books nothing despite a future-dated row', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/account/acc_inv');
  await page.getByTestId('ledger-working').waitFor();
  // A $100 row dated in 2099.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('magpie');
    req.onsuccess = () => {
      const tx = req.result.transaction('transactions', 'readwrite');
      const store = tx.objectStore('transactions');
      const all = store.getAll();
      all.onsuccess = () => {
        // The seed's brokerage has only a transfer in; any own row is copied and moved there.
        const base = (all.result as { lines: { amount: number }[] }[]).find((t) => t.lines.length === 1)!;
        store.put({ ...base, id: 'future_row', accountId: 'acc_inv', externalId: undefined, date: '2099-01-01', amount: 10000, lines: [{ amount: 10000, memo: '' }] });
      };
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload();
  await expect(page.getByTestId('ledger-working')).toHaveText('$600.00');
  const rows = await page.locator('[data-testid^="row-"]').count();
  await page.getByTestId('set-balance').click();
  await expect(page.getByTestId('sb-amount')).toHaveValue('500.00');
  await page.getByTestId('sb-save').click();
  await expect(page.getByTestId('ledger-working')).toHaveText('$600.00');
  await expect(page.locator('[data-testid^="row-"]')).toHaveCount(rows);
});
