'use strict';
// Path & environment Termux tanpa hardcode. Semua modul lain memakai file ini,
// jadi Cella jalan di Termux manapun (Android 8+), tanpa root.
const os = require('os');
const fs = require('fs');
const path = require('path');

const HOME = process.env.HOME || os.homedir();
const PREFIX = process.env.PREFIX || '/data/data/com.termux/files/usr';
const BIN = path.join(PREFIX, 'bin');

// Folder penyimpanan umum. ~/storage/shared ada setelah `termux-setup-storage`.
function sharedStorage() {
  const cands = [path.join(HOME, 'storage', 'shared'), '/sdcard', '/storage/emulated/0'];
  return cands.find((p) => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }) || null;
}

// Env untuk proses anak: pastikan perintah Termux (termux-api, pm2, ssh...) selalu ketemu.
function childEnv(extra) {
  return {
    ...process.env,
    HOME,
    PREFIX,
    TMPDIR: process.env.TMPDIR || path.join(PREFIX, 'tmp'),
    PATH: [BIN, process.env.PATH || '', '/system/bin'].filter(Boolean).join(':'),
    ...(extra || {}),
  };
}

// Cari perintah: di Termux bin dulu, lalu PATH.
function which(cmd) {
  const p = path.join(BIN, cmd);
  try { fs.accessSync(p, fs.constants.X_OK); return p; } catch (e) { /* lanjut */ }
  for (const dir of (process.env.PATH || '').split(':')) {
    if (!dir) continue;
    const f = path.join(dir, cmd);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch (e) { /* lanjut */ }
  }
  return null;
}

module.exports = { HOME, PREFIX, BIN, sharedStorage, childEnv, which };
