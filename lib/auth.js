'use strict';
// Autentikasi: login bcrypt, session, dan anti brute force per IP.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

// Kredensial hasil ganti password dari menu Settings disimpan di sini dan MENIMPA nilai .env.
// Hapus file ini kalau ingin kembali memakai ADMIN_USER / ADMIN_PASS_HASH dari .env.
const AUTH_FILE = path.join(__dirname, '..', 'data', 'auth.json');
const BCRYPT_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

function loadOverride() {
  try {
    const j = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
    if (j && typeof j.user === 'string' && j.user && BCRYPT_RE.test(j.hash || '')) return { user: j.user, hash: j.hash };
  } catch (e) { /* belum ada / rusak: pakai .env */ }
  return null;
}

function saveOverride(cred) {
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  const tmp = AUTH_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cred), { mode: 0o600 });
  fs.renameSync(tmp, AUTH_FILE);
}

const MAX_FAIL = 5;               // maksimal gagal sebelum diblokir
const BLOCK_MS = 5 * 60 * 1000;   // lama blokir: 5 menit

function createAuth({ user, hash, log = () => {} }) {
  // Kredensial aktif (bisa berubah saat runtime lewat updateCredentials)
  let cred = loadOverride() || { user, hash };

  // ip -> { count, blockedUntil, last }
  const attempts = new Map();

  // Bersihkan catatan lama supaya Map tidak membesar terus
  setInterval(() => {
    const now = Date.now();
    for (const [ip, a] of attempts) {
      if (a.blockedUntil < now && now - a.last > BLOCK_MS) attempts.delete(ip);
    }
  }, 60 * 1000).unref();

  // Middleware: wajib login
  function requireAuth(req, res, next) {
    if (req.session && req.session.user) return next();
    const url = req.originalUrl || '';
    if (url.startsWith('/api/')) {
      return res.status(401).json({ ok: false, error: 'Belum login' });
    }
    if (url.startsWith('/uploads/')) {
      return res.status(401).type('text/plain').send('Belum login');
    }
    return res.redirect('/login.html');
  }

  // POST /api/login
  async function login(req, res) {
    try {
      const ip = req.ip || 'unknown';
      const now = Date.now();
      let a = attempts.get(ip);
      if (!a) a = { count: 0, blockedUntil: 0, last: now };

      // Masih dalam masa blokir
      if (a.blockedUntil > now) {
        const sisa = Math.ceil((a.blockedUntil - now) / 1000);
        return res.status(429).json({
          ok: false,
          error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${sisa} detik.`,
          retryAfter: sisa,
        });
      }
      // Masa blokir sudah lewat: reset hitungan
      if (a.blockedUntil && a.blockedUntil <= now) {
        a.count = 0;
        a.blockedUntil = 0;
      }

      const body = req.body || {};
      const username = body.username;
      const password = body.password;
      if (typeof username !== 'string' || typeof password !== 'string' ||
          !username || !password || username.length > 100 || password.length > 200) {
        return res.status(400).json({ ok: false, error: 'Username dan password wajib diisi' });
      }

      // Selalu jalankan bcrypt supaya waktu respons tidak membocorkan username
      const passOk = await bcrypt.compare(password, cred.hash);
      const userOk = username === cred.user;

      if (!(passOk && userOk)) {
        a.count += 1;
        a.last = now;
        if (a.count >= MAX_FAIL) {
          a.blockedUntil = now + BLOCK_MS;
          attempts.set(ip, a);
          log(`LOGIN diblokir ip=${ip} (${MAX_FAIL}x gagal)`);
          return res.status(429).json({
            ok: false,
            error: 'Terlalu banyak percobaan gagal. Diblokir 5 menit.',
            retryAfter: Math.ceil(BLOCK_MS / 1000),
          });
        }
        attempts.set(ip, a);
        log(`LOGIN gagal ip=${ip} user=${username.slice(0, 30)}`);
        return res.status(401).json({
          ok: false,
          error: 'Username atau password salah',
          sisaPercobaan: MAX_FAIL - a.count,
        });
      }

      attempts.delete(ip);
      // Regenerate session id supaya terhindar dari session fixation
      req.session.regenerate((err) => {
        if (err) return res.status(500).json({ ok: false, error: 'Gagal membuat session' });
        req.session.user = cred.user;
        req.session.save((err2) => {
          if (err2) return res.status(500).json({ ok: false, error: 'Gagal menyimpan session' });
          log(`LOGIN sukses ip=${ip}`);
          res.json({ ok: true });
        });
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Kesalahan server: ' + e.message });
    }
  }

  // POST /api/logout — callback dipanggil setelah session dihapus
  function logout(req, res, onDone) {
    const sid = req.sessionID;
    req.session.destroy(() => {
      res.clearCookie('cella.sid');
      if (onDone) onDone(sid);
      res.json({ ok: true });
    });
  }

  // Dipakai menu Settings
  function getUser() { return cred.user; }
  function checkPassword(password) {
    if (typeof password !== 'string' || !password || password.length > 200) return Promise.resolve(false);
    return bcrypt.compare(password, cred.hash);
  }
  // newUser / newPassword opsional; yang kosong tidak diubah
  async function updateCredentials({ newUser, newPassword }) {
    const next = { user: newUser || cred.user, hash: cred.hash };
    if (newPassword) next.hash = await bcrypt.hash(newPassword, 10);
    saveOverride(next);
    cred = next;
    log(`AKUN diperbarui user=${cred.user}${newPassword ? ' (password diganti)' : ''}`);
    return { user: cred.user };
  }

  return { requireAuth, login, logout, getUser, checkPassword, updateCredentials };
}

module.exports = { createAuth };
