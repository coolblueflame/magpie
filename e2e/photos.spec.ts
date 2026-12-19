import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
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

/**
 * A synthetic 3000x1500 JPEG with an `Exif` APP1 segment spliced in after its start marker,
 * carrying a marker string that must not survive conversion.
 */
async function jpegWithExif(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 3000;
    c.height = 1500;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000';
    ctx.font = 'bold 120px sans-serif';
    ctx.fillText('TOTAL $12.34', 200, 700);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    // Exif\0\0, an empty big-endian TIFF directory, then the marker text.
    const payload = [...'Exif\0\0'].map((ch) => ch.charCodeAt(0))
      .concat([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
      .concat([...'GPS-SECRET-MARKER'].map((ch) => ch.charCodeAt(0)));
    const len = payload.length + 2;
    const app1 = [0xff, 0xe1, len >> 8, len & 0xff, ...payload];
    const out = new Uint8Array([0xff, 0xd8, ...app1, ...jpeg.subarray(2)]);
    let bin = '';
    for (const x of out) bin += String.fromCharCode(x);
    return btoa(bin);
  });
  return Buffer.from(b64, 'base64');
}

/** What this device stored for each photo: its first bytes, size in pixels, and whether metadata survived. */
function storedPhotos(page: Page) {
  return page.evaluate(() => new Promise<{ head: number[]; width: number; height: number; exif: boolean; marker: boolean }[]>((resolve, reject) => {
    const req = indexedDB.open('magpie');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const all = req.result.transaction('photoData').objectStore('photoData').getAll();
      all.onsuccess = async () => {
        const out = [];
        for (const { data } of all.result as { data: Uint8Array }[]) {
          const text = String.fromCharCode(...data.subarray(0, 4096));
          const bmp = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
          out.push({ head: [data[0]!, data[1]!], width: bmp.width, height: bmp.height, exif: text.includes('Exif\0\0'), marker: text.includes('GPS-SECRET-MARKER') });
        }
        req.result.close();
        resolve(out);
      };
    };
  }));
}

/** Opens the newest Groceries row of the current month in the category view's editor. */
async function openGroceriesRow(page: Page) {
  await page.goto('./#/');
  await page.getByTestId('cat-open-cat_groc').click();
  const row = page.locator('[data-testid^="cv-row-"]').first();
  await row.locator('td.date').click();
  await expect(page.getByTestId('photos')).toBeVisible();
  return row;
}

test('a photo attached to a row is kept as a clean JPEG, viewed, removed and brought back', async ({ page }) => {
  await resetWithSeed(page);
  const jpeg = await jpegWithExif(page);
  await openGroceriesRow(page);
  await page.getByTestId('photo-attach').setInputFiles({ name: 'IMG_0420.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  const thumb = page.locator('[data-testid^="photo-thumb-"]');
  await expect(thumb).toHaveCount(1);

  const [stored] = await storedPhotos(page);
  expect(stored).toEqual({ head: [0xff, 0xd8], width: 2400, height: 1200, exif: false, marker: false });

  await thumb.click();
  await expect(page.getByTestId('photo-viewer')).toBeVisible();
  await expect(page.getByTestId('photo-viewer').locator('img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('photo-viewer')).toBeHidden();

  await page.locator('[data-testid^="photo-remove-"]').click();
  await expect(thumb).toHaveCount(0);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await openGroceriesRow(page);
  await expect(thumb).toHaveCount(1);
});

test('deleting a row takes its photo, and undo brings both back; the row is marked in the category view', async ({ page }) => {
  await resetWithSeed(page);
  const jpeg = await jpegWithExif(page);
  const row = await openGroceriesRow(page);
  const key = (await row.getAttribute('data-testid'))!.replace('cv-row-', '');
  await page.getByTestId('photo-attach').setInputFiles({ name: 'a.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await expect(page.locator('[data-testid^="photo-thumb-"]')).toHaveCount(1);
  await expect(page.getByTestId(`cv-photos-${key}`)).toHaveAttribute('title', '1 photo');

  await page.getByTestId('ed-delete').click();
  await expect(page.getByTestId(`cv-row-${key}`)).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId(`cv-row-${key}`)).toBeVisible();
  await expect(page.getByTestId(`cv-photos-${key}`)).toBeVisible();
  await page.getByTestId(`cv-row-${key}`).locator('td.date').click();
  await expect(page.locator('[data-testid^="photo-thumb-"]')).toHaveCount(1);
});

test('one file that is not a picture is named, and the others still attach', async ({ page }) => {
  await resetWithSeed(page);
  const jpeg = await jpegWithExif(page);
  await openGroceriesRow(page);
  await page.getByTestId('photo-attach').setInputFiles([
    { name: 'notes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture at all') },
    { name: 'good.jpg', mimeType: 'image/jpeg', buffer: jpeg },
  ]);
  await expect(page.getByTestId('photo-error')).toContainText('notes.jpg');
  await expect(page.getByTestId('photo-error')).not.toContainText('good.jpg');
  await expect(page.locator('[data-testid^="photo-thumb-"]')).toHaveCount(1);
});

/** A made-up receipt rendered as a photo, as the receipt reader's own tests make them. */
async function receiptPhoto(browser: Browser, path: string, lines: string[]) {
  const page = await browser.newPage();
  await page.setContent(`<div id="r" style="display:inline-block;background:#fff;color:#000;padding:40px 50px;font:bold 34px/1.6 monospace;letter-spacing:0.15em;white-space:pre">${lines.join('\n')}</div>`);
  await page.locator('#r').screenshot({ path });
  await page.close();
}

test('a second Save while the kept photo converts adds nothing and leaves the next receipt alone', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const folder = testInfo.outputPath('receipts');
  mkdirSync(folder, { recursive: true });
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10).replaceAll('-', '/');
  await receiptPhoto(browser, `${folder}/IMG_0001.png`, ['CORNER GROCER', `DATE/TIME: ${day} 14:05`, 'TOTAL $42.10']);
  await receiptPhoto(browser, `${folder}/IMG_0002.png`, ['PAPER SHOP', `DATE/TIME: ${day} 09:12`, 'TOTAL $12.34']);
  await resetWithSeed(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('qa-folder').setInputFiles(folder);
  await expect(page.getByTestId('ed-outflow')).toHaveValue('42.10', { timeout: 60_000 });
  await page.getByTestId('ed-payee').fill('Corner Grocer');
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await page.getByTestId('qa-keep-photo').check();
  await page.getByTestId('ed-outflow').press('Enter');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0002.png');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);
  expect(await storedPhotos(page)).toHaveLength(1);
  // One more save of the second receipt adds it: the guard lets go once a save is done.
  await expect(page.getByTestId('ed-outflow')).toHaveValue('12.34', { timeout: 60_000 });
  await page.getByTestId('ed-payee').fill('Paper Shop');
  await page.getByTestId('ed-outflow').press('Enter');
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(2);
});

test('quick add keeps the photo only when asked, and a category can ask by default', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const folder = testInfo.outputPath('receipts');
  mkdirSync(folder, { recursive: true });
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  await receiptPhoto(browser, `${folder}/IMG_0001.png`, ['CORNER GROCER', `DATE/TIME: ${day.replaceAll('-', '/')} 14:05`, 'TOTAL $42.10']);
  await receiptPhoto(browser, `${folder}/IMG_0002.png`, ['PAPER SHOP', `DATE/TIME: ${day.replaceAll('-', '/')} 09:12`, 'TOTAL $12.34']);
  await resetWithSeed(page);

  await page.getByTestId('menu-cat_groc').locator('summary').click();
  await expect(page.getByTestId('menu-cat_groc-keep')).toHaveText('Keep receipt photos');
  await page.getByTestId('menu-cat_groc-keep').click();
  await page.getByTestId('menu-cat_groc').locator('summary').click();
  await expect(page.getByTestId('menu-cat_groc-keep')).toHaveText('Stop keeping receipt photos');
  await page.keyboard.press('Escape');

  await page.getByTestId('nav-add').click();
  await page.getByTestId('qa-folder').setInputFiles(folder);
  await expect(page.getByTestId('ed-outflow')).toHaveValue('42.10', { timeout: 60_000 });
  const keep = page.getByTestId('qa-keep-photo');
  // The payee first: typing it can fill the category from the payee's history.
  await page.getByTestId('ed-payee').fill('Corner Grocer');
  await pick(page.getByTestId('ed-target'), 'cat:cat_fun');
  await expect(keep).not.toBeChecked();
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await expect(keep).toBeChecked();
  await page.getByTestId('ed-save').click();

  // The next photo: unticked by hand on a Groceries row, so nothing is kept.
  await expect(page.getByTestId('qa-queue')).toContainText('IMG_0002.png');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('12.34', { timeout: 60_000 });
  await page.getByTestId('ed-payee').fill('Paper Shop');
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await expect(keep).toBeChecked();
  await keep.uncheck();
  await page.getByTestId('ed-save').click();

  const added = page.getByTestId('qa-added');
  await expect(added.locator('li')).toHaveCount(2);
  expect(await storedPhotos(page)).toHaveLength(1);
  await added.locator('li').filter({ hasText: 'Corner Grocer' }).locator('button.row').click();
  await expect(added.locator('[data-testid^="photo-thumb-"]')).toHaveCount(1);
});

test('quick add reads the inbox: a kept photo goes with its row, Not an expense lets one go, Ctrl+Z brings it back', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const folder = testInfo.outputPath('inbox');
  mkdirSync(folder, { recursive: true });
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10).replaceAll('-', '/');
  await receiptPhoto(browser, `${folder}/IMG_0001.png`, ['CORNER GROCER', `DATE/TIME: ${day} 14:05`, 'TOTAL $42.10']);
  await receiptPhoto(browser, `${folder}/IMG_0002.png`, ['PAPER SHOP', `DATE/TIME: ${day} 09:12`, 'TOTAL $12.34']);
  await resetWithSeed(page);
  await page.goto('./#/inbox');
  await page.getByTestId('inbox-choose').setInputFiles([`${folder}/IMG_0001.png`, `${folder}/IMG_0002.png`]);
  await expect(page.getByTestId('inbox-list').locator('li')).toHaveCount(2);

  await page.getByTestId('nav-add').click();
  await expect(page.getByTestId('qa-inbox')).toHaveText('Read the inbox (2)');
  await page.getByTestId('qa-inbox').click();
  await expect(page.getByTestId('ed-outflow')).toHaveValue('42.10', { timeout: 60_000 });
  await page.getByTestId('ed-payee').fill('Corner Grocer');
  await pick(page.getByTestId('ed-target'), 'cat:cat_groc');
  await page.getByTestId('qa-keep-photo').check();
  await page.getByTestId('ed-save').click();

  await expect(page.getByTestId('ed-outflow')).toHaveValue('12.34', { timeout: 60_000 });
  await page.getByTestId('qa-photo-none').click();
  await expect(page.getByTestId('qa-queue')).toContainText('All 2 receipts gone through.');
  await expect(page.getByTestId('nav-inbox-count')).toHaveCount(0);
  await expect(page.getByTestId('qa-inbox')).toHaveCount(0);
  // The kept photo is the inbox's own bytes, attached as they are: still two stored, never a third.
  expect(await storedPhotos(page)).toHaveLength(2);

  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 2 of 2');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('12.34', { timeout: 60_000 });
  await expect(page.getByTestId('nav-inbox-count')).toHaveText('1');

  const added = page.getByTestId('qa-added');
  await added.locator('li').filter({ hasText: 'Corner Grocer' }).locator('button.row').click();
  await expect(added.locator('[data-testid^="photo-thumb-"]')).toHaveCount(1);
});

test('an inbox photo whose picture cannot be fetched (no sync here) is left out and counted, without blaming the phone', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const folder = testInfo.outputPath('inbox');
  mkdirSync(folder, { recursive: true });
  await receiptPhoto(browser, `${folder}/IMG_0001.png`, ['CORNER GROCER', 'TOTAL $42.10']);
  await receiptPhoto(browser, `${folder}/IMG_0002.png`, ['PAPER SHOP', 'TOTAL $12.34']);
  await resetWithSeed(page);
  await page.goto('./#/inbox');
  await page.getByTestId('inbox-choose').setInputFiles([`${folder}/IMG_0001.png`, `${folder}/IMG_0002.png`]);
  await expect(page.getByTestId('inbox-list').locator('li')).toHaveCount(2);
  // As if the newest came from a phone whose sync has not reached this computer: its row, no picture.
  const newest = (await page.getByTestId('inbox-list').locator('li').first().getAttribute('data-testid'))!.replace('inbox-photo-', '');
  await page.evaluate((id) => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('magpie');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('photoData', 'readwrite');
      tx.objectStore('photoData').delete(id);
      tx.oncomplete = () => { req.result.close(); resolve(); };
    };
  }), newest);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('qa-inbox').click();
  await expect(page.getByTestId('qa-inbox-unavailable')).toHaveText('1 photo could not be fetched; check the connection and that sync is on (Settings → Sync).');
  await expect(page.getByTestId('qa-inbox-missing')).toHaveCount(0);
  await expect(page.getByTestId('qa-queue')).toContainText('Receipt 1 of 1');
  await expect(page.getByTestId('ed-outflow')).toHaveValue('42.10', { timeout: 60_000 });
});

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

/** The size of each live photo attached to a transaction, read from the stored picture. */
function attachedSizes(page: Page) {
  return page.evaluate(() => new Promise<{ width: number; height: number }[]>((resolve, reject) => {
    const req = indexedDB.open('magpie');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction(['photos', 'photoData']);
      const rows = tx.objectStore('photos').getAll();
      rows.onsuccess = () => {
        const ids = (rows.result as { id: string; transactionId?: string; deleted?: boolean }[]).filter((p) => p.transactionId && !p.deleted).map((p) => p.id);
        const data = tx.objectStore('photoData').getAll();
        data.onsuccess = async () => {
          const out = [];
          for (const { id, data: bytes } of data.result as { id: string; data: Uint8Array }[]) {
            if (!ids.includes(id)) continue;
            const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
            out.push({ width: bmp.width, height: bmp.height });
          }
          req.result.close();
          resolve(out);
        };
      };
    };
  }));
}

test('a sideways inbox photo the reader turns upright is kept upright', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const folder = testInfo.outputPath('inbox');
  mkdirSync(folder, { recursive: true });
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10).replaceAll('-', '/');
  await receiptPhoto(browser, `${folder}/IMG_0001.png`, ['CORNER GROCER STORE NUMBER 12', `DATE/TIME: ${day} 14:05`, 'TOTAL $42.10']);
  await turnQuarter(browser, `${folder}/IMG_0001.png`);
  await resetWithSeed(page);
  await page.goto('./#/inbox');
  await page.getByTestId('inbox-choose').setInputFiles(`${folder}/IMG_0001.png`);
  await expect(page.getByTestId('inbox-list').locator('li')).toHaveCount(1);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('qa-inbox').click();
  await expect(page.getByTestId('ed-outflow')).toHaveValue('42.10', { timeout: 60_000 });
  await page.getByTestId('ed-payee').fill('Corner Grocer');
  await page.getByTestId('qa-keep-photo').check();
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('qa-added').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('nav-inbox-count')).toHaveCount(0);
  const sizes = await attachedSizes(page);
  expect(sizes).toHaveLength(1);
  expect(sizes[0]!.width).toBeGreaterThan(sizes[0]!.height);
});
