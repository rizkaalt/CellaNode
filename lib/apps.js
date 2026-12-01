'use strict';
// Launcher aplikasi ala CasaOS: daftar shortcut ke layanan di HP (mis. Jellyfin :8096, Filebrowser :8081).
// Disimpan di data/apps.json. Kalau port diisi, status online/offline dicek lewat koneksi TCP ke localhost.
//
// Ikon aplikasi (urutan prioritas):
//   1. Custom: emoji/teks pendek, URL gambar, atau gambar yang diupload (disimpan sebagai data URL kecil)
//   2. Otomatis: favicon / apple-touch-icon yang diambil dari aplikasinya sendiri
//   3. Huruf pertama nama (fallback di frontend)
const fs = require('fs');
const fsp = fs.promises;
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { spawn } = require('child_process');
const pm2 = require('./pm2');

const FILE = path.join(__dirname, '..', 'data', 'apps.json');
const MAX_APPS = 60;
const MAX_ICON_DATA = 80000; // panjang maksimum data URL (karakter)

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((e) => {
    const status = e instanceof HttpError ? e.status : 500;
    res.status(status).json({ ok: false, error: e.message || 'Kesalahan server' });
  });
};

async function load() {
  try {
    const arr = JSON.parse(await fsp.readFile(FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

// Tulis atomik (file sementara lalu rename) supaya tidak rusak kalau HP mati mendadak
let writing = Promise.resolve();
function save(list) {
  writing = writing.then(async () => {
    await fsp.mkdir(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(list, null, 2));
    await fsp.rename(tmp, FILE);
  });
  return writing;
}

const isDataIcon = (s) => typeof s === 'string' && s.startsWith('data:image/');

// Validasi input dari client
function clean(body) {
  const b = body || {};
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 40) throw new HttpError(400, 'Nama wajib diisi (maks 40 karakter)');

  let port = null;
  if (b.port !== undefined && b.port !== null && String(b.port).trim() !== '') {
    port = Number(b.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'Port harus 1 sampai 65535');
  }

  let url = '';
  if (typeof b.url === 'string' && b.url.trim()) {
    url = b.url.trim();
    if (url.length > 300 || !/^https?:\/\/[^\s]+$/i.test(url)) {
      throw new HttpError(400, 'URL harus diawali http:// atau https://');
    }
  }
  if (!port && !url) throw new HttpError(400, 'Isi port atau URL');

  // Path opsional setelah host, mis. /admin (hanya dipakai kalau pakai port)
  let pth = '';
  if (typeof b.path === 'string' && b.path.trim()) {
    pth = b.path.trim();
    if (!/^\/[^\s]{0,200}$/.test(pth)) throw new HttpError(400, 'Path harus diawali / tanpa spasi');
  }

  // Ikon opsional: '' = otomatis
  let icon = '';
  if (typeof b.icon === 'string' && b.icon.trim()) {
    icon = b.icon.trim();
    if (icon.startsWith('data:')) {
      if (icon.length > MAX_ICON_DATA || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(icon)) {
        throw new HttpError(400, 'Gambar ikon tidak valid atau terlalu besar');
      }
    } else if (/^https?:\/\//i.test(icon)) {
      if (icon.length > 300 || /\s/.test(icon)) throw new HttpError(400, 'URL ikon tidak valid');
    } else if ([...icon].length > 8) {
      throw new HttpError(400, 'Ikon teks maksimal 8 karakter (mis. satu emoji)');
    }
  }

  return { name, port, url, path: pth, icon };
}

// Cek apakah ada yang listen di port (localhost)
function probe(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(600, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

// ---------------------------------------------------------------------------
// Favicon otomatis
// ---------------------------------------------------------------------------
const iconCache = new Map(); // id -> { at, buf?, type? }
const OK_TTL = 60 * 60 * 1000; // ikon yang berhasil: 1 jam
const FAIL_TTL = 30 * 1000;    // gagal (app mati dsb): coba lagi setelah 30 detik

async function readCapped(res, max) {
  const len = Number(res.headers.get('content-length'));
  if (len > max) throw new Error('terlalu besar');
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      reader.cancel().catch(() => {});
      throw new Error('terlalu besar');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

// GET dengan batas waktu 3 detik (termasuk baca body) dan batas ukuran
async function httpGet(url, max) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Cella/1.0', Accept: '*/*' },
    });
    if (!res.ok) return null;
    return { buf: await readCapped(res, max), url: res.url || url };
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Kenali tipe gambar dari isi file (bukan dari header), supaya halaman HTML "404" tidak dianggap ikon
function sniff(buf) {
  if (buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'image/x-icon';
  if (buf.length > 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  const head = buf.slice(0, 400).toString('utf8').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return null;
}

// Cari <link rel="...icon..."> di HTML; apple-touch-icon (biasanya lebih besar) didahulukan
function iconLinks(html, base) {
  const out = [];
  const re = /<link\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const rel = (/\brel\s*=\s*["']([^"']*)["']/i.exec(tag) || [])[1];
    const href = (/\bhref\s*=\s*["']([^"']*)["']/i.exec(tag) || [])[1];
    if (!rel || !href || !/icon/i.test(rel)) continue;
    try {
      const u = new URL(href.replace(/&amp;/g, '&'), base);
      if (u.protocol === 'http:' || u.protocol === 'https:') out.push({ url: u.href, apple: /apple-touch/i.test(rel) });
    } catch (e) { /* href rusak, lewati */ }
  }
  out.sort((a, b) => (b.apple ? 1 : 0) - (a.apple ? 1 : 0));
  return out.map((x) => x.url);
}

async function fetchIcon(a) {
  if (typeof fetch !== 'function') return null; // Node < 18: tidak ada fetch bawaan
  let origin;
  let page;
  try {
    origin = a.port ? `http://127.0.0.1:${a.port}` : new URL(a.url).origin;
    page = a.port ? origin + (a.path || '/') : a.url;
  } catch (e) {
    return null;
  }
  const cands = [];
  const html = await httpGet(page, 300 * 1024);
  if (html && !sniff(html.buf)) cands.push(...iconLinks(html.buf.toString('utf8'), html.url));
  cands.push(origin + '/favicon.ico');
  for (const u of [...new Set(cands)].slice(0, 4)) {
    const r = await httpGet(u, 512 * 1024);
    if (!r) continue;
    const type = sniff(r.buf);
    if (type) return { buf: r.buf, type };
  }
  return null;
}


// ---------------------------------------------------------------------------
// Katalog aplikasi siap pasang (Add available apps)
// ---------------------------------------------------------------------------
// Cara kerja: jalankan script pasang -> buat start.sh -> tambahkan shortcut ke daftar Apps.
// Aplikasi dengan noAutostart tidak dijalankan otomatis. Semua langkah ditulis ke
// data/logs/install-<id>.log dan tampil live di UI. Script ada di CATALOG di bawah.
const { HOME: TERMUX_HOME, PREFIX: TERMUX_PREFIX, childEnv } = require('./env');
const APPS_DIR = TERMUX_HOME + '/apps';
const INSTALL_DIR = path.join(__dirname, '..', 'data', 'installers');
const LOG_DIR = path.join(__dirname, '..', 'data', 'logs');

// Path untuk ditampilkan ke pengguna: /data/data/com.termux/files/home/apps -> ~/apps
const APPS_DIR_SHOWN = APPS_DIR.startsWith(TERMUX_HOME) ? '~' + APPS_DIR.slice(TERMUX_HOME.length) : APPS_DIR;

const CATALOG = {
  // 9router: dipasang langsung di Termux (npm). Setelah selesai hanya dibuat shortcut-nya dan TIDAK
  // dijalankan otomatis (noAutostart). Panel menampilkan popup cara menjalankannya lewat Terminal.
  // Kalau sudah ada di daftar Apps / port 20128 aktif, otomatis dianggap terpasang.
  router9: {
    id: 'router9',
    name: '9router',
    icon: '🔀',
    port: 20128,
    path: '',
    adopt: true,
    noAutostart: true,
    size: 'Sekitar 100 MB.',
    desc: 'Router/proxy AI lokal untuk banyak provider.',
    howto: {
      title: '9router terpasang',
      text: '9router tidak dijalankan otomatis. Buka tab Terminal, lalu jalankan perintah ini:',
      command: `bash ${APPS_DIR_SHOWN}/router9/start.sh`,
      note: `Setelah jalan, tekan Buka (port 20128). Lihat password awal: grep INITIAL_PASSWORD ${APPS_DIR_SHOWN}/router9/start.sh`,
      note2: `Supaya tetap hidup di latar belakang: pm2 start ${APPS_DIR_SHOWN}/router9/start.sh --name router9 --interpreter bash`,
    },
    script: `#!${TERMUX_PREFIX}/bin/bash
set -e
echo "[1/2] Memasang 9router..."
command -v node >/dev/null 2>&1 || pkg install -y nodejs-lts
npm install -g 9router
echo "[2/2] Membuat start.sh..."
PASS="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 12)"
mkdir -p "${APPS_DIR}/router9"
cat > "${APPS_DIR}/router9/start.sh" <<EOF
#!${TERMUX_PREFIX}/bin/bash
export INITIAL_PASSWORD="$PASS"
exec ${TERMUX_PREFIX}/bin/node ${TERMUX_PREFIX}/bin/9router
EOF
chmod +x "${APPS_DIR}/router9/start.sh"
touch "${APPS_DIR}/router9/.installed"
echo "9router terpasang. Password awal: $PASS"
`,
  },
};

const jobs = new Map(); // id katalog -> { status: 'running'|'done'|'error', startedAt, endedAt, error? }

const hasMarker = (id) => fs.existsSync(path.join(APPS_DIR, id, '.installed'));

// Terpasang kalau: ada penanda hasil install dari panel, ATAU (aplikasi web) port-nya sudah ada yang listen,
// ATAU (adopt) sudah ada di daftar Apps dengan port yang sama. Jadi aplikasi yang dulu dipasang manual
// (mis. 9router) otomatis dianggap terpasang.
async function isInstalled(c, list) {
  if (c.mode === 'soon') return false;
  if (hasMarker(c.id)) return true;
  if (!c.port) return false;
  if (c.adopt && list.some((a) => a.port === c.port)) return true;
  return probe(c.port);
}

async function tailLog(id, bytes = 6000) {
  const file = path.join(LOG_DIR, `install-${id}.log`);
  try {
    const fh = await fsp.open(file, 'r');
    try {
      const { size } = await fh.stat();
      const len = Math.min(size, bytes);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, size - len);
      return buf.toString('utf8').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\r/g, '\n').split('\n').slice(-40).join('\n').trim();
    } finally { await fh.close(); }
  } catch (e) {
    return '';
  }
}

// Tambah shortcut katalog ke daftar Apps (sekali saja per aplikasi katalog)
async function addCatalogShortcut(c) {
  if (c.mode === 'cli' || c.mode === 'soon' || !c.port) return false;
  const list = await load();
  if (list.some((a) => a.catalog === c.id || a.port === c.port)) return false;
  if (list.length >= MAX_APPS) throw new HttpError(400, `Maks ${MAX_APPS} aplikasi`);
  list.push({ id: crypto.randomBytes(6).toString('hex'), name: c.name, port: c.port, url: '', path: c.path || '', icon: '', catalog: c.id, iv: Date.now() });
  await save(list);
  return true;
}

function logLine(fd, text) { try { fs.writeSync(fd, text + '\n'); } catch (e) { /* log ditutup */ } }

function runInstall(c) {
  fs.mkdirSync(INSTALL_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const scriptFile = path.join(INSTALL_DIR, `${c.id}.sh`);
  fs.writeFileSync(scriptFile, c.script, { mode: 0o755 });
  const logFile = path.join(LOG_DIR, `install-${c.id}.log`);
  const fd = fs.openSync(logFile, 'w', 0o644);
  logLine(fd, `== Install ${c.name} dimulai ${new Date().toISOString()} ==`);

  const env = childEnv({ DEBIAN_FRONTEND: 'noninteractive', LANG: 'C.UTF-8' });
  const opts = { cwd: fs.existsSync(TERMUX_HOME) ? TERMUX_HOME : '/', env, stdio: ['ignore', fd, fd], detached: true };

  const job = { status: 'running', startedAt: Date.now() };
  jobs.set(c.id, job);

  const finish = async (code, err) => {
    if (job.status !== 'running') return;
    try {
      if (err || code !== 0) {
        job.status = 'error';
        job.error = err ? err.message : `Script berhenti dengan kode ${code}. Lihat log di atas.`;
        logLine(fd, `== GAGAL: ${job.error} ==`);
      } else {
        if (c.mode !== 'cli') {
          const added = await addCatalogShortcut(c);
          logLine(fd, added ? 'Shortcut ditambahkan ke Apps.' : 'Shortcut sudah ada di Apps.');
          if (c.noAutostart) {
            logLine(fd, `Tidak dijalankan otomatis. Jalankan manual: bash ${APPS_DIR}/${c.id}/start.sh`);
          } else {
            try {
              const scope = await pm2.startScript(c.id, `${APPS_DIR}/${c.id}/start.sh`);
              logLine(fd, `Dijalankan lewat ${scope} dengan nama "${c.id}".`);
            } catch (e) {
              logLine(fd, `PM2 gagal menjalankan: ${e.message}`);
              logLine(fd, `Jalankan manual: bash ${APPS_DIR}/${c.id}/start.sh`);
            }
          }
        }
        job.status = 'done';
        logLine(fd, `== SELESAI ${c.name} ==`);
      }
    } catch (e) {
      job.status = 'error';
      job.error = e.message;
      logLine(fd, `== GAGAL: ${e.message} ==`);
    }
    job.endedAt = Date.now();
    try { fs.closeSync(fd); } catch (e) { /* sudah tertutup */ }
  };

  let child;
  try {
    child = spawn(TERMUX_PREFIX + '/bin/bash', [scriptFile], opts);
  } catch (e) {
    finish(null, e);
    return job;
  }
  child.on('error', (e) => finish(null, e));
  child.on('close', (code) => finish(code, null));
  return job;
}

const router = express.Router();

router.get('/', wrap(async (req, res) => {
  const list = await load();
  const apps = await Promise.all(list.map(async (a) => {
    const custom = isDataIcon(a.icon);
    return {
      ...a,
      icon: custom ? '' : (a.icon || ''), // data URL tidak dikirim di list; diambil lewat /icon/:id
      iconCustom: custom,
      online: a.port ? await probe(a.port) : null, // null = tidak bisa dicek (hanya URL)
    };
  }));
  res.json({ ok: true, apps });
}));

// Gambar ikon: gambar upload (custom) kalau ada, kalau tidak favicon otomatis dari aplikasinya
router.get('/icon/:id', wrap(async (req, res) => {
  const list = await load();
  const a = list.find((x) => x.id === req.params.id);
  if (!a) throw new HttpError(404, 'Aplikasi tidak ditemukan');

  let hit = null;
  if (isDataIcon(a.icon)) {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(a.icon);
    if (m) hit = { type: m[1], buf: Buffer.from(m[2], 'base64') };
  } else {
    let c = iconCache.get(a.id);
    if (!c || Date.now() - c.at > (c.buf ? OK_TTL : FAIL_TTL)) {
      const r = await fetchIcon(a);
      c = { at: Date.now(), ...(r || {}) };
      iconCache.set(a.id, c);
    }
    if (c.buf) hit = c;
  }
  if (!hit) throw new HttpError(404, 'Tidak ada ikon');

  res.set({
    'Content-Type': hit.type,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.send(hit.buf);
}));


// ---- Katalog: daftar, status, install ----
router.get('/catalog', wrap(async (req, res) => {
  const list = await load();
  const items = await Promise.all(Object.values(CATALOG).map(async (c) => {
    const job = jobs.get(c.id);
    const running = !!(job && job.status === 'running');
    return {
      id: c.id, name: c.name, port: c.port || null, path: c.path || '', desc: c.desc + (c.port ? ' Port ' + c.port + '.' : ''), size: c.size,
      mode: c.mode || 'service', tab: c.tab || '', howto: c.howto || null,
      installed: running ? false : await isInstalled(c, list),
      job: job ? { status: job.status, error: job.error || '', log: await tailLog(c.id) } : null,
    };
  }));
  res.json({ ok: true, items });
}));

router.post('/catalog/install', wrap(async (req, res) => {
  const c = CATALOG[String((req.body || {}).id)];
  if (!c) throw new HttpError(404, 'Aplikasi tidak ada di katalog');
  if (c.mode === 'soon') throw new HttpError(400, `${c.name} belum tersedia untuk dipasang`);
  if (await isInstalled(c, await load())) throw new HttpError(409, `${c.name} sudah terpasang`);
  if ([...jobs.values()].some((j) => j.status === 'running')) throw new HttpError(409, 'Masih ada instalasi yang berjalan, tunggu sampai selesai');
  runInstall(c);
  res.json({ ok: true });
}));

// Aplikasi sudah terpasang tapi shortcut-nya dihapus: tambahkan lagi
router.post('/catalog/shortcut', wrap(async (req, res) => {
  const c = CATALOG[String((req.body || {}).id)];
  if (!c) throw new HttpError(404, 'Aplikasi tidak ada di katalog');
  if (!(await isInstalled(c, await load()))) throw new HttpError(409, `${c.name} belum terpasang`);
  await addCatalogShortcut(c);
  res.json({ ok: true });
}));

router.post('/add', wrap(async (req, res) => {
  const list = await load();
  if (list.length >= MAX_APPS) throw new HttpError(400, `Maks ${MAX_APPS} aplikasi`);
  const item = { id: crypto.randomBytes(6).toString('hex'), ...clean(req.body), iv: Date.now() };
  list.push(item);
  await save(list);
  res.json({ ok: true, app: { ...item, icon: isDataIcon(item.icon) ? '' : item.icon, iconCustom: isDataIcon(item.icon) } });
}));

router.post('/update', wrap(async (req, res) => {
  const body = req.body || {};
  const id = body.id;
  const list = await load();
  const i = list.findIndex((a) => a.id === id);
  if (i === -1) throw new HttpError(404, 'Aplikasi tidak ditemukan');
  const next = { id, ...clean(body), iv: Date.now() };
  if (list[i].catalog) next.catalog = list[i].catalog; // edit shortcut katalog tidak memutus tautannya
  // keepIcon: form tidak mengubah gambar custom yang sudah tersimpan
  if (body.keepIcon && !next.icon && isDataIcon(list[i].icon)) next.icon = list[i].icon;
  list[i] = next;
  iconCache.delete(id);
  await save(list);
  res.json({ ok: true });
}));

router.post('/delete', wrap(async (req, res) => {
  const id = (req.body || {}).id;
  const list = await load();
  const next = list.filter((a) => a.id !== id);
  if (next.length === list.length) throw new HttpError(404, 'Aplikasi tidak ditemukan');
  iconCache.delete(id);
  await save(next);
  res.json({ ok: true });
}));

module.exports = router;
