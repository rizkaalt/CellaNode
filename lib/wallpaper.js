'use strict';
// Wallpaper dashboard: satu gambar + pengaturan redup/blur, disimpan di server (data/)
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const express = require('express');
const multer = require('multer');

const DIR = path.join(__dirname, '..', 'data');
const IMG_NAME = 'wallpaper.bin';
const IMG = path.join(DIR, IMG_NAME);
const CONF = path.join(DIR, 'wallpaper.json');
const MAX_BYTES = 6 * 1024 * 1024;

const MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
// Tambah glass: 10 (default 10%)
const DEFAULTS = { has: false, type: null, v: 0, dim: 55, blur: false, glass: 10 };

function sniff(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

async function loadConf() {
  try {
    const j = JSON.parse(await fsp.readFile(CONF, 'utf8'));
    return { ...DEFAULTS, ...j };
  } catch (e) {
    return { ...DEFAULTS };
  }
}

async function saveConf(c) {
  await fsp.mkdir(DIR, { recursive: true });
  const tmp = CONF + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(c));
  await fsp.rename(tmp, CONF);
}

const view = (c) => ({ ok: true, has: !!c.has, v: c.v, dim: c.dim, blur: !!c.blur, glass: c.glass !== undefined ? c.glass : 10 });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
});

function runUpload(req, res, next) {
  upload.single('wallpaper')(req, res, (err) => {
    if (!err) return next();
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Gambar terlalu besar (maks 6MB)' : err.message;
    res.status(400).json({ ok: false, error: msg });
  });
}

const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((e) => {
    res.status(500).json({ ok: false, error: e.message || 'Kesalahan server' });
  });
};

const router = express.Router();

router.get('/', wrap(async (req, res) => {
  res.json(view(await loadConf()));
}));

router.get('/image', wrap(async (req, res) => {
  const c = await loadConf();
  if (!c.has || !MIME[c.type]) return res.status(404).json({ ok: false, error: 'Belum ada wallpaper' });
  res.sendFile(IMG_NAME, {
    root: DIR,
    headers: { 'Content-Type': MIME[c.type], 'Cache-Control': 'private, max-age=86400' },
  });
}));

router.post('/', runUpload, wrap(async (req, res) => {
  const f = req.file;
  if (!f || !f.buffer || !f.buffer.length) return res.status(400).json({ ok: false, error: 'Tidak ada gambar' });
  const type = sniff(f.buffer);
  if (!type) return res.status(400).json({ ok: false, error: 'Format harus JPG, PNG, atau WebP' });
  await fsp.mkdir(DIR, { recursive: true });
  const tmp = IMG + '.tmp';
  await fsp.writeFile(tmp, f.buffer);
  await fsp.rename(tmp, IMG);
  const c = await loadConf();
  const next = { ...c, has: true, type, v: Date.now() };
  await saveConf(next);
  res.json(view(next));
}));

router.post('/settings', wrap(async (req, res) => {
  const b = req.body || {};
  const c = await loadConf();
  if (b.dim !== undefined) {
    const d = Number(b.dim);
    if (Number.isFinite(d)) c.dim = Math.max(0, Math.min(90, Math.round(d)));
  }
  if (b.blur !== undefined) c.blur = !!b.blur;
  if (b.glass !== undefined) {
    const g = Number(b.glass);
    if (Number.isFinite(g)) c.glass = Math.max(0, Math.min(100, Math.round(g)));
  }
  await saveConf(c);
  res.json(view(c));
}));

router.post('/reset', wrap(async (req, res) => {
  await fsp.unlink(IMG).catch(() => {});
  const c = await loadConf();
  const next = { ...c, has: false, type: null, v: 0 };
  await saveConf(next);
  res.json(view(next));
}));

module.exports = router;
module.exports.sniff = sniff;