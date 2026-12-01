#!/usr/bin/env bash
# Perbaikan cepat Termux (tanpa root): izin storage + SSH server + wake lock.

echo "==> Minta izin storage (muncul dialog izin di HP, pilih Izinkan)"
termux-setup-storage

if command -v termux-wake-lock >/dev/null 2>&1; then
  echo "==> Aktifkan wake lock supaya Termux tidak dimatikan saat layar mati"
  termux-wake-lock
fi

echo "==> Jalankan sshd"
pkill sshd 2>/dev/null
sshd

USER_NAME="$(whoami)"
IP="$(ip -4 addr show wlan0 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1)"
[ -z "$IP" ] && command -v termux-wifi-connectioninfo >/dev/null 2>&1 && \
  IP="$(termux-wifi-connectioninfo 2>/dev/null | grep -o '"ip": *"[0-9.]*"' | grep -o '[0-9.]\{7,\}' | head -1)"
echo
echo "SSH Termux aktif di port 8022."
echo "  User : $USER_NAME"
echo "  IP   : ${IP:-(cek di pengaturan WiFi)}"
echo "  Login: ssh -p 8022 ${USER_NAME}@${IP:-IP-HP}"
echo "Kalau belum punya password SSH, jalankan: passwd"
