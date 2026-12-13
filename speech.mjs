import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
const run = promisify(execFile);
const cli = process.env.HAYATE_WHISPER_CLI || 'whisper-cli';
const model = process.env.HAYATE_WHISPER_MODEL || join(homedir(), '.config/sigmund/whisper-cpp/models/ggml-base.bin');
export async function available() {
  try { await access(model); await run(cli, ['--help'], {timeout:3000}); return true; } catch { return false; }
}
export async function transcribe({ audio, provider, lang }, profile) {
  if (!(audio instanceof Uint8Array) || !audio.length || audio.length > 20*1024*1024 || !['de','en','auto'].includes(lang)) throw Error('Ungültige Aufnahme');
  if (provider === 'server' && profile?.jar) {
    const response = await profile.jar.fetch(profile.origin + '/api/webui/speech/v1/transcriptions', { method:'POST', redirect:'error', credentials:'include', useSessionCookies:true,
      headers:{ 'Content-Type':'audio/webm', Origin:profile.origin, 'X-Hayate-WebUI':'1' }, body:audio, signal:AbortSignal.timeout(120000) });
    if (!response.ok) throw Error(`Spracheingabe: HTTP ${response.status}`);
    return (await response.json()).text;
  }
  if (provider !== 'local') throw Error('Keine lokale Spracherkennung eingerichtet.');
  const dir = await mkdtemp(join(tmpdir(), 'hayate-audio-'));
  try {
    const input = join(dir,'recording.webm'), wav = join(dir,'audio.wav');
    await writeFile(input, audio, { mode:0o600 });
    await run('ffmpeg', ['-nostdin','-v','error','-protocol_whitelist','file','-f','matroska','-i',input,'-t','180','-vn','-ar','16000','-ac','1',wav], {timeout:20000});
    const { stdout } = await run(cli, ['-m',model,'-l',lang,'-nt','-np','-ng','-f',wav], {timeout:180000});
    return stdout.trim();
  } catch { throw Error('Lokale Transkription fehlgeschlagen. Whisper-Modell und FFmpeg prüfen.'); }
  finally { await rm(dir,{recursive:true,force:true}); }
}
