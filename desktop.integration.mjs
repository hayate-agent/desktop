import { _electron } from '../webui/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
const home = await mkdtemp(join(tmpdir(), 'hayate-desktop-'));
const executablePath = process.env.HAYATE_TEST_EXE || createRequire(resolve('package.json'))('electron');
const server = createServer((req, res) => {
  res.setHeader('content-type','application/json');
  if (process.env.HAYATE_CHECK_KEY && req.headers.authorization !== 'Bearer test-gateway-credential') { res.writeHead(401); return res.end('{}'); }
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'my-model', context_length: 131072 }] }));
  if (req.url === '/v1/chat/completions') {
    res.setHeader('content-type','text/event-stream');
    const chunk = { id:'test', object:'chat.completion.chunk', created:123, model:'my-model' };
    for (const choice of [{delta:{ role:'assistant',content:'Hello from test gateway.' },finish_reason:null},{delta:{},finish_reason:'stop'}]) res.write(`data: ${JSON.stringify({...chunk,choices:[{...choice,index:0}]})}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  res.writeHead(404); res.end();
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const app = await _electron.launch({ executablePath, args: [...(process.env.HAYATE_TEST_EXE ? [] : ['.']), `--user-data-dir=${home}/data`], env: { ...process.env, HOME: home }, timeout: 20000 });
try {
  const page = await app.firstWindow({ timeout: 30000 });
  page.on('pageerror', e => console.error(e.message)); page.setDefaultTimeout(15000);
  await page.waitForURL('file:**/ui/index.html');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.locator('#settings').evaluate(el => {if (!document.querySelector('dialog').open) el.click()});
  await page.locator('#account summary').click();
  await page.getByText('ChatGPT · OpenAI Codex').waitFor();
  console.log('OAuth choices',await page.locator('#accounts button').count());
  if (process.env.HAYATE_CHECK_LOCAL) {
    await page.locator('#found button').filter({ hasText: 'llama-swap' }).first().click();
    await page.locator('dialog').waitFor({state:'hidden'});
    assert.match(await page.locator('#model').inputValue(), /\/qwen4$/);
    console.log('llama-swap',await page.locator('#model option').count());
    await page.locator('#settings').click();
  }
  await page.locator('#gateway summary').click();
  await page.locator('#url').fill(`http://127.0.0.1:${server.address().port}/v1`);
  if (process.env.HAYATE_CHECK_KEY) await page.locator('#key').fill('test-gateway-credential');
  await page.locator('#save').click(); await page.locator('dialog').waitFor({state:'hidden'});
  assert.match(await page.locator('#model').inputValue(), /\/my-model$/);
  await page.locator('#text').fill('Please say hello.'); await page.locator('#send').click();
  await page.getByText('Hello from test gateway.',{exact:false}).first().waitFor({ timeout: 45000 });
  console.log('Desktop: independent renderer, local Core, model switch and gateway round-trip OK');
} catch(e) { console.error((await app.windows()[0]?.locator('body').innerText())?.slice(0,700)); throw e; }
finally { await app.close(); server.close(); await rm(home, { recursive: true, force: true }); }
