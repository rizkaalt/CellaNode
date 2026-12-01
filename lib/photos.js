'use strict';
// Upload media (foto + video) batch + galeri. Thumbnail pakai FFMPEG (Bebas error Sharp).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const express = require('express');
const multer = require('multer');
const { childEnv, which, sharedStorage } = require('./env');

const MB = 1024 * 1024;
const MAX_FILES = Math.max(1, Number(process.env.MAX_PHOTOS) || 50);
const MAX_PHOTO_MB = Math.max(1, Number(process.env.MAX_PHOTO_MB) || 20);
const MAX_VIDEO_MB = Math.max(1, Number(process.env.MAX_VIDEO_MB) || 500);

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.bmp']);
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.3gp', '.avi']);
const ALLOWED_EXT = new Set([...IMAGE_EXT, ...VIDEO_EXT]);

function pickDir() {
  // Default: <storage bersama>/Cella/photos (butuh termux-setup-storage). Kalau tidak bisa, pakai uploads/photos di project.
  const shared = sharedStorage();
  const want = (process.env.MEDIA_DIR || (shared ? path.join(shared, 'Cella', 'photos') : '')).trim()
    || path.join(__dirname, '..', 'uploads', 'photos');
  try {
    fs.mkdirSync(want, { recursive: true });
    fs.accessSync(want, fs.constants.W_OK);
    return want;
  } catch (e) {
    const fallback = path.join(__dirname, '..', 'uploads', 'photos');
    fs.mkdirSync(fallback, { recursive: true });
    console.warn(`[Cella] Folder media ${want} tidak bisa dipakai (${e.code || e.message}).`);
    console.warn('         Jalankan termux-setup-storage lalu restart. Sementara pakai: ' + fallback);
    return fallback;
  }
}
const MEDIA_DIR = pickDir();

const THUMB_DIR = path.join(MEDIA_DIR, '.thumbs');
try { fs.mkdirSync(THUMB_DIR, { recursive: true }); } catch {}
const THUMB_WIDTH = Math.max(80, Number(process.env.THUMB_WIDTH) || 400);

const typeOf = (name) => (VIDEO_EXT.has(path.extname(name).toLowerCase()) ? 'video' : 'image');

function safeBase(name) {
  const base = path.basename(name, path.extname(name))
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return base || 'media';
}

function uniqueName(originalname) {
  const ext = path.extname(originalname).toLowerCase();
  const rand = crypto.randomBytes(4).toString('hex');
  return `${Date.now()}_${rand}_${safeBase(originalname)}${ext}`;
}

const NAME_RE = /^[0-9]+_[0-9a-f]{8}_[a-zA-Z0-9_-]+\.[a-z0-9]+$/;

// ====== THUMBNAIL GENERATOR (FFMPEG) ======
function runFfmpeg(args, timeoutMs = 30000) {
  const ffmpegBin = which('ffmpeg') || 'ffmpeg';
  return new Promise((resolve) => {
    execFile(ffmpegBin, args, { timeout: timeoutMs, env: childEnv() }, (err, stdout, stderr) => {
      if (err) {
        console.error('\n=== [ERROR FFMPEG] ===');
        console.error(err.message);
        if (stderr) console.error(stderr);
        console.error('======================\n');
        return resolve(false);
      }
      resolve(true);
    });
  });
}

async function makeThumb(srcPath, name) {
  const kind = typeOf(name);
  const dest = path.join(THUMB_DIR, name + '.jpg');

  try {
    if (kind === 'video') {
      let ok = await runFfmpeg(['-y', '-loglevel', 'error', '-ss', '1', '-i', srcPath,
        '-frames:v', '1', '-vf', `scale=${THUMB_WIDTH}:-2`, '-q:v', '5', dest]);
      if (!ok) {
        ok = await runFfmpeg(['-y', '-loglevel', 'error', '-ss', '0', '-i', srcPath,
          '-frames:v', '1', '-vf', `scale=${THUMB_WIDTH}:-2`, '-q:v', '5', dest]);
      }
      if (ok) return true;
    } else {
      const ok = await runFfmpeg(['-y', '-loglevel', 'error', '-i', srcPath,
        '-vf', `scale=${THUMB_WIDTH}:-2`, '-q:v', '5', dest]);
      if (ok) return true;
    }
  } catch (e) {}

  await fsp.unlink(dest).catch(() => {});
  return false;
}

async function thumbExists(name) {
  try {
    await fsp.access(path.join(THUMB_DIR, name + '.jpg'));
    return true;
  } catch { return false; }
}

// ====== MULTER ======
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, MEDIA_DIR),
  filename: (req, file, cb) => cb(null, uniqueName(file.originalname || 'media.jpg')),
});

const upload = multer({
  storage,
  limits: { fileSize: Math.max(MAX_PHOTO_MB, MAX_VIDEO_MB) * MB, files: MAX_FILES },
  fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = file.mimetype || '';
    const mimeOk = /^(image|video)\//.test(mime) || mime === 'application/octet-stream';
    if (ALLOWED_EXT.has(ext) && mimeOk) return cb(null, true);
    cb(new Error(`Format tidak didukung: ${file.originalname}`));
  },
});

function runUpload(req, res, next) {
  upload.array('photos', MAX_FILES)(req, res, (err) => {
    if (!err) return next();
    let msg = err.message;
    if (err.code === 'LIMIT_FILE_SIZE') msg = `Ada file lebih dari batas (foto ${MAX_PHOTO_MB}MB, video ${MAX_VIDEO_MB}MB)`;
    else if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      msg = `Terlalu banyak file (maks ${MAX_FILES} per upload)`;
    }
    res.status(400).json({ ok: false, error: msg });
  });
}

const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((e) => {
    res.status(500).json({ ok: false, error: e.message || 'Kesalahan server' });
  });
};

const router = express.Router();

router.get('/config', (req, res) => {
  res.json({
    ok: true,
    maxFiles: MAX_FILES,
    maxPhotoMB: MAX_PHOTO_MB,
    maxVideoMB: MAX_VIDEO_MB,
    imageExts: Array.from(IMAGE_EXT),
    videoExts: Array.from(VIDEO_EXT),
    dir: MEDIA_DIR,
    thumbWidth: THUMB_WIDTH,
  });
});

router.get('/', wrap(async (req, res) => {
  const names = await fsp.readdir(MEDIA_DIR);
  const rows = await Promise.all(names.map(async (name) => {
    if (!ALLOWED_EXT.has(path.extname(name).toLowerCase())) return null;
    try {
      const st = await fsp.stat(path.join(MEDIA_DIR, name));
      if (!st.isFile()) return null;
      return {
        name,
type: typeOf(name),
url: '/uploads/photos/' + encodeURIComponent(name),
thumb: '/api/photos/thumb/' + encodeURIComponent(name), // <--- GANTI JADI INI
size: st.size,
        mtime: st.mtimeMs,
      };
    } catch (e) { return null; }
  }));
  const items = rows.filter(Boolean).sort((a, b) => b.mtime - a.mtime);
  res.json({ ok: true, total: items.length, photos: items });
}));

router.post('/upload', runUpload, wrap(async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ ok: false, error: 'Tidak ada file yang diunggah' });

  const kept = [];
  const rejected = [];
  for (const f of files) {
    if (typeOf(f.filename) === 'image' && f.size > MAX_PHOTO_MB * MB) {
      await fsp.unlink(f.path).catch(() => {});
      rejected.push(f.originalname);
    } else {
      kept.push(f);
    }
  }
  if (!kept.length) {
    return res.status(400).json({ ok: false, error: `Foto lebih dari ${MAX_PHOTO_MB}MB: ${rejected.slice(0, 3).join(', ')}` });
  }

  const CONCURRENCY = 2; 
  const results = [];
  for (let i = 0; i < kept.length; i += CONCURRENCY) {
    const batch = kept.slice(i, i + CONCURRENCY);
    const made = await Promise.all(batch.map(async (f) => ({
      f, ok: await makeThumb(f.path, f.filename),
    })));
    results.push(...made);
  }

  res.json({
    ok: true,
    count: kept.length,
    rejected,
    files: results.map(({ f, ok }) => ({
      name: f.filename,
      type: typeOf(f.filename),
      size: f.size,
      url: '/uploads/photos/' + encodeURIComponent(f.filename),
      thumb: ok ? '/uploads/photos/thumb/' + encodeURIComponent(f.filename) : null,
    })),
  });
}));

router.get('/thumb/:name', wrap(async (req, res) => {
  const name = req.params.name;
  if (path.basename(name) !== name || !NAME_RE.test(name)) {
    return res.status(400).json({ ok: false, error: 'Nama tidak valid' });
  }

  const thumbPath = path.join(THUMB_DIR, name + '.jpg');

  if (!(await thumbExists(name))) {
    const srcPath = path.join(MEDIA_DIR, name);
    try { await fsp.access(srcPath); } catch { return res.status(404).end(); }
    const ok = await makeThumb(srcPath, name);
    if (!ok) return res.status(404).end();
  }

  res.sendFile(thumbPath, { maxAge: '1d', immutable: true }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
}));

router.post('/delete', wrap(async (req, res) => {
  const names = (req.body || {}).names;
  if (!Array.isArray(names) || !names.length || names.length > 500) {
    return res.status(400).json({ ok: false, error: 'Daftar file tidak valid' });
  }
  let deleted = 0;
  const failed = [];
  for (const n of names) {
    if (typeof n !== 'string' || path.basename(n) !== n || !NAME_RE.test(n)) {
      failed.push(String(n).slice(0, 80));
      continue;
    }
    try {
      await fsp.unlink(path.join(MEDIA_DIR, n));
      await fsp.unlink(path.join(THUMB_DIR, n + '.jpg')).catch(() => {});
      deleted++;
    } catch (e) {
      failed.push(n);
    }
  }
  res.json({ ok: true, deleted, failed });
}));

module.exports = router;
module.exports.MEDIA_DIR = MEDIA_DIR;
module.exports.THUMB_DIR = THUMB_DIR;