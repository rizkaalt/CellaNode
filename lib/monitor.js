'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { HOME, childEnv, which, sharedStorage } = require('./env');

// Tanpa root: sejak Android 8 aplikasi biasa tidak boleh membaca /proc/stat, dan Android 10+
// membatasi sebagian /sys dan /proc/net. Karena itu setiap sumber data punya beberapa fallback,
// dan data yang memang tidak bisa dibaca dikirim sebagai null (frontend menyembunyikan atau menampilkan "-").
let si = null;
try { si = require('systeminformation'); } catch (e) { si = null; }

const cache = {
  cpuName: null,
  cores: 0,
  android: null,
  diskList: { at: 0, v: null },
  battery: { at: 0, v: null },
};
const DISK_TTL    = 15 * 1000;
const BATTERY_TTL = 10 * 1000;
const ANDROID_TTL = 10 * 60 * 1000;

function readText(p) {
  try { return fs.readFileSync(p, 'utf8').trim(); } catch (e) { return null; }
}
function readNum(p) {
  const t = readText(p);
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
function round1(n) { return Math.round(n * 10) / 10; }

// ---------- CPU ----------
// Urutan sumber data, dari yang paling akurat. Semuanya jalan tanpa root:
//   total : /proc/stat -> /proc/uptime (waktu idle gabungan) -> rata-rata per core -> proses Termux
//   core  : /proc/stat -> cpuidle (waktu idle per core) -> estimasi dari frekuensi -> kosong
// Frekuensi, governor, dan jumlah core dibaca terpisah, jadi daftar core tetap tampil
// walaupun pemakaian per core tidak bisa diukur.
const CPU_SYS = '/sys/devices/system/cpu';
const CPU_MIN_INTERVAL = 800; // ms, beberapa klien sekaligus tidak boleh mengecilkan jendela ukur

function firstNum(paths) {
  for (const p of paths) {
    const n = readNum(p);
    if (n !== null) return n;
  }
  return null;
}
function clampPct(n) { return Math.max(0, Math.min(100, round1(n))); }

function coreCount() {
  if (cache.cores) return cache.cores;
  let n = 0;
  const present = readText(`${CPU_SYS}/present`); // mis. "0-7"
  const m = present && present.match(/^(\d+)-(\d+)$/);
  if (m) n = Number(m[2]) - Number(m[1]) + 1;
  if (!n) { try { n = os.cpus().length; } catch (e) { n = 0; } }
  if (!n) { try { if (typeof os.availableParallelism === 'function') n = os.availableParallelism(); } catch (e) { /* lanjut */ } }
  cache.cores = n || 1;
  return cache.cores;
}

let procStatReadable = null;
function canReadProcStat() {
  if (procStatReadable === null) procStatReadable = readText('/proc/stat') !== null;
  return procStatReadable;
}

// -- sumber 1: /proc/stat (root, Android 7-, atau ROM yang mengizinkan)
let prevTimes = null;
function cpuTimesNow() {
  return os.cpus().map((c) => {
    const t = c.times;
    return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
  });
}
function cpuFromOs() {
  const now = cpuTimesNow();
  const prev = prevTimes;
  prevTimes = now;
  if (!prev || prev.length !== now.length || now.length === 0) {
    return { usage: 0, cores: now.map(() => 0) };
  }
  const cores = now.map((c, i) => {
    const dTotal = c.total - prev[i].total;
    const dIdle  = c.idle  - prev[i].idle;
    return dTotal > 0 ? round1((1 - dIdle / dTotal) * 100) : 0;
  });
  const usage = cores.length ? round1(cores.reduce((a, b) => a + b, 0) / cores.length) : 0;
  return { usage, cores };
}

// -- sumber 2: /proc/uptime. Kolom ke-2 = total waktu idle SEMUA core (detik).
// Bisa dibaca aplikasi biasa walau /proc/stat diblokir.
let prevUptime = null;
function cpuFromUptime(count) {
  const t = readText('/proc/uptime');
  if (!t) return null;
  const f = t.split(/\s+/).map(Number);
  if (!Number.isFinite(f[0]) || !Number.isFinite(f[1])) return null;
  const prev = prevUptime;
  prevUptime = { up: f[0], idle: f[1] };
  if (!prev) return { usage: 0, warm: true };
  const dUp = f[0] - prev.up;
  const dIdle = f[1] - prev.idle;
  if (dUp <= 0 || dIdle < 0) return { usage: 0, warm: true };
  return { usage: clampPct((1 - dIdle / (dUp * count)) * 100) };
}

// -- sumber 3: cpuidle. Waktu (mikrodetik) yang dihabiskan tiap core di semua state idle.
let prevIdle = null;
function cpuIdleNow(count) {
  const vals = [];
  let any = false;
  for (let i = 0; i < count; i++) {
    const dir = `${CPU_SYS}/cpu${i}/cpuidle`;
    let names;
    try { names = fs.readdirSync(dir).filter((n) => /^state\d+$/.test(n)); } catch (e) { vals.push(null); continue; }
    let sum = 0; let ok = false;
    for (const s of names) {
      const v = readNum(`${dir}/${s}/time`);
      if (v !== null) { sum += v; ok = true; }
    }
    vals.push(ok ? sum : null);
    if (ok) any = true;
  }
  return any ? vals : null;
}
function cpuFromCpuidle(count) {
  const vals = cpuIdleNow(count);
  const now = Date.now();
  if (!vals) return null;
  const prev = prevIdle;
  prevIdle = { t: now, vals };
  if (!prev) return { cores: vals.map(() => null), warm: true };
  const wallUs = (now - prev.t) * 1000;
  if (wallUs <= 0) return { cores: vals.map(() => null), warm: true };
  const cores = vals.map((v, i) => {
    const p = prev.vals[i];
    if (v === null || p === null || p === undefined || v < p) return null;
    return clampPct((1 - (v - p) / wallUs) * 100);
  });
  return { cores };
}

// -- sumber 4: proses milik Termux sendiri (/proc/<pid>/stat), dibagi jumlah core.
// Hanya CPU yang dipakai proses Termux, jadi ini pilihan terakhir.
let prevProc = null;
function procCpuTicks() {
  let total = 0;
  let names;
  try { names = fs.readdirSync('/proc'); } catch (e) { return null; }
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    let t;
    try { t = fs.readFileSync(`/proc/${n}/stat`, 'utf8'); } catch (e) { continue; }
    const rest = t.slice(t.lastIndexOf(')') + 2).split(' '); // setelah "(nama)"
    const ut = Number(rest[11]);
    const st = Number(rest[12]);
    if (Number.isFinite(ut) && Number.isFinite(st)) total += ut + st;
  }
  return total;
}
function cpuFromProcs(count) {
  const ticks = procCpuTicks();
  const now = Date.now();
  const prev = prevProc;
  prevProc = { ticks, now };
  if (ticks === null || !prev || now <= prev.now || ticks < prev.ticks) return 0;
  const cpuSec = (ticks - prev.ticks) / 100;               // CLK_TCK = 100 di Linux/Android
  const wall = (now - prev.now) / 1000;
  return clampPct((cpuSec / (wall * count)) * 100);
}

// -- frekuensi, governor (per core, dengan cadangan lewat folder policyN)
function cpuFreqs(count) {
  const policy = {};
  const pdir = `${CPU_SYS}/cpufreq`;
  try {
    for (const d of fs.readdirSync(pdir)) {
      if (!/^policy\d+$/.test(d)) continue;
      const rel = readText(`${pdir}/${d}/related_cpus`) || readText(`${pdir}/${d}/affected_cpus`) || '';
      for (const n of rel.split(/\s+/)) if (/^\d+$/.test(n)) policy[Number(n)] = `${pdir}/${d}`;
    }
  } catch (e) { /* tidak ada */ }

  const out = [];
  for (let i = 0; i < count; i++) {
    const dirs = [`${CPU_SYS}/cpu${i}/cpufreq`];
    if (policy[i]) dirs.push(policy[i]);
    const num = (names) => firstNum([].concat(...dirs.map((d) => names.map((n) => `${d}/${n}`))));
    const cur = num(['scaling_cur_freq', 'cpuinfo_cur_freq']);
    const max = num(['cpuinfo_max_freq', 'scaling_max_freq']);
    const min = num(['cpuinfo_min_freq', 'scaling_min_freq']);
    let governor = null;
    for (const d of dirs) { governor = readText(`${d}/scaling_governor`); if (governor) break; }
    out.push({
      idx: i,
      curMhz: cur ? Math.round(cur / 1000) : null,
      maxMhz: max ? Math.round(max / 1000) : null,
      minMhz: min ? Math.round(min / 1000) : null,
      governor: governor || null,
    });
  }
  return out;
}
// Perkiraan beban dari frekuensi: governor menaikkan frekuensi saat core sibuk.
function loadFromFreq(f) {
  if (!f || !f.curMhz || !f.maxMhz) return null;
  const min = f.minMhz && f.minMhz < f.maxMhz ? f.minMhz : 0;
  return clampPct(((f.curMhz - min) / (f.maxMhz - min)) * 100);
}

let lastCpu = { at: 0, v: null };
async function getCpu() {
  const now = Date.now();
  if (lastCpu.v && now - lastCpu.at < CPU_MIN_INTERVAL) return lastCpu.v;

  const count = coreCount();
  const freqs = cpuFreqs(count);
  let usage = null;
  let cores = null;      // array beban per core (angka atau null)
  let source = null;
  let coreSource = null;

  // 1. /proc/stat
  if (canReadProcStat()) {
    if (si) {
      try {
        const l = await si.currentLoad();
        if (l && Number.isFinite(l.currentLoad) && Array.isArray(l.cpus) && l.cpus.length) {
          usage = round1(l.currentLoad);
          cores = l.cpus.map((c) => round1(c.load || 0));
        }
      } catch (e) { /* fallback */ }
    }
    if (usage === null) {
      const r = cpuFromOs();
      usage = r.usage; cores = r.cores;
    }
    source = 'proc-stat'; coreSource = 'proc-stat';
  } else {
    // 2. total dari /proc/uptime
    const up = cpuFromUptime(count);
    if (up) { usage = up.usage; source = 'uptime'; }

    // 3. per core dari cpuidle, 4. kalau tidak ada: estimasi dari frekuensi
    const ci = cpuFromCpuidle(count);
    if (ci && ci.cores.some((v) => v !== null)) {
      cores = ci.cores; coreSource = 'cpuidle';
    }
    const fromFreq = freqs.map(loadFromFreq);
    if (!cores || cores.every((v) => v === null)) {
      if (fromFreq.some((v) => v !== null)) { cores = fromFreq; coreSource = 'freq'; }
    } else {
      // core yang belum punya data cpuidle diisi dari frekuensi
      cores = cores.map((v, i) => (v === null ? fromFreq[i] : v));
    }

    if (usage === null) {
      const known = (cores || []).filter((v) => v !== null);
      if (known.length) { usage = round1(known.reduce((a, b) => a + b, 0) / known.length); source = coreSource; }
      else { usage = cpuFromProcs(count); source = 'procs'; }
    }
  }

  const detailed = [];
  for (let i = 0; i < count; i++) {
    detailed.push({ load: cores && cores[i] !== undefined ? cores[i] : null, ...(freqs[i] || {}) });
  }
  const estimated = source !== 'proc-stat' && source !== 'uptime' && source !== 'cpuidle';
  const v = {
    usage,
    cores: cores || [],
    detailed,
    count,
    limited: source !== 'proc-stat',
    estimated: estimated || coreSource === 'freq',
    source, coreSource,
  };
  lastCpu = { at: now, v };
  return v;
}
function getCpuName() {
  if (cache.cpuName) return cache.cpuName;
  let name = null;
  const info = readText('/proc/cpuinfo');
  if (info) {
    const m = info.match(/^Hardware\s*:\s*(.+)$/m) || info.match(/^model name\s*:\s*(.+)$/m);
    if (m) name = m[1].trim();
  }
  if (!name) {
    const c = os.cpus();
    name = c && c[0] ? c[0].model.trim() : null;
  }
  cache.cpuName = name || 'Unknown CPU';
  return cache.cpuName;
}

// ---------- RAM ----------
function parseMeminfo() {
  const t = readText('/proc/meminfo');
  if (!t) return null;
  const map = {};
  for (const line of t.split('\n')) {
    const m = line.match(/^(\w+):\s+(\d+)\s*kB/i);
    if (m) map[m[1]] = Number(m[2]) * 1024;
  }
  return map;
}
async function getMem() {
  const mi = parseMeminfo();
  if (mi) {
    const total = mi.MemTotal || 0;
    const available = mi.MemAvailable || (mi.MemFree + (mi.Cached || 0) + (mi.Buffers || 0));
    const used = total - available;
    const swapTotal = mi.SwapTotal || 0;
    const swapFree  = mi.SwapFree  || 0;
    const swapUsed  = swapTotal - swapFree;
    return {
      used, total, available, free: mi.MemFree || 0, buffers: mi.Buffers || 0, cached: mi.Cached || 0,
      swapUsed, swapTotal, swapFree,
      percent: total > 0 ? round1((used / total) * 100) : 0,
      swapPercent: swapTotal > 0 ? round1((swapUsed / swapTotal) * 100) : 0,
    };
  }
  let total = os.totalmem();
  let used  = total - os.freemem();
  return {
    used, total, available: total - used, free: os.freemem(), buffers: 0, cached: 0,
    swapUsed: 0, swapTotal: 0, swapFree: 0,
    percent: total > 0 ? round1((used / total) * 100) : 0, swapPercent: 0,
  };
}

// ---------- Disk / Storage ----------
// Pakai statfs pada folder yang pasti bisa diakses Termux (tanpa root):
//  - Internal : ~/storage/shared (setelah termux-setup-storage), atau HOME Termux
//  - SD Card  : /storage/<UUID> kalau ada
function statfsPath(p) {
  try {
    const st = fs.statfsSync(p);
    const total = st.blocks * st.bsize;
    const avail = st.bavail * st.bsize;
    const used = total - st.bfree * st.bsize;
    if (!Number.isFinite(total) || total <= 0) return null;
    return { total, used, avail, percent: round1((used / total) * 100) };
  } catch (e) {
    return null;
  }
}

function dfPath(p) {
  return new Promise((resolve) => {
    execFile('df', ['-kP', p], { timeout: 4000 }, (err, stdout) => {
      if (err) return resolve(null);
      const parts = String(stdout).trim().split('\n').slice(1)[0];
      const f = parts && parts.trim().split(/\s+/);
      if (!f || f.length < 6) return resolve(null);
      const total = Number(f[1]) * 1024;
      const used = Number(f[2]) * 1024;
      const avail = Number(f[3]) * 1024;
      if (!Number.isFinite(total) || total <= 0) return resolve(null);
      resolve({ total, used, avail, percent: round1((used / total) * 100) });
    });
  });
}

async function diskOf(p) {
  return statfsPath(p) || (await dfPath(p));
}

function sdCardPaths() {
  const out = [];
  try {
    for (const n of fs.readdirSync('/storage')) {
      if (n === 'emulated' || n === 'self') continue;
      out.push(path.join('/storage', n));
    }
  } catch (e) { /* tidak bisa dibaca */ }
  return out;
}

async function getAllDisks() {
  const now = Date.now();
  if (cache.diskList.v && now - cache.diskList.at < DISK_TTL) return cache.diskList.v;

  const out = [];
  const internal = (await diskOf(sharedStorage() || HOME)) || (await diskOf(HOME));
  if (internal) out.push({ key: 'internal', label: 'Internal', ...internal });

  for (const p of sdCardPaths()) {
    const d = await diskOf(p);
    if (d && (!internal || d.total !== internal.total)) { out.push({ key: 'sdcard', label: 'SD Card', ...d }); break; }
  }
  cache.diskList = { at: now, v: out };
  return out;
}

// ---------- Baterai ----------
function batterySysfs() {
  const base = '/sys/class/power_supply/battery';
  const cap = readNum(base + '/capacity');
  if (cap === null) return null;
  const status = readText(base + '/status') || '';
  let temp = null;
  const t = readNum(base + '/temp');
  if (t !== null && t !== 0) temp = Math.abs(t) > 200 ? round1(t / 10) : t;
  const voltage = readNum(base + '/voltage_now');
  const current = readNum(base + '/current_now');
  return {
    percent: cap,
    charging: /^(charging|full)$/i.test(status),
    status: status || 'Unknown',
    temp,
    voltageV: voltage ? round1(voltage / 1e6) : null,
    currentA: current ? round1(current / 1e6) : null,
    health: readText(base + '/health') || null,
  };
}
function termuxJson(cmd, timeout = 4000) {
  return new Promise((resolve) => {
    const bin = which(cmd);
    if (!bin) return resolve(null);
    execFile(bin, [], { timeout, env: childEnv(), maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(String(stdout))); } catch (e) { resolve(null); }
    });
  });
}

// termux-battery-status (paket termux-api) bekerja di semua HP tanpa root.
async function batteryTermux() {
  const j = await termuxJson('termux-battery-status');
  if (!j || !Number.isFinite(Number(j.percentage))) return null;
  const status = String(j.status || '');
  const cur = Number(j.current);
  return {
    percent: Number(j.percentage),
    charging: /^(charging|full)$/i.test(status),
    status: status || 'Unknown',
    temp: Number.isFinite(Number(j.temperature)) ? round1(Number(j.temperature)) : null,
    voltageV: null,
    currentA: Number.isFinite(cur) && cur !== 0 ? round1(cur / 1e6) : null,
    health: j.health ? String(j.health) : null,
  };
}

async function getBattery() {
  const now = Date.now();
  if (cache.battery.at && now - cache.battery.at < BATTERY_TTL) return cache.battery.v;
  let v = await batteryTermux();
  if (!v) v = batterySysfs();
  if (!v && si) {
    try {
      const b = await si.battery();
      if (b && b.hasBattery) {
        v = { percent: Number(b.percent), charging: !!b.isCharging, status: b.isCharging ? 'Charging' : 'Discharging', temp: null, voltageV: null, currentA: null, health: null };
      }
    } catch (e) {}
  }
  cache.battery = { at: now, v };
  return v;
}

// ---------- Suhu ----------
function normalizeTemp(raw) {
  let v = Number(raw);
  if (!Number.isFinite(v)) return null;
  if (Math.abs(v) >= 1000) v = v / 1000;
  else if (Math.abs(v) > 150) v = v / 10;
  if (v <= 0 || v > 150) return null;
  return round1(v);
}
// Hanya mengembalikan sensor yang benar-benar terdeteksi. Tidak ada tebakan: kalau sensor SoC/CPU
// tidak bisa dibaca (umum di Android 10+ tanpa root), nilainya null dan frontend menyembunyikan barisnya.
const THERMAL_SKIP = /batt|charg|usb|bms|skin|quiet|wifi|wlan|modem|mdm|pa[-_]?therm|flash|camera|display|lcd|pmic|pm\d|gpu|npu|dsp|video|ddr|mem/i;
function getThermal() {
  const dir = '/sys/class/thermal';
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.startsWith('thermal_zone')); } catch (e) { return { soc: null, cpu: null, zones: [] }; }
  const zones = [];
  for (const n of names) {
    const raw = readText(`${dir}/${n}/temp`);
    if (raw === null) continue;
    const c = normalizeTemp(raw);
    if (c === null) continue;
    zones.push({ name: readText(`${dir}/${n}/type`) || n, c });
  }
  const usable = zones.filter((z) => !THERMAL_SKIP.test(z.name));
  const cpuZone = usable.find((z) => /cpu|cluster|big|little|prime|tsens_tz_sensor[1-9]|mtktscpu/i.test(z.name));
  const socZone = usable.find((z) => /soc|ap_therm|tsens_tz_sensor0|xo_therm|mtktsap|mtk-?soc|board|^thermal_zone0$/i.test(z.name));
  // Kalau SoC dan CPU menunjuk sensor yang sama, tampilkan sekali saja (sebagai SoC).
  const same = socZone && cpuZone && socZone === cpuZone;
  return { soc: socZone ? socZone.c : null, cpu: !same && cpuZone ? cpuZone.c : null, zones };
}

// ---------- Jaringan ----------
function procNetDev() {
  const t = readText('/proc/net/dev');
  const map = {};
  if (!t) return map;
  for (const line of t.split('\n').slice(2)) {
    const m = line.trim().match(/^([^:]+):\s*(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(\d+)/);
    if (m) map[m[1]] = { rx: Number(m[2]), tx: Number(m[3]) };
  }
  return map;
}
function netIfaces() {
  const out = [];
  let ifs = {};
  try { ifs = os.networkInterfaces() || {}; } catch (e) { ifs = {}; }
  const dev = procNetDev();
  for (const name of Object.keys(ifs)) {
    const statDir = `/sys/class/net/${name}/statistics`;
    const rx = readNum(`${statDir}/rx_bytes`) ?? (dev[name] ? dev[name].rx : null);
    const tx = readNum(`${statDir}/tx_bytes`) ?? (dev[name] ? dev[name].tx : null);
    for (const a of ifs[name] || []) {
      if (a.family === 'IPv4' && !a.internal) {
        out.push({ iface: name, ip: a.address, rxBytes: rx, txBytes: tx });
      }
    }
  }
  return out;
}

// ---------- Android build info (terdeteksi otomatis, bukan hardcode) ----------
function getAndroid() {
  if (cache.android && Date.now() - cache.android.at < ANDROID_TTL) return Promise.resolve(cache.android.v);
  return new Promise((resolve) => {
    execFile('getprop', [], { timeout: 3000 }, (err, stdout) => {
      const out = {};
      if (!err && stdout) {
        for (const line of String(stdout).split('\n')) {
          const m = line.match(/^\[([^\]]+)\]:\s*\[([^\]]*)\]/);
          if (m) out[m[1]] = m[2];
        }
      }
      const g = (k) => out[k] || null;
      const info = {
        release: g('ro.build.version.release'),
        sdk: g('ro.build.version.sdk'),
        patch: g('ro.build.version.security_patch'),
        model: g('ro.product.model'),
        brand: g('ro.product.brand'),
        manufacturer: g('ro.product.manufacturer'),
        abi: g('ro.product.cpu.abi'),
        soc: g('ro.board.platform') || g('ro.hardware'),
        kernel: os.release(),
      };
      cache.android = { at: Date.now(), v: info };
      resolve(info);
    });
  });
}

// ---------- Gabungan ----------
async function getStats() {
  const [cpu, mem, disks, battery, android] = await Promise.all([
    getCpu().catch(() => ({ usage: 0, cores: [], detailed: [], count: coreCount(), limited: true, estimated: true })),
    getMem().catch(() => null),
    getAllDisks().catch(() => []),
    getBattery().catch(() => null),
    getAndroid().catch(() => null),
  ]);

  return {
    ts: Date.now(),
    cpu: { ...cpu, name: getCpuName(), count: cpu.count || coreCount() },
    mem,
    disks,
    battery,
    temps: getThermal(),
    net: netIfaces(),
    port: Number(process.env.PORT) || 8080,
    uptime: os.uptime(),
    load: os.loadavg().map(round1),
    host: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`,
    android,
  };
}
module.exports = { getStats, normalizeTemp };