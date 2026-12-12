// Run from the bridge checkout after check.mjs --keep. Pass its retained directory
// and the format checkout. Requires Chrome and free local ports 18134, 18135 and 18412.
// node benchmarks/collaboration-server/upgrade/hands-off/browser.mjs <retained-dir> <format-checkout>
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { strFromU8, unzipSync } from 'fflate';
import path from 'node:path';
const [build, formatRoot] = process.argv.slice(2);
if (!build || !formatRoot) throw new Error('Pass the retained directory and the format checkout.');
const rooms = mkdtempSync(path.join(tmpdir(), 'review-rooms-'));
const children = new Set();
function run(cwd, args, ready) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, VITE_COLLAB_URL: 'ws://127.0.0.1:18412' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.add(child);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timed out')), 30000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      children.delete(child);
      reject(new Error('server stopped ' + code));
    });
    child.stdout.on('data', (data) => {
      console.log(data.toString().slice(0, 230));
      if (data.toString().includes(ready)) {
        clearTimeout(timer);
        resolve(child);
      }
    });
  });
}
const start = (label) =>
  run(
    path.join(build, label),
    ['server.mjs', '--port', '18412', '--rooms', rooms, '--id', label],
    'listening'
  );
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const pages = [];
try {
  const server = await start('earlier');
  for (const [base, port] of [
    ['.', 18134],
    [formatRoot, 18135],
  ])
    await run(
      path.resolve(base, 'examples/collaboration-hocuspocus'),
      [
        'node_modules/vite/bin/vite.js',
        '--port',
        String(port),
        '--strictPort',
        '--host',
        '127.0.0.1',
      ],
      'Local'
    );
  let offlinePeer;
  let cut = false;
  async function join(url, i) {
    const p = await browser.newPage({ viewport: { width: 1150, height: 790 } });
    pages.push(p);
    p.on('pageerror', (e) => console.log(e.message.slice(0, 200)));
    // Browser offline mode can leave an existing WebSocket alive. Disconnect only
    // the second peer's room socket and refuse its reconnects until the upgrade.
    if (i === 1 && url.includes(':18134/')) {
      await p.routeWebSocket('ws://127.0.0.1:18412/**', async (socket) => {
        if (cut) {
          await socket.close();
          return;
        }
        offlinePeer = socket;
        socket.connectToServer();
      });
    }
    await p.goto(url);
    await p.locator('.collab-seat').nth(i).click();
    await expect(p.locator('.collab-state')).toContainText('Live', { timeout: 20000 });
    return p;
  }
  const a = await join('http://127.0.0.1:18134', 0);
  const b = await join(a.url(), 1);
  const para = (p) =>
    p.locator('.docx-page-content .docx-paragraph-fragment[data-paragraph-id]').first();
  await para(a).click();
  await a.keyboard.type('BeforeZ');
  await expect(b.locator('body')).toContainText('BeforeZ');
  console.log('two peers synced');
  cut = true;
  await offlinePeer.close();
  await expect(b.locator('[data-collaboration-status="offline"]')).toBeVisible({ timeout: 15000 });
  await para(b).click();
  await b.keyboard.type('OfflineW');
  await expect(b.locator('body')).toContainText('OfflineW');
  const done = once(server, 'exit');
  server.kill('SIGTERM');
  await done;
  await expect(a.locator('[data-collaboration-status="upgrading"]')).toBeVisible();
  await start('later');
  cut = false;
  for (const p of [a, b])
    await expect(p.getByRole('button', { name: 'Save a copy' })).toBeVisible({ timeout: 15000 });
  const download = a.waitForEvent('download', { timeout: 10000 });
  await a.getByRole('button', { name: 'Save a copy' }).click();
  const docx = readFileSync(await (await download).path());
  expect(strFromU8(unzipSync(docx)['word/document.xml'])).toContain('BeforeZ');
  console.log('verified recovery download');
  const offline = b.waitForEvent('download', { timeout: 10000 });
  await b.getByRole('button', { name: 'Save a copy' }).click();
  const saved = readFileSync(await (await offline).path());
  expect(strFromU8(unzipSync(saved)['word/document.xml'])).toContain('OfflineW');
  console.log('verified offline recovery copy');
  const c = await join(a.url().replace('18134', '18135'), 0);
  const d = await join(c.url(), 1);
  await expect(c.locator('body')).toContainText('BeforeZ');
  await para(d).click();
  await d.keyboard.type('AfterX');
  await expect(c.locator('body')).toContainText('AfterX');
  await d.keyboard.press('ControlOrMeta+z');
  await expect(c.locator('body')).not.toContainText('AfterX');
  await d.keyboard.press('ControlOrMeta+Shift+z');
  await expect(c.locator('body')).toContainText('AfterX');
  console.log('PASS migration, post-upgrade sync, undo, redo');
} catch (e) {
  for (const page of pages) console.log((await page.locator('body').innerText()).slice(0, 420));
  throw e;
} finally {
  await browser.close();
  await Promise.all(
    [...children].map(async (child) => {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    })
  );
  rmSync(rooms, { recursive: true, force: true });
}
