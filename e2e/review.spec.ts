import { expect, test, type Page } from '@playwright/test';
import { pick, expectPicked } from './picker';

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
  await expectPicked(page.getByTestId('rv-target-seed_t15'), 'cat:cat_groc');
  await expect(page.getByTestId('rv-seed_t14')).not.toHaveClass(/prefilled/);

  await page.getByTestId('rv-confirm-seed_t14').click();
  await expect(page.getByTestId('rv-error')).toContainText('category');
  await pick(page.getByTestId('rv-target-seed_t14'), 'cat:cat_fun');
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
  await expectPicked(page.getByTestId('rv-target-seed_t14'), 'cat:cat_groc');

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

  // A long memo wraps onto more lines instead of being cut off; a short one stays one line.
  await page.setViewportSize({ width: 1000, height: 800 });
  const oneLine = (await page.getByTestId('rv-memo-seed_t15').boundingBox())!.height;
  const long = 'INTERAC E-TRANSFER SENT REF 0000 a long bank memo that runs on well past the width of its column';
  await page.getByTestId('rv-memo-seed_t14').fill(long);
  await page.getByTestId('rv-memo-seed_t14').press('Enter');
  await expect(page.getByTestId('rv-seed_t14').getByText(long)).toBeVisible();
  expect((await page.getByTestId('rv-memo-seed_t14').boundingBox())!.height).toBeGreaterThan(oneLine * 1.8);
  expect((await page.getByTestId('rv-memo-seed_t15').boundingBox())!.height).toBe(oneLine);

  // A new name takes the old payee's place on every row: seed_t14 was merged into Grocer above.
  await page.getByTestId('rv-payee-seed_t15').fill('Corner Shop');
  await page.getByTestId('rv-payee-seed_t15').press('Enter');
  await expect(page.getByTestId('undo-toast')).toContainText('Merged Grocer into Corner Shop (5 rows)');
  await expect(page.getByTestId('rv-payee-seed_t14')).toHaveValue('Corner Shop');
  await page.getByTestId('nav-payees').click();
  // Review shows payee names as text too, so wait for the Payees screen before looking for one.
  await expect(page.getByTestId('pay-search')).toBeVisible();
  await expect(page.getByText('Corner Shop', { exact: true })).toBeVisible();
  await expect(page.getByText('Grocer', { exact: true })).toHaveCount(0);
});

test('a review row sent to a tracking account takes its budget category there', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-review').click();

  // A transfer between two budget accounts needs no category.
  await pick(page.getByTestId('rv-target-seed_t14'), 'xfer:acc_chq');
  await expect(page.getByTestId('rv-xfer-category-seed_t14')).toHaveCount(0);
  await expect(page.getByTestId('rv-seed_t14')).not.toContainText('Transfer to:');

  await pick(page.getByTestId('rv-target-seed_t14'), 'xfer:acc_inv');
  await expect(page.getByTestId('rv-xfer-category-seed_t14')).toBeVisible();
  await expect(page.getByTestId('rv-seed_t14').locator('label', { has: page.getByTestId('rv-target-seed_t14') })).toContainText('Transfer to:');
  await expect(page.getByTestId('rv-seed_t14').locator('label', { has: page.getByTestId('rv-xfer-category-seed_t14') })).toContainText('Category:');
  await pick(page.getByTestId('rv-xfer-category-seed_t14'), 'cat:cat_save');
  await page.getByTestId('rv-confirm-seed_t14').click();
  await expect(page.getByTestId('rv-seed_t14')).toHaveCount(0);
  await expect(page.getByTestId('rv-seed_t15')).toHaveCount(1);

  await page.goto('./#/account/acc_card');
  await expect(page.getByTestId('row-seed_t14')).toContainText('Brokerage');
  await page.getByTestId('row-seed_t14').click();
  await expectPicked(page.getByTestId('ed-target'), 'xfer:acc_inv');
  await expectPicked(page.getByTestId('ed-xfer-category'), 'cat:cat_save');
});

test('the category picker filters as you type, by category or group, and Enter picks before it confirms', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-review').click();
  const picker = page.getByTestId('rv-target-seed_t14');
  const options = picker.locator('xpath=..').getByRole('option');

  await picker.click();
  await picker.fill('bills');
  await expect(options).toHaveText(['Rent', 'Utilities', 'Savings']);
  await picker.fill('every u');
  await expect(options).toHaveText(['Fun']);
  await picker.fill('zzz');
  await expect(options).toHaveText([]);
  await picker.fill('FUN');
  await expect(options).toHaveText(['Fun']);
  // Enter takes the match and leaves the row to confirm.
  await picker.press('Enter');
  await expect(picker).toHaveValue('Fun · Everyday');
  await expect(page.getByTestId('rv-seed_t14')).toHaveCount(1);

  // Escape leaves the pick as it was; arrows move through the list.
  await picker.click();
  await picker.fill('rent');
  await picker.press('Escape');
  await expect(picker).toHaveValue('Fun · Everyday');
  await picker.press('ArrowDown');
  await picker.press('ArrowDown');
  await picker.press('Enter');
  await expect(picker).toHaveAttribute('data-value', 'cat:cat_rent');

  // With the list closed, or opened by focus alone, Enter confirms the row as before.
  await picker.blur();
  await picker.focus();
  await picker.press('Enter');
  await expect(page.getByTestId('rv-seed_t14')).toHaveCount(0);
});

test('a review row opens the full editor, where it can be shared with a person and saved out of review', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Roomie');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  await expect(page.locator('tr', { hasText: 'Roomie' })).toContainText('person');

  await page.getByTestId('nav-review').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await page.getByTestId('rv-edit-seed_t14').click();
  await expect(page.getByTestId('editor')).toHaveCount(1);
  // A click outside an untouched editor closes it.
  await page.locator('h2').first().click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // A click on the row away from its fields opens the editor too; one on a field does not.
  await page.getByTestId('rv-payee-seed_t14').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await page.getByTestId('rv-seed_t14').getByText('-$42.00').click();
  await expect(page.getByTestId('editor')).toHaveCount(1);
  // Split sits right under the category, and the share under Split.
  const top = async (id: string) => (await page.getByTestId(id).boundingBox())!.y;
  expect(await top('ed-target')).toBeLessThan(await top('ed-split'));
  expect(await top('ed-split')).toBeLessThan(await top('ed-shared-person'));
  // Clicking the row again closes it.
  await page.getByTestId('rv-seed_t14').getByText('-$42.00').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // The editor starts from the category Review shows: the pre-fill here.
  await page.getByTestId('rv-edit-seed_t15').click();
  await expectPicked(page.getByTestId('ed-target'), 'cat:cat_groc');
  await page.getByTestId('ed-shared-person').selectOption({ label: 'Roomie' });
  await page.getByTestId('ed-shared-percent').fill('35');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await expect(page.getByTestId('rv-seed_t15')).toHaveCount(0);
  await expect(page.getByTestId('rv-seed_t14')).toHaveCount(1);

  await page.goto('./#/account/acc_card');
  await expect(page.getByTestId('row-seed_t15')).toContainText('Groceries');
  await expect(page.getByTestId('shared-seed_t15')).toHaveText('· shared 35%');
});

test('a move imported on both sides joins into one transfer from Review, and undo splits it again', async ({ page }) => {
  // The card fixture is dated September 2026; the seed's rows follow "now".
  await page.clock.setFixedTime(new Date(2026, 8, 7, 12));
  await resetWithSeed(page);
  await page.goto('./#/import');
  await page.getByTestId('file-any').setInputFiles('e2e/fixtures/card.qfx');
  await page.getByTestId('panel').waitFor();
  await page.getByTestId('imp-account').selectOption('acc_card');
  await page.getByTestId('commit-import').click();
  await expect(page.getByTestId('panel')).toHaveCount(0);

  // The $12.00 paid onto the card has no twin until chequing holds the money going out.
  await page.getByTestId('nav-review').click();
  const onCard = page.locator('tr', { has: page.locator('input[title*="REFUND GROCER MART"]') }).first();
  await expect(onCard).toBeVisible();
  await expect(onCard.locator('[data-testid^="rv-twin-"]')).toHaveCount(0);

  await page.goto('./#/account/acc_chq');
  await page.getByTestId('ledger-working').waitFor();
  await page.getByTestId('add-tx').click();
  await page.getByTestId('ed-date').fill('2026-09-04');
  await page.getByTestId('ed-payee').fill('Card payment');
  await page.getByTestId('ed-outflow').fill('12');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  await page.getByTestId('nav-review').click();
  const count = Number((await page.getByTestId('rv-count').textContent())!.split(' ')[0]);
  await expect(onCard.locator('[data-testid^="rv-twin-"]')).toHaveText('Transfer with Chequing');
  // The chequing row, uncategorised, is in Review too and offers the same pair from its side.
  const onChq = page.locator('tr', { has: page.locator('input[title="Card payment"]') }).first();
  await expect(onChq.locator('[data-testid^="rv-twin-"]')).toHaveText('Transfer with Card');
  // A card charge is never half of a transfer.
  const charge = page.locator('tr', { has: page.locator('input[title*="GROCER MART #12"]') }).first();
  await expect(charge).toBeVisible();
  await expect(charge.locator('[data-testid^="rv-twin-"]')).toHaveCount(0);
  await onCard.locator('[data-testid^="rv-twin-"]').click();
  // Both leave Review: the card row is now a transfer, and the chequing row is folded into it.
  await expect(page.locator('input[title*="REFUND GROCER MART"]')).toHaveCount(0);
  await expect(page.locator('input[title="Card payment"]')).toHaveCount(0);
  await expect(page.getByTestId('rv-count')).toHaveText(`${count - 2} to categorise`);

  // One transfer: chequing shows it from the far side, and the row typed there is gone.
  await page.goto('./#/account/acc_chq');
  await page.getByTestId('ledger-working').waitFor();
  await expect(page.locator('tr', { hasText: 'Card payment' })).toHaveCount(0);
  await expect(page.locator('tr', { hasText: 'Transfer: Card' }).filter({ hasText: '12.00' })).toHaveCount(1);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('tr', { hasText: 'Card payment' })).toHaveCount(1);
  await expect(page.locator('tr', { hasText: 'Transfer: Card' }).filter({ hasText: '12.00' })).toHaveCount(0);
});

test('ticked review rows confirm with one category in one undo step; the bar also sets a payee', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/review');
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  await page.getByTestId('rv-pick-all').check();
  await expect(page.getByTestId('bulk-count')).toHaveText('2 selected');
  await pick(page.getByTestId('bulk-target'), 'cat:cat_fun');
  await expect(page.getByTestId('bulk-apply')).toHaveText('Confirm 2 rows');
  await page.getByTestId('bulk-apply').click();
  await expect(page.getByTestId('rv-empty')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('rv-seed_t14')).toBeVisible();
  await expect(page.getByTestId('rv-seed_t15')).toBeVisible();
  await page.getByTestId('rv-pick-seed_t14').check();
  await page.getByTestId('bulk-payee').fill('Arcade');
  await page.getByTestId('bulk-payee-apply').click();
  await expect(page.getByTestId('rv-payee-seed_t14')).toHaveValue('Arcade');
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  // A row that leaves Review takes its tick: undo brings it back unticked.
  await page.getByTestId('rv-pick-seed_t15').check();
  await pick(page.getByTestId('rv-target-seed_t15'), 'cat:cat_fun');
  await page.getByTestId('rv-confirm-seed_t15').click();
  await expect(page.getByTestId('rv-seed_t15')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('rv-seed_t15')).toBeVisible();
  await expect(page.getByTestId('rv-pick-seed_t15')).not.toBeChecked();
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  // The tick's cell ticks; it does not open the row.
  await page.getByTestId('rv-pick-seed_t15').locator('xpath=..').click({ position: { x: 2, y: 2 } });
  await expect(page.getByTestId('editor')).toHaveCount(0);
});

test('a ticked split stays unconfirmed when the others are confirmed, and the bar says so', async ({ page }) => {
  await resetWithSeed(page);
  // A new row split over two categories, copied from a seed row in Review.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('magpie');
    req.onsuccess = () => {
      const tx = req.result.transaction('transactions', 'readwrite');
      const store = tx.objectStore('transactions');
      const one = store.get('seed_t15');
      one.onsuccess = () => {
        const base = one.result as { amount: number };
        const half = Math.round(base.amount / 2);
        store.put({ ...base, id: 'split_row', externalId: undefined, lines: [
          { amount: half, memo: '', categoryId: 'cat_groc' }, { amount: base.amount - half, memo: '', categoryId: 'cat_fun' }] });
      };
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload();
  await page.goto('./#/review');
  await page.getByTestId('rv-pick-split_row').check();
  await page.getByTestId('rv-pick-seed_t14').check();
  await pick(page.getByTestId('bulk-target'), 'cat:cat_fun');
  await expect(page.getByTestId('bulk-apply')).toHaveText('Confirm 1 row');
  await expect(page.getByTestId('bulk-left-alone')).toContainText('1 selected row stays unconfirmed');
  await page.getByTestId('bulk-apply').click();
  await expect(page.getByTestId('rv-seed_t14')).toHaveCount(0);
  await expect(page.getByTestId('rv-split_row')).toBeVisible();
});
