'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const memory = require('./memory');
const worker = require('./worker');
const engine = require('./engine');
const journal = require('./journal');
const { project } = require('./snapshot');

const GB = memory.GB;

test('what the machine can give is read the way the system counts it, not only free pages', () => {
  const vm = ['Mach Virtual Memory Statistics: (page size of 16384 bytes)', 'Pages free:                                    15491.', 'Pages active:                                 378208.', 'Pages inactive:                               370000.', 'Pages speculative:                              4509.', 'Pages purgeable:                               10000.'].join('\n');
  assert.equal(memory.fromVmStat(vm), (15491 + 370000 + 4509 + 10000) * 16384);
  assert.equal(memory.fromVmStat('nothing here'), null);
  assert.equal(memory.fromMeminfo('MemTotal:       16000000 kB\nMemFree:          500000 kB\nMemAvailable:    6000000 kB\n'), 6000000 * 1024);
  assert.equal(memory.fromMeminfo(''), null);
  assert.ok(memory.available() > 0);
});

test('a check needs more room than an agent, never more than a share of a small machine, and the wait can be turned off', () => {
  assert.equal(memory.needed('check', { total: 16 * GB }), 3 * GB);
  assert.equal(memory.needed('agent', { total: 16 * GB }), 1.5 * GB);
  assert.equal(memory.needed('check', { total: 8 * GB }), 2 * GB, 'a quarter of an 8 GB machine');
  assert.equal(memory.needed('check', { total: 16 * GB, cfg: { minFreeGb: 5 } }), 4 * GB, 'still bounded by the share');
  assert.equal(memory.needed('check', { total: 16 * GB, cfg: { minFreeGb: 0 } }), 0);
  assert.equal(memory.needed('check', { total: 16 * GB, env: { PRAVEX_MIN_FREE_GB: '0' } }), 0);
  assert.equal(memory.needed('check', { total: 16 * GB, env: { PRAVEX_MIN_FREE_GB: '2' } }), 2 * GB);
});

test('agents that write may not start browsers, servers, full builds or containers; readers are not given the list', () => {
  const deny = (role) => {
    const a = worker.argsFor({ role, prompt: 'x', schema: {}, maxUsd: 1 });
    const from = a.indexOf('--disallowedTools');
    return a.slice(from + 1, a.indexOf('--allowedTools'));
  };
  for (const role of ['tester', 'builder']) for (const rule of ['Bash(*playwright test*)', 'Bash(*next dev*)', 'Bash(*docker compose*)', 'Bash(*next build*)']) assert.ok(deny(role).includes(rule), `${role} ${rule}`);
  assert.ok(!deny('reviewer').includes('Bash(*playwright test*)'));
});

// --- the run waits for room ----------------------------------------------------------------------------------------

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pravex-mem-'));
const sh = (cwd, ...a) => spawnSync(a[0], a.slice(1), { cwd, encoding: 'utf8' });
function repository() {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module","scripts":{"test":"node --test"}}');
  fs.writeFileSync(path.join(dir, 'sum.test.js'), "import t from 'node:test'; t('adds', () => {});\n");
  sh(dir, 'git', 'init', '-q', '-b', 'main');
  sh(dir, 'git', 'add', '-A');
  sh(dir, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t.t', 'commit', '-qm', 'init');
  return dir;
}
const ANALYSIS = { build: { ok: true, why: 'here' }, verify: { ok: true, why: 'tests' }, summary: 'It multiplies.', criteria: [{ id: 'AC-1', text: 'mul(2,3) is 6' }], decisions: [], missing: [], alternative: '' };
const TASK = { id: 'T1', title: 'Multiply', criteria: ['AC-1'], dependsOn: [], files: ['mul.js'], tests: ['mul.test.js'], risk: 'low', notes: '' };
const MUL_TEST = "import t from 'node:test'; import a from 'node:assert'; t('AC-1 multiplies', async () => { const { mul } = await import('./mul.js'); a.equal(mul(2, 3), 6); });\n";
const ok = (value) => ({ ok: true, value, usd: 0.1, ms: 5, turns: 1, denied: [] });
const agents = () => async (job) =>
  ({
    analyst: () => ok(ANALYSIS),
    planner: () => ok({ tasks: [TASK] }),
    tester: () => (fs.writeFileSync(path.join(job.cwd, 'mul.test.js'), MUL_TEST), ok({ status: 'DONE', files: ['mul.test.js'], command: 'node --test mul.test.js', covers: [{ criterion: 'AC-1', test: 'multiplies' }], note: '' })),
    builder: () => (fs.writeFileSync(path.join(job.cwd, 'mul.js'), 'export const mul = (a, b) => a * b;\n'), ok({ status: 'DONE', summary: '', gaps: [], needs: [] })),
    reviewer: () => ok({ verdict: 'APPROVED', fixes: [], gaps: [], notes: [] }),
  })[job.role]();

test('short of memory, the run waits before a check and goes on by itself when there is room', async () => {
  const { dir } = engine.create({ repoDir: repository(), text: 'Add a function that multiplies', root: tmp(), cfg: { checks: ['npm test'] } });
  let reads = 0;
  // Low for the first reads, then room: like a person closing apps while it waits.
  const mem = { needed: (k, o) => memory.needed(k, { ...o, env: {} }), available: () => (++reads <= 3 ? 0.5 * GB : 12 * GB) };
  const r = await engine.drive(dir, { ask: agents(), keepAwake: false, sleep: async () => {}, memory: mem });
  assert.equal(r.status, 'done');
  const ev = journal.read(dir);
  const waits = ev.filter((e) => e.type === 'run.waiting');
  assert.equal(waits.length, 1, 'said once, not at every look');
  assert.equal(waits[0].why, 'low-memory');
  assert.equal(waits[0].freeGb, 0.5);
  assert.ok(ev.some((e) => e.type === 'run.waited'));
  assert.ok(reads > 3);
});

test('while it waits for memory Pravex shows it waiting, and it can be stopped there', async () => {
  const { dir } = engine.create({ repoDir: repository(), text: 'Add a function that multiplies', root: tmp(), cfg: { checks: ['npm test'] } });
  let seen = null;
  const mem = { needed: (k, o) => memory.needed(k, { ...o, env: {} }), available: () => 0.2 * GB };
  const sleep = async () => {
    if (!seen) {
      seen = project(journal.read(dir)).snapshot.process.waiting;
      fs.writeFileSync(path.join(dir, 'STOP'), '');
    }
    await new Promise((res) => setTimeout(res, 1100));
  };
  const r = await engine.drive(dir, { ask: agents(), keepAwake: false, sleep, memory: mem });
  assert.deepEqual(seen, { why: 'low-memory', until: null });
  assert.equal(r.status, 'paused');
  assert.equal(r.state.paused, 'stopped');
});
