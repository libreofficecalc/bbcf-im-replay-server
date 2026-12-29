#!/bin/bash
# shellcheck disable=SC2015,SC2317,SC2016
# Bug report relay: install or upgrade it on a server from this PC, in one command.
#
#   bash deploy_from_pc.sh user@host                     plain HTTP on port 5090 (no domain yet)
#   bash deploy_from_pc.sh user@host --domain NAME       HTTPS on NAME
#
# The first time, the settings and secrets this PC's own relay already uses go with it, so
# nothing has to be typed again:
#   ~/.bbcf_relay/relay.env                 (only the known settings are used on the server)
#   ~/.bbcf_relay/creds/smtp_password       the app password
#   ~/.bbcf_relay/creds/ip_hash_salt        optional; the server makes one if it is missing
# Later runs are upgrades: new code, the server's settings and secrets kept, nothing secret sent.
#
#   --replace-settings      send relay.env again and use it on the server
#   --new-password          the server asks for a new app password (hidden)
#   --no-domain             go back from a domain to plain HTTP on 5090
#   --yes                   no questions on the server
#   --env FILE  --password-file FILE  --salt-file FILE    other files than the ones above
#                           (or BBCF_RELAY_ENV, BBCF_RELAY_PASSWORD_FILE, BBCF_RELAY_SALT_FILE)
#   --port N  --key FILE    SSH port and key (or put the host in ~/.ssh/config)
#
# One SSH connection for everything: the SSH password or key passphrase is asked once (sudo on
# the server may ask for its own password once more). Nothing is left on the server but the
# installed relay: the upload folder is removed whatever happens.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${BBCF_RELAY_ENV:-$HOME/.bbcf_relay/relay.env}"
PW_FILE="${BBCF_RELAY_PASSWORD_FILE:-$HOME/.bbcf_relay/creds/smtp_password}"
SALT_FILE="${BBCF_RELAY_SALT_FILE:-$HOME/.bbcf_relay/creds/ip_hash_salt}"
SSH_BIN="${SSH_BIN:-ssh}"
CODE="relay.py requirements.txt bugreport-relay.service Caddyfile install.sh env.example"

HOST=""; PASS=(); SSHX=(); REPLACE=0; NEWPW=0
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) PASS+=(--domain "${2:-}"); shift ;;
    --domain=*|--no-domain|--yes|-y) PASS+=("$1") ;;
    --replace-settings) REPLACE=1; PASS+=("$1") ;;
    --new-password) NEWPW=1; PASS+=("$1") ;;
    --env) ENV_FILE="${2:-}"; shift ;;
    --password-file) PW_FILE="${2:-}"; shift ;;
    --salt-file) SALT_FILE="${2:-}"; shift ;;
    --port) SSHX+=(-p "${2:-}"); shift ;;
    --key) SSHX+=(-i "${2:-}"); shift ;;
    -h|--help) awk 'NR>2 && /^#/{sub(/^# ?/,"");print;next} NR>2{exit}' "$0"; exit 0 ;;
    -*) echo "unknown option $1 (--help lists them)"; exit 2 ;;
    *) [ -z "$HOST" ] || { echo "two hosts given: $HOST and $1"; exit 2; }; HOST="$1" ;;
  esac
  shift
done
[ -n "$HOST" ] || { awk 'NR>2 && /^#/{sub(/^# ?/,"");print;next} NR>2{exit}' "$0"; exit 2; }

B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; D=$'\e[2m'; N=$'\e[0m'
step() { echo; echo "${B}== $*${N}"; }
ok()   { echo "${G}  done${N} $*"; }
warn() { echo "${Y}  $*${N}"; }
die()  { echo "${R}STOPPED: $*${N}"; exit 1; }

for f in $CODE; do [ -f "$HERE/$f" ] || die "$f is missing in $HERE"; done

# One master connection; every ssh below rides on it.
CMDIR=$(mktemp -d) || die "mktemp failed"
SSH=("$SSH_BIN" "${SSHX[@]}" -o ControlMaster=auto -o "ControlPath=$CMDIR/cm" -o ControlPersist=120)
REMOTE_TMP=""
finish() {
  if [ -n "$REMOTE_TMP" ]; then
    "${SSH[@]}" "$HOST" "rm -rf -- '$REMOTE_TMP'" 2>/dev/null && echo "${D}  upload folder removed from the server${N}" \
      || warn "could not remove $REMOTE_TMP on the server: delete it by hand (ssh $HOST rm -rf $REMOTE_TMP)"
  fi
  "${SSH[@]}" -O exit "$HOST" 2>/dev/null
  rm -rf "$CMDIR"
}
trap finish EXIT
trap 'exit 130' INT TERM

step "1. Connect to $HOST"
"${SSH[@]}" -o ConnectTimeout=15 -fN "$HOST" || die "could not connect to $HOST over SSH"
ok "connected (one connection, reused for every step)"

read -r RUID INSTALLED <<<"$("${SSH[@]}" "$HOST" 'echo "$(id -u) $(test -e /etc/bugreport-relay.env && echo yes || echo no)"')" || die "the server did not answer"
SUDO="sudo"; [ "$RUID" = 0 ] && SUDO=""
if [ -n "$SUDO" ]; then
  "${SSH[@]}" "$HOST" 'command -v sudo >/dev/null' || die "$HOST has no sudo and you are not root there: log in as root (root@host) or install sudo"
fi
if [ "$INSTALLED" = yes ]; then echo "  the relay is already installed there: this is an upgrade"; else echo "  first install"; fi

# Which secrets go: all of them the first time, otherwise only what a flag asks for.
SEND=()   # pairs: local file, name on the server
if [ "$INSTALLED" = no ] || [ $REPLACE = 1 ]; then
  if [ -s "$ENV_FILE" ]; then SEND+=("$ENV_FILE" relay.env)
  else warn "no settings file at $ENV_FILE: the server will ask for the addresses"; fi
fi
if [ "$INSTALLED" = no ]; then
  if [ -s "$PW_FILE" ]; then SEND+=("$PW_FILE" smtp_password)
  else warn "no app password file at $PW_FILE: the server will ask for it (hidden)"; fi
  if [ -s "$SALT_FILE" ]; then SEND+=("$SALT_FILE" ip_hash_salt)
  else echo "${D}  no salt file at $SALT_FILE: the server makes a new one${N}"; fi
fi
[ $NEWPW = 1 ] && echo "${D}  --new-password: the server asks for the new app password${N}"

step "2. Upload to a private folder on the server"
# RAM (/dev/shm) when the server has it, so the secrets never touch its disk; mode 700 either way.
REMOTE_TMP=$("${SSH[@]}" "$HOST" 'umask 077; mktemp -d /dev/shm/bugrelay-deploy.XXXXXX 2>/dev/null || mktemp -d /tmp/bugrelay-deploy.XXXXXX') \
  || die "could not make a temporary folder on the server"
[[ "$REMOTE_TMP" == /*/bugrelay-deploy.* ]] || die "unexpected temporary folder name from the server: $REMOTE_TMP"
# shellcheck disable=SC2086
tar -C "$HERE" -cf - $CODE | "${SSH[@]}" "$HOST" "umask 077; tar -xf - -C '$REMOTE_TMP'" || die "copying the code failed"
echo "  code: $CODE"
i=0
while [ $i -lt ${#SEND[@]} ]; do
  "${SSH[@]}" "$HOST" "umask 077; cat > '$REMOTE_TMP/${SEND[$((i+1))]}'" < "${SEND[$i]}" || die "copying ${SEND[$((i+1))]} failed"
  echo "  ${SEND[$((i+1))]} (from ${SEND[$i]}, contents not shown)"
  i=$((i+2))
done
ok "uploaded to $HOST:$REMOTE_TMP"

step "3. Run install.sh on the server"
[ -n "$SUDO" ] && echo "${D}  (sudo may ask for your password on the server)${N}"
"${SSH[@]}" -t "$HOST" "$SUDO bash '$REMOTE_TMP/install.sh' --from '$REMOTE_TMP' ${PASS[*]@Q}"
rc=$?
[ $rc = 0 ] && ok "install.sh finished" || warn "install.sh stopped (exit $rc); its messages are above. Running this command again is safe."
exit $rc
