import { t } from './i18n.js';
const $ = id => document.getElementById(id);
export function dictation({ call, say, source, save, settings }) {
  const mic = $('mic'); let recorder, timeout, generation = 0, pending = false;
  function reset() {
    generation++; clearTimeout(timeout);
    if (recorder?.state === 'recording') recorder.stop();
    recorder?.stream.getTracks().forEach(t => t.stop()); recorder = null; pending = false;
    mic.classList.remove('recording'); mic.textContent = '🎙'; mic.ariaLabel = t('Diktieren');
  }
  async function configure() {
    const local = await call('speech-ready');
    $('stt').replaceChildren(new Option(t('Aus'),'off'));
    if (local) $('stt').add(new Option(t('Lokal · Whisper'),'local'));
    if (source() && source() !== 'local') $('stt').add(new Option(t('Über verbundenen Hayate-Server'),'server'));
    const selected = settings().stt ?? (local ? 'local' : 'off');
    $('stt').value = [...$('stt').options].some(o => o.value === selected) ? selected : 'off';
    $('lang').value = settings().lang || 'auto';
    mic.hidden = $('stt').value === 'off';
    for (const id of ['lang','stt']) $(id).onchange = () => {
      reset(); save({ ...settings(), [id]:$(id).value }); mic.hidden = $('stt').value === 'off';
    };
  }
  mic.onclick = async () => {
    if (recorder?.state === 'recording') { recorder.stop(); return; }
    if (pending) return;
    pending = true;
    const mine = ++generation, target = source(), provider = $('stt').value, lang = $('lang').value;
    let input;
    try {
      input = await navigator.mediaDevices.getUserMedia({ audio:true });
      if (mine !== generation) { input.getTracks().forEach(t=>t.stop()); return; }
      const capture = recorder = new MediaRecorder(input,{mimeType:'audio/webm;codecs=opus'}), chunks = [];
      capture.ondataavailable = e => chunks.push(e.data);
      capture.onstop = async () => {
        input.getTracks().forEach(t => t.stop()); if (mine !== generation) return;
        clearTimeout(timeout); mic.textContent = '…'; mic.classList.remove('recording');
        try {
          const audio = new Uint8Array(await new Blob(chunks).arrayBuffer());
          if (mine !== generation) return;
          const text = await call('transcribe',{audio,source:target,provider,lang});
          if (mine !== generation) return;
          if (!text?.trim()) throw Error('Keine Sprache erkannt.');
          const field = $('text'); field.value += (field.value ? ' ' : '') + text.trim(); field.focus();
        } catch(e) { if (mine === generation) say(e.message); }
        finally { if (mine === generation) reset(); }
      };
      capture.start(); mic.textContent = '■'; mic.ariaLabel = t('Aufnahme beenden'); mic.classList.add('recording');
      timeout = setTimeout(() => { if (capture.state === 'recording') capture.stop(); },180000);
    } catch (e) { input?.getTracks().forEach(t => t.stop()); if (mine === generation) { reset(); say(e.message); } }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
  return { configure, reset };
}
