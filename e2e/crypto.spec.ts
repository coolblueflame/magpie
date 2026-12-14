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

test('a coin holding priced from CoinGecko: one day row, replaced on the next update', async ({ page }) => {
  const queries: string[] = [];
  let cad = 50000;
  await page.route('https://api.coingecko.com/api/v3/simple/price**', async (route) => {
    queries.push(new URL(route.request().url()).search);
    await route.fulfill({ json: { bitcoin: { cad } }, headers: { 'access-control-allow-origin': '*' } });
  });
  await resetWithSeed(page);

  await page.goto('./#/accounts');
  await expect(page.getByTestId('update-prices')).toHaveCount(0);
  await page.getByTestId('acct-acc_inv').click();
  await page.getByTestId('crypto-edit').click();
  const finder = page.getByTestId('crypto-find-id');
  await expect(finder).toHaveAttribute('href', 'https://www.coingecko.com/');
  await expect(finder).toHaveAttribute('target', '_blank');
  await expect(page.getByTestId('crypto-form')).toContainText('API ID');
  await page.getByTestId('crypto-coin').fill('bitcoin');
  await page.getByTestId('crypto-units').fill('-1');
  await page.getByTestId('crypto-save').click();
  await expect(page.getByTestId('crypto-error')).toBeVisible();
  await page.getByTestId('crypto-units').fill('0.5');
  await expect(page.getByTestId('crypto-payee')).toHaveValue('Balance adjustment');
  await page.getByTestId('crypto-payee').fill('The Ether');
  await pick(page.getByTestId('crypto-category'), 'cat:cat_save');
  await page.getByTestId('crypto-save').click();
  await expect(page.getByTestId('crypto-summary')).toHaveText('0.5 BTC');
  await page.getByTestId('crypto-edit').click();
  await expect(page.getByTestId('crypto-payee')).toHaveValue('The Ether');
  await expectPicked(page.getByTestId('crypto-category'), 'cat:cat_save');
  await page.getByTestId('crypto-cancel').click();

  await page.goto('./#/accounts');
  await expect(page.getByTestId('acct-crypto-acc_inv')).toHaveText('· 0.5 BTC');
  await expect(page.getByTestId('coingecko-credit')).toBeVisible();
  await page.getByTestId('update-prices').click();
  await expect(page.getByTestId('acct-acc_inv')).toContainText('$25,000.00');

  cad = 60000;
  await page.getByTestId('update-prices').click();
  await expect(page.getByTestId('acct-acc_inv')).toContainText('$30,000.00');

  await page.getByTestId('acct-acc_inv').click();
  await expect(page.getByTestId('ledger-working')).toHaveText('$30,000.00');
  await expect(page.getByText('0.5 BTC @ $60,000.00')).toHaveCount(1);
  await expect(page.locator('tr', { hasText: '0.5 BTC @ $60,000.00' })).toContainText('The Ether');
  await expect(page.getByText('0.5 BTC @ $50,000.00')).toHaveCount(0);

  // Only coin ids and the currency left the page (a stray visibility refresh may add a call).
  expect(queries.length).toBeGreaterThanOrEqual(2);
  expect(new Set(queries)).toEqual(new Set(['?ids=bitcoin&vs_currencies=cad']));
});

test('a CoinGecko failure is shown and changes nothing', async ({ page }) => {
  await page.route('https://api.coingecko.com/api/v3/simple/price**', (route) => route.fulfill({ status: 429, body: '{}', headers: { 'access-control-allow-origin': '*' } }));
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('acct-acc_inv').click();
  const before = await page.getByTestId('ledger-working').innerText();
  await page.getByTestId('crypto-edit').click();
  await page.getByTestId('crypto-coin').fill('bitcoin');
  await page.getByTestId('crypto-units').fill('2');
  await page.getByTestId('crypto-save').click();
  await page.goto('./#/accounts');
  await page.getByTestId('update-prices').click();
  await expect(page.getByTestId('price-error')).toHaveText('CoinGecko is busy; try again in a minute.');
  await page.getByTestId('acct-acc_inv').click();
  await expect(page.getByTestId('ledger-working')).toHaveText(before);
});

test('opening the app refreshes prices once a day', async ({ page }) => {
  let calls = 0;
  await page.route('https://api.coingecko.com/api/v3/simple/price**', async (route) => {
    calls++;
    await route.fulfill({ json: { bitcoin: { cad: 40000 } }, headers: { 'access-control-allow-origin': '*' } });
  });
  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('acct-acc_inv').click();
  await page.getByTestId('crypto-edit').click();
  await page.getByTestId('crypto-coin').fill('bitcoin');
  await page.getByTestId('crypto-units').fill('0.25');
  await page.getByTestId('crypto-save').click();
  await expect(page.getByTestId('crypto-summary')).toHaveText('0.25 BTC');
  expect(calls).toBe(0);

  await page.reload();
  await expect(page.getByTestId('ledger-working')).toHaveText('$10,000.00');
  expect(calls).toBe(1);
  await page.reload();
  await expect(page.getByTestId('ledger-working')).toHaveText('$10,000.00');
  // The boot refresh runs after the first paint; give a second one time to show up before
  // asserting it never asked.
  await page.waitForTimeout(500);
  expect(calls).toBe(1);
});
