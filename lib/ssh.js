'use strict';
// OpenSSH (sshd Termux) selalu nyala: status, start, restart + watchdog yang
// menyalakan ulang sshd otomatis kalau port-nya mati.
const fs = require('fs');
const os = require('os');
const net = require('net');
const express = require('express');
const { execFile } = require('child_process');
const { HOME, PREFIX, childEnv } = require('./env');

const PORT = Number(process.env.SSH_PORT) || 8022;          // default sshd Termux
const AUTOSTART = String(process.env.SSH_AUTOSTART || '1') !== '0';
const PUBLIC_CMD = (process.env.SSH_PUBLIC || '').trim();   // opsional, mis. "ssh user@vps.example.com -p 2222"
const WATCH_MS = 30 * 1000;

const ENV = childEnv();

function sshdBin() {
  const p = `${PREFIX}/bin/sshd`;
  return fs.existsSync(p) ? p : 'sshd';
}

// User Termux = pemilik folder HOME (u0_aNNN, uid 10000+NNN). Bisa diganti lewat SSH_USER.
// Catatan: sshd Termux hanya menerima login dengan public key (atau password lewat `passwd`).
function sshUser() {
  if (process.env.SSH_USER) return process.env.SSH_USER;
  try {
    const uid = fs.statSync(HOME).uid;
    if (uid >= 10000) return 'u0_a' + (uid - 10000);
  } catch (e) { /* abaikan */ }
  return 'u0_a0';
}

function lanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name]) if (n.family === 'IPv4' && !n.internal) return n.address;
  }
  return 'localhost';
}

function portOpen(port, timeout = 900) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    let done = false;
    const end = (v) => { if (done) return; done = true; s.destroy(); resolve(v); };
    s.setTimeout(timeout, () => end(false));
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  });
}

function run(cmd, args, timeout = 10000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: ENV, timeout }, (err, stdout, stderr) => {
      resolve({ err, out: String(stdout || '') + String(stderr || '') });
    });
  });
}

function hasHostKeys() {
  try {
    return fs.readdirSync(`${PREFIX}/etc/ssh`).some((f) => /^ssh_host_.*_key$/.test(f));
  } catch (e) { return false; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start() {
  if (await portOpen(PORT)) return { ok: true, message: 'SSH sudah berjalan' };
  if (!hasHostKeys()) await run(`${PREFIX}/bin/ssh-keygen`, ['-A']);
  const r = await run(sshdBin(), ['-p', String(PORT)]);
  for (let i = 0; i < 6; i++) {
    await sleep(500);
    if (await portOpen(PORT)) return { ok: true, message: 'SSH berjalan di port ' + PORT };
  }
  const detail = r.err ? (r.out.trim().split('\n').slice(-2).join(' ') || r.err.message) : 'port tidak terbuka';
  return { ok: false, message: 'Gagal menyalakan SSH: ' + detail.slice(0, 200) };
}

async function stopProc() {
  // pid file bawaan sshd Termux, fallback pkill
  let killed = false;
  try {
    const pid = Number(fs.readFileSync(`${PREFIX}/var/run/sshd.pid`, 'utf8').trim());
    if (pid > 1) { process.kill(pid, 'SIGTERM'); killed = true; }
  } catch (e) { /* tidak ada pid file */ }
  if (!killed) await run('pkill', ['-x', 'sshd']);
  for (let i = 0; i < 6; i++) {
    await sleep(400);
    if (!(await portOpen(PORT))) return;
  }
}

async function restart() {
  await stopProc();
  return start();
}

async function info() {
  const running = await portOpen(PORT);
  const user = sshUser();
  const host = lanIp();
  return {
    ok: true,
    running,
    port: PORT,
    user,
    host,
    autostart: AUTOSTART,
    localCmd: `ssh ${user}@${host} -p ${PORT}`,
    publicCmd: PUBLIC_CMD || null,
  };
}

// Watchdog: kalau port SSH mati, nyalakan lagi. Setelah gagal berulang, jeda diperpanjang
// supaya tidak membanjiri log.
let timer = null;
function startWatchdog(log = console.log) {
  if (!AUTOSTART || timer) return;
  let fails = 0;
  let skip = 0;
  const tick = async () => {
    if (skip > 0) { skip--; return; }
    try {
      if (await portOpen(PORT)) { fails = 0; return; }
      const r = await start();
      if (r.ok) { log(`SSH dinyalakan otomatis (port ${PORT})`); fails = 0; return; }
      fails++;
      if (fails <= 3) log(`SSH auto-start gagal (${fails}x): ${r.message}`);
      if (fails >= 3) skip = 9; // ~5 menit
    } catch (e) { /* tick berikutnya */ }
  };
  setTimeout(tick, 3000);
  timer = setInterval(tick, WATCH_MS);
  timer.unref();
}

const router = express.Router();
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(500).json({ ok: false, error: e.message }));

router.get('/', wrap(async (req, res) => res.json(await info())));
router.post('/start', wrap(async (req, res) => {
  const r = await start();
  res.status(r.ok ? 200 : 500).json({ ...(await info()), ok: r.ok, message: r.message, error: r.ok ? undefined : r.message });
}));
router.post('/restart', wrap(async (req, res) => {
  const r = await restart();
  res.status(r.ok ? 200 : 500).json({ ...(await info()), ok: r.ok, message: r.message, error: r.ok ? undefined : r.message });
}));

module.exports = { router, startWatchdog };
