// node web/e2e/run.mjs [spec …]   — without names all specs. Needs "make web fixture" (or web/dist and bin/chartwick-fixture).
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, ROOT, startServer, Test } from './lib.mjs';

// A network of its own with nothing but this machine in it: a change of the real one breaks off requests in every
// open page (net::ERR_NETWORK_CHANGED), and no spec should reach the internet. Where the system refuses, it goes without.
if (!process.env.CHARTWICK_E2E_NET && process.execve && spawnSync('unshare', ['-Urn', 'true']).status === 0) {
  const unshare = spawnSync('sh', ['-c', 'command -v unshare']).stdout.toString().trim();
  const inside = ['sh', '-c', 'ip link set lo up && exec "$@"', 'sh', process.execPath, ...process.argv.slice(1)];
  process.execve(unshare, ['unshare', '-Urn', ...inside], { ...process.env, CHARTWICK_E2E_NET: 'own' });
}
if (process.env.CHARTWICK_E2E_NET !== 'own') console.warn('these specs run in the real network, not in one of their own');

const dir = join(ROOT, 'web/e2e/specs');
const all = readdirSync(dir).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
const wanted = process.argv.slice(2);
// "contextmenu*" also runs "contextmenu-input" and the like.
const chosen = wanted.length > 0 ? all.filter((n) => wanted.some((w) => (w.endsWith('*') ? n.startsWith(w.slice(0, -1)) : n === w))) : all;
// CHARTWICK_SHARD=2/6 runs the second of six parts, for several machines side by side.
const [part, parts] = (process.env.CHARTWICK_SHARD ?? '1/1').split('/').map(Number);
if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts)) throw new Error(`CHARTWICK_SHARD=${process.env.CHARTWICK_SHARD} is not like 2/6`);
const names = chosen.filter((_, i) => i % parts === part - 1);
if (chosen.length === 0) throw new Error(`no such spec; there are: ${all.join(', ')}`);

const browser = await launch();
let failed = 0;
for (const name of names) {
  console.log(name);
  const spec = await import(pathToFileURL(join(dir, `${name}.mjs`)).href);
  const server = await startServer(spec.serverArgs, spec.serverEnv);
  const t = new Test(name, server, browser);
  try {
    await spec.default(t);
    if (t.problems.length > 0) throw new Error(`errors in the page:\n${t.problems.join('\n')}`);
    console.log('  passed');
  } catch (err) {
    failed++;
    console.error(`  FAILED ${err.stack ?? err}`);
    for (const c of t.pages) for (const p of c.pages()) await t.shot(p, 'failed').catch(() => undefined);
    if (t.problems.length > 0) console.error(t.problems.join('\n'));
  } finally {
    await t.close();
    await server.stop();
  }
}
await browser.close();
console.log(failed ? `${failed} of ${names.length} specs failed` : `${names.length} specs passed`);
process.exit(failed ? 1 : 0);
