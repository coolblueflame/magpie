import { expect, test, type Page } from '@playwright/test';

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

test('charts render from the seed, hover shows a tooltip, and every chart has a table twin', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-charts').click();
  await expect(page.getByTestId('chart-networth').locator('svg')).toBeVisible();
  await expect(page.getByTestId('chart-flow').locator('svg')).toBeVisible();
  await expect(page.getByTestId('chart-invest').locator('svg')).toBeVisible();

  const net = page.getByTestId('chart-networth');
  await net.locator('svg').hover({ position: { x: 500, y: 100 } });
  await expect(page.getByTestId('chart-networth-tip')).toContainText('Total');
  await page.getByTestId('chart-networth-table-toggle').click();
  const rows = page.getByTestId('chart-networth-table').locator('tbody tr');
  await expect(rows).toHaveCount(24);
  await expect(rows.last()).toContainText('$5,869.00');

  await page.getByTestId('range-12').click();
  await page.getByTestId('chart-flow-table-toggle').click();
  await expect(page.getByTestId('chart-flow-table').locator('tbody tr')).toHaveCount(12);
  await expect(page.getByTestId('chart-flow-table').locator('tbody tr').last()).toContainText('$4,000.00');

  await expect(page.getByTestId('chart-category-pick')).toHaveValue('cat_groc');   // first category in budget order
  await expect(page.getByTestId('chart-category-pick').locator('optgroup')).toHaveCount(2);
  await page.getByTestId('chart-category-pick').selectOption('cat_groc');
  await page.getByTestId('chart-category-table-toggle').click();
  await expect(page.getByTestId('chart-category-table').locator('tbody tr').last()).toContainText('$123.45');
  await expect(page.getByTestId('chart-category')).toContainText('Goal $600.00');
});

test('categories side by side on one scale, chosen by ticking; assigned against spent for a category or the whole budget', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-charts').click();
  // Every seed category spent something in 24 months; the most spent comes first.
  const multiples = page.getByTestId('chart-multiples').locator('figure');
  await expect(multiples).toHaveCount(5);
  await expect(multiples.first()).toHaveAttribute('data-testid', 'chart-multi-cat_rent');
  await page.getByTestId('multiples-pick').locator('summary').click();
  await page.getByTestId('multiples-cat-cat_rent').uncheck();
  await expect(page.getByTestId('chart-multi-cat_rent')).toHaveCount(0);
  await expect(multiples).toHaveCount(4);
  await page.getByTestId('multiples-cat-cat_rent').check();
  await expect(page.getByTestId('chart-multi-cat_rent')).toBeVisible();
  // One scale: every small chart's top tick is the same.
  const tops = await page.getByTestId('chart-multiples').locator('figure').evaluateAll((fs) => fs.map((f) => [...f.querySelectorAll('text.axis')].map((t) => t.textContent).filter((t) => t?.startsWith('$')).pop()));
  expect(new Set(tops).size).toBe(1);

  await page.getByTestId('chart-assigned-table-toggle').click();
  const last = page.getByTestId('chart-assigned-table').locator('tbody tr').last();
  // Whole budget this month: Groceries 600.00 and Rent 1,500.00 assigned; 123.45 and 1,500.00 spent.
  await expect(last).toContainText('$2,100.00');
  await expect(last).toContainText('$1,623.45');
  await page.getByTestId('chart-assigned-pick').selectOption('cat_groc');
  await expect(last).toContainText('$600.00');
  await expect(last).toContainText('$123.45');
});
