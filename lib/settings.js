'use strict';
// Menu Settings: ganti username/password, info sistem, restart panel.
const os = require('os');
const fs = require('fs');
const path = require('path');
const express = require('express');
const pkg = require('../package.json');

const MIN_PASS = 6;
const MAX_FAIL = 5;
const BLOCK_MS = 5 * 60 * 1000;

// Foto profil: satu file di data/avatar.(png|jpg|webp). Gambar sudah dikecilkan di browser (256x256).
const DATA_DIR = path.join(__dirname, '..', 'data');
const AVATAR_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const AVATAR_MAX_CHARS = 400000; // panjang data URL maksimum (~300 KB)

function findAvatar() {
  for (const ext of ['png', 'jpg', 'webp']) {
    const f = path.join(DATA_DIR, 'avatar.' + ext);
    try { const st = fs.statSync(f); return { file: f, ext, mtime: Math.floor(st.mtimeMs) }; } catch (e) { /* lanjut */ }
  }
  return null;
}
function removeAvatars() {
  for (const ext of ['png', 'jpg', 'webp']) {
    try { fs.unlinkSync(path.join(DATA_DIR, 'avatar.' + ext)); } catch (e) { /* tidak ada */ }
  }
}
// Tipe gambar dari isi file, bukan dari klaim client
function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

function createSettingsRouter({ auth, port, log = () => {} }) {
  const router = express.Router();
  const fails = new Map(); // ip -> { count, until }

  router.get('/account', (req, res) => {
    const av = findAvatar();
    res.json({ ok: true, username: auth.getUser(), avatar: av ? av.mtime : 0 });
  });

  // ---- Foto profil ----
  router.get('/avatar', (req, res) => {
    const av = findAvatar();
    if (!av) return res.status(404).json({ ok: false, error: 'Belum ada foto profil' });
    res.set({
      'Content-Type': av.ext === 'jpg' ? 'image/jpeg' : 'image/' + av.ext,
      'Cache-Control': 'private, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
    fs.createReadStream(av.file).pipe(res);
  });

  router.post('/avatar', (req, res) => {
    const img = (req.body || {}).image;
    const m = typeof img === 'string' && img.length <= AVATAR_MAX_CHARS
      ? /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(img) : null;
    if (!m) return res.status(400).json({ ok: false, error: 'Gambar tidak valid atau terlalu besar (PNG/JPG/WebP)' });
    const buf = Buffer.from(m[2], 'base64');
    const type = sniffImage(buf);
    if (!type || !AVATAR_EXT[type]) return res.status(400).json({ ok: false, error: 'Isi file bukan gambar PNG/JPG/WebP' });
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      removeAvatars();
      fs.writeFileSync(path.join(DATA_DIR, 'avatar.' + AVATAR_EXT[type]), buf);
      log('SETTINGS foto profil diganti');
      res.json({ ok: true, avatar: Date.now() });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Gagal menyimpan foto: ' + e.message });
    }
  });

  router.post('/avatar/delete', (req, res) => {
    removeAvatars();
    res.json({ ok: true, avatar: 0 });
  });

  router.post('/account', async (req, res) => {
    try {
      const ip = req.ip || 'unknown';
      const now = Date.now();
      const f = fails.get(ip) || { count: 0, until: 0 };
      if (f.until > now) {
        return res.status(429).json({ ok: false, error: `Terlalu banyak percobaan. Coba lagi dalam ${Math.ceil((f.until - now) / 1000)} detik.` });
      }

      const b = req.body || {};
      const current = b.currentPassword;
      const newPassword = typeof b.newPassword === 'string' ? b.newPassword : '';
      const newUsername = typeof b.newUsername === 'string' ? b.newUsername.trim() : '';

      if (typeof current !== 'string' || !current) {
        return res.status(400).json({ ok: false, error: 'Password saat ini wajib diisi' });
      }
      if (!(await auth.checkPassword(current))) {
        f.count += 1;
        if (f.count >= MAX_FAIL) { f.until = now + BLOCK_MS; f.count = 0; }
        fails.set(ip, f);
        log(`SETTINGS password salah ip=${ip}`);
        return res.status(403).json({ ok: false, error: 'Password saat ini salah' }); // bukan 401: frontend mengartikan 401 sebagai sesi habis
      }
      fails.delete(ip);

      if (newPassword && (newPassword.length < MIN_PASS || newPassword.length > 200)) {
        return res.status(400).json({ ok: false, error: `Password baru minimal ${MIN_PASS} karakter` });
      }
      if (newUsername && !/^[A-Za-z0-9_.-]{3,32}$/.test(newUsername)) {
        return res.status(400).json({ ok: false, error: 'Username 3-32 karakter: huruf, angka, titik, minus, underscore' });
      }
      const userChanged = newUsername && newUsername !== auth.getUser();
      if (!newPassword && !userChanged) {
        return res.status(400).json({ ok: false, error: 'Tidak ada yang diubah' });
      }

      const r = await auth.updateCredentials({ newUser: userChanged ? newUsername : '', newPassword });
      req.session.user = r.user; // sesi yang sedang aktif ikut nama baru
      req.session.save(() => {
        res.json({ ok: true, username: r.user, message: 'Akun diperbarui. Gunakan data baru saat login berikutnya.' });
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Gagal menyimpan: ' + e.message });
    }
  });

  router.get('/system', (req, res) => {
    res.json({
      ok: true,
      platform: `${os.platform()} (${os.hostname()})`,
      host: req.hostname || '127.0.0.1',
      node: process.version,
      version: pkg.version,
      uptime: Math.floor(process.uptime()),
      pid: process.pid,
      port,
      pm2: process.env.pm_id !== undefined,
    });
  });

  // Restart hanya aman kalau dijalankan PM2 (PM2 yang menghidupkan lagi prosesnya)
  router.post('/restart', (req, res) => {
    if (process.env.pm_id === undefined) {
      return res.status(409).json({ ok: false, error: 'Panel tidak berjalan lewat PM2, restart manual dari terminal.' });
    }
    log('SETTINGS restart panel diminta');
    res.json({ ok: true, message: 'Panel restart...' });
    setTimeout(() => process.exit(0), 400);
  });

  return router;
}

module.exports = { createSettingsRouter };
