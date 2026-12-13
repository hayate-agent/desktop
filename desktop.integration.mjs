import { _electron } from '../webui/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
const home = await mkdtemp(join(tmpdir(), 'hayate-desktop-'));
const executablePath = process.env.HAYATE_TEST_EXE || createRequire(resolve('package.json'))('electron');
const skill = join(home,'data/providers/skills/sample'); await mkdir(skill,{recursive:true});
await writeFile(join(skill,'SKILL.md'),'---\nname: sample\ndescription: Desktop test skill\n---\nTest');
const rich = ['Hello from test gateway.', '', '# Heading', '**Bold** and `inline`', '', '| A | B |','|---|---|','| 1 | 2 |','','```js','const x = 7;', '```','','```mermaid','graph TD','A-->B','```','','[unsafe](javascript:alert(1)) <img src=x onerror=alert(1)>','','```openui','root = Stack([Metric("Open tickets", 7)])','```'].join('\n');
const server = createServer((req, res) => {
  res.setHeader('content-type','application/json');
  if (process.env.HAYATE_CHECK_KEY && req.headers.authorization !== 'Bearer test-gateway-credential') { res.writeHead(401); return res.end('{}'); }
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'my-model', context_length: 131072 }] }));
  if (req.url === '/v1/chat/completions') {
    res.setHeader('content-type','text/event-stream');
    const chunk = { id:'test', object:'chat.completion.chunk', created:123, model:'my-model' };
    for (const choice of [{delta:{ role:'assistant',content:rich },finish_reason:null},{delta:{},finish_reason:'stop'}]) res.write(`data: ${JSON.stringify({...chunk,choices:[{...choice,index:0}]})}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  res.writeHead(404); res.end();
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const app = await _electron.launch({ executablePath, args: [...(process.env.HAYATE_TEST_EXE ? [] : ['.']), `--user-data-dir=${home}/data`], env: { ...process.env, HOME: home }, timeout: 20000 });
try {
  const page = await app.firstWindow({ timeout: 30000 });
  page.on('pageerror', e => console.error(e.message)); page.setDefaultTimeout(15000);
  await page.waitForURL('hayate-ui://desktop/index.html');
  page.on('console', m => { if (m.type() === 'error') console.error(m.text().slice(0,200)); });
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.locator('#menu button').first().waitFor();
  await page.setViewportSize({width:720,height:540});
  await page.locator('#menu button[data-page=general]').click();
  await page.selectOption('#language','en'); assert.equal(await page.locator('#heading').innerText(),'General');
  await page.selectOption('#language','de'); assert.equal(await page.locator('#heading').innerText(),'Allgemein');
  const choose = title => page.locator('#menu button:visible,#methods button:visible').filter({ hasText:title }).click();
  const back = () => page.locator('#back').click();
  await choose('Darstellung'); await page.selectOption('#theme','dark'); await page.selectOption('#palette','blue');
  assert.equal(await page.evaluate(()=>document.body.dataset.palette),'blue');
  await choose('Skills'); await page.locator('#skillList button').filter({hasText:'/sample'}).waitFor();
  await choose('MCP-Server'); await page.locator('#mcpList').filter({hasText:'Keine aktiven HTTP-Server'}).waitFor(); await choose('Modelle & Anbieter');
  await choose('Abo');
  await page.getByText('ChatGPT · OpenAI Codex').waitFor();
  console.log('OAuth choices',await page.locator('#accounts button').count());
  await page.getByText('ChatGPT · OpenAI Codex').click();
  const method = page.locator('#challenge button').first(); await method.waitFor();
  assert.equal(await method.evaluate(el => document.activeElement === el && el.getBoundingClientRect().bottom < innerHeight),true);
  await back(); await back();
  if (process.env.HAYATE_CHECK_LOCAL) {
    await choose('Lokale KI');
    await page.locator('#found button').filter({ hasText: 'llama-swap' }).first().click();
    await page.locator('dialog[open]').waitFor({state:'hidden'});
    assert.match(await page.locator('#model').inputValue(), /\/qwen4$/);
    console.log('llama-swap',await page.locator('#model option').count());
    await page.locator('#setup').click();
  }
  await choose('Gateway'); await page.setViewportSize({width:1260,height:840});
  await page.locator('#url').fill(`http://127.0.0.1:${server.address().port}/v1`);
  if (process.env.HAYATE_CHECK_KEY) await page.locator('#key').fill('test-gateway-credential');
  await page.locator('#save').click(); await page.locator('dialog[open]').waitFor({state:'hidden'});
  assert.match(await page.locator('#model').inputValue(), /\/my-model$/);
  await page.locator('#text').fill('Please say hello.'); await page.locator('#send').click();
  await page.getByText('Hello from test gateway.',{exact:false}).first().waitFor({ timeout: 45000 });
  for (const selector of ['.body h1','.body table td','.body strong','.bui-code-block code','.dashboard-stage .openui-block[data-openui=live]']) await page.locator(selector).first().waitFor({state:'attached'});
  assert.equal(await page.locator('.body img, .body a[href^="javascript:"]').count(),0);
  await page.locator('[data-dock=agents]').click();
  await page.locator('#work .work-panel').waitFor();
  await page.locator('[data-dock=jobs]').click();
  await page.locator('#work [data-view=jobs]').waitFor();
  await page.locator('[data-dock=agents]').click();
  await page.locator('#hideRail').click();
  for (const [width,height] of [[680,540],[760,920],[960,1080]]) {
    await page.setViewportSize({width,height});
    assert(await page.evaluate(() => ['html','body','#stage','main'].every(s => Math.abs(document.querySelector(s).getBoundingClientRect().bottom - innerHeight) < 1) && document.body.scrollHeight <= innerHeight+1 && document.querySelector('#stage').getBoundingClientRect().right <= document.querySelector('main').getBoundingClientRect().left + 1));
  }
  await page.setViewportSize({width:1260,height:840});
  await page.locator('#stage .openui-block[data-openui=live]').waitFor();
  await page.locator('.chat-diagram iframe[data-ready=true]').waitFor({state:'attached'});
  assert.doesNotMatch(await page.locator('#status').innerText(),/not a function|undefined|Error/);
  assert(await page.locator('#stage').evaluate(el => el.offsetHeight > innerHeight * 0.9 && el.offsetWidth > 200));
  if (process.env.HAYATE_TEST_SCREENSHOT) await page.screenshot({path:process.env.HAYATE_TEST_SCREENSHOT});
  await page.locator('#stage [data-stage-maximize]').click(); await page.locator('.dashboard-stage.is-maximized').waitFor(); await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    const {transcript} = await import('/chat-renderer.js');
    const box=document.createElement('div'); box.id='test-output'; document.body.append(box);
    const output=transcript(box,{request:async (_, input) => input.action === 'image-read' ? {data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',offset:0,next:68,size:68,mimeType:'image/png',done:true} : {tools:[]}});
    box.before(output.stage.element);
    const text='```hayate-app\nexport default function App(){ return <h2>Sandbox ready</h2> }\n```';
    const messages=[{role:'user',text,id:'u'},{role:'assistant',id:'a',text,toolCalls:[{id:'bash',name:'bash',arguments:'{"command":"pwd"}'}]}, {role:'toolResult',id:'t',text:'line\n'.repeat(14)}, {role:'assistant',id:'pic',images:[{mimeType:'image/png',bytes:68}]}, {role:'assistant',id:'err',error:'failure'}];
    window.draw=()=>output.update({messages, activity:{thinking:'Testing now',text:'**Live**'}},{agentId:'demo',streamId:'s'});window.draw();
  });
  assert.equal(await page.locator('#test-output .user .bui-code-block').count(),1);
  await page.locator('#test-output .tui-more').evaluate(el=>el.open=true); await page.evaluate(()=>window.draw());
  assert.equal(await page.locator('#test-output details[open]').count(),1);
  await page.locator('#test-output .tui-image-open').evaluate(el=>el.click());
  await page.waitForFunction(()=>document.querySelector('#test-output img')?.naturalWidth === 1);
  await page.getByText(/^(Run once|Einmal ausführen)$/).evaluate(el=>el.click());
  const frame=page.frameLocator('iframe.agent-app-frame'); await frame.getByText('Sandbox ready').waitFor({state:'attached'});
  assert.equal(await frame.locator('body').evaluate(()=>typeof window.hayate),'undefined');
  await page.evaluate(()=>{ document.querySelector('#test-output').previousElementSibling.remove();document.querySelector('#test-output').remove(); });
  const row = page.locator('.chat-row').first();
  await row.getByText('⋮').click();
  const rect = await row.boundingBox(), popup = await page.locator('#context').boundingBox();
  assert(Math.abs(popup.x - rect.x - rect.width) < 8 && popup.y + popup.height <= 840);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape');
  const action = async name => { await row.click({button:'right'}); await page.locator('#options button').filter({hasText:name}).click(); };
  await action('Sortieren …'); await page.getByText('Titel A–Z').click();
  await action('Verschieben …'); await page.getByText('Ohne Projekt').click();
  await action('Umbenennen'); await page.locator('#options input').fill('Neuer Titel'); await page.locator('#options button').first().click();
  await page.locator('nav').getByText('Neuer Titel').waitFor();
  await action('Schließen'); await page.selectOption('#view','closed'); await action('Wieder öffnen');
  await action('Archivieren'); await page.selectOption('#view','archive'); await action('Wiederherstellen');
  await row.waitFor();
  await page.locator('#new').click(); await page.locator('#text').fill('Second chat'); await page.locator('#send').click();
  await page.locator('.chat-row').nth(1).waitFor();
  await page.waitForFunction(()=>!document.querySelector('#send').disabled);
  const rows = page.locator('.chat-row');
  const drag = async (from,to,after,cancel) => {
    const a=await rows.nth(from).boundingBox(), b=await rows.nth(to).boundingBox();
    await page.mouse.move(a.x+12,a.y+10); await page.mouse.down();
    const y=b.y+(after ? b.height-4 : 4);
    await page.mouse.move(b.x+17,y,{steps:10}); await page.mouse.move(b.x+19,y);
    await page.locator(`.chat-row[data-drop=${after?'after':'before'}]`).waitFor({timeout:2000});
    assert.equal(await rows.nth(to).getAttribute('data-drop'),after?'after':'before');
    if(cancel) await page.keyboard.press('Escape'); await page.mouse.up();
    await page.locator('.chat-row[data-drop]').waitFor({state:'detached'});
  };
  const first = () => rows.first().locator('button').first().innerText();
  const title = await first(); await drag(0,1,true,true); assert.equal(await first(),title);
  await drag(0,1,true,false); await page.waitForFunction(t=>document.querySelector('.chat-row button').innerText !== t,title);
  await drag(1,0,false,false); await page.waitForFunction(t=>document.querySelector('.chat-row button').innerText === t,title);
  console.log('Desktop: OAuth focus, theme, skills, MCP, chat, Markdown, OpenUI, inspector, close and archive OK');
} catch(e) { console.error((await app.windows()[0]?.locator('body').innerText())?.slice(0,700)); throw e; }
finally { await app.close(); server.close(); await rm(home, { recursive: true, force: true }); }
