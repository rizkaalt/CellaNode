/* Cella — frontend (vanilla JS, no build step) */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  function h(tag, props) {
    var el = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'className') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return el;
  }

  async function api(url, opts) {
    var o = Object.assign({ credentials: 'same-origin' }, opts || {});
    if (o.json !== undefined) {
      o.method = o.method || 'POST';
      o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
      o.body = JSON.stringify(o.json);
      delete o.json;
    }
    var res;
    try {
      res = await fetch(url, o);
    } catch (e) {
      throw new Error('Cannot connect to server');
    }
    if (res.status === 401) {
      location.href = '/login.html';
      throw new Error('Session expired');
    }
    var data;
    try {
      data = await res.json();
    } catch (e) {
      throw new Error('Invalid response (' + res.status + ')');
    }
    if (!data.ok) throw new Error(data.error || 'Failed (' + res.status + ')');
    return data;
  }

  function fmtBytes(n) {
    if (n === null || n === undefined || isNaN(n)) return '-';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + u[i];
  }

  function fmtDur(sec) {
    sec = Math.floor(sec);
    var d = Math.floor(sec / 86400);
    var hh = Math.floor((sec % 86400) / 3600);
    var m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + 'd ' + hh + 'h ' + m + 'm';
    if (hh > 0) return hh + 'h ' + m + 'm';
    if (m > 0) return m + 'm ' + (sec % 60) + 's';
    return sec + 's';
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtTime(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg' + (kind ? ' ' + kind : '') + (el.classList.contains('grow') ? ' grow' : '');
  }

  var ANSI_RE = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*\x07/g;
  function cleanTerm(s) {
    return s.replace(ANSI_RE, '').replace(/\r\n/g, '\n').replace(/\r(?!\n)/g, '\n');
  }

  function joinPath(dir, name) {
    return dir.charAt(dir.length - 1) === '/' ? dir + name : dir + '/' + name;
  }

  // ====================================================================
  // Tabs
  // ====================================================================
  var TABS = ['dashboard', 'apps', 'notif', 'photos', 'files', 'terminal', 'pm2', 'logs'];
  var currentTab = null;
  var tabTimer = null;

  var onEnter = {
    dashboard: function () { if (lastStats) renderStats(lastStats); },
    apps: function () { apps.load(); tabTimer = setInterval(apps.load, 10000); },
    photos: function () { photos.enter(); },
    notif: function () { nf.load(); tabTimer = setInterval(nf.load, 5000); },
    files: function () { fm.enter(); },
    terminal: function () { term.enter(); },
    pm2: function () { pm2.load(); tabTimer = setInterval(pm2.load, 5000); },
    logs: function () { logs.enter(); }
  };

  function showTab(name) {
    // Alamat lama (#tunnel) dan #settings membuka menu Settings
    if (name === 'settings' || name === 'tunnel') {
      if (!currentTab) showTab('dashboard');
      settings.open(name === 'tunnel' ? 'net' : 'akun');
      return;
    }
    if (TABS.indexOf(name) === -1) name = 'dashboard';
    // Tab yang sama sudah aktif: jangan nyalakan ulang animasi / muat ulang data
    if (name === currentTab && $('tab-' + name).classList.contains('active')) { closeSheet(); return; }
    currentTab = name;
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    // Dashboard = tampilan home; halaman lain memakai header + navigasi bawah gaya baru
    document.body.setAttribute('data-view', name === 'dashboard' ? 'home' : 'page');
    TABS.forEach(function (t) { $('tab-' + t).classList.toggle('active', t === name); });
    var nav = $('lz-nav');
    Array.prototype.forEach.call(nav.children, function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('active', on);
      if (on) nav.scrollLeft = b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2;
    });
    closeSheet();
    if (tabTimer) { clearInterval(tabTimer); tabTimer = null; }
    if (onEnter[name]) onEnter[name]();
    window.scrollTo(0, 0);
  }

  // Tile Applications, brand di header, dll memakai atribut data-go
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-go]') : null;
    if (!el) return;
    var g = el.getAttribute('data-go');
    if (g === 'settings') settings.open('akun'); else showTab(g);
  });

  // Modal terbuka = halaman di belakangnya tidak ikut scroll (mencegah sisa area yang tidak gelap)
  (function () {
    var root = document.documentElement;
    function sync() {
      var open = false;
      Array.prototype.forEach.call(document.querySelectorAll('.overlay'), function (o) { if (!o.hidden) open = true; });
      root.classList.toggle('modal-open', open);
    }
    new MutationObserver(sync).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    sync();
  })();

  $('lz-nav').addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-tab]') : null;
    if (b) showTab(b.getAttribute('data-tab'));
  });
  window.addEventListener('hashchange', function () {
    var t = location.hash.slice(1);
    if (t && t !== currentTab) showTab(t);
  });

  async function doLogout() {
    try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* logout anyway */ }
    location.href = '/login.html';
  }
  $('logout').addEventListener('click', doLogout);
  $('open-settings').addEventListener('click', function () { settings.open('akun'); });

  // ---- Utilitas UI bersama: ikon, bottom sheet, salin ----
  function ico(name, cls) {
    var NS = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('class', cls || 'ico-s');
    var u = document.createElementNS(NS, 'use');
    u.setAttribute('href', '#i-' + name);
    s.appendChild(u);
    return s;
  }
  function openSheet(title, entries) {
    var box = $('sheet-box');
    box.textContent = '';
    box.appendChild(h('div', { className: 'st', text: title }));
    entries.forEach(function (en) {
      box.appendChild(h('button', {
        type: 'button', className: en.cls || '',
        onclick: function () { closeSheet(); en.fn(); }
      }, ico(en.icon), en.label));
    });
    $('sheet').hidden = false;
  }
  function closeSheet() { $('sheet').hidden = true; }
  $('sheet').addEventListener('click', function (e) { if (e.target === $('sheet')) closeSheet(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });

  // navigator.clipboard hanya ada di HTTPS; panel biasanya dibuka lewat http://IP-LAN
  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, t.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      ok ? resolve() : reject(new Error('copy failed'));
    });
  }
  function fmtShort(ms) {
    var d = new Date(ms); var n = new Date();
    var base = pad(d.getDate()) + '/' + pad(d.getMonth() + 1);
    return d.getFullYear() === n.getFullYear() ? base + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) : base + '/' + String(d.getFullYear()).slice(2);
  }

  // ====================================================================
  // Socket.IO + Dashboard
  // ====================================================================
  var socket = io({ transports: ['websocket', 'polling'] });

  socket.on('connect', function () {
    $('conn-dot').className = 'dot on';
    $('conn-txt').textContent = 'online';
    if (term.opened) {
      term.write('\n[connection restored, restarting shell]\n', 'err');
      socket.emit('term:open');
    }
  });
  socket.on('disconnect', function () {
    $('conn-dot').className = 'dot';
    $('conn-txt').textContent = 'offline';
  });
  socket.on('connect_error', function (err) {
    $('conn-dot').className = 'dot';
    $('conn-txt').textContent = 'offline';
    if (err && err.message === 'unauthorized') location.href = '/login.html';
  });

  function setBar(el, pct) {
    if (!el) return;
    pct = Math.max(0, Math.min(100, pct || 0));
    el.style.width = pct + '%';
    el.className = pct >= 90 ? 'hot' : pct >= 70 ? 'warn' : '';
  }
  function tempText(v) { return v === null || v === undefined ? '-' : v.toFixed(1) + ' °C'; }

  // Gauge melingkar (keliling lingkaran r=40 -> 251.2)
  function setGauge(el, pct) {
    if (!el) return;
    pct = Math.max(0, Math.min(100, pct || 0));
    el.style.strokeDashoffset = 251.2 - (pct / 100) * 251.2;
    el.setAttribute('class', 'g-fill' + (pct >= 90 ? ' hot' : pct >= 70 ? ' warn' : ''));
  }
  // Strip statistik kecil (desktop): data-v = teks, data-bar = progress bar
  // mode: 'high' (default: makin tinggi makin buruk), 'low' (baterai: makin rendah makin buruk),
  //       'temp' (ambang suhu), 'ok' (selalu normal, mis. baterai sedang mengisi)
  function setChip(key, text, pct, mode) {
    var v = document.querySelector('[data-v="' + key + '"]');
    if (v) v.textContent = text;
    var b = document.querySelector('[data-bar="' + key + '"]');
    if (!b) return;
    pct = Math.max(0, Math.min(100, pct || 0));
    b.style.width = pct + '%';
    var cls = '';
    if (mode === 'low') cls = pct <= 15 ? 'hot' : pct <= 30 ? 'warn' : '';
    else if (mode === 'temp') cls = pct >= 75 ? 'hot' : pct >= 60 ? 'warn' : '';
    else if (mode !== 'ok') cls = pct >= 90 ? 'hot' : pct >= 70 ? 'warn' : '';
    b.className = cls;
  }
  var prevNet = null;
  function fmtRate(n) {
    if (!isFinite(n) || n < 0) n = 0;
    if (n < 1024) return Math.round(n) + ' B/s';
    if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB/s';
    return (n / 1048576).toFixed(1) + ' MB/s';
  }

  var lastStats = null; var lastRender = 0;
  function renderStats(s) {
    // 1. RAM & ZRAM
    if (s.mem) {
      var pct = s.mem.percent || 0;
      if ($('mem-val')) $('mem-val').textContent = pct.toFixed(0);
      if ($('ram-total')) $('ram-total').textContent = fmtBytes(s.mem.total);
      if ($('ram-used')) $('ram-used').textContent = fmtBytes(s.mem.used) + ' Used';
      if ($('ram-free')) $('ram-free').textContent = fmtBytes(s.mem.available) + ' Free';
      
      setGauge($('ram-circle'), pct);
      setBar($('mem-bar'), pct);
      setChip('ram', pct.toFixed(0) + '%', pct);

      if (s.mem.swapTotal > 0) {
        if ($('zram-wrap')) $('zram-wrap').hidden = false;
        var zPct = s.mem.swapPercent || 0;
        if ($('zram-text')) $('zram-text').textContent = fmtBytes(s.mem.swapUsed) + ' / ' + fmtBytes(s.mem.swapTotal);
        setBar($('zram-bar'), zPct);
      } else {
        if ($('zram-wrap')) $('zram-wrap').hidden = true;
      }
    }

    // 2. CPU
    if (s.cpu) {
      var usage = s.cpu.usage || 0;
      if ($('cpu-total-load')) $('cpu-total-load').textContent = usage.toFixed(1);
      if ($('cpu-val')) $('cpu-val').textContent = usage.toFixed(0);
      setGauge($('cpu-circle'), usage);
      setChip('cpu', usage.toFixed(0) + '%', usage);
      var box = $('cpu-cores');

      var cores = s.cpu.detailed || (s.cpu.cores || []).map(function(c){ return {load: c, curMhz: 0}; });
      if ($('cpu-info')) {
        var avgMhz = 0;
        cores.forEach(function (c) { avgMhz = Math.max(avgMhz, c.curMhz || c.maxMhz || 0); });
        $('cpu-info').textContent = (cores.length || s.cpu.count)
          ? (cores.length || s.cpu.count) + ' core' + (avgMhz > 0 ? ' - ' + avgMhz + ' MHz' : '') + (s.cpu.estimated ? ' (est.)' : '')
          : 'Core info not detected';
      }
      
      if (box && box.children.length !== cores.length) {
        box.textContent = '';
        cores.forEach(function(c, i) {
          box.appendChild(h('div', { className: 'cpu-box' },
            h('div', { className: 'cb-head' },
              h('span', { text: 'C' + i }),
              h('span', { id: 'core-pct-'+i, text: '0%' })
            ),
            h('div', { className: 'cb-freq', id: 'core-freq-'+i, text: '-' }),
            h('div', { className: 'bar' }, h('i', { id: 'core-bar-'+i }))
          ));
        });
      }
      cores.forEach(function(c, i) {
        var mhz = c.curMhz || c.maxMhz || 0;
        var known = c.load !== null && c.load !== undefined && isFinite(c.load);
        if ($('core-freq-' + i)) $('core-freq-' + i).textContent = mhz > 0 ? mhz + ' MHz' : (c.governor || '-');
        if ($('core-pct-' + i)) $('core-pct-' + i).textContent = known ? c.load.toFixed(0) + '%' : '-';
        if ($('core-bar-' + i)) setBar($('core-bar-' + i), known ? c.load : 0);
      });
    }

    // 3. Storage
    if (Array.isArray(s.disks) && s.disks.length > 0) {
      var int = s.disks.find(function(d){ return d.key === 'internal' || d.mount === '/storage/emulated/0'; }) || s.disks[0];
      if (int) {
        var dp = int.percent || 0;
        if ($('disk-val')) $('disk-val').textContent = dp.toFixed(0) + '%';
        setBar($('disk-bar'), dp);
        var usedB = (int.used !== undefined && int.used !== null) ? int.used : (int.total - int.avail);
        if ($('disk-sub')) $('disk-sub').textContent = 'Used: ' + fmtBytes(usedB) + ' / Total: ' + fmtBytes(int.total);
        var badge = $('disk-badge');
        if (badge) {
          badge.textContent = dp >= 90 ? 'Almost full' : dp >= 75 ? 'Check soon' : 'Healthy';
          badge.className = 'pill' + (dp >= 90 ? ' hot' : dp >= 75 ? ' warn' : '');
        }
        setChip('disk', dp.toFixed(0) + '%', dp);
      }
    } else {
      if ($('disk-val')) $('disk-val').textContent = 'N/A';
      if ($('disk-sub')) $('disk-sub').textContent = 'Storage data unavailable';
      if ($('disk-badge')) { $('disk-badge').textContent = 'No data'; $('disk-badge').className = 'pill off'; }
      setChip('disk', 'N/A', 0);
    }

    // 4. Battery
    var b = s.battery;
    if (b && isFinite(b.percent)) {
      if ($('bat-val')) $('bat-val').textContent = b.percent + '%';
      var bb = $('bat-bar');
      if (bb) {
        bb.style.width = b.percent + '%';
        bb.className = (!b.charging && b.percent <= 15) ? 'hot' : (!b.charging && b.percent <= 30) ? 'warn' : '';
      }
      var subTxt = (b.charging ? 'Charging' : 'Discharging');
      if (b.voltageV) subTxt += ' | ' + b.voltageV + 'V';
      if (b.temp) subTxt += ', ' + b.temp + '°C';
      if ($('bat-sub')) $('bat-sub').textContent = subTxt;
      setChip('bat', b.percent + '%', b.percent, b.charging ? 'ok' : 'low');
    } else {
      if ($('bat-val')) $('bat-val').textContent = 'N/A';
      if ($('bat-sub')) $('bat-sub').textContent = 'Battery data unavailable';
      setChip('bat', 'N/A', 0, 'ok');
    }

    // 5. Temperature & System
    // Baris suhu hanya tampil kalau sensornya terdeteksi di HP ini
    function tempRow(id, v) {
      var row = $('row-' + id);
      var ok = v !== null && v !== undefined && isFinite(v);
      if (row) row.hidden = !ok;
      if (ok && $('t-' + id)) $('t-' + id).textContent = tempText(v);
    }
    tempRow('soc', s.temps ? s.temps.soc : null);
    tempRow('cpu', s.temps ? s.temps.cpu : null);
    tempRow('bat', b ? b.temp : null);
    var tv = s.temps ? [s.temps.soc, s.temps.cpu, b && b.temp].filter(function (x) { return x !== null && x !== undefined && isFinite(x); }) : [];
    setChip('temp', tv.length ? Math.max.apply(null, tv).toFixed(0) + ' °C' : 'N/A', tv.length ? Math.min(100, Math.max.apply(null, tv)) : 0, 'temp');
    setChip('up', fmtDur(s.uptime || 0), 0);
    if ($('s-up')) $('s-up').textContent = fmtDur(s.uptime);
    if ($('s-load')) $('s-load').textContent = (s.load || []).join(' / ');

    // 6. Network
    var nl = $('net-list');
    if (nl) {
      // Daftar alamat hanya dibangun ulang kalau berubah (hemat DOM)
      var nkey = (s.port || '') + '|' + (s.net || []).map(function (n) { return n.iface + '=' + n.ip; }).join(',');
      if (nl.getAttribute('data-k') !== nkey) {
        nl.setAttribute('data-k', nkey);
        nl.textContent = '';
        nl.className = 'netlist' + ((s.net || []).length > 1 ? ' multi' : '');
        (s.net || []).forEach(function (n) {
          var u = 'http://' + n.ip + ':' + s.port;
          nl.appendChild(h('div', { className: 'netrow' },
            h('span', { className: 'dim', text: n.iface }),
            h('a', { href: u, className: 'mono', text: n.ip + ':' + s.port })
          ));
        });
      }
      if ($('net-empty')) $('net-empty').hidden = !!(s.net && s.net.length);
    }

    // Device info (terdeteksi otomatis dari HP ini)
    var A = s.android || {};
    function di(id, v) { if ($(id)) $(id).textContent = v || '-'; }
    di('di-device', [A.brand, A.model].filter(Boolean).join(' '));
    di('di-android', A.release ? 'Android ' + A.release + (A.sdk ? ' (API ' + A.sdk + ')' : '') : '');
    di('di-patch', A.patch);
    di('di-kernel', A.kernel);
    di('di-soc', A.soc);
    di('di-cpu', s.cpu && s.cpu.name ? s.cpu.name + (s.cpu.count ? ' (' + s.cpu.count + ' core)' : '') : '');
    di('di-abi', A.abi);
    di('di-ram', s.mem && s.mem.total ? fmtBytes(s.mem.total) : '');

    // Kecepatan upload/download dari selisih counter byte antar update
    var nets = (s.net || []).filter(function (n) { return isFinite(n.rxBytes) && isFinite(n.txBytes); });
    if ($('net-if')) $('net-if').textContent = nets.length ? nets[0].iface : '';
    if (nets.length) {
      var now = Date.now(); var rx = 0; var tx = 0;
      nets.forEach(function (n) { rx += n.rxBytes; tx += n.txBytes; });
      if (prevNet && now > prevNet.t && rx >= prevNet.rx && tx >= prevNet.tx) {
        var dt = (now - prevNet.t) / 1000;
        if ($('net-down')) $('net-down').textContent = fmtRate((rx - prevNet.rx) / dt);
        if ($('net-up')) $('net-up').textContent = fmtRate((tx - prevNet.tx) / dt);
      }
      prevNet = { t: now, rx: rx, tx: tx };
    }
  }

  // Ringan: lewati render saat tab browser tersembunyi atau bukan Dashboard,
  // dan batasi maksimal ~1x per 1,9 detik. Data terbaru tetap disimpan.
  socket.on('stats', function (s) {
    lastStats = s;
    if (document.hidden || currentTab !== 'dashboard') return;
    var now = Date.now();
    if (now - lastRender < 1900) return;
    lastRender = now;
    renderStats(s);
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && lastStats && currentTab === 'dashboard') renderStats(lastStats);
  });

  // ====================================================================
  // Media
  // ====================================================================
  var photos = (function () {
    var cfg = { maxFiles: 50, maxPhotoMB: 20, maxVideoMB: 500, imageExts: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.bmp'], videoExts: ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.3gp', '.avi'] };
    var TUNNEL_REQ_MB = 95; 
    var viaTunnel = /\.trycloudflare\.com$/i.test(location.hostname);
    var filter = 'all'; var cfgLoaded = false; var queue = []; var seq = 0; var uploading = false; var cancelled = false;
    var currentXhr = null; var BATCH_BYTES = 40 * 1024 * 1024; var gallery = []; var selected = new Set();
    var drop = $('drop'); var input = $('photo-input'); var msg = $('photo-msg');

    function extOf(name) { var i = name.lastIndexOf('.'); return i === -1 ? '' : name.slice(i).toLowerCase(); }
    function isVideoName(name) { return cfg.videoExts.indexOf(extOf(name)) !== -1; }
    async function enter() {
      if (!cfgLoaded) {
        try {
          var c = await api('/api/photos/config');
          cfg = { maxFiles: c.maxFiles, maxPhotoMB: c.maxPhotoMB, maxVideoMB: c.maxVideoMB, imageExts: c.imageExts, videoExts: c.videoExts };
          cfgLoaded = true; $('photo-dir').textContent = c.dir;
        } catch (e) { }
        $('photo-limit').textContent = 'Max ' + cfg.maxFiles + ' files. Photos ' + cfg.maxPhotoMB + 'MB, videos ' + cfg.maxVideoMB + 'MB per file' + (viaTunnel ? '. Through tunnel max ' + TUNNEL_REQ_MB + 'MB per file' : '') + '.';
      }
      loadGallery();
    }
    function addFiles(list) {
      var skipped = [];
      Array.prototype.forEach.call(list, function (f) {
        var ext = extOf(f.name); var vid = isVideoName(f.name);
        var okExt = vid || cfg.imageExts.indexOf(ext) !== -1;
        var okMime = !f.type || f.type.indexOf('image/') === 0 || f.type.indexOf('video/') === 0 || f.type === 'application/octet-stream';
        if (!okExt || !okMime) { skipped.push(f.name + ' (unsupported format)'); return; }
        var limitMB = vid ? cfg.maxVideoMB : cfg.maxPhotoMB;
        if (f.size > limitMB * 1024 * 1024) { skipped.push(f.name + ' (over ' + limitMB + 'MB)'); return; }
        if (viaTunnel && f.size > TUNNEL_REQ_MB * 1024 * 1024) { skipped.push(f.name + ' (too large for tunnel)'); return; }
        if (f.size === 0) { skipped.push(f.name + ' (empty)'); return; }
        var dup = queue.some(function (q) { return q.file.name === f.name && q.file.size === f.size && q.file.lastModified === f.lastModified; });
        if (dup) return;
        if (queue.length >= cfg.maxFiles) { skipped.push(f.name + ' (exceeds limit)'); return; }
        var entry = { id: ++seq, file: f, thumb: null, el: null };
        queue.push(entry); makeThumb(entry);
      });
      renderQueue();
      if (skipped.length) {
        var shown = skipped.slice(0, 3).join('; ') + (skipped.length > 3 ? '; +' + (skipped.length - 3) + ' more' : '');
        setMsg(msg, 'Skipped: ' + shown, 'err');
      } else { setMsg(msg, ''); }
    }
    function videoThumb(file) {
      return new Promise(function (resolve) {
        var src = URL.createObjectURL(file); var v = document.createElement('video'); var finished = false;
        function done(result) {
          if (finished) return; finished = true; clearTimeout(timer);
          v.removeAttribute('src'); v.load(); URL.revokeObjectURL(src); resolve(result);
        }
        var timer = setTimeout(function () { done(null); }, 5000);
        v.muted = true; v.preload = 'metadata'; v.playsInline = true;
        v.onerror = function () { done(null); };
        v.onloadeddata = function () { try { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); } catch (e) { done(null); } };
        v.onseeked = function () {
          try {
            var w = 180; var hh = Math.max(1, Math.round(w * (v.videoHeight || 9) / (v.videoWidth || 16)));
            var c = document.createElement('canvas'); c.width = w; c.height = hh;
            c.getContext('2d').drawImage(v, 0, 0, w, hh);
            c.toBlob(function (b) { done(b ? URL.createObjectURL(b) : null); }, 'image/jpeg', 0.7);
          } catch (e) { done(null); }
        };
        v.src = src;
      });
    }
    var thumbChain = Promise.resolve();
    function makeThumb(entry) {
      thumbChain = thumbChain.then(async function () {
        if (queue.indexOf(entry) === -1) return;
        var url = null;
        try {
          if (isVideoName(entry.file.name)) {
            url = await videoThumb(entry.file);
          } else if (window.createImageBitmap) {
            var bmp = await createImageBitmap(entry.file, { resizeWidth: 180, resizeQuality: 'low' });
            var c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
            c.getContext('2d').drawImage(bmp, 0, 0);
            if (bmp.close) bmp.close();
            url = await new Promise(function (r) { c.toBlob(function (b) { r(b ? URL.createObjectURL(b) : null); }, 'image/jpeg', 0.7); });
          }
        } catch (e) { url = null; }
        if (!url && !isVideoName(entry.file.name) && entry.file.size < 3 * 1024 * 1024) url = URL.createObjectURL(entry.file);
        entry.thumb = url;
        if (queue.indexOf(entry) === -1) { if (url) URL.revokeObjectURL(url); return; }
        if (entry.el && url) {
          var ph = entry.el.querySelector('.ph'); if (ph) ph.remove();
          entry.el.insertBefore(h('img', { src: url, alt: '' }), entry.el.firstChild);
        }
      });
    }
    function removeEntry(entry) { var i = queue.indexOf(entry); if (i !== -1) queue.splice(i, 1); if (entry.thumb) URL.revokeObjectURL(entry.thumb); }
    function renderQueue() {
      var box = $('thumbs'); box.textContent = '';
      queue.forEach(function (entry) {
        var el = h('div', { className: 'thumb', title: entry.file.name },
          entry.thumb ? h('img', { src: entry.thumb, alt: '' }) : h('div', { className: 'ph', text: extOf(entry.file.name).slice(1) }),
          isVideoName(entry.file.name) ? h('span', { className: 'vbadge', text: 'VIDEO' }) : null,
          h('button', { className: 'rm', type: 'button', title: 'Remove', text: '×', onclick: function () { if (uploading) return; removeEntry(entry); renderQueue(); } }),
          h('div', { className: 'sz', text: fmtBytes(entry.file.size) })
        );
        entry.el = el; box.appendChild(el);
      });
      var total = queue.reduce(function (a, q) { return a + q.file.size; }, 0);
      $('btn-upload').textContent = queue.length ? 'Upload ' + queue.length + ' files (' + fmtBytes(total) + ')' : 'Upload';
      $('btn-upload').disabled = uploading || !queue.length;
      $('btn-clearq').disabled = uploading || !queue.length;
    }
    function planBatches() {
      var batches = []; var cur = []; var bytes = 0;
      queue.forEach(function (e) {
        if (cur.length && (cur.length >= cfg.maxFiles || bytes + e.file.size > BATCH_BYTES)) { batches.push(cur); cur = []; bytes = 0; }
        cur.push(e); bytes += e.file.size;
      });
      if (cur.length) batches.push(cur);
      return batches;
    }
    function sendBatch(batch, onFrac) {
      return new Promise(function (resolve, reject) {
        var fd = new FormData(); batch.forEach(function (e) { fd.append('photos', e.file, e.file.name); });
        var xhr = new XMLHttpRequest(); currentXhr = xhr; xhr.open('POST', '/api/photos/upload');
        xhr.upload.onprogress = function (ev) { if (ev.lengthComputable && ev.total > 0) onFrac(ev.loaded / ev.total); };
        xhr.onload = function () {
          var d = null; try { d = JSON.parse(xhr.responseText); } catch (e) { d = null; }
          if (xhr.status === 401) { location.href = '/login.html'; return; }
          if (xhr.status >= 200 && xhr.status < 300 && d && d.ok) return resolve(d);
          var m = (d && d.error) || 'Upload failed (' + xhr.status + ')'; if (xhr.status === 413) m = 'Rejected (413): size too large';
          reject(new Error(m));
        };
        xhr.onerror = function () { reject(new Error('Connection lost')); };
        xhr.onabort = function () { reject(new Error('Cancelled')); };
        xhr.send(fd);
      });
    }
    async function startUpload() {
      if (uploading || !queue.length) return;
      uploading = true; cancelled = false; $('btn-cancel').hidden = false; $('upload-bar').hidden = false; setMsg(msg, ''); renderQueue();
      var batches = planBatches();
      var totalBytes = queue.reduce(function (a, q) { return a + q.file.size; }, 0);
      var totalCount = queue.length; var doneBytes = 0; var doneCount = 0; var error = null;
      function paint(frac, batchBytes) {
        var pct = totalBytes > 0 ? Math.min(100, ((doneBytes + frac * batchBytes) / totalBytes) * 100) : 0;
        $('upload-fill').style.width = pct.toFixed(1) + '%'; $('upload-txt').textContent = doneCount + ' / ' + totalCount + ' files · ' + pct.toFixed(0) + '%';
      }
      paint(0, 0);
      for (var bi = 0; bi < batches.length; bi++) {
        if (cancelled) break; var batch = batches[bi]; var batchBytes = batch.reduce(function (a, e) { return a + e.file.size; }, 0);
        try {
          var r = await sendBatch(batch, function (frac) { paint(frac, batchBytes); });
          doneBytes += batchBytes; doneCount += (r && r.count) || batch.length; batch.forEach(removeEntry); paint(0, 0); renderQueue();
        } catch (e) { error = e; break; }
      }
      uploading = false; currentXhr = null; $('btn-cancel').hidden = true; renderQueue();
      if (error) { setMsg(msg, (cancelled ? 'Cancelled. ' : 'Failed: ' + error.message + '. ') + doneCount + ' of ' + totalCount + ' files uploaded.', 'err'); }
      else { $('upload-fill').style.width = '100%'; setMsg(msg, 'Completed: ' + doneCount + ' files uploaded.', 'ok'); }
      loadGallery();
    }
    async function loadGallery() {
      try {
        var d = await api('/api/photos'); gallery = d.photos;
        var names = new Set(gallery.map(function (p) { return p.name; }));
        selected.forEach(function (n) { if (!names.has(n)) selected.delete(n); });
        renderGallery();
      } catch (e) { setMsg($('gal-empty'), e.message, 'err'); $('gal-empty').hidden = false; }
    }
    function visible() { return filter === 'all' ? gallery : gallery.filter(function (p) { return p.type === filter; }); }
    function updateGalleryUi() {
      var vis = visible();
      $('gal-count').textContent = vis.length + ' files' + (selected.size ? ' · ' + selected.size + ' selected' : '');
      $('gal-del').disabled = selected.size === 0;
      $('gal-del').textContent = selected.size ? 'Delete selected (' + selected.size + ')' : 'Delete selected';
      var allSel = vis.length > 0 && vis.every(function (p) { return selected.has(p.name); });
      $('gal-all').textContent = allSel ? 'Deselect all' : 'Select all';
    }
    var io = null;
    function lazyVideo(v) {
      if (!window.IntersectionObserver) { v.src = v.getAttribute('data-src'); v.preload = 'metadata'; return; }
      if (!io) {
        io = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) {
            if (!en.isIntersecting) return; var el = en.target; el.preload = 'metadata'; el.src = el.getAttribute('data-src'); io.unobserve(el);
          });
        }, { rootMargin: '200px' });
      }
      io.observe(v);
    }
    
    function renderGallery() {
      if (io) { io.disconnect(); io = null; }
      var box = $('gallery'); box.textContent = ''; var vis = visible(); $('gal-empty').hidden = vis.length > 0;
      if (!vis.length) setMsg($('gal-empty'), 'No media yet.');
      
      vis.forEach(function (p) {
        var label = p.name.replace(/^\d+_[0-9a-f]{8}_/, ''); 
        var media;
        
        if (p.type === 'video') {
          media = h('video', { muted: true, playsinline: true, preload: 'none', poster: p.thumb || p.url, 'data-src': p.url }); 
          lazyVideo(media);
        } else { 
          media = h('img', { 
            src: p.thumb || p.url, 
            loading: 'lazy', 
            decoding: 'async', 
            alt: label,
            onerror: function(e) {
              if (e.target.src.indexOf('/thumb/') !== -1) e.target.src = p.url;
            }
          }); 
        }

        var tile = h('div', { className: 'tile' + (selected.has(p.name) ? ' sel' : ''), title: p.name + '\n' + fmtTime(p.mtime) },
          h('div', { className: 'im' }, media), p.type === 'video' ? h('span', { className: 'vbadge', text: 'VIDEO' }) : null,
          h('span', { className: 'chk', text: selected.has(p.name) ? '✓' : '' }),
          h('div', { className: 'cap' },
            h('a', { href: p.url, target: '_blank', rel: 'noopener', text: p.type === 'video' ? 'play' : 'open', onclick: function (e) { e.stopPropagation(); } }),
            h('span', { text: fmtBytes(p.size) })
          )
        );
        tile.addEventListener('click', function () {
          if (selected.has(p.name)) selected.delete(p.name); else selected.add(p.name);
          tile.classList.toggle('sel', selected.has(p.name));
          tile.querySelector('.chk').textContent = selected.has(p.name) ? '✓' : '';
          updateGalleryUi();
        });
        box.appendChild(tile);
      });
      updateGalleryUi();
    }

    async function deleteSelected() {
      if (!selected.size) return;
      if (!confirm('Delete ' + selected.size + ' selected files?')) return;
      $('gal-del').disabled = true;
      try {
        var d = await api('/api/photos/delete', { json: { names: Array.from(selected) } });
        selected.clear(); setMsg(msg, d.deleted + ' files deleted' + (d.failed.length ? ', ' + d.failed.length + ' failed' : '') + '.', d.failed.length ? 'err' : 'ok');
      } catch (e) { setMsg(msg, 'Failed to delete: ' + e.message, 'err'); }
      loadGallery();
    }
    if (input) input.addEventListener('change', function () { addFiles(input.files); input.value = ''; });
    if (drop) {
      ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
      ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
      drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });
    }
    $('btn-upload').addEventListener('click', startUpload);
    $('btn-cancel').addEventListener('click', function () { cancelled = true; if (currentXhr) currentXhr.abort(); });
    $('btn-clearq').addEventListener('click', function () { queue.slice().forEach(removeEntry); renderQueue(); setMsg(msg, ''); $('upload-bar').hidden = true; });
    $('gal-refresh').addEventListener('click', loadGallery);
    $('gal-all').addEventListener('click', function () {
      var vis = visible();
      var allSel = vis.length > 0 && vis.every(function (p) { return selected.has(p.name); });
      vis.forEach(function (p) { if (allSel) selected.delete(p.name); else selected.add(p.name); });
      renderGallery();
    });
    $('gal-del').addEventListener('click', deleteSelected);
    $('gal-filter').addEventListener('click', function (e) {
      var f = e.target.getAttribute && e.target.getAttribute('data-f'); if (!f) return;
      filter = f; Array.prototype.forEach.call($('gal-filter').children, function (b) { b.classList.toggle('active', b.getAttribute('data-f') === f); }); renderGallery();
    });
    window.addEventListener('beforeunload', function (e) { if (uploading) { e.preventDefault(); e.returnValue = ''; } });
    renderQueue();
    return { enter: enter };
  })();

  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });

  // ====================================================================
  // Notifications
  // ====================================================================
  var nf = (function () {
    var msg = $('notif-empty'); var lastWhen = 0; var items = [];
    function timeAgo(ms) {
      var s = Math.floor((Date.now() - ms) / 1000);
      if (s < 60) return s + 's'; if (s < 3600) return Math.floor(s / 60) + 'm'; if (s < 86400) return Math.floor(s / 3600) + 'h'; return Math.floor(s / 86400) + 'd';
    }
    function render() {
      var box = $('notif-list'); box.textContent = '';
      $('notif-empty').hidden = items.length > 0; $('notif-count').textContent = items.length + ' notifs';
      items.forEach(function (n) {
        var card = h('div', { className: 'notif-card' },
          h('div', { className: 'notif-head' },
            h('span', { className: 'notif-app mono', text: n.pkg || n.app }), h('span', { className: 'notif-time dim', text: timeAgo(n.when) }),
            h('button', { className: 'notif-x', type: 'button', text: '×', title: 'Remove', onclick: function (e) { e.stopPropagation(); dismiss(n.key); } })
          ),
          n.title ? h('div', { className: 'notif-title', text: n.title }) : null, n.content ? h('div', { className: 'notif-content', text: n.content }) : null
        );
        box.appendChild(card);
      });
    }
    async function load() {
      try { var d = await api('/api/notif/list'); items = d.notifications || []; render(); } catch (e) { }
    }
    async function dismiss(key) {
      try { await api('/api/notif/dismiss', { json: { key: key } }); items = items.filter(function (n) { return n.key !== key; }); render(); } catch (e) { }
    }
    async function clearAll() {
      if (!confirm('Clear all notifications?')) return;
      try { await api('/api/notif/clear', { method: 'POST' }); items = []; render(); } catch (e) { }
    }
    $('notif-refresh').addEventListener('click', load); $('notif-clear').addEventListener('click', clearAll);
    return { load: load };
  })();

  // ====================================================================
  // Apps
  // ====================================================================
  var apps = (function () {
    var msg = $('app-msg'); var editId = null; var list = []; var iconData = null; var iconKeep = false; var iconSeen = {};
    function setPrev(src) { var p = $('af-icon-prev'); if (src) { p.src = src; p.hidden = false; } else { p.removeAttribute('src'); p.hidden = true; } }
    function iconEl(a) {
      var box = h('div', { className: 'appicon', text: a.name.charAt(0).toUpperCase() }); var ic = a.icon || '';
      if (ic && !/^https?:\/\//i.test(ic)) { box.textContent = ic; return box; }
      var src = ic || '/api/apps/icon/' + encodeURIComponent(a.id) + '?v=' + (a.iv || 0);
      var key = src + '|' + (ic || a.iconCustom ? 'x' : (a.online ? '1' : '0')); if (iconSeen[key] === 'fail') return box;
      var img = new Image(); img.alt = ''; img.referrerPolicy = 'no-referrer';
      img.onload = function () { iconSeen[key] = 'ok'; box.textContent = ''; box.appendChild(img); };
      img.onerror = function () { iconSeen[key] = 'fail'; };
      img.src = src; if (iconSeen[key] === 'ok') { box.textContent = ''; box.appendChild(img); } return box;
    }
    function openUrl(a) { if (a.url) return a.url; return 'http://' + location.hostname + ':' + a.port + (a.path || ''); }
    var lastSig = '';
    async function load() {
      try {
        var d = await api('/api/apps'); list = d.apps;
        var sig = JSON.stringify(list.map(function (a) { return [a.id, a.name, a.port, a.url, a.path, a.icon, a.iv, a.online]; }));
        if (sig !== lastSig) { lastSig = sig; render(); }
        setMsg(msg, '');
      } catch (e) { setMsg(msg, e.message, 'err'); }
    }
    function render() {
      var box = $('appgrid'); box.textContent = ''; $('app-empty').hidden = list.length > 0;
      list.forEach(function (a) {
        var st = a.online === null ? 'link' : a.online ? 'on' : 'off'; var stTxt = a.online === null ? 'link' : a.online ? 'online' : 'offline';
        box.appendChild(h('div', { className: 'appcard' },
          h('a', { className: 'applink', href: openUrl(a), target: '_blank', rel: 'noopener' },
            iconEl(a), h('div', { className: 'appname', text: a.name }),
            h('div', { className: 'appsub' }, h('span', { className: 'dot ' + (st === 'on' ? 'on' : st === 'link' ? 'wait' : '') }), h('span', { text: stTxt + (a.port ? ' · :' + a.port : '') }))
          ),
          h('div', { className: 'appact' }, h('button', { className: 'btn sm', type: 'button', text: 'Edit', onclick: function () { openForm(a); } }), h('button', { className: 'btn sm danger', type: 'button', text: 'Delete', onclick: function () { del(a); } }))
        ));
      });
    }
    function openForm(a) {
      editId = a ? a.id : null; $('app-modal-title').textContent = a ? 'Edit app' : 'Add app';
      $('af-name').value = a ? a.name : ''; $('af-port').value = a && a.port ? a.port : ''; $('af-path').value = a ? a.path || '' : ''; $('af-url').value = a ? a.url || '' : '';
      iconData = null; iconKeep = !!(a && a.iconCustom); $('af-icon').value = a && a.icon ? a.icon : '';
      setPrev(iconKeep ? '/api/apps/icon/' + encodeURIComponent(a.id) + '?v=' + (a.iv || 0) : (/^https?:\/\//i.test($('af-icon').value) ? $('af-icon').value : ''));
      setMsg($('af-msg'), ''); $('app-modal').hidden = false; $('af-name').focus();
    }
    function closeForm() { $('app-modal').hidden = true; editId = null; }
    async function del(a) { if (!confirm('Delete shortcut "' + a.name + '"?')) return; try { await api('/api/apps/delete', { json: { id: a.id } }); load(); } catch (e) { setMsg(msg, e.message, 'err'); } }
    $('app-form').addEventListener('submit', async function (e) {
      e.preventDefault(); var body = { name: $('af-name').value, port: $('af-port').value, path: $('af-path').value, url: $('af-url').value, icon: iconData || $('af-icon').value, keepIcon: iconKeep };
      try {
        if (editId) { body.id = editId; await api('/api/apps/update', { json: body }); } else { await api('/api/apps/add', { json: body }); }
        closeForm(); load();
      } catch (err) { setMsg($('af-msg'), err.message, 'err'); }
    });
    $('af-cancel').addEventListener('click', closeForm);
    $('af-icon').addEventListener('input', function () { var v = this.value.trim(); iconData = null; iconKeep = false; setPrev(/^https?:\/\//i.test(v) ? v : ''); });
    $('af-icon-clear').addEventListener('click', function () { iconData = null; iconKeep = false; $('af-icon').value = ''; setPrev(''); });
    $('af-icon-file').addEventListener('change', async function (e) {
      var f = e.target.files[0]; e.target.value = ''; if (!f) return;
      try {
        var bmp = await createImageBitmap(f); var S = 96; var scale = S / Math.max(bmp.width, bmp.height);
        var w = Math.max(1, Math.round(bmp.width * scale)); var hh = Math.max(1, Math.round(bmp.height * scale));
        var c = document.createElement('canvas'); c.width = S; c.height = S;
        c.getContext('2d').drawImage(bmp, Math.round((S - w) / 2), Math.round((S - hh) / 2), w, hh);
        if (bmp.close) bmp.close();
        var data = c.toDataURL('image/png'); if (data.length > 70000) data = c.toDataURL('image/jpeg', 0.85);
        iconData = data; iconKeep = false; $('af-icon').value = ''; setPrev(data); setMsg($('af-msg'), '');
      } catch (err) { setMsg($('af-msg'), 'Image cannot be read', 'err'); }
    });
    $('app-refresh').addEventListener('click', load);

    // ---- Add app: pilih "available apps" (katalog) atau "custom app" (form manual) ----
    var catTimer = null; var catBusy = false; var catWasRunning = {};
    function chooseOpen() { $('app-choose').hidden = false; }
    function chooseClose() { $('app-choose').hidden = true; }
    $('app-add').addEventListener('click', chooseOpen);
    $('ch-cancel').addEventListener('click', chooseClose);
    $('app-choose').addEventListener('click', function (e) { if (e.target === $('app-choose')) chooseClose(); });
    $('ch-custom').addEventListener('click', function () { chooseClose(); openForm(null); });
    $('ch-available').addEventListener('click', function () { chooseClose(); catOpen(); });

    function catStop() { if (catTimer) { clearInterval(catTimer); catTimer = null; } }
    function catClose() { catStop(); $('app-catalog').hidden = true; load(); }
    function catOpen() { setMsg($('cat-msg'), ''); $('app-catalog').hidden = false; catLoad(); catStop(); catTimer = setInterval(catLoad, 2500); }
    $('cat-close').addEventListener('click', catClose);
    $('cat-back').addEventListener('click', function () { catClose(); chooseOpen(); });
    $('app-catalog').addEventListener('click', function (e) { if (e.target === $('app-catalog')) catClose(); });

    async function catLoad() {
      if (catBusy) return; catBusy = true;
      try {
        var d = await api('/api/apps/catalog'); catRender(d.items || []);
        // Polling hanya perlu selama ada instalasi berjalan
        var running = (d.items || []).some(function (x) { return x.job && x.job.status === 'running'; });
        if (!running && catTimer && !$('app-catalog').hidden) { catStop(); }
      } catch (e) { setMsg($('cat-msg'), e.message, 'err'); }
      catBusy = false;
    }
    var CAT_ICONS = {"router9": "<svg viewBox=\"0 0 512 512\" fill=\"currentColor\" aria-hidden=\"true\"><path d=\"M403.8 34.4c12-5 25.7-2.2 34.9 6.9l64 64c6 6 9.4 14.1 9.4 22.6s-3.4 16.6-9.4 22.6l-64 64c-9.2 9.2-22.9 11.9-34.9 6.9S384 204.9 384 192v-32h-32c-10.1 0-19.6 4.7-25.6 12.8L294 216l-40-53.3 21.2-28.3C293.3 110.2 321.8 96 352 96h32V64c0-12.9 7.8-24.6 19.8-29.6M154 296l40 53.3-21.2 28.3C154.7 401.8 126.2 416 96 416H32c-17.7 0-32-14.3-32-32s14.3-32 32-32h64c10.1 0 19.6-4.7 25.6-12.8zm284.6 174.6c-9.2 9.2-22.9 11.9-34.9 6.9S384 460.9 384 448v-32h-32c-30.2 0-58.7-14.2-76.8-38.4L121.6 172.8c-6-8.1-15.5-12.8-25.6-12.8H32c-17.7 0-32-14.3-32-32s14.3-32 32-32h64c30.2 0 58.7 14.2 76.8 38.4l153.6 204.8c6 8.1 15.5 12.8 25.6 12.8h32v-32c0-12.9 7.8-24.6 19.8-29.6s25.7-2.2 34.9 6.9l64 64c6 6 9.4 14.1 9.4 22.6s-3.4 16.6-9.4 22.6l-64 64z\"/></svg>"};
    function catUrl(it) { return 'http://' + location.hostname + ':' + it.port + (it.path || ''); }
    function catRender(items) {
      var box = $('cat-list'); var logEl = $('cat-log'); var logText = ''; var anyRun = false;
      box.textContent = '';
      items.forEach(function (it) {
        var j = it.job; var running = !!(j && j.status === 'running'); if (running) anyRun = true;
        var failed = !running && !it.installed && j && j.status === 'error';
        var state = ''; var cls = '';
        if (running) { state = 'Memasang...'; cls = 'run'; }
        else if (failed) { state = 'Gagal, coba lagi'; cls = 'err'; }
        
        var action;
        if (running) action = h('button', { type: 'button', className: 'btn', disabled: true, text: 'Memasang...' });
        else if (it.installed && it.mode === 'cli') action = h('button', { type: 'button', className: 'btn primary', text: 'Buka', onclick: function () { catClose(); showTab(it.tab || 'terminal'); } });
        else if (it.installed) action = h('a', { className: 'btn primary', href: catUrl(it), target: '_blank', rel: 'noopener', text: 'Buka' });
        else action = h('button', { type: 'button', className: 'btn primary', text: failed ? 'Coba lagi' : 'Install', onclick: function () { catInstall(it); } });
        // Popup cara menjalankan: muncul sekali saat instalasi yang sedang diamati selesai
        if (catWasRunning[it.id] && !running && it.installed && it.howto) showHowto(it);
        catWasRunning[it.id] = running;
        var howtoBtn = (it.installed && it.howto)
          ? h('button', { type: 'button', className: 'btn', text: 'Cara jalan', onclick: function () { showHowto(it); } }) : null;
        var ico = h('div', { className: 'cat-ico', text: CAT_ICONS[it.id] ? '' : it.name.charAt(0) });
        if (CAT_ICONS[it.id]) ico.innerHTML = CAT_ICONS[it.id];
        box.appendChild(h('div', { className: 'cat-item' + (it.installed ? ' is-on' : '') },
          ico,
          h('div', { className: 'cat-name', text: it.name }),
          h('div', { className: 'cat-desc', text: it.desc }),
          state ? h('div', { className: 'cat-state ' + cls, text: state }) : null,
          howtoBtn,
          action));
        if (j && j.log && (running || failed || !logText)) logText = '[' + it.name + ']\n' + j.log;
      });
      logEl.hidden = !logText; if (logText && logEl.textContent !== logText) { logEl.textContent = logText; logEl.scrollTop = logEl.scrollHeight; }
      if (anyRun) setMsg($('cat-msg'), '');
    }
    function showHowto(it) {
      var hw = it.howto; if (!hw) return;
      catClose(); // tutup katalog di belakang supaya popup terbaca jelas
      $('hw-title').textContent = hw.title || it.name;
      $('hw-text').textContent = hw.text || '';
      $('hw-cmd').textContent = hw.command || '';
      $('hw-note').textContent = hw.note || '';
      $('hw-note2').textContent = hw.note2 || '';
      setMsg($('hw-msg'), '');
      $('app-howto').hidden = false;
    }
    function hideHowto() { $('app-howto').hidden = true; }
    $('hw-close').addEventListener('click', hideHowto);
    $('app-howto').addEventListener('click', function (e) { if (e.target === $('app-howto')) hideHowto(); });
    $('hw-terminal').addEventListener('click', function () { hideHowto(); showTab('terminal'); });
    $('hw-copy').addEventListener('click', async function () {
      var t = $('hw-cmd').textContent;
      try { await navigator.clipboard.writeText(t); setMsg($('hw-msg'), 'Perintah disalin', 'ok'); }
      catch (e) {
        try { var r = document.createRange(); r.selectNodeContents($('hw-cmd')); var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); setMsg($('hw-msg'), 'Tekan dan tahan untuk menyalin', 'ok'); }
        catch (e2) { setMsg($('hw-msg'), 'Salin manual perintah di atas', 'err'); }
      }
    });
    async function catInstall(it) {
      try {
        await api('/api/apps/catalog/install', { json: { id: it.id } }); setMsg($('cat-msg'), 'Instalasi ' + it.name + ' dimulai. Jangan tutup Termux.', 'ok');
        catStop(); catTimer = setInterval(catLoad, 2500); catLoad();
      } catch (e) { setMsg($('cat-msg'), e.message, 'err'); }
    }
    return { load: load };
  })();

  // ====================================================================
  // Greetings & Actions
  // ====================================================================
  (function () {
    var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    function tick() {
      var d = new Date(); var hr = d.getHours();
      var sapa = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
      $('hello-t').textContent = sapa; $('hello-d').textContent = DAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
      $('hello-clock').textContent = pad(hr) + ':' + pad(d.getMinutes());
    }
    tick(); setInterval(tick, 15000);

    // Quick Actions: semua elemen opsional (card Quick Actions di HTML sekarang kosong)
    var wl = $('wl-btn');

    function paintWl(on) {
      if (!wl) return;
      wl.textContent = 'Wake lock: ' + (on ? 'active' : 'inactive');
      wl.setAttribute('data-on', on ? '1' : '0');
    }
    if (wl) {
      api('/api/system/wakelock').then(function (d) { paintWl(d.on); }).catch(function () {});
      wl.addEventListener('click', async function () {
        var want = wl.getAttribute('data-on') !== '1'; wl.disabled = true;
        try {
          var d = await api('/api/system/wakelock', { json: { on: want } }); paintWl(d.on); setMsg($('qa-msg'), d.on ? 'Wake lock active.' : 'Wake lock disabled.', 'ok');
        } catch (e) { setMsg($('qa-msg'), e.message, 'err'); }
        wl.disabled = false;
      });
    }

    if ($('go-media')) $('go-media').addEventListener('click', function () { showTab('photos'); });
    if ($('go-apps')) $('go-apps').addEventListener('click', function () { showTab('apps'); });
  })();

  // ====================================================================
  // File Manager
  // ====================================================================
  var fm = (function () {
    var roots = []; var cwd = null; var parent = null; var msg = $('fm-msg'); var editPath = null; var dirty = false;
    var pathInput = $('fm-path');

    // Pintasan aktif = root dengan path terpanjang yang memuat folder sekarang
    function activeRoot() {
      var best = null;
      roots.forEach(function (r) {
        if (cwd && (cwd === r.path || cwd.indexOf(r.path.charAt(r.path.length - 1) === '/' ? r.path : r.path + '/') === 0)) {
          if (!best || r.path.length > best.path.length) best = r;
        }
      });
      return best ? best.name : null;
    }
    function markQuick() {
      var act = activeRoot();
      Array.prototype.forEach.call($('fm-quick').querySelectorAll('[data-root]'), function (b) {
        var name = b.getAttribute('data-root');
        b.disabled = !roots.some(function (r) { return r.name === name; });
        b.classList.toggle('active', name === act);
      });
    }
    async function loadRoots() {
      try { roots = (await api('/api/files/roots')).roots; } catch (e) { setMsg(msg, e.message, 'err'); }
      markQuick();
    }
    async function enter() {
      if (!roots.length) await loadRoots();
      if (!roots.length) return;
      if (!cwd) await go(roots[0].path); else await go(cwd);
    }
    async function go(p) {
      try {
        var d = await api('/api/files/list?path=' + encodeURIComponent(p));
        cwd = d.path; parent = d.parent; pathInput.value = cwd;
        render(d.items); markQuick(); setMsg(msg, d.truncated ? 'Daftar dipotong (terlalu banyak file)' : '', d.truncated ? 'err' : '');
      } catch (e) { setMsg(msg, e.message, 'err'); if (pathInput.value !== cwd && cwd) pathInput.value = cwd; }
    }
    function render(items) {
      var body = $('fm-body'); body.textContent = '';
      if (parent) {
        body.appendChild(h('tr', { className: 'up' },
          h('td', { className: 'nm', colspan: '4' }, h('a', { className: 'name nmrow', onclick: function () { go(parent); } }, ico('back'), h('span', { text: '..' })))));
      }
      if (!items.length) { body.appendChild(h('tr', null, h('td', { colspan: '4', className: 'dim', text: 'Folder kosong' }))); return; }
      items.forEach(function (it) {
        var full = joinPath(cwd, it.name); var nameCell;
        var icon = ico(it.type === 'dir' ? 'folder' : 'logs');
        if (it.type === 'dir') { nameCell = h('a', { className: 'name tag-dir nmrow', onclick: function () { go(full); } }, icon, h('span', { text: it.name })); }
        else if (it.editable) { nameCell = h('a', { className: 'name nmrow', onclick: function () { openEditor(full); } }, icon, h('span', { text: it.name })); }
        else { nameCell = h('a', { className: 'name nmrow', onclick: function () { download(full); } }, icon, h('span', { text: it.name })); }
        body.appendChild(h('tr', null,
          h('td', { className: 'nm' }, nameCell, it.link ? h('span', { className: 'dim', text: ' (link)' }) : null),
          h('td', { className: 'num dim', text: it.type === 'dir' ? '-' : fmtBytes(it.size) }),
          h('td', { className: 'num dim', text: fmtShort(it.mtime) }),
          h('td', { className: 'num' }, h('button', { className: 'lz-iconbtn sm', type: 'button', 'aria-label': 'Aksi untuk ' + it.name, onclick: function () { entryMenu(it, full); } }, ico('more')))
        ));
      });
    }
    function entryMenu(it, full) {
      var list = [];
      if (it.type === 'dir') list.push({ icon: 'download', label: 'Unduh sebagai ZIP', fn: function () { download(full); } });
      else {
        list.push({ icon: 'download', label: 'Unduh', fn: function () { download(full); } });
        if (it.editable) list.push({ icon: 'edit', label: 'Edit', fn: function () { openEditor(full); } });
        if (/\.zip$/i.test(it.name)) list.push({ icon: 'archive', label: 'Ekstrak', fn: function () { extract(full, it.name); } });
      }
      list.push({ icon: 'rename', label: 'Ganti nama', fn: function () { rename(full, it.name); } });
      list.push({ icon: 'trash', label: 'Hapus', cls: 'danger', fn: function () { del(full, it); } });
      openSheet(it.name, list);
    }
    function download(p) { var a = h('a', { href: '/api/files/download?path=' + encodeURIComponent(p) }); document.body.appendChild(a); a.click(); a.remove(); }
    async function mkdir() { var name = prompt('Nama folder baru:'); if (!name) return; try { await api('/api/files/mkdir', { json: { path: cwd, name: name } }); go(cwd); } catch (e) { setMsg(msg, e.message, 'err'); } }
    async function rename(p, old) { var name = prompt('Nama baru:', old); if (!name || name === old) return; try { await api('/api/files/rename', { json: { path: p, newName: name } }); go(cwd); } catch (e) { setMsg(msg, e.message, 'err'); } }
    async function del(p, it) { var what = it.type === 'dir' ? 'folder "' + it.name + '" beserta isinya' : 'file "' + it.name + '"'; if (!confirm('Hapus ' + what + '?')) return; try { await api('/api/files/delete', { json: { path: p } }); setMsg(msg, 'Dihapus', 'ok'); go(cwd); } catch (e) { setMsg(msg, e.message, 'err'); } }
    async function extract(p, name) { if (!confirm('Ekstrak "' + name + '"?')) return; setMsg(msg, 'Mengekstrak...'); try { await api('/api/files/extract', { json: { path: p } }); setMsg(msg, 'Selesai', 'ok'); go(cwd); } catch (e) { setMsg(msg, e.message, 'err'); } }
    function uploadFiles(files) {
      if (!files.length || !cwd) return; var fd = new FormData();
      Array.prototype.forEach.call(files, function (f) { fd.append('files', f, f.name); });
      var xhr = new XMLHttpRequest(); xhr.open('POST', '/api/files/upload?path=' + encodeURIComponent(cwd));
      xhr.upload.onprogress = function (e) { if (e.lengthComputable) setMsg(msg, 'Upload ' + Math.round((e.loaded / e.total) * 100) + '%'); };
      xhr.onload = function () {
        var d = null; try { d = JSON.parse(xhr.responseText); } catch (e) { d = null; }
        if (xhr.status === 401) { location.href = '/login.html'; return; }
        if (d && d.ok) { setMsg(msg, d.count + ' file terunggah', 'ok'); go(cwd); }
        else { setMsg(msg, (d && d.error) || 'Upload gagal (' + xhr.status + ')', 'err'); }
      };
      xhr.onerror = function () { setMsg(msg, 'Koneksi terputus', 'err'); }; xhr.send(fd);
    }
    async function openEditor(p) {
      try { var d = await api('/api/files/read?path=' + encodeURIComponent(p)); editPath = p; dirty = false; $('ed-title').textContent = p; $('ed-text').value = d.content; setMsg($('ed-msg'), ''); $('editor').hidden = false; $('ed-text').focus(); } catch (e) { setMsg(msg, e.message, 'err'); }
    }
    async function saveEditor() {
      if (!editPath) return; try { await api('/api/files/write', { json: { path: editPath, content: $('ed-text').value } }); dirty = false; setMsg($('ed-msg'), 'Tersimpan', 'ok'); } catch (e) { setMsg($('ed-msg'), e.message, 'err'); }
    }
    function closeEditor() { if (dirty && !confirm('Tutup tanpa menyimpan?')) return; $('editor').hidden = true; editPath = null; go(cwd); }
    $('ed-text').addEventListener('input', function () { dirty = true; setMsg($('ed-msg'), ''); });
    $('ed-text').addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEditor(); }
      else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); var t = e.target; var s = t.selectionStart; t.value = t.value.slice(0, s) + '  ' + t.value.slice(t.selectionEnd); t.selectionStart = t.selectionEnd = s + 2; dirty = true; }
    });
    $('ed-save').addEventListener('click', saveEditor); $('ed-close').addEventListener('click', closeEditor);

    // Pintasan Home / sdcard / Download / Photos
    $('fm-quick').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-root]') : null; if (!b) return;
      var name = b.getAttribute('data-root');
      var r = roots.filter(function (x) { return x.name === name; })[0];
      if (r) go(r.path); else setMsg(msg, 'Folder ' + name + ' tidak tersedia.', 'err');
    });
    // Ketik path lalu Enter
    pathInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); var v = pathInput.value.trim(); if (v) go(v); pathInput.blur(); } });
    $('fm-refresh').addEventListener('click', function () { if (cwd) go(cwd); else enter(); });

    // Menu Tambah / Upload
    var addMenu = $('fm-add-menu');
    $('fm-add').addEventListener('click', function (e) { e.stopPropagation(); addMenu.hidden = !addMenu.hidden; });
    addMenu.addEventListener('click', function (e) { e.stopPropagation(); if (e.target.closest && e.target.closest('#fm-mkdir')) { addMenu.hidden = true; mkdir(); } });
    document.addEventListener('click', function () { addMenu.hidden = true; });
    $('fm-upload').addEventListener('change', function (e) { addMenu.hidden = true; uploadFiles(e.target.files); e.target.value = ''; });
    return { enter: enter };
  })();

  // ====================================================================
  // Terminal (full akses: shell berjalan dengan hak yang sama dengan server)
  // ====================================================================
  var term = (function () {
    var scr = $('term-screen'); var out = $('term-out'); var inp = $('term-in'); var ps = $('term-ps');
    var hist = []; var hi = -1; var api2 = { opened: false }; var HOME = ''; var cwd = '';
    // Prompt gaya Termux: ~ $  /  ~/folder $  /  /sdcard $
    function label(p) {
      if (!p) return '~';
      if (HOME && p === HOME) return '~';
      if (HOME && p.indexOf(HOME + '/') === 0) return '~' + p.slice(HOME.length);
      return p;
    }
    function setCwd(p) { cwd = p; ps.textContent = label(p) + ' $'; }
    function bottom() { scr.scrollTop = scr.scrollHeight; }
    function write(text, cls) {
      text = cleanTerm(text); if (!text) return; var atBottom = scr.scrollTop + scr.clientHeight >= scr.scrollHeight - 40;
      out.appendChild(cls ? h('span', { className: cls, text: text }) : document.createTextNode(text));
      while (out.childNodes.length > 3000) out.removeChild(out.firstChild); if (atBottom) bottom();
    }
    api2.write = write;
    api2.enter = function () { if (!api2.opened) { api2.opened = true; socket.emit('term:open'); } bottom(); if (window.innerWidth > 700) inp.focus(); };
    socket.on('term:out', function (m) { write(m.data, m.stream === 'err' ? 'err' : null); });
    socket.on('term:ready', function (m) { HOME = m.cwd || HOME; setCwd(m.cwd); });
    socket.on('term:cwd', function (p) { setCwd(p); });
    socket.on('term:err', function (m) { write('[' + m + ']\n', 'err'); });
    socket.on('term:exit', function (m) { write('[shell berhenti' + (m && m.code !== null && m.code !== undefined ? ', kode ' + m.code : '') + ']. Ketik perintah lagi untuk memulai shell baru.\n', 'err'); });
    function sigint() { socket.emit('term:sigint'); write('^C\n', 'err'); }
    function histMove(dir) {
      if (!hist.length) return;
      if (dir < 0) { hi = hi === -1 ? hist.length - 1 : Math.max(0, hi - 1); inp.value = hist[hi]; }
      else { if (hi === -1) return; hi++; if (hi >= hist.length) { hi = -1; inp.value = ''; } else inp.value = hist[hi]; }
    }
    function insertAtCursor(t) {
      var s = inp.selectionStart; var e = inp.selectionEnd;
      if (s === null || s === undefined) { inp.value += t; return; }
      inp.setRangeText(t, s, e, 'end');
    }
    function submit() {
      var cmd = inp.value; inp.value = ''; hi = -1;
      write(ps.textContent + ' ', 'ps'); write(cmd + '\n', 'cmdtxt');
      if (cmd.trim() === 'clear') { out.textContent = ''; return; }
      if (cmd.trim()) { hist.push(cmd); if (hist.length > 200) hist.shift(); }
      bottom(); socket.emit('term:input', cmd);
    }
    $('term-form').addEventListener('submit', function (e) { e.preventDefault(); submit(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowUp') { if (!hist.length) return; e.preventDefault(); histMove(-1); }
      else if (e.key === 'ArrowDown') { if (hi === -1) return; e.preventDefault(); histMove(1); }
      else if ((e.ctrlKey && e.key.toLowerCase() === 'c') && inp.selectionStart === inp.selectionEnd) { e.preventDefault(); sigint(); }
    });
    inp.addEventListener('focus', function () { setTimeout(bottom, 250); });
    // Ketuk area terminal = fokus ke baris perintah (kecuali saat memilih teks)
    scr.addEventListener('click', function () { var sel = window.getSelection && window.getSelection(); if (!sel || sel.isCollapsed) inp.focus(); });
    // Baris tombol cepat: jangan curi fokus supaya keyboard HP tidak menutup
    $('term-keys').addEventListener('mousedown', function (e) { e.preventDefault(); });
    $('term-keys').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button') : null; if (!b) return;
      var ins = b.getAttribute('data-ins'); var k = b.getAttribute('data-key');
      if (ins !== null) insertAtCursor(ins);
      else if (k === 'ctrlc') sigint();
      else if (k === 'tab') insertAtCursor('\t');
      else if (k === 'up') histMove(-1);
      else if (k === 'down') histMove(1);
      else if (k === 'enter') submit();
      else if (k === 'clear') out.textContent = '';
      inp.focus();
    });
    $('term-clear').addEventListener('click', function () { out.textContent = ''; });
    $('term-restart').addEventListener('click', function () { write('[shell dimulai ulang]\n', 'err'); socket.emit('term:restart'); });
    return api2;
  })();

  // ====================================================================
  // PM2
  // ====================================================================
  function whyNoDaemon(d) {
    if (d && d.installed === false) return 'PM2 belum terpasang. Jalankan di Termux: npm install -g pm2';
    return 'Daemon PM2 tidak aktif (' + ((d && d.home) || '~/.pm2') + '). Jalankan panel lewat PM2: pm2 start server.js --name cella';
  }

  var pm2 = (function () {
    var msg = $('pm2-msg');
    async function load() { try { var d = await api('/api/pm2/list'); render(d.processes, d); setMsg(msg, ''); } catch (e) { $('pm2-body').textContent = ''; setMsg(msg, e.message, 'err'); } }
    function btn(label, fn, cls) { return h('button', { className: 'btn sm' + (cls ? ' ' + cls : ''), type: 'button', text: label, onclick: fn }); }
    function render(list, d) {
      var body = $('pm2-body'); body.textContent = '';
      if (!list.length) {
        var why = d && d.daemon === false ? whyNoDaemon(d) : 'No PM2 processes';
        body.appendChild(h('tr', null, h('td', { colspan: '9', className: 'dim', text: why }))); return;
      }
      list.forEach(function (p) {
        var online = p.status === 'online';
        body.appendChild(h('tr', null,
          h('td', { text: String(p.id) }), h('td', { text: p.name }), h('td', { className: 'dim', text: p.pid ? String(p.pid) : '-' }),
          h('td', { className: 'st-' + p.status, text: p.status }), h('td', { className: 'num', text: online ? p.cpu + '%' : '-' }),
          h('td', { className: 'num', text: online ? fmtBytes(p.memory) : '-' }), h('td', { className: 'num', text: online ? fmtDur(p.uptime / 1000) : '-' }),
          h('td', { className: 'num', text: String(p.restarts) }),
          h('td', { className: 'act' }, online ? btn('Stop', function () { act(p, 'stop'); }) : btn('Start', function () { act(p, 'start'); }), btn('Restart', function () { act(p, 'restart'); }), btn('Log', function () { logs.openFor(p); }), btn('Flush', function () { act(p, 'flush'); }), btn('Delete', function () { act(p, 'delete'); }, 'danger'))
        ));
      });
    }
    async function act(p, action) {
      if (action === 'delete' && !confirm('Delete process "' + p.name + '"?')) return;
      setMsg(msg, action + ' ' + p.name + '...');
      try {
        await api('/api/pm2/action', { json: { id: p.id, action: action } });
        setMsg(msg, action + ' ' + p.name + ': ok', 'ok');
        await load();
      } catch (e) { setMsg(msg, e.message, 'err'); }
    }
    $('pm2-refresh').addEventListener('click', load);
    return { load: load };
  })();

  // ====================================================================
  // Logs: log server panel + log PM2
  // ====================================================================
  var logs = (function () {
    var pendingId = null; var sel = $('lp-proc');

    async function loadServer() {
      try {
        var d = await api('/api/logs/server?lines=300'); var box = $('log-server');
        box.textContent = d.text || '(log kosong)'; box.scrollTop = box.scrollHeight; setMsg($('log-msg'), '');
      } catch (e) { setMsg($('log-msg'), e.message, 'err'); }
    }
    function fillProcs(list) {
      var keep = sel.value;
      sel.textContent = '';
      sel.appendChild(h('option', { value: '', text: 'Semua proses' }));
      list.forEach(function (p) { sel.appendChild(h('option', { value: String(p.id), text: p.name + ' (id ' + p.id + ')' })); });
      if (pendingId !== null) { keep = String(pendingId); pendingId = null; }
      sel.value = Array.prototype.some.call(sel.options, function (o) { return o.value === keep; }) ? keep : '';
    }
    function fmt(list) {
      if (!list.length) return '(tidak ada proses PM2)';
      return list.map(function (p) {
        return '=== ' + p.name + ' [id ' + p.id + ', ' + p.status + '] ===\n--- out ---\n' + (p.out || '(kosong)') + '\n--- error ---\n' + (p.err || '(kosong)');
      }).join('\n\n');
    }
    async function loadPm2() {
      var box = $('lp-out');
      try {
        var l = await api('/api/pm2/list');
        fillProcs(l.processes || []);
        if (l.daemon === false) { box.textContent = whyNoDaemon(l); setMsg($('lp-msg'), ''); return; }
        var id = sel.value;
        var d = await api('/api/pm2/logs-all?lines=120' + (id !== '' ? '&id=' + encodeURIComponent(id) : ''));
        box.textContent = fmt(d.processes || []); box.scrollTop = box.scrollHeight; setMsg($('lp-msg'), '');
      } catch (e) { box.textContent = ''; setMsg($('lp-msg'), e.message, 'err'); }
    }
    function enter() { loadServer(); loadPm2(); }
    function openFor(p) {
      pendingId = p.id;
      showTab('logs');
    }

    $('log-refresh').addEventListener('click', loadServer);
    $('log-clear').addEventListener('click', async function () {
      if (!confirm('Bersihkan log server?')) return;
      try { await api('/api/logs/server/clear', { method: 'POST' }); await loadServer(); setMsg($('log-msg'), 'Log server dibersihkan', 'ok'); } catch (e) { setMsg($('log-msg'), e.message, 'err'); }
    });
    $('lp-refresh').addEventListener('click', loadPm2);
    sel.addEventListener('change', loadPm2);
    $('lp-flush').addEventListener('click', async function () {
      if (!confirm('Bersihkan semua log PM2?')) return;
      try { await api('/api/pm2/flush', { method: 'POST', json: {} }); await loadPm2(); setMsg($('lp-msg'), 'Log PM2 dibersihkan', 'ok'); } catch (e) { setMsg($('lp-msg'), e.message, 'err'); }
    });
    return { enter: enter, openFor: openFor };
  })();

  // ====================================================================
  // Tunnel (Try Cloudflare): badge di header + panel di Settings > Jaringan & Tunnel
  // ====================================================================
  var tunnel = (function () {
    var last = null;
    function paint(d) {
      last = d;
      var badge = $('tunnel-badge');
      if (badge) {
        badge.textContent = 'Tunnel: ' + (d.running ? 'on' : (d.starting ? '...' : 'off'));
        badge.className = 'badge' + (d.running ? ' on' : '');
      }
      if ($('net-badge')) {
        $('net-badge').textContent = d.running ? 'Aktif' : (d.starting ? 'Memulai...' : 'Nonaktif');
        $('net-badge').classList.toggle('on', !!d.running);
      }
      if ($('net-domain')) { $('net-domain').textContent = d.url || '-'; $('net-domain').href = d.url || '#'; }
      if ($('net-local')) { $('net-local').textContent = d.localUrl || '-'; $('net-local').href = d.localUrl || '#'; }
      if ($('net-start')) $('net-start').disabled = !!(d.running || d.starting);
      if ($('net-stop')) $('net-stop').disabled = !(d.running || d.starting);
      if ($('net-msg')) setMsg($('net-msg'), d.error || (d.installed === false ? 'cloudflared belum terpasang. Jalankan: pkg install cloudflared' : ''), d.error ? 'err' : '');
    }
    async function load() {
      try { var d = await api('/api/tunnel'); paint(d); return d; } catch (e) { return null; }
    }
    async function act(kind) {
      try { paint(await api('/api/tunnel/' + kind, { method: 'POST' })); } catch (e) { setMsg($('net-msg'), e.message, 'err'); }
    }
    if ($('tunnel-badge')) $('tunnel-badge').addEventListener('click', function () { settings.open('net'); });
    if ($('net-start')) $('net-start').addEventListener('click', function () { act('start'); });
    if ($('net-stop')) $('net-stop').addEventListener('click', function () { act('stop'); });
    socket.on('tunnel:status', paint);
    return { load: load };
  })();

  // ====================================================================
  // Settings: akun, sistem, SSH, jaringan & tunnel
  // ====================================================================
  var settings = (function () {
    var modal = $('settings-modal'); var cur = 'akun';
    var TITLES = { akun: 'Akun', tema: 'Tema', sistem: 'Sistem', ssh: 'Akses SSH', net: 'Jaringan & Tunnel' };

    function setState(el, on, onTxt, offTxt) {
      el.textContent = on ? onTxt : offTxt;
      el.className = 'lz-state ' + (on ? 'on' : 'off');
    }

    async function loadAccount() {
      try { var d = await api('/api/settings/account'); $('st-user').textContent = d.username; $('acc-user').placeholder = d.username + ' (tidak diganti)'; paintAvatar(d.avatar); } catch (e) { /* biarkan */ }
    }
    // Foto profil: v = penanda versi (0 = belum ada foto)
    function paintAvatar(v) {
      var has = !!v; var src = has ? '/api/settings/avatar?v=' + v : '';
      [['st-avatar', 'st-uico'], ['av-img', 'av-prev']].forEach(function (pair) {
        var img = $(pair[0]); var box = $(pair[1]); if (!img || !box) return;
        if (!has) { img.hidden = true; img.removeAttribute('src'); box.classList.remove('has-img'); return; }
        img.onload = function () { img.hidden = false; box.classList.add('has-img'); };
        img.onerror = function () { img.hidden = true; box.classList.remove('has-img'); };
        img.src = src;
      });
      $('av-del').disabled = !has;
    }
    // Pangkas jadi persegi 256x256 di browser supaya file kecil
    async function squareDataUrl(file) {
      var bmp = await createImageBitmap(file); var S = 256; var side = Math.min(bmp.width, bmp.height);
      var c = document.createElement('canvas'); c.width = S; c.height = S; var ctx = c.getContext('2d');
      ctx.fillStyle = '#171a21'; ctx.fillRect(0, 0, S, S);
      ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, S, S);
      if (bmp.close) bmp.close();
      return c.toDataURL('image/jpeg', 0.88);
    }
    async function loadSys() {
      try {
        var d = await api('/api/settings/system');
        $('si-os').textContent = d.platform; $('si-host').textContent = d.host; $('si-node').textContent = d.node;
        $('si-ver').textContent = 'v' + d.version; $('si-up').textContent = fmtDur(d.uptime); $('si-pm2').textContent = d.pm2 ? 'Ya' : 'Tidak';
      } catch (e) { setMsg($('st-sys-msg'), e.message, 'err'); }
    }
    function paintSsh(d) {
      setState($('ssh-badge'), d.running, 'Aktif', 'Mati');
      $('ssh-user').textContent = d.user; $('ssh-cmd').textContent = d.localCmd;
      $('ssh-pub').textContent = d.publicCmd || 'Belum diatur (SSH_PUBLIC di .env)';
      $('ssh-auto').textContent = d.autostart ? 'Aktif (dijaga tiap 30 detik)' : 'Nonaktif';
    }
    async function loadSsh(keepMsg) {
      try { paintSsh(await api('/api/ssh')); if (keepMsg !== true) setMsg($('ssh-msg'), ''); } catch (e) { setMsg($('ssh-msg'), e.message, 'err'); }
    }
    async function loadNet() { await tunnel.load(); }
    var LOADERS = { akun: loadAccount, tema: function () { /* dirender theme.js */ }, sistem: loadSys, ssh: loadSsh, net: loadNet };

    function show(p) {
      if (!TITLES[p]) p = 'akun';
      cur = p;
      Object.keys(TITLES).forEach(function (k) { $('st-' + k).hidden = k !== p; });
      Array.prototype.forEach.call($('st-tabs').children, function (b) { b.classList.toggle('active', b.getAttribute('data-st') === p); });
      $('st-title').textContent = TITLES[p];
      LOADERS[p]();
    }
    function open(p) { modal.hidden = false; loadAccount(); show(p || 'akun'); }
    function close() { modal.hidden = true; }

    $('st-tabs').addEventListener('click', function (e) { var b = e.target.closest ? e.target.closest('[data-st]') : null; if (b) show(b.getAttribute('data-st')); });
    $('st-close').addEventListener('click', close);
    modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    $('st-logout').addEventListener('click', doLogout);
    // Tombol Tema di header (theme.js) membuka Settings > Tema; tombol Selesai menutup Settings
    document.addEventListener('cella:open-theme', function () { open('tema'); });
    $('wp-close').addEventListener('click', close);

    // Salin
    modal.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-copy]') : null; if (!b) return;
      var el = $(b.getAttribute('data-copy')); if (!el) return;
      copyText(el.textContent).then(function () {
        b.classList.add('ok'); setTimeout(function () { b.classList.remove('ok'); }, 1200);
      }).catch(function () { /* diabaikan */ });
    });

    // Ganti password / username
    $('acc-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var m = $('acc-msg'); var cp = $('acc-cur').value; var nu = $('acc-user').value.trim(); var np = $('acc-new').value; var np2 = $('acc-new2').value;
      if (!cp) return setMsg(m, 'Password saat ini wajib diisi', 'err');
      if (!np && !nu) return setMsg(m, 'Isi username baru atau password baru', 'err');
      if (np && np.length < 6) return setMsg(m, 'Password baru minimal 6 karakter', 'err');
      if (np !== np2) return setMsg(m, 'Ulangi password baru tidak sama', 'err');
      var btn = e.target.querySelector('button[type=submit]'); btn.disabled = true; setMsg(m, 'Menyimpan...');
      try {
        var d = await api('/api/settings/account', { json: { currentPassword: cp, newUsername: nu, newPassword: np } });
        $('acc-cur').value = ''; $('acc-user').value = ''; $('acc-new').value = ''; $('acc-new2').value = '';
        $('st-user').textContent = d.username; setMsg(m, d.message || 'Akun diperbarui', 'ok');
      } catch (err) { setMsg(m, err.message, 'err'); }
      btn.disabled = false;
    });

    // Foto profil
    $('av-file').addEventListener('change', async function (e) {
      var f = e.target.files[0]; e.target.value = ''; if (!f) return; var m = $('av-msg');
      if (!/^image\//.test(f.type)) return setMsg(m, 'File harus berupa gambar', 'err');
      setMsg(m, 'Mengunggah...');
      try {
        var data = await squareDataUrl(f);
        var d = await api('/api/settings/avatar', { json: { image: data } });
        paintAvatar(d.avatar); setMsg(m, 'Foto profil diperbarui', 'ok');
      } catch (err) { setMsg(m, err.message || 'Gambar tidak bisa dibaca', 'err'); }
    });
    $('av-del').addEventListener('click', async function () {
      if (!confirm('Hapus foto profil?')) return; var m = $('av-msg');
      try { await api('/api/settings/avatar/delete', { method: 'POST' }); paintAvatar(0); setMsg(m, 'Foto profil dihapus', 'ok'); }
      catch (err) { setMsg(m, err.message, 'err'); }
    });

    // Restart panel
    $('st-restart').addEventListener('click', async function () {
      if (!confirm('Restart panel sekarang?')) return;
      var m = $('st-sys-msg'); setMsg(m, 'Meminta restart...');
      try {
        await api('/api/settings/restart', { method: 'POST' });
        setMsg(m, 'Panel restart, halaman dimuat ulang otomatis...', 'ok');
        var tries = 0;
        (function poll() {
          tries++;
          fetch('/api/me', { credentials: 'same-origin' }).then(function (r) { if (r.ok && tries > 1) location.reload(); else if (tries < 40) setTimeout(poll, 1500); }).catch(function () { if (tries < 40) setTimeout(poll, 1500); });
        })();
      } catch (e) { setMsg(m, e.message, 'err'); }
    });

    // SSH
    async function sshAct(kind, btn) {
      var m = $('ssh-msg'); btn.disabled = true; setMsg(m, kind === 'start' ? 'Menyalakan SSH...' : 'Merestart SSH...');
      try { var d = await api('/api/ssh/' + kind, { method: 'POST' }); paintSsh(d); setMsg(m, d.message || 'OK', 'ok'); } catch (e) { setMsg(m, e.message, 'err'); loadSsh(true); }
      btn.disabled = false;
    }
    $('ssh-start').addEventListener('click', function () { sshAct('start', this); });
    $('ssh-restart').addEventListener('click', function () { sshAct('restart', this); });

    return { open: open, close: close };
  })();

  // Start
  tunnel.load();
  showTab(location.hash.slice(1) || 'dashboard');
})();
