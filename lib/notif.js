'use strict';
// Poll termux-notification-list, dedup, serve via API, and append to file for telegram bot
const express = require('express');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { childEnv, which } = require('./env');

const POLL_MS = 3000;
const MAX_KEEP = 200;

// Path ke antrean file yang dibaca oleh bot telegram
const QUEUE_FILE = path.join(__dirname, '..', 'data', 'notif-queue.jsonl');

const buffer = [];        
const seenKeys = new Set();
let pollTimer = null;

function runTermuxApi(args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const bin = which('termux-notification-list');
    if (!bin) {
      return reject(new Error('termux-notification-list tidak ditemukan. Install: pkg install termux-api (dan app Termux:API dari F-Droid)'));
    }
    execFile(bin, args, { timeout, maxBuffer: 4 * 1024 * 1024, env: childEnv() }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim().slice(0, 200)));
      resolve(String(stdout));
    });
  });
}

function parseNotif(n) {
  let when = n.when || n.postTime || Date.now();
  
  // FIX: Pastikan 'when' selalu berupa Number (memperbaiki bug NaNd di UI)
  if (typeof when === 'string') {
    const parsed = new Date(when).getTime();
    if (!isNaN(parsed)) when = parsed;
    else if (!isNaN(Number(when))) when = Number(when);
    else when = Date.now();
  }

  return {
    key: n.key || '',
    pkg: n.packageName || '',
    app: (n.appName || n.packageName || '').split('.').pop(),
    title: n.title || '',
    content: n.content || '',
    when: when,
    id: n.id || 0,
  };
}

async function poll() {
  try {
    const out = await runTermuxApi([]);
    let list;
    try {
      list = JSON.parse(out || '[]');
    } catch (e) {
      console.error('[notif] JSON parse error:', e.message);
      return;
    }
    if (!Array.isArray(list)) return;

    let added = 0;
    const newNotifs = [];
    
    list.forEach((raw) => {
      const n = parseNotif(raw);
      if (!n.key || seenKeys.has(n.key)) return;
      seenKeys.add(n.key);
      buffer.unshift(n);
      newNotifs.push(n);
      added++;
    });

    while (buffer.length > MAX_KEEP) {
      const dropped = buffer.pop();
      seenKeys.delete(dropped.key);
    }

    if (newNotifs.length) {
      // FIX: Tulis notifikasi baru ke file antrean agar dibaca oleh Bot Telegram
      try {
        const dir = path.dirname(QUEUE_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const lines = newNotifs.map(n => JSON.stringify(n)).join('\n') + '\n';
        fs.appendFileSync(QUEUE_FILE, lines);
      } catch (err) {
        console.error('[notif] write queue error:', err.message);
      }
      
      console.log(`[notif] +${added} new notif, total ${buffer.length}`);
    }
  } catch (e) {
    console.error('[notif] poll error:', e.message);
  }
}

function start() {
  if (pollTimer) return;
  poll();
  pollTimer = setInterval(poll, POLL_MS);
  console.log(`[notif] polling every ${POLL_MS}ms`);
}

const router = express.Router();

router.get('/list', (req, res) => {
  const since = Number(req.query.since) || 0;
  const items = since ? buffer.filter((n) => n.when > since) : buffer;
  res.json({ ok: true, notifications: items });
});

router.post('/clear', (req, res) => {
  buffer.length = 0;
  seenKeys.clear();
  res.json({ ok: true });
});

router.post('/dismiss', (req, res) => {
  const key = String((req.body || {}).key || '');
  const i = buffer.findIndex((n) => n.key === key);
  if (i !== -1) {
    buffer.splice(i, 1);
    seenKeys.delete(key);
  }
  res.json({ ok: true });
});

module.exports = { router, start };