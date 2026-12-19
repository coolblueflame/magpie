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

/** The amount column of every listed row, top to bottom. */
const amounts = (page: Page) => page.locator('[data-testid^="cv-row-"] td.money').allTextContents();

test("a category name opens its transactions for the budget's month, then any month or all time", async ({ page }) => {
  await resetWithSeed(page);
  const activity = await page.getByTestId('activity-cat_groc').textContent();
  // The app's month is local time, as Magpie's own currentMonth is.
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  await page.getByTestId('cat-open-cat_groc').click();
  await expect(page).toHaveURL(new RegExp(`#/category/cat_groc/${month}$`));
  await expect(page.getByTestId('cv-title')).toHaveText('Groceries');
  await expect.poll(() => amounts(page)).toEqual(['-$123.45']);
  await expect(page.getByTestId('cv-total')).toHaveText(activity!);
  await expect(page.getByTestId('cv-lifetime')).toHaveText('-$1,193.45');

  await page.getByTestId('cv-prev').click();
  await expect(page).not.toHaveURL(new RegExp(`${month}$`));
  await expect.poll(() => amounts(page)).toEqual(['-$620.00']);

  await page.getByTestId('cv-all').click();
  await expect(page).toHaveURL(/#\/category\/cat_groc$/);
  await expect.poll(() => amounts(page)).toEqual(['-$123.45', '-$620.00', '-$450.00']);
  await expect(page.getByTestId('cv-total')).toHaveText('-$1,193.45');
  await page.reload();
  await expect.poll(() => amounts(page)).toEqual(['-$123.45', '-$620.00', '-$450.00']);
});

test('a row opens the editor; moving it to another category takes it off the list', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/category/cat_groc');
  await page.locator('[data-testid^="cv-row-"]', { hasText: '-$620.00' }).click();
  await pick(page.getByTestId('ed-target'), 'cat:cat_fun');
  await page.getByTestId('ed-save').click();
  await expect.poll(() => amounts(page)).toEqual(['-$123.45', '-$450.00']);
  await expect(page.getByTestId('cv-total')).toHaveText('-$573.45');
});

test('ticks stay with their month, and a click beside a checkbox ticks nothing and opens nothing', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('cat-open-cat_groc').click();
  const row = page.locator('[data-testid^="cv-row-"]').first();
  const box = row.locator('input[type="checkbox"]');
  await row.locator('td.pick').click({ position: { x: 2, y: 2 } });
  await expect(page.getByTestId('ed-save')).toHaveCount(0);
  await box.check();
  await page.getByTestId('cv-prev').click();
  await expect.poll(() => amounts(page)).toEqual(['-$620.00']);
  await page.getByTestId('cv-next').click();
  await expect.poll(() => amounts(page)).toEqual(['-$123.45']);
  await expect(box).not.toBeChecked();
});

test('a transfer to a tracking account reads from the budget side', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/category/cat_save');
  const row = page.locator('[data-testid^="cv-row-"]', { hasText: '-$500.00' });
  await expect(row).toContainText('Chequing');
  await expect(row).toContainText('Transfer: Brokerage');
});

test("a category that doesn't exist says so", async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/category/nope');
  await expect(page.getByTestId('cv-missing')).toBeVisible();
  await page.getByTestId('cv-missing').getByRole('link').click();
  await expect(page.getByTestId('rta')).toBeVisible();
});

test('a hidden category still opens', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('menu-cat_fun').locator('summary').click();
  await page.getByTestId('menu-cat_fun-hide').click();
  await expect(page.getByTestId('cat-row-cat_fun')).toHaveCount(0);
  await page.goto('./#/category/cat_fun');
  await expect(page.getByTestId('cv-title')).toHaveText('Fun');
  await expect.poll(() => amounts(page)).toEqual(['-$200.00']);
});

test('All time shows the latest 200 rows, with Show more for the rest', async ({ page }) => {
  await resetWithSeed(page);
  // 250 synthetic grocery rows, copied from a seed row into the database, then a reload reads them.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('magpie');
    req.onsuccess = () => {
      const tx = req.result.transaction('transactions', 'readwrite');
      const store = tx.objectStore('transactions');
      const all = store.getAll();
      all.onsuccess = () => {
        const base = (all.result as { lines: { categoryId?: string }[] }[]).find((t) => t.lines.length === 1 && t.lines[0]!.categoryId === 'cat_groc')!;
        for (let i = 0; i < 250; i++) store.put({ ...base, id: `bulk_${i}`, externalId: undefined, date: `2020-01-${String(1 + (i % 28)).padStart(2, '0')}` });
      };
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload();
  await page.getByTestId('rta').waitFor();
  await page.getByTestId('cat-open-cat_groc').click();
  await page.getByTestId('cv-all').click();
  const rows = page.locator('[data-testid^="cv-row-"]');
  await expect(rows).toHaveCount(200);
  await expect(page.getByTestId('cv-more')).toContainText('more of');
  await page.getByTestId('cv-more').click();
  await expect(page.getByTestId('cv-more')).toHaveCount(0);
  expect(await rows.count()).toBeGreaterThan(250);
});
