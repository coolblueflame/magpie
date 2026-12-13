import { expect, test, type Page } from '@playwright/test';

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

test('N opens quick add; typing n in a field does not', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-search').fill('n');
  await expect(page).not.toHaveURL(/#\/add$/);
  await page.getByTestId('nav-search').blur();
  await page.keyboard.press('n');
  await expect(page).toHaveURL(/#\/add$/);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.getByTestId('ed-payee')).toBeFocused();
});

test('quick add keeps account, date and share between receipts, and prefills a known payee category', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Roomie');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  await expect(page.locator('tr', { hasText: 'Roomie' })).toContainText('person');

  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption('acc_card');
  const date = await page.getByTestId('ed-date').inputValue();
  await page.getByTestId('ed-payee').fill('Grocer');
  await expect(page.getByTestId('ed-target')).toHaveValue('cat:cat_groc');
  await page.getByTestId('ed-outflow').fill('12.34');
  await page.getByTestId('ed-shared-person').selectOption({ label: 'Roomie' });
  await page.getByTestId('ed-shared-percent').fill('50');
  await page.getByTestId('ed-outflow').press('Enter');

  // The next receipt starts blank except for what receipts in a batch share.
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('ed-payee')).toHaveValue('');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('');
  await expect(page.getByTestId('ed-payee')).toBeFocused();
  await expect(page.getByTestId('ed-account')).toHaveValue('acc_card');
  await expect(page.getByTestId('ed-date')).toHaveValue(date);
  await expect(page.getByTestId('ed-shared-person')).toHaveValue(/.+/);
  await expect(page.getByTestId('ed-shared-percent')).toHaveValue('50');

  // A category picked first stays when the payee is typed after it.
  await page.getByTestId('ed-target').selectOption('cat:cat_util');
  await page.getByTestId('ed-payee').fill('Arcade');
  await expect(page.getByTestId('ed-target')).toHaveValue('cat:cat_util');
  await page.getByTestId('ed-outflow').fill('5.00');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('qa-added')).toContainText('Arcade');
  await expect(page.getByTestId('qa-added').locator('li').first()).toContainText('Split (2)');

  // Both landed on the card, shared at the kept 50%.
  await page.goto('./#/account/acc_card');
  await expect(page.getByTestId('ledger-working')).toHaveText('-$818.34');
  await expect(page.locator('tr', { hasText: 'Grocer' }).filter({ hasText: '12.34' })).toContainText('shared 50%');
  await expect(page.locator('tr', { hasText: 'Arcade' }).filter({ hasText: '5.00' })).toContainText('shared 50%');

  // The account choice survives leaving the screen; undo takes the last receipt back off the list.
  await page.getByTestId('nav-add').click();
  await expect(page.getByTestId('ed-account')).toHaveValue('acc_card');
  await page.keyboard.press('Escape');
  await page.getByTestId('nav-accounts').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('acct-working-acc_card')).toHaveText('-$813.34');
});
