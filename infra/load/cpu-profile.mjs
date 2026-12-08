// Preloaded into the API by run.mjs --profile (node --import): records a CPU profile for a set
// number of seconds, then writes it, without the process having to exit. Open the file in Chrome
// DevTools (Performance) or summarize it with infra/load/top-functions.mjs.
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';

const delay = Number(process.env.BIRRRAIL_LOAD_PROFILE_DELAY_SECONDS ?? '0');
const seconds = Number(process.env.BIRRRAIL_LOAD_PROFILE_SECONDS ?? '60');
const file = process.env.BIRRRAIL_LOAD_PROFILE_FILE ?? 'api.cpuprofile';

const session = new Session();
session.connect();
await session.post('Profiler.enable');
setTimeout(() => {
  void session.post('Profiler.start');
  setTimeout(() => {
    void session.post('Profiler.stop').then(({ profile }) => {
      writeFileSync(file, JSON.stringify(profile));
    });
  }, seconds * 1_000).unref();
}, delay * 1_000).unref();
