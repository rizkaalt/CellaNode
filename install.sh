#!/usr/bin/env bash
# CellaNode - installer untuk Termux (tanpa root)
# Pasang paket yang dibutuhkan, pm2 + yarn, dependensi project, lalu langsung jalankan ./start.sh

set -e
cd "$(dirname "$(readlink -f "$0")")"

info() { printf '\n[install] %s\n' "$*"; }
warn() { printf '[install] PERINGATAN: %s\n' "$*" >&2; }

export DEBIAN_FRONTEND=noninteractive

if command -v pkg >/dev/null 2>&1; then
  info "Update dan upgrade paket Termux"
  pkg update -y
  pkg upgrade -y -o Dpkg::Options::=--force-confnew

  info "Paket wajib: nodejs-lts git openssh procps zip unzip curl"
  pkg install -y nodejs-lts git openssh procps zip unzip curl

  # Paket pendukung fitur. Kalau salah satu gagal, panel tetap bisa jalan.
  #   cloudflared = tunnel publik, termux-api = baterai & notifikasi, ffmpeg = thumbnail media
  for p in cloudflared termux-api ffmpeg; do
    info "Paket fitur: $p"
    pkg install -y "$p" || warn "$p gagal dipasang, fitur terkait tidak aktif"
  done
else
  warn "Perintah 'pkg' tidak ada (bukan Termux). Lewati paket sistem, pastikan node >= 18 sudah terpasang."
  command -v node >/dev/null 2>&1 || { echo "node belum terpasang" >&2; exit 1; }
fi

info "Pasang yarn dan pm2 (global)"
npm install -g yarn pm2

info "Pasang modul project dengan yarn"
yarn install --production --non-interactive

chmod +x start.sh bin/* scripts/*.sh 2>/dev/null || true

# Perintah 'cella' (TUI di terminal): symlink supaya langsung bisa dipakai, alias di ~/.bashrc sebagai cadangan
CELLA_BIN="$PWD/bin/cell"
if [ -n "$PREFIX" ] && [ -d "$PREFIX/bin" ]; then
  [ -L "$PREFIX/bin/cell" ] && rm -f "$PREFIX/bin/cell"
  ln -sf "$CELLA_BIN" "$PREFIX/bin/cella" || true
fi
BASHRC="$HOME/.bashrc"
touch "$BASHRC"
if ! grep -q '# CellaNode' "$BASHRC" 2>/dev/null; then
  printf "\n# CellaNode\nalias cella='%s'\n" "$CELLA_BIN" >> "$BASHRC"
fi

# Izin storage untuk galeri media dan File Manager (muncul dialog izin sekali saja)
if command -v termux-setup-storage >/dev/null 2>&1 && [ ! -d "$HOME/storage" ]; then
  info "Minta izin storage, pilih Izinkan di dialog yang muncul"
  termux-setup-storage || true
  sleep 3
fi

info "Instalasi selesai, menjalankan Cella"
echo "Perintah terminal: ketik  cella  untuk membuka TUI."
echo "Catatan: pasang aplikasi Termux:API (sumber sama dengan Termux) supaya baterai dan notifikasi terbaca."
echo
exec ./start.sh
