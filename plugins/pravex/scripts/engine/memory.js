'use strict';
/**
 * How much memory this machine can give right now, so a run never fills it. End-to-end checks start a web server, an API
 * and a browser at once (several GB); started on a machine already short of memory, they choke it and everything on it.
 * The run waits for room instead, between steps, and goes on by itself when there is.
 */
const os = require('os');
const fs = require('fs');
const { spawnSync } = require('child_process');

const GB = 1024 ** 3;

/** macOS `vm_stat`: what the system can hand out without swapping — free, inactive, speculative and purgeable pages. */
function fromVmStat(text) {
  const page = Number((String(text).match(/page size of (\d+) bytes/) || [])[1]) || 4096;
  const pages = (name) => Number((String(text).match(new RegExp(`${name}:\\s+(\\d+)`)) || [])[1]) || 0;
  const n = pages('Pages free') + pages('Pages inactive') + pages('Pages speculative') + pages('Pages purgeable');
  return n ? n * page : null;
}

/** Linux `/proc/meminfo`: the kernel's own estimate, `MemAvailable`. */
function fromMeminfo(text) {
  const kb = Number((String(text).match(/MemAvailable:\s+(\d+)\s*kB/) || [])[1]);
  return kb ? kb * 1024 : null;
}

/** Bytes this machine can give now. `os.freemem()` alone counts reclaimable cache as used on macOS, so it says too little. */
function available() {
  try {
    if (process.platform === 'darwin') {
      const r = spawnSync('vm_stat', [], { encoding: 'utf8', timeout: 5000 });
      const v = r.status === 0 ? fromVmStat(r.stdout) : null;
      if (v) return v;
    } else if (process.platform === 'linux') {
      const v = fromMeminfo(fs.readFileSync('/proc/meminfo', 'utf8'));
      if (v) return v;
    }
  } catch {
    /* fall back */
  }
  return os.freemem();
}

/**
 * What a step needs free before it starts: a check (it may start servers and a browser) or an agent (Claude Code, and the
 * commands it runs). Bounded by a share of the machine, so a small one is not asked for more than it could ever have.
 * `cfg.minFreeGb` (or `PRAVEX_MIN_FREE_GB` on the machine) changes the check's figure; 0 turns the wait off.
 */
function needed(kind, { total = os.totalmem(), cfg = {}, env = process.env } = {}) {
  const set = cfg.minFreeGb !== undefined ? cfg.minFreeGb : env.PRAVEX_MIN_FREE_GB;
  const check = set === undefined || set === '' ? 3 : Number(set);
  if (!(check > 0)) return 0;
  const gb = kind === 'check' ? check : Math.min(check, 1.5);
  return Math.min(gb * GB, total * (kind === 'check' ? 0.25 : 0.12));
}

const toGb = (b) => Math.round((b / GB) * 10) / 10;

module.exports = { available, needed, fromVmStat, fromMeminfo, toGb, GB };
