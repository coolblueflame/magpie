import { expect, test, type Page } from '@playwright/test';
import { addMonths, monthKeyOf, monthLabel } from '../src/lib/domain/month';

const now = monthKeyOf(new Date());
const next = addMonths(now, 1);
const last = addMonths(now, 11);

async function openWhatIf(page: Page) {
  await page.goto('./');
  await page.evaluate(() => new Promise<void>((resolve) => {
    localStorage.setItem('magpie:seed', '1');
    const req = indexedDB.deleteDatabase('magpie');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }));
  await page.reload();
  await page.getByTestId('nav-what-if').click();
  await page.getByTestId('whatif').waitFor();
}

/** Every row of every store in the browser's database, less the key What If keeps for itself. */
const database = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('magpie'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const out: Record<string, unknown[]> = {};
  for (const name of [...db.objectStoreNames]) {
    const rows = await new Promise<unknown[]>((res, rej) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    out[name] = rows.filter((x) => !(x as { key?: string }).key?.startsWith('whatIf'));
  }
  db.close();
  return JSON.stringify(out);
});

/** The controls of the only change on screen, found by the start of its test id. */
const control = (page: Page, name: string) => page.locator(`[data-testid^="change-${name}-"]`);

test('the mode says what it is, states the baseline, and starts equal to it', async ({ page }) => {
  await openWhatIf(page);
  await expect(page.getByTestId('whatif-banner')).toContainText('What If mode');
  await expect(page).toHaveTitle(/^What If/);
  await expect(page.getByTestId('basis-planned')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('assumed-income')).toHaveValue('4,000.00');
  await expect(page.getByTestId('assumed-uncategorised')).toContainText('-$57.55 is not categorised yet');
  // Goals not filled yet this month are planned to be: 4,000 less 850. Then 4,000 in and 2,950 out a month.
  await expect(page.getByTestId(`cell-rta-${now}`)).toHaveText('$3,150.00');
  await expect(page.getByTestId('end-baseline-rta')).toHaveText('$14,700.00');
  await expect(page.getByTestId('end-difference-total')).toHaveText('$0.00');
  await expect(page.getByTestId('negative-scenario')).toHaveText('Not in these 12 months');
  await expect(page.getByTestId('whatif-months').locator('thead th')).toHaveCount(13);
  await expect(page.locator('[data-testid^="was-"]')).toHaveCount(0);

  await page.getByTestId('whatif-exit').click();
  await expect(page.getByTestId('rta')).toHaveText('$4,000.00');
  await expect(page.getByTestId('whatif-banner')).toHaveCount(0);
  await expect(page).not.toHaveTitle(/What If/);
});

test('an income figure of your own moves the baseline and the scenario alike, survives a reload, and can go back to the average', async ({ page }) => {
  await openWhatIf(page);
  const before = await database(page);
  const income = page.getByTestId('assumed-income');
  await expect(page.getByTestId('income-average')).toHaveCount(0);
  await income.fill('3500');
  await income.press('Enter');
  // 500 less in each of the 11 months ahead; this month's 4,000 has already arrived.
  await expect(page.getByTestId('end-baseline-rta')).toHaveText('$9,200.00');
  await expect(page.getByTestId('end-scenario-rta')).toHaveText('$9,200.00');
  await expect(page.getByTestId('whatif-assumptions')).toContainText('Your average is $4,000.00');

  await page.reload();
  await expect(income).toHaveValue('3,500.00');
  await income.fill('lots');
  await income.press('Enter');
  await expect(income).toHaveClass(/invalid/);
  await expect(page.getByTestId('end-baseline-rta')).toHaveText('$9,200.00');

  await page.getByTestId('income-average').click();
  await expect(income).toHaveValue('4,000.00');
  await expect(income).not.toHaveClass(/invalid/);
  await expect(page.getByTestId('end-baseline-rta')).toHaveText('$14,700.00');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(income).toHaveValue('3,500.00');
  // Emptying the box goes back to the average too.
  await income.fill('');
  await income.press('Enter');
  await expect(income).toHaveValue('4,000.00');
  expect(await database(page)).toBe(before);
});

test('a purchase shows what goes negative, when, and next to the baseline', async ({ page }) => {
  await openWhatIf(page);
  await page.getByTestId('add-once').click();
  await control(page, 'category').selectOption({ label: 'Fun' });
  await control(page, 'amount').fill('400 + 100');
  await control(page, 'amount').press('Enter');
  await control(page, 'amount').press('Enter');
  await expect(page.getByTestId(`cell-cat_fun-${now}`)).toHaveText('$100.00');
  await expect(page.getByTestId(`cell-cat_fun-${next}`)).toHaveText('-$400.00');
  await expect(page.getByTestId(`was-cat_fun-${next}`)).toHaveText('$100.00');
  await expect(page.getByTestId(`cell-cat_fun-${last}`)).toHaveText('-$400.00');
  await expect(page.getByTestId('negative-baseline')).toHaveText('Not in these 12 months');
  await expect(page.getByTestId('negative-scenario')).toHaveText(`${monthLabel(next)} Fun`);
  await expect(page.getByTestId('negative-caused')).toHaveText(`Fun from ${monthLabel(next)}`);
  await expect(page.getByTestId('end-difference-total')).toHaveText('-$500.00');

  await page.getByTestId('only-different').check();
  await expect(page.getByTestId('whatif-row-cat_fun')).toBeVisible();
  await expect(page.getByTestId('whatif-row-cat_rent')).toHaveCount(0);

  // As income it lands in Ready to Assign instead.
  await control(page, 'direction').selectOption('in');
  await expect(page.getByTestId('end-difference-rta')).toHaveText('+$500.00');
  await expect(page.getByTestId('negative-scenario')).toHaveText('Not in these 12 months');
});

test('a recurring cost adds up and stops at its last month', async ({ page }) => {
  await openWhatIf(page);
  await page.getByTestId('add-recurring').click();
  await control(page, 'category').selectOption({ label: 'Fun' });
  await control(page, 'amount').fill('60');
  await control(page, 'amount').press('Enter');
  await expect(page.getByTestId(`cell-cat_fun-${next}`)).toHaveText('$40.00');
  await expect(page.getByTestId('negative-caused')).toHaveText(`Fun from ${monthLabel(addMonths(now, 2))}`);
  await expect(page.getByTestId(`cell-cat_fun-${last}`)).toHaveText('-$560.00');
  await control(page, 'end').selectOption(next);
  await expect(page.getByTestId(`cell-cat_fun-${last}`)).toHaveText('$40.00');
});

test('the budget slider works both ways the baseline can spend, and a typed amount moves it', async ({ page }) => {
  await openWhatIf(page);
  await page.getByTestId('add-budget').click();
  await expect(control(page, 'category')).toHaveValue('cat_groc');
  await expect(control(page, 'slider')).toHaveValue('60000');
  await expect(page.getByTestId('end-difference-total')).toHaveText('$0.00');
  await expect(control(page, 'problem')).toHaveText('Move the slider or type an amount to try a different budget.');
  await control(page, 'slider').fill('50000');
  await expect(control(page, 'problem')).toHaveCount(0);
  await expect(control(page, 'amount')).toHaveValue('500.00');
  // Spending follows the budget: 100 a month kept for the 11 months after this one.
  await expect(page.getByTestId('end-difference-total')).toHaveText('+$1,100.00');
  await expect(page.getByTestId(`was-cat_groc-${last}`)).toHaveCount(0);

  await page.getByTestId('basis-average').click();
  await expect(page.getByTestId('whatif-assumptions')).toContainText('spends its average of up to 12 past months');
  await expect(page.getByTestId('end-difference-total')).toHaveText('$0.00');
  await expect(page.getByTestId('end-difference-rta')).toHaveText('+$1,100.00');
  await expect(page.getByTestId('negative-caused')).toContainText('Groceries from');

  await control(page, 'amount').fill('2,000');
  await control(page, 'amount').press('Enter');
  await expect(control(page, 'slider')).toHaveValue('200000');
  await control(page, 'amount').fill('nonsense');
  await control(page, 'amount').press('Enter');
  await expect(control(page, 'amount')).toHaveClass(/invalid/);
  await expect(control(page, 'slider')).toHaveValue('200000');
});

test('scenarios are kept across a reload, and their undo never reaches the real budget', async ({ page }) => {
  await openWhatIf(page);
  // A real edit first, so there is something in the real history to reach.
  await page.getByTestId('whatif-exit').click();
  await page.getByTestId('assigned-cat_groc').click();
  await page.getByTestId('assigned-input-cat_groc').fill('700');
  await page.getByTestId('assigned-input-cat_groc').press('Enter');
  await expect(page.getByTestId('rta')).toHaveText('$3,900.00');
  await page.getByTestId('nav-what-if').click();
  const before = await database(page);
  expect(before).toContain('cat_groc');

  await page.getByTestId('add-budget').click();
  await control(page, 'slider').fill('10000');
  await page.getByTestId('scenario-name').fill('Lean year');
  await page.getByTestId('scenario-name').press('Enter');
  await page.getByTestId('scenario-new').click();
  await expect(page.getByTestId('scenario-name')).toHaveValue('Scenario 2');
  await expect(page.getByTestId('whatif-empty')).toBeVisible();
  await page.getByTestId('scenario-pick').selectOption({ label: 'Lean year' });
  await page.reload();
  await page.getByTestId('scenario-pick').selectOption({ label: 'Lean year' });
  await expect(control(page, 'slider')).toHaveValue('10000');

  await page.getByTestId('scenario-delete').click();
  await expect(page.getByTestId('scenario-name')).toHaveValue('Scenario 2');
  await page.getByTestId('undo-toast-button').click();
  await expect(page.getByTestId('scenario-pick')).toBeVisible();
  expect(await database(page)).toBe(before);
});

test('Ctrl+Z undoes a slider with the focus still on it, then stops short of the real budget', async ({ page }) => {
  await openWhatIf(page);
  await page.getByTestId('whatif-exit').click();
  await page.getByTestId('assigned-cat_groc').click();
  await page.getByTestId('assigned-input-cat_groc').fill('700');
  await page.getByTestId('assigned-input-cat_groc').press('Enter');
  await page.getByTestId('nav-what-if').click();
  await page.getByTestId('add-budget').click();
  await control(page, 'slider').fill('10000');
  await control(page, 'slider').focus();
  await page.keyboard.press('ControlOrMeta+z');
  // Next month's budget is the goal; the 700 was assigned to this month only.
  await expect(control(page, 'slider')).toHaveValue('60000');
  // The History panel lists this mode's edits here, not the budget's, which are a click away from being undone.
  await expect(page.getByTestId('history')).toContainText('new scenario');
  await expect(page.getByTestId('history')).not.toContainText('assign Groceries');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ControlOrMeta+z');
  await expect(control(page, 'slider')).toHaveCount(0);
  await page.getByTestId('whatif-exit').click();
  await expect(page.getByTestId('assigned-cat_groc')).toHaveText('$700.00');
  await expect(page.getByTestId('history')).toContainText('assign Groceries');
});
