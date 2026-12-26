import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from '../apps/web/node_modules/playwright/index.mjs';

const assets = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['style.css', 'text/css; charset=utf-8'],
  ['site.js', 'text/javascript; charset=utf-8'],
  ['memrova.svg', 'image/svg+xml'],
]);
const server = createServer(async (request, response) => {
  const name = request.url === '/preview/' ? 'index.html' : request.url.replace(/^\/preview\//, '');
  if (!assets.has(name)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': assets.get(name) });
  response.end(await readFile(new URL('../site/' + name, import.meta.url)));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

let browser;
try {
  const executablePath = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';
  browser = await chromium.launch({ executablePath });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('requestfailed', (request) => failures.push(request.url()));
  page.on('response', (response) => {
    if (!response.ok() || new URL(response.url()).origin !== origin) failures.push(response.url());
  });

  await page.goto(origin + '/preview/');
  await page.getByRole('heading', { name: 'One memory. Every agent.' }).waitFor();
  await page.getByRole('link', { name: 'Try the handoff' }).click();
  assert.equal(new URL(page.url()).hash, '#demo');
  await page.getByText('Ready to retrieve the task context.').waitFor();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText(/Missing worktree changes/).waitFor();
  await page.getByRole('link', { name: 'Open message 12' }).click();
  await page.getByText(/Escaping tests pass\./).waitFor();
  assert.equal(new URL(page.url()).hash, '#synthetic-source');
  await page.getByRole('checkbox', { name: 'Simulate missing edits' }).uncheck();
  await page.locator('#missing-notice').waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: 'Next: test an empty export' }).waitFor();

  await page.getByRole('button', { name: 'Русский' }).click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru');
  await page.getByRole('heading', { name: /Дальше: проверить/ }).waitFor();
  await page.getByRole('button', { name: 'Сбросить' }).click();
  await page.getByText('Можно запросить контекст задачи.').waitFor();
  assert.equal(await page.getByRole('checkbox', { name: /Смоделировать/ }).isChecked(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'continue');

  for (const width of [1440, 768, 320]) {
    await page.setViewportSize({ width, height: 760 });
    for (const language of ['Русский', 'English']) {
      await page.getByRole('button', { name: language }).click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${language} at ${width}px`);
    }
  }
  if (process.env.SITE_SCREENSHOT) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({ path: process.env.SITE_SCREENSHOT, fullPage: true });
  }
  const repositoryFiles = await page.locator('#docs a').evaluateAll((anchors) =>
    anchors.map((anchor) => new URL(anchor.href).pathname.split('/blob/HEAD/')[1]));
  assert.equal(repositoryFiles.length, 5);
  await Promise.all(repositoryFiles.map((name) => access(new URL('../' + name, import.meta.url))));
  assert.deepEqual(failures, []);
  console.log(`Memrova site verified in Chromium ${browser.version()} at 1440, 768 and 320 px`);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
