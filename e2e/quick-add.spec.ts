import { expect, test, type Page } from '@playwright/test';
import { pick, expectPicked } from './picker';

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

test('a card ending picks the account; a partner card takes a receipt total and lists nearby rows to skip as already entered', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('add-account').click();
  await page.getByTestId('new-account-name').fill('Roomie');
  await page.getByTestId('new-account-kind').selectOption('person');
  await page.getByTestId('new-account-save').click();
  const row = page.locator('tr', { hasText: 'Roomie' });
  const id = (await row.getAttribute('data-testid'))!.slice('acct-'.length);

  // Card endings live on the account.
  await page.getByTestId(`acct-menu-${id}`).locator('summary').click();
  await page.getByTestId(`acct-menu-${id}-cards`).click();
  await page.getByTestId(`acct-cards-${id}`).fill('1111, 2222');
  await page.getByTestId(`acct-cards-${id}`).press('Enter');
  await expect(page.getByTestId(`acct-cards-show-${id}`)).toHaveText('· cards 1111, 2222');

  // What the partner already entered: one purchase at their 60%, one for something else nearby, one too far off.
  await row.locator('button.name').click();
  for (const [date, payee, amount] of [['2026-03-10', 'Grocer', '16.84'], ['2026-03-12', 'Pharmacy', '5.00'], ['2026-03-20', 'Later', '16.84']]) {
    await page.getByTestId('add-tx').click();
    await page.getByTestId('ed-date').fill(date!);
    await page.getByTestId('ed-payee').fill(payee!);
    await page.getByTestId('ed-outflow').fill(amount!);
    await page.getByTestId('ed-save').click();
  }

  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-card').fill('9999');
  await expect(page.getByTestId('ed-card-unknown')).toBeVisible();
  await page.getByTestId('ed-card').fill('2222');
  await expect(page.getByTestId('ed-card-unknown')).toHaveCount(0);
  await expect(page.getByTestId('ed-account')).toHaveValue(id);
  await page.getByTestId('ed-date').fill('2026-03-11');
  await page.getByTestId('ed-receipt-total').fill('42.10');
  await page.getByTestId('ed-receipt-percent').fill('60');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('16.84');

  // Every row within four days shows; the one whose amount fits the receipt comes first.
  const nearby = page.getByTestId('ed-nearby').locator('li');
  await expect(nearby).toHaveCount(2);
  await expect(nearby.first()).toContainText('Grocer');
  await expect(nearby.first()).toContainText('amount fits');
  await expect(nearby.nth(1)).toContainText('Pharmacy');
  await expect(nearby.nth(1)).not.toContainText('amount fits');
  await nearby.first().getByRole('button', { name: 'Already entered' }).click();

  // Skipping adds nothing and starts the next receipt with the batch's account, date and percent.
  await expect(page.getByTestId('qa-added')).toHaveCount(0);
  await expect(page.getByTestId('ed-receipt-total')).toHaveValue('');
  await expect(page.getByTestId('ed-account')).toHaveValue(id);
  await expect(page.getByTestId('ed-date')).toHaveValue('2026-03-11');
  await expect(page.getByTestId('ed-receipt-percent')).toHaveValue('60');

  // A receipt nobody entered yet is added at your share.
  await page.getByTestId('ed-payee').fill('Bakery');
  await page.getByTestId('ed-receipt-total').fill('10.00');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('4.00');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('qa-added')).toContainText('-$4.00');
  await expect(page.getByTestId('qa-added')).toContainText('of $10.00 at their 60%');
  // The skipped row was typed in the ledger, with no receipt behind it: only its amount shows.
  await expect(page.getByTestId('qa-skipped')).toContainText('-$16.84');
  await expect(page.getByTestId('qa-skipped')).not.toContainText(' of $');

  // Editing the row shows its receipt, and a memo edit keeps it.
  const added = page.getByTestId('qa-added');
  const inline = added.locator('li.edit');
  await added.locator('button.row').click();
  await expect(inline.getByTestId('ed-receipt-total')).toHaveValue('10.00');
  await expect(inline.getByTestId('ed-receipt-percent')).toHaveValue('60');
  await inline.getByTestId('ed-memo').fill('cake');
  await inline.getByTestId('ed-save').click();
  await expect(inline).toHaveCount(0);
  await expect(added).toContainText('of $10.00 at their 60%');
  // An outflow that is not the share is refused; clearing the receipt total removes the receipt.
  await added.locator('button.row').click();
  await inline.getByTestId('ed-outflow').fill('5.00');
  await inline.getByTestId('ed-save').click();
  await expect(inline.getByTestId('ed-error')).toHaveText('Your share of $10.00 at their 60% is $4.00, but the outflow says $5.00. Fix the outflow, or clear the receipt total.');
  await inline.getByTestId('ed-receipt-total').fill('');
  await inline.getByTestId('ed-save').click();
  await expect(inline).toHaveCount(0);
  await expect(added).toContainText('-$5.00');
  await expect(added).not.toContainText(' of $');

  // The card stays for the rest of the visit, until an account it is not on is picked by hand.
  await expect(page.getByTestId('ed-card')).toHaveValue('2222');
  await page.getByTestId('ed-account').selectOption('acc_card');
  await expect(page.getByTestId('ed-card')).toHaveValue('');
  // A new visit starts blank.
  await page.getByTestId('ed-card').fill('1111');
  await page.getByTestId('nav-accounts').click();
  await page.getByTestId('nav-add').click();
  await expect(page.getByTestId('ed-card')).toHaveValue('');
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
  await expectPicked(page.getByTestId('ed-target'), 'cat:cat_groc');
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
  await pick(page.getByTestId('ed-target'), 'cat:cat_util');
  await page.getByTestId('ed-payee').fill('Arcade');
  await expectPicked(page.getByTestId('ed-target'), 'cat:cat_util');
  await page.getByTestId('ed-outflow').fill('5.00');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('qa-added')).toContainText('Arcade');
  await expect(page.getByTestId('qa-added').locator('li').first()).toContainText('Utilities');
  await expect(page.getByTestId('qa-added').locator('li').first()).not.toContainText('Split');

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

test('an added row\'s editor closes on a click outside it; the entry form stays', async ({ page }) => {
  await resetWithSeed(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('ed-account').selectOption('acc_card');
  await page.getByTestId('ed-payee').fill('Grocer');
  await page.getByTestId('ed-outflow').fill('5');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);

  await page.getByTestId('qa-added').locator('[data-testid^="qa-row-"]').click();
  await expect(page.getByTestId('editor')).toHaveCount(2);
  await page.locator('h2').first().click();
  await expect(page.getByTestId('editor')).toHaveCount(1);
  await expect(page.getByTestId('ed-payee')).toBeVisible();
});
