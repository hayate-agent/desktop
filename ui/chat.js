const $ = id => document.getElementById(id), call = window.hayate.call;
const modal = document.querySelector('dialog'), main = document.querySelector('main'), nav = document.querySelector('nav');
let sources, source, agent, stream, streams = [], generation = 0, pending, sending = false, busy = false, preferred, polling;
const say = text => $(modal.open ? 'feedback' : 'status').textContent = text;
const guard = fn => async () => { try { await fn(); } catch (e) { say(e.message.replace(/^.*Error: /, '')); } };
function button(label, fn) { const b = document.createElement('button'); b.textContent = label; b.onclick = guard(fn); return b; }
const request = (capability, input) => call('request', { source, agent, capability, input });
function reset() {
  generation++; clearTimeout(polling); stream = pending = undefined; busy = false; $('model').replaceChildren();
  main.classList.remove('chat'); $('messages').replaceChildren(); $('text').value = ''; $('status').textContent = ''; $('send').textContent = '↑';
}
function renderList() {
  nav.replaceChildren();
  for (const s of streams.filter(s => !s.archived && !s.deleted && (!$('project').value || $('project').value === s.projectId) && (s.title || '').toLowerCase().includes($('search').value.toLowerCase()))) {
    const item = button(s.title || 'Neuer Chat', async () => {
      if (sending) return;
      reset(); stream = s.id; main.classList.add('chat'); renderList(); await Promise.all([models(), refresh()]);
    });
    item.classList.toggle('active', stream === s.id); nav.append(item);
  }
}
async function models() {
  const version = generation;
  $('model').disabled = true; $('model').replaceChildren();
  const result = await (stream ? request('messages', { action: 'models', streamId: stream }) : request('streams', { action: 'new-chat-models', projectId: $('project').value || null })).catch(() => null);
  if (version !== generation) return;
  $('model').disabled = false;
  const local = source === 'local' && agent === 'local';
  const refs = (result?.models || []).map(m => m.ref).filter(Boolean);
  for (const ref of refs) {
    const title = local && sources.profiles.find(p => ref.startsWith(p.id + '/'))?.name;
    $('model').add(new Option(title ? `${title} · ${ref.slice(ref.indexOf('/')+1)}` : ref, ref));
  }
  if (!refs.length) $('model').add(new Option(local ? 'Modell verbinden' : 'Agentenstandard', ''));
  const wanted = stream ? result?.current?.model : preferred || result?.current?.model;
  if (refs.includes(wanted)) $('model').value = wanted;
  $('target').textContent = local ? 'Lokaler Agent' : source;
  if (local && !refs.length && !modal.open) await settings();
}
async function selectAgent() {
  reset(); [source, agent] = JSON.parse($('agent').value);
  const version = generation;
  streams = []; renderList(); $('project').replaceChildren(new Option('Alle Projekte', ''));
  const [chats, projects] = await Promise.all([request('streams', { action: 'list' }), request('projects', { action: 'list' }).catch(() => ({}))]);
  if (version !== generation) return;
  streams = chats.streams || []; renderList();
  for (const p of projects.projects || []) $('project').add(new Option(p.title, p.id));
  await models();
}
async function init(wanted) {
  sources = await call('sources'); $('agent').replaceChildren(); $('servers').replaceChildren();
  for (const key of sources.servers) {
    const agents = await call('agents', { source: key }).catch(() => []);
    if (!agents.length && key !== 'local') $('host').value = key;
    for (const a of agents) $('agent').add(new Option((key === 'local' ? '' : new URL(key).host + ' · ') + (a.name || a.id), JSON.stringify([key, a.id])));
    if (agents.length && key !== 'local') $('servers').append(button(`${key} abmelden`, async () => { await call('logout', key); await init(); }));
  }
  const selected = [...$('agent').options].find(o => JSON.parse(o.value)[0] === wanted);
  if (selected) $('agent').value = selected.value;
  if ($('agent').value) await selectAgent(); else { reset(); source = agent = null; streams = []; renderList(); await settings(); }
}
async function refresh() {
  clearTimeout(polling);
  if (!stream) return;
  const version = generation;
  try {
    const chat = await request('messages', { action: 'read', streamId: stream });
    if (version !== generation) return;
    const box = $('messages'), area = box.parentNode, follow = area.scrollHeight - area.scrollTop - area.clientHeight < 90;
    const items = (chat.messages || []).filter(m => m.text && !(m.notice && m.text.startsWith('model: '))).map(m => { const el = document.createElement('article'); el.className = m.role === 'user' ? 'user' : 'agent'; el.textContent = m.text; return el; });
    if (box.textContent !== items.map(i => i.textContent).join('')) { box.replaceChildren(...items); if (follow) area.scrollTop = area.scrollHeight; }
    busy = !!chat.busy; $('send').textContent = busy ? '■' : '↑'; $('send').ariaLabel = busy ? 'Stoppen' : 'Senden';
    if (!pending) $('status').textContent = busy ? 'Hayate arbeitet …' : '';
  } catch (e) { if (version === generation) $('status').textContent = e.message; }
  finally { if (version === generation) polling = setTimeout(refresh, busy ? 1000 : 4000); }
}
async function send() {
  if (sending || !agent || $('model').disabled) return;
  if (busy) { await request('messages', { action: 'stop', streamId: stream }); return; }
  const text = $('text').value.trim(), model = $('model').value;
  if (!text) return;
  if (!model && source === 'local' && agent === 'local') return settings();
  sending = true;
  const controls = ['agent','model','project','new','settings','setup','text','send'].map($);
  controls.forEach(c => c.disabled = true);
  try {
    if (pending?.text !== text) pending = { text, id: crypto.randomUUID(), create: crypto.randomUUID() };
    say('Verbindung zum Agenten …');
    if (!stream) {
      const created = await request('streams', { action: 'create', projectId: $('project').value || null, title: text.slice(0, 68), idempotencyKey: pending.create });
      stream = created.id; streams.unshift(created); main.classList.add('chat'); renderList();
    }
    if (model && (source === 'local' && agent === 'local' || preferred === model) && pending.applied !== model) {
      const choice = await request('messages', { action: 'model', streamId: stream, model });
      if (choice.current?.model !== model) throw Error('Modellwahl nicht bestätigt. Nachricht nicht gesendet.');
      pending.applied = model;
    }
    await request('messages', { action: 'send', streamId: stream, id: pending.id, text });
    pending = undefined; $('text').value = ''; await refresh();
  } finally { sending = false; controls.forEach(c => c.disabled = false); $('text').focus(); }
}
async function configured(id) {
  sources = await call('sources');
  const profile = sources.profiles.find(p => p.id === id);
  const model = profile?.models.find(m => m.id === 'qwen4') || profile?.models[0];
  preferred = model ? `${id}/${model.id}` : null;
  await init('local');
  const option = [...$('model').options].find(o => o.value.startsWith(id + '/'));
  if (!option) throw Error('Anbieter gespeichert, aber kein Modell verfügbar.');
  preferred ||= option.value; $('model').value = preferred; modal.close(); $('text').focus();
}
async function scan() {
  $('found').textContent = 'Lokale Modelle werden gesucht …';
  const found = await call('discover'); $('found').replaceChildren();
  if (!found.length) $('found').textContent = 'Kein lokaler Modellserver gefunden.';
  for (const p of found) {
    const info = document.createElement('p'); info.textContent = `${p.baseUrl} · ${p.models.map(m => m.id).join(', ')}`;
    $('found').append(button(`${p.name} · ${p.models.length} Modelle verwenden`, async () => { say('Modelle werden eingerichtet …'); await configured(await call('save', { local: true, url: p.baseUrl })); }), info);
  }
}
async function settings() {
  $('feedback').textContent = ''; $('challenge').replaceChildren(); $('found').replaceChildren();
  for (const id of ['near','account','gateway']) $(id).hidden = !sources.local;
  $('server').open = !sources.local || !$('agent').value;
  if (!modal.open) modal.showModal();
  if (sources.local) await scan();
}
$('account').ontoggle = guard(async () => {
  if (!$('account').open || $('accounts').children.length) return;
  $('accounts').textContent = 'Verfügbare Anmeldungen …';
  const choices = await call('oauth'); $('accounts').replaceChildren();
  for (const p of choices) $('accounts').append(button(p.id === 'openai-codex' ? 'ChatGPT · OpenAI Codex' : p.name, async () => {
    say('Anmeldung wird gestartet …'); await configured(await call('login', p.id));
  }));
});
window.hayate.onLogin(({ info, prompt }) => {
  if (info) say(info);
  if (!prompt) return;
  const challenge = $('challenge'); challenge.textContent = prompt.message;
  function submit(value) { challenge.replaceChildren(); return call('answer', value); }
  if (prompt.type === 'select') for (const o of prompt.options) challenge.append(button(o.label, () => submit(o.id)));
  else { const input = document.createElement('input'); input.type = 'password'; challenge.append(input, button('Weiter', () => submit(input.value))); }
});
$('save').onclick = guard(async () => {
  const key = $('key').value; $('key').value = ''; say('Gateway wird geprüft …');
  await configured(await call('save', { url: $('url').value.trim(), key, api: $('format').value, manual: $('manual').value, name: $('name').value }));
});
$('connect').onclick = guard(async () => {
  preferred = null;
  const payload = { url: $('host').value.trim(), username: $('user').value, password: $('pass').value, code: $('code').value.trim() };
  $('pass').value = $('code').value = ''; const key = await call('remote', payload); modal.close(); await init(key);
});
$('settings').onclick = $('setup').onclick = guard(settings); $('scan').onclick = guard(scan);
$('close').onclick = () => modal.close(); modal.onclose = () => { $('key').value = $('pass').value = $('code').value = ''; $('challenge').replaceChildren(); void call('cancel'); };
$('send').onclick = guard(send); $('model').onchange = () => { preferred = $('model').value; };
$('text').onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !busy) { event.preventDefault(); $('send').click(); } };
$('new').onclick = $('project').onchange = guard(async () => { reset(); renderList(); await models(); $('text').focus(); });
$('search').oninput = renderList; $('agent').onchange = guard(async () => { preferred = null; await selectAgent(); });
$('toggle').onclick = () => { const aside = document.querySelector('aside'); aside.hidden = !aside.hidden; };
document.onkeydown = e => { if ((e.ctrlKey || e.metaKey) && !modal.open) { if (e.key === 'n') $('new').click(); if (e.key === 'k') $('search').focus(); } };
guard(init)();
