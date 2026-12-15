import { bindLabels, language, t } from './i18n.js';
bindLabels();
import { inspector } from './inspector.js';
import { dictation } from './speech.js';
import { transcript, sortChats, chatKey, PALETTES } from './chat-renderer.js';
const $ = id => document.getElementById(id), call = window.hayate.call;
const modal = document.querySelector('dialog'), main = document.querySelector('main'), nav = document.querySelector('nav');
let sources, source, agent, stream, streams = [], generation = 0, pending, sending = false, busy = false, preferred, polling;
const say = text => $(modal.open ? 'feedback' : 'status').textContent = t(text);
const guard = fn => async () => { try { await fn(); } catch (e) { say(e.message.replace(/^.*Error: /, '')); } };
function button(label, fn) { const b = document.createElement('button'); b.textContent = label; b.onclick = guard(fn); return b; }
const request = (capability, input) => call('request', { source, agent, capability, input });
const output = transcript($('messages'), {
  request, report: say,
  reply: text => { $('text').value = `${text}\n\n${$('text').value}`; $('text').focus(); },
  sendMessage: text => {
    if (!text?.trim() || text.trimStart().startsWith('/')) throw Error('Dashboard-Nachrichten dürfen keine Befehle ausführen.');
    return sendText(text);
  },
  startChat: async ({ prompt, title }) => {
    if (!prompt?.trim() || prompt.trimStart().startsWith('/')) throw Error('Ungültiger Dashboard-Auftrag.');
    if (sending) throw Error('Nachricht wird noch gesendet.');
    const version = generation;
    const chat = await request('streams', { action:'create', title:title || prompt.slice(0,68), projectId:streams.find(s => s.id === stream)?.projectId ?? null, idempotencyKey:crypto.randomUUID() });
    if (version !== generation) return;
    streams.unshift(chat); await openChat(chat); if (stream === chat.id) await sendText(prompt);
  },
});
window.open = href => {
  if (navigator.userActivation.isActive && /^https?:\/\//i.test(href)) call('external', href).catch(e => say(e.message));
  return null;
};
$('messages').addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (link) { event.preventDefault(); if (event.isTrusted) call('external', link.href).catch(e => say(e.message)); }
});
async function sendText(text) {
  if (!stream || !text?.trim()) throw Error('Kein aktiver Chat');
  const version = generation;
  await request('messages', { action:'send', streamId:stream, id:crypto.randomUUID(), text });
  if (generation === version) await refresh();
}
let controlRef;
const boundTurn = () => features.includes('run-control-v1') || features.includes('generation-control-v1');
const stop = () => request('messages', { action:'stop', streamId:stream, ...(boundTurn() ? {controlRef} : {}) });
const rail = inspector({ request, button, stage:output.stage, stop, sendText });
const speech = dictation({ call, say, source:() => source, save:saveAppearance, settings:() => appearance });
let features = [];
function reset() {
  controlRef = undefined; $('queue').hidden = $('steer').hidden = true;
  endDrag(); speech.reset(); rail.reset(); generation++; clearTimeout(polling); stream = pending = undefined; busy = false; $('model').replaceChildren();
  main.classList.remove('chat'); output.clear(); $('text').value = ''; $('status').textContent = ''; $('send').textContent = '↑';
}
let prefs = {}, projects = [], editing = false;
const context = $('context');
let anchor;
function positionMenu() {
  if (!context.open || !anchor) return;
  const {width,height} = context.getBoundingClientRect();
  const x = anchor.right + width + 8 <= innerWidth ? anchor.right : anchor.left - width;
  context.style.left = `${Math.max(6, Math.min(innerWidth-width-6,x))}px`;
  context.style.top = `${Math.max(6, Math.min(innerHeight-height-6,anchor.top))}px`;
}
function menu(title, entries) {
  $('context-title').textContent = title;
  $('options').replaceChildren(...entries.map(([label, fn]) => button(t(label), async () => { context.close(); await fn(); })));
  if (!context.open) context.showModal();
  positionMenu(); $('options').scrollTop = 0; $('options').firstElementChild?.focus({preventScroll:true});
}
new ResizeObserver(positionMenu).observe(context);
window.addEventListener('resize',positionMenu);
$('dismiss').onclick = () => context.close();
context.onclick = e => { const r = context.getBoundingClientRect(); if (e.target === context && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) context.close(); };
context.onkeydown = e => {
  if (!['ArrowDown','ArrowUp'].includes(e.key)) return;
  const list = [...$('options').querySelectorAll('button')]; e.preventDefault();
  list[(list.indexOf(document.activeElement)+(e.key === 'ArrowDown' ? 1 : -1)+list.length)%list.length]?.focus();
};
async function savePrefs(changes) {
  const next = { ...prefs, ...changes }, version = generation;
  await call('sidebar', { source, agent, prefs: next });
  if (version === generation) { prefs = next; renderList(); }
}
const ordered = () => prefs.sort === 'title' ? [...streams].sort((a,b) => (a.title || '').localeCompare(b.title || '', 'de', { numeric:true })) : sortChats(streams, prefs.sort, { agentId: agent, order: prefs.order });
function sortMenu() {
  const modes = { activity:'Letzte Aktivität', 'activity-oldest':'Älteste Aktivität', newest:'Neueste zuerst', oldest:'Älteste zuerst', title:'Titel A–Z', custom:'Eigene Reihenfolge' };
  menu(t('Chats sortieren'), Object.entries(modes).map(([sort, label]) => [(sort === (prefs.sort || 'activity') ? '✓ ' : '') + t(label), () => savePrefs({ sort })]));
}
$('sort').onclick = () => { anchor = $('sort').getBoundingClientRect(); sortMenu(); }; $('view').onchange = renderList;
async function change(s, patch) {
  if (editing || sending) return;
  editing = true; const version = generation;
  try {
    if (patch.archived && (s.activity || (s.id === stream && busy))) throw Error('Aktiven Chat vor dem Archivieren stoppen.');
    const result = await request('streams', { streamId: s.id, ...patch });
    if (version !== generation) return;
    if (result?.refused || patch.action === 'lifecycle' && result.archived !== patch.archived) throw Error('Änderung nicht bestätigt.');
    if (patch.action === 'lifecycle') {
      s.archived = patch.archived;
      await savePrefs({ closed: (prefs.closed || []).filter(id => id !== s.id) });
      if (version !== generation) return;
      if (s.id === stream) reset();
      if (!s.archived) $('view').value = 'active';
    } else if (patch.action === 'move') { s.projectId = patch.projectId; $('project').value = patch.projectId || ''; }
    else s.title = patch.title;
    renderList();
  } finally { editing = false; }
}
async function openChat(s) {
  if (sending || editing) return;
  if (s.archived) return actions(s);
  if (prefs.closed?.includes(s.id)) {
    await savePrefs({ closed: prefs.closed.filter(id => id !== s.id) }); $('view').value = 'active';
  }
  document.body.classList.remove('show-nav'); reset(); stream = s.id; main.classList.add('chat'); renderList(); await Promise.all([models(), refresh()]);
}
function actions(s) {
  if (sending || editing) return;
  const closed = prefs.closed || [];
  const lifecycle = [s.archived ? 'Wiederherstellen' : 'Archivieren', () => change(s, { action:'lifecycle', archived: !s.archived })];
  if (s.archived) return menu(s.title, [lifecycle]);
  const move = () => {
    const targets = [{ id:null, title:'Ohne Projekt' }, ...projects].map(p => [p.title, () => change(s, { action:'move', projectId:p.id })]);
    if (features.includes('project-create-v1')) targets.push(['Neues Projekt …', () => {
      const title = document.createElement('input'), cwd = document.createElement('input');
      title.placeholder = t('Projektname'); cwd.placeholder = t('Absoluter Ordner auf dem Agenten');
      menu(t('Neues Projekt'), [['Anlegen und verschieben', async () => {
        if (!title.value.trim() || !cwd.value.trim()) throw Error('Name und Ordner erforderlich.');
        const version = generation;
        const p = await request('projects', {action:'create', title:title.value.trim(), cwd:cwd.value.trim(), idempotencyKey:crypto.randomUUID()});
        if (version !== generation) return;
        projects.push(p); $('project').add(new Option(p.title,p.id)); await change(s, {action:'move',projectId:p.id});
      }]]); $('options').prepend(title,cwd); title.focus();
    }]);
    menu(t('In Projekt verschieben'),targets);
  };
  const rename = () => {
    const input = document.createElement('input'); input.value = s.title || ''; input.maxLength = 120; input.ariaLabel = t('Titel');
    menu(t('Umbenennen'), [['Speichern', () => input.value.trim() && change(s, { action:'rename', title:input.value.trim() })]]);
    input.onkeydown = e => { if (e.key === 'Enter') input.nextElementSibling.click(); };
    $('options').prepend(input); input.select();
  };
  menu(s.title || 'Chat', [closed.includes(s.id) ? ['Wieder öffnen', () => openChat(s)] : ['Schließen', async () => {
    await savePrefs({ closed:[...closed, s.id] }); if (stream === s.id) reset(); renderList();
  }], ['Umbenennen', rename], ['Verschieben …', move], ['Sortieren …', sortMenu], lifecycle]);
}
let dragged, marker, redrawAfterDrag;
function clearDrop() { if (marker) delete marker.dataset.drop; marker = null; }
function endDrag() {
  clearDrop(); dragged?.classList.remove('dragging'); dragged = null;
  if (redrawAfterDrag) { redrawAfterDrag = false; renderList(); }
}
window.addEventListener('dragend', endDrag); window.addEventListener('drop', endDrag);
function renderList() {
  if (dragged) { redrawAfterDrag = true; return; }
  nav.replaceChildren();
  const view = $('view').value;
  for (const s of ordered().filter(s => !s.deleted && (s.archived ? 'archive' : prefs.closed?.includes(s.id) ? 'closed' : 'active') === view && (!$('project').value || $('project').value === s.projectId) && (s.title || '').toLowerCase().includes($('search').value.toLowerCase()))) {
    const row = document.createElement('div'); row.className = 'chat-row';
    const item = button(s.title || t('Neuer Chat'), () => { anchor = item.getBoundingClientRect(); return openChat(s); });
    const more = button('⋮', () => { anchor = more.getBoundingClientRect(); actions(s); }); more.ariaLabel = `${t('Aktionen')}: ${item.textContent}`; more.title = t('Chat-Aktionen'); more.setAttribute('aria-haspopup','dialog');
    row.oncontextmenu = e => { e.preventDefault(); anchor = e.clientX || e.clientY ? {left:e.clientX,right:e.clientX,top:e.clientY} : more.getBoundingClientRect(); actions(s); };
    row.draggable = true;
    row.ondragstart = e => { dragged = row; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-hayate-chat', s.id); };
    const after = e => e.clientY > row.getBoundingClientRect().top + row.offsetHeight/2;
    row.ondragover = e => {
      if (!dragged || dragged === row) { clearDrop(); return; }
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      if (marker !== row) clearDrop(); marker = row; row.dataset.drop = after(e) ? 'after' : 'before';
    };
    row.ondragleave = e => { if (marker === row && !row.contains(e.relatedTarget)) clearDrop(); };
    row.ondrop = e => {
      if (!dragged || marker !== row) return;
      e.preventDefault(); const id = e.dataTransfer.getData('application/x-hayate-chat');
      const ids = ordered().map(c => c.id); if (!ids.includes(id) || id === s.id) return;
      ids.splice(ids.indexOf(id), 1); ids.splice(ids.indexOf(s.id) + Number(row.dataset.drop === 'after'), 0, id);
      guard(() => savePrefs({ sort:'custom', order:ids.map(x => chatKey(agent,x)) }))();
    };
    row.classList.toggle('active', stream === s.id); row.append(item, more); nav.append(row);
  }
  if (!nav.children.length) nav.textContent = t('Keine Chats');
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
  if (!refs.length) $('model').add(new Option(t(local ? 'Modell verbinden' : 'Agentenstandard'), ''));
  const wanted = stream ? result?.current?.model : preferred || result?.current?.model;
  if (refs.includes(wanted)) $('model').value = wanted;
  rail.models(result);
  $('target').textContent = local ? t('Lokaler Agent') : source;
  if (local && !refs.length && !modal.open && !stream) await settings('providers');
}
async function selectAgent() {
  reset(); [source, agent] = JSON.parse($('agent').value);
  const version = generation;
  streams = []; renderList(); $('project').replaceChildren(new Option(t('Alle Projekte'), ''));
  const [chats, catalog, saved] = await Promise.all([request('streams', { action: 'list' }), request('projects', { action: 'list' }).catch(() => ({})), call('sidebar', { source, agent })]);
  if (version !== generation) return;
  features = chats.features || []; await speech.configure(); if (version !== generation) return;
  prefs = saved; projects = (catalog.projects || []).filter(p => !p.deleted && !p.archived); $('view').value = 'active';
  streams = chats.streams || []; renderList();
  for (const p of projects) $('project').add(new Option(p.title, p.id));
  await models();
}
async function init(wanted) {
  sources = await call('sources'); $('agent').replaceChildren(); $('servers').replaceChildren();
  for (const key of sources.servers) {
    const agents = await call('agents', { source: key }).catch(() => []);
    if (!agents.length && key !== 'local') $('host').value = key;
    for (const a of agents) $('agent').add(new Option((key === 'local' ? '' : new URL(key).host + ' · ') + (a.id === 'local' ? t(a.name) : a.name || a.id), JSON.stringify([key, a.id])));
    if (agents.length && key !== 'local') $('servers').append(button(`${key} ${t('abmelden')}`, async () => { await call('logout', key); await init(); }));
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
    output.update(chat, { agentId: JSON.stringify([source, agent]), streamId: stream });
    controlRef = chat.controlRef;
    $('queue').hidden = $('steer').hidden = !chat.busy || !features.includes('turn-control-v1') || (boundTurn() && !controlRef);
    const listed = streams.find(s => s.id === stream);
    if (listed && /^(new chat|neuer chat|untitled|hermes session)?$/i.test(listed.title?.trim() || '')) {
      const first = chat.messages?.find(m => m.role === 'user' && m.text?.trim());
      if (first) { listed.title = first.text.trim().replace(/\s+/g,' ').slice(0,68); renderList(); }
    }
    rail.update(chat, stream, features);
    busy = !!chat.busy; $('send').textContent = busy ? '■' : '↑'; $('send').ariaLabel = t(busy ? 'Stoppen' : 'Senden');
    if (!pending) $('status').textContent = busy ? t('Hayate arbeitet …') : '';
  } catch (e) { if (version === generation) $('status').textContent = e.message; }
  finally { if (version === generation) polling = setTimeout(refresh, busy ? 1000 : 4000); }
}
async function send(mode) {
  if (sending || !agent || $('model').disabled) return;
  if (mode && (!busy || $('queue').hidden)) return;
  if (busy && !mode) { await stop(); return; }
  const text = $('text').value.trim(), model = $('model').value, thinking = $('thinking').value;
  if (!text) return;
  if (!model && source === 'local' && agent === 'local' && !/^\/(?:mcp|skills|reload-skills)(?:\s|$)/.test(text)) return settings('providers');
  sending = true;
  const controls = ['agent','model','project','new','settings','setup','text','send','queue','steer'].map($);
  controls.forEach(c => c.disabled = true);
  try {
    if (pending?.text !== text || pending.mode !== mode) pending = { text, mode, controlRef, id: crypto.randomUUID(), create: crypto.randomUUID() };
    say('Verbindung zum Agenten …');
    if (!stream) {
      const created = await request('streams', { action: 'create', projectId: $('project').value || null, title: text.slice(0, 68), idempotencyKey: pending.create });
      stream = created.id; $('view').value = 'active'; $('search').value = ''; streams.unshift(created); main.classList.add('chat'); renderList();
    }
    if (!mode && model && !/^\/(?:mcp|skills|reload-skills)(?:\s|$)/.test(text) && (source === 'local' && agent === 'local' || preferred === model || thinking) && pending.applied !== model+':'+thinking) {
      const choice = await request('messages', { action: 'model', streamId: stream, model, ...(thinking ? { thinking } : {}) });
      if (choice.refused || choice.current?.model !== model || (thinking && choice.current.thinking !== thinking)) throw Error('Modellwahl nicht bestätigt. Nachricht nicht gesendet.');
      pending.applied = model+':'+thinking;
    }
    const intent = mode ? { mode, ...(boundTurn() ? {controlRef: pending.controlRef} : {}) } : {};
    const sent = await request('messages', { action: 'send', streamId: stream, id: pending.id, text, ...intent });
    if (sent?.refused) { pending = undefined; throw Error(t('Nachricht abgelehnt. Entwurf erhalten.')); }
    const current = streams.find(s => s.id === stream); if (current) current.updatedAt = Date.now(); renderList();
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
  $('found').textContent = t('Lokale Modelle werden gesucht …');
  const found = await call('discover'); $('found').replaceChildren();
  if (!found.length) $('found').textContent = t('Kein lokaler Modellserver gefunden.');
  for (const p of found) {
    const info = document.createElement('p'); info.textContent = `${p.baseUrl} · ${p.models.map(m => m.id).join(', ')}`;
    $('found').append(button(`${p.name} · ${p.models.length} ${t('Modelle verwenden')}`, async () => { say('Modelle werden eingerichtet …'); await configured(await call('save', { local: true, url: p.baseUrl })); }), info);
  }
}
const methods = ['near','account','gateway'];
const pages = ['general','appearance','speech','updates','archive','providers','server','skills','mcp',...methods];
const scheme = matchMedia('(prefers-color-scheme: dark)');
let appearance = {}, saving = Promise.resolve();
const labels = ['Grün','Blau','Grau','Rot','Violett','Sand','Schiefer','Rose'];
PALETTES.forEach((p,i) => $('palette').add(new Option(labels[i] || p.label, p.id)));
function paint() {
  const theme = appearance.theme || 'system', mode = theme === 'system' ? (scheme.matches ? 'dark' : 'light') : theme;
  const palette = PALETTES.find(p => p.id === appearance.palette) || PALETTES[0];
  const colors = {...palette[mode]};
  const locale = language(appearance.language || 'system');
  $('language').value = appearance.language || 'system';
  PALETTES.forEach((p,i) => $('palette').options[i].textContent = locale === 'de' ? labels[i] || p.label : p.label);
  $('sendKey').value = appearance.sendKey || 'enter'; $('railMode').value = appearance.railMode || 'auto'; rail.mode($('railMode').value);
  $('dashboardColors').value = appearance.dashboardColors || 'original';
  document.body.dataset.dashboardColors = $('dashboardColors').value;
  if (appearance.background) colors.bg = appearance.background;
  if (appearance.foreground) colors.text = appearance.foreground;
  $('background').value = colors.bg; $('foreground').value = colors.text;
  $('theme').value = theme; $('palette').value = palette.id; $('size').value = appearance.size || '16'; $('accent').value = appearance.accent || colors.accent;
  const root = document.documentElement;
  root.style.colorScheme = mode;
  for (const [k,v] of Object.entries({ ...colors, ink:colors.text, edge:colors.line, side:colors.panel, card:colors.bg, dim:colors.muted, accent:$('accent').value, 'chat-size':$('size').value + 'px' })) root.style.setProperty('--' + k, v);
  document.body.dataset.theme = mode; document.body.dataset.palette = palette.id;
}
function saveAppearance(next) {
  appearance = next; paint();
  saving = saving.then(() => call('sidebar', { appearance:true, prefs:next })).catch(() => say('Speichern fehlgeschlagen.'));
}
scheme.onchange = paint;
for (const key of ['theme','palette','size','accent','background','foreground','dashboardColors','language','sendKey','railMode']) $(key).onchange = () => {
  saveAppearance({ ...appearance, [key]:$(key).value, ...(['theme','palette'].includes(key) ? {accent:null,background:null,foreground:null} : {}) });
  if (key === 'language') {
    buildMenu(); show('general'); renderList(); rail.translate();
    const first = $('project').options[0]; if (first) first.textContent = t('Alle Projekte');
    for (const o of $('agent').options) { const [server,id] = JSON.parse(o.value); if (id === 'local') o.textContent = server === 'local' ? t('Dieser Computer') : `${new URL(server).host} · ${t('Server-Agent')}`; }
    if (source === 'local') $('target').textContent = t('Lokaler Agent');
    void speech.configure();
  }
};
$('defaults').onclick = () => saveAppearance({language:appearance.language,sendKey:appearance.sendKey,railMode:appearance.railMode,lang:appearance.lang,stt:appearance.stt});
function insertCommand(command) {
  const input = $('text');
  if (input.value && command.startsWith('/mcp') && !confirm(t('Entwurf durch MCP-Befehl ersetzen?'))) return;
  modal.close(); input.value = command + (!command.startsWith('/mcp') && input.value ? ' ' + input.value : ''); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
}
async function skills() {
  const list = $('skillList'); list.textContent = t('Skills werden geladen …'); $('skillSearch').value = '';
  $('folder').hidden = source !== 'local';
  const result = await request('streams', { action:'slash-commands', ...(stream ? {streamId:stream} : {projectId:$('project').value || null}) });
  const available = (result.commands || []).filter(c => c.kind === 'skill');
  $('skillSearch').oninput = () => {
    list.replaceChildren();
    const q = $('skillSearch').value.toLowerCase();
    for (const s of available.filter(s => `${s.name} ${s.description}`.toLowerCase().includes(q))) list.append(button(`/${s.name} · ${s.description || ''}`, () => insertCommand('/'+s.name)));
    if (!list.children.length) list.textContent = t(q ? 'Keine Treffer.' : 'Dieser Agent meldet keine Skills.');
  };
  $('skillSearch').oninput();
}
$('folder').onclick = guard(() => call('skill-folder'));
$('rescan').onclick = guard(skills);
$('available').onclick = () => insertCommand('/mcp available');
$('mcpHelp').onclick = () => insertCommand('/mcp help');
$('addMcp').onclick = () => insertCommand('/mcp add ');
const mcp = input => request('messages', { action:'mcp-oauth', ...input });
let flow;
function cancelMcp() { if (flow) { void mcp({operation:'cancel', id:flow}).catch(()=>{}); flow = null; } }
async function mcpLogin(server) {
  show('challenge', 'MCP · ' + server); const run = attempt;
  say('Anmeldung wird gestartet …');
  const started = await mcp({operation:'start', server});
  if (run !== attempt) return mcp({operation:'cancel', id:started.id});
  flow = started.id;
  async function check(submitted) {
    while (run === attempt) {
      const state = await mcp({operation:'status', id:started.id});
      if (run !== attempt) return;
      if (state.status === 'complete') { flow = null; $('challenge').replaceChildren(); say('Angemeldet.'); return; }
      if (!submitted && state.status === 'waiting' && state.url) {
        const field = document.createElement('input'); field.type='password'; field.autocomplete='off'; field.placeholder=t('Vollständige Rücksprung-URL');
        say('Im Browser anmelden, anschließend die Rücksprung-URL einfügen.');
        $('challenge').replaceChildren(button(t('Browser öffnen'), () => call('external', state.url)), field, button(t('Anmeldung abschließen'), async () => {
          const redirectUrl = field.value; field.value=''; await mcp({operation:'submit', id:started.id, redirectUrl});
          $('challenge').replaceChildren(); say('Anmeldung wird geprüft …'); await check(true);
        })); focusStep(); return;
      }
      if (!['starting','waiting','pending'].includes(state.status)) throw Error('MCP-Anmeldung fehlgeschlagen.');
      await new Promise(resolve => setTimeout(resolve, 900));
    }
  }
  await check(false);
}
async function servers() {
  const list = $('mcpList'); list.textContent = t('MCP-Server werden geladen …');
  const result = await mcp({operation:'list'}).catch(() => null);
  list.textContent = t(!result ? 'Dieser Agent bietet keine MCP-Anmeldung an.' : result.servers.length ? 'HTTP-Server' : 'Keine aktiven HTTP-Server.');
  for (const {name} of result?.servers || []) {
    list.append(button(`${name} · ${t('Anmelden')}`, () => mcpLogin(name)), button(`${name} · ${t('Werkzeuge')}`, () => insertCommand('/mcp tools '+name)));
  }
}
let step, attempt = 0;
function focusStep() {
  $('steps').scrollTop = 0;
  const first = $('steps').querySelector(':scope > :not([hidden]) :is(input,button,select):not([disabled])');
  (first || $('heading')).focus({ preventScroll: true });
}
function show(id, title) {
  step = id; attempt++;
  $('feedback').textContent = ''; $('challenge').replaceChildren();
  for (const page of ['challenge', ...pages]) $(page).hidden = page !== id;
  const wizard = methods.includes(id) || id === 'challenge';
  modal.classList.toggle('wizard', wizard); $('menu').hidden = wizard;
  for (const b of $('menu').querySelectorAll('button')) b.setAttribute('aria-current', String(b.dataset.page === id));
  $('back').hidden = !wizard;
  $('heading').textContent = title || $(id).querySelector('summary').textContent;
  for (const field of ['key','code','pass']) $(field).value = '';
  if (pages.includes(id)) $(id).open = true;
  focusStep();
}
const github = 'https://github.com/hayate-agent/desktop';
function showUpdate(info) {
  const state = {idle:'Automatische Prüfung beim Start und alle sechs Stunden',checking:'Suche läuft …',current:'Aktuell',downloading:'Download läuft …',ready:'Neustart möglich',error:'Prüfung fehlgeschlagen',unsupported:'AppImage erforderlich'};
  $('updateStatus').textContent = `Hayate ${info.version} · ${t(info.enabled ? state[info.state] || info.state : state.unsupported)} ${info.next || ''}`;
  $('restartUpdate').hidden = !info.next;
}
$('channel').onchange = () => { $('customRepo').hidden = $('channel').value === 'github'; $('accessToken').value = ''; };
$('repo').oninput = () => { $('accessToken').value = ''; $('accessToken').placeholder = 'Access token'; };
$('restartUpdate').onclick = guard(() => call('update-restart'));
$('checkUpdates').onclick = guard(async () => {
  $('checkUpdates').disabled = true;
  try {
    const custom = $('channel').value === 'custom';
    const next = {url:custom ? $('repo').value.trim() : github, token:custom ? $('accessToken').value : '', remove:!custom || $('forget').checked};
    $('accessToken').value = ''; $('forget').checked = false;
    await call('update-source', next); $('feedback').textContent = ''; $('updateStatus').textContent = t('Suche läuft …');
    showUpdate(await call('update-check'));
  } catch(e) { showUpdate(await call('update-status')); throw e; } finally { $('checkUpdates').disabled = false; }
});
async function go(id) {
  show(id); const token = attempt;
  $('accessToken').value = '';
  if (id === 'updates') {
    const info = await call('update-status');
    $('channel').value = info.url === github ? 'github' : 'custom'; $('channel').onchange();
    $('repo').value = info.url === github ? '' : info.url; $('forget').checked = false;
    $('accessToken').placeholder = info.hasKey ? '••••••••' : 'Access token'; showUpdate(info);
  }
  if (id === 'providers') {
    $('profiles').replaceChildren();
    for (const p of sources.profiles) {
      const description = document.createElement('p'); description.textContent = `${p.name} · ${p.models.length} ${t('Modelle')}`; $('profiles').append(description);
    }
    $('methods').replaceChildren(...methods.map(method => button($(method).querySelector('summary').textContent, () => go(method))));
  }
  if (id === 'archive') {
    const archived = streams.filter(s => s.archived && !s.deleted);
    $('archiveList').textContent = archived.length ? '' : t('Keine archivierten Chats.');
    for (const s of archived) $('archiveList').append(button(`${t('Wiederherstellen')} · ${s.title}`, async () => { await change(s,{action:'lifecycle',archived:false}); await go('archive'); }));
  }
  if (id === 'near') await scan();
  if (id === 'speech') await speech.configure();
  if (id === 'skills') await skills();
  if (id === 'mcp') await servers();
  if (id === 'account' && !$('accounts').children.length) {
    $('accounts').textContent = t('Verfügbare Anmeldungen …');
    const choices = await call('oauth'); $('accounts').replaceChildren();
    for (const p of choices) {
      const label = p.id === 'openai-codex' ? 'ChatGPT · OpenAI Codex' : p.name;
      $('accounts').append(button(label, async () => {
        show('challenge', label); const run = attempt;
        say('Anmeldung wird gestartet …');
        try {
          const provider = await call('login', p.id);
          if (run !== attempt) return;
          $('challenge').replaceChildren(); say('Modelle werden geladen …'); await configured(provider);
        } catch (e) { if (run === attempt) { $('challenge').replaceChildren(button(t('Erneut versuchen'), () => go('account'))); focusStep(); throw e; } }
      }));
    }
  }
  if (token === attempt) focusStep();
}
function buildMenu() {
  $('menu').replaceChildren();
  for (const [heading, ids] of [['Anwendung',['general','appearance','speech','updates']],['Agenten',['providers','server','archive']],['Erweiterungen',['skills','mcp']]]) {
    const items = ids.filter(id => id === 'providers' ? sources.local : ['skills','mcp','archive'].includes(id) ? !!agent : true);
    if (!items.length) continue;
    const label = document.createElement('small'); label.textContent = t(heading); $('menu').append(label);
    for (const id of items) { const item = button($(id).querySelector('summary').textContent, () => go(id)); item.dataset.page = id; $('menu').append(item); }
  }
}
async function settings(page = 'general') {
  if (!modal.open) modal.showModal();
  buildMenu();
  await go(!sources.local && !agent ? 'server' : page);
}
$('back').onclick = guard(async () => {
  if (step === 'challenge') { attempt++; const mcpStep = $('heading').textContent.startsWith('MCP · '); cancelMcp(); await call('cancel'); return go(mcpStep ? 'mcp' : 'account'); }
  await go('providers');
});
window.hayate.onLogin(({ info, prompt }) => {
  if (!modal.open || step !== 'challenge') return;
  if (info) say(info);
  if (!prompt) return;
  const challenge = $('challenge'); challenge.textContent = t(prompt.message);
  function submit(value) { challenge.replaceChildren(); say('Anmeldung wird fortgesetzt …'); focusStep(); return call('answer', value); }
  if (prompt.type === 'select') {
    say('Anmeldeverfahren auswählen');
    for (const o of prompt.options) challenge.append(button(t(o.label), () => submit(o.id)));
  } else {
    const input = document.createElement('input'); input.type = 'password'; input.autocomplete = 'off'; input.placeholder = prompt.placeholder || t('Code eingeben');
    const next = button(t('Weiter'), () => submit(input.value));
    input.onkeydown = e => { if (e.key === 'Enter') next.click(); }; challenge.append(input, next);
  }
  focusStep();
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
$('quit').onclick = () => { if (!busy || confirm(t('Lokale Arbeit kann unterbrochen werden. Hayate beenden?'))) call('quit'); };
$('settings').onclick = guard(settings); $('setup').onclick = guard(() => settings(sources.local ? 'providers' : 'server')); $('scan').onclick = guard(scan);
$('close').onclick = () => modal.close(); modal.onclose = () => { $('accessToken').value = ''; cancelMcp(); attempt++; step = null; $('key').value = $('pass').value = $('code').value = ''; $('challenge').replaceChildren(); void call('cancel'); };
$('queue').onclick = guard(() => send('followUp'));
$('steer').onclick = guard(() => send('steer'));
$('send').onclick = guard(() => send()); $('model').onchange = () => { preferred = $('model').value; };
$('text').onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !busy && (appearance.sendKey !== 'ctrl' || event.ctrlKey || event.metaKey)) { event.preventDefault(); $('send').click(); } };
$('new').onclick = $('project').onchange = guard(async () => { reset(); renderList(); await models(); $('text').focus(); });
$('search').oninput = renderList; $('agent').onchange = guard(async () => { preferred = null; await selectAgent(); });
$('toggle').onclick = () => { const aside = document.querySelector('aside'); if (document.body.classList.contains('split') && innerWidth <= 1020) { aside.hidden = false; document.body.classList.toggle('show-nav'); } else aside.hidden = !aside.hidden; };
document.addEventListener('pointerdown', e => { if (!e.target.closest('aside,#toggle,dialog')) document.body.classList.remove('show-nav'); });
document.onkeydown = e => { if ((e.ctrlKey || e.metaKey) && e.key === 'q') { e.preventDefault(); $('quit').click(); } if ((e.ctrlKey || e.metaKey) && !modal.open && !context.open) { if (e.key === ',') { e.preventDefault(); $('settings').click(); } if (e.key === 'n') $('new').click(); if (e.key === 'k') $('search').focus(); } };
guard(async () => { appearance = await call('sidebar', { appearance:true }); paint(); await init(); })();
