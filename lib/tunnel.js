'use strict';
// Tunnel publik gratis lewat Cloudflare "Try Cloudflare" (quick tunnel).
// Tidak perlu akun / domain. Dapat alamat acak https://xxxx.trycloudflare.com tiap dijalankan.
// Butuh: pkg install cloudflared
const express = require('express');
const os = require('os');
const { spawn } = require('child_process');
const { childEnv, which } = require('./env');

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const MAX_LOG = 60;

function lanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) if (n.family === 'IPv4' && !n.internal) return n.address;
  }
  return 'localhost';
}

function createTunnel(io, port) {
  let proc = null;
  let state = 'off';       // off | starting | on | error
  let url = null;
  let error = null;
  const logs = [];

  const pushLog = (s) => {
    String(s).split('\n').map((l) => l.trim()).filter(Boolean).forEach((l) => {
      logs.push(l);
      if (logs.length > MAX_LOG) logs.shift();
    });
  };

  function status() {
    return {
      ok: true,
      state,
      running: state === 'on',
      starting: state === 'starting',
      url,
      localUrl: `http://${lanIp()}:${port}`,
      installed: !!which('cloudflared'),
      error,
    };
  }
  const broadcast = () => { try { io.emit('tunnel:status', status()); } catch (e) { /* io belum siap */ } };

  function start() {
    if (proc) return status();
    const bin = which('cloudflared');
    if (!bin) {
      state = 'error';
      error = 'cloudflared belum terpasang. Jalankan: pkg install cloudflared';
      broadcast();
      return status();
    }
    state = 'starting'; url = null; error = null; logs.length = 0;
    const extra = (process.env.TUNNEL_ARGS || '').split(/\s+/).filter(Boolean);
    const args = ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`, ...extra];
    const child = spawn(bin, args, { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    proc = child;

    const onData = (d) => {
      const text = String(d);
      pushLog(text);
      if (!url) {
        const m = text.match(URL_RE);
        if (m) { url = m[0]; state = 'on'; broadcast(); }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => {
      proc = null; state = 'error'; url = null; error = 'Gagal menjalankan cloudflared: ' + e.message;
      broadcast();
    });
    child.on('close', (code) => {
      const wasStopped = state === 'off';
      proc = null; url = null;
      if (!wasStopped) {
        state = 'error';
        error = `cloudflared berhenti (kode ${code}). ${logs.slice(-2).join(' ')}`.trim().slice(0, 300);
      }
      broadcast();
    });
    broadcast();
    return status();
  }

  function stop() {
    if (!proc) { state = 'off'; url = null; return status(); }
    state = 'off'; url = null; error = null;
    try { proc.kill('SIGTERM'); } catch (e) { /* sudah mati */ }
    const p = proc;
    setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) { /* sudah mati */ } }, 2000).unref();
    broadcast();
    return status();
  }

  const router = express.Router();
  router.get('/', (req, res) => res.json(status()));
  router.post('/start', (req, res) => {
    const s = start();
    res.status(s.state === 'error' ? 500 : 200).json({ ...s, ok: s.state !== 'error' });
  });
  router.post('/stop', (req, res) => res.json(stop()));
  router.get('/logs', (req, res) => res.json({ ok: true, lines: logs.slice() }));

  // Aktif otomatis kalau TUNNEL_AUTOSTART=1
  const autostart = () => { if (String(process.env.TUNNEL_AUTOSTART || '0') === '1') start(); };

  return { router, status, start, stop, autostart, shutdown: stop, getLogs: () => logs.slice() };
}

module.exports = { createTunnel };
