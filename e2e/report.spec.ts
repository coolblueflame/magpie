import { expect, test, type Page } from '@playwright/test';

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

/** A synthetic signature: a black scribble on a transparent 300x100 PNG. */
async function signaturePng(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 300;
    c.height = 100;
    const g = c.getContext('2d')!;
    g.lineWidth = 6;
    g.beginPath();
    g.moveTo(20, 70);
    g.bezierCurveTo(80, 10, 140, 90, 280, 30);
    g.stroke();
    return c.toDataURL('image/png');
  });
  return Buffer.from(url.split(',')[1]!, 'base64');
}

/** The colour of a pixel of a shown image, read through a canvas. */
const pixel = (page: Page, testid: string, x: number, y: number) => page.getByTestId(testid).evaluate((img: HTMLImageElement, [px, py]) => {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext('2d')!;
  g.drawImage(img, 0, 0);
  return [...g.getImageData(px!, py!, 1, 1).data];
}, [x, y]);

test('report settings are kept, and a transparent signature is kept on white', async ({ page }) => {
  await resetWithSeed(page);
  await page.goto('./#/settings');
  await expect(page.getByTestId('report-subheading')).toHaveValue('Expense Report');
  await page.getByTestId('report-heading').fill('Example Org');
  await page.getByTestId('report-heading').blur();
  await page.getByTestId('report-name').fill('Pat Example');
  await page.getByTestId('report-name').blur();
  await page.getByTestId('report-signature').setInputFiles({ name: 'sig.png', mimeType: 'image/png', buffer: await signaturePng(page) });
  await expect(page.getByTestId('report-signature-img')).toBeVisible();
  await expect.poll(() => page.getByTestId('report-signature-img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(300);
  // A corner the scribble never touches is white, not the black a transparent pixel becomes in a JPEG.
  const corner = await pixel(page, 'report-signature-img', 2, 2);
  expect(corner.slice(0, 3).every((v) => v > 240)).toBe(true);
  // The scribble itself is still dark (the curve's midpoint).
  const ink = await pixel(page, 'report-signature-img', 120, 50);
  expect(ink.slice(0, 3).every((v) => v < 100)).toBe(true);

  await page.reload();
  await expect(page.getByTestId('report-heading')).toHaveValue('Example Org');
  await expect(page.getByTestId('report-subheading')).toHaveValue('Expense Report');
  await expect(page.getByTestId('report-name')).toHaveValue('Pat Example');
  await expect(page.getByTestId('report-signature-img')).toBeVisible();
  await page.getByTestId('report-signature-remove').click();
  await expect(page.getByTestId('report-signature-img')).toHaveCount(0);
  await expect(page.getByTestId('report-name')).toHaveValue('Pat Example');
});
