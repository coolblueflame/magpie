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
  // A payee with no look-alikes leaves no empty strip behind.
  await page.getByTestId('rv-payee-seed_t15').fill('Landlord');
  await page.getByTestId('rv-payee-seed_t15').press('Enter');
  await expect(page.getByTestId('undo-toast')).toContainText('into Landlord');
  await expect(page.getByTestId('rv-similar')).toHaveCount(0);
});

test('accepting Same as X? in Review offers X\'s other similar payees', async ({ page }) => {
  await resetWithSeed(page);
  await lookAlikes(page);
  // The row's payee becomes a raw descriptor with no history, so Review suggests a look-alike with one.
  await page.getByTestId('pay-name-pay_mystery').click();
  await page.getByTestId('pay-rename-pay_mystery').fill('GROCER 9911');
  await page.getByTestId('pay-rename-pay_mystery').press('Enter');
  await expect(page.getByTestId('pay-name-pay_mystery')).toHaveText('GROCER 9911');
  await page.goto('./#/review');
  await expect(page.getByTestId('rv-same-seed_t14')).toHaveText('Same as Grocer #12?');
  await expect(page.getByTestId('rv-similar')).toHaveCount(0);
  await page.getByTestId('rv-same-seed_t14').click();
  await expect(page.getByTestId('undo-toast')).toContainText('Merged payee');
  await expect(page.getByTestId('rv-similar').getByTestId('similar-pick-pay_grocer')).toBeVisible();
  await expect(page.getByTestId('rv-similar').getByTestId('similar-pick-pay_power')).toBeVisible();
});

test('a tick in the editor\'s similar payees is dropped when a different payee is typed', async ({ page }) => {
  await resetWithSeed(page);
  await lookAlikes(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-payee').fill('grocer');
  await page.getByTestId('ed-similar').getByTestId('similar-pick-pay_power').check();
  await expect(page.getByTestId('ed-similar').getByTestId('similar-merge')).toHaveText('Merge 1 into Grocer');
  // Grocer #12's look-alikes include the ticked payee too; the tick was for merging into Grocer.
  await page.getByTestId('ed-payee').fill('Grocer #12');
  await expect(page.getByTestId('ed-similar').getByTestId('similar-pick-pay_grocer')).toBeVisible();
  await expect(page.getByTestId('ed-similar').getByTestId('similar-pick-pay_power')).not.toBeChecked();
  await expect(page.getByTestId('ed-similar').getByTestId('similar-merge')).toBeDisabled();
});

test('typing an existing payee in the editor offers its similar payees; opening a row with it does not', async ({ page }) => {
  await resetWithSeed(page);
  await lookAlikes(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-payee').fill('grocer');
  await expect(page.getByTestId('ed-similar').getByTestId('similar-pick-pay_power')).toBeVisible();
  // The strip sits after the editor's buttons: Tab from Cleared still goes to the category.
  await page.getByTestId('ed-cleared').focus();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="ed-target"]'))).toBe(true);
  await page.getByTestId('ed-similar').getByTestId('similar-pick-pay_power').check();
  await page.getByTestId('ed-similar').getByTestId('similar-merge').click();
  await expect(page.getByTestId('ed-similar').getByTestId('similar-pick-pay_power')).toHaveCount(0);
  await page.getByTestId('ed-payee').fill('Grocerx');
  await expect(page.getByTestId('ed-similar')).toHaveCount(0);
  await page.goto('./#/account/acc_card');
  await page.getByTestId('row-seed_t15').click();
  await expect(page.getByTestId('ed-payee')).toHaveValue('Grocer');
  await expect(page.getByTestId('ed-similar')).toHaveCount(0);
  // An alias of the row's own payee (merged in above) is the same payee, not a new one.
  await page.getByTestId('ed-payee').fill('GROCER 0407');
  await expect(page.getByTestId('ed-similar')).toHaveCount(0);
  await page.getByTestId('ed-payee').fill('Grocer #12');
  await expect(page.getByTestId('ed-similar')).toBeVisible();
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

test('a Keep choice that leaves its group falls back to the group\'s lead, and the merge still runs', async ({ page }) => {
  await resetWithSeed(page);
  await lookAlikes(page);
  await page.getByTestId('pay-dupes').click();
  const group = page.locator('[data-testid^="dupe-group-"]').filter({ has: page.getByTestId('dupe-pick-pay_grocer') });
  await group.locator('select').selectOption('pay_power');
  await expect(group.locator('[data-testid^="dupe-merge-"]')).toHaveText('Merge 2 into GROCER 0407');
  // Renamed to something unlike, the chosen payee leaves the group.
  await page.getByTestId('pay-name-pay_power').click();
  await page.getByTestId('pay-rename-pay_power').fill('Zeta Utility');
  await page.getByTestId('pay-rename-pay_power').press('Enter');
  await expect(page.getByTestId('dupe-pick-pay_power')).toHaveCount(0);
  await expect(group.locator('[data-testid^="dupe-merge-"]')).toHaveText(/^Merge 1 into (Grocer|Grocer #12)$/);
  await group.locator('[data-testid^="dupe-merge-"]').click();
  await expect(page.getByTestId('dupes-none')).toBeVisible();
  await expect(page.getByTestId('pay-pay_power')).toHaveCount(1);
});

test('Keep apart remembers a group as different places: no group, no strip, until a pair is parted', async ({ page }) => {
  await resetWithSeed(page);
  await lookAlikes(page);
  await page.getByTestId('pay-dupes').click();
  const group = page.locator('[data-testid^="dupe-group-"]').filter({ has: page.getByTestId('dupe-pick-pay_grocer') });
  await group.locator('[data-testid^="dupe-apart-"]').click();
  await expect(page.getByTestId('undo-toast')).toContainText('Kept 3 payees apart');
  await expect(page.getByTestId('dupes-none')).toBeVisible();
  await expect(page.getByTestId('pay-apart-pay_grocer')).toContainText('Kept apart from');
  // Remembered: a fresh visit groups nothing, and Review offers no strip for them.
  await page.reload();
  await page.getByTestId('pay-dupes').click();
  await expect(page.getByTestId('dupes-none')).toBeVisible();
  await page.goto('./#/review');
  await page.getByTestId('rv-payee-seed_t14').fill('Grocer');
  await page.getByTestId('rv-payee-seed_t14').press('Enter');
  await expect(page.getByTestId('undo-toast')).toContainText('into Grocer');
  await expect(page.getByTestId('rv-similar')).toHaveCount(0);
  // Parting one pair brings that pair back, and only that pair.
  await page.goto('./#/payees');
  await page.getByTestId('pay-part-pay_grocer-pay_arcade').click();
  await expect(page.getByTestId('undo-toast')).toContainText('no longer kept apart');
  await page.getByTestId('pay-dupes').click();
  const back = page.locator('[data-testid^="dupe-group-"]');
  await expect(back).toHaveCount(1);
  await expect(back.getByTestId('dupe-pick-pay_arcade')).toBeVisible();
  await expect(back.getByTestId('dupe-pick-pay_power')).toHaveCount(0);
  // Undo keeps them apart again.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('dupes-none')).toBeVisible();
});
