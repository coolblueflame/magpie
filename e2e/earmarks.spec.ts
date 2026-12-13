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

test('earmarks: split a tracking account, follow a price move, move between buckets, stop, with undo', async ({ page }) => {
  await resetWithSeed(page);
  // Budget accounts give every dollar a job already; only tracking accounts offer earmarks.
  await page.goto('./#/account/acc_chq');
  await expect(page.getByTestId('ledger-working')).toBeVisible();
  await expect(page.getByTestId('ear-open')).toHaveCount(0);

  await page.goto('./#/account/acc_inv');
  await expect(page.getByTestId('ledger-working')).toHaveText('$500.00');
  await page.getByTestId('ear-open').click();
  await expect(page.getByTestId('ear-start-balance')).toHaveText('$500.00');
  await page.getByTestId('ear-line-goal-0').selectOption('cat_save');
  await page.getByTestId('ear-line-amount-0').fill('300');
  await page.getByTestId('ear-add-line').click();
  await page.getByTestId('ear-line-goal-1').selectOption('cat_fun');
  await page.getByTestId('ear-line-amount-1').fill('50');
  await expect(page.getByTestId('ear-start-left')).toHaveText('$150.00');
  await page.getByTestId('ear-start-save').click();

  const goal = (c: string) => page.getByTestId(`ear-goal-${c}`);
  await expect(goal('cat_save')).toContainText('$300.00');
  await expect(goal('cat_fun')).toContainText('$50.00');
  await expect(page.getByTestId('ear-unassigned')).toContainText('$150.00');

  // A price move of +$100 grows every bucket by 20%.
  await page.getByTestId('set-balance').click();
  await page.getByTestId('sb-amount').fill('600');
  await page.getByTestId('sb-save').click();
  await expect(goal('cat_save')).toContainText('$360.00');
  await expect(goal('cat_fun')).toContainText('$60.00');
  await expect(page.getByTestId('ear-unassigned')).toContainText('$180.00');

  await page.getByTestId('ear-move-open').click();
  await page.getByTestId('ear-move-from').selectOption('cat_fun');
  await page.getByTestId('ear-move-to').selectOption('');
  await page.getByTestId('ear-move-amount').fill('60');
  await page.getByTestId('ear-move-save').click();
  await expect(goal('cat_fun')).toContainText('$0.00');
  await expect(page.getByTestId('ear-error')).toHaveCount(0);
  await expect(page.getByTestId('ear-unassigned')).toContainText('$240.00');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(goal('cat_fun')).toContainText('$60.00');

  await page.getByTestId('ear-stop').click();
  await expect(page.getByTestId('ear-stop')).toHaveText('Stop earmarking? Click again');
  await page.getByTestId('ear-stop').click();
  await expect(page.getByTestId('ear-open')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(goal('cat_save')).toContainText('$360.00');
});
