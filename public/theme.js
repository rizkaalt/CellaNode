/* Cella - Theme (background, overlay darkness, card opacity, blur).
   Deliberately standalone and loaded BEFORE app.js, so the Theme button
   keeps working even if another part of app.js throws an error. */
(function () {
  'use strict';

  var KEY = 'cella_bg';
  var PRESETS = [
    { id: 'gunung',   name: 'Mountain',   css: 'linear-gradient(180deg,#1d5f8a 0%,#14425f 45%,#0a1f33 100%)' },
    { id: 'midnight', name: 'Midnight', css: 'linear-gradient(160deg,#0b1020 0%,#14213d 55%,#1b2f55 100%)' },
    { id: 'aurora',   name: 'Aurora',   css: 'radial-gradient(70% 45% at 15% 10%,rgba(56,189,248,.45),transparent 70%),radial-gradient(65% 45% at 90% 35%,rgba(168,85,247,.38),transparent 70%),linear-gradient(180deg,#07101f,#0b1a2e)' },
    { id: 'senja',    name: 'Sunset',    css: 'linear-gradient(170deg,#1a1033 0%,#4a1d4f 50%,#9a3412 120%)' },
    { id: 'hutan',    name: 'Forest',    css: 'linear-gradient(165deg,#06201a 0%,#0d3b2e 60%,#14532d 100%)' },
    { id: 'grafit',   name: 'Graphite',   css: 'linear-gradient(180deg,#1c1f26,#0c0d10)' }
  ];

  var st = { has: false, v: 0, dim: 55, blur: false, glass: 10 };
  var MAX_SIDE = 1280;
  var saveTimer = null;

  function $(id) { return document.getElementById(id); }

  function lsGet() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function lsSet(v) { try { if (v === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch (e) { /* storage dimatikan */ } }

  function setMsg(text, kind) {
    var el = $('wp-msg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg' + (kind ? ' ' + kind : '');
  }

  async function api(url, opts) {
    var o = Object.assign({ credentials: 'same-origin' }, opts || {});
    if (o.json !== undefined) {
      o.method = o.method || 'POST';
      o.headers = { 'Content-Type': 'application/json' };
      o.body = JSON.stringify(o.json);
      delete o.json;
    }
    var res;
    try { res = await fetch(url, o); } catch (e) { throw new Error('Cannot connect to server'); }
    if (res.status === 401) { location.href = '/login.html'; throw new Error('Session expired'); }
    var data;
    try { data = await res.json(); } catch (e) { throw new Error('Invalid response (' + res.status + ')'); }
    if (!data.ok) throw new Error(data.error || 'Failed (' + res.status + ')');
    return data;
  }

  // Active choice: 'upload' | preset id | 'polos' (plain)
  function choice() {
    var c = lsGet();
    if (c === 'polos') return 'polos';
    if (c === 'upload' && st.has) return 'upload';
    for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === c) return c;
    return st.has ? 'upload' : PRESETS[0].id;
  }

  function presetCss(id) {
    for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === id) return PRESETS[i].css;
    return null;
  }

  function apply(light) {
    var body = document.body;
    var root = document.documentElement.style;
    var c = choice();
    var bg = null;
    if (c === 'upload') bg = "url('/api/wallpaper/image?v=" + st.v + "')";
    else if (c !== 'polos') bg = presetCss(c);

    body.classList.toggle('has-wp', !!bg);
    body.classList.toggle('wp-blur', !!bg && st.blur);
    if (bg) root.setProperty('--wp-url', bg); else root.removeProperty('--wp-url');
    root.setProperty('--wp-dim', (st.dim / 100).toFixed(2));
    // slider 0-100 -> card opacity 0.28 - 0.90 (tanpa backdrop-filter, jadi dasar sedikit lebih pekat agar teks terbaca)
    root.setProperty('--glass-a', (0.28 + (st.glass / 100) * 0.62).toFixed(2));

    if ($('wp-dim')) { $('wp-dim').value = st.dim; $('wp-dim-v').textContent = st.dim; }
    if ($('wp-glass')) { $('wp-glass').value = st.glass; $('wp-glass-v').textContent = st.glass; }
    if ($('wp-blur')) $('wp-blur').checked = !!st.blur;
    if ($('wp-reset')) $('wp-reset').disabled = !st.has;
    if (!light) renderSwatches(); // saat geser slider, jangan bangun ulang daftar preset
  }

  function renderSwatches() {
    var box = $('wp-presets');
    if (!box) return;
    var c = choice();
    box.textContent = '';
    function add(id, name, style) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch' + (id === c ? ' active' : '');
      b.setAttribute('data-bg', id);
      b.setAttribute('aria-label', name);
      b.setAttribute('aria-pressed', id === c ? 'true' : 'false');
      if (style) b.style.backgroundImage = style;
      var s = document.createElement('span');
      s.textContent = name;
      b.appendChild(s);
      box.appendChild(b);
    }
    PRESETS.forEach(function (p) { add(p.id, p.name, p.css); });
    if (st.has) add('upload', 'My photo', "url('/api/wallpaper/image?v=" + st.v + "')");
    add('polos', 'Plain', null);
  }

  function take(d) {
    st = {
      has: !!d.has,
      v: d.v || 0,
      dim: d.dim !== undefined ? d.dim : 55,
      blur: !!d.blur,
      glass: d.glass !== undefined ? d.glass : 10
    };
    apply();
  }

  async function shrink(file) {
    var bmp = await createImageBitmap(file);
    var scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return new Promise(function (resolve, reject) {
      c.toBlob(function (b) { b ? resolve(b) : reject(new Error('Failed to process image')); }, 'image/jpeg', 0.82);
    });
  }

  function saveSettings() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      api('/api/wallpaper/settings', { json: { dim: st.dim, blur: st.blur, glass: st.glass } })
        .catch(function (e) { setMsg(e.message, 'err'); });
    }, 400);
  }

  // Pengaturan tema sekarang ada di Settings > Tema (modal tengah). app.js yang membukanya lewat event ini.
  function openModal() { setMsg(''); renderSwatches(); document.dispatchEvent(new Event('cella:open-theme')); }
  function closeModal() { /* ditutup oleh Settings (app.js) */ }

  // ---- Event delegation: tetap hidup walau elemen dirender ulang ----
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#theme-btn, .js-theme')) { openModal(); return; }
    if (t.closest('#wp-close')) { closeModal(); return; }
    if (t.id === 'wp-modal') { closeModal(); return; } // klik area gelap di luar panel
    var sw = t.closest('.swatch');
    if (sw) { lsSet(sw.getAttribute('data-bg')); apply(); return; }
    if (t.closest('#wp-reset')) {
      api('/api/wallpaper/reset', { method: 'POST' })
        .then(function (d) {
          if (lsGet() === 'upload') lsSet(null);
          take(d);
          setMsg('Photo removed', 'ok');
        })
        .catch(function (err) { setMsg(err.message, 'err'); });
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeModal();
  });

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t) return;
    if (t.id === 'wp-dim') { st.dim = Number(t.value); apply(true); saveSettings(); }
    else if (t.id === 'wp-glass') { st.glass = Number(t.value); apply(true); saveSettings(); }
  });

  document.addEventListener('change', async function (e) {
    var t = e.target;
    if (!t) return;
    if (t.id === 'wp-blur') { st.blur = t.checked; apply(); saveSettings(); return; }
    if (t.id === 'wp-file') {
      var f = t.files && t.files[0];
      t.value = '';
      if (!f) return;
      setMsg('Processing image...');
      try {
        var blob = await shrink(f);
        var fd = new FormData();
        fd.append('wallpaper', blob, 'wallpaper.jpg');
        var res = await fetch('/api/wallpaper', { method: 'POST', body: fd, credentials: 'same-origin' });
        var d = await res.json().catch(function () { return { ok: false, error: 'Invalid response' }; });
        if (!d.ok) throw new Error(d.error || 'Failed to upload');
        lsSet('upload');
        take(d);
        setMsg('Background changed', 'ok');
      } catch (err) {
        setMsg(err && /decoded/i.test(err.message) ? 'Image cannot be read by the browser' : (err && err.message) || 'Failed', 'err');
      }
    }
  });

  // Apply the saved choice immediately (without waiting for the server), then sync with the server
  function init() {
    apply();
    api('/api/wallpaper').then(take).catch(function () { /* tetap pakai preset lokal */ });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
