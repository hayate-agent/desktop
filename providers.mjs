import { createHash } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

const local = ['127.0.0.1', 'localhost', '[::1]'];
const formats = ['openai-completions', 'openai-responses', 'anthropic-messages'];
export function endpoint(value) {
  const url = new URL(value);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local.includes(url.hostname))) || url.username || url.password || url.search || url.hash || /[$!]/.test(url.pathname)) throw Error('HTTPS verwenden. HTTP ist nur auf diesem Computer möglich.');
  return url.href.replace(/\/+$/, '');
}
const valid = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:@+/-]{0,160}$/.test(id);
async function json(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
async function save(path, data) {
  await writeFile(path + '.next', JSON.stringify(data), { mode: 0o600 }); await rename(path + '.next', path);
}
export async function inspect({ url, key = '', api = formats[0], manual = '' }, timeout = 6000) {
  const baseUrl = endpoint(url);
  if (!formats.includes(api)) throw Error('Unbekanntes API-Format');
  const headers = key ? api === 'anthropic-messages' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${key}` } : {};
  let data;
  if (manual.trim()) data = manual.split(',').map(id => ({ id: id.trim() }));
  else {
    const response = await fetch(baseUrl + '/models', { headers, signal: AbortSignal.timeout(timeout), redirect: 'error' });
    if (!response.ok) throw Error(`Modellabfrage: HTTP ${response.status}`);
    let body = ''; const decoder = new TextDecoder();
    for await (const chunk of response.body) { body += decoder.decode(chunk, { stream: true }); if (body.length > 4194304) throw Error('Modellkatalog zu groß'); }
    data = JSON.parse(body + decoder.decode()).data;
  }
  if (!Array.isArray(data)) throw Error('Kein kompatibler Modellkatalog');
  const models = [...new Map(data.filter(m => valid(m?.id)).map(m => [m.id, { id: m.id, ...(Number.isSafeInteger(m.context_length) && m.context_length >= 4096 ? { contextWindow: m.context_length } : {}) }])).values()].slice(0, 300);
  if (!models.length) throw Error('Keine Modelle gefunden');
  const name = data.some(m => m?.owned_by === 'llama-swap') ? 'llama-swap' : new URL(baseUrl).host;
  return { name, api, baseUrl, models };
}
export async function discover() {
  const pi = await json(join(homedir(), '.pi/agent/models.json'), {}).catch(() => ({}));
  const urls = new Set([8080, 11434, 1234, 8000, 1337].map(p => `http://127.0.0.1:${p}/v1`));
  const known = new Map();
  for (const spec of Object.values(pi?.providers || {})) {
    try {
      const url = endpoint(spec.baseUrl);
      if (!local.includes(new URL(url).hostname)) continue;
      known.set(url, spec); if (urls.size < 12) urls.add(url);
    } catch { /* never execute or copy Pi key commands */ }
  }
  return (await Promise.all([...urls].map(async url => {
    try {
      const provider = await inspect({ url }, 1500);
      const meta = known.get(url);
      for (const m of provider.models) {
        const info = meta?.models?.find(v => v.id === m.id);
        if (info) for (const k of ['contextWindow', 'maxTokens', 'reasoning']) if (typeof info[k] === 'boolean' || Number.isSafeInteger(info[k])) m[k] = info[k];
      }
      if (provider.name === 'llama-swap' && url === 'http://127.0.0.1:8080/v1' && meta && await readFile(join(homedir(), '.local/bin/framework-inference'), 'utf8').then(s => s.includes('gufo')).catch(() => false)) provider.name = 'Gufo · llama-swap';
      return provider;
    } catch { return null; }
  }))).filter(Boolean);
}
export async function profiles(dir, vault) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'connections.json');
  const entries = await json(path, {});
  async function add(spec, key = '') {
    const id = 'desktop-' + createHash('sha256').update(spec.baseUrl + ':' + spec.api).digest('hex').slice(0, 12);
    if (key && (!vault.isEncryptionAvailable() || vault.getSelectedStorageBackend?.() === 'basic_text')) throw Error('Kein sicherer Schlüsselbund verfügbar.');
    const next = { ...entries, [id]: { spec, ...(key ? { sealed: vault.encryptString(key).toString('base64') } : {}) } };
    await save(path, next); Object.assign(entries, next); return id;
  }
  async function environment() {
    const env = { PI_CODING_AGENT_DIR: dir }, providers = {};
    for (const [id, { spec, sealed }] of Object.entries(entries)) {
      const name = 'HAYATE_KEY_' + id.slice(8).toUpperCase();
      if (sealed) env[name] = vault.decryptString(Buffer.from(sealed, 'base64'));
      providers[id] = { ...spec, apiKey: sealed ? '$' + name : 'local', authHeader: !!sealed && spec.api !== 'anthropic-messages' };
    }
    await save(join(dir, 'models.json'), { providers }); return env;
  }
  return { add, environment, list: () => Object.entries(entries).map(([id, { spec }]) => ({ id, ...spec })) };
}
