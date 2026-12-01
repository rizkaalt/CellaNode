'use strict';
// File manager web: browse, upload, download (file / folder -> ZIP), extract, edit, hapus.
// Akses dibatasi whitelist folder (HOME Termux + storage bersama) dan dicek lewat realpath
// supaya path traversal dan symlink keluar area tidak lolos.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const express = require('express');
const multer = require('multer');
const archiver = require('archiver');
const { HOME, sharedStorage } = require('./env');

const MAX_EDIT_BYTES = 1024 * 1024; // batas editor: 1MB
const MAX_LIST = 3000;              // batas jumlah entri per folder
const UPLOAD_MAX_MB = Number(process.env.FILE_UPLOAD_MAX_MB) || 2048;

// Ekstensi yang boleh dibuka di editor teks (file tanpa ekstensi juga boleh)
const TEXT_EXT = new Set([
  'txt', 'js', 'mjs', 'cjs', 'json', 'md', 'html', 'htm', 'css', 'sh', 'bash', 'zsh',
  'env', 'log', 'yml', 'yaml', 'py', 'ts', 'jsx', 'tsx', 'xml', 'ini', 'conf', 'cfg',
  'toml', 'csv', 'sql', 'php', 'c', 'h', 'cpp', 'hpp', 'java', 'kt', 'go', 'rs', 'rb',
  'lua', 'properties', 'gitignore', 'dockerfile', 'service', 'list', 'rc',
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Bungkus handler async supaya error selalu jadi JSON { ok:false, error }
const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((e) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const status = e instanceof HttpError ? e.status : 500;
    res.status(status).json({ ok: false, error: e.message || 'Kesalahan server' });
  });
};

// Folder media (sama dengan yang dipakai tab Media), dipakai untuk pintasan "Photos"
function mediaDir() {
  try { return require('./photos').MEDIA_DIR; } catch (e) { return path.join(__dirname, '..', 'uploads', 'photos'); }
}

function realOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch (e) {
    return null;
  }
}

// Daftar root yang diizinkan (hanya yang benar-benar ada)
function getRoots() {
  const defs = [
    { name: 'Home', path: HOME },
    { name: 'sdcard', path: sharedStorage() || '/sdcard' },
    { name: 'Download', path: path.join(sharedStorage() || '/sdcard', 'Download') },
    { name: 'Photos', path: mediaDir() },
  ];
  const extra = (process.env.FM_EXTRA_ROOTS || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of extra) defs.push({ name: path.basename(p) || p, path: p });
  const out = [];
  for (const d of defs) {
    const real = realOrNull(d.path);
    if (real) out.push({ name: d.name, path: real });
  }
  return out;
}

function insideRoots(real, roots) {
  return roots.some((r) => real === r.path || real.startsWith(r.path.endsWith(path.sep) ? r.path : r.path + path.sep));
}

// Validasi path dari client. mustExist=false: path boleh belum ada (folder induknya harus ada).
function resolveSafe(input, mustExist = true) {
  if (typeof input !== 'string' || !input || input.includes('\0')) {
    throw new HttpError(400, 'Path tidak valid');
  }
  const abs = path.resolve(input); // normalisasi "../" dan "./"
  let real;
  if (mustExist) {
    real = realOrNull(abs);
    if (!real) throw new HttpError(404, 'Path tidak ditemukan');
  } else {
    const parent = realOrNull(path.dirname(abs));
    if (!parent) throw new HttpError(404, 'Folder tujuan tidak ditemukan');
    real = path.join(parent, path.basename(abs));
  }
  if (!insideRoots(real, getRoots())) {
    throw new HttpError(403, 'Path di luar area yang diizinkan');
  }
  return real;
}

function validName(name) {
  if (typeof name !== 'string') return false;
  const n = name.trim();
  if (!n || n === '.' || n === '..') return false;
  if (n.length > 255 || /[\/\0]/.test(n)) return false;
  return true;
}

function extOf(name) {
  const base = path.basename(name).toLowerCase();
  const i = base.lastIndexOf('.');
  // ".env" -> ext "env", "Dockerfile" -> tanpa ekstensi
  if (i === -1) return base === 'dockerfile' ? 'dockerfile' : '';
  return base.slice(i + 1);
}

function isTextEditable(name) {
  const ext = extOf(name);
  return ext === '' || TEXT_EXT.has(ext);
}

// Nama unik supaya upload tidak menimpa file lama
function uniqueName(dir, name) {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  for (let i = 1; i < 10000; i++) {
    const cand = `${base} (${i})${ext}`;
    if (!fs.existsSync(path.join(dir, cand))) return cand;
  }
  return `${base}_${Date.now()}${ext}`;
}

// multer menganggap nama file latin1; kembalikan ke UTF-8 bila terlihat rusak
function fixName(name) {
  try {
    const fixed = Buffer.from(name, 'latin1').toString('utf8');
    return fixed.includes('�') ? name : fixed;
  } catch (e) {
    return name;
  }
}

const storage = multer.diskStorage({
  destination(req, file, cb) {
    try {
      const dir = resolveSafe(req.query.path);
      if (!fs.statSync(dir).isDirectory()) throw new HttpError(400, 'Tujuan upload bukan folder');
      cb(null, dir);
    } catch (e) {
      cb(e);
    }
  },
  filename(req, file, cb) {
    const raw = path.basename(fixName(file.originalname || 'file')).trim();
    const name = validName(raw) ? raw : `file_${Date.now()}`;
    try {
      cb(null, uniqueName(resolveSafe(req.query.path), name));
    } catch (e) {
      cb(e);
    }
  },
});
const upload = multer({ storage, limits: { fileSize: UPLOAD_MAX_MB * 1024 * 1024 } });

function runUpload(req, res, next) {
  upload.array('files', 200)(req, res, (err) => {
    if (!err) return next();
    const status = err instanceof HttpError ? err.status : 400;
    let msg = err.message;
    if (err.code === 'LIMIT_FILE_SIZE') msg = `File terlalu besar (maks ${UPLOAD_MAX_MB}MB)`;
    res.status(status).json({ ok: false, error: msg });
  });
}

function runCmd(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') return reject(new HttpError(501, `${cmd} belum terinstall (pkg install ${cmd})`));
        const msg = (String(stderr) || err.message).trim().split('\n').slice(-3).join(' ');
        return reject(new HttpError(500, msg || 'Perintah gagal'));
      }
      resolve(String(stdout));
    });
  });
}

// Tambahkan isi folder ke arsip ZIP secara rekursif; symlink dan file yang tidak terbaca dilewati
async function addTree(archive, dir, prefix, isAborted) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  if (!entries.length) archive.append(Buffer.alloc(0), { name: prefix + '/' }); // folder kosong
  for (const ent of entries) {
    if (isAborted()) return;
    if (ent.isSymbolicLink()) continue;
    const full = path.join(dir, ent.name);
    const name = prefix + '/' + ent.name;
    if (ent.isDirectory()) {
      await addTree(archive, full, name, isAborted);
    } else if (ent.isFile()) {
      try {
        await fsp.access(full, fs.constants.R_OK);
        archive.file(full, { name });
      } catch (e) { /* tidak bisa dibaca: lewati */ }
    }
  }
}

const router = express.Router();

// Daftar root untuk tombol Home / sdcard
router.get('/roots', wrap(async (req, res) => {
  res.json({ ok: true, roots: getRoots().map((r) => ({ name: r.name, path: r.path })) });
}));

// List isi folder
router.get('/list', wrap(async (req, res) => {
  const dir = resolveSafe(req.query.path);
  const st = await fsp.stat(dir);
  if (!st.isDirectory()) throw new HttpError(400, 'Bukan folder');
  let names;
  try {
    names = await fsp.readdir(dir);
  } catch (e) {
    throw new HttpError(403, 'Tidak bisa membaca folder: ' + e.code);
  }
  const truncated = names.length > MAX_LIST;
  if (truncated) names = names.slice(0, MAX_LIST);
  const items = [];
  const chunk = 100;
  for (let i = 0; i < names.length; i += chunk) {
    const part = await Promise.all(names.slice(i, i + chunk).map(async (name) => {
      try {
        const full = path.join(dir, name);
        const l = await fsp.lstat(full);
        let s = l;
        if (l.isSymbolicLink()) {
          try { s = await fsp.stat(full); } catch (e) { s = l; }
        }
        return {
          name,
          type: s.isDirectory() ? 'dir' : 'file',
          link: l.isSymbolicLink(),
          size: s.isDirectory() ? null : s.size,
          mtime: s.mtimeMs,
          editable: !s.isDirectory() && isTextEditable(name),
        };
      } catch (e) {
        return null; // entri tidak terbaca (izin / broken link): lewati
      }
    }));
    for (const p of part) if (p) items.push(p);
  }
  items.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  });
  // Parent hanya diberikan kalau masih di dalam whitelist
  const roots = getRoots();
  const up = path.dirname(dir);
  const parent = up !== dir && insideRoots(up, roots) ? up : null;
  res.json({ ok: true, path: dir, parent, items, truncated });
}));

// Buat folder
router.post('/mkdir', wrap(async (req, res) => {
  const { path: dir, name } = req.body || {};
  if (!validName(name)) throw new HttpError(400, 'Nama folder tidak valid');
  const base = resolveSafe(dir);
  const target = resolveSafe(path.join(base, name.trim()), false);
  try {
    await fsp.mkdir(target);
  } catch (e) {
    if (e.code === 'EEXIST') throw new HttpError(409, 'Sudah ada yang bernama itu');
    throw new HttpError(500, 'Gagal membuat folder: ' + e.code);
  }
  res.json({ ok: true });
}));

// Upload banyak file ke folder (?path=)
router.post('/upload', runUpload, wrap(async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw new HttpError(400, 'Tidak ada file yang diunggah');
  res.json({ ok: true, count: files.length, files: files.map((f) => f.filename) });
}));

// Download file, atau folder sebagai ZIP
router.get('/download', wrap(async (req, res) => {
  const target = resolveSafe(req.query.path);
  const st = await fsp.stat(target);
  if (st.isDirectory()) {
    const base = path.basename(target) || 'folder';
    res.attachment(base + '.zip');
    // Level 1: cepat dan ringan untuk CPU HP
    const archive = archiver('zip', { zlib: { level: 1 } });
    archive.on('warning', () => {});
    archive.on('error', () => res.destroy());
    res.on('close', () => archive.abort());
    let aborted = false;
    res.on('close', () => { aborted = true; });
    archive.pipe(res);
    // Telusuri sendiri (bukan archive.directory) supaya symlink dilewati:
    // tidak ada file di luar whitelist yang ikut terbawa dan tidak ada looping.
    await addTree(archive, target, base, () => aborted);
    await archive.finalize();
    return;
  }
  res.download(target, path.basename(target), (err) => {
    if (err && !res.headersSent) res.status(500).json({ ok: false, error: 'Gagal mengirim file' });
  });
}));

// Extract ZIP dengan unzip -o (timpa file yang sama)
router.post('/extract', wrap(async (req, res) => {
  const file = resolveSafe((req.body || {}).path);
  const st = await fsp.stat(file);
  if (!st.isFile() || extOf(file) !== 'zip') throw new HttpError(400, 'Hanya file .zip yang bisa diekstrak');
  const dest = (req.body || {}).dest ? resolveSafe(req.body.dest) : path.dirname(file);
  if (!(await fsp.stat(dest)).isDirectory()) throw new HttpError(400, 'Tujuan ekstrak bukan folder');
  await runCmd('unzip', ['-o', file, '-d', dest], 10 * 60 * 1000);
  res.json({ ok: true });
}));

// Baca file teks untuk editor
router.get('/read', wrap(async (req, res) => {
  const file = resolveSafe(req.query.path);
  const st = await fsp.stat(file);
  if (!st.isFile()) throw new HttpError(400, 'Bukan file');
  if (!isTextEditable(file)) throw new HttpError(415, 'Tipe file ini tidak bisa diedit');
  if (st.size > MAX_EDIT_BYTES) throw new HttpError(413, 'File lebih dari 1MB, terlalu besar untuk editor');
  const buf = await fsp.readFile(file);
  if (buf.subarray(0, 8000).includes(0)) throw new HttpError(415, 'File biner tidak bisa diedit');
  res.json({ ok: true, path: file, size: st.size, content: buf.toString('utf8') });
}));

// Simpan file teks
router.post('/write', wrap(async (req, res) => {
  const { path: p, content } = req.body || {};
  if (typeof content !== 'string') throw new HttpError(400, 'Isi file tidak valid');
  if (Buffer.byteLength(content, 'utf8') > MAX_EDIT_BYTES) throw new HttpError(413, 'Isi lebih dari 1MB');
  const file = resolveSafe(p, false);
  if (!isTextEditable(file)) throw new HttpError(415, 'Tipe file ini tidak bisa diedit');
  try {
    if ((await fsp.stat(file)).isDirectory()) throw new HttpError(400, 'Target adalah folder');
  } catch (e) {
    if (e instanceof HttpError) throw e; // file belum ada: dibuat baru
  }
  await fsp.writeFile(file, content, 'utf8');
  res.json({ ok: true });
}));

// Ganti nama
router.post('/rename', wrap(async (req, res) => {
  const { path: p, newName } = req.body || {};
  if (!validName(newName)) throw new HttpError(400, 'Nama baru tidak valid');
  const src = resolveSafe(p);
  if (getRoots().some((r) => r.path === src)) throw new HttpError(400, 'Root tidak boleh diganti namanya');
  const dst = resolveSafe(path.join(path.dirname(src), newName.trim()), false);
  if (fs.existsSync(dst)) throw new HttpError(409, 'Sudah ada yang bernama itu');
  await fsp.rename(src, dst);
  res.json({ ok: true });
}));

// Hapus file / folder (rekursif)
router.post('/delete', wrap(async (req, res) => {
  const target = resolveSafe((req.body || {}).path);
  if (getRoots().some((r) => r.path === target)) throw new HttpError(400, 'Folder root tidak boleh dihapus');
  await fsp.rm(target, { recursive: true, force: false });
  res.json({ ok: true });
}));

module.exports = router;
