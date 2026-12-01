#!/usr/bin/env bash
# ==============================================================================
# lib/cell/tui.sh — Interactive arrow-key TUI dashboard for cell
# ==============================================================================

cell_tui_cleanup() {
  stty sane 2>/dev/null || true
  printf '\e[?25h\e[0m' 2>/dev/null || true
}

CELL_KEY=""

cell_tui_read_key() {
  CELL_KEY=""
  local k c2

  # read gagal (EOF / TTY hilang) -> return 1 supaya loop TUI break, bukan spin
  IFS= read -rsn1 k 2>/dev/null || return 1

  # Enter: read -rsn1 menghasilkan string kosong untuk CR/LF
  if [[ -z "$k" || "$k" == $'\n' || "$k" == $'\r' ]]; then
    CELL_KEY="ENTER"
    return 0
  fi

  # Escape sequence (panah atas/bawah/dll)
  if [[ "$k" == $'\x1b' ]]; then
    read -rsn2 -t 0.05 c2 2>/dev/null || c2=""
    case "$c2" in
      '[A') CELL_KEY="UP"    ; return 0 ;;
      '[B') CELL_KEY="DOWN"  ; return 0 ;;
      '[C') CELL_KEY="RIGHT" ; return 0 ;;
      '[D') CELL_KEY="LEFT"  ; return 0 ;;
    esac
    CELL_KEY="ESC"
    return 0
  fi

  case "$k" in
    ' ') CELL_KEY="ENTER" ;;
    q|Q) CELL_KEY="QUIT"  ;;
    *)   CELL_KEY="$k"    ;;
  esac
}

# Cache banner — arrow key tidak reload network (instan, 0ms)
CELL_CACHED_BANNER=""

cell_tui_refresh_banner() {
  local ssh_st="CLOSED" rt_st="CLOSED" pm2_st="unknown" lan_ip="-"

  cell_check_tcp 127.0.0.1 "${SSH_PORTS[0]:-8022}" && ssh_st="OPEN"

  # 9Router bersifat opsional: baris hanya tampil kalau ROUTER_PORT diisi di config/cell.conf
  local router_line=""
  if [[ -n "${ROUTER_PORT:-}" ]]; then
    local rt_res
    rt_res=$(cell_check_router "${ROUTER_HOST:-127.0.0.1}" "${ROUTER_PORT}")
    [[ "${rt_res%% *}" == "OPEN" ]] && rt_st="OPEN"
    router_line=" Router : ${ROUTER_PORT} $rt_st"
  fi

  pm2_st=$(cell_pm2_status 2>/dev/null)
  [[ -z "$pm2_st" ]] && pm2_st="unknown"

  lan_ip=$(cell_get_lan_ip)

  local up_str
  up_str=$(cell_get_uptime)

  local -a art=(
    '⠀⠀⠀⠀⠀⠀⢀⣤⣶⣶⣖⣦⣄⡀⠀⠀⠀⠀⠀⠀'
    '⠀⠀⠀⠀⢀⣾⡟⣉⣽⣿⢿⡿⣿⣿⣆⠀⠀⠀⠀⠀'
    '⠀⠀⠀⢠⣿⣿⣿⡗⠋⠙⡿⣷⢌⣿⣿⠀⠀⠀⠀⠀'
    '⣷⣄⣀⣿⣿⣿⣿⣷⣦⣤⣾⣿⣿⣿⡿⠀⠀⠀⠀⠀'
    '⠈⠙⠛⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣧⡀⠀⢀⠀⠀'
    '⠀⠀⠀⠸⣿⣿⣿⣿⣿⣿⣿⣿⣿⡟⠻⠿⠿⠋⠀⠀'
    '⠀⠀⠀⠀⠹⣿⣿⣿⣿⣿⣿⣿⣿⡇⠀⠀⠀⠀⠀⠀'
    '⠀⠀⠀⠀⠀⠈⢿⣿⣿⣿⣿⣿⣿⣇⠀⠀⠀⠀⠀⡄'
    '⠀⠀⠀⠀⠀⠀⠀⠙⢿⣿⣿⣿⣿⣿⣆⠀⠀⠀⠀⢀'
    '⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠻⣿⣿⣿⣿⣷⣶⣴⣾⠏'
    '⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠉⠛⠛⠛⠋⠁⠀'
  )

  local -a info=(
    " \e[1;36mCELLA\e[0m"
    " Host   : ${SSH_HOST:-127.0.0.1}"
    " LAN    : $lan_ip"
    " PM2    : $pm2_st"
    " SSH    : ${SSH_PORTS[0]:-8022} $ssh_st"
    "${router_line}"
    " Uptime : $up_str"
    ""
    ""
    ""
    ""
  )

  CELL_CACHED_BANNER=""
  local i
  for i in "${!art[@]}"; do
    CELL_CACHED_BANNER+=$(printf '%b   \e[32m│\e[0m%b\n' "${art[$i]}" "${info[$i]}")
    CELL_CACHED_BANNER+=$'\n'
  done
}

cell_tui_draw_menu() {
  local -a items=( "${!1}" )
  local selected="$2"

  printf '\e[H\e[2J'
  printf '%b' "$CELL_CACHED_BANNER"
  printf '%s\n' "=================================================="
  printf " Navigasi: [Up/Down] [Enter] [q: Keluar]\n"
  cell_hr

  local i
  for i in "${!items[@]}"; do
    if (( i == selected )); then
      printf " \e[7m > %-44s \e[0m\n" "${items[$i]}"
    else
      printf "   %-44s \n" "${items[$i]}"
    fi
  done
  cell_hr
}

cell_tui_run() {
  trap cell_tui_cleanup EXIT INT TERM

  stty -echo -icanon min 1 time 0 2>/dev/null || true
  printf '\e[?25l' 2>/dev/null || true

  local -a menu_labels=(
    "Status    - Sistem + layanan aktif"
    "SSH       - Cek port SSH (8022 & 22)"
    "Router    - Cek 9Router (opsional)"
    "Services  - Status semua service"
    "Log       - Pilih file log, tail N baris"
    "Logs      - Live log PM2 (Ctrl+C stop)"
    "Ping      - Ping test host/IP"
    "Uptime    - Uptime & waktu server"
    "Update    - pkg update/upgrade"
    "Restart   - Restart server (pm2)"
    "Stop      - Stop server (pm2)"
    "Report    - Export diagnosa ke Download"
    "Exit      - Keluar"
  )

  local selected=0
  local total=${#menu_labels[@]}

  cell_tui_refresh_banner

  while true; do
    cell_tui_draw_menu menu_labels[@] "$selected"

    # ponytail: read gagal = TTY mati/disconnect. Keluar, jangan busy-loop 100% CPU.
    if ! cell_tui_read_key; then
      printf '\n'
      break
    fi

    case "$CELL_KEY" in
      UP)   (( selected = (selected - 1 + total) % total )) ;;
      DOWN) (( selected = (selected + 1) % total )) ;;
      ENTER)
        stty sane 2>/dev/null || true
        printf '\e[?25h\e[0m\n'

        case "$selected" in
          0)  cmd_status   ;;
          1)  cmd_ssh      ;;
          2)  cmd_router   ;;
          3)  cmd_services ;;
          4)  cmd_log      ;;
          5)  cmd_logs     ;;
          6)  cmd_ping     ;;
          7)  cmd_uptime   ;;
          8)  cmd_update   ;;
          9)  cmd_restart  ;;
          10) cmd_stop     ;;
          11) cmd_report   ;;
          12) printf "Keluar dari cella.\n"; break ;;
        esac

        printf "\nTekan [Enter] untuk kembali ke menu..."
        read -r _dummy 2>/dev/null || true

        cell_tui_refresh_banner

        stty -echo -icanon min 1 time 0 2>/dev/null || true
        printf '\e[?25l'
        ;;
      QUIT|ESC)
        stty sane 2>/dev/null || true
        printf '\e[?25h\e[0m\n'
        printf "Keluar dari cella.\n"
        break
        ;;
    esac
  done

  cell_tui_cleanup
}
