import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';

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

/**
 * A made-up card receipt rendered as a photo, so OCR reads real pixels. The card numbers are masked
 * with X: a long run of asterisks garbles the digits after it even in clean print, a limit of the
 * OCR rather than of what this test covers.
 */
async function receiptPhoto(browser: Browser, path: string, lines: string[]) {
  const page = await browser.newPage();
  // Spaced like a thermal printer's characters: tightly set asterisks run into the digits after them.
  await page.setContent(`<div id="r" style="display:inline-block;background:#fff;color:#000;padding:40px 50px;font:bold 34px/1.6 monospace;letter-spacing:0.15em;white-space:pre">${lines.join('\n')}</div>`);
  await page.locator('#r').screenshot({ path });
  await page.close();
}

const yesterday = () => { const d = new Date(Date.now() - 86_400_000); return { iso: d.toISOString().slice(0, 10), printed: d.toISOString().slice(0, 10).replaceAll('-', '/') }; };

test('quick add works through a folder of receipt photos, prefilling what it read and skipping finished photos next time', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const day = yesterday();
  const folder = testInfo.outputPath('receipts');
  mkdirSync(folder, { recursive: true });
  await receiptPhoto(browser, `${folder}/IMG_0001.png`, ['CORNER GROCER', '12 Example Street', `DATE/TIME: ${day.printed} 14:05`, 'ACCT: XXXXXXXXXXXX4321', 'AMOUNT: $42.10', 'TOTAL $42.10', 'APPROVED THANK YOU']);
  await receiptPhoto(browser, `${folder}/IMG_0002.png`, ['PAPER SHOP', `DATE/TIME: ${day.printed} 09:12`, 'CARD: XXXXXXXXXXXX9999', 'AMOUNT: $12.34', 'TOTAL $12.34']);

  // Every OCR file must come from Magpie's own site.
  const cdn: string[] = [];
  await page.route('**/cdn.jsdelivr.net/**', (route) => { cdn.push(route.request().url()); return route.abort(); });

  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('acct-menu-acc_card').locator('summary').click();
  await page.getByTestId('acct-menu-acc_card-cards').click();
  await page.getByTestId('acct-cards-acc_card').fill('4321');
  await page.getByTestId('acct-cards-acc_card').press('Enter');

  await page.getByTestId('nav-add').click();
  await page.getByTestId('qa-folder').setInputFiles(folder);
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 1 of 2');
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0001.png');
  await expect(page.getByTestId('ed-card')).toHaveValue('4321', { timeout: 60_000 });
  await expect(page.getByTestId('ed-account')).toHaveValue('acc_card');
  await expect(page.getByTestId('ed-date')).toHaveValue(day.iso);
  await expect(page.getByTestId('ed-outflow')).toHaveValue('42.10');
  await expect(page.getByTestId('qa-photo')).toBeVisible();
  await expect(page.locator('[data-testid^="ed-warn-"]')).toHaveCount(0);
  await page.getByTestId('ed-payee').fill('Corner Grocer');
  await page.getByTestId('ed-save').click();

  // The second photo's card is not one of the owner's: it is filled in, with a warning.
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('12.34', { timeout: 60_000 });
  await expect(page.getByTestId('ed-warn-card')).toBeVisible();
  await expect(page.getByTestId('ed-warn-card')).toHaveAttribute('title', 'not one of your cards');
  await expect(page.getByTestId('ed-warn-date')).toHaveCount(0);
  // Typing in the field clears its warning.
  await page.getByTestId('ed-card').fill('4321');
  await expect(page.getByTestId('ed-warn-card')).toHaveCount(0);
  await page.getByTestId('qa-photo-skip').click();
  await expect(page.getByTestId('qa-queue')).toContainText('All 2 receipts gone through');
  await expect(page.getByTestId('qa-added')).toContainText('Corner Grocer');

  // Next visit, the finished photo is left out; the skipped one is still there.
  await page.reload();
  await page.getByTestId('qa-folder').setInputFiles(folder);
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 1 of 1');
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0002.png');
  expect(cdn).toEqual([]);
});
