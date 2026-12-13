import { t } from './i18n.js';
import { createDock, createWorkPanel, renderWorkDetail, renderContextMeter, backgroundJobCommand, renderJobControls, jobOutcome } from './chat-renderer.js';
const $ = id => document.getElementById(id);
export function inspector({ request, button, stage, stop, sendText }) {
  let features = [], stream, lastUsage, lastViews, models = [], thinking;
  const has = feature => features.includes(feature);
  $('stage').append(stage.element);
  const dock = createDock(); $('dock').append(dock.element);
  let onlyChat = false, autoRail = true, currentMode, running = false;
  function toggle(open) { $('inspector').hidden = !open; views(); }
  $('hideRail').onclick = () => toggle(false);
  function fit() {
    const visible = stage.versions > 0 && !stage.state.collapsed;
    document.body.classList.toggle('split',visible);
    if (!visible) onlyChat = false;
    document.body.classList.toggle('dashboard-only',onlyChat);
    if (autoRail) $('inspector').hidden = visible ? innerWidth < 1500 : innerWidth < 1200;
  }
  $('messages').addEventListener('dashboard-state', () => { fit(); views(); });
  window.addEventListener('resize', () => { fit(); views(); });
  function views() {
    const state = panel.state, open = !$('inspector').hidden, dashboard = stage.versions > 0 && !stage.state.collapsed;
    const signature = JSON.stringify([state.views, state.view, state.collapsed, state.hidden, state.finished, state.status, running, open, stage.versions, dashboard, onlyChat]);
    if (signature === lastViews) return;
    lastViews = signature;
    const items = [];
    if (stage.versions) items.push({ id:'dashboard', icon:'dashboard', label:dashboard ? 'Dashboard ausblenden' : 'Dashboard anzeigen', pressed:dashboard, onClick:() => stage.setCollapsed(dashboard) });
    if (dashboard) items.push({id:'chat',icon:'chat',label:onlyChat ? 'Chat einblenden' : 'Chat ausblenden',pressed:!onlyChat,onClick:()=>{ onlyChat=!onlyChat; fit(); views(); }});
    for (const view of state.views) {
      const pressed = open && state.view === view && (!state.collapsed || state.hidden);
      items.push({id:view,icon:view,label:({agents:'Agenten und Verbrauch',jobs:'Jobs',crons:'Zeitpläne'})[view],pressed,
        status:view === 'agents' ? (running ? 'running' : state.status) : undefined,
        onClick:()=>{ autoRail=false; if (!pressed && !state.hidden) panel.showView(view); toggle(!pressed); }});
    }
    if (state.finished) items.push({id:'runs',icon:'runs',label:'Abgeschlossene Läufe',onClick:()=>{autoRail=false; toggle(true); panel.showFinished();}});
    dock.set(items.map(item => ({ ...item, label:t(item.label) })));
  }
  async function job(key, before, action, args) {
    if (panel.state.key !== key) throw Error('Chat gewechselt');
    const ids = new Set(panel.state.records.map(r => r.id));
    await sendText(backgroundJobCommand(action, before ? { ...args, jobId:before.jobId || before.orderId } : args));
    for (let n=0; n<8 && panel.state.key === key; n++) {
      panel.refresh(); await new Promise(resolve => setTimeout(resolve, 1000));
      if (panel.state.key !== key) break;
      for (const r of panel.state.records.filter(r => r.backgroundJob && (!before || r.id === before.id))) {
        const result = jobOutcome(action, args, before, r, ids); if (result) return result;
      }
    }
    return 'Noch nicht bestätigt. Bitte Status prüfen.';
  }
  const panel = createWorkPanel({
    supported: key => !!key && has('work-list-v1'),
    fetchWork: key => request('messages', { action:'work', streamId:key }),
    canControlOrders: () => has('order-control-v1'),
    controlOrder: (id, orderId, op) => request('messages', { action:'order', streamId:id, orderId, op }),
    confirmOrder: async () => window.confirm(t('Auftrag endgültig schließen?')),
    canStopTurn: () => has('turn-control-v1'), stopTurn:stop,
    jobs: {
      supported: () => has('background-jobs-v1'),
      create(key,root,close) { root.append(button('Zurück', close)); renderJobControls(root, undefined, (action,args) => job(key,null,action,args)); },
    },
    crons: {
      supported: () => has('cron-list-v1'),
      fetch: key => request('messages',{action:'schedule',streamId:key}),
      detail(root,key,item) { const p = document.createElement('p'); p.textContent = [item.schedule,item.scope,item.prompt || item.script].filter(Boolean).join(' · '); root.append(p); },
    },
    showDetail(record, close, root) {
      const key = stream, content = document.createElement('div'), actions = document.createElement('div');
      root.append(button('Zurück',close), content, actions);
      let previous;
      const update = r => {
        if (!r) return;
        renderWorkDetail(content, r, has('work-step-v1') ? { loadStep: (run,step) => request('messages', {action:'work-step', streamId:key, runId:run.id, callId:step.id}) } : {});
        const signature = JSON.stringify([r.jobState,r.questions]);
        if (previous !== signature) {
          previous = signature; actions.replaceChildren();
          if (r.backgroundJob && has('background-jobs-v1') && !['ended','finished','stopped'].includes(r.jobState)) renderJobControls(actions,r,(action,args) => job(key,r,action,args));
        }
      };
      update(record); return {update};
    }, onChange:views,
  });
  $('work').append(panel.element);
  function levels() {
    const list = models.find(m => m.ref === $('model').value)?.reasoning || [];
    $('thinking').replaceChildren(new Option(t('Standard'),''), ...list.map(v => new Option(v,v)));
    $('thinking').disabled = !list.length;
    if (list.includes(thinking)) $('thinking').value = thinking;
  }
  $('model').addEventListener('change', () => { thinking = null; levels(); });
  let lastChat;
  function update(chat) {
    lastChat = chat;
    const activity = chat?.activity;
    running = !!chat?.busy || !!chat?.activity; views();
    const active = activity ? Object.entries(activity.tools || {}).filter(([,n])=>n).map(([k,n])=>`${k} ×${n}`) : [];
    const status = !chat ? 'Wähle einen Chat.' : activity ? [...active, activity.thinking && 'Thinking …', activity.text && t('Antwort wird geschrieben …'), !active.length && !activity.text && !activity.thinking && t('In Arbeit …'), Number.isFinite(activity.startedAt) && `${Math.max(0,Math.floor((Date.now()-activity.startedAt)/1000))} s`, activity.completed && `${activity.completed} ${t('Schritte erledigt')}`, activity.failed && `${activity.failed} ${t('fehlgeschlagen')}`].filter(Boolean).join(' · ') : chat.busy ? 'In Arbeit …' : 'Bereit';
    $('activity').textContent = t(status);
    $('activity').classList.toggle('running', !!activity || !!chat?.busy);
    $('activity').title = activity?.thinking || '';
    const signature = JSON.stringify(chat?.usage || null);
    if (signature !== lastUsage) {
      lastUsage = signature; $('usage').replaceChildren();
      if (chat?.usage) {
        const usage = chat.usage, totals = usage.totals || {};
        $('usage').append(renderContextMeter(usage));
        const counts = document.createElement('p'); counts.textContent = [['Eingabe',totals.input],['Ausgabe',totals.output],['Cache',totals.cacheRead],['Kontext',usage.tokens]].filter(([,v])=>Number.isFinite(v)).map(([key,v])=>`${t(key)}: ${v.toLocaleString(document.documentElement.lang)}`).join(' · ');
        $('usage').append(counts);
      } else $('usage').textContent = t('Noch keine Verbrauchsdaten.');
    }
  }
  update();
  return {
    translate() { lastViews = lastUsage = undefined; update(lastChat); },
    mode(mode) { if (mode === currentMode) return; currentMode = mode; autoRail = mode === 'auto'; fit(); toggle(autoRail ? !$('inspector').hidden : mode === 'open'); },
    reset() { stream = null; panel.open(undefined); models = []; thinking = null; levels(); update(); },
    models(result) { models = result?.models || []; thinking = result?.current?.thinking; levels(); },
    update(chat, id, flags) { features = flags; if (stream !== id) { stream = id; panel.open(id); if (panel.state.key) panel.setCollapsed(false); } update(chat); },
  };
}
