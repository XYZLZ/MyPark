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
// Statuses at which a seed deployment will not finish by itself (checked against `deployment list --json`).
const DEAD_STATUSES = ['FAILED', 'CRASHED'];
const DEPLOYMENT_LOOKUP_LIMIT = 20;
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

/** The recovery steps for an interrupted or half-finished review reset (CLI 5.75.0). */
/** Every variable the reset sets on the simulator service, in the order it sets them. */
export const TEMP_SERVICE_KEYS = [
  ...Object.keys(FIXED_SEED_VARS),
  ...[...REQUIRED_REVIEW_KEYS, ...OPTIONAL_REVIEW_KEYS].filter((k) => !NOT_FOR_THE_SERVICE.has(k)),
];
// A normal simulator service has none of these; seeing one means a reset was
// interrupted. The snapshot of the pre-reset state is not available to a later
// run, so the guard refuses on the destructive switches and the owner URL only.
export const SEED_MODE_MARKERS = ['MIGRATOR_DATABASE_URL', 'SEED_DEMO_RESET', 'SEED_DEMO_STATES', 'SEED_DEMO_PASSWORD'];
const deleteOrder = ['SEED_DEMO_RESET', ...TEMP_SERVICE_KEYS.filter((k) => k !== 'SEED_DEMO_RESET' && k !== 'CMD')];

// What a temporary key holds between the seed and the simulator rebuild when the
// service had no value for it. `variable delete` has no --skip-deploys (CLI
// 5.75.0) and would deploy the still-seed image, so the cleanup first sets these
// with --skip-deploys: the reset is off twice (SEED_DEMO_RESET and
// SEED_SIMULATOR_FLEET false), and an empty DATABASE_URL, MIGRATOR_DATABASE_URL
// or SEED_ADMIN_EMAIL makes any seed refuse at config. LoadSimulator reads none
// of these keys. The deletes run only after the simulator image is back.
const NEUTRAL_VALUES = { SEED_DEMO_RESET: 'false', CMD: 'simulator', SEED_DEMO_STATES: 'false', SEED_SIMULATOR_FLEET: 'false', SEED_HISTORY_WEEKS: '0' };
// While these still hold the seed values, any simulator deploy reruns the reset.
const ARMING_KEYS = ['SEED_DEMO_RESET', 'CMD'];

export const RECOVERY_COMMANDS = [
  'railway variable set SEED_DEMO_RESET=false --service simulator --skip-deploys',
  'railway variable set CMD=simulator --service simulator --skip-deploys',
  'railway up apps/server --path-as-root --service simulator --ci',
  ...deleteOrder.map((k) => `railway variable delete ${k} --service simulator`),
  'railway redeploy --service api --yes',
  'railway redeploy --service worker --yes',
];
const recoveryText = () => `If the services are not back, first make sure no seed deployment is still running (railway deployment list --service simulator), then run in order: ${RECOVERY_COMMANDS.join(' ; ')} (if a redeploy fails, use "railway up apps/server --path-as-root --service <api|worker> --ci")`;
const LOOKUP_TRIES = 3;

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{ venue: 'local' | 'review', env: Record<string, string | undefined>,
 *   exec: typeof realExec, fetch: typeof fetch, log: (line: string) => void,
 *   readEnvFile?: (path: string) => Promise<string>, sleep?: (ms: number) => Promise<void>,
 *   now?: () => Date, root?: string, allowBranch?: boolean,
 *   signals?: { on(name: string, fn: () => void): unknown, off(name: string, fn: () => void): unknown },
 *   exit?: (code: number) => void }} deps
 */
export async function reset({ venue, env, exec, fetch, log, readEnvFile, sleep = realSleep, now = () => new Date(), root = ROOT, allowBranch = false, signals = process, exit = (code) => process.exit(code) }) {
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
    await resetReview({ env, step, poll, okStatus, fetch, log, readEnvFile, root, allowBranch, signals, exit });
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

  // The web image is rebuilt here, so it must carry the demo QR copy button
  // (D15) unless the operator set the flag explicitly.
  log('reset: starting the stack');
  await step('start the stack', 'docker', [...compose, 'up', '-d', '--build', '--wait'], {
    env: { ...env, NEXT_PUBLIC_DEV_QR_COPY: env.NEXT_PUBLIC_DEV_QR_COPY ?? 'true' },
  });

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

async function resetReview({ env, step, poll, okStatus, fetch, log, readEnvFile = (p) => readFile(p, 'utf8'), root, allowBranch, signals, exit }) {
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

  // 2b. The build uploads this checkout to the shared review services: it must be
  // a clean, known commit on main (or the operator says otherwise).
  const git = async (label, args) => (await step(label, 'git', args, { sensitive: true })).stdout.trim();
  const dirty = await git('check the working tree', ['status', '--porcelain', '--', SEED_BUILD_DIR]);
  if (dirty) throw new Error(`demo:reset: ${SEED_BUILD_DIR} has uncommitted changes; the review build uploads this checkout, so commit or stash them first`);
  const sha = await git('read HEAD', ['rev-parse', '--short', 'HEAD']);
  const branch = await git('read the branch', ['branch', '--show-current']);
  if (branch !== 'main' && !allowBranch) {
    throw new Error(`demo:reset: the review build uploads this checkout and the branch is "${branch || 'detached HEAD'}", not main; switch to main or pass --allow-branch`);
  }
  log(`reset: building from ${sha} on branch ${branch || 'detached HEAD'}`);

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
  const leftovers = SEED_MODE_MARKERS.filter((k) => Object.hasOwn(snapshot, k));
  if (snapshot.CMD === 'seed' || leftovers.length) {
    throw new Error(`demo:reset: the simulator service still has seed settings from an interrupted run (${[snapshot.CMD === 'seed' ? 'CMD=seed' : '', ...leftovers].filter(Boolean).join(', ')}); refusing. ${recoveryText()}`);
  }
  for (const [service, vars] of [['simulator', snapshot], ['api', apiVars]]) {
    if (vars.APP_ENV !== 'development') throw new Error(`demo:reset: the ${service} service must have APP_ENV=development (it has ${vars.APP_ENV ? `"${vars.APP_ENV}"` : 'none'}); refusing`);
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
  let seedAccepted = false; // the seed `up` exited 0: Railway has the deployment
  let baselineId = null;
  let seedDeploymentId = null;
  let seedDone = false;
  let seedEnded = null; // the dead status the seed deployment ended with, if any
  let primary = null;
  let interrupted = false;
  const live = () => {
    if (interrupted) throw new Error('demo:reset: interrupted');
  };

  // Railway lookups: a failed call or non-JSON output is retried, up to LOOKUP_TRIES.
  const lookup = async (fn) => {
    let last;
    for (let i = 0; i < LOOKUP_TRIES; i += 1) {
      try {
        return await fn();
      } catch (err) {
        last = err;
      }
    }
    throw last;
  };
  const listDeployments = async (limit) => {
    const res = await step('list the simulator deployments', 'railway', ['deployment', 'list', ...svc('simulator'), '--limit', String(limit), '--json'], { sensitive: true });
    try {
      return JSON.parse(res.stdout);
    } catch {
      throw new Error('demo:reset: the simulator deployment list was not JSON');
    }
  };
  // The newest simulator deployment id, or null when there is none.
  const latestId = () => lookup(async () => (await listDeployments(1))?.[0]?.id ?? null);
  const deploymentById = (id) => lookup(async () => (await listDeployments(DEPLOYMENT_LOOKUP_LIMIT)).find((d) => d.id === id));

  // Done only when the seed's own logs show the whole proof set (the reset line alone is
  // logged right after the truncate). A dead deployment or the bound ends the wait.
  const waitForSeed = (id, { checkLive = false } = {}) =>
    poll('the seed to report the reset', async () => {
      if (checkLive) live();
      const logs = await lookup(() => step('read the seed logs', 'railway', ['logs', id, ...svc('simulator'), '--deployment', '--lines', '300'], { sensitive: true }));
      if (seedOutputOk(logs.stdout)) return true;
      if (checkLive) live();
      const current = await deploymentById(id);
      if (current && DEAD_STATUSES.includes(current.status)) {
        seedEnded = current.status;
        if (!checkLive) return true; // cleanup: a dead seed is over, so the restore can go on
        throw new Error(`demo:reset: the seed deployment ended ${current.status} without reporting the reset`);
      }
      return false;
    });
  // The rebuilt simulator, by its own id, until Railway reports it running.
  const waitForSimulator = async (id) => {
    if (!id || id === seedDeploymentId || id === baselineId) throw new Error('demo:reset: no new simulator deployment found');
    await poll('the rebuilt simulator', async () => {
      const current = await deploymentById(id);
      if (current?.status === 'SUCCESS') return true;
      if (current && DEAD_STATUSES.includes(current.status)) throw new Error(`demo:reset: the rebuilt simulator ended ${current.status}`);
      return false;
    });
  };

  // Restore, whatever happened. It runs once, after the main flow has settled:
  //   1. wait for an accepted seed deployment (by its id);
  //   2. neutralize every touched key with --skip-deploys (no deploy starts);
  //   3. rebuild the simulator image and wait until it runs;
  //   4. only then delete the keys the service did not have (a delete deploys),
  //      and wait until that deployment runs;
  //   5. bring api and worker back last.
  // A step that cannot prove the seed is over, that the service is disarmed, or
  // that the simulator image is back, stops there: api and worker stay down
  // rather than race a seed.
  const doCleanup = async () => {
    const problems = [];
    const attempt = async (what, fn) => {
      try {
        await fn();
        return true;
      } catch (err) {
        problems.push(`${what}: ${err.message.replace(/^demo:reset: /, '')}`);
        return false;
      }
    };
    const stayDown = (why) => {
      problems.push(why);
      problems.push(
        `api and worker were NOT redeployed and the simulator was not restored, because the seed may still be running or could run again: check the seed deployment logs first${seedDeploymentId ? ` (railway logs ${seedDeploymentId} --service simulator --deployment)` : ' (railway deployment list --service simulator)'}, and do not deploy the simulator until it has finished`,
      );
      return { problems, restored: false };
    };

    // Killing the CLI (Ctrl+C reaches the `railway up` child too) does not cancel an
    // accepted upload. A deployment newer than the baseline is the seed's: every
    // variable change so far used --skip-deploys.
    if (seedBuilt && !seedDeploymentId) {
      try {
        const latest = await latestId();
        if (latest && latest !== baselineId) seedDeploymentId = latest;
        // "Same id as the baseline" proves nothing was accepted only for a failed upload.
        else if (seedAccepted) return stayDown('the seed upload was accepted but its deployment could not be identified (the deployment list still shows the one from before it): check the simulator deployments in the Railway dashboard first');
      } catch (err) {
        if (seedAccepted) return stayDown(`the seed upload was accepted but its deployment could not be identified (${err.message.replace(/^demo:reset: /, '')}): check the simulator deployments in the Railway dashboard first`);
        return stayDown(`could not tell whether the seed deployment started: ${err.message.replace(/^demo:reset: /, '')}`);
      }
    }
    if (seedDeploymentId && !seedDone) {
      log('reset: waiting for the seed deployment to finish');
      try {
        await waitForSeed(seedDeploymentId);
      } catch (err) {
        return stayDown(err.message.replace(/^demo:reset: /, ''));
      }
    }

    const hadValue = (key) => key !== 'SEED_DEMO_RESET' && Object.hasOwn(snapshot, key) && snapshot[key] !== null;
    const ordered = [...ARMING_KEYS.filter((k) => touched.includes(k)), ...touched.filter((k) => !ARMING_KEYS.includes(k))];
    if (ordered.length) log('reset: neutralizing the simulator variables');
    // A key the service did not have is deleted after the rebuild anyway, so a
    // refused neutral value for it (Railway may refuse an empty one) only counts
    // when that delete does not happen.
    const unneutralized = new Map();
    for (const key of ordered) {
      const value = ARMING_KEYS.includes(key) ? NEUTRAL_VALUES[key] : hadValue(key) ? snapshot[key] : (NEUTRAL_VALUES[key] ?? '');
      if (ARMING_KEYS.includes(key) || hadValue(key)) {
        const ok = await attempt(`neutralize ${key}`, () => setVar(key, value));
        if (!ok && ARMING_KEYS.includes(key)) return stayDown(`${key} still holds its seed value, so any simulator deploy could run the reset again`);
      } else {
        await setVar(key, value).catch((err) => unneutralized.set(key, err.message.replace(/^demo:reset: /, '')));
      }
    }

    let imageBack = true;
    if (seedBuilt) {
      log('reset: rebuilding the simulator service');
      imageBack = await attempt('rebuild the simulator', async () => {
        await step('rebuild the simulator', 'railway', upArgs('simulator'));
        await waitForSimulator(await latestId());
      });
    }
    const toDelete = ordered.filter((k) => !hadValue(k)).sort((x, y) => Number(y === 'SEED_DEMO_RESET') - Number(x === 'SEED_DEMO_RESET'));
    if (!imageBack) {
      // R1: the seed deployment is still the active one, and Railway may restart
      // it; the reset is off, but api and worker stay down until the operator
      // has the simulator image back.
      if (toDelete.length) problems.push(`the temporary keys were left set to neutral values and not deleted (${toDelete.join(', ')}): a delete would deploy the seed image`);
      for (const [key, why] of unneutralized) problems.push(`neutralize ${key}: ${why}`);
      problems.push(
        'api and worker were NOT redeployed: the simulator rebuild did not reach SUCCESS, so the old seed deployment is still active and Railway may restart it with the reset on; rebuild the simulator (railway up apps/server --path-as-root --service simulator --ci), wait for SUCCESS, then redeploy api and worker',
      );
      return { problems, restored: false, neutralized: true };
    }
    if (toDelete.length) {
      log('reset: deleting the temporary simulator variables');
      for (const key of toDelete) {
        if (await attempt(`delete ${key}`, () => deleteVar(key))) unneutralized.delete(key);
      }
      // A delete starts a simulator deployment: the ticket car prestage places
      // would be lost to it, so wait until the latest one runs.
      log('reset: waiting for the simulator deployment the deletes started');
      await attempt('wait for the simulator after the deletes', () =>
        poll('the simulator after the deletes', async () => {
          const status = await lookup(async () => (await listDeployments(1))?.[0]?.status);
          if (status === 'SUCCESS') return true;
          if (DEAD_STATUSES.includes(status)) throw new Error(`demo:reset: the simulator deployment after the deletes ended ${status}`);
          return false;
        }),
      );
    }
    for (const [key, why] of unneutralized) problems.push(`neutralize ${key}: ${why}`);
    if (seedEnded) problems.push(`the seed deployment ended ${seedEnded} before reporting the reset: the database may be empty; run the reset again`);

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
    return { problems, restored: true };
  };
  let cleaning;
  const cleanupOnce = () => (cleaning ??= doCleanup());

  // Ctrl+C or a kill after the first change must not leave the seed settings behind.
  // The handler only raises a flag: the step in flight settles first, live()
  // then throws into the catch below, and the one cleanup runs after it.
  let warned = false;
  const onSignal = () => {
    if (interrupted) {
      if (!warned) log('cleanup in progress, please wait');
      warned = true;
      return;
    }
    interrupted = true;
    log('interrupt received; finishing the current step, then cleaning up');
  };
  const handlers = [['SIGINT', onSignal], ['SIGTERM', onSignal]];
  const uninstall = () => handlers.forEach(([name, fn]) => signals.off(name, fn));

  try {
    handlers.forEach(([name, fn]) => signals.on(name, fn));
    // R1: api and worker must not write between the truncate and the seed.
    for (const name of ['api', 'worker']) {
      live();
      log(`reset: taking ${name} down`);
      stopped.push(name);
      await step(`take ${name} down`, 'railway', ['down', ...svc(name), '--yes']);
    }

    log('reset: setting the temporary seed variables on the simulator service');
    for (const [key, value] of Object.entries(temp)) {
      live();
      touched.push(key);
      await setVar(key, value);
    }

    live();
    log('reset: building the seed image on the simulator service');
    baselineId = await latestId();
    live(); // an interrupt during the lookup must not start the seed
    seedBuilt = true;
    await step('build the seed image', 'railway', upArgs('simulator'));
    seedAccepted = true;
    // No live() before this: an accepted upload must be known by its id.
    const id = await latestId();
    if (!id || id === baselineId) throw new Error('demo:reset: no new simulator deployment found after the seed upload');
    seedDeploymentId = id;
    log('reset: waiting for the seed to finish');
    await waitForSeed(id, { checkLive: true });
    seedDone = true;
  } catch (err) {
    primary = err;
  }
  if (interrupted && !primary) primary = new Error('demo:reset: interrupted');
  const { problems: cleanup, restored, neutralized = false } = await cleanupOnce();
  uninstall();
  if (interrupted) {
    if (neutralized) log(`reset: interrupted; the simulator variables were neutralized, but api and worker are still down: ${cleanup.join('; ')}. ${recoveryText()}`);
    else if (!restored) log(`reset: interrupted; nothing was restored and api and worker are still down: ${cleanup.join('; ')}. ${recoveryText()}`);
    else log(`reset: interrupted; services restored${cleanup.length ? ` with problems: ${cleanup.join('; ')}. ${recoveryText()}` : ''}`);
    exit(130);
  }

  if (primary || cleanup.length) {
    const parts = [];
    if (primary) parts.push(primary.message);
    if (cleanup.length) parts.push(`cleanup problems: ${cleanup.join('; ')}`);
    if (stopped.length || touched.length) parts.push(recoveryText());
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

async function main(argv) {
  const allowBranch = argv.includes('--allow-branch');
  const venue = argv.find((a) => !a.startsWith('--'));
  if (venue !== 'local' && venue !== 'review') {
    console.error('usage: npm run demo:reset -- local|review');
    return 2;
  }
  try {
    await reset({ venue, env: process.env, exec: realExec, fetch, log: (l) => console.log(l), allowBranch });
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
