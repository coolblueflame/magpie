import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

/** The photo at `path` turned a quarter turn clockwise, as a phone pointed straight down can save it. */
async function turnQuarter(browser: Browser, path: string) {
  const page = await browser.newPage();
  const png = readFileSync(path).toString('base64');
  const turned = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.height;
    c.height = img.width;
    const ctx = c.getContext('2d')!;
    ctx.translate(c.width, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(img, 0, 0);
    return c.toDataURL('image/png').split(',')[1]!;
  }, `data:image/png;base64,${png}`);
  writeFileSync(path, Buffer.from(turned, 'base64'));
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

  // Ctrl+Z with a photo still to go brings the saved one straight back, as it was typed.
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await expect(page.getByTestId('ed-payee')).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 1 of 2');
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0001.png');
  await expect(page.getByTestId('ed-payee')).toHaveValue('Corner Grocer');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('42.10');
  await page.getByTestId('ed-save').click();

  // A row in "Added this visit" opens for editing in place, and the photo being checked stays put.
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  const added = page.getByTestId('qa-added');
  await added.locator('li').first().click();
  await expect(added.getByTestId('ed-payee')).toHaveValue('Corner Grocer');
  await added.getByTestId('ed-payee').fill('Corner Grocery');
  await added.getByTestId('ed-save').click();
  await expect(added.getByTestId('ed-payee')).toHaveCount(0);
  await expect(added).toContainText('Corner Grocery');
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0002.png');

  // The second photo's card is not one of the owner's: it is filled in, with a warning.
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('12.34', { timeout: 60_000 });
  await expect(page.getByTestId('ed-warn-card')).toBeVisible();
  await expect(page.getByTestId('ed-warn-card')).toHaveAttribute('title', 'not one of your cards');
  await expect(page.getByTestId('ed-warn-date')).toHaveCount(0);
  // Typing in the field clears its warning.
  await page.getByTestId('ed-card').fill('4321');
  await expect(page.getByTestId('ed-warn-card')).toHaveCount(0);
  await expect(page.getByTestId('qa-added')).toContainText('Corner Grocer');
  // A skipped photo comes back at the end of the pass: here it is the only one left.
  await page.getByTestId('qa-photo-skip').click();
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0002.png');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('12.34');
  await expect(page.getByTestId('qa-queue')).not.toContainText('gone through');

  // Next visit, the finished photo is left out; the skipped one is still there.
  await page.reload();
  await page.getByTestId('qa-folder').setInputFiles(folder);
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 1 of 1');
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0002.png');
  expect(cdn).toEqual([]);
});

test('a sideways photo is read, a payee is learned from its receipt, sums work out in the amount, and one Ctrl+Z puts back the row and the photo', async ({ page, browser }, testInfo) => {
  test.setTimeout(180_000);
  const day = yesterday();
  const folder = testInfo.outputPath('receipts');
  mkdirSync(folder, { recursive: true });
  await receiptPhoto(browser, `${folder}/IMG_0010.png`, ['MAPLE LANE BAKERY', '12 Example Street', `DATE/TIME: ${day.printed} 14:05`, 'ACCT: XXXXXXXXXXXX4321', 'TOTAL $42.10']);
  await turnQuarter(browser, `${folder}/IMG_0010.png`);
  // The same shop with its name printed as a logo OCR cannot read: only the address is left.
  await receiptPhoto(browser, `${folder}/IMG_0011.png`, ['~ ~ ~', '12 Example Street', `DATE/TIME: ${day.printed} 10:30`, 'ACCT: XXXXXXXXXXXX4321', 'TOTAL $10.00']);

  await resetWithSeed(page);
  await page.goto('./#/accounts');
  await page.getByTestId('acct-menu-acc_card').locator('summary').click();
  await page.getByTestId('acct-menu-acc_card-cards').click();
  await page.getByTestId('acct-cards-acc_card').fill('4321');
  await page.getByTestId('acct-cards-acc_card').press('Enter');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('qa-folder').setInputFiles(folder);

  // Turned a quarter turn, the first photo still reads.
  await expect(page.getByTestId('ed-outflow')).toHaveValue('42.10', { timeout: 90_000 });
  await expect(page.getByTestId('ed-card')).toHaveValue('4321');
  // No payee has this shop's name yet: the payee is left empty, not invented.
  await expect(page.getByTestId('ed-payee')).toHaveValue('');
  await page.getByTestId('ed-payee').fill('Neighbourhood Market');
  await page.getByTestId('ed-save').click();

  // The second receipt names no shop, but its address was remembered on the payee.
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('10.00', { timeout: 90_000 });
  await expect(page.getByTestId('ed-payee')).toHaveValue('Neighbourhood Market');
  await expect(page.getByTestId('ed-warn-payee')).toHaveCount(0);

  // Enter on a sum works it out and stays; Enter on the amount then saves.
  await page.getByTestId('ed-memo').fill('birthday cake');
  await page.getByTestId('ed-outflow').fill('10 - 2.50');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('7.50');
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-queue')).toContainText('All 2 receipts gone through');
  await expect(page.getByTestId('qa-added')).toContainText('7.50');

  // Ctrl+Z with the cursor in the fresh entry undoes the save and shows the photo again.
  await expect(page.getByTestId('ed-payee')).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await expect(page.getByTestId('qa-photo')).toBeVisible();
  await expect(page.getByTestId('qa-added')).not.toContainText('7.50');
  // It comes back as it was typed, not as the reader first filled it.
  await expect(page.getByTestId('ed-outflow')).toHaveValue('7.50');
  await expect(page.getByTestId('ed-memo')).toHaveValue('birthday cake');
  await expect(page.getByTestId('ed-payee')).toHaveValue('Neighbourhood Market');
  // Typed-in text keeps Ctrl+Z for itself.
  await page.getByTestId('ed-memo').fill('kept');
  await page.getByTestId('ed-memo').press('Control+z');
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await expect(page.getByTestId('qa-added')).toContainText('42.10');

  // The undone photo is not remembered as done: the next visit shows it.
  await page.reload();
  await page.getByTestId('qa-folder').setInputFiles(folder);
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 1 of 1');
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0011.png');
});
