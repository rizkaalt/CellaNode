'use strict';
// Cella — web panel & server dashboard for Android (Termux). No root required.
require('dotenv').config();

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const FileStore = require('session-file-store')(session);
const { Server } = require('socket.io');
const notif = require('./lib/notif');

const { createAuth } = require('./lib/auth');
const monitor = require('./lib/monitor');
const filesRouter = require('./lib/files');
const photosRouter = require('./lib/photos');
const pm2Router = require('./lib/pm2');
const appsRouter = require('./lib/apps');
const systemRouter = require('./lib/system');
const wallpaperRouter = require('./lib/wallpaper');
const terminal = require('./lib/terminal');
const { createTunnel } = require('./lib/tunnel');
const { createLogsRouter } = require('./lib/logs');
const { createSettingsRouter } = require('./lib/settings');
const ssh = require('./lib/ssh');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const SESS_DIR = path.join(DATA_DIR, 'sessions');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const UPLOAD_DIR = path.join(ROOT, 'uploads');

// Required directories are created automatically
[SESS_DIR, LOG_DIR, path.join(UPLOAD_DIR, 'photos')].forEach((d) => fs.mkdirSync(d, { recursive: true }));

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS_HASH = (process.env.ADMIN_PASS_HASH || '').trim();

// Server refuses to start if the password hash is missing or malformed
if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(ADMIN_PASS_HASH)) {
  console.error('\n[Cella] ADMIN_PASS_HASH in .env is missing or invalid.');
  console.error('Generate a hash using this command and paste it into .env (use single quotes):\n');
  console.error(`  node -e "console.log(require('bcryptjs').hashSync(process.argv[1],10))" 'YOUR_PASSWORD'\n`);
  console.error(`  ADMIN_PASS_HASH='$2a$10$....'\n`);
  process.exit(1);
}

// SESSION_SECRET: use from .env, if empty generate one and save so sessions stay valid after restart
function loadSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) return process.env.SESSION_SECRET;
  const file = path.join(DATA_DIR, '.session-secret');
  try {
    const s = fs.readFileSync(file, 'utf8').trim();
    if (s.length >= 32) return s;
  } catch (e) { /* doesn't exist yet, create new */ }
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}

// Simple access log to data/logs/access.log (rotates when > 2MB)
const ACCESS_LOG = path.join(LOG_DIR, 'access.log');
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try {
    if (fs.existsSync(ACCESS_LOG) && fs.statSync(ACCESS_LOG).size > 2 * 1024 * 1024) {
      fs.renameSync(ACCESS_LOG, ACCESS_LOG + '.1');
    }
    fs.appendFileSync(ACCESS_LOG, line);
  } catch (e) { /* log failure shouldn't crash server */ }
  console.log(line.trim());
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

// Behind cloudflared (localhost), real client IP is taken from X-Forwarded-For
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');

const sessionMiddleware = session({
  name: 'cella.sid',
  store: new FileStore({ path: SESS_DIR, retries: 1, ttl: 7 * 24 * 3600, logFn: () => {} }),
  secret: loadSecret(),
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 3600 * 1000, httpOnly: true, sameSite: 'lax' },
});

const auth = createAuth({ user: ADMIN_USER, hash: ADMIN_PASS_HASH, log });
const tunnel = createTunnel(io, PORT);

app.use(express.json({ limit: '10mb' }));
app.use(sessionMiddleware);

// Basic security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// ---------- Pages ----------
app.get('/', (req, res) => {
  if (req.session && req.session.user) return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  res.redirect('/login.html');
});
// index.html and app.js only for logged-in users
app.get(['/index.html', '/app.js'], (req, res, next) => {
  if (req.session && req.session.user) return next();
  res.redirect('/login.html');
});
app.use(express.static(PUBLIC_DIR, { index: false }));

// ---------- API ----------
app.post('/api/login', auth.login);

// Bypass auth for login page to load wallpaper
app.use('/api/wallpaper', (req, res, next) => {
  if (req.method === 'GET') return wallpaperRouter(req, res, next);
  next(); // If POST (change wallpaper), pass to auth middleware below
});

// All /api/* below this requires login
app.use('/api', auth.requireAuth);

app.post('/api/logout', (req, res) => {
  auth.logout(req, res, (sid) => {
    // Disconnect sockets belonging to logged-out session
    for (const s of io.sockets.sockets.values()) {
      if (s.request.sessionID === sid) s.disconnect(true);
    }
  });
});
app.get('/api/me', (req, res) => res.json({ ok: true, user: req.session.user }));

app.use('/api/files', filesRouter);
app.use('/api/photos', photosRouter);
app.use('/api/pm2', pm2Router);
app.use('/api/apps', appsRouter);
app.use('/api/system', systemRouter);
app.use('/api/wallpaper', wallpaperRouter);
app.use('/api/tunnel', tunnel.router);
app.use('/api/notif', notif.router);
app.use('/api/logs', createLogsRouter(ACCESS_LOG));
app.use('/api/ssh', ssh.router);
app.use('/api/settings', createSettingsRouter({ auth, port: PORT, log }));


// Statistik via REST untuk aplikasi Android (dashboard web memakai Socket.IO).
// Cache 1 detik + satu pembacaan sekaligus, supaya beberapa klien tidak membebani HP server.
let statsCache = { at: 0, v: null, p: null };
app.get('/api/stats', async (req, res) => {
  try {
    if (!statsCache.v || Date.now() - statsCache.at > 1000) {
      if (!statsCache.p) statsCache.p = monitor.getStats().finally(() => { statsCache.p = null; });
      statsCache.v = await statsCache.p;
      statsCache.at = Date.now();
    }
    res.json({ ok: true, ...statsCache.v });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Gagal membaca statistik' });
  }
});

// Unmatched /api endpoints -> JSON, not HTML
app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'Endpoint not found' }));

// Media (photos/videos) are in MEDIA_DIR (default /sdcard/upload/photos). Requires login.
// express.static supports Range requests, so videos can be seeked.
app.use('/uploads/photos', auth.requireAuth, express.static(photosRouter.MEDIA_DIR, { index: false, dotfiles: 'deny' }));
// Other upload folders inside project: requires login before static
app.use('/uploads', auth.requireAuth, express.static(UPLOAD_DIR, { index: false, dotfiles: 'deny' }));

// Final error handler
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: 'Body too large' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: 'Invalid JSON' });
  }
  console.error(err);
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
  res.status(500).type('text/plain').send('Server error');
});

// ---------- Socket.IO ----------
// Session is shared with Socket.IO
io.engine.use(sessionMiddleware);

io.use((socket, next) => {
  const req = socket.request;
  // Reject cross-origin connections (prevent cross-site websocket hijacking to terminal)
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return next(new Error('Origin rejected'));
    } catch (e) {
      return next(new Error('Invalid origin'));
    }
  }
  if (req.session && req.session.user) return next();
  next(new Error('unauthorized'));
});

// Monitoring loop: only runs when clients are connected
let statsTimer = null;
let statsBusy = false;

function startStats() {
  if (statsTimer) return;
  statsTimer = setInterval(async () => {
    if (statsBusy) return;
    statsBusy = true;
    try {
      io.to('stats').emit('stats', await monitor.getStats());
    } catch (e) { /* skip this tick */ }
    statsBusy = false;
  }, 2000);
}

function stopStatsIfIdle() {
  if (statsTimer && io.engine.clientsCount === 0) {
    clearInterval(statsTimer);
    statsTimer = null;
  }
}

io.on('connection', (socket) => {
  socket.join('stats');
  startStats();
  monitor.getStats().then((s) => socket.emit('stats', s)).catch(() => {});
  socket.emit('tunnel:status', tunnel.status());
  terminal.attach(socket);
  socket.on('disconnect', () => setTimeout(stopStatsIfIdle, 100));
});

// ---------- Start & shutdown ----------
server.listen(PORT, HOST, () => {
  log(`Cella running at http://${HOST}:${PORT}`);
  notif.start();
  tunnel.autostart();
  ssh.startWatchdog(log); // SSH selalu nyala
});

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `[Cella] Port ${PORT} is already in use.` : e);
  process.exit(1);
});

function shutdown() {
  terminal.killAll();
  tunnel.shutdown();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => {
  terminal.killAll();
  tunnel.shutdown();
});
process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));