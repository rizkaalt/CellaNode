#!/usr/bin/env bash
# Cella - launcher
# Pemakaian:
#   ./start.sh            jalankan (setup login otomatis kalau belum ada)
#   ./start.sh --reset    tanya ulang username dan password admin

set -e
cd "$(dirname "$(readlink -f "$0")")"

APP_NAME="cella"
ENV_FILE=".env"
ENV_EXAMPLE=".env.example"
SECRET_FILE="data/.session-secret"
DEFAULT_PORT=8080

info() { printf '[cella] %s\n' "$*"; }
fail() { printf '[cella] ERROR: %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail "node belum terpasang. Jalankan ./install.sh dulu"
command -v pm2  >/dev/null 2>&1 || fail "pm2 belum terpasang. Jalankan ./install.sh dulu"

# ---------- dependensi (yarn) ----------
if [ ! -d node_modules ] || ! node -e "require('bcryptjs')" >/dev/null 2>&1; then
  command -v yarn >/dev/null 2>&1 || fail "yarn belum terpasang. Jalankan ./install.sh dulu"
  info "Memasang dependensi (yarn install)..."
  yarn install --production --non-interactive
fi

chmod +x install.sh bin/* scripts/*.sh 2>/dev/null || true

# ---------- session secret (otomatis) ----------
mkdir -p data/logs data/sessions uploads/photos
if [ ! -s "$SECRET_FILE" ]; then
  info "Membuat session secret baru..."
  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))" > "$SECRET_FILE"
  chmod 600 "$SECRET_FILE" 2>/dev/null || true
fi

# ---------- helper ----------
# Ubah satu baris KEY=VALUE di .env tanpa menyentuh baris lain (komentar dan opsi lain tetap utuh).
set_env() {
  ENV_KEY="$1" ENV_VAL="$2" ENV_PATH="$ENV_FILE" node -e '
    const fs = require("fs");
    const { ENV_KEY: k, ENV_VAL: v, ENV_PATH: p } = process.env;
    const line = k + "=" + v;
    let t = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
    const re = new RegExp("^" + k + "=.*$", "m");
    t = re.test(t) ? t.replace(re, () => line) : t.replace(/\n*$/, "\n") + line + "\n";
    fs.writeFileSync(p, t);
  '
}
get_env() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | head -n1 | cut -d= -f2- || true; }

find_free_port() {
  node -e "
    const net = require('net');
    let p = parseInt(process.argv[1], 10);
    (function tryPort() {
      const s = net.createServer();
      s.once('error', () => { p++; tryPort(); });
      s.once('listening', () => s.close(() => console.log(p)));
      s.listen(p, '0.0.0.0');
    })();
  " "$1"
}

detect_ip() {
  local ip=""
  ip=$(ip -4 addr show wlan0 2>/dev/null | awk '/inet /{sub("/.*","",$2); print $2; exit}')
  [ -z "$ip" ] && ip=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')
  [ -z "$ip" ] && ip=$(ifconfig 2>/dev/null | awk '/inet / && $2!="127.0.0.1"{print $2; exit}')
  [ -z "$ip" ] && ip="localhost"
  printf '%s' "$ip"
}

# ---------- setup login ----------
need_setup=0
[ "$1" = "--reset" ] && need_setup=1
[ ! -f "$ENV_FILE" ] && need_setup=1
if [ "$need_setup" -eq 0 ]; then
  grep -q "^ADMIN_PASS_HASH='.\+'" "$ENV_FILE" || need_setup=1
fi

if [ "$need_setup" -eq 1 ]; then
  [ -t 0 ] || fail "Setup login butuh terminal interaktif. Jalankan ./start.sh langsung dari Termux"

  # .env baru dibuat dari .env.example supaya semua opsi dan komentarnya ikut
  if [ ! -f "$ENV_FILE" ]; then
    if [ -f "$ENV_EXAMPLE" ]; then cp "$ENV_EXAMPLE" "$ENV_FILE"; else : > "$ENV_FILE"; fi
  fi

  echo
  echo "=== Setup login Cella ==="

  read -r -p "Username admin [admin]: " ADMIN_USER
  ADMIN_USER=${ADMIN_USER:-admin}

  while true; do
    read -r -s -p "Password: " P1; echo
    if [ "${#P1}" -lt 6 ]; then
      echo "Password minimal 6 karakter."
      continue
    fi
    read -r -s -p "Ulangi password: " P2; echo
    [ "$P1" = "$P2" ] && break
    echo "Password tidak sama, coba lagi."
  done

  HASH=$(CELLA_PASS="$P1" node -e "console.log(require('bcryptjs').hashSync(process.env.CELLA_PASS,10))")
  unset P1 P2
  [ -z "$HASH" ] && fail "Gagal membuat hash password"

  PORT_NOW=$(get_env PORT)
  [ -z "$PORT_NOW" ] && PORT_NOW=$(find_free_port "$DEFAULT_PORT")

  set_env ADMIN_USER "$ADMIN_USER"
  set_env ADMIN_PASS_HASH "'${HASH}'"
  set_env PORT "$PORT_NOW"
  set_env SESSION_SECRET ""
  chmod 600 "$ENV_FILE" 2>/dev/null || true
  info "Konfigurasi disimpan di $ENV_FILE"
fi

# ---------- baca port & user untuk ditampilkan ----------
PORT=$(get_env PORT); PORT=${PORT:-$DEFAULT_PORT}
ADMIN_USER=$(get_env ADMIN_USER); ADMIN_USER=${ADMIN_USER:-admin}

# ---------- jalankan dengan pm2 ----------
if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  info "Proses sudah ada, restart..."
  pm2 restart "$APP_NAME" --update-env
else
  info "Menjalankan proses baru..."
  pm2 start server.js --name "$APP_NAME" --cwd "$PWD"
fi
pm2 save >/dev/null 2>&1 || true

echo
info "Cella berjalan."
info "Buka : http://$(detect_ip):${PORT}"
info "User : ${ADMIN_USER}"
