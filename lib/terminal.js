'use strict';

// Web terminal untuk Android/Termux (tanpa root).
// Shell berjalan dengan hak yang sama dengan panel (user Termux), memakai Bash milik Termux.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { HOME, BIN, childEnv } = require('./env');

const TERMUX_BASH = path.join(BIN, 'bash');
const TERMUX_SH = path.join(BIN, 'sh');

const MAX_SHELLS = Math.max(
  1,
  Number(process.env.MAX_TERMINALS) || 3
);

const INIT_FILE = path.join(__dirname, '..', 'data', 'terminal-init.sh');

// Penanda folder aktif: setelah tiap perintah shell mencetak \x01CWD:<path>\x02 dan server
// mengubahnya jadi event term:cwd (dipakai prompt "~ $" di frontend). Tidak tampil di output.
const CWD_CMD = `printf '\\001CWD:%s\\002\\n' "$PWD"\n`;

// Skrip init dimuat lewat BASH_ENV (bukan diketik ke stdin), jadi:
//  - tidak ada echo "trap ':' INT ..." / potongan fungsi di layar terminal
//  - alias dari ~/.bashrc & ~/.bash_aliases ikut dimuat
function initScript() {
  return [
    'unset BASH_ENV',                       // supaya bash anak (script, bash -c) tidak ikut menjalankan init ini
    'stty -echo 2>/dev/null',
    "trap ':' INT",
    'shopt -s expand_aliases',
    '__al="$(grep -hE \'^[[:space:]]*alias[[:space:]]+[A-Za-z0-9_.-]+=\' "$HOME/.bash_aliases" "$HOME/.bashrc" 2>/dev/null)"',
    'eval "$__al" 2>/dev/null',
    'unset __al',
    CWD_CMD.trim(),
  ].join('\n') + '\n';
}

function writeInit() {
  try {
    fs.mkdirSync(path.dirname(INIT_FILE), { recursive: true });
    fs.writeFileSync(INIT_FILE, initScript(), { mode: 0o644 });
    return true;
  } catch (e) {
    return false;
  }
}

// Pesan bawaan bash saat dijalankan tanpa terminal beneran (dan galat skrip init, kalau ada). Disaring supaya layar bersih.
const NOISE_RE = /^(bash: (cannot set terminal process group|no job control in this shell)|[^\n]*terminal-init\.sh: ).*\n?/gm;

const MAX_INPUT = 64 * 1024;
const FLUSH_MS = 40;
const MAX_BUFFER = 256 * 1024;

const active = new Set();

function getShell() {
  // Prioritas utama: Bash Termux
  if (fs.existsSync(TERMUX_BASH)) {
    return {
      bin: TERMUX_BASH,
      // -s = baca perintah dari stdin dan JANGAN interaktif (walau stdin pty) -> tak ada "no job control"
      args: ['--noprofile', '--norc', '-s']
    };
  }

  // Fallback ke sh Termux
  if (fs.existsSync(TERMUX_SH)) {
    return {
      bin: TERMUX_SH,
      args: []
    };
  }

  // Fallback terakhir (sh bawaan Android)
  return {
    bin: '/system/bin/sh',
    args: []
  };
}

function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch (e) {
    try {
      child.kill(signal);
    } catch (e2) {
      // proses sudah mati
    }
  }
}

function attach(socket) {
  let sh = null;

  const buf = {
    out: '',
    err: ''
  };

  let timer = null;

  function flush() {
    timer = null;

    for (const stream of ['out', 'err']) {
      if (buf[stream]) {
        socket.emit('term:out', {
          stream,
          data: buf[stream]
        });

        buf[stream] = '';
      }
    }
  }

  let carry = '';
  function push(stream, chunk) {
    let s = chunk.toString('utf8');
    if (stream === 'out') {
      s = carry + s; carry = '';
      for (;;) {
        const i = s.indexOf('\x01CWD:');
        if (i === -1) break;
        const j = s.indexOf('\x02', i);
        if (j === -1) { carry = s.slice(i); s = s.slice(0, i); break; }
        socket.emit('term:cwd', s.slice(i + 5, j));
        let after = j + 1;
        if (s[after] === '\n') after++;
        s = s.slice(0, i) + s.slice(after);
      }
      if (!s) return;
    }

    if (stream === 'err') {
      s = s.replace(NOISE_RE, '');
      if (!s) return;
    }

    if (buf[stream].length + s.length > MAX_BUFFER) {
      s =
        s.slice(
          0,
          Math.max(0, MAX_BUFFER - buf[stream].length)
        ) +
        '\n[output dipotong]\n';
    }

    buf[stream] += s;

    if (!timer) {
      timer = setTimeout(flush, FLUSH_MS);
    }
  }

  function launch() {
    const shell = getShell();
    const initOk = writeInit();

    const env = childEnv({
      TERM: 'dumb',
      PS1: '',
    });
    if (initOk) env.BASH_ENV = INIT_FILE;

    console.log(`[Cella Terminal] Starting shell: ${shell.bin} (home: ${HOME})`);

    const child = spawn(
      shell.bin,
      shell.args,
      {
        cwd: fs.existsSync(HOME) ? HOME : '/',
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true
      }
    );

    return child;
  }

  function open() {
    if (sh) return;

    if (active.size >= MAX_SHELLS) {
      socket.emit(
        'term:err',
        `Batas ${MAX_SHELLS} terminal aktif tercapai. Tutup tab lain dulu.`
      );
      return;
    }

    const child = launch();

    const wire = (c) => {
      c.stdout.on('data', (d) => {
        push('out', d);
      });

      c.stderr.on('data', (d) => {
        push('err', d);
      });

      c.stdin.on('error', () => {
        // EPIPE ketika shell sudah mati
      });

      c.on('error', (e) => {
        active.delete(c);

        if (sh === c) {
          sh = null;
        }

        socket.emit(
          'term:err',
          'Gagal menjalankan shell: ' + e.message
        );

        socket.emit('term:exit', {
          code: null
        });
      });

      c.on('close', (code, signal) => {
        active.delete(c);

        if (sh === c) {
          sh = null;
        }

        flush();

        socket.emit('term:exit', {
          code,
          signal
        });
      });
    };

    sh = child;

    active.add(child);

    wire(child);

    // Init (alias, penanda folder) dimuat lewat BASH_ENV, tidak diketik ke stdin.
    // Kalau BASH_ENV gagal dibuat, minimal kirim penanda folder supaya prompt tetap jalan.
    if (!fs.existsSync(INIT_FILE)) child.stdin.write(CWD_CMD);

    socket.emit('term:ready', {
      cwd: HOME
    });
  }

  socket.on('term:open', open);

  socket.on('term:input', (line) => {
    if (
      typeof line !== 'string' ||
      line.length > MAX_INPUT
    ) {
      return;
    }

    if (!sh) {
      open();
    }

    if (!sh || !sh.stdin.writable) {
      return;
    }

    sh.stdin.write(
      (line.endsWith('\n') ? line : line + '\n') + CWD_CMD
    );
  });

  socket.on('term:sigint', () => {
    if (sh) {
      killGroup(sh, 'SIGINT');
    }
  });

  socket.on('term:restart', () => {
    if (sh) {
      const old = sh;

      sh = null;

      killGroup(old, 'SIGKILL');
    }

    open();
  });

  socket.on('disconnect', () => {
    if (timer) {
      clearTimeout(timer);
    }

    if (sh) {
      const old = sh;

      sh = null;

      killGroup(old, 'SIGKILL');
    }
  });
}

function killAll() {
  for (const c of active) {
    killGroup(c, 'SIGKILL');
  }

  active.clear();
}

module.exports = {
  attach,
  killAll
};