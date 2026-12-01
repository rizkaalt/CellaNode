#!/usr/bin/env bash
# Kemas project menjadi cella.zip untuk dipindahkan / dibackup.
# Dikecualikan: node_modules, .env (rahasia, pakai .env.example), session, log, dan foto hasil upload.
# Pakai:  bash build.sh   -> hasil: ../cella.zip
set -e

cd "$(dirname "$0")"
NAME="$(basename "$(pwd)")"

command -v zip >/dev/null 2>&1 || { echo "zip belum terinstall. Jalankan: pkg install zip"; exit 1; }

chmod +x scripts/*.sh build.sh
mkdir -p uploads/photos data/logs data/sessions
# .gitkeep supaya folder kosong ikut masuk ZIP
touch uploads/photos/.gitkeep data/logs/.gitkeep data/sessions/.gitkeep

cd ..
rm -f cella.zip
zip -r cella.zip "$NAME" \
  -x "$NAME/node_modules/*" \
  -x "$NAME/.env" \
  -x "$NAME/package-lock.json" \
  -x "$NAME/yarn.lock" \
  -x "$NAME/data/.session-secret" \
  -x "$NAME/data/sessions/*.json" \
  -x "$NAME/data/apps.json" \
  -x "$NAME/data/wallpaper.*" \
  -x "$NAME/data/logs/*.log*" \
  -x "$NAME/uploads/photos/[0-9]*" \
  -x "$NAME/*.zip"

echo "Selesai: $(pwd)/cella.zip"
