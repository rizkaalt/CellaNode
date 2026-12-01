#!/usr/bin/env bash
# ==============================================================================
# lib/cell/checks.sh — Health & diagnostic checks for cell
# ==============================================================================

# Check whether TCP port is open (uses bash /dev/tcp via timeout)
cell_check_tcp() {
  local host="${1:-127.0.0.1}"
  local port="${2:-}"
  [[ -z "$port" ]] && return 1
  timeout 1 bash -c "(exec 3<>/dev/tcp/$host/$port) 2>/dev/null" 2>/dev/null
}

# Measure 9Router status and latency
# Output: OPEN <latency_ms> <http_code> OR CLOSED
cell_check_router() {
  local host="${1:-127.0.0.1}"
  local port="${2:-20128}"

  if command -v curl >/dev/null 2>&1; then
    local res code sec
    res=$(curl -s -o /dev/null -w "%{http_code}:%{time_total}" --connect-timeout 2 "http://${host}:${port}/" 2>/dev/null || echo "FAIL:0")
    code="${res%%:*}"
    sec="${res##*:}"
    if [[ "$code" != "FAIL" && "$code" != "000" && -n "$code" ]]; then
      local lat_ms
      lat_ms=$(awk -v t="$sec" 'BEGIN { printf "%.1f", t * 1000 }' 2>/dev/null || echo "${sec}s")
      echo "OPEN ${lat_ms}ms HTTP_${code}"
      return 0
    fi
  fi

  if cell_check_tcp "$host" "$port"; then
    echo "OPEN unknown_ms TCP_ONLY"
    return 0
  fi

  echo "CLOSED - -"
  return 1
}

cell_get_loadavg() {
  local l
  l=$(uptime 2>/dev/null | sed -n 's/.*load average:[[:space:]]*//p' | tr -d '\r')
  [[ -n "$l" ]] && echo "$l" || echo "N/A"
}

cell_get_uptime() {
  uptime -p 2>/dev/null || uptime 2>/dev/null | awk -F',' '{print $1}'
}

cell_get_ram() {
  if command -v free >/dev/null 2>&1; then
    free -m 2>/dev/null | awk '/Mem:/ {print $2, $3, $4, $7}'
  else
    echo "N/A N/A N/A N/A"
  fi
}

cell_get_disk() {
  local target="${CELL_ROOT:-$HOME}"
  df -h "$target" 2>/dev/null | awk 'NR==2 {print $2, $3, $4, $5}'
}

# Returns PID(s) or empty string
cell_check_process() {
  local pattern="$1"
  [[ -z "$pattern" ]] && return 1
  pgrep -f "$pattern" 2>/dev/null || true
}

cell_hr() {
  printf '%s\n' "--------------------------------------------------"
}

# --- PM2 wrapper (pm2 biasa, tanpa root) ---
cell_pm2() {
  if command -v pm2 >/dev/null 2>&1; then
    pm2 "$@"
  else
    echo "[cell] pm2 belum terpasang. Jalankan: npm install -g pm2" >&2
    return 127
  fi
}

# IP LAN: coba beberapa cara supaya jalan di semua versi Android tanpa root
cell_get_lan_ip() {
  local ip=""
  if command -v ifconfig >/dev/null 2>&1; then
    ip=$(ifconfig 2>/dev/null | grep -o 'inet [0-9.]*' | grep -v '127.0.0.1' | awk '{print $2}' | head -1)
  fi
  if [[ -z "$ip" ]] && command -v ip >/dev/null 2>&1; then
    ip=$(ip -4 addr show 2>/dev/null | grep -o 'inet [0-9.]*' | grep -v '127.0.0.1' | awk '{print $2}' | head -1)
  fi
  if [[ -z "$ip" ]] && command -v termux-wifi-connectioninfo >/dev/null 2>&1; then
    ip=$(termux-wifi-connectioninfo 2>/dev/null | grep -o '"ip": *"[0-9.]*"' | grep -o '[0-9.]\{7,\}' | head -1)
  fi
  echo "${ip:--}"
}

cell_pm2_status() {
  local name="${CELL_PM2_NAME:-cella}"

  # Fast path: bila port panel terbuka, langsung respon online
  if cell_check_tcp 127.0.0.1 "${CELL_PORT:-8080}"; then
    echo "online"
    return 0
  fi

  # Fallback lambat bila port mati/belum up
  local info
  info=$(cell_pm2 jlist 2>/dev/null | grep -E '^\[' | tail -n1)
  if [[ -z "$info" ]]; then
    echo "offline"
    return 0
  fi
  if command -v python3 >/dev/null 2>&1; then
    echo "$info" | python3 -c "import sys, json; data=json.load(sys.stdin); n=sys.argv[1]; print(next((p.get('pm2_env',{}).get('status','offline') for p in data if p.get('name')==n), 'offline'))" "$name" 2>/dev/null || echo "offline"
  else
    echo "$info" | grep -q "\"name\":\"${name}\"" && echo "online" || echo "offline"
  fi
}
