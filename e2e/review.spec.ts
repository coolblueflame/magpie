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

test('the review queue pre-fills from payee history and confirms one by one or in bulk', async ({ page }) => {
  await resetWithSeed(page);
  await expect(page.getByTestId('nav-review-count')).toHaveText('2');
  await page.getByTestId('nav-review').click();
  await expect(page.getByTestId('rv-count')).toHaveText('2 to categorise');
  await expect(page.getByTestId('rv-seed_t15')).toHaveClass(/prefilled/);
  await expect(page.getByTestId('rv-target-seed_t15')).toHaveValue('cat:cat_groc');
  await expect(page.getByTestId('rv-seed_t14')).not.toHaveClass(/prefilled/);

  await page.getByTestId('rv-confirm-seed_t14').click();
  await expect(page.getByTestId('rv-error')).toContainText('category');
  await page.getByTestId('rv-target-seed_t14').selectOption('cat:cat_fun');
  await page.getByTestId('rv-confirm-seed_t14').click();
  await expect(page.getByTestId('rv-seed_t14')).toHaveCount(0);

  await page.getByTestId('confirm-prefilled').click();
  await expect(page.getByTestId('confirm-prefilled')).toHaveText('Confirm 1 pre-filled rows?');
  await page.getByTestId('confirm-prefilled').click();
  await expect(page.getByTestId('rv-empty')).toBeVisible();
  await expect(page.getByTestId('nav-review-count')).toHaveCount(0);

  await page.goto('./#/');
  await page.getByTestId('rta').waitFor();
  await expect(page.getByTestId('uncategorised')).toHaveCount(0);
  await expect(page.getByTestId('available-cat_groc')).toHaveText('$591.00');
  await expect(page.getByTestId('available-cat_fun')).toHaveText('$58.00');
  await expect(page.getByTestId('rta')).toHaveText('$4,000.00');
});

test('a review row\'s payee and memo can be changed in place, and a known payee pre-fills its category', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-review').click();
  await expect(page.getByTestId('rv-seed_t14')).not.toHaveClass(/prefilled/);
  await expect(page.getByTestId('rv-payee-seed_t14')).toHaveValue('Mystery');

  await page.getByTestId('rv-payee-seed_t14').fill('Grocer');
  await page.getByTestId('rv-payee-seed_t14').press('Tab');
  await expect(page.getByTestId('undo-toast')).toContainText('Merged Mystery into Grocer (1 row)');
  await expect(page.getByTestId('rv-seed_t14')).toHaveClass(/prefilled/);
  await expect(page.getByTestId('rv-target-seed_t14')).toHaveValue('cat:cat_groc');

  await page.getByTestId('rv-memo-seed_t14').fill('Birthday cake');
  await page.getByTestId('rv-memo-seed_t14').press('Enter');
  await expect(page.getByTestId('undo-toast')).toContainText('Changed memo');
  await page.reload();
  await expect(page.getByTestId('rv-payee-seed_t14')).toHaveValue('Grocer');
  await expect(page.getByTestId('rv-memo-seed_t14')).toHaveValue('Birthday cake');
  // Escape puts the stored memo back and saves nothing.
  await page.getByTestId('rv-memo-seed_t14').fill('typo');
  await page.getByTestId('rv-memo-seed_t14').press('Escape');
  await expect(page.getByTestId('rv-memo-seed_t14')).toHaveValue('Birthday cake');
  await page.reload();
  await expect(page.getByTestId('rv-memo-seed_t14')).toHaveValue('Birthday cake');
  // The other row is untouched.
  await expect(page.getByTestId('rv-memo-seed_t15')).toHaveValue('');

  // A new name takes the old payee's place on every row: seed_t14 was merged into Grocer above.
  await page.getByTestId('rv-payee-seed_t15').fill('Corner Shop');
  await page.getByTestId('rv-payee-seed_t15').press('Enter');
  await expect(page.getByTestId('undo-toast')).toContainText('Merged Grocer into Corner Shop (5 rows)');
  await expect(page.getByTestId('rv-payee-seed_t14')).toHaveValue('Corner Shop');
  await page.getByTestId('nav-payees').click();
  await expect(page.getByText('Corner Shop', { exact: true })).toBeVisible();
  await expect(page.getByText('Grocer', { exact: true })).toHaveCount(0);
});

test('a review row sent to a tracking account takes its budget category there', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-review').click();

  // A transfer between two budget accounts needs no category.
  await page.getByTestId('rv-target-seed_t14').selectOption('xfer:acc_chq');
  await expect(page.getByTestId('rv-xfer-category-seed_t14')).toHaveCount(0);

  await page.getByTestId('rv-target-seed_t14').selectOption('xfer:acc_inv');
  await expect(page.getByTestId('rv-xfer-category-seed_t14')).toBeVisible();
  await page.getByTestId('rv-xfer-category-seed_t14').selectOption('cat:cat_save');
  await page.getByTestId('rv-confirm-seed_t14').click();
  await expect(page.getByTestId('rv-seed_t14')).toHaveCount(0);
  await expect(page.getByTestId('rv-seed_t15')).toHaveCount(1);

  await page.goto('./#/account/acc_card');
  await expect(page.getByTestId('row-seed_t14')).toContainText('Brokerage');
  await page.getByTestId('row-seed_t14').click();
  await expect(page.getByTestId('ed-target')).toHaveValue('xfer:acc_inv');
  await expect(page.getByTestId('ed-xfer-category')).toHaveValue('cat:cat_save');
});
