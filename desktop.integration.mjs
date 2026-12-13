import { _electron } from '../webui/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

const home = await mkdtemp(join(tmpdir(), 'hayate-desktop-'));
const executablePath = createRequire(resolve('package.json'))('electron');
const app = await _electron.launch({ executablePath, args: ['.', `--user-data-dir=${home}/data`], env: { ...process.env, HOME: home }, timeout: 20000 });
let closed = false;
try {
  const page = await app.firstWindow({ timeout: 30000 });
  await page.waitForURL('http://127.0.0.1:*/', { timeout: 10000 });
  assert.equal(await page.evaluate(async () => (await fetch('/api/workspace/state')).status), 200);
  assert.equal((await fetch(new URL('/api/workspace/state', page.url()))).status, 403);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  const origin = page.url();
  await app.close(); closed = true;
  await assert.rejects(fetch(origin), 'local gateway must exit with the desktop');
  console.log('Desktop: real Core, workspace, isolated renderer and private loopback OK');
} finally { if (!closed) await app.close(); await rm(home, { recursive: true, force: true }); }
