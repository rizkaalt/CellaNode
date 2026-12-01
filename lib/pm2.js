'use strict';
// PM2 manager (tanpa root). Memanggil `node <pm2.js> ...` langsung supaya shebang
// `#!/usr/bin/env node` tidak jadi masalah di Android.
const fs = require('fs');
const path = require('path');
const fsp = fs.promises;
const express = require('express');
const { execFile } = require('child_process');
const { HOME, BIN, PREFIX, childEnv, which } = require('./env');

const ACTIONS = new Set(['start', 'stop', 'restart', 'delete', 'flush']);
const LOG_LINES = 200;
const PM2_HOME = process.env.PM2_HOME || path.join(HOME, '.pm2');

// Cari file JS milik pm2: ikuti symlink dari `pm2` di PATH, atau lokasi npm global Termux.
function findPm2Js() {
  const cands = [];
  const bin = which('pm2');
  if (bin) { try { cands.push(fs.realpathSync(bin)); } catch (e) { /* abaikan */ } }
  cands.push(path.join(PREFIX, 'lib', 'node_modules', 'pm2', 'bin', 'pm2'));
  return cands.find((p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }) || null;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((e) => {
    const status = e instanceof HttpError ? e.status : 500;
    res.status(status).json({ ok: false, error: e.message || 'Kesalahan server' });
  });
};

function daemonAlive() {
  try {
    const raw = fs.readFileSync(path.join(PM2_HOME, 'pm2.pid'), 'utf8').trim();
    if (!/^\d+$/.test(raw)) return false;
    process.kill(Number(raw), 0);
    return true;
  } catch (e) {
    return false;
  }
}

function runPm2(args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const js = findPm2Js();
    if (!js) return reject(new HttpError(501, 'pm2 belum terpasang. Jalankan: npm install -g pm2'));
    const env = childEnv({ NO_COLOR: '1', FORCE_COLOR: '0', PM2_HOME });
    execFile(process.execPath, [js, ...args], { timeout, maxBuffer: 20 * 1024 * 1024, env }, (err, stdout, stderr) => {
      if (err) {
        const msg = (String(stderr) || String(stdout) || err.message).trim().split('\n').slice(-3).join(' ');
        return reject(new HttpError(500, msg.slice(0, 400) || 'pm2 gagal dijalankan'));
      }
      resolve(String(stdout));
    });
  });
}

async function jlist() {
  if (!daemonAlive()) return [];
  const out = await runPm2(['jlist']);
  const lines = out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('[') && l.endsWith(']'));
  if (!lines.length) return [];
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch (e) {
    throw new HttpError(500, 'Output pm2 tidak bisa dibaca');
  }
}

function mapProc(p) {
  const env = p.pm2_env || {};
  const online = env.status === 'online';
  return {
    id: p.pm_id,
    name: p.name,
    pid: p.pid || null,
    status: env.status || 'unknown',
    cpu: p.monit ? p.monit.cpu : 0,
    memory: p.monit ? p.monit.memory : 0,
    uptime: online && env.pm_uptime ? Math.max(0, Date.now() - env.pm_uptime) : 0,
    restarts: env.restart_time || 0,
  };
}

async function tailFile(file, lines) {
  if (!file) return '';
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat();
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    let arr = buf.toString('utf8').split('\n');
    if (size > len) arr = arr.slice(1);
    return arr.slice(-lines).join('\n').trim();
  } catch (e) {
    return '';
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function parseId(v) {
  const s = String(v);
  if (!/^\d{1,6}$/.test(s)) throw new HttpError(400, 'ID proses tidak valid');
  return s;
}

const router = express.Router();

router.get('/list', wrap(async (req, res) => {
  const list = await jlist();
  res.json({ ok: true, home: PM2_HOME, daemon: daemonAlive(), installed: !!findPm2Js(), processes: list.map(mapProc) });
}));

router.post('/action', wrap(async (req, res) => {
  const { id, action } = req.body || {};
  if (!ACTIONS.has(action)) throw new HttpError(400, 'Aksi tidak valid');
  const pmId = parseId(id);
  if (!daemonAlive()) throw new HttpError(409, 'Daemon PM2 tidak aktif');
  await runPm2([action, pmId]);
  res.json({ ok: true });
}));

router.get('/logs', wrap(async (req, res) => {
  const pmId = parseId(req.query.id);
  const list = await jlist();
  const proc = list.find((p) => String(p.pm_id) === pmId);
  if (!proc) throw new HttpError(404, 'Proses tidak ditemukan');
  const env = proc.pm2_env || {};
  const [out, err] = await Promise.all([
    tailFile(env.pm_out_log_path, LOG_LINES),
    tailFile(env.pm_err_log_path, LOG_LINES),
  ]);
  res.json({ ok: true, name: proc.name, out, err });
}));

// Log semua proses (atau satu proses lewat ?id=) sekaligus untuk tab Logs.
router.get('/logs-all', wrap(async (req, res) => {
  const lines = Math.max(10, Math.min(500, Number(req.query.lines) || 100));
  const only = req.query.id !== undefined && req.query.id !== '' ? parseId(req.query.id) : null;
  const list = await jlist();
  const picked = only === null ? list : list.filter((p) => String(p.pm_id) === only);
  if (only !== null && !picked.length) throw new HttpError(404, 'Proses tidak ditemukan');
  const processes = await Promise.all(picked.map(async (p) => {
    const env = p.pm2_env || {};
    const [out, err] = await Promise.all([
      tailFile(env.pm_out_log_path, lines),
      tailFile(env.pm_err_log_path, lines),
    ]);
    return { id: p.pm_id, name: p.name, status: env.status || 'unknown', out, err };
  }));
  res.json({ ok: true, processes });
}));

// Bersihkan semua log PM2 (pm2 flush)
router.post('/flush', wrap(async (req, res) => {
  if (!daemonAlive()) throw new HttpError(409, 'Daemon PM2 tidak aktif');
  await runPm2(['flush']);
  res.json({ ok: true });
}));

// Dipakai apps.js (installer): jalankan script sebagai proses PM2.
router.startScript = async function startScript(name, script) {
  try { await runPm2(['delete', name]); } catch (e) { /* belum ada */ }
  await runPm2(['start', script, '--name', name, '--interpreter', path.join(BIN, 'bash')]);
  try { await runPm2(['save', '--force']); } catch (e) { /* opsional */ }
  return 'pm2';
};
router.home = PM2_HOME;
module.exports = router;
