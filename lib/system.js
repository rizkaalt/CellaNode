'use strict';
// Aksi sistem ringan: wake lock Termux (cegah Android mematikan Termux saat layar mati).
const express = require('express');
const { execFile } = require('child_process');

let wakeLock = false; // status menurut server ini (Termux tidak menyediakan cara membaca statusnya)

function run(cmd) {
  return new Promise((resolve, reject) => {
    execFile(cmd, [], { timeout: 5000 }, (err) => {
      if (err) {
        if (err.code === 'ENOENT') return reject(Object.assign(new Error(`${cmd} tidak ditemukan (hanya ada di Termux)`), { status: 501 }));
        return reject(new Error(`${cmd} gagal: ${err.message}`));
      }
      resolve();
    });
  });
}

const router = express.Router();

router.get('/wakelock', (req, res) => res.json({ ok: true, on: wakeLock }));

router.post('/wakelock', async (req, res) => {
  try {
    const want = !!(req.body || {}).on;
    await run(want ? 'termux-wake-lock' : 'termux-wake-unlock');
    wakeLock = want;
    res.json({ ok: true, on: wakeLock });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

module.exports = router;
