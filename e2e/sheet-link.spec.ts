import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fakeScript } from '../src/lib/sheetlink/fakeScript';
import { ID_COL } from '../src/lib/domain/sheetLinkFixture';
import type { ApplyRequest, ReadRequest } from '../src/lib/sheetlink/protocol';

const SCRIPT_URL = 'https://script.google.com/macros/s/test-deployment/exec';
const YEAR = String(new Date().getFullYear());
const MONTH = String(new Date().getMonth() + 1).padStart(2, '0');
const MON = new Date().toLocaleString('en-US', { month: 'short' });

/** Routes the script's web address to an in-memory sheet; the page talks to it as it would to Google. */
async function installSheet(context: BrowserContext, expected = 'test-secret') {
  const sheet = fakeScript({ expected });
  await context.route('https://script.google.com/**', async (route) => {
    const res = await sheet.handle(JSON.parse(route.request().postData() ?? '{}') as ReadRequest | ApplyRequest);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(res) });
  });
  return sheet;
}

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

/** Seed data, a Partner person account, and the sheet connected with the user's Paid column first. */
async function connected(page: Page, context: BrowserContext) {
  const sheet = await installSheet(context);
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Partner');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  await page.goto('./#/settings');
  await page.getByTestId('sheet-person').selectOption({ label: 'Partner' });
  await page.getByTestId('sheet-mine-first').check();
  await page.getByTestId('sheet-url').fill(SCRIPT_URL);
  await page.getByTestId('sheet-secret').fill('test-secret');
  await page.getByTestId('sheet-connect').click();
  await expect(page.getByTestId('sheet-status')).toContainText('idle');
  await expect(page.getByTestId('nav-sheet')).toBeVisible();
  return sheet;
}

/** The sheet row Magpie wrote for a transaction: its six input cells. */
const rowFor = (sheet: ReturnType<typeof fakeScript>, txId: string) =>
  sheet.tab(YEAR).find((r) => r[ID_COL] === `mg_${txId}`)?.slice(0, 6);

async function shareGrocer(page: Page, percent: string) {
  await page.goto('./#/account/acc_card');
  await page.getByTestId('row-seed_t13').click();
  await page.getByTestId('ed-shared-person').selectOption({ label: 'Partner' });
  await page.getByTestId('ed-shared-percent').fill(percent);
  await expect(page.getByTestId('ed-shared-sheet-note')).toHaveText('Also writes this row to the shared sheet.');
  await page.getByTestId('ed-save').click();
}

test('connect, share a bank row, edit its percent, un-share: the sheet follows', async ({ page, context }) => {
  const sheet = await connected(page, context);
  await shareGrocer(page, '40');
  await expect.poll(() => rowFor(sheet, 'seed_t13'), { timeout: 10000 }).toEqual([`${MON} 3, ${YEAR}`, '$123.45', '$0.00', '40', 'Grocer', 'Groceries']);

  await page.getByTestId('row-seed_t13').click();
  await page.getByTestId('ed-shared-percent').fill('50');
  await page.getByTestId('ed-save').click();
  await expect.poll(() => rowFor(sheet, 'seed_t13')?.[3], { timeout: 10000 }).toBe('50');

  await page.getByTestId('row-seed_t13').click();
  await page.getByTestId('ed-shared-person').selectOption({ label: 'Not shared' });
  await page.getByTestId('ed-save').click();
  await expect.poll(() => rowFor(sheet, 'seed_t13'), { timeout: 10000 }).toBeUndefined();
  // The row is cleared, not left half-filled: no dated row remains besides the carry-over.
  expect(sheet.tab(YEAR).slice(1).filter((r) => r[0])).toEqual([]);
});

test('a partner row appears in the person account and in Review', async ({ page, context }) => {
  const sheet = await installSheet(context);
  sheet.type(YEAR, [`${MON} 5, ${YEAR}`, '$0.00', '$60.00', '35', 'Pet Store', 'Pets']);
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Partner');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  await page.goto('./#/settings');
  await page.getByTestId('sheet-person').selectOption({ label: 'Partner' });
  await page.getByTestId('sheet-url').fill(SCRIPT_URL);
  await page.getByTestId('sheet-secret').fill('test-secret');
  await page.getByTestId('sheet-connect').click();
  await expect(page.getByTestId('sheet-status')).toContainText('idle');

  // The typed row got an ID, and the partner's share of it is in the person account.
  expect(sheet.tab(YEAR)[1]![ID_COL]).toMatch(/^sh_/);
  await page.getByTestId('nav-review').click();
  const row = page.locator('tr', { has: page.locator('input[title="Pet Store"]') });
  await expect(row).toContainText('Partner');
  await expect(row).toContainText(`${YEAR}-${MONTH}-05`);
  await expect(row).toContainText('-$39.00');

  // Its receipt comes from the sheet, so editing it in the ledger offers no receipt fields.
  await page.getByTestId('nav-accounts').click();
  await page.getByRole('button', { name: 'Partner', exact: true }).click();
  await page.locator('tr', { hasText: 'Pet Store' }).click();
  await expect(page.getByTestId('ed-memo')).toBeVisible();
  await expect(page.getByTestId('ed-receipt-total')).toHaveCount(0);
});

test("merging a receipt into a partner row writes the receipt's total and percent back to their row", async ({ page, context }) => {
  const sheet = await installSheet(context);
  sheet.type(YEAR, [`${MON} 5, ${YEAR}`, '$0.00', '$60.00', '35', 'Pet Store', 'Pets']);
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Partner');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  await page.goto('./#/settings');
  await page.getByTestId('sheet-person').selectOption({ label: 'Partner' });
  await page.getByTestId('sheet-url').fill(SCRIPT_URL);
  await page.getByTestId('sheet-secret').fill('test-secret');
  await page.getByTestId('sheet-connect').click();
  await expect(page.getByTestId('sheet-status')).toContainText('idle');

  // The receipt: a total of 80.00 at 50%, with a memo, a day after the partner's row.
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption({ label: 'Partner' });
  await page.getByTestId('ed-date').fill(`${YEAR}-${MONTH}-06`);
  await page.getByTestId('ed-receipt-total').fill('80.00');
  await page.getByTestId('ed-receipt-percent').fill('50');
  await page.getByTestId('ed-memo').fill('Food and treats');
  const nearby = page.getByTestId('ed-nearby').locator('li', { hasText: 'Pet Store' });
  // The partner's row shows the receipt behind it, not only the share.
  await expect(nearby).toContainText('of $60.00 at their 35%');
  await nearby.getByRole('button', { name: 'Merge' }).click();
  await expect(page.getByTestId('qa-skipped')).toContainText('merged');
  await expect(page.getByTestId('qa-skipped')).toContainText('of $80.00 at their 50%');

  // The partner's row now holds the receipt's total and percent; their date and text stay.
  await expect.poll(() => sheet.tab(YEAR)[1]!.slice(0, 6), { timeout: 10000 }).toEqual([`${MON} 5, ${YEAR}`, '$0.00', '$80.00', '50', 'Pet Store', 'Pets']);
  // And the merged row keeps what was typed once the sheet settles: the user's share and the memo.
  await page.getByTestId('nav-accounts').click();
  await page.getByRole('button', { name: 'Partner', exact: true }).click();
  const row = page.locator('tr', { hasText: 'Pet Store' });
  await expect(row).toContainText('-$40.00');
  await expect(row).toContainText('Food and treats');
  await expect(page.getByTestId('nav-sheet')).not.toContainText('error');
});

test('merging a receipt into a card row with a share chosen in quick add splits the row and writes it to the sheet', async ({ page, context }) => {
  const sheet = await connected(page, context);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption({ label: 'Card' });
  await page.getByTestId('ed-date').fill(`${YEAR}-${MONTH}-03`);
  await page.getByTestId('ed-outflow').fill('123.45');
  await page.getByTestId('ed-shared-person').selectOption({ label: 'Partner' });
  await page.getByTestId('ed-shared-percent').fill('40');
  await page.getByTestId('ed-nearby-seed_t13').getByRole('button', { name: 'Merge' }).click();
  await expect(page.getByTestId('qa-skipped')).toContainText('merged');

  await expect.poll(() => rowFor(sheet, 'seed_t13'), { timeout: 10000 }).toEqual([`${MON} 3, ${YEAR}`, '$123.45', '$0.00', '40', 'Grocer', 'Groceries']);
  await page.goto('./#/account/acc_card');
  await expect(page.getByTestId('shared-seed_t13')).toContainText('shared 40%');
});

test("a purchase the partner paid, added in quick add, is written as their row, and the sheet's numbers can be taken back", async ({ page, context }) => {
  const sheet = await connected(page, context);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption({ label: 'Partner' });
  await page.getByTestId('ed-date').fill(`${YEAR}-${MONTH}-04`);
  await page.getByTestId('ed-payee').fill('Pet Store');
  await page.getByTestId('ed-receipt-total').fill('60.00');
  await page.getByTestId('ed-receipt-percent').fill('40');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('36.00');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);

  // The user paid nothing; the partner paid the receipt total, at their percent.
  const hers = () => sheet.tab(YEAR).find((r) => r[ID_COL]?.startsWith('mg_') && r[4] === 'Pet Store');
  await expect.poll(() => hers()?.slice(0, 5), { timeout: 10000 }).toEqual([`${MON} 4, ${YEAR}`, '$0.00', '$60.00', '40', 'Pet Store']);

  // Changed in the sheet to a total of 80.00: Magpie takes the sheet's numbers, and the row holds the user's share of them.
  const id = hers()![ID_COL]!;
  hers()![2] = '$80.00';
  await page.goto('./#/settings');
  await page.getByTestId('sheet-refresh').click();
  await page.getByTestId('nav-review').click();
  const flag = page.getByTestId(`flag-changedInSheet-${id}`);
  await expect(flag).toContainText('$80.00');
  await expect(flag).toContainText('$60.00 · 40%');
  await page.getByTestId(`flag-use-sheet-${id}`).click();
  await expect(flag).toHaveCount(0);
  await page.getByTestId('nav-accounts').click();
  await page.getByRole('button', { name: 'Partner', exact: true }).click();
  await expect(page.locator('tr', { hasText: 'Pet Store' })).toContainText('-$48.00');
  await expect(page.getByTestId('nav-sheet')).not.toContainText('error');
});

test("a sheet-side edit shows Changed in the sheet, and Keep Magpie's writes Magpie's back", async ({ page, context }) => {
  const sheet = await connected(page, context);
  await shareGrocer(page, '40');
  await expect.poll(() => rowFor(sheet, 'seed_t13')?.[3], { timeout: 10000 }).toBe('40');

  sheet.tab(YEAR).find((r) => r[ID_COL] === 'mg_seed_t13')![3] = '25';
  await page.goto('./#/settings');
  await page.getByTestId('sheet-refresh').click();
  await page.getByTestId('nav-review').click();
  const flag = page.getByTestId('flag-changedInSheet-mg_seed_t13');
  await expect(flag).toContainText('Changed in the sheet');
  await expect(flag).toContainText('25%');
  await expect(flag).toContainText('40%');
  await page.getByTestId('flag-keep-mg_seed_t13').click();
  await expect.poll(() => rowFor(sheet, 'seed_t13')?.[3], { timeout: 10000 }).toBe('40');
  await expect(flag).toHaveCount(0);
});

test('a wrong secret is refused at connect, and a rotated one shows in the nav', async ({ page, context }) => {
  const sheet = await connected(page, context);
  await page.getByTestId('sheet-disconnect').click();
  await page.getByTestId('sheet-secret').fill('not-the-secret');
  await page.getByTestId('sheet-url').fill(SCRIPT_URL);
  await page.getByTestId('sheet-connect').click();
  await expect(page.getByTestId('sheet-error')).toContainText('refused the secret');
  await expect(page.getByTestId('sheet-status')).toHaveCount(0);

  await page.getByTestId('sheet-secret').fill('test-secret');
  await page.getByTestId('sheet-connect').click();
  await expect(page.getByTestId('sheet-status')).toContainText('idle');
  sheet.state.expected = 'rotated';
  await page.getByTestId('sheet-refresh').click();
  await expect(page.getByTestId('nav-sheet')).toContainText('Sheet error');
  await expect(page.getByTestId('nav-sheet')).toHaveAttribute('title', /refused the secret/);
});

test("a row typed with a date Magpie can't read shows in Review until it is fixed", async ({ page, context }) => {
  const sheet = await connected(page, context);
  sheet.type(YEAR, ['Sept 29', '$0.00', '$162.96', '35', 'Vet', '']);
  await page.getByTestId('sheet-refresh').click();
  await page.getByTestId('nav-review').click();
  const flag = page.getByTestId(`flag-unreadable-${YEAR}-3`);
  await expect(flag).toContainText(`Row 3 of the ${YEAR} tab (Vet) has a date Magpie can't read: "Sept 29".`);

  // Fixed in the sheet: the flag clears and the row comes in like any other.
  sheet.tab(YEAR)[1]![0] = `${MON} 5, ${YEAR}`;
  await page.goto('./#/settings');
  await page.getByTestId('sheet-refresh').click();
  await expect(page.getByTestId('sheet-status')).toContainText('idle');
  await page.getByTestId('nav-review').click();
  await expect(flag).toHaveCount(0);
  await expect(page.locator('tr', { has: page.locator('input[title="Vet"]') })).toContainText('Partner');
});
