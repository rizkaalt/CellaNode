'use strict';
// Log server panel (data/logs/access.log): lihat isi terakhir + bersihkan.
// Log proses PM2 ada di lib/pm2.js (/api/pm2/logs-all).
const fs = require('fs');
const fsp = fs.promises;
const express = require('express');

const MAX_LINES = 1000;
const DEFAULT_LINES = 300;
const MAX_READ = 512 * 1024; // baca maksimal 512KB terakhir

async function tail(file, lines) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat();
    const len = Math.min(size, MAX_READ);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    let arr = buf.toString('utf8').split('\n');
    if (size > len) arr = arr.slice(1); // baris pertama bisa terpotong
    if (arr.length && arr[arr.length - 1] === '') arr.pop();
    return { text: arr.slice(-lines).join('\n').trim(), size };
  } catch (e) {
    return { text: '', size: 0 };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function createLogsRouter(accessLog) {
  const router = express.Router();

  router.get('/server', async (req, res) => {
    const n = Math.max(1, Math.min(MAX_LINES, Number(req.query.lines) || DEFAULT_LINES));
    const { text, size } = await tail(accessLog, n);
    res.json({ ok: true, text, size });
  });

  router.post('/server/clear', async (req, res) => {
    try {
      await fsp.truncate(accessLog, 0).catch((e) => { if (e.code !== 'ENOENT') throw e; });
      await fsp.unlink(accessLog + '.1').catch(() => {});
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Gagal membersihkan log: ' + e.message });
    }
  });

  return router;
}

module.exports = { createLogsRouter };
