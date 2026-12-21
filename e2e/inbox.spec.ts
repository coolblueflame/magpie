import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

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

/** A synthetic receipt-shaped JPEG drawn in the page. */
async function jpeg(page: Page, text: string): Promise<Buffer> {
  const b64 = await page.evaluate(async (t) => {
    const c = document.createElement('canvas');
    c.width = 600;
    c.height = 900;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000';
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText(t, 40, 200);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
    let bin = '';
    for (const x of new Uint8Array(await blob.arrayBuffer())) bin += String.fromCharCode(x);
    return btoa(bin);
  }, text);
  return Buffer.from(b64, 'base64');
}

test('photos chosen on a phone wait in the inbox; Remove takes one out and Ctrl+Z puts it back', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/inbox');
  await expect(page.getByTestId('inbox-sync-note')).toContainText('Sync is not connected on this device');
  await expect(page.getByTestId('inbox-take')).toHaveAttribute('capture', 'environment');
  await expect(page.getByTestId('inbox-empty')).toBeVisible();
  // The nav wraps on a phone rather than making the page scroll sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const [a, b] = [await jpeg(page, 'TOTAL $1.00'), await jpeg(page, 'TOTAL $2.00')];
  await page.getByTestId('inbox-choose').setInputFiles([
    { name: 'a.jpg', mimeType: 'image/jpeg', buffer: a },
    { name: 'notes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') },
    { name: 'b.jpg', mimeType: 'image/jpeg', buffer: b },
  ]);
  const photos = page.getByTestId('inbox-list').locator('[data-testid^="inbox-photo-"]');
  await expect(photos).toHaveCount(2);
  await expect(page.getByTestId('inbox-error')).toHaveText('Could not read notes.jpg as a picture.');
  await expect(photos.first().locator('img')).toBeVisible();
  const first = (await photos.first().getAttribute('data-testid'))!.replace('inbox-photo-', '');
  await page.getByTestId(`inbox-remove-${first}`).click();
  await expect(photos).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(photos).toHaveCount(2);
});

test('on a phone, the alerts and history panels open inside the screen', async ({ page }) => {
  await resetWithSeed(page);
  for (const [open, panel] of [['nav-alerts', '[data-testid="nav-alerts"] .panel'], ['nav-history', 'details:has([data-testid="nav-history"]) .panel']] as const) {
    await page.getByTestId(open).locator('summary').or(page.getByTestId(open)).first().click();
    const box = (await page.locator(panel).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 800);
  }
});

test('on a phone, the budget fits the screen: name, assigned and available, and Move money opens inside it', async ({ page }) => {
  await resetWithSeed(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.getByTestId('assigned-cat_groc')).toBeVisible();
  await expect(page.getByTestId('available-cat_groc')).toBeVisible();
  await expect(page.getByTestId('activity-cat_groc')).toBeHidden();
  await expect(page.getByTestId('goal-cat_groc')).toBeHidden();
  await page.getByTestId('available-cat_groc').click();
  const box = (await page.locator('.popover').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});
