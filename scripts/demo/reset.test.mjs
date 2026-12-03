import assert from 'node:assert/strict';
import { test } from 'node:test';

import { REVIEW_ENV_FILE, TEMP_SERVICE_KEYS, parseEnvFile, reset } from './reset.mjs';

const SEED_OK = [
  '{"msg":"demo reset applied","tables":30}',
  '{"msg":"simulator fleet seeded","inserted":6}',
  '{"msg":"demo states seeded"}',
].join('\n');

const json = (status, data) => new Response(JSON.stringify({ data, meta: {} }), { status });

/** Fake API, simulator and health endpoints. */
function fakeFetch({ healthy = true } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${url}`;
    calls.push(key);
    if (/\/(healthz|readyz)$/.test(url)) return new Response('ok', { status: healthy ? 200 : 503 });
    if (key.endsWith('/v1/auth/login')) return json(200, { access_token: 't' });
    if (key.includes('/v1/reservations?scope=active')) return json(200, []);
    if (key.endsWith('/v1/lots')) return json(200, [{ id: 'lot-1' }]);
    if (key.endsWith('/v1/vehicles')) return json(200, [{ id: 'v1', plate_normalized: 'A100003' }]);
    if (key.endsWith('/v1/reservations')) return json(201, { id: 'res-1' });
    if (key.endsWith('/pay')) return json(200, { id: 'res-1' });
    if (key.includes('/control/events')) return json(200, []);
    if (key.endsWith('/control/cars')) return json(202, { car_id: 'car-1' });
    throw new Error(`unexpected fetch ${key}`);
  };
  return { fetch, calls };
}

function harness({ responders = [], fetchOpts, files, gate } = {}) {
  const calls = [];
  const logs = [];
  let clock = Date.parse('2026-12-10T15:00:00Z');
  const exec = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input, cwd: opts.cwd, env: opts.env });
    if (gate && !gate.done && gate.match([cmd, ...args].join(' '))) {
      gate.done = true;
      gate.reached();
      await gate.release;
    }
    for (const r of responders) {
      const out = r(cmd, args, opts);
      if (out) return { code: 0, stdout: '', stderr: '', ...out };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const fake = fakeFetch(fetchOpts);
  const handlers = new Map();
  const exits = [];
  const signals = {
    on: (name, fn) => handlers.set(name, fn),
    off: (name, fn) => handlers.get(name) === fn && handlers.delete(name),
    emit: (name) => handlers.get(name)?.(),
  };
  const deps = {
    signals,
    exit: (code) => exits.push(code),
    allowBranch: false,
    exec,
    fetch: fake.fetch,
    log: (l) => logs.push(l),
    sleep: async (ms) => void (clock += ms),
    now: () => new Date(clock),
    root: '/repo',
    readEnvFile: async (p) => {
      const key = p.replaceAll('\\', '/');
      if (!files || !(key in files)) throw new Error('ENOENT');
      return files[key];
    },
  };
  return { deps, calls, logs, fake, signals, handlers, exits };
}

const argvs = (h) => h.calls.map((c) => [c.cmd, ...c.args].join(' '));

// ---- local ------------------------------------------------------------

const localSeed = (stdout = SEED_OK) => (cmd, args) => (cmd === 'docker' && args.includes('run') ? { stdout } : null);

test('local runs stop, the seed with reset vars, up --wait, then prestage, in order', async () => {
  const h = harness({ responders: [localSeed()] });
  await reset({ venue: 'local', env: { MYPARK_MIGRATOR_PASSWORD: 'pw-x', POSTGRES_DB: 'dbx' }, ...h.deps });
  const compose = ['compose', '-f', 'deploy/compose/docker-compose.yml'];
  assert.deepEqual(
    h.calls.map((c) => [c.cmd, c.args]),
    [
      ['docker', [...compose, 'stop', 'api', 'worker', 'simulator', 'web']],
      [
        'docker',
        [
          ...compose, 'run', '--build', '--rm',
          '-e', 'SEED_DEMO_RESET=true', '-e', 'SEED_DEMO_STATES=true', '-e', 'SEED_HISTORY_WEEKS=8',
          '-e', 'MIGRATOR_DATABASE_URL=postgres://mypark_migrator:pw-x@postgres:5432/dbx?sslmode=disable',
          'seed',
        ],
      ],
      ['docker', [...compose, 'up', '-d', '--build', '--wait']],
    ],
  );
  assert.ok(h.fake.calls.some((c) => c.endsWith('/v1/auth/login')), 'prestage ran');
  assert.ok(h.fake.calls.includes('POST http://localhost:8090/control/cars'), 'ticket car placed');
  assert.match(h.logs.at(-1), /^prestage: reserved res-1/);
});

test('local rebuilds the web with the demo QR copy button unless the operator set the flag', async () => {
  const on = harness({ responders: [localSeed()] });
  await reset({ venue: 'local', env: { API_PORT: '8080' }, ...on.deps });
  const up = on.calls.find((c) => c.args.includes('up'));
  assert.equal(up.env.NEXT_PUBLIC_DEV_QR_COPY, 'true');
  assert.equal(up.env.API_PORT, '8080', 'the rest of the env is kept');

  const off = harness({ responders: [localSeed()] });
  await reset({ venue: 'local', env: { NEXT_PUBLIC_DEV_QR_COPY: 'false' }, ...off.deps });
  assert.equal(off.calls.find((c) => c.args.includes('up')).env.NEXT_PUBLIC_DEV_QR_COPY, 'false');
});

test('local migrator password defaults to dev_migrator', async () => {
  const h = harness({ responders: [localSeed()] });
  await reset({ venue: 'local', env: {}, ...h.deps });
  assert.ok(h.calls[1].args.includes('MIGRATOR_DATABASE_URL=postgres://mypark_migrator:dev_migrator@postgres:5432/mypark?sslmode=disable'));
});

test('a failing step stops the run and exits non-zero without running prestage', async () => {
  const h = harness({ responders: [(cmd, args) => (args.includes('run') ? { code: 1, stderr: 'boom' } : null)] });
  await assert.rejects(reset({ venue: 'local', env: {}, ...h.deps }), /run the seed failed \(exit 1\)/);
  assert.equal(h.calls.length, 2);
  assert.equal(h.fake.calls.length, 0);
});

test('a seed run whose stdout lacks the reset, fleet or states lines fails and skips prestage', async () => {
  for (const missing of ['demo reset applied', 'simulator fleet seeded', 'demo states seeded']) {
    const stdout = SEED_OK.split('\n').filter((l) => !l.includes(missing)).join('\n');
    const h = harness({ responders: [localSeed(stdout)] });
    await assert.rejects(reset({ venue: 'local', env: {}, ...h.deps }), /did not report the reset/);
    assert.equal(h.fake.calls.length, 0);
    assert.ok(!argvs(h).some((a) => a.includes('up -d')));
  }
});

test('"demo states skipped" is accepted in place of "demo states seeded"', async () => {
  const stdout = SEED_OK.replace('demo states seeded', 'demo states skipped: the demo accounts already exist');
  const h = harness({ responders: [localSeed(stdout)] });
  await reset({ venue: 'local', env: {}, ...h.deps });
});

test('refuses APP_ENV=production before running anything', async () => {
  const h = harness();
  await assert.rejects(reset({ venue: 'local', env: { APP_ENV: 'production' }, ...h.deps }), /APP_ENV=production/);
  assert.equal(h.calls.length, 0);
});

// ---- review -----------------------------------------------------------

const ENV_DEMO = [
  '# review values',
  'DATABASE_URL=postgres://app:APPPW@postgres.railway.internal:5432/railway',
  'MIGRATOR_DATABASE_URL=postgres://mig:MIGPW@postgres.railway.internal:5432/railway',
  'SEED_ADMIN_EMAIL=admin@example.test',
  'SEED_ADMIN_FIRST_NAME=Ada',
  'SEED_ADMIN_LAST_NAME=Admin',
  'SEED_ADMIN_PASSWORD=ADMINPW-123456',
  'SECRETBOX_KEY=SBKEY=',
  'SECRETBOX_KEY_ID=rev-1',
  'CARD_UID_PEPPER=PEPPER=',
  'SEED_DEMO_PASSWORD=DEMOPW-123456',
  'REVIEW_API_URL=https://api.example.test',
  'REVIEW_SIMULATOR_URL=https://sim.example.test',
].join('\n');
const ENV_PATH = `/repo/${REVIEW_ENV_FILE}`;
const SNAPSHOT = {
  APP_ENV: 'development',
  CMD: 'simulator',
  PORT: '8090',
  SIMULATOR_ADDR: ':8090',
  SIMULATOR_API_URL: 'http://api.railway.internal:8080',
  SIMULATOR_CONTROL_TOKEN: 'CTRLTOKEN',
  SIMULATOR_FLEET_SECRET: 'FLEETSECRET',
};
const SECRETS = ['APPPW', 'MIGPW', 'ADMINPW-123456', 'SBKEY=', 'PEPPER=', 'DEMOPW-123456', 'CTRLTOKEN', 'FLEETSECRET'];

/**
 * Railway fake. `deployment list --limit 1` answers dep-old before the seed `up`,
 * dep-seed after it (dep-old when `seedUpAccepted` is false) and dep-sim after the
 * rebuild. `upFails` lists the simulator `up` calls (1 = seed, 2 = rebuild) that exit 1.
 */
function reviewResponders({ seedLogs = SEED_OK, failOn, deployStatus = 'SUCCESS', simStatus = 'SUCCESS', snapshot = SNAPSHOT, apiVars = { APP_ENV: 'development' }, dirty = '', branch = 'main', onLogs, upFails = [], seedUpAccepted = true } = {}) {
  let ups = 0;
  return [
    (cmd, args) => {
      const line = args.join(' ');
      if (cmd === 'git') {
        if (line.startsWith('status')) return { stdout: dirty };
        if (line.startsWith('rev-parse')) return { stdout: 'abc1234\n' };
        return { stdout: `${branch}\n` };
      }
      if (line === 'up apps/server --path-as-root --service simulator --ci') {
        ups += 1;
        if (upFails.includes(ups)) return { code: 1, stderr: 'nope' };
      }
      if (line.startsWith('logs dep-seed')) onLogs?.();
      if (failOn && line.startsWith(failOn)) return { code: 1, stderr: 'nope' };
      if (line.startsWith('variable list --service simulator')) return { stdout: JSON.stringify({ ...snapshot, RAILWAY_ENVIRONMENT: 'production' }) };
      if (line.startsWith('variable list --service api')) return { stdout: JSON.stringify(apiVars) };
      if (line.startsWith('deployment list --service simulator --limit 1 ')) {
        const id = ups === 0 ? 'dep-old' : ups === 1 ? (seedUpAccepted ? 'dep-seed' : 'dep-old') : 'dep-sim';
        return { stdout: JSON.stringify([{ id, status: 'SUCCESS' }]) };
      }
      if (line.startsWith('deployment list')) {
        return { stdout: JSON.stringify([{ id: 'dep-sim', status: simStatus }, { id: 'dep-seed', status: deployStatus }, { id: 'dep-old', status: 'REMOVED' }]) };
      }
      if (line.startsWith('logs dep-seed')) return { stdout: seedLogs };
      return null;
    },
  ];
}

const TEMP_KEYS = [
  'CMD', 'SEED_DEMO_RESET', 'SEED_DEMO_STATES', 'SEED_HISTORY_WEEKS', 'SEED_SIMULATOR_FLEET',
  'DATABASE_URL', 'MIGRATOR_DATABASE_URL', 'SEED_ADMIN_EMAIL', 'SEED_ADMIN_FIRST_NAME', 'SEED_ADMIN_LAST_NAME',
  'SEED_ADMIN_PASSWORD', 'SECRETBOX_KEY', 'SECRETBOX_KEY_ID', 'CARD_UID_PEPPER', 'SEED_DEMO_PASSWORD',
];
const set = (key) => `railway variable set ${key} --stdin --service simulator --skip-deploys`;
const del = (key) => `railway variable delete ${key} --service simulator`;
const UP = (svc) => `railway up apps/server --path-as-root --service ${svc} --ci`;
const LATEST = 'railway deployment list --service simulator --limit 1 --json';
const BY_ID = 'railway deployment list --service simulator --limit 20 --json';
const SEED_LOGS = 'railway logs dep-seed --service simulator --deployment --lines 300';
// Restore order: SEED_DEMO_RESET and CMD first, then the rest in set order.
const NEUTRAL_ORDER = ['SEED_DEMO_RESET', 'CMD', ...TEMP_KEYS.filter((k) => k !== 'SEED_DEMO_RESET' && k !== 'CMD')];
const NEUTRAL_INPUT = { SEED_DEMO_RESET: 'false', CMD: 'simulator', SEED_DEMO_STATES: 'false', SEED_SIMULATOR_FLEET: 'false', SEED_HISTORY_WEEKS: '0' };
const isDeployTrigger = (l) => l.includes('variable delete') || l.includes('redeploy');

test('review: the exact railway sequence, then readiness polls, then prestage', async () => {
  const h = harness({ responders: reviewResponders(), files: { [ENV_PATH]: ENV_DEMO } });
  await reset({ venue: 'review', env: {}, ...h.deps });

  const expected = [
    'railway --version',
    'git status --porcelain -- apps/server',
    'git rev-parse --short HEAD',
    'git branch --show-current',
    'railway variable list --service simulator --json',
    'railway variable list --service api --json',
    'railway down --service api --yes',
    'railway down --service worker --yes',
    ...TEMP_KEYS.map(set),
    LATEST, // baseline, before the seed upload
    UP('simulator'),
    LATEST, // the seed deployment id, captured right after the upload
    SEED_LOGS,
    // 1. neutralize with --skip-deploys only
    ...NEUTRAL_ORDER.map(set),
    // 2. rebuild the simulator and wait until it runs
    UP('simulator'),
    LATEST,
    BY_ID,
    // 3. only now the deletes (the snapshot holds CMD only), then the writers
    ...NEUTRAL_ORDER.filter((k) => k !== 'CMD').map(del),
    LATEST, // 4. the deployment the deletes started runs before the writers and prestage
    'railway redeploy --service api --yes',
    'railway redeploy --service worker --yes',
  ];
  assert.deepEqual(argvs(h), expected);
  const cmdSets = h.calls.filter((c) => c.args.join(' ') === 'variable set CMD --stdin --service simulator --skip-deploys');
  assert.deepEqual(cmdSets.map((c) => c.input), ['seed', 'simulator']);
  const restoreSets = h.calls.filter((c) => c.args[1] === 'set').slice(TEMP_KEYS.length);
  assert.deepEqual(
    restoreSets.map((c) => [c.args[2], c.input]),
    NEUTRAL_ORDER.map((k) => [k, NEUTRAL_INPUT[k] ?? '']),
    'booleans false, weeks 0, every other key empty',
  );
  assert.equal(h.calls.find((c) => c.args.join(' ').startsWith('variable set DATABASE_URL')).input, 'postgres://app:APPPW@postgres.railway.internal:5432/railway');

  assert.deepEqual(h.fake.calls.slice(0, 2), ['GET https://sim.example.test/healthz', 'GET https://api.example.test/readyz']);
  assert.ok(h.fake.calls.includes('POST https://sim.example.test/control/cars'));
  assert.match(h.logs.at(-1), /^prestage: reserved res-1/);
});

test('review refuses without deploy/review/.env.demo and names the missing file', async () => {
  const h = harness({ responders: reviewResponders(), files: {} });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), (err) => {
    assert.ok(err.message.includes('deploy/review/.env.demo'));
    return true;
  });
  assert.deepEqual(argvs(h), ['railway --version']);
});

test('review refuses and changes nothing when the railway CLI is missing', async () => {
  const h = harness({ responders: [(cmd) => (cmd === 'railway' ? { code: 127, stderr: 'ENOENT' } : null)], files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /Railway CLI is required/);
  assert.deepEqual(argvs(h), ['railway --version']);
});

test('review refuses a file that lacks required keys, naming them', async () => {
  const h = harness({ responders: reviewResponders(), files: { [ENV_PATH]: ENV_DEMO.replace(/^CARD_UID_PEPPER=.*$/m, '') } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /lacks CARD_UID_PEPPER/);
  assert.ok(!argvs(h).some((a) => a.includes(' down ') || a.includes('variable set')));
});

test('review refuses production on the simulator or the api service, before any change', async () => {
  for (const opts of [{ snapshot: { ...SNAPSHOT, APP_ENV: 'production' } }, { apiVars: { APP_ENV: 'production' } }]) {
    const h = harness({ responders: reviewResponders(opts), files: { [ENV_PATH]: ENV_DEMO } });
    await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /must have APP_ENV=development \(it has "production"\)/);
    assert.ok(!argvs(h).some((a) => a.includes(' down ') || a.includes('variable set') || a.startsWith('railway up')));
  }
});

test('review refuses an APP_ENV that is not exactly development (M4)', async () => {
  const h = harness({ responders: reviewResponders({ apiVars: { APP_ENV: 'staging' } }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /api service must have APP_ENV=development/);
  const none = harness({ responders: reviewResponders({ snapshot: { ...SNAPSHOT, APP_ENV: undefined } }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...none.deps }), /simulator service must have APP_ENV=development/);
});

// ---- git guard (I2) ----------------------------------------------------

const noMutation = (h) => !argvs(h).some((a) => / down | variable (set|delete) |^railway up |redeploy/.test(a));

test('review refuses a dirty apps/server tree before any change', async () => {
  const h = harness({ responders: reviewResponders({ dirty: ' M apps/server/cmd/seed/main.go\n' }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /uncommitted changes/);
  assert.ok(noMutation(h));
  assert.ok(argvs(h).includes('git status --porcelain -- apps/server'));
});

test('review refuses a branch other than main, and --allow-branch overrides it', async () => {
  const refused = harness({ responders: reviewResponders({ branch: 'feat/m5-demo-base' }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...refused.deps }), /branch is "feat\/m5-demo-base", not main.*--allow-branch/);
  assert.ok(noMutation(refused));

  const allowed = harness({ responders: reviewResponders({ branch: 'feat/m5-demo-base' }), files: { [ENV_PATH]: ENV_DEMO } });
  await reset({ venue: 'review', env: {}, ...allowed.deps, allowBranch: true });
  assert.ok(allowed.logs.includes('reset: building from abc1234 on branch feat/m5-demo-base'));
});

test('review logs the HEAD sha and branch it builds from', async () => {
  const h = harness({ responders: reviewResponders(), files: { [ENV_PATH]: ENV_DEMO } });
  await reset({ venue: 'review', env: {}, ...h.deps });
  assert.ok(h.logs.includes('reset: building from abc1234 on branch main'));
});

// ---- interruption and recovery (I1) ------------------------------------

test('review refuses a service left in seed mode and prints the exact recovery commands', async () => {
  for (const snapshot of [{ ...SNAPSHOT, CMD: 'seed' }, { ...SNAPSHOT, SEED_DEMO_RESET: 'true' }]) {
    const h = harness({ responders: reviewResponders({ snapshot }), files: { [ENV_PATH]: ENV_DEMO } });
    await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), (err) => {
      // Neutralize, rebuild, then delete, then the writers: the same order as the cleanup.
      const ordered = [
        'railway variable set SEED_DEMO_RESET=false --service simulator --skip-deploys',
        'railway variable set CMD=simulator --service simulator --skip-deploys',
        'railway up apps/server --path-as-root --service simulator --ci',
        'railway variable delete SEED_DEMO_RESET --service simulator',
        'railway redeploy --service api --yes',
        'railway redeploy --service worker --yes',
      ];
      const at = ordered.map((cmd) => err.message.indexOf(cmd));
      assert.ok(at.every((i) => i >= 0), `missing one of ${ordered}`);
      assert.deepEqual([...at].sort((a, b) => a - b), at, 'recovery commands out of order');
      return true;
    });
    assert.ok(noMutation(h));
  }
});

/** A gate that holds the first command matching `match` until released. */
function makeGate(match) {
  let release;
  let reached;
  return {
    match,
    done: false,
    release: new Promise((r) => (release = r)),
    arrived: new Promise((r) => (reached = r)),
    reached: () => reached(),
    open: () => release(),
  };
}
const tick = () => new Promise((r) => setImmediate(r));

test('a signal mid-step only raises a flag: no cleanup starts until the step settles, then cleanup order and exit 130', async () => {
  const gate = makeGate((line) => line === UP('simulator'));
  const h = harness({ responders: reviewResponders(), files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  const before = h.calls.length;
  h.signals.emit('SIGINT');
  h.signals.emit('SIGTERM');
  await tick();
  await tick();
  assert.equal(h.calls.length, before, 'nothing ran while the seed build was in flight');
  assert.equal(h.logs.filter((l) => l.startsWith('interrupt received')).length, 1, 'logged once');
  assert.deepEqual(h.exits, []);

  gate.open();
  const err = await settled;
  assert.match(err.message, /interrupted/);
  const lines = argvs(h);
  const cleanupLines = lines.slice(lines.indexOf(UP('simulator')) + 1);
  // The id is captured right after the accepted upload, and the wait comes before anything else.
  assert.deepEqual(cleanupLines.slice(0, 4), [LATEST, SEED_LOGS, set('SEED_DEMO_RESET'), set('CMD')]);
  const rebuildAt = cleanupLines.indexOf(UP('simulator'));
  assert.ok(!cleanupLines.slice(0, rebuildAt).some(isDeployTrigger), 'no delete or redeploy before the rebuild');
  assert.ok(cleanupLines.indexOf(del('SEED_DEMO_RESET')) > rebuildAt);
  assert.ok(cleanupLines.indexOf('railway redeploy --service api --yes') > rebuildAt);
  assert.ok(cleanupLines.indexOf('railway redeploy --service worker --yes') > rebuildAt);
  assert.deepEqual(h.exits, [130]);
  assert.equal(h.handlers.size, 0);
  assert.equal(h.fake.calls.length, 0, 'no prestage');
});

test('a signal during "set SEED_DEMO_RESET": the delete comes after the set has finished', async () => {
  const gate = makeGate((line) => line === set('SEED_DEMO_RESET'));
  const h = harness({ responders: reviewResponders(), files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  h.signals.emit('SIGTERM');
  await tick();
  assert.equal(argvs(h).at(-1), set('SEED_DEMO_RESET'), 'the set is still the last command');
  gate.open();
  await settled;
  const lines = argvs(h);
  assert.ok(lines.lastIndexOf(del('SEED_DEMO_RESET')) > lines.indexOf(set('SEED_DEMO_RESET')));
  assert.deepEqual(h.exits, [130]);
});

test('a signal during "down worker" does not redeploy worker before the down completes', async () => {
  const gate = makeGate((line) => line === 'railway down --service worker --yes');
  const h = harness({ responders: reviewResponders(), files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  h.signals.emit('SIGINT');
  await tick();
  assert.ok(!argvs(h).some((l) => l.includes('redeploy')));
  gate.open();
  await settled;
  const lines = argvs(h);
  assert.ok(lines.indexOf('railway redeploy --service worker --yes') > lines.indexOf('railway down --service worker --yes'));
  assert.ok(!lines.includes(UP('simulator')), 'no seed build was started');
  assert.deepEqual(h.exits, [130]);
});

test('cleanup waits on the seed deployment id, not "latest", before any delete, rebuild or redeploy', async () => {
  let h;
  let logReads = 0;
  const responders = [
    (cmd, args) => {
      const line = args.join(' ');
      if (line.startsWith('logs dep-seed')) {
        logReads += 1;
        if (logReads === 2) for (let i = 0; i < 3; i += 1) h.signals.emit('SIGINT'); // the operator hammers Ctrl+C
        // Only the Nth poll shows the whole proof set; before that, just the reset line.
        return { stdout: logReads >= 5 ? SEED_OK : '{"msg":"demo reset applied"}' };
      }
      return null;
    },
    ...reviewResponders(),
  ];
  h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /interrupted/);

  const lines = argvs(h);
  const fifthRead = lines.map((l, i) => [l, i]).filter(([l]) => l.startsWith('railway logs dep-seed')).at(4)[1];
  assert.ok(!lines.slice(0, fifthRead).some(isDeployTrigger));
  assert.ok(lines.indexOf(set('SEED_DEMO_RESET'), lines.indexOf(UP('simulator'))) > fifthRead, 'no variable change before the wait ends');
  assert.equal(lines.filter((l) => l === UP('simulator')).length, 2);
  assert.ok(lines.indexOf(del('SEED_DEMO_RESET')) > lines.lastIndexOf(UP('simulator')));
  assert.ok(lines.indexOf('railway redeploy --service api --yes') > lines.lastIndexOf(UP('simulator')));
  assert.ok(!lines.some((l) => l.startsWith('railway logs dep-sim')), 'never waits on the rebuild');
  assert.equal(h.logs.filter((l) => l === 'cleanup in progress, please wait').length, 1);
  assert.equal(h.logs.filter((l) => l.startsWith('interrupt received')).length, 1);
  assert.deepEqual(h.exits, [130]);
});

test('a seed deployment that crashed ends the wait, and the restore goes on', async () => {
  const h = harness({ responders: reviewResponders({ seedLogs: '', deployStatus: 'CRASHED' }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /ended CRASHED/);
  const lines = argvs(h);
  assert.ok(lines.includes('railway redeploy --service api --yes'));
  assert.ok(lines.includes(del('SEED_DEMO_RESET')));
});

test('review refuses when any temporary seed key is left on the simulator; the recovery text deletes every key the reset sets', async () => {
  for (const key of ['MIGRATOR_DATABASE_URL', 'SEED_DEMO_STATES', 'SEED_DEMO_PASSWORD', 'SEED_DEMO_RESET']) {
    const h = harness({ responders: reviewResponders({ snapshot: { ...SNAPSHOT, [key]: 'x' } }), files: { [ENV_PATH]: ENV_DEMO } });
    await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), (err) => {
      assert.ok(err.message.includes(key));
      for (const k of TEMP_SERVICE_KEYS.filter((k) => k !== 'CMD')) {
        assert.ok(err.message.includes(`railway variable delete ${k} --service simulator`), `recovery lacks delete ${k}`);
      }
      return true;
    });
    assert.ok(noMutation(h));
  }
  // Every key the reset really sets comes from the shared constant.
  const h = harness({ responders: reviewResponders(), files: { [ENV_PATH]: ENV_DEMO } });
  await reset({ venue: 'review', env: {}, ...h.deps });
  const setKeys = h.calls.filter((c) => c.args[0] === 'variable' && c.args[1] === 'set').map((c) => c.args[2]);
  for (const k of new Set(setKeys)) assert.ok(TEMP_SERVICE_KEYS.includes(k), `${k} missing from the shared constant`);
});

test('handlers are installed only once the checks passed, and a SIGTERM is handled too', async () => {
  const refused = harness({ responders: reviewResponders({ dirty: ' M x' }), files: { [ENV_PATH]: ENV_DEMO } });
  await reset({ venue: 'review', env: {}, ...refused.deps }).catch(() => {});
  assert.equal(refused.handlers.size, 0);

  let h;
  const responders = reviewResponders({ seedLogs: '', onLogs: () => h.signals.emit('SIGTERM') });
  h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /interrupted/);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.exits, [130]);
});

test('a failure after the down names the redeploy and up commands for api and worker (M2, M3)', async () => {
  const h = harness({ responders: reviewResponders({ failOn: 'up apps/server' }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), (err) => {
    assert.match(err.message, /cleanup problems: rebuild the simulator/);
    assert.ok(err.message.includes('railway redeploy --service api --yes'));
    assert.ok(err.message.includes('railway redeploy --service worker --yes'));
    assert.ok(err.message.includes('railway up apps/server --path-as-root --service <api|worker> --ci'));
    return true;
  });
});

test('review restores the variables and rebuilds when the seed build fails and Railway did not accept it', async () => {
  const h = harness({ responders: reviewResponders({ upFails: [1], seedUpAccepted: false }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /build the seed image failed/);
  const lines = argvs(h);
  assert.ok(!lines.some((l) => l.startsWith('railway logs')), 'the latest deployment is still the baseline: no wait');
  assert.ok(lines.indexOf(del('SEED_DEMO_RESET')) > lines.lastIndexOf(UP('simulator')));
  assert.ok(lines.includes(set('CMD')));
  assert.ok(lines.includes('railway redeploy --service api --yes'));
  assert.ok(lines.includes('railway redeploy --service worker --yes'));
  assert.equal(h.fake.calls.length, 0, 'no prestage');
});

test('a seed that never reports the full proof times out: api and worker stay down and the recovery text is printed', async () => {
  const h = harness({ responders: reviewResponders({ seedLogs: '{"msg":"demo reset applied"}' }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), (err) => {
    assert.match(err.message, /timed out waiting for the seed/);
    assert.ok(err.message.includes('NOT redeployed'));
    assert.ok(err.message.includes('check the seed deployment logs first'));
    assert.ok(err.message.includes('railway redeploy --service api --yes'), 'the recovery text is printed');
    return true;
  });
  const lines = argvs(h);
  assert.ok(!lines.some((l) => l.includes('redeploy')), 'no writer was redeployed');
  assert.ok(!lines.some((l) => l.includes('variable delete')), 'no deploy-triggering change while the seed may run');
  assert.equal(lines.filter((l) => l === UP('simulator')).length, 1, 'no rebuild');
  assert.equal(h.fake.calls.length, 0);
});

test('review fails fast when the seed deployment crashed', async () => {
  const h = harness({ responders: reviewResponders({ seedLogs: '', deployStatus: 'CRASHED' }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /ended CRASHED/);
  assert.ok(argvs(h).includes(del('SEED_DEMO_RESET')));
});

test('review falls back to rebuilding a service whose redeploy fails', async () => {
  const responders = [...reviewResponders(), (cmd, args) => (args[0] === 'redeploy' && args.includes('api') ? { code: 1 } : null)];
  const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
  await reset({ venue: 'review', env: {}, ...h.deps });
  assert.ok(argvs(h).includes(UP('api')));
});

test('no log line, error or argv contains a secret value', async () => {
  const files = { [ENV_PATH]: ENV_DEMO };
  const ok = harness({ responders: reviewResponders(), files });
  await reset({ venue: 'review', env: {}, ...ok.deps });
  const failing = harness({ responders: reviewResponders({ failOn: 'up apps/server', seedLogs: SECRETS.join(' ') }), files });
  let message = '';
  await reset({ venue: 'review', env: {}, ...failing.deps }).catch((e) => (message = e.message));
  const local = harness({ responders: [localSeed()] });
  await reset({ venue: 'local', env: { MYPARK_MIGRATOR_PASSWORD: 'MIGPW' }, ...local.deps });

  for (const h of [ok, failing]) {
    const argvText = argvs(h).join('\n');
    for (const secret of SECRETS) {
      assert.ok(!h.logs.join('\n').includes(secret), `a log line has ${secret}`);
      assert.ok(!argvText.includes(secret), `an argv has ${secret}`);
    }
  }
  for (const secret of SECRETS) assert.ok(!message.includes(secret), `an error has ${secret}`);
  assert.ok(!local.logs.join('\n').includes('MIGPW'));
});

// ---- fix round 4: the restore order and the seed id -------------------

const afterSeedUp = (lines) => lines.slice(lines.indexOf(UP('simulator')) + 1);

test('Ctrl+C kills the seed upload (non-zero exit) after Railway accepted it: cleanup still waits on the new deployment first', async () => {
  const gate = makeGate((line) => line === UP('simulator'));
  const h = harness({ responders: reviewResponders({ upFails: [1] }), files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  h.signals.emit('SIGINT');
  gate.open();
  await settled;
  const rest = afterSeedUp(argvs(h));
  assert.deepEqual(rest.slice(0, 3), [LATEST, SEED_LOGS, set('SEED_DEMO_RESET')], 'look the id up, wait, then neutralize');
  assert.deepEqual(h.exits, [130]);
});

test('the seed id lookup fails right after the upload: cleanup looks it up again before anything else', async () => {
  let latestCalls = 0;
  const responders = [
    (cmd, args) => {
      if (args.join(' ') !== 'deployment list --service simulator --limit 1 --json') return null;
      latestCalls += 1;
      return latestCalls >= 2 && latestCalls <= 4 ? { code: 1, stderr: 'net' } : null; // 3 failed tries after the upload
    },
    ...reviewResponders(),
  ];
  const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /list the simulator deployments failed/);
  const rest = afterSeedUp(argvs(h));
  assert.deepEqual(rest.slice(0, 5), [LATEST, LATEST, LATEST, LATEST, SEED_LOGS]);
  assert.equal(rest[5], set('SEED_DEMO_RESET'));
});

test('the seed id cannot be learnt at all: nothing is touched and api and worker stay down', async () => {
  const responders = [
    (cmd, args) => (args.join(' ') === 'deployment list --service simulator --limit 1 --json' && h.calls.some((c) => c.args[0] === 'up') ? { code: 1 } : null),
    ...reviewResponders(),
  ];
  const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /NOT redeployed/);
  const rest = afterSeedUp(argvs(h));
  assert.ok(rest.every((l) => l === LATEST), `only lookups after the upload, got ${rest}`);
});

test('a rebuild that fails or crashes leaves the temporary keys in place and api and worker down (R1)', async () => {
  const cases = [
    { upFails: [2] },
    { simStatus: 'CRASHED' },
    { simStatus: 'FAILED' },
    { seedLogs: '', deployStatus: 'CRASHED', upFails: [2] },
    { seedLogs: '', deployStatus: 'CRASHED', simStatus: 'FAILED' },
  ];
  for (const opts of cases) {
    const h = harness({ responders: reviewResponders(opts), files: { [ENV_PATH]: ENV_DEMO } });
    await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), (err) => {
      assert.match(err.message, /rebuild the simulator/);
      assert.match(err.message, /api and worker were NOT redeployed: the simulator rebuild did not reach SUCCESS/);
      assert.ok(err.message.includes('railway up apps/server --path-as-root --service simulator --ci'));
      return true;
    });
    const lines = argvs(h);
    const tag = JSON.stringify(opts);
    assert.ok(!lines.some((l) => l.includes('variable delete')), `a delete ran (${tag})`);
    assert.ok(!lines.some((l) => l.includes('redeploy')), `a writer was redeployed (${tag})`);
    assert.ok(!lines.includes(UP('api')) && !lines.includes(UP('worker')), `a writer was rebuilt (${tag})`);
    assert.ok(lines.includes(set('SEED_DEMO_RESET')) && lines.includes(set('CMD')), `not neutralized (${tag})`);
    assert.equal(h.fake.calls.length, 0, `prestage ran (${tag})`);
  }
});

test('an interrupted reset whose rebuild fails logs that api and worker are still down, not that nothing was restored', async () => {
  const gate = makeGate((line) => line === UP('simulator'));
  const h = harness({ responders: reviewResponders({ upFails: [2] }), files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  h.signals.emit('SIGINT');
  gate.open();
  await settled;
  const line = h.logs.find((l) => l.startsWith('reset: interrupted'));
  assert.match(line, /api and worker are still down/);
  assert.ok(!line.includes('nothing was restored'));
  assert.ok(!line.includes('services restored'));
  assert.ok(!argvs(h).some((l) => l.includes('redeploy')));
  assert.deepEqual(h.exits, [130]);
});

test('a crashed seed with a good rebuild restores the writers and reports that the database may be empty', async () => {
  const h = harness({ responders: reviewResponders({ seedLogs: '', deployStatus: 'CRASHED' }), files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), (err) => {
    assert.match(err.message, /the seed deployment ended CRASHED before reporting the reset: the database may be empty; run the reset again/);
    return true;
  });
  const lines = argvs(h);
  assert.ok(lines.includes('railway redeploy --service api --yes'));
  assert.ok(lines.includes('railway redeploy --service worker --yes'));
  assert.equal(h.fake.calls.length, 0, 'no prestage');
});

test('prestage waits until the simulator deployment the deletes started is SUCCESS', async () => {
  let deleted = false;
  let polls = 0;
  const responders = [
    (cmd, args) => {
      const line = args.join(' ');
      if (line.startsWith('variable delete')) deleted = true;
      if (deleted && line === 'deployment list --service simulator --limit 1 --json') {
        polls += 1;
        return { stdout: JSON.stringify([{ id: 'dep-del', status: polls < 3 ? 'BUILDING' : 'SUCCESS' }]) };
      }
      return null;
    },
    ...reviewResponders(),
  ];
  const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
  const seen = [];
  const fetch = async (url, init) => {
    seen.push(polls);
    return h.fake.fetch(url, init);
  };
  await reset({ venue: 'review', env: {}, ...h.deps, fetch });
  assert.equal(polls, 3);
  const lines = argvs(h);
  const lastPoll = lines.lastIndexOf(LATEST);
  assert.ok(lastPoll > lines.lastIndexOf(del('SEED_DEMO_PASSWORD')), 'the wait follows the deletes');
  assert.ok(lines.indexOf('railway redeploy --service api --yes') > lastPoll, 'api waits for SUCCESS');
  assert.ok(lines.indexOf('railway redeploy --service worker --yes') > lastPoll, 'worker waits for SUCCESS');
  assert.ok(seen.length > 0 && seen.every((n) => n === 3), 'no fetch before SUCCESS');

  // A dead deployment after the deletes fails the run before prestage.
  let deadDeleted = false;
  const deadAfterDeletes = (cmd, args) => {
    if (args[1] === 'delete') deadDeleted = true;
    if (!deadDeleted || args.join(' ') !== 'deployment list --service simulator --limit 1 --json') return null;
    return { stdout: JSON.stringify([{ id: 'dep-del', status: 'FAILED' }]) };
  };
  const dead = harness({ responders: [deadAfterDeletes, ...reviewResponders()], files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...dead.deps }), /simulator deployment after the deletes ended FAILED/);
  assert.equal(dead.fake.calls.length, 0, 'no prestage');
});

test('a failed neutralize of SEED_DEMO_RESET or CMD leaves the service armed: no rebuild, delete or redeploy', async () => {
  for (const [key, value] of [['SEED_DEMO_RESET', 'false'], ['CMD', 'simulator']]) {
    const responders = [(cmd, args, opts) => (args[1] === 'set' && args[2] === key && opts?.input === value ? { code: 1 } : null), ...reviewResponders()];
    const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
    await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), /NOT redeployed/);
    const rest = afterSeedUp(argvs(h));
    assert.ok(!rest.includes(UP('simulator')), `${key}: rebuilt`);
    assert.ok(!rest.some(isDeployTrigger), `${key}: a delete or redeploy ran`);
  }
});

test('the cleanup wait retries a failed log read and a non-JSON deployment list', async () => {
  const gate = makeGate((line) => line === UP('simulator'));
  let logReads = 0;
  let byIdReads = 0;
  const responders = [
    (cmd, args) => {
      const line = args.join(' ');
      if (line.startsWith('logs dep-seed')) {
        logReads += 1;
        if (logReads === 1) return { code: 1, stderr: 'net' };
        return { stdout: logReads >= 3 ? SEED_OK : '' };
      }
      if (line.startsWith('deployment list --service simulator --limit 20')) {
        byIdReads += 1;
        if (byIdReads === 1) return { stdout: 'Error: rate limited' };
      }
      return null;
    },
    ...reviewResponders(),
  ];
  const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  h.signals.emit('SIGINT');
  gate.open();
  await settled;
  const lines = argvs(h);
  assert.ok(lines.includes('railway redeploy --service api --yes'), 'the restore finished');
  assert.match(h.logs.find((l) => l.startsWith('reset: interrupted')), /^reset: interrupted; services restored$/);
});

test('three failed log reads in a row end the wait on the no-redeploy branch, and the log says nothing was restored', async () => {
  const gate = makeGate((line) => line === UP('simulator'));
  const responders = [(cmd, args) => (args.join(' ').startsWith('logs dep-seed') ? { code: 1, stderr: 'net' } : null), ...reviewResponders()];
  const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  h.signals.emit('SIGINT');
  gate.open();
  await settled;
  const rest = afterSeedUp(argvs(h));
  assert.deepEqual(rest, [LATEST, SEED_LOGS, SEED_LOGS, SEED_LOGS]);
  const line = h.logs.find((l) => l.startsWith('reset: interrupted'));
  assert.match(line, /nothing was restored/);
  assert.match(line, /api and worker are still down/);
  assert.ok(!line.includes('services restored'));
});

test('an interrupted seed that times out logs that nothing was restored', async () => {
  const gate = makeGate((line) => line === UP('simulator'));
  const h = harness({ responders: reviewResponders({ seedLogs: '{"msg":"demo reset applied"}' }), files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  h.signals.emit('SIGINT');
  gate.open();
  await settled;
  const line = h.logs.find((l) => l.startsWith('reset: interrupted'));
  assert.match(line, /timed out waiting for the seed/);
  assert.match(line, /nothing was restored/);
  assert.ok(!afterSeedUp(argvs(h)).some((l) => l.includes('variable') || isDeployTrigger(l)));
});

test('a signal during the baseline lookup stops before the seed upload', async () => {
  const gate = makeGate((line) => line === LATEST);
  const h = harness({ responders: reviewResponders(), files: { [ENV_PATH]: ENV_DEMO }, gate });
  const settled = reset({ venue: 'review', env: {}, ...h.deps }).then(() => 'ok', (e) => e);
  await gate.arrived;
  h.signals.emit('SIGINT');
  gate.open();
  await settled;
  const lines = argvs(h);
  assert.ok(!lines.includes(UP('simulator')), 'the seed was uploaded after the interrupt');
  assert.ok(lines.indexOf(set('CMD'), lines.indexOf(LATEST)) > 0, 'CMD neutralized');
  assert.ok(lines.includes(del('SEED_DEMO_RESET')));
  assert.ok(lines.includes('railway redeploy --service api --yes'));
  assert.ok(lines.includes('railway redeploy --service worker --yes'));
  assert.deepEqual(h.exits, [130]);
});

test('Railway refusing an empty value is not a problem when the key is deleted after the rebuild', async () => {
  const responders = [(cmd, args, opts) => (args[1] === 'set' && opts?.input === '' ? { code: 1, stderr: 'empty' } : null), ...reviewResponders()];
  const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
  await reset({ venue: 'review', env: {}, ...h.deps });
  assert.match(h.logs.at(-1), /^prestage: reserved res-1/);
  assert.ok(argvs(h).includes(del('MIGRATOR_DATABASE_URL')));

  // The same refusal is reported when the delete cannot run (failed rebuild).
  const failed = harness({ responders: [responders[0], ...reviewResponders({ upFails: [2] })], files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...failed.deps }), /neutralize MIGRATOR_DATABASE_URL/);
});

test('an accepted seed upload whose id lookup still shows the baseline: api and worker stay down and nothing is touched', async () => {
  // `up` exits 0, but `deployment list --limit 1` lags and keeps answering dep-old.
  const responders = [
    (cmd, args) => (args.join(' ') === 'deployment list --service simulator --limit 1 --json' ? { stdout: JSON.stringify([{ id: 'dep-old', status: 'SUCCESS' }]) } : null),
    ...reviewResponders(),
  ];
  const h = harness({ responders, files: { [ENV_PATH]: ENV_DEMO } });
  await assert.rejects(reset({ venue: 'review', env: {}, ...h.deps }), (err) => {
    assert.match(err.message, /seed upload was accepted but its deployment could not be identified/);
    assert.match(err.message, /dashboard/);
    assert.match(err.message, /NOT redeployed/);
    assert.ok(err.message.includes('railway redeploy --service api --yes'), 'the recovery text is printed');
    return true;
  });
  const rest = afterSeedUp(argvs(h));
  assert.ok(rest.every((l) => l === LATEST), `only lookups after the accepted upload, got ${rest}`);
});

test('parseEnvFile skips comments and strips quotes', () => {
  assert.deepEqual(parseEnvFile('# c\n\nA=1\nB="two words"\nC=x=y\r\n'), { A: '1', B: 'two words', C: 'x=y' });
});
