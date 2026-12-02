// One command per environment that resets the demo database and stages the
// demo (plan D13):
//
//   npm run demo:reset -- local     compose on this machine
//   npm run demo:reset -- review    the Railway review deployment
//
// The reset itself is the seed binary (cmd/seed with SEED_DEMO_RESET), which
// refuses APP_ENV=production. This script only runs it, then calls prestage.
// Every external command goes through the injected `exec`, so the tests assert
// the exact argv. No log line or error message carries a variable value.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_DEMO_PASSWORD, prestage } from './prestage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const COMPOSE_FILE = 'deploy/compose/docker-compose.yml';
export const REVIEW_ENV_FILE = 'deploy/review/.env.demo';
const SEED_BUILD_DIR = 'apps/server';

// The simulator control token compose defaults to (docker-compose.yml). Dev only.
const COMPOSE_DEV_CONTROL_TOKEN = 's0oW01SL2PN9O1DhLSFg8uD4e/oA+912l90mTMmfg3M=';

export const SEED_PROOF_LINES = ['demo reset applied', 'simulator fleet seeded'];
const STATES_PROOF_LINES = ['demo states seeded', 'demo states skipped'];

const POLL_MS = 5_000;
const WAIT_MS = 5 * 60_000;

// Needed from deploy/review/.env.demo (private *.railway.internal URLs: only
// the Railway service uses them).
export const REQUIRED_REVIEW_KEYS = [
  'DATABASE_URL',
  'MIGRATOR_DATABASE_URL',
  'SEED_ADMIN_EMAIL',
  'SEED_ADMIN_FIRST_NAME',
  'SEED_ADMIN_LAST_NAME',
  'SEED_ADMIN_PASSWORD',
  'SECRETBOX_KEY',
  'SECRETBOX_KEY_ID',
  'CARD_UID_PEPPER',
  'SEED_DEMO_PASSWORD',
  'REVIEW_API_URL',
  'REVIEW_SIMULATOR_URL',
];
// Forwarded to the seed when present.
const OPTIONAL_REVIEW_KEYS = ['SECRETBOX_OLD_KEYS', 'SEED_SIMULATOR_DRIVERS'];
// Set by the script, whatever the file says.
const FIXED_SEED_VARS = {
  CMD: 'seed',
  SEED_DEMO_RESET: 'true',
  SEED_DEMO_STATES: 'true',
  SEED_HISTORY_WEEKS: '8',
  SEED_SIMULATOR_FLEET: 'true',
};
const NOT_FOR_THE_SERVICE = new Set(['REVIEW_API_URL', 'REVIEW_SIMULATOR_URL']);

/** Parses KEY=VALUE lines (comments and blank lines skipped, one pair of quotes stripped). */
export function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

/** True when `stdout` proves the seed ran the reset, the fleet and the states. */
export function seedOutputOk(stdout) {
  return (
    SEED_PROOF_LINES.every((l) => stdout.includes(l)) && STATES_PROOF_LINES.some((l) => stdout.includes(l))
  );
}

/** The real exec: no shell, output captured and never echoed. */
export function realExec(cmd, args, { cwd, env, input } = {}) {
  return new Promise((done) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      done({ code: 127, stdout: '', stderr: String(err.code ?? err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => done({ code: 127, stdout, stderr: String(err.code ?? err) }));
    child.on('close', (code) => done({ code: code ?? 1, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{ venue: 'local' | 'review', env: Record<string, string | undefined>,
 *   exec: typeof realExec, fetch: typeof fetch, log: (line: string) => void,
 *   readEnvFile?: (path: string) => Promise<string>, sleep?: (ms: number) => Promise<void>,
 *   now?: () => Date, root?: string }} deps
 */
export async function reset({ venue, env, exec, fetch, log, readEnvFile, sleep = realSleep, now = () => new Date(), root = ROOT }) {
  if (venue !== 'local' && venue !== 'review') throw new Error(`demo:reset: unknown venue "${venue}" (use local or review)`);
  if (env.APP_ENV === 'production') throw new Error('demo:reset: refusing to run with APP_ENV=production');

  // A step that exits non-zero throws. `sensitive` keeps stderr out of the message.
  const step = async (label, cmd, args, opts = {}) => {
    const res = await exec(cmd, args, { cwd: root, env, ...opts });
    if (res.code !== 0) {
      const tail = opts.sensitive ? '' : `: ${String(res.stderr ?? '').trim().slice(-300)}`;
      throw new Error(`demo:reset: ${label} failed (exit ${res.code})${tail === ': ' ? '' : tail}`);
    }
    return res;
  };
  const poll = async (label, check) => {
    const deadline = now().getTime() + WAIT_MS;
    for (;;) {
      if (await check()) return;
      if (now().getTime() >= deadline) throw new Error(`demo:reset: timed out waiting for ${label}`);
      await sleep(POLL_MS);
    }
  };
  const okStatus = async (url) => {
    try {
      return (await fetch(url)).status === 200;
    } catch {
      return false;
    }
  };

  if (venue === 'local') {
    await resetLocal({ env, step, fetch, log, root });
  } else {
    await resetReview({ env, step, poll, okStatus, fetch, log, readEnvFile, root });
  }
}

async function resetLocal({ env, step, fetch, log }) {
  const compose = ['compose', '-f', COMPOSE_FILE];
  const migratorPassword = env.MYPARK_MIGRATOR_PASSWORD || 'dev_migrator';
  const db = env.POSTGRES_DB || 'mypark';
  const migratorUrl = `postgres://mypark_migrator:${migratorPassword}@postgres:5432/${db}?sslmode=disable`;

  log('reset: stopping api, worker, simulator and web');
  await step('stop the services', 'docker', [...compose, 'stop', 'api', 'worker', 'simulator', 'web']);

  log('reset: running the seed with the demo reset');
  const seed = await step('run the seed', 'docker', [
    ...compose, 'run', '--build', '--rm',
    '-e', 'SEED_DEMO_RESET=true', '-e', 'SEED_DEMO_STATES=true', '-e', 'SEED_HISTORY_WEEKS=8',
    '-e', `MIGRATOR_DATABASE_URL=${migratorUrl}`,
    'seed',
  ], { sensitive: true });
  assertSeedProof(seed.stdout);

  log('reset: starting the stack');
  await step('start the stack', 'docker', [...compose, 'up', '-d', '--build', '--wait']);

  await prestage({
    api: `http://localhost:${env.API_PORT || 8080}`,
    password: env.SEED_DEMO_PASSWORD || DEFAULT_DEMO_PASSWORD,
    simulator: {
      url: `http://localhost:${env.SIMULATOR_PORT || 8090}`,
      token: env.SIMULATOR_CONTROL_TOKEN || COMPOSE_DEV_CONTROL_TOKEN,
    },
    fetch,
    now: () => new Date(),
    log,
  });
}

function assertSeedProof(stdout) {
  if (!seedOutputOk(stdout)) {
    throw new Error(
      'demo:reset: the seed did not report the reset, the fleet and the demo states (a stale image ignores SEED_DEMO_RESET); nothing was staged',
    );
  }
}

async function resetReview({ env, step, poll, okStatus, fetch, log, readEnvFile = (p) => readFile(p, 'utf8'), root }) {
  // 1. The Railway CLI is required: refuse before touching anything.
  const cli = await step('check the Railway CLI', 'railway', ['--version'], { sensitive: true }).catch(() => null);
  if (!cli) throw new Error('demo:reset: the Railway CLI is required for review (install it, run `railway login` and `railway link`); nothing was changed');

  // 2. The operator's variables.
  const envPath = join(root, REVIEW_ENV_FILE);
  let file;
  try {
    file = parseEnvFile(await readEnvFile(envPath));
  } catch {
    throw new Error(`demo:reset: ${REVIEW_ENV_FILE} is missing; copy deploy/review/demo.env.example to it and fill it in`);
  }
  const missing = REQUIRED_REVIEW_KEYS.filter((k) => !file[k]);
  if (missing.length) throw new Error(`demo:reset: ${REVIEW_ENV_FILE} lacks ${missing.join(', ')}`);

  // 3. Snapshot and guards.
  const listVars = async (service) => {
    const res = await step(`read the ${service} variables`, 'railway', ['variable', 'list', '--service', service, '--json'], { sensitive: true });
    try {
      return JSON.parse(res.stdout);
    } catch {
      throw new Error(`demo:reset: the ${service} variable list was not JSON`);
    }
  };
  const snapshot = await listVars('simulator');
  const apiVars = await listVars('api');
  for (const [service, vars] of [['simulator', snapshot], ['api', apiVars]]) {
    if (vars.APP_ENV === 'production') throw new Error(`demo:reset: the ${service} service has APP_ENV=production; refusing`);
  }
  if (snapshot.CMD !== 'simulator') throw new Error('demo:reset: the simulator service must have CMD=simulator before a reset; refusing');
  if (!snapshot.SIMULATOR_FLEET_SECRET) throw new Error('demo:reset: the simulator service has no SIMULATOR_FLEET_SECRET; refusing');
  const controlToken = snapshot.SIMULATOR_CONTROL_TOKEN || file.SIMULATOR_CONTROL_TOKEN;
  if (!controlToken) throw new Error('demo:reset: no SIMULATOR_CONTROL_TOKEN on the simulator service or in the env file');

  const temp = { ...FIXED_SEED_VARS };
  for (const key of [...REQUIRED_REVIEW_KEYS, ...OPTIONAL_REVIEW_KEYS]) {
    if (!NOT_FOR_THE_SERVICE.has(key) && file[key]) temp[key] = file[key];
  }
  const apiUrl = file.REVIEW_API_URL.replace(/\/+$/, '');
  const simulatorUrl = file.REVIEW_SIMULATOR_URL.replace(/\/+$/, '');

  const svc = (name) => ['--service', name];
  const upArgs = (name) => ['up', SEED_BUILD_DIR, '--path-as-root', ...svc(name), '--ci'];
  const setVar = (key, value) => step(`set ${key}`, 'railway', ['variable', 'set', key, '--stdin', ...svc('simulator'), '--skip-deploys'], { sensitive: true, input: value });
  const deleteVar = (key) => step(`delete ${key}`, 'railway', ['variable', 'delete', key, ...svc('simulator')], { sensitive: true });

  const touched = [];
  const stopped = [];
  let seedBuilt = false;
  let primary = null;
  try {
    // R1: api and worker must not write between the truncate and the seed.
    for (const name of ['api', 'worker']) {
      log(`reset: taking ${name} down`);
      stopped.push(name);
      await step(`take ${name} down`, 'railway', ['down', ...svc(name), '--yes']);
    }

    log('reset: setting the temporary seed variables on the simulator service');
    for (const [key, value] of Object.entries(temp)) {
      touched.push(key);
      await setVar(key, value);
    }

    log('reset: building the seed image on the simulator service');
    seedBuilt = true;
    await step('build the seed image', 'railway', upArgs('simulator'));
    const deployment = await latestDeployment(step);
    log('reset: waiting for the seed to finish');
    await poll('the seed to report the reset', async () => {
      const logs = await step('read the seed logs', 'railway', ['logs', deployment.id, ...svc('simulator'), '--deployment', '--lines', '300'], { sensitive: true });
      if (seedOutputOk(logs.stdout)) return true;
      const current = await latestDeployment(step);
      if (current.id === deployment.id && ['FAILED', 'CRASHED', 'REMOVED'].includes(current.status)) {
        throw new Error(`demo:reset: the seed deployment ended ${current.status} without reporting the reset`);
      }
      return false;
    });
  } catch (err) {
    primary = err;
  }

  // Restore, whatever happened above. SEED_DEMO_RESET goes first so no deploy
  // that a variable change triggers can run the reset again.
  const cleanup = [];
  const attempt = async (what, fn) => {
    try {
      await fn();
    } catch (err) {
      cleanup.push(`${what}: ${err.message.replace(/^demo:reset: /, '')}`);
    }
  };
  if (touched.length) log('reset: restoring the simulator variables');
  const ordered = [...touched].sort((x, y) => Number(y === 'SEED_DEMO_RESET') - Number(x === 'SEED_DEMO_RESET'));
  for (const key of ordered) {
    if (Object.hasOwn(snapshot, key) && snapshot[key] !== null) await attempt(`restore ${key}`, () => setVar(key, snapshot[key]));
    else await attempt(`delete ${key}`, () => deleteVar(key));
  }
  if (seedBuilt) {
    log('reset: rebuilding the simulator service');
    await attempt('rebuild the simulator', () => step('rebuild the simulator', 'railway', upArgs('simulator')));
  }
  for (const name of stopped) {
    log(`reset: bringing ${name} back`);
    await attempt(`bring ${name} back`, async () => {
      try {
        await step(`redeploy ${name}`, 'railway', ['redeploy', ...svc(name), '--yes']);
      } catch {
        // A removed deployment may not be redeployable: rebuild from this checkout.
        log(`reset: redeploy of ${name} failed, rebuilding it from this checkout`);
        await step(`rebuild ${name}`, 'railway', upArgs(name));
      }
    });
  }

  if (primary || cleanup.length) {
    const parts = [];
    if (primary) parts.push(primary.message);
    if (cleanup.length) parts.push(`cleanup problems: ${cleanup.join('; ')}. Check the simulator service variables (CMD=simulator, no SEED_DEMO_RESET) and that api, worker and simulator are running`);
    throw new Error(parts.join(' | '));
  }

  log('reset: waiting for the simulator and the API');
  await poll('the simulator /healthz', () => okStatus(`${simulatorUrl}/healthz`));
  await poll('the API /readyz', () => okStatus(`${apiUrl}/readyz`));

  await prestage({
    api: apiUrl,
    password: file.SEED_DEMO_PASSWORD,
    simulator: { url: simulatorUrl, token: controlToken },
    fetch,
    now: () => new Date(),
    log,
  });
}

async function latestDeployment(step) {
  const res = await step('list the simulator deployments', 'railway', ['deployment', 'list', '--service', 'simulator', '--limit', '1', '--json'], { sensitive: true });
  const first = JSON.parse(res.stdout)?.[0];
  if (!first?.id) throw new Error('demo:reset: no simulator deployment found');
  return { id: first.id, status: first.status };
}

async function main(argv) {
  const venue = argv[0];
  if (venue !== 'local' && venue !== 'review') {
    console.error('usage: npm run demo:reset -- local|review');
    return 2;
  }
  try {
    await reset({ venue, env: process.env, exec: realExec, fetch, log: (l) => console.log(l) });
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
