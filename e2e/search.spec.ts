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

test('change all shown: ticked rows become one target in one undo entry', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-search').fill('landlord');
  await page.getByTestId('nav-search').press('Enter');
  const hits = page.locator('[data-testid^="hit-"]');
  await expect(hits.first()).toContainText('Rent');
  const n = await hits.count();
  expect(n).toBeGreaterThan(1);
  for (let i = 0; i < n; i++) await expect(hits.nth(i)).toContainText('Rent');

  await page.getByTestId('bulk-open').click();
  // Unticking a row keeps it out, and the tick box does not open the ledger.
  const keep = hits.first();
  await keep.locator('[data-testid^="pick-"]').uncheck();
  await expect(page).toHaveURL(/#\/search\/landlord$/);
  await pick(page.getByTestId('bulk-target'), 'xfer:acc_inv');
  // A budget account sending to an off-budget one needs the budget category too.
  await expect(page.getByTestId('bulk-apply')).toBeDisabled();
  await pick(page.getByTestId('bulk-xfer-category'), 'cat:cat_save');
  await expect(page.getByTestId('bulk-apply')).toHaveText(`Change category of ${n - 1} rows`);
  await page.getByTestId('bulk-apply').click();
  await expect(page.getByTestId('bulk-apply')).toHaveText(`Change category of ${n - 1} rows? Click again`);
  await page.getByTestId('bulk-apply').click();

  await expect(keep).toContainText('Rent');
  for (let i = 1; i < n; i++) await expect(hits.nth(i)).toContainText('Transfer:');
  await page.keyboard.press('ControlOrMeta+z');
  for (let i = 0; i < n; i++) await expect(hits.nth(i)).toContainText('Rent');
});

test('search from the nav: / focuses, Enter searches, results open the owning ledger', async ({ page }) => {
  await resetWithSeed(page);
  await page.locator('body').press('/');
  await expect(page.getByTestId('nav-search')).toBeFocused();
  await page.getByTestId('nav-search').fill('grocer');
  await page.getByTestId('nav-search').press('Enter');
  await expect(page).toHaveURL(/#\/search\/grocer$/);
  const hits = page.locator('[data-testid^="hit-"]');
  await expect(hits.first()).toContainText('Grocer');
  const n = await hits.count();
  expect(n).toBeGreaterThan(1);
  for (let i = 0; i < n; i++) await expect(hits.nth(i)).toContainText('Grocer');

  // Live narrowing while on the results screen: an amount that only one grocer row has.
  await page.getByTestId('nav-search').fill('grocer 15.55');
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText('$15.55');

  await page.getByTestId('nav-search').fill('380');
  await page.getByTestId('nav-search').press('Enter');
  await expect(hits.first()).toContainText('Transfer:');
  await hits.first().click();
  await expect(page).toHaveURL(/#\/account\/acc_chq\/seed_t10$/);
  await expect(page.getByTestId('row-seed_t10')).toHaveClass(/focus/);
  await expect(page.getByTestId('row-seed_t10')).toBeInViewport();
  await expect(page.locator('tr.focus')).toHaveCount(1);

  // The same landing works from a typed URL, and the highlight follows the URL.
  await page.goto('./#/account/acc_chq/seed_t3');
  await expect(page.getByTestId('row-seed_t3')).toHaveClass(/focus/);
  await expect(page.getByTestId('row-seed_t10')).not.toHaveClass(/focus/);
  await page.goto('./#/account/acc_chq');
  await expect(page.getByTestId('ledger-working')).toBeVisible();
  await expect(page.locator('tr.focus')).toHaveCount(0);

  await page.getByTestId('nav-search').fill('nothing-like-this');
  await page.getByTestId('nav-search').press('Enter');
  await expect(page.getByTestId('search-empty')).toBeVisible();
});

test('change all shown also sets a payee, marks cleared and deletes the ticked rows', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-search').fill('arcade');
  await page.getByTestId('nav-search').press('Enter');
  const hits = page.locator('[data-testid^="hit-"]');
  await expect(hits.first()).toBeVisible();
  const n = await hits.count();
  await page.getByTestId('bulk-open').click();
  await expect(page.getByTestId('bulk-count')).toHaveText(`${n} selected`);
  await page.getByTestId('bulk-uncleared').click();
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  await page.getByTestId('bulk-open').click();
  await page.getByTestId('bulk-delete').click();
  await expect(page.getByTestId('bulk-delete')).toHaveText(`Delete ${n} ${n === 1 ? 'row' : 'rows'}? Click again`);
  await page.getByTestId('bulk-delete').click();
  await expect(page.getByTestId('search-empty')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(hits).toHaveCount(n);
  // A new search starts unticked, with nothing typed carried over.
  await page.getByTestId('bulk-open').click();
  await page.getByTestId('bulk-payee').fill('Arcade');
  await page.getByTestId('nav-search').fill('grocer');
  await page.getByTestId('nav-search').press('Enter');
  await expect(page.getByTestId('search-count')).toContainText('grocer');
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  await expect(page.getByTestId('bulk-open')).toBeVisible();
  // Unticking every row still leaves a way out.
  await page.getByTestId('bulk-open').click();
  for (const box of await page.locator('[data-testid^="pick-"]').all()) await box.uncheck();
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  await page.getByTestId('bulk-cancel').click();
  await expect(page.locator('[data-testid^="pick-"]')).toHaveCount(0);
});
