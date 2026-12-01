#!/usr/bin/env bash
# ==============================================================================
# lib/cell/commands.sh — Subcommand implementations for cell
# ==============================================================================

cell_hr() {
  printf '%s\n' "--------------------------------------------------"
}

# ── STATUS ────────────────────────────────────────────────────────────────────
cmd_status() {
  local uptime loadavg
  uptime=$(cell_get_uptime)
  loadavg=$(cell_get_loadavg)
  local ram_info disk_info
  read -r -a ram_info  <<< "$(cell_get_ram)"
  read -r -a disk_info <<< "$(cell_get_disk)"

  local ram_total="${ram_info[0]:-0}"
  local ram_used="${ram_info[1]:-0}"
  local ram_free="${ram_info[2]:-0}"
  local ram_avail="${ram_info[3]:-0}"
  local disk_size="${disk_info[0]:-N/A}"
  local disk_used="${disk_info[1]:-N/A}"
  local disk_avail="${disk_info[2]:-N/A}"
  local disk_pct="${disk_info[3]:-N/A}"

  cell_hr
  printf " CELLA STATUS\n"
  cell_hr
  printf " Uptime       : %s\n" "$uptime"
  printf " Load Average : %s\n" "$loadavg"
  printf " RAM Usage    : %s MB / %s MB (Free: %s MB, Avail: %s MB)\n" \
    "$ram_used" "$ram_total" "$ram_free" "$ram_avail"
  printf " Storage      : %s / %s (%s) [Free: %s]\n" \
    "$disk_used" "$disk_size" "$disk_pct" "$disk_avail"
  cell_hr
  printf " SERVICE STATUS\n"
  cell_hr
  printf " %-22s : %s\n" "Web Panel (${CELL_PORT:-8080})" "$( cell_check_tcp 127.0.0.1 "${CELL_PORT:-8080}" && echo "OPEN" || echo "CLOSED" )"
  if [[ -n "${ROUTER_PORT:-}" ]]; then
    printf " %-22s : %s\n" "9Router (${ROUTER_PORT})"  "$( cell_check_tcp 127.0.0.1 "${ROUTER_PORT}" && echo "OPEN" || echo "CLOSED" )"
  fi

  local pm2_status
  pm2_status=$(cell_pm2_status 2>/dev/null)
  printf " %-22s : %s\n" "PM2 (${CELL_PM2_NAME:-cella})" "${pm2_status:-UNKNOWN}"

  local p
  for p in "${SSH_PORTS[@]:-8022 22}"; do
    printf " %-22s : %s\n" "SSH ($p)" "$( cell_check_tcp 127.0.0.1 "$p" && echo "OPEN" || echo "CLOSED" )"
  done
  cell_hr
}

# ── SSH ───────────────────────────────────────────────────────────────────────
cmd_ssh() {
  local host="${SSH_HOST:-127.0.0.1}"
  cell_hr
  printf " SSH PORT CHECK  (Host: %s)\n" "$host"
  cell_hr
  printf " %-8s  %-10s  %-20s\n" "PORT" "STATUS" "NOTE"
  printf " %-8s  %-10s  %-20s\n" "----" "------" "----"
  for p in "${SSH_PORTS[@]:-8022 22}"; do
    local note="Standard SSH"
    [[ "$p" == "8022" ]] && note="Termux Default SSH"
    local st; cell_check_tcp "$host" "$p" && st="OPEN" || st="CLOSED"
    printf " %-8s  %-10s  %-20s\n" "$p" "$st" "$note"
  done
  cell_hr
}

# ── ROUTER ────────────────────────────────────────────────────────────────────
cmd_router() {
  if [[ -z "${ROUTER_PORT:-}" ]]; then
    echo "[cell] 9Router tidak dikonfigurasi. Isi ROUTER_PORT di config/cell.conf untuk mengaktifkan."
    return 0
  fi
  local host="${ROUTER_HOST:-127.0.0.1}"
  local port="${ROUTER_PORT}"
  cell_hr
  printf " 9ROUTER GATEWAY CHECK\n"
  cell_hr
  printf " Target   : %s:%s\n" "$host" "$port"
  local result status lat detail
  result=$(cell_check_router "$host" "$port")
  read -r status lat detail <<< "$result"
  if [[ "$status" == "OPEN" ]]; then
    printf " Status   : OPEN\n"
    printf " Latency  : %s\n" "$lat"
    printf " Response : %s\n" "$detail"
  else
    printf " Status   : CLOSED / UNREACHABLE\n"
  fi
  cell_hr
}

# ── SERVICES ──────────────────────────────────────────────────────────────────
cmd_services() {
  cell_hr
  printf " SERVER SERVICES STATUS\n"
  cell_hr
  printf " %-24s  %-10s  %-12s\n" "SERVICE" "STATUS" "PID"
  printf " %-24s  %-10s  %-12s\n" "-------" "------" "---"
  for item in "${SERVICES[@]}"; do
    local name="${item%%:*}"
    local pattern="${item#*:}"
    local pids
    pids=$(cell_check_process "$pattern" | tr '\n' ',' | sed 's/,$//')
    if [[ -n "$pids" ]]; then
      local pid_short="$pids"
      [[ ${#pid_short} -gt 12 ]] && pid_short="${pid_short:0:9}..."
      printf " %-24s  %-10s  %-12s\n" "$name" "ACTIVE" "$pid_short"
    else
      printf " %-24s  %-10s  %-12s\n" "$name" "INACTIVE" "-"
    fi
  done
  cell_hr
}

# ── LOG ───────────────────────────────────────────────────────────────────────
cmd_log() {
  local target_file="${1:-}"
  local lines="${2:-${LOG_DEFAULT_LINES:-30}}"
  local log_dir="${LOG_DIR:-${CELL_ROOT}/data/logs}"

  # Juga tampilkan pm2 logs jika tersedia
  local pm2_logs="${PM2_HOME:-$HOME/.pm2}/logs"
  local extra_logs=()
  [[ -d "$pm2_logs" ]] && extra_logs=( "$pm2_logs" )

  if [[ ! -d "$log_dir" && ${#extra_logs[@]} -eq 0 ]]; then
    echo "[cell] Direktori log tidak ditemukan: $log_dir"
    return 1
  fi

  local files=()
  if [[ -d "$log_dir" ]]; then
    while IFS= read -r f; do [[ -n "$f" ]] && files+=("$f"); done \
      < <(find "$log_dir" -maxdepth 2 -type f -name '*.log*' 2>/dev/null | sort)
  fi
  for edir in "${extra_logs[@]}"; do
    while IFS= read -r f; do [[ -n "$f" ]] && files+=("$f"); done \
      < <(find "$edir" -maxdepth 1 -type f -name '*.log' 2>/dev/null | sort)
  done

  if [[ -n "$target_file" ]]; then
    if [[ "$target_file" =~ ^[0-9]+$ ]] && (( target_file >= 1 && target_file <= ${#files[@]} )); then
      target_file="${files[$((target_file - 1))]}"
    elif [[ ! -f "$target_file" ]] && [[ -f "${log_dir}/${target_file}" ]]; then
      target_file="${log_dir}/${target_file}"
    fi
    cell_hr
    printf " LOG: %s  (Tail %s baris)\n" "$(basename "$target_file")" "$lines"
    cell_hr
    tail -n "$lines" "$target_file"
    cell_hr
    return 0
  fi

  if [[ ${#files[@]} -eq 0 ]]; then
    echo "[cell] Tidak ada file log ditemukan."
    return 0
  fi

  cell_hr
  printf " DAFTAR FILE LOG\n"
  cell_hr
  local i=1
  for f in "${files[@]}"; do
    local sz; sz=$(ls -lh "$f" 2>/dev/null | awk '{print $5}')
    printf " [%d] %-40s (%s)\n" "$i" "$f" "$sz"
    ((i++))
  done
  cell_hr

  if [[ -t 0 ]]; then
    printf "Pilih nomor log (1-%d, q=batal): " "${#files[@]}"
    local choice; read -r choice
    [[ "$choice" =~ ^[Qq]$ || -z "$choice" ]] && { echo "Dibatalkan."; return 0; }
    if [[ "$choice" =~ ^[0-9]+$ ]] && (( choice >= 1 && choice <= ${#files[@]} )); then
      local picked="${files[$((choice - 1))]}"
      printf "Jumlah baris [default %s]: " "$lines"
      local n; read -r n
      [[ -n "$n" && "$n" =~ ^[0-9]+$ ]] && lines="$n"
      printf "\n--- %s (Tail %s) ---\n" "$(basename "$picked")" "$lines"
      tail -n "$lines" "$picked"
    else
      echo "[cell] Pilihan tidak valid."
    fi
  else
    tail -n "$lines" "${files[0]}"
  fi
}

# ── PING ──────────────────────────────────────────────────────────────────────
cmd_ping() {
  local target="${1:-}"
  if [[ -z "$target" ]]; then
    if [[ -t 0 ]]; then
      printf "Host/IP target [default %s]: " "${PING_DEFAULT_HOST:-1.1.1.1}"
      read -r target
    fi
    target="${target:-${PING_DEFAULT_HOST:-1.1.1.1}}"
  fi
  cell_hr
  printf " PING TEST: %s  (3 paket, timeout 2s)\n" "$target"
  cell_hr
  ping -c 3 -W 2 "$target" 2>&1 || printf "[cell] Ping ke %s gagal.\n" "$target"
  cell_hr
}

# ── UPTIME ────────────────────────────────────────────────────────────────────
cmd_uptime() {
  cell_hr
  printf " UPTIME & WAKTU\n"
  cell_hr
  printf " Waktu Server : %s\n" "$(date '+%Y-%m-%d %H:%M:%S')"
  printf " Uptime       : %s\n" "$(cell_get_uptime)"
  cell_hr
}

# ── UPDATE ────────────────────────────────────────────────────────────────────
cmd_update() {
  cell_hr
  printf " UPDATE PACKAGES\n"
  cell_hr

  printf " [1] pkg update...\n"
  pkg update -y 2>&1 | tail -3

  printf "\n [2] pkg upgrade...\n"
  pkg upgrade -y 2>&1 | tail -5

  # 9Router bersifat opsional: hanya diperbarui kalau sudah terpasang
  local router_dir
  router_dir="$(npm root -g 2>/dev/null)/9router"
  if [[ -d "$router_dir" ]]; then
    cell_hr
    printf " UPDATE 9ROUTER ke versi latest\n"
    cell_hr
    local current_ver latest_ver
    current_ver=$(grep -m1 '"version"' "$router_dir/package.json" 2>/dev/null | grep -o '[0-9][0-9.]*' | head -1)
    printf " Versi saat ini : %s\n" "${current_ver:-unknown}"
    latest_ver=$(npm view 9router version 2>/dev/null | tail -1)
    printf " Versi terbaru  : %s\n" "${latest_ver:-unknown}"
    if [[ "$current_ver" == "$latest_ver" && -n "$current_ver" ]]; then
      printf " 9Router sudah versi terbaru. Tidak perlu update.\n"
    else
      printf " Mengupdate 9router via npm...\n"
      npm install -g 9router@latest 2>&1 | tail -5
      printf " Selesai. Restart 9Router agar versi baru aktif.\n"
    fi
  fi

  cell_hr
  printf " Semua update selesai.\n"
  cell_hr
}

# ── RESTART ───────────────────────────────────────────────────────────────────
cmd_restart() {
  cell_hr
  printf " RESTART SERVER  (via pm2)\n"
  cell_hr
  printf " Menjalankan: pm2 restart %s\n\n" "${CELL_PM2_NAME:-cella}"
  cell_pm2 restart "${CELL_PM2_NAME:-cella}" 2>&1
  cell_hr
  printf " Server sedang di-restart. Cek status dengan 'cella status'.\n"
  cell_hr
}

# ── STOP ──────────────────────────────────────────────────────────────────────
cmd_stop() {
  cell_hr
  printf " STOP SERVER  (via pm2)\n"
  cell_hr
  printf " Menjalankan: pm2 stop %s\n\n" "${CELL_PM2_NAME:-cella}"
  cell_pm2 stop "${CELL_PM2_NAME:-cella}" 2>&1
  cell_hr
  printf " Server dihentikan. Jalankan 'cella restart' untuk menghidupkan kembali.\n"
  cell_hr
}

# ── LOGS (live) ───────────────────────────────────────────────────────────────
cmd_logs() {
  local target="${1:-${CELL_PM2_NAME:-cella}}"
  cell_hr
  printf " LIVE LOGS PM2  (app: %s)  Ctrl+C untuk berhenti\n" "$target"
  cell_hr
  cell_pm2 logs "$target" --raw --lines 50 2>&1
}

# ── REPORT ────────────────────────────────────────────────────────────────────
cmd_report() {
  local ts; ts=$(date +%Y%m%d-%H%M%S)
  local report_dir="${CELL_ROOT}/backups/report-${ts}"
  # ~/storage/downloads ada setelah `termux-setup-storage`; kalau belum, simpan di folder backups project
  local dl_dir="${HOME}/storage/downloads"
  [[ -d "$dl_dir" ]] || dl_dir="${CELL_ROOT}/backups"

  cell_hr
  printf " MEMBUAT REPORT DIAGNOSA\n"
  cell_hr

  mkdir -p "$report_dir"

  # System info
  {
    printf "Generated : %s\n" "$(date)"
    printf "Uptime    : %s\n" "$(cell_get_uptime)"
    printf "Load      : %s\n" "$(cell_get_loadavg)"
    printf "RAM       : $(free -m 2>/dev/null | awk '/Mem:/ {print $3"/"$2" MB"}')\n"
    printf "Disk      : $(df -h "${CELL_ROOT}" 2>/dev/null | awk 'NR==2 {print $3"/"$2}')\n"
    printf "\nPM2 List:\n"
    cell_pm2 list 2>/dev/null
    printf "\nRunning node processes:\n"
    pgrep -af node 2>/dev/null | head -20
  } > "$report_dir/system.txt"

  # Salin log pm2
  if [[ -d "${PM2_HOME:-$HOME/.pm2}/logs" ]]; then
    mkdir -p "$report_dir/pm2-logs"
    cp "${PM2_HOME:-$HOME/.pm2}/logs/${CELL_PM2_NAME:-cella}-"*.log "$report_dir/pm2-logs/" 2>/dev/null || true
  fi

  # Salin log cell
  if [[ -d "${CELL_ROOT}/data/logs" ]]; then
    mkdir -p "$report_dir/app-logs"
    cp "${CELL_ROOT}/data/logs/"*.log "$report_dir/app-logs/" 2>/dev/null || true
  fi

  # Zip ke Downloads
  local zipfile="${dl_dir}/cella-report-${ts}.zip"
  mkdir -p "$dl_dir"
  if zip -r "$zipfile" "$report_dir" >/dev/null 2>&1; then
    printf " Report tersimpan di:\n"
    printf "   %s\n" "$zipfile"
  else
    cp -r "$report_dir" "$dl_dir/"
    printf " Report tersimpan di:\n"
    printf "   %s/report-%s/\n" "$dl_dir" "$ts"
  fi
  cell_hr
}

# ── HELP ──────────────────────────────────────────────────────────────────────
cmd_help() {
  cat <<'EOF'
Penggunaan:
  cella                      TUI interaktif (Arrow key + Enter)
  cella <subcommand> [args]  Jalankan langsung tanpa TUI

Subcommand:
  cella status               Status sistem + layanan (web panel, SSH, PM2)
  cella ssh                  Cek port SSH 8022 & 22
  cella router               Cek 9Router (opsional, lihat config/cell.conf)
  cella services             Status semua service yang dipantau
  cella log [file] [n]       Pilih file log & tail N baris
  cella logs [app]           Live log PM2 (default: cella)
  cella ping [host]          Ping test ke host/IP
  cella uptime               Uptime sistem & waktu sekarang
  cella update               pkg update + pkg upgrade
  cella restart              Restart server via pm2 (app: cella)
  cella stop                 Stop server via pm2 (app: cella)
  cella report               Ekspor diagnosa (zip) ke folder Download
  cella help                 Tampilkan panduan ini

Navigasi TUI:
  [Up / Down]   Pindah pilihan
  [Enter]       Pilih menu
  [q / ESC]     Keluar
EOF
}
