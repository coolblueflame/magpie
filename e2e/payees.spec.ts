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

test('rename and merge payees, and undo the merge', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/payees');
  await page.getByTestId('pay-search').waitFor();
  await page.getByTestId('pay-name-pay_grocer').click();
  await page.getByTestId('pay-rename-pay_grocer').fill('Grocer Co');
  await page.getByTestId('pay-rename-pay_grocer').press('Enter');
  await expect(page.getByTestId('pay-name-pay_grocer')).toHaveText('Grocer Co');

  await page.getByTestId('pay-pick-pay_arcade').check();
  await page.getByTestId('pay-pick-pay_mystery').check();
  await page.getByTestId('merge-into').selectOption('pay_arcade');
  await page.getByTestId('merge').click();
  await expect(page.getByTestId('pay-pay_mystery')).toHaveCount(0);
  await expect(page.getByTestId('pay-pay_arcade')).toContainText('mystery');

  await page.goto('./#/account/acc_card');
  await page.getByTestId('ledger-working').waitFor();
  await expect(page.getByTestId('row-seed_t14')).toContainText('Arcade');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('row-seed_t14')).toContainText('Mystery');

  await page.getByTestId('pay-search').waitFor({ state: 'detached' });
  await page.goto('./#/payees');
  await page.getByTestId('pay-search').fill('myst');
  await expect(page.locator('[data-testid^="pay-pay_"]')).toHaveCount(1);
});

/** Renames two seed payees into look-alikes of Grocer: a store number and a shouted variant. */
async function lookAlikes(page: Page) {
  await page.goto('./#/payees');
  for (const [id, name] of [['pay_arcade', 'Grocer #12'], ['pay_power', 'GROCER 0407']]) {
    await page.getByTestId(`pay-name-${id}`).click();
    await page.getByTestId(`pay-rename-${id}`).fill(name);
    await page.getByTestId(`pay-rename-${id}`).press('Enter');
    await expect(page.getByTestId(`pay-name-${id}`)).toHaveText(name);
  }
}

test('after a payee is set in Review, similar payees are offered; the ticked ones merge in one undo step', async ({ page }) => {
  await resetWithSeed(page);
  await lookAlikes(page);
  await page.goto('./#/review');
  await expect(page.getByTestId('rv-similar')).toHaveCount(0);
  await page.getByTestId('rv-payee-seed_t14').fill('Grocer');
  await page.getByTestId('rv-payee-seed_t14').press('Enter');
  const strip = page.getByTestId('rv-similar');
  await expect(strip.getByTestId('similar-pick-pay_arcade')).not.toBeChecked();
  await expect(strip.getByTestId('similar-pick-pay_power')).toBeVisible();
  await expect(strip.getByTestId('similar-merge')).toBeDisabled();
  await strip.getByTestId('similar-pick-pay_arcade').check();
  await expect(strip.getByTestId('similar-merge')).toHaveText('Merge 1 into Grocer');
  await strip.getByTestId('similar-merge').click();
  await expect(strip.getByTestId('similar-pick-pay_arcade')).toHaveCount(0);
  await expect(strip.getByTestId('similar-pick-pay_power')).toBeVisible();
  await page.goto('./#/payees');
  await expect(page.getByTestId('pay-pay_arcade')).toHaveCount(0);
  await expect(page.getByTestId('pay-pay_grocer')).toContainText('grocer #12');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('pay-pay_arcade')).toHaveCount(1);
  // Not now puts the strip away.
  await page.goto('./#/review');
  await page.getByTestId('rv-payee-seed_t15').fill('GROCER 0407');
  await page.getByTestId('rv-payee-seed_t15').press('Enter');
  await expect(page.getByTestId('rv-similar')).toBeVisible();
  await page.getByTestId('rv-similar').getByTestId('similar-dismiss').click();
  await expect(page.getByTestId('rv-similar')).toHaveCount(0);
});

test('typing an existing payee in the editor offers its similar payees; opening a row with it does not', async ({ page }) => {
  await resetWithSeed(page);
  await lookAlikes(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-payee').fill('grocer');
  await expect(page.getByTestId('ed-similar').getByTestId('similar-pick-pay_power')).toBeVisible();
  await page.getByTestId('ed-similar').getByTestId('similar-pick-pay_power').check();
  await page.getByTestId('ed-similar').getByTestId('similar-merge').click();
  await expect(page.getByTestId('ed-similar').getByTestId('similar-pick-pay_power')).toHaveCount(0);
  await page.getByTestId('ed-payee').fill('Grocerx');
  await expect(page.getByTestId('ed-similar')).toHaveCount(0);
  await page.goto('./#/account/acc_card');
  await page.getByTestId('row-seed_t15').click();
  await expect(page.getByTestId('ed-payee')).toHaveValue('Grocer');
  await expect(page.getByTestId('ed-similar')).toHaveCount(0);
});

test('Find duplicates groups look-alikes, all ticked; Merge folds the ticked into the chosen one, Hide sets a group aside', async ({ page }) => {
  await resetWithSeed(page);
  await lookAlikes(page);
  await expect(page.getByTestId('dupes')).toHaveCount(0);
  await page.getByTestId('pay-dupes').click();
  const group = page.locator('[data-testid^="dupe-group-"]').filter({ has: page.getByTestId('dupe-pick-pay_grocer') });
  await expect(group).toHaveCount(1);
  for (const id of ['pay_grocer', 'pay_arcade', 'pay_power']) await expect(group.getByTestId(`dupe-pick-${id}`)).toBeChecked();
  await expect(page.getByTestId('dupe-pick-pay_landlord')).toHaveCount(0);
  await group.locator('select').selectOption('pay_grocer');
  await group.getByTestId('dupe-pick-pay_power').uncheck();
  await expect(group.locator('[data-testid^="dupe-merge-"]')).toHaveText('Merge 1 into Grocer');
  await group.locator('[data-testid^="dupe-merge-"]').click();
  await expect(page.getByTestId('pay-pay_arcade')).toHaveCount(0);
  await expect(page.getByTestId('pay-pay_power')).toHaveCount(1);
  await expect(page.getByTestId('pay-pay_grocer')).toContainText('grocer #12');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('pay-pay_arcade')).toHaveCount(1);
  const again = page.locator('[data-testid^="dupe-group-"]').filter({ has: page.getByTestId('dupe-pick-pay_grocer') });
  await again.locator('[data-testid^="dupe-hide-"]').click();
  await expect(page.getByTestId('dupe-pick-pay_grocer')).toHaveCount(0);
  await expect(page.getByTestId('dupes-none')).toBeVisible();
});
