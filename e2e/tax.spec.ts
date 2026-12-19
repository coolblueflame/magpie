import { expect, test, type Page } from '@playwright/test';
import { pick } from './picker';

async function resetWithSeed(page: Page) {
  await page.goto('./');
  await page.evaluate(() => new Promise<void>((resolve) => {
    localStorage.clear();
    localStorage.setItem('magpie:seed', '1');
    const req = indexedDB.deleteDatabase('magpie');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }));
  await page.reload();
  await page.getByTestId('rta').waitFor();
}

/** Opens the newest row on the Groceries category view in its editor. */
async function openGroceriesRow(page: Page) {
  await page.goto('./#/');
  await page.getByTestId('cat-open-cat_groc').click();
  await page.locator('[data-testid^="cv-row-"]').first().locator('td.date').click();
  await expect(page.getByTestId('ed-save')).toBeVisible();
}

test('tax typed in the editor is kept and shown again', async ({ page }) => {
  await resetWithSeed(page);
  await openGroceriesRow(page);
  await expect(page.getByTestId('ed-gst')).toHaveCount(0);
  await page.getByTestId('ed-tax').click();
  await page.getByTestId('ed-gst').fill('2.45');
  await page.getByTestId('ed-pst').fill('2.94');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('ed-save')).toHaveCount(0);
  await openGroceriesRow(page);
  await expect(page.getByTestId('ed-gst')).toHaveValue('2.45');
  await expect(page.getByTestId('ed-pst')).toHaveValue('2.94');
});

test('a split line carries its own tax', async ({ page }) => {
  await resetWithSeed(page);
  await openGroceriesRow(page);
  const whole = Math.round(Number(await page.getByTestId('ed-outflow').inputValue()) * 100);
  await page.getByTestId('ed-split').click();
  await page.getByTestId('ed-line-0-amount').fill(((whole - 100) / 100).toFixed(2));
  await page.getByTestId('ed-line-1-amount').fill('1.00');
  await pick(page.getByTestId('ed-line-1-target'), 'cat:cat_fun');
  await page.getByTestId('ed-tax').click();
  await page.getByTestId('ed-line-0-gst').fill('2.45');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('ed-save')).toHaveCount(0);
  await openGroceriesRow(page);
  await expect(page.getByTestId('ed-line-0-gst')).toHaveValue('2.45');
  await expect(page.getByTestId('ed-line-1-gst')).toHaveValue('');
});

test('tax over the amount is refused', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-outflow').fill('5.00');
  await pick(page.getByTestId('ed-target'), 'cat:cat_fun');
  await page.getByTestId('ed-tax').click();
  await page.getByTestId('ed-gst').fill('4.00');
  await page.getByTestId('ed-pst').fill('2.00');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('ed-error')).toContainText('GST and PST add up to more than the amount.');
});

test('a category that keeps receipt photos opens the tax boxes', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('menu-cat_groc').locator('summary').click();
  await page.getByTestId('menu-cat_groc-keep').click();
  await page.getByTestId('nav-add').click();
  await pick(page.getByTestId('ed-target'), 'cat:cat_fun');
  await expect(page.getByTestId('ed-gst')).toHaveCount(0);
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await expect(page.getByTestId('ed-gst')).toBeVisible();
});

test('a shared row keeps your share of the receipt\'s tax', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Roomie');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  await expect(page.locator('tr', { hasText: 'Roomie' })).toContainText('person');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption('acc_card');
  await page.getByTestId('ed-payee').fill('Example Shop');
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await page.getByTestId('ed-outflow').fill('100.00');
  await page.getByTestId('ed-shared-person').selectOption({ label: 'Roomie' });
  await page.getByTestId('ed-shared-percent').fill('40');
  await page.getByTestId('ed-tax').click();
  await expect(page.getByTestId('ed-tax-share')).toBeVisible();
  await page.getByTestId('ed-gst').fill('5.00');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);
  await openGroceriesRow(page);
  // Your 60% of the receipt's 5.00 sits on your line, the first of the split.
  await expect(page.getByTestId('ed-line-0-gst')).toHaveValue('3.00');
});

test('a purchase a person paid keeps your share of the receipt\'s tax and shows the receipt\'s again', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Roomie');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  await expect(page.locator('tr', { hasText: 'Roomie' })).toContainText('person');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption({ label: 'Roomie' });
  await page.getByTestId('ed-payee').fill('Example Shop');
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await page.getByTestId('ed-receipt-total').fill('100.00');
  await page.getByTestId('ed-receipt-percent').fill('40');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('60.00');
  await page.getByTestId('ed-tax').click();
  await expect(page.getByTestId('ed-tax-share')).toBeVisible();
  await page.getByTestId('ed-gst').fill('5.00');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);
  await openGroceriesRow(page);
  await expect(page.getByTestId('ed-receipt-total')).toHaveValue('100.00');
  // Stored as your 3.00 of it; the box shows the receipt's again.
  await expect(page.getByTestId('ed-gst')).toHaveValue('5.00');
});

async function addRoomie(page: Page) {
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Roomie');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  await expect(page.locator('tr', { hasText: 'Roomie' })).toContainText('person');
}

test('unsplitting a shared row shows the receipt\'s tax and keeps your share of it', async ({ page }) => {
  await resetWithSeed(page);
  await addRoomie(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption('acc_card');
  await page.getByTestId('ed-payee').fill('Example Shop');
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await page.getByTestId('ed-outflow').fill('100.00');
  await page.getByTestId('ed-shared-person').selectOption({ label: 'Roomie' });
  await page.getByTestId('ed-shared-percent').fill('40');
  await page.getByTestId('ed-tax').click();
  await page.getByTestId('ed-gst').fill('5.00');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);
  await openGroceriesRow(page);
  await expect(page.getByTestId('ed-line-0-gst')).toHaveValue('3.00');
  await page.getByTestId('ed-split').click();
  await expect(page.getByTestId('ed-gst')).toHaveValue('5.00');
  await expect(page.getByTestId('ed-tax-share')).toBeVisible();
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('ed-save')).toHaveCount(0);
  await openGroceriesRow(page);
  await expect(page.getByTestId('ed-line-0-gst')).toHaveValue('3.00');
});

test('a purchase a person paid: splitting turns the receipt\'s tax into the line\'s, and with no receipt total the boxes are the row\'s own', async ({ page }) => {
  await resetWithSeed(page);
  await addRoomie(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption({ label: 'Roomie' });
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await page.getByTestId('ed-receipt-total').fill('100.00');
  await page.getByTestId('ed-receipt-percent').fill('40');
  await page.getByTestId('ed-tax').click();
  await page.getByTestId('ed-gst').fill('5.00');
  await expect(page.getByTestId('ed-tax-share')).toBeVisible();
  await page.getByTestId('ed-receipt-total').fill('');
  await expect(page.getByTestId('ed-tax-share')).toHaveCount(0);
  await page.getByTestId('ed-receipt-total').fill('100.00');
  await expect(page.getByTestId('ed-tax-share')).toBeVisible();
  await page.getByTestId('ed-split').click();
  // Your 60.00 of the 100.00 receipt carries 3.00 of its 5.00.
  await expect(page.getByTestId('ed-line-0-gst')).toHaveValue('3.00');
});
