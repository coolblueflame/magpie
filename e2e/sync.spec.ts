import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * An in-memory GitHub shared by every context in a test: the Contents API (JSON and photo files),
 * the receipts/ tree, and raw downloads. `holdPhotos` keeps photo uploads waiting until released.
 */
function fakeGithub() {
  const files = new Map<string, { content: string; sha: string }>();
  let n = 0;
  const puts: string[] = [];
  let release: () => void = () => {};
  let held: Promise<void> | null = null;
  const photos = () => [...files].filter(([p]) => p.startsWith('receipts/'));
  async function install(context: BrowserContext) {
    await context.route('https://api.github.com/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (/\/git\/trees\//.test(url.pathname)) {
        const tree = photos().map(([p, f]) => ({ path: p.slice('receipts/'.length), sha: f.sha, type: 'blob' }));
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tree, truncated: false }) });
        return;
      }
      const m = /^\/repos\/[^/]+\/[^/]+\/contents\/?(.*)$/.exec(url.pathname);
      if (!m) { await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); return; }   // repo metadata
      const path = decodeURIComponent(m[1]!);
      if (req.method() === 'GET' && !path) {
        if (!files.size) { await route.fulfill({ status: 404, body: '' }); return; }
        const root = [...files].filter(([p]) => !p.includes('/')).map(([p, f]) => ({ path: p, sha: f.sha, type: 'file' }));
        if (photos().length) root.push({ path: 'receipts', sha: `tree${n}`, type: 'dir' });
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(root) });
        return;
      }
      if (req.method() === 'GET') {
        const f = files.get(path);
        if (!f) { await route.fulfill({ status: 404, body: '' }); return; }
        if ((req.headers()['accept'] ?? '').includes('raw')) { await route.fulfill({ status: 200, body: Buffer.from(f.content, 'base64') }); return; }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: f.content, encoding: 'base64', sha: f.sha, size: f.content.length }) });
        return;
      }
      if (req.method() === 'DELETE') {
        const body = req.postDataJSON() as { sha: string };
        const existing = files.get(path);
        if (!existing) { await route.fulfill({ status: 404, body: '' }); return; }
        if (existing.sha !== body.sha) { await route.fulfill({ status: 409, body: '' }); return; }
        files.delete(path);
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        return;
      }
      if (req.method() === 'PUT') {
        const body = req.postDataJSON() as { content: string; sha?: string };
        if (path.startsWith('receipts/') && held) await held;
        const existing = files.get(path);
        if (existing && existing.sha !== body.sha) { await route.fulfill({ status: 409, body: '' }); return; }
        const sha = `sha${++n}`;
        files.set(path, { content: body.content, sha });
        puts.push(path);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: { sha } }) });
        return;
      }
      await route.fulfill({ status: 500, body: '' });
    });
  }
  return {
    files, puts, install, photos,
    holdPhotos() { held = new Promise((r) => { release = r; }); },
    releasePhotos() { held = null; release(); },
  };
}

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

test('connect, push on edit, and a second browser pulls the edit', async ({ browser }) => {
  const gh = fakeGithub();
  const a = await browser.newContext();
  await gh.install(a);
  const pageA = await a.newPage();
  await resetWithSeed(pageA);
  await pageA.goto('./#/settings');
  await pageA.getByTestId('sync-owner').fill('someone');
  await pageA.getByTestId('sync-token').fill('github_pat_test');
  await pageA.getByTestId('sync-connect').click();
  await expect(pageA.getByTestId('sync-status')).toContainText('someone/magpie-data: idle');
  await expect(pageA.getByTestId('nav-sync')).toContainText('Synced');
  await expect.poll(() => gh.files.has('active.json')).toBe(true);
  expect(gh.files.has('tx-' + new Date().getFullYear() + '.json') || gh.files.has('tx-' + (new Date().getFullYear() - 1) + '.json')).toBe(true);

  await pageA.goto('./#/');
  await pageA.getByTestId('assigned-cat_fun').click();
  await pageA.getByTestId('assigned-input-cat_fun').fill('123');
  await pageA.getByTestId('assigned-input-cat_fun').press('Enter');
  await expect.poll(() => gh.puts.filter((p) => p === 'assignments.json').length, { timeout: 10000 }).toBeGreaterThanOrEqual(2);

  const b = await browser.newContext();
  await gh.install(b);
  const pageB = await b.newPage();
  await pageB.goto('./');
  await pageB.evaluate(() => new Promise<void>((resolve) => {
    localStorage.removeItem('magpie:seed');
    const req = indexedDB.deleteDatabase('magpie');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }));
  await pageB.goto('./#/settings');
  await pageB.reload();
  await pageB.getByTestId('sync-owner').fill('someone');
  await pageB.getByTestId('sync-token').fill('github_pat_test');
  await pageB.getByTestId('sync-connect').click();
  await expect(pageB.getByTestId('sync-status')).toContainText('idle');
  await pageB.goto('./#/');
  await pageB.getByTestId('rta').waitFor();
  await expect(pageB.getByTestId('assigned-cat_fun')).toHaveText('$123.00');
  await expect(pageB.getByTestId('available-cat_groc')).toHaveText('$606.55');

  await pageB.getByTestId('nav-settings').click();
  await pageB.getByTestId('sync-disconnect').click();
  await expect(pageB.getByTestId('sync-connect')).toBeVisible();
  await a.close();
  await b.close();
});

/** Connect this page's Magpie to the fake data repo. */
async function connect(page: Page) {
  await page.goto('./#/settings');
  await page.getByTestId('sync-owner').fill('someone');
  await page.getByTestId('sync-token').fill('github_pat_test');
  await page.getByTestId('sync-connect').click();
  await expect(page.getByTestId('sync-status')).toContainText('idle');
}

/** A small JPEG drawn in the page. */
async function smallJpeg(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 400;
    c.height = 300;
    c.getContext('2d')!.fillRect(50, 50, 100, 100);
    return (await new Promise<string>((r) => c.toBlob((b) => { const f = new FileReader(); f.onload = () => r(String(f.result).split(',')[1]!); f.readAsDataURL(b!); }, 'image/jpeg', 0.85)));
  });
  return Buffer.from(b64, 'base64');
}

/** Opens the newest Groceries row of the current month in the category view's editor. */
async function openGroceriesRow(page: Page) {
  await page.goto('./#/');
  await page.getByTestId('cat-open-cat_groc').click();
  await page.locator('[data-testid^="cv-row-"]').first().locator('td.date').click();
  await expect(page.getByTestId('photos')).toBeVisible();
}

test('a photo syncs to receipts/, another browser shows it once uploaded, and removing it deletes the file', async ({ browser }) => {
  const gh = fakeGithub();
  const a = await browser.newContext();
  await gh.install(a);
  const pageA = await a.newPage();
  await resetWithSeed(pageA);
  await connect(pageA);
  gh.holdPhotos();
  await openGroceriesRow(pageA);
  await pageA.getByTestId('photo-attach').setInputFiles({ name: 'r.jpg', mimeType: 'image/jpeg', buffer: await smallJpeg(pageA) });
  await expect(pageA.locator('[data-testid^="photo-thumb-"]')).toHaveCount(1);
  const id = (await pageA.locator('[data-testid^="photo-thumb-"]').getAttribute('data-testid'))!.replace('photo-thumb-', '');
  const activeHas = () => Buffer.from(gh.files.get('active.json')?.content ?? '', 'base64').toString().includes(id);
  await expect.poll(activeHas, { timeout: 15000 }).toBe(true);

  const b = await browser.newContext();
  await gh.install(b);
  const pageB = await b.newPage();
  await pageB.goto('./');
  await pageB.evaluate(() => new Promise<void>((resolve) => {
    localStorage.removeItem('magpie:seed');
    const req = indexedDB.deleteDatabase('magpie');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }));
  await pageB.reload();
  await connect(pageB);
  await openGroceriesRow(pageB);
  await expect(pageB.getByTestId(`photo-missing-${id}`)).toHaveText('Not synced yet');

  gh.releasePhotos();
  await expect.poll(() => gh.files.has(`receipts/${id}.jpg`), { timeout: 15000 }).toBe(true);
  // Without reopening the editor: a click on the placeholder tries again.
  await pageB.getByTestId(`photo-missing-${id}`).click();
  await expect(pageB.getByTestId(`photo-thumb-${id}`)).toBeVisible();

  await pageA.getByTestId(`photo-remove-${id}`).click();
  await expect.poll(() => gh.files.has(`receipts/${id}.jpg`), { timeout: 15000 }).toBe(false);
  await a.close();
  await b.close();
});

test('a rejected token shows the error and connects nothing', async ({ context, page }) => {
  await context.route('https://api.github.com/**', (route) => route.fulfill({ status: 401, body: '' }));
  await resetWithSeed(page);
  await page.goto('./#/settings');
  await page.getByTestId('sync-owner').fill('someone');
  await page.getByTestId('sync-token').fill('nope');
  await page.getByTestId('sync-connect').click();
  await expect(page.getByTestId('sync-error')).toContainText('Token rejected');
  await expect(page.getByTestId('sync-status')).toHaveCount(0);
});

test('an inbox tile waiting for its picture loads after a later sync, and one removed elsewhere leaves with its picture let go', async ({ browser }) => {
  const gh = fakeGithub();
  const a = await browser.newContext();
  await gh.install(a);
  const pageA = await a.newPage();
  await resetWithSeed(pageA);
  await connect(pageA);
  gh.holdPhotos();
  await pageA.goto('./#/inbox');
  await pageA.getByTestId('inbox-choose').setInputFiles({ name: 'r.jpg', mimeType: 'image/jpeg', buffer: await smallJpeg(pageA) });
  const tile = pageA.getByTestId('inbox-list').locator('li');
  await expect(tile).toHaveCount(1);
  const id = (await tile.getAttribute('data-testid'))!.replace('inbox-photo-', '');
  await expect.poll(() => Buffer.from(gh.files.get('active.json')?.content ?? '', 'base64').toString().includes(id), { timeout: 15000 }).toBe(true);

  const b = await browser.newContext();
  await gh.install(b);
  const pageB = await b.newPage();
  await pageB.goto('./');
  await pageB.evaluate(() => new Promise<void>((resolve) => {
    localStorage.removeItem('magpie:seed');
    const req = indexedDB.deleteDatabase('magpie');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }));
  await pageB.reload();
  await connect(pageB);
  await pageB.goto('./#/inbox');
  await pageB.evaluate(() => {
    const w = window as unknown as { revoked: number };
    w.revoked = 0;
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (u: string) => { w.revoked++; revoke(u); };
  });
  await expect(pageB.getByTestId(`inbox-photo-${id}`)).toContainText('Not synced yet');

  gh.releasePhotos();
  await expect.poll(() => gh.files.has(`receipts/${id}.jpg`), { timeout: 15000 }).toBe(true);
  // B's own edit runs a sync; when it settles the waiting tile tries again.
  await pageB.getByTestId('inbox-choose').setInputFiles({ name: 'b.jpg', mimeType: 'image/jpeg', buffer: await smallJpeg(pageB) });
  await expect(pageB.getByTestId(`inbox-photo-${id}`).locator('img')).toBeVisible({ timeout: 15000 });

  // Removed on A, gone from B at B's next sync, its object URL revoked while the screen stays open.
  const pushed = gh.puts.filter((p) => p === 'active.json').length;
  await pageA.getByTestId(`inbox-remove-${id}`).click();
  await expect.poll(() => gh.puts.filter((p) => p === 'active.json').length, { timeout: 15000 }).toBeGreaterThan(pushed);
  await pageB.getByTestId('inbox-choose').setInputFiles({ name: 'c.jpg', mimeType: 'image/jpeg', buffer: await smallJpeg(pageB) });
  await expect(pageB.getByTestId(`inbox-photo-${id}`)).toHaveCount(0, { timeout: 15000 });
  expect(await pageB.evaluate(() => (window as unknown as { revoked: number }).revoked)).toBeGreaterThanOrEqual(1);
  await a.close();
  await b.close();
});
