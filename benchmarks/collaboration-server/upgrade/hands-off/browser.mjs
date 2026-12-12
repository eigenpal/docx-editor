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
const crash = process.argv.includes('--crash');
const children = new Set();
function run(cwd, args, ready, env = {}) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, ...env, VITE_COLLAB_URL: 'ws://127.0.0.1:18412' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.add(child);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Server startup timed out')),
      crash ? 135000 : 30000
    );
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
// --crash runs the actual example servers, including token validation and telemetry.
const entry = (root) => path.resolve(root, 'examples/collaboration-hocuspocus/server/server.ts');
const start = (label) =>
  crash
    ? run(
        process.cwd(),
        [entry(label === 'earlier' ? '.' : formatRoot)],
        'Hocuspocus is listening',
        {
          PORT: '18412',
          COLLAB_SQLITE_PATH: path.join(rooms, 'rooms.sqlite'),
          COLLAB_PREVIOUS_SERVER: label === 'earlier' ? '' : entry('.'),
        }
      )
    : run(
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
    if (!crash && i === 1 && url.includes(':18134/')) {
      await p.routeWebSocket('ws://127.0.0.1:18412/**', async (socket) => {
        if (cut) {
          await socket.close();
          return;
        }
        offlinePeer = socket;
        socket.connectToServer();
      });
    }
    // Wait for the application controls, not every Vite asset on a cold checkout.
    await p.goto(url, { waitUntil: 'commit' });
    await p.locator('.collab-seat').nth(i).click({ timeout: 60000 });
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
  const before = await para(a).textContent();
  console.log('two peers synced');
  if (crash) {
    const done = once(server, 'exit');
    server.kill('SIGKILL');
    await done;
    for (const [peer, marker] of [
      [a, 'AliceLostZ'],
      [b, 'BobLostW'],
    ]) {
      await expect(peer.locator('[data-collaboration-status="offline"]')).toBeVisible({
        timeout: 15000,
      });
      await para(peer).click();
      await peer.keyboard.type(marker);
      await expect(peer.locator('body')).toContainText(marker);
    }
    const offlineCopy = b.waitForEvent('download', { timeout: 10000 });
    await b.getByRole('button', { name: 'Save a copy' }).click();
    const copy = readFileSync(await (await offlineCopy).path());
    expect(strFromU8(unzipSync(copy)['word/document.xml'])).toContain('BobLostW');
    await expect(b.getByRole('button', { name: 'Reload tab' })).toHaveCount(0);
    await start('later');
  } else {
    cut = true;
    await offlinePeer.close();
    await expect(b.locator('[data-collaboration-status="offline"]')).toBeVisible({
      timeout: 15000,
    });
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
      await expect(p.getByRole('button', { name: 'Reload tab' })).toBeVisible({ timeout: 15000 });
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
  }
  // Simulate replacing the web assets at the same public address. Reuse both
  // tabs, so a fresh sign-in or a new room cannot conceal a failed rejoin.
  const [c, d] = await Promise.all(
    [a, b].map(async (page) => {
      const previous = page.url();
      await expect(page.getByRole('alert')).toContainText('older collaboration version', {
        timeout: 20000,
      });
      await page.route('http://127.0.0.1:18134/**', (route) =>
        route.continue({ url: route.request().url().replace(':18134/', ':18135/') })
      );
      page.on('dialog', (dialog) => dialog.accept());
      await Promise.all([
        page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame()),
        page.getByRole('button', { name: 'Reload tab' }).click(),
      ]);
      await expect(page.locator('.collab-state')).toContainText('Live', { timeout: 60000 });
      expect(page.url()).toBe(previous);
      return page;
    })
  );
  console.log('PASS both tabs rejoined after one refresh');
  if (crash) {
    // Clicking the middle of the same paragraph can split the original marker.
    // Remove each concurrent insertion once and compare the entire original text.
    for (const peer of [c, d]) {
      await expect(para(peer)).toContainText('AliceLostZ');
      await expect(para(peer)).toContainText('BobLostW');
      const recovered = await para(peer).textContent();
      expect(recovered.replace('AliceLostZ', '').replace('BobLostW', '')).toBe(before);
    }
    console.log('PASS crash recovery in both editors');
  } else await expect(c.locator('body')).toContainText('BeforeZ');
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
