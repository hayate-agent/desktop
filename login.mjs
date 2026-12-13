// The same Pi runtime and private profile as the local agent. No tokens cross IPC.
import { ModelRuntime } from '../core/node_modules/@earendil-works/pi-coding-agent/dist/index.js';
const models = await ModelRuntime.create();
const choices = models.getProviders().filter(p => p.auth.oauth).map(({ id, name }) => ({ id, name }));
const provider = process.argv[2];
if (!provider) process.send({ choices }, () => process.exit(0));
else if (choices.some(p => p.id === provider)) {
  try {
    await models.login(provider, 'oauth', {
      notify: event => process.send({ event }),
      prompt: ({ signal, ...prompt }) => new Promise((resolve, reject) => {
        const answer = value => { signal?.removeEventListener('abort', abort); resolve(value); };
        const abort = () => { process.off('message', answer); reject(Error('Cancelled')); };
        if (signal?.aborted) return abort();
        signal?.addEventListener('abort', abort, { once: true });
        process.once('message', answer); process.send({ prompt });
      }),
    });
    process.send({ done: true }, () => process.exit(0));
  } catch { process.exit(1); }
} else process.exit(1);
