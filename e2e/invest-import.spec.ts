import { expect, test, type Page } from '@playwright/test';
import { xlsxBytes } from '../src/lib/domain/xlsxFixture';

const HEADER = ['Transaction Date', 'Settlement Date', 'Action', 'Symbol', 'Description', 'Quantity', 'Price', 'Gross Amount', 'Commission', 'Net Amount', 'Currency', 'Account #', 'Activity Type', 'Account Type'];
// Synthetic rows: a deposit, a US-dollar dividend on a Sunday, a buy; dates as stored day counts.
const ROWS: (string | number)[][] = [
  ['Activity export'],
  HEADER,
  [46328, 46330, 'DEP', '', 'CONTRIBUTION', 0, 0, 500, 0, 500, 'CAD', '000-TEST', 'Deposits', 'Example'],
  [46334, 46334, 'DIV', 'ABC', 'ABC INC DIVIDEND', 0, 0, 12.34, 0, 12.34, 'USD', '000-TEST', 'Dividends', 'Example'],
  [46335, 46337, 'Buy', 'XYZ', 'XYZ CORP', 10, 52.1, -521, 0, -521, 'CAD', '000-TEST', 'Trades', 'Example'],
];
const VALET = 'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json**';

async function reset(page: Page) {
  await page.goto('./');
  await page.evaluate(() => new Promise<void>((resolve) => {
    localStorage.setItem('magpie:seed', '1');
    const req = indexedDB.deleteDatabase('magpie');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }));
  await page.goto('./#/import');
  await page.reload();
  await page.getByTestId('file-any').waitFor();
}

async function choose(page: Page, rows: (string | number)[][]) {
  const buffer = Buffer.from(await xlsxBytes(rows));
  await page.getByTestId('file-any').setInputFiles({ name: 'activity.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
}

test('a broker activity export imports into an investment account, US dollars converted, squared to the typed value', async ({ page }) => {
  const asked: string[] = [];
  await page.route(VALET, async (route) => {
    asked.push(route.request().url());
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ observations: [{ d: '2026-11-06', FXUSDCAD: { v: '1.4113' } }] }) });
  });
  await reset(page);
  await choose(page, ROWS);
  await page.getByTestId('imp-account').selectOption({ label: 'Brokerage' });
  await expect(page.getByTestId('imp-summary')).toContainText('3 new');
  // The dividend is dated Sunday 2026-11-08 and takes Friday's rate.
  expect(asked).toEqual(['https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=2026-10-29&end_date=2026-11-08']);
  await expect(page.getByTestId('inv-rates-credit')).toContainText('Bank of Canada');
  const table = page.locator('table').first();
  await expect(table).toContainText('US$12.34 at 1.4113');
  await expect(table).toContainText('$17.42');
  await expect(table).toContainText('Bought 10 XYZ at 52.10');
  await page.getByTestId('inv-value').fill('12,345.67');
  await expect(page.getByTestId('inv-adjust-note')).toContainText(/Books a (gain|loss) of \$/);
  await page.getByTestId('commit-import').click();
  await expect(page.getByTestId('undo-toast')).toBeVisible();

  await page.goto('./#/accounts');
  await expect(page.getByTestId('acct-acc_inv')).toContainText('$12,345.67');
  await page.goto('./#/settings');
  await expect(page.getByTestId('invest-privacy')).toContainText('www.bankofcanada.ca');

  // The same file again creates nothing, and the account is picked from the remembered Account #.
  await page.goto('./#/import');
  await choose(page, ROWS);
  await expect(page.getByTestId('imp-account')).toHaveValue('acc_inv');
  await expect(page.getByTestId('imp-summary')).toContainText('3 already imported');
});

test('a file with only Canadian-dollar rows asks the Bank of Canada nothing; a file of two accounts asks which', async ({ page }) => {
  let asked = 0;
  await page.route(VALET, (route) => { asked++; return route.abort(); });
  await reset(page);
  const two = [...ROWS.slice(0, 3), ['2026-11-03', '', 'DEP', '', 'CONTRIBUTION', '', '', '', '', 7, 'CAD', '000-OTHER', 'Deposits', 'Example']];
  await choose(page, two);
  await expect(page.getByTestId('inv-account-no')).toBeVisible();
  await expect(page.getByTestId('imp-summary')).toHaveCount(0);
  await page.getByTestId('inv-account-no').selectOption('000-OTHER');
  await page.getByTestId('imp-account').selectOption({ label: 'Brokerage' });
  await expect(page.getByTestId('imp-summary')).toContainText('1 new');
  expect(asked).toBe(0);
  // After one account is imported the file stays for the other, now the only one, so it is taken without asking.
  await page.getByTestId('commit-import').click();
  await expect(page.getByTestId('inv-account-no')).toHaveCount(0);
  await page.getByTestId('imp-account').selectOption({ label: 'Brokerage' });
  await expect(page.getByTestId('imp-summary')).toContainText('1 in file: 0 already imported, 0 matched, 1 new');
  expect(asked).toBe(0);
});

test('when the Bank of Canada cannot be reached the file waits: Retry asks again, Skip moves on', async ({ page }) => {
  let reachable = false;
  await page.route(VALET, (route) => reachable
    ? route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ observations: [{ d: '2026-11-06', FXUSDCAD: { v: '1.4113' } }] }) })
    : route.abort());
  await reset(page);
  await choose(page, ROWS);
  await expect(page.getByTestId('candidates-error')).toHaveText('Could not reach the Bank of Canada.');
  await expect(page.getByTestId('commit-import')).toHaveCount(0);
  await expect(page.getByTestId('skip-file')).toBeVisible();
  reachable = true;
  await page.getByTestId('inv-rates-retry').click();
  await page.getByTestId('imp-account').selectOption({ label: 'Brokerage' });
  await expect(page.getByTestId('imp-summary')).toContainText('3 new');
  await page.getByTestId('skip-file').click();
  await expect(page.getByTestId('imp-summary')).toHaveCount(0);
});

test('a current value Magpie cannot read stops the import and says so', async ({ page }) => {
  await page.route(VALET, (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ observations: [{ d: '2026-11-06', FXUSDCAD: { v: '1.4113' } }] }) }));
  await reset(page);
  await choose(page, ROWS);
  await page.getByTestId('imp-account').selectOption({ label: 'Brokerage' });
  await page.getByTestId('inv-value').fill('12 345,67');
  await expect(page.getByTestId('inv-value-error')).toHaveText('Magpie cannot read that amount; type it as 12345.67.');
  await expect(page.getByTestId('commit-import')).toBeDisabled();
  await page.getByTestId('inv-value').fill('');
  await expect(page.getByTestId('commit-import')).toBeEnabled();
});

test('an old Excel file is named as such instead of offered as a CSV', async ({ page }) => {
  await reset(page);
  await page.getByTestId('file-any').setInputFiles({ name: 'old.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]) });
  await expect(page.locator('.import')).toContainText('an Excel 97-2003 file; save it as .xlsx');
  await expect(page.getByTestId('start-mapping')).toHaveCount(0);
});

test('the typed value squares today\'s balance: a future-dated row in the file is left to its own day', async ({ page }) => {
  await reset(page);
  // The seed's brokerage holds $500; the file adds $500 now and $100 dated in 2099.
  await choose(page, [HEADER,
    [46328, 46330, 'DEP', '', 'CONTRIBUTION', 0, 0, 500, 0, 500, 'CAD', '000-TEST', 'Deposits', 'Example'],
    [73000, 73000, 'DEP', '', 'CONTRIBUTION', 0, 0, 100, 0, 100, 'CAD', '000-TEST', 'Deposits', 'Example']]);
  await page.getByTestId('imp-account').selectOption({ label: 'Brokerage' });
  await expect(page.getByTestId('imp-summary')).toContainText('2 new');
  await page.getByTestId('inv-value').fill('1100');
  await expect(page.getByTestId('inv-adjust-note')).toContainText('Books a gain of $100.00');
  await page.getByTestId('inv-value').fill('1000');
  await expect(page.getByTestId('inv-adjust-note')).toContainText('Matches; nothing to book.');
});
