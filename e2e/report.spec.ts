import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

async function setReport(page: Page) {
  await page.goto('./#/settings');
  await page.getByTestId('report-heading').fill('Example Org');
  await page.getByTestId('report-heading').blur();
  await page.getByTestId('report-name').fill('Pat Example');
  await page.getByTestId('report-name').blur();
  await expect(page.getByTestId('report-name')).toHaveValue('Pat Example');
}

/** A small synthetic receipt photo. */
async function receiptJpeg(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 400;
    c.height = 600;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#000';
    g.font = '30px sans-serif';
    g.fillText('TOTAL 12.34', 40, 300);
    return c.toDataURL('image/jpeg', 0.9);
  });
  return Buffer.from(url.split(',')[1]!, 'base64');
}

/** Groceries over all time (the seed has one row a month); its first two rows' keys, payees and dates, newest first. */
async function groceries(page: Page) {
  await page.goto('./#/');
  await page.getByTestId('cat-open-cat_groc').click();
  await page.getByTestId('cv-all').click();
  const rows = page.locator('[data-testid^="cv-row-"]');
  await expect(rows.nth(1)).toBeVisible();
  const out: { key: string; payee: string; date: string }[] = [];
  for (const i of [0, 1]) {
    const r = rows.nth(i);
    out.push({ key: (await r.getAttribute('data-testid'))!.slice('cv-row-'.length), payee: (await r.locator('td').nth(3).innerText()).trim(), date: (await r.locator('td.date').innerText()).trim() });
  }
  return out;
}

/** Keeps a photo with the row and gives it tax. */
async function photoAndTax(page: Page, key: string, jpeg: Buffer) {
  await page.getByTestId(`cv-row-${key}`).locator('td.date').click();
  await page.getByTestId('photo-attach').setInputFiles({ name: 'r.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await expect(page.locator('[data-testid^="photo-thumb-"]')).toHaveCount(1);
  await page.getByTestId('ed-tax').click();
  await page.getByTestId('ed-gst').fill('1.00');
  await page.getByTestId('ed-pst').fill('0.50');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('ed-save')).toHaveCount(0);
}

/** The stored zip's entries by name, read through its central directory. */
function unzip(buf: Buffer): Map<string, Buffer> {
  const eocd = buf.length - 22;
  expect(buf.readUInt32LE(eocd)).toBe(0x06054b50);
  const out = new Map<string, Buffer>();
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < buf.readUInt16LE(eocd + 10); i++) {
    const nameLen = buf.readUInt16LE(p + 28), size = buf.readUInt32LE(p + 20), local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    out.set(name, buf.subarray(start, start + size));
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

async function download(page: Page, click: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: dl.suggestedFilename(), zip: unzip(readFileSync((await dl.path())!)) };
}

test('export downloads a zip with the PDF and numbered photos, then marks the rows reported', async ({ page }) => {
  await resetWithSeed(page);
  const jpeg = await receiptJpeg(page);
  await setReport(page);
  const [a, b] = await groceries(page);
  await photoAndTax(page, a!.key, jpeg);
  await page.getByTestId(`cv-pick-${a!.key}`).check();
  await page.getByTestId(`cv-pick-${b!.key}`).check();
  await page.getByTestId('cv-export').click();
  const problems = page.getByTestId('cv-export-problems');
  await expect(problems).toContainText(`No photo: `);
  await expect(problems).toContainText(`No tax entered: `);
  await expect(problems.locator('li')).toHaveCount(2);
  await expect(problems).toContainText(b!.payee);

  const { name, zip } = await download(page, () => page.getByTestId('cv-export-anyway').click());
  const months = [...new Set([a!.date, b!.date].map((d) => d.slice(0, 7)))].sort();
  const label = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
  const [first, last] = [months[0]!, months[months.length - 1]!];
  const period = first === last ? label(first) : first.slice(0, 4) === last.slice(0, 4) ? `${label(first).slice(0, 3)}-${label(last)}` : `${label(first)}-${label(last)}`;
  const title = `Example Org - Pat Example ${period}`;
  expect(name).toBe(`${title}.zip`);
  expect(zip.has(`${title}/`)).toBe(true);
  expect(zip.get(`${title}/${title}.pdf`)!.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
  const photos = [...zip.keys()].filter((k) => k.endsWith('.jpg'));
  expect(photos).toHaveLength(1);
  expect(photos[0]).toMatch(new RegExp(`^${title}/0[12] - ${a!.payee.replace(/[^\p{L}\p{N} ]/gu, '')}\\.jpg$`, 'u'));
  expect([...zip.get(photos[0]!)!.subarray(0, 2)]).toEqual([0xff, 0xd8]);
  await expect(page.getByTestId(`cv-reported-${a!.key}`)).toContainText('Reported ');
  await expect(page.getByTestId(`cv-reported-${b!.key}`)).toContainText('Reported ');
});

test('a row fixed while the problem list is open is exported as it is now', async ({ page }) => {
  await resetWithSeed(page);
  const jpeg = await receiptJpeg(page);
  await setReport(page);
  const [a, b] = await groceries(page);
  await photoAndTax(page, a!.key, jpeg);
  await page.getByTestId(`cv-pick-${a!.key}`).check();
  await page.getByTestId(`cv-pick-${b!.key}`).check();
  await page.getByTestId('cv-export').click();
  await expect(page.getByTestId('cv-export-problems')).toContainText('No tax entered: ');
  // The list stays open while the second row gets its tax.
  await page.getByTestId(`cv-row-${b!.key}`).locator('td.date').click();
  await page.getByTestId('ed-tax').click();
  await page.getByTestId('ed-gst').fill('7.77');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId('ed-save')).toHaveCount(0);
  const { zip } = await download(page, () => page.getByTestId('cv-export-anyway').click());
  const pdf = [...zip.entries()].find(([k]) => k.endsWith('.pdf'))![1].toString('latin1');
  expect(pdf).toContain('(7.77) Tj');
});

test('nothing to fix exports straight away', async ({ page }) => {
  await resetWithSeed(page);
  const jpeg = await receiptJpeg(page);
  await setReport(page);
  const [a] = await groceries(page);
  await photoAndTax(page, a!.key, jpeg);
  await page.getByTestId(`cv-pick-${a!.key}`).check();
  const { zip } = await download(page, () => page.getByTestId('cv-export').click());
  await expect(page.getByTestId('cv-export-problems')).toHaveCount(0);
  expect([...zip.keys()].filter((k) => k.endsWith('.jpg'))).toHaveLength(1);
});

test('a photo not on this device is named and left out', async ({ page }) => {
  await resetWithSeed(page);
  const jpeg = await receiptJpeg(page);
  await setReport(page);
  const [a] = await groceries(page);
  await photoAndTax(page, a!.key, jpeg);
  // The bytes go; the photo's row stays, as on a device that has not downloaded it.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('magpie');
    req.onsuccess = () => {
      const tx = req.result.transaction('photoData', 'readwrite');
      tx.objectStore('photoData').clear();
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.getByTestId(`cv-pick-${a!.key}`).check();
  await page.getByTestId('cv-export').click();
  await expect(page.getByTestId('cv-export-problems')).toContainText('Photo not on this device yet: ');
  const { zip } = await download(page, () => page.getByTestId('cv-export-anyway').click());
  expect([...zip.keys()].filter((k) => k.endsWith('.pdf'))).toHaveLength(1);
  expect([...zip.keys()].filter((k) => k.endsWith('.jpg'))).toHaveLength(0);
});

test('a signature not on this device is named before an unsigned report is exported', async ({ page }) => {
  await resetWithSeed(page);
  const jpeg = await receiptJpeg(page);
  await setReport(page);
  await page.getByTestId('report-signature').setInputFiles({ name: 'sig.png', mimeType: 'image/png', buffer: await signaturePng(page) });
  await expect(page.getByTestId('report-signature-img')).toBeVisible();
  const [a] = await groceries(page);
  await photoAndTax(page, a!.key, jpeg);
  // Only the signature's bytes go: the photo stored first is the receipt's.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('magpie');
    req.onsuccess = () => {
      const tx = req.result.transaction(['photos', 'photoData'], 'readwrite');
      const all = tx.objectStore('photos').getAll();
      all.onsuccess = () => {
        const sig = (all.result as { id: string; kind: string }[]).find((p) => p.kind === 'signature')!;
        tx.objectStore('photoData').delete(sig.id);
      };
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.getByTestId(`cv-pick-${a!.key}`).check();
  await page.getByTestId('cv-export').click();
  await expect(page.getByTestId('cv-export-problems')).toHaveText('Signature not on this device yet: the report will be unsigned');
  const { zip } = await download(page, () => page.getByTestId('cv-export-anyway').click());
  const pdf = [...zip.entries()].find(([k]) => k.endsWith('.pdf'))![1].toString('latin1');
  expect(pdf).not.toContain('/XObject');
  expect([...zip.keys()].filter((k) => k.endsWith('.jpg'))).toHaveLength(1);
});

test('a ticked row moved to another category no longer counts as ticked', async ({ page }) => {
  await resetWithSeed(page);
  await setReport(page);
  const [a] = await groceries(page);
  await page.getByTestId(`cv-pick-${a!.key}`).check();
  await expect(page.getByTestId('cv-export')).toBeEnabled();
  await page.getByTestId(`cv-row-${a!.key}`).locator('td.date').click();
  await pick(page.getByTestId('ed-target'), 'cat:cat_fun');
  await page.getByTestId('ed-save').click();
  await expect(page.getByTestId(`cv-row-${a!.key}`)).toHaveCount(0);
  await expect(page.getByTestId('cv-export')).toHaveAttribute('title', 'Tick the rows to export');
});

test('export needs a heading and a name', async ({ page }) => {
  // The shown month has a Groceries outflow, so only the missing settings hold the button back.
  const thisMonth = async () => {
    await page.goto('./#/');
    await page.getByTestId('cat-open-cat_groc').click();
    await expect(page.locator('[data-testid^="cv-row-"]').first()).toBeVisible();
  };
  await resetWithSeed(page);
  await thisMonth();
  await expect(page.getByTestId('cv-export')).toBeDisabled();
  await expect(page.getByTestId('cv-export')).toHaveAttribute('title', "Set the report's heading and name in Settings first.");
  await setReport(page);
  await thisMonth();
  await expect(page.getByTestId('cv-export')).toBeEnabled();
});

test('All time needs ticked rows', async ({ page }) => {
  await resetWithSeed(page);
  await setReport(page);
  const [a] = await groceries(page);
  await expect(page.getByTestId('cv-export')).toBeDisabled();
  await expect(page.getByTestId('cv-export')).toHaveAttribute('title', 'Tick the rows to export');
  await page.getByTestId(`cv-pick-${a!.key}`).check();
  await expect(page.getByTestId('cv-export')).toBeEnabled();
});
