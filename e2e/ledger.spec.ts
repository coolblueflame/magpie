import { expect, test, type Page } from '@playwright/test';
import { pick } from './picker';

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

test('accounts and the card ledger: far transfer row, add, split, cleared, delete, undo', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-accounts').click();
  await expect(page.getByTestId('acct-working-acc_card')).toHaveText('-$801.00');
  await expect(page.getByTestId('acct-total-tracking')).toHaveText('$500.00');
  await page.getByTestId('acct-acc_card').click();
  await expect(page.getByTestId('ledger-working')).toHaveText('-$801.00');

  const far = page.getByTestId('row-seed_t10:0');
  await expect(far).toContainText('Transfer: Chequing');
  await expect(far).toContainText('$380.00');
  await expect(page.getByTestId('clr-seed_t10:0')).toHaveText('●');
  await expect(page.locator('[data-testid^="running-"]').first()).toHaveText('-$801.00');
  await expect(page.getByTestId('new-seed_t15')).toBeVisible();

  await page.getByTestId('add-tx').click();
  await page.getByTestId('ed-payee').fill('Corner Shop');
  await page.getByTestId('ed-outflow').fill('12');
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await expect(page.getByTestId('ledger-working')).toHaveText('-$813.00');
  const row = page.locator('tr', { hasText: 'Corner Shop' }).first();
  await expect(row).toContainText('Groceries');

  await page.goto('./#/');
  await page.getByTestId('rta').waitFor();
  await expect(page.getByTestId('available-cat_groc')).toHaveText('$594.55');

  await page.goto('./#/account/acc_card');
  await page.getByTestId('ledger-working').waitFor();
  await page.locator('tr', { hasText: 'Corner Shop' }).first().click();
  await page.getByTestId('ed-split').click();
  await page.getByTestId('ed-line-0-amount').fill('8');
  await pick(page.getByTestId('ed-line-1-target'), 'cat:cat_fun');
  await page.getByTestId('ed-line-1-amount').fill('4');
  await expect(page.getByTestId('ed-remainder')).toHaveText('Remainder $0.00');
  await page.getByTestId('ed-save').click();
  await expect(page.locator('tr', { hasText: 'Corner Shop' }).first()).toContainText('Split (2)');

  const clr = page.locator('tr', { hasText: 'Corner Shop' }).first().locator('[data-testid^="clr-"]');
  await expect(clr).toHaveText('○');
  await clr.click();
  await expect(clr).toHaveText('●');
  await expect(page.getByTestId('ledger-cleared')).toHaveText('-$813.00');

  await page.locator('tr', { hasText: 'Corner Shop' }).first().click();
  await page.getByTestId('ed-delete').click();
  await expect(page.locator('tr', { hasText: 'Corner Shop' })).toHaveCount(0);
  await expect(page.getByTestId('ledger-working')).toHaveText('-$801.00');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('tr', { hasText: 'Corner Shop' }).first()).toBeVisible();
  await expect(page.getByTestId('ledger-working')).toHaveText('-$813.00');
});

test('accounts move up and down within their list, with undo', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  const budgetRows = () => page.locator('table').first().locator('tbody tr').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')));
  expect(await budgetRows()).toEqual(['acct-acc_chq', 'acct-acc_card']);
  await page.getByTestId('acct-menu-acc_card').locator('summary').click();
  await page.getByTestId('acct-menu-acc_card-up').click();
  await expect.poll(budgetRows).toEqual(['acct-acc_card', 'acct-acc_chq']);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(budgetRows).toEqual(['acct-acc_chq', 'acct-acc_card']);
  await page.getByTestId('acct-menu-acc_chq').locator('summary').click();
  await page.getByTestId('acct-menu-acc_chq-down').click();
  await expect.poll(budgetRows).toEqual(['acct-acc_card', 'acct-acc_chq']);
});

test('a minimum balance warns on Accounts and in the alerts bell until the balance is back up', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  const reviewBadge = page.getByTestId('nav-review-count');
  const reviewBefore = await reviewBadge.textContent();
  const badge = page.getByTestId('nav-alerts-count');
  await expect(badge).toHaveCount(0);
  const working = Number((await page.getByTestId('acct-working-acc_chq').textContent())!.replace(/[$,]/g, ''));
  await expect(page.getByTestId('acct-low-acc_chq')).toHaveCount(0);

  await page.getByTestId('acct-menu-acc_chq').locator('summary').click();
  await page.getByTestId('acct-menu-acc_chq-minimum').click();
  await page.getByTestId('acct-min-acc_chq').fill((working + 100).toFixed(2));
  await page.getByTestId('acct-min-acc_chq').press('Enter');
  await expect(page.getByTestId('acct-low-acc_chq')).toHaveText('$100.00 under its minimum');
  await expect(page.getByTestId('acct-acc_chq')).toHaveClass(/low/);
  await expect(badge).toHaveText('1');
  // Review counts work to do; an alert is not one of its items.
  await expect(reviewBadge).toHaveText(reviewBefore!);
  await page.getByTestId('nav-alerts').locator('summary').click();
  await expect(page.getByTestId('low-acc_chq')).toContainText('Chequing');
  await expect(page.getByTestId('low-acc_chq')).toContainText('$100.00 under');
  // An alert opens where it is acted on.
  await page.getByTestId('low-acc_chq').getByRole('button', { name: 'Chequing' }).click();
  await expect(page).toHaveURL(/#\/account\/acc_chq$/);
  await expect(page.getByTestId('low-acc_chq')).toBeHidden();

  // Lowering the minimum to the balance clears both warnings.
  await page.goto('./#/accounts');
  await page.getByTestId('acct-menu-acc_chq').locator('summary').click();
  await page.getByTestId('acct-menu-acc_chq-minimum').click();
  await page.getByTestId('acct-min-acc_chq').fill(working.toFixed(2));
  await page.getByTestId('acct-min-save-acc_chq').click();
  await expect(page.getByTestId('acct-low-acc_chq')).toHaveCount(0);
  await expect(page.getByTestId('acct-minimum-acc_chq')).toContainText('min');
  await expect(badge).toHaveCount(0);

  // An empty minimum stops watching the account.
  await page.getByTestId('acct-menu-acc_chq').locator('summary').click();
  await page.getByTestId('acct-menu-acc_chq-minimum').click();
  await page.getByTestId('acct-min-acc_chq').fill('');
  await page.getByTestId('acct-min-save-acc_chq').click();
  await expect(page.getByTestId('acct-minimum-acc_chq')).toHaveCount(0);
});

test('a row menu closes on a click outside it, on opening another, and on Escape', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  const cardUp = page.getByTestId('acct-menu-acc_card-up');
  const chqUp = page.getByTestId('acct-menu-acc_chq-up');
  await page.getByTestId('acct-menu-acc_card').locator('summary').click();
  await expect(cardUp).toBeVisible();
  await page.locator('nav .brand').click();
  await expect(cardUp).toBeHidden();

  await page.getByTestId('acct-menu-acc_card').locator('summary').click();
  await expect(cardUp).toBeVisible();
  await page.getByTestId('acct-menu-acc_chq').locator('summary').click();
  await expect(chqUp).toBeVisible();
  await expect(cardUp).toBeHidden();

  await page.keyboard.press('Escape');
  await expect(chqUp).toBeHidden();
  // A click inside the open menu still reaches its item.
  await page.getByTestId('acct-menu-acc_card').locator('summary').click();
  await cardUp.click();
  await expect(page.locator('table').first().locator('tbody tr').first()).toHaveAttribute('data-testid', 'acct-acc_card');
});

test('rename and close an account; Import from a ledger preselects that account', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('acct-menu-acc_card').locator('summary').click();
  await page.getByTestId('acct-menu-acc_card-rename').click();
  await page.getByTestId('acct-rename-acc_card').fill('Visa');
  await page.getByTestId('acct-rename-acc_card').press('Enter');
  await expect(page.getByTestId('acct-acc_card')).toContainText('Visa');
  await page.getByTestId('acct-menu-acc_chq').locator('summary').click();
  await page.getByTestId('acct-menu-acc_chq-kind').click();
  await page.getByTestId('acct-kind-acc_chq').selectOption('savings');
  await page.getByTestId('acct-kind-save-acc_chq').click();
  await expect(page.getByTestId('acct-acc_chq')).toContainText('savings');
  await expect(page.getByTestId('acct-total-budget')).toHaveText('$5,369.00');
  // Taking an account off budget moves its balance out of the budget totals.
  await page.getByTestId('acct-menu-acc_card').locator('summary').click();
  await page.getByTestId('acct-menu-acc_card-kind').click();
  await page.getByTestId('acct-onbudget-acc_card').uncheck();
  await page.getByTestId('acct-kind-save-acc_card').click();
  await expect(page.getByTestId('acct-total-budget')).toHaveText('$6,170.00');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('acct-total-budget')).toHaveText('$5,369.00');
  await page.getByTestId('acct-menu-acc_inv').locator('summary').click();
  await page.getByTestId('acct-menu-acc_inv-close').click();
  await expect(page.getByTestId('acct-acc_inv')).toHaveCount(0);
  await page.getByTestId('show-closed').check();
  await expect(page.getByTestId('acct-acc_inv')).toHaveClass(/closed/);

  await page.goto('./#/account/acc_chq');
  await page.getByTestId('import-here').click();
  await expect(page).toHaveURL(/#\/import\/acc_chq$/);
  await expect(page.locator('h2', { hasText: 'Import' })).toContainText('into Chequing');
});

test('a far-side row edits the owning transaction', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/account/acc_card');
  await page.getByTestId('ledger-working').waitFor();
  await page.getByTestId('row-seed_t10:0').click();
  await expect(page.getByTestId('editor')).toContainText('Entered in Chequing');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('380.00');
  await page.getByTestId('ed-memo').fill('card payment');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('row-seed_t10:0')).toContainText('card payment');
});

test('a row editor closes on a click outside it, and stays open with a prompt while it holds changes', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-accounts').click();
  await page.getByTestId('acct-acc_card').click();

  await page.getByTestId('row-seed_t15').click();
  await expect(page.getByTestId('editor')).toHaveCount(1);
  await page.getByTestId('ledger-working').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // Its own row still closes it, rather than closing and opening again.
  await page.getByTestId('row-seed_t15').click();
  await page.getByTestId('row-seed_t15').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  await page.getByTestId('row-seed_t15').click();
  await page.getByTestId('ed-memo').fill('changed');
  await page.getByTestId('ledger-working').click();
  await expect(page.getByTestId('editor')).toHaveCount(1);
  await expect(page.getByTestId('ed-unsaved')).toHaveText('Save or cancel your changes first.');
  // A click on another row does not open it over the changes.
  await page.getByTestId('row-seed_t14').click();
  await expect(page.getByTestId('editor')).toHaveCount(1);
  await expect(page.getByTestId('ed-memo')).toHaveValue('changed');
  await page.getByTestId('ed-cancel').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // The add-transaction editor closes the same way.
  await page.getByTestId('add-tx').click();
  await expect(page.getByTestId('editor')).toHaveCount(1);
  await page.getByTestId('ledger-working').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // Quick add's entry form is the page itself: a click outside it leaves it alone.
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-payee').fill('Corner Shop');
  await page.locator('h2').first().click();
  await expect(page.getByTestId('editor')).toHaveCount(1);
  await expect(page.getByTestId('ed-unsaved')).toHaveCount(0);
});

test('bulk payee merges like Review and says what else moves', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-accounts').click();
  await page.getByTestId('acct-acc_card').click();
  await page.getByTestId('sel-seed_t13').check();
  await page.getByTestId('sel-seed_t15').check();
  await expect(page.getByTestId('bulk-payee-apply')).toBeDisabled();
  // The rows' own payee changes nothing, so there is nothing else to move.
  await page.getByTestId('bulk-payee').fill('Grocer');
  await expect(page.getByTestId('bulk-payee-note')).toHaveCount(0);
  await page.getByTestId('bulk-payee').fill('Arcade');
  // The seed's Grocer has two more rows: one on this card, one in Chequing.
  await expect(page.getByTestId('bulk-payee-note')).toHaveText('Also moves 2 other rows from this payee');
  await expect(page.getByTestId('bulk-payee-apply')).toHaveText('Set payee of 2 rows');
  await page.getByTestId('bulk-payee-apply').click();
  await expect(page.getByTestId('undo-toast')).toContainText('Set the payee of 2 rows, and moved 2 others');
  await expect(page.getByTestId('row-seed_t13')).toContainText('Arcade');
  await expect(page.getByTestId('row-seed_t15')).toContainText('Arcade');
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  // A row of the old payee in another account moves too, and one undo puts everything back.
  await page.getByTestId('nav-accounts').click();
  await page.getByTestId('acct-acc_chq').click();
  await expect(page.getByTestId('row-seed_t3')).toContainText('Arcade');
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('row-seed_t3')).toContainText('Grocer');
  await page.getByTestId('nav-accounts').click();
  await page.getByTestId('acct-acc_card').click();
  await expect(page.getByTestId('row-seed_t13')).toContainText('Grocer');
});

test('ledger rows can be selected to change category, mark cleared or delete together', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-accounts').click();
  await page.getByTestId('acct-acc_card').click();
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);

  // A tick selects without opening the row's editor.
  await page.getByTestId('sel-seed_t14').check();
  await page.getByTestId('sel-seed_t15').check();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await expect(page.getByTestId('bulk-count')).toHaveText('2 selected');
  await pick(page.getByTestId('bulk-target'), 'cat:cat_fun');
  await page.getByTestId('bulk-apply').click();
  await expect(page.getByTestId('undo-toast')).toContainText('Changed 2 rows');
  await expect(page.getByTestId('row-seed_t14')).toContainText('Fun');
  await expect(page.getByTestId('row-seed_t15')).toContainText('Fun');
  await expect(page.getByTestId('row-seed_t13')).toContainText('Groceries');
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);

  // The far side of a transfer keeps its own lines.
  await page.getByTestId('sel-seed_t10:0').check();
  await page.getByTestId('sel-seed_t13').check();
  await pick(page.getByTestId('bulk-target'), 'cat:cat_fun');
  await expect(page.getByTestId('bulk-apply')).toHaveText('Change category of 1 row');
  await expect(page.getByTestId('bulk-left-alone')).toContainText('1 selected row');
  await page.getByTestId('bulk-clear').click();
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);

  // Select all, then mark uncleared and cleared: the transfer's side in this account follows.
  await page.getByTestId('sel-all').check();
  const n = await page.locator('[data-testid^="sel-seed_"]').count();
  await expect(page.getByTestId('bulk-count')).toHaveText(`${n} selected`);
  await page.getByTestId('bulk-uncleared').click();
  await expect(page.getByTestId('clr-seed_t10:0')).toHaveText('○');
  await expect(page.getByTestId('clr-seed_t13')).toHaveText('○');
  await page.getByTestId('sel-all').check();
  await page.getByTestId('bulk-cleared').click();
  await expect(page.getByTestId('clr-seed_t10:0')).toHaveText('●');
  await expect(page.getByTestId('clr-seed_t14')).toHaveText('●');
  await expect(page.getByTestId('undo-toast')).toContainText(`Marked ${n} rows cleared`);

  // Delete asks for a second click, and one undo brings both back.
  await page.getByTestId('sel-seed_t14').check();
  await page.getByTestId('sel-seed_t15').check();
  await page.getByTestId('bulk-delete').click();
  await expect(page.getByTestId('bulk-delete')).toHaveText('Delete 2 rows? Click again');
  // A change of ticks asks again, even where a click does not move focus off the button (Safari).
  await page.getByTestId('sel-seed_t13').dispatchEvent('click');
  await expect(page.getByTestId('bulk-delete')).toHaveText('Delete');
  await page.getByTestId('sel-seed_t13').dispatchEvent('click');
  await page.getByTestId('bulk-delete').click();
  await expect(page.getByTestId('bulk-delete')).toHaveText('Delete 2 rows? Click again');
  await expect(page.getByTestId('row-seed_t14')).toHaveCount(1);
  await page.getByTestId('bulk-delete').click();
  await expect(page.getByTestId('row-seed_t14')).toHaveCount(0);
  await expect(page.getByTestId('row-seed_t15')).toHaveCount(0);
  await expect(page.getByTestId('row-seed_t13')).toHaveCount(1);
  await page.getByTestId('undo-toast-button').click();
  await expect(page.getByTestId('row-seed_t14')).toHaveCount(1);
  await expect(page.getByTestId('row-seed_t15')).toHaveCount(1);
});
