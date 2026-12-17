#!/usr/bin/env bash
# Membuka SSH tunnel ke PostgreSQL portal (cloud.finlup.id). Jalankan di laptop, bukan di VPS.
#
# Pemakaian:
#   scripts/pgportal-tunnel.sh up              # foreground, berhenti dengan Ctrl+C
#   scripts/pgportal-tunnel.sh up -d           # background, PID di ~/.pgportal/tunnel.pid
#   scripts/pgportal-tunnel.sh status          # cek apakah port lokal menerima koneksi
#   scripts/pgportal-tunnel.sh down            # hentikan tunnel background
#   scripts/pgportal-tunnel.sh up --dry-run    # tampilkan perintah ssh, tanpa menjalankan
#
# Konfigurasi (env, opsional; default sudah sesuai dengan portal):
#   PGP_SSH_HOST    host SSH di VPS          (default: db.finlup.id)
#   PGP_SSH_USER    user Linux tunnel        (default: pgtunnel)
#   PGP_SSH_KEY     private key di laptop    (default: ~/.ssh/id_ed25519_pgportal)
#   PGP_LOCAL_PORT  port lokal               (default: 15432)
#
# Skrip ini hanya meneruskan port ke 127.0.0.1:5432 di VPS. User pgtunnel tidak punya shell.
# Login ke database tetap butuh role dan password project (DATABASE_URL dari portal).
set -euo pipefail

SSH_HOST="${PGP_SSH_HOST:-db.finlup.id}"
SSH_USER="${PGP_SSH_USER:-pgtunnel}"
SSH_KEY="${PGP_SSH_KEY:-$HOME/.ssh/id_ed25519_pgportal}"
SSH_KEY="${SSH_KEY/#\~/$HOME}"
LOCAL_PORT="${PGP_LOCAL_PORT:-15432}"
REMOTE_TARGET="127.0.0.1:5432"

STATE_DIR="$HOME/.pgportal"
PID_FILE="$STATE_DIR/tunnel.pid"
LOG_FILE="$STATE_DIR/tunnel.log"

die() { echo "error: $*" >&2; exit 1; }

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

port_open() {
  nc -z 127.0.0.1 "$LOCAL_PORT" >/dev/null 2>&1
}

# PID yang tersimpan masih hidup dan benar-benar proses ssh (bukan PID yang sudah dipakai proses lain).
saved_pid_alive() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null && ps -p "$pid" -o command= 2>/dev/null | grep -q ssh
}

ssh_args() {
  # -L hanya di loopback laptop. ExitOnForwardFailure: gagal bind port = ssh berhenti, tidak setengah jalan.
  printf '%s\n' \
    -N \
    -i "$SSH_KEY" \
    -o IdentitiesOnly=yes \
    -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=60 \
    -o ServerAliveCountMax=3 \
    -L "127.0.0.1:${LOCAL_PORT}:${REMOTE_TARGET}" \
    "${SSH_USER}@${SSH_HOST}"
}

print_command() {
  local args=()
  while IFS= read -r line; do args+=("$line"); done < <(ssh_args)
  printf 'ssh'
  printf ' %q' "${args[@]}"
  printf '\n'
}

check_prereqs() {
  command -v ssh >/dev/null 2>&1 || die "ssh tidak ditemukan."
  command -v nc >/dev/null 2>&1 || die "nc tidak ditemukan (dipakai untuk cek port)."
  [[ -f "$SSH_KEY" ]] || die "private key tidak ada: $SSH_KEY
  Buat dulu: ssh-keygen -t ed25519 -C \"laptop-saya\" -f $SSH_KEY
  Lalu daftarkan ISI FILE $SSH_KEY.pub di portal (menu Akun, tab SSH)."
  if [[ -f "$SSH_KEY.pub" ]]; then :; else echo "peringatan: $SSH_KEY.pub tidak ada. Pastikan key sudah didaftarkan di portal." >&2; fi
}

cmd_up() {
  local detach=0 dry=0
  for arg in "$@"; do
    case "$arg" in
      -d|--detach) detach=1 ;;
      --dry-run) dry=1 ;;
      *) die "opsi tidak dikenal: $arg" ;;
    esac
  done

  if [[ "$dry" -eq 1 ]]; then
    print_command
    exit 0
  fi

  check_prereqs

  if saved_pid_alive; then
    echo "Tunnel sudah berjalan (PID $(cat "$PID_FILE")). Hentikan dengan: $0 down"
    exit 0
  fi
  if port_open; then
    die "port $LOCAL_PORT sudah dipakai proses lain. Cek: lsof -i :$LOCAL_PORT"
  fi

  local args=()
  while IFS= read -r line; do args+=("$line"); done < <(ssh_args)

  echo "Membuka tunnel ke ${SSH_USER}@${SSH_HOST} -> localhost:${LOCAL_PORT} (PostgreSQL VPS)"
  echo "Pastikan kunci sudah terdaftar di portal (Akun > SSH)."

  if [[ "$detach" -eq 1 ]]; then
    mkdir -p "$STATE_DIR"
    chmod 700 "$STATE_DIR"
    nohup ssh "${args[@]}" >>"$LOG_FILE" 2>&1 &
    local pid=$!
    echo "$pid" > "$PID_FILE"
    # Beri waktu ssh untuk bind port atau gagal. Tunggu sampai 10 detik.
    for _ in $(seq 1 20); do
      if port_open; then
        echo "Tunnel aktif di background (PID $pid). Log: $LOG_FILE"
        echo "Pakai DATABASE_URL dengan host localhost dan port $LOCAL_PORT."
        exit 0
      fi
      if ! kill -0 "$pid" 2>/dev/null; then break; fi
      sleep 0.5
    done
    kill "$pid" 2>/dev/null || true
    rm -f "$PID_FILE"
    echo "Tunnel gagal dibuka. Isi log terakhir:" >&2
    tail -n 15 "$LOG_FILE" >&2 || true
    exit 1
  fi

  echo "Biarkan jendela ini terbuka. Berhenti dengan Ctrl+C."
  exec ssh "${args[@]}"
}

cmd_status() {
  if port_open; then
    echo "OK: localhost:$LOCAL_PORT menerima koneksi."
  else
    echo "Tidak aktif: localhost:$LOCAL_PORT tidak menerima koneksi."
  fi
  if saved_pid_alive; then echo "Tunnel background PID $(cat "$PID_FILE")."; fi
}

cmd_down() {
  if ! saved_pid_alive; then
    rm -f "$PID_FILE"
    echo "Tidak ada tunnel background yang tercatat."
    exit 0
  fi
  local pid
  pid="$(cat "$PID_FILE")"
  kill "$pid"
  rm -f "$PID_FILE"
  echo "Tunnel (PID $pid) dihentikan."
}

main() {
  local cmd="${1:-}"
  shift || true
  case "$cmd" in
    up) cmd_up "$@" ;;
    status) cmd_status ;;
    down) cmd_down ;;
    -h|--help|help|"") usage 0 ;;
    *) echo "perintah tidak dikenal: $cmd" >&2; usage 1 ;;
  esac
}

main "$@"
