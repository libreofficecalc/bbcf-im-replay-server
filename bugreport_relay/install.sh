#!/bin/bash
# shellcheck disable=SC2015
# Bug report relay: install or upgrade on this server, in one go.
#
#   sudo bash install.sh                       asks for the addresses and the app password
#   sudo bash install.sh --from DIR            takes them from DIR (relay.env, smtp_password,
#                                              ip_hash_salt); those copies are shredded after
#   sudo bash install.sh --domain NAME         HTTPS on NAME through Caddy, port 5090 closed
#   sudo bash install.sh --no-domain           plain HTTP on port 5090 through Caddy (the default
#                                              the first time; later runs keep what was chosen)
#   --replace-settings   replace the settings already here with the ones from --from (or asked)
#   --new-password       replace the app password (from --from, else asked, hidden)
#   --new-salt           replace the IP hash salt (from --from, else a new random one)
#   --yes                do every step without asking
#
# Safe to run again: it is also the upgrade. A second run installs the new code and restarts the
# relay; the settings and secrets already on the server are kept unless a --replace/--new flag
# says otherwise. Nothing is stored about the run itself.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# Paths can be moved for a test machine; the defaults are what README and the unit expect.
OPT="${RELAY_OPT_DIR:-/opt/bugreport-relay}"
ENVF="${RELAY_ENV_FILE:-/etc/bugreport-relay.env}"
SECRETS="${RELAY_SECRETS_DIR:-/etc/bugreport-relay}"
UNIT_DIR="${UNIT_DIR:-/etc/systemd/system}"
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"
UNIT=bugreport-relay
SVC_USER=bugrelay
PORT=5090          # gunicorn's port on 127.0.0.1 (the unit), and the public port without a domain
MIN_SYSTEMD=247    # LoadCredential=

# Only these settings are ever taken from a relay.env that is handed in. The password, the salt,
# local paths and state dirs are not settings of this server.
KEYS="MAIL_TO MAIL_FROM SMTP_USER SMTP_HOST SMTP_PORT SMTP_SECURITY IMAP_PURGE IMAP_HOST IMAP_PORT
DISCORD_WEBHOOK_URL RELAY_PER_IP_PER_HOUR RELAY_PER_IP_PER_DAY RELAY_PER_NET_PER_HOUR
RELAY_DAILY_CAP RELAY_DAILY_BYTES"
KEYS=$(tr -s ' \n' '  ' <<<"$KEYS"); KEYS="${KEYS% }"   # one line
ARGS="$*"

FROM=""; DOMAIN=""; NODOMAIN=0; YES=0; REPLACE_SETTINGS=0; NEW_PASSWORD=0; NEW_SALT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM="${2:-}"; shift ;;
    --from=*) FROM="${1#*=}" ;;
    --domain) DOMAIN="${2:-}"; shift ;;
    --domain=*) DOMAIN="${1#*=}" ;;
    --no-domain) NODOMAIN=1 ;;
    --replace-settings) REPLACE_SETTINGS=1 ;;
    --new-password) NEW_PASSWORD=1 ;;
    --new-salt) NEW_SALT=1 ;;
    --yes|-y) YES=1 ;;
    -h|--help) awk 'NR>2 && /^#/{sub(/^# ?/,"");print;next} NR>2{exit}' "$0"; exit 0 ;;
    *) echo "unknown option $1 (--help lists them)"; exit 2 ;;
  esac
  shift
done

B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; D=$'\e[2m'; N=$'\e[0m'
say()  { echo "$@"; }
ok()   { echo "${G}  done${N} $*"; }
info() { echo "${D}  $*${N}"; }
warn() { echo "${Y}  $*${N}"; }
die()  { echo "${R}STOPPED: $*${N}"; echo "Nothing after this point was changed."; exit 1; }
step() { echo; echo "${B}== $*${N}"; }

HAVE_TTY=0; { : </dev/tty; } 2>/dev/null && HAVE_TTY=1
# ask "question" -> 0 = yes. Every question has a sensible yes; --yes answers it.
ask() {
  [ $YES = 1 ] && { echo "   $1 (--yes: yes)"; return 0; }
  [ $HAVE_TTY = 1 ] || die "no terminal to ask \"$1\"; run with --yes or from a terminal"
  local a; read -r -p "   $1 [Y/n] " a </dev/tty
  [[ -z "$a" || "$a" =~ ^[Yy] ]]
}
# prompt VAR "question" [default] [hidden]
prompt() {
  [ $HAVE_TTY = 1 ] || die "no terminal to ask for $1; hand the settings in with --from DIR"
  local v
  if [ "${4:-}" = hidden ]; then read -r -s -p "   $2: " v </dev/tty; echo
  else read -r -p "   $2${3:+ [$3]}: " v </dev/tty; fi
  printf -v "$1" '%s' "${v:-${3:-}}"
}
# k***@example.com: enough to recognise the address, not enough to copy it off a screen share.
mask() { local a="$1"; [ -z "$a" ] && { echo "(empty)"; return; }; [[ "$a" == *@* ]] && echo "${a:0:1}***@${a#*@}" || echo "${a:0:1}***"; }

# The staged copies (--from) never outlive the run, whatever happens.
cleanup_staging() {
  [ -n "$FROM" ] && [ -d "$FROM" ] || return 0
  local f
  for f in relay.env smtp_password ip_hash_salt; do
    [ -e "$FROM/$f" ] || continue
    if command -v shred >/dev/null; then shred -u -- "$FROM/$f" 2>/dev/null || rm -f -- "$FROM/$f"; else rm -f -- "$FROM/$f"; fi
  done
}
trap cleanup_staging EXIT

# ---------------------------------------------------------------------------------------------
step "1. Check this server"
[ "$(id -u)" = 0 ] || die "run as root: sudo bash $0 $ARGS"
[ -d /run/systemd/system ] || die "systemd is not running here (the relay is a systemd service). Debian 11+/Ubuntu 22.04+ work."
SYSTEMD_V=$(systemctl --version | awk 'NR==1{print $2}' | grep -oE '^[0-9]+')
[ -n "$SYSTEMD_V" ] && [ "$SYSTEMD_V" -ge $MIN_SYSTEMD ] || \
  die "systemd ${SYSTEMD_V:-?} is too old: the unit needs $MIN_SYSTEMD or newer (LoadCredential=). Debian 11+/Ubuntu 22.04+ have it."
command -v python3 >/dev/null || die "python3 is missing (apt install python3)"
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || die "python3 is older than 3.9 ($(python3 -V 2>&1)); flask 3 needs 3.9+"
for f in relay.py requirements.txt bugreport-relay.service Caddyfile env.example; do
  [ -f "$HERE/$f" ] || die "$f is missing next to install.sh (copy the whole bugreport_relay folder)"
done
if [ -n "$FROM" ]; then [ -d "$FROM" ] || die "--from $FROM is not a folder"; fi
[ -n "$DOMAIN" ] && [ $NODOMAIN = 1 ] && die "--domain and --no-domain together"
if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ && "$DOMAIN" == *.* ]]; then
  die "--domain $DOMAIN does not look like a host name (e.g. reports.example.duckdns.org)"
fi
FIRST=1; [ -e "$ENVF" ] && FIRST=0
say "  systemd $SYSTEMD_V, $(python3 -V 2>&1), $( # shellcheck source=/dev/null
. /etc/os-release 2>/dev/null; echo "${PRETTY_NAME:-unknown OS}")"
[ $FIRST = 1 ] && say "  first install" || say "  already installed: this run upgrades it and keeps the settings and secrets unless told otherwise"

# Which network setup: what was asked, else what the last run chose (kept in the Caddyfile we
# write), else plain HTTP on 5090.
PREV_DOMAIN=""
if [ -f "$CADDYFILE" ] && grep -q '^# bugreport-relay install.sh' "$CADDYFILE"; then
  PREV_DOMAIN=$(sed -n 's/^# site: domain=//p' "$CADDYFILE" | head -1)
fi
if [ $NODOMAIN = 1 ]; then DOMAIN=""
elif [ -z "$DOMAIN" ] && [ -n "$PREV_DOMAIN" ]; then DOMAIN="$PREV_DOMAIN"; say "  keeping the domain from last time: $DOMAIN (--no-domain to go back to port $PORT)"
fi

# ---------------------------------------------------------------------------------------------
step "2. System packages"
NEED=()
python3 -c 'import ensurepip, venv' 2>/dev/null || NEED+=(python3-venv)
command -v caddy >/dev/null || NEED+=(caddy)
command -v curl >/dev/null || NEED+=(curl)
if [ ${#NEED[@]} = 0 ]; then
  info "python3-venv, caddy and curl are there"
else
  say "  missing: ${NEED[*]}"
  info "python3-venv runs the relay in its own Python; caddy sits in front of it (request limits, HTTPS); curl checks it answers."
  command -v apt-get >/dev/null || die "no apt-get here: install ${NEED[*]} by hand (caddy: caddyserver.com/docs/install), then run this again"
  ask "Install ${NEED[*]} with apt?" || die "these packages are needed"
  LC_ALL=C DEBIAN_FRONTEND=noninteractive apt-get update -qq || die "apt-get update failed"
  LC_ALL=C DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${NEED[@]}" >/dev/null || \
    die "apt-get install ${NEED[*]} failed (caddy on older releases: caddyserver.com/docs/install)"
  ok "installed ${NEED[*]}"
fi

# ---------------------------------------------------------------------------------------------
step "3. The relay's code: $OPT"
info "A system user '$SVC_USER' runs it; the code belongs to root, so the service can run it but never change it."
if id "$SVC_USER" >/dev/null 2>&1; then
  info "user $SVC_USER exists"
else
  useradd --system --no-create-home --home-dir /nonexistent --shell "$(command -v nologin || echo /usr/sbin/nologin)" "$SVC_USER" || die "useradd $SVC_USER failed"
  ok "user $SVC_USER created"
fi
install -d -m 755 -o root -g root "$OPT" || die "could not create $OPT"
install -m 644 -o root -g root "$HERE/relay.py" "$HERE/requirements.txt" "$OPT/" || die "could not copy the code"
if [ ! -x "$OPT/venv/bin/python" ]; then
  python3 -m venv "$OPT/venv" || die "python3 -m venv failed (apt install python3-venv)"
  ok "venv created"
fi
say "  installing the pinned packages (every file checked against its hash)..."
"$OPT/venv/bin/pip" install -q --disable-pip-version-check --require-hashes -r "$OPT/requirements.txt" || \
  die "pip install failed (no internet to pypi.org? a hash that does not match?)"
chown -R root:root "$OPT" && chmod -R go-w "$OPT"
ok "code in $OPT ($(cd "$HERE" && sha256sum relay.py | cut -c1-12))"

# ---------------------------------------------------------------------------------------------
step "4. Settings and secrets"
info "$ENVF: addresses and limits (root only). $SECRETS/: the app password and the IP hash salt, one file each (root only); systemd hands them to the service alone."
umask 077
install -d -m 700 -o root -g root "$SECRETS" || die "could not create $SECRETS"

# KEY=value lines from a relay.env that is handed in, only the known keys, quotes removed.
declare -A S=()
read_env() {
  local line k v
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    k="${BASH_REMATCH[2]}"; v="${BASH_REMATCH[3]}"
    [[ " $KEYS " == *" $k "* ]] || continue
    if [[ "$v" =~ ^\"(.*)\"$ || "$v" =~ ^\'(.*)\'$ ]]; then v="${BASH_REMATCH[1]}"; fi
    S[$k]="$v"
  done < "$1"
}
write_env() {
  local tmp line k
  tmp=$(mktemp "$ENVF.XXXXXX") || die "could not write $ENVF"
  {
    echo "# Written by bugreport_relay/install.sh on $(date '+%F %T'). Root only (chmod 600)."
    echo "# The app password and the salt are not here: they are files in $SECRETS/ (LoadCredential=)."
    while IFS= read -r line; do
      if [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)= ]]; then
        k="${BASH_REMATCH[1]}"
        if [ -n "${S[$k]+x}" ]; then echo "$k=${S[$k]}"; continue; fi
      fi
      echo "$line"
    done < "$HERE/env.example"
    # Known keys the example has no line for (none today) still go in.
    for k in $KEYS; do grep -q "^$k=" "$HERE/env.example" || { [ -n "${S[$k]+x}" ] && echo "$k=${S[$k]}"; }; done
  } > "$tmp"
  chown root:root "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$ENVF" || die "could not write $ENVF"
}

# The checks the relay itself makes at start, made here first, so a bad setting stops the run
# before it is written (and before the running relay is touched).
lc() { echo "$1" | tr '[:upper:]' '[:lower:]'; }
check_settings() {  # MAIL_TO SMTP_USER MAIL_FROM SMTP_HOST SMTP_SECURITY, where they come from
  local MT="$1" SU="$2" MF="$3" SH="$4" SS="$5" where="$6"
  [ -n "$MT" ] || die "MAIL_TO (the receiving address) is empty in $where. Run again with --replace-settings."
  [ -n "$SU" ] || die "SMTP_USER (the sending address) is empty in $where. Run again with --replace-settings."
  if [ "$(lc "$MT")" = "$(lc "$SU")" ] || { [ -n "$MF" ] && [ "$(lc "$MT")" = "$(lc "$MF")" ]; }; then
    die "MAIL_TO is the sending account in $where. The relay refuses that: the sender's password lives here, the receiver's must not (README). Use two accounts."
  fi
  say "  receiver $(mask "$MT"), sender $(mask "$SU"), via ${SH:-?}"
  case "$SH" in
    127.*|localhost|::1) warn "SMTP_HOST is this machine ($SH): fine for a test with smtp_sink.py, but no real mail leaves. Real use: smtp.gmail.com" ;;
  esac
  [ "$SS" = none ] && [[ "$SH" != 127.* && "$SH" != localhost ]] && warn "SMTP_SECURITY=none to $SH: the app password would cross the network readable"
  return 0
}
envval() { sed -n "s/^$1=//p" "$ENVF" | tail -1 | sed -E 's/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/'; }

if [ $FIRST = 1 ] || [ $REPLACE_SETTINGS = 1 ]; then
  if [ -n "$FROM" ] && [ -f "$FROM/relay.env" ]; then
    read_env "$FROM/relay.env"
    say "  settings from the relay.env handed in: ${!S[*]}"
    info "(only known keys are taken; SMTP_PASSWORD, salts, paths and state dirs in it are ignored)"
  else
    say "  No relay.env handed in: the settings, then. Two Gmail accounts made only for this (README, \"The two mail accounts\")."
    prompt 'S[MAIL_TO]' "RECEIVER address (where the reports arrive, MAIL_TO)"
    prompt 'S[SMTP_USER]' "SENDER address (the account that sends them, SMTP_USER)"
    prompt 'S[DISCORD_WEBHOOK_URL]' "Discord webhook URL to ping per report (optional, Enter to skip)"
  fi
  : "${S[SMTP_HOST]:=smtp.gmail.com}" "${S[SMTP_PORT]:=587}" "${S[SMTP_SECURITY]:=starttls}"
  check_settings "${S[MAIL_TO]:-}" "${S[SMTP_USER]:-}" "${S[MAIL_FROM]:-}" "${S[SMTP_HOST]}" "${S[SMTP_SECURITY]}" "the new settings"
  write_env
  ok "$ENVF written"
else
  info "settings kept as they are ($ENVF; --replace-settings replaces them)"
  [ -n "$FROM" ] && [ -f "$FROM/relay.env" ] && warn "a relay.env was handed in but not used: the settings here are kept (--replace-settings to use it)"
  check_settings "$(envval MAIL_TO)" "$(envval SMTP_USER)" "$(envval MAIL_FROM)" "$(envval SMTP_HOST)" "$(envval SMTP_SECURITY)" "$ENVF"
fi

# The app password.
PW="$SECRETS/smtp_password"
if [ ! -s "$PW" ] || [ $NEW_PASSWORD = 1 ]; then
  if [ -n "$FROM" ] && [ -s "$FROM/smtp_password" ]; then
    install -m 600 -o root -g root "$FROM/smtp_password" "$PW" || die "could not write $PW"
    ok "app password stored from the file handed in ($PW)"
  else
    [ ! -s "$PW" ] && say "  The SENDER account's app password (Google Account > Security > App passwords). It is not shown while typed."
    prompt P1 "app password" "" hidden
    [ -n "$P1" ] || die "no app password given"
    tmp=$(mktemp "$PW.XXXXXX") && printf '%s' "$P1" > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$PW" || die "could not write $PW"
    unset P1
    ok "app password stored ($PW)"
  fi
else
  info "app password kept ($PW; --new-password replaces it)"
  [ -n "$FROM" ] && [ -s "$FROM/smtp_password" ] && warn "an app password was handed in but not used: the one here is kept (--new-password to use it)"
fi

# The IP hash salt.
SALT="$SECRETS/ip_hash_salt"
if [ ! -s "$SALT" ] || [ $NEW_SALT = 1 ]; then
  if [ -n "$FROM" ] && [ -s "$FROM/ip_hash_salt" ]; then
    [ "$(tr -d '\r\n' < "$FROM/ip_hash_salt" | wc -c)" -ge 16 ] || die "the ip_hash_salt handed in is shorter than 16 characters"
    install -m 600 -o root -g root "$FROM/ip_hash_salt" "$SALT" || die "could not write $SALT"
    ok "IP hash salt stored from the file handed in"
  else
    tmp=$(mktemp "$SALT.XXXXXX") && python3 -c 'import secrets; print(secrets.token_hex(32), end="")' > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$SALT" || die "could not write $SALT"
    ok "new random IP hash salt"
  fi
else
  info "IP hash salt kept"
fi
chown -R root:root "$SECRETS"; chmod 700 "$SECRETS"; chmod 600 "$SECRETS"/* "$ENVF"
umask 022

# ---------------------------------------------------------------------------------------------
step "5. The service ($UNIT)"
if ! cmp -s "$HERE/bugreport-relay.service" "$UNIT_DIR/$UNIT.service"; then
  install -m 644 -o root -g root "$HERE/bugreport-relay.service" "$UNIT_DIR/$UNIT.service" || die "could not install the unit"
  systemctl daemon-reload
  ok "unit installed: $UNIT_DIR/$UNIT.service"
fi
systemctl enable -q "$UNIT" 2>/dev/null || die "systemctl enable $UNIT failed"
systemctl restart "$UNIT" || { journalctl -u "$UNIT" -n 20 --no-pager; die "the relay did not start (journal above)"; }
HEALTH=""
for _ in $(seq 1 20); do
  HEALTH=$(curl -s -m 3 "http://127.0.0.1:$PORT/api/v1/bugreport/health" 2>/dev/null) && [ -n "$HEALTH" ] && break
  HEALTH=""; sleep 1
done
[ -n "$HEALTH" ] || { journalctl -u "$UNIT" -n 20 --no-pager; die "the relay does not answer on 127.0.0.1:$PORT (journal above)"; }
ok "running, answers on 127.0.0.1:$PORT: $HEALTH"

# ---------------------------------------------------------------------------------------------
# gunicorn holds 127.0.0.1:5090 and never leaves loopback (the unit). Everything from outside goes
# through Caddy, which caps the body at 17 MB, buffers slow uploads, times out stalled ones and
# answers 404 for any other path. With a domain it also does HTTPS. Without one it listens on
# port 5090 of this server's own (non-loopback) addresses: a wildcard bind would collide with
# gunicorn's 127.0.0.1:5090, and moving gunicorn would change the unit and every doc.
if [ -n "$DOMAIN" ]; then
  step "6. Network: HTTPS on $DOMAIN (Caddy), port $PORT closed"
  info "Caddy gets a Let's Encrypt certificate for $DOMAIN by itself; the name must already point at this server's public IP, and ports 80 and 443 must reach it."
  WANT_PORTS="80 443"
else
  step "6. Network: plain HTTP on port $PORT (Caddy, no domain)"
  info "Reports travel unencrypted until there is a domain (run again with --domain NAME then)."
  BIND=$(ip -o addr show scope global 2>/dev/null | grep -v -e temporary -e deprecated -e tentative | awk '{print $4}' | cut -d/ -f1 | sort -u | tr '\n' ' ')
  BIND="${BIND% }"
  [ -n "$BIND" ] || die "this server has no non-loopback address to listen on (ip -o addr show scope global)"
  say "  Caddy will listen on port $PORT of: $BIND"
  info "(if one of these addresses changes later, run this again)"
  WANT_PORTS="$PORT"
fi

# Who holds the ports Caddy needs (Caddy itself is fine).
busy=""
for p in $WANT_PORTS; do
  holder=$(ss -Hltnp "sport = :$p" 2>/dev/null | grep -v '"caddy"' | grep -v "127.0.0.1:$p\b" | head -1)
  [ -n "$holder" ] && busy+="  port $p: $holder"$'\n'
done
if [ -n "$busy" ]; then
  echo "$busy"
  if [ -n "$DOMAIN" ]; then
    die "another program holds port 80 or 443 (above). Caddy needs both for HTTPS. Either run with --no-domain, or let that web server forward /api/v1/bugreport and /api/v1/bugreport/health to 127.0.0.1:$PORT with a 17 MB body limit (the relay is already running there)."
  else
    die "another program holds port $PORT on a public address (above)."
  fi
fi

NEWCF=$(mktemp) || die "mktemp failed"
{
  echo "# bugreport-relay install.sh - written $(date '+%F %T'); running install.sh again rewrites it."
  echo "# site: domain=$DOMAIN"
  # the global options and the (relay) snippet, exactly as in the repo's Caddyfile
  sed -n '/^{/,$p' "$HERE/Caddyfile" | sed '/^reports\.example\.duckdns\.org {/,$d'
  if [ -n "$DOMAIN" ]; then
    printf '%s {\n' "$DOMAIN"
    [ -n "${CADDY_TLS:-}" ] && printf '\ttls %s\n' "$CADDY_TLS"   # test machines only: CADDY_TLS=internal
    printf '\timport relay\n}\n'
  else
    printf 'http://:%s {\n\tbind %s\n\timport relay\n}\n' "$PORT" "$BIND"
  fi
} > "$NEWCF"
# Caddy before 2.7 (what Debian 12 and Ubuntu 24.04 ship: 2.6.2) names the upload buffer
# differently; same behaviour, the body cap above still applies.
CADDY_V=$(caddy version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+' | head -1)
if [ -n "$CADDY_V" ] && [ "${CADDY_V%%.*}" = 2 ] && [ "${CADDY_V#*.}" -lt 7 ]; then
  sed -i -E 's/^([[:space:]]*)request_buffers ([^[:space:]]+)$/\1buffer_requests\n\1max_buffer_size \2/' "$NEWCF"
  info "Caddy $CADDY_V: using its older name for the upload buffer (buffer_requests)"
fi
caddy validate --adapter caddyfile --config "$NEWCF" >/dev/null 2>"$NEWCF.err" || { cat "$NEWCF.err"; rm -f "$NEWCF" "$NEWCF.err"; die "the Caddy config does not validate (above)"; }
rm -f "$NEWCF.err"

if [ -f "$CADDYFILE" ] && ! grep -q '^# bugreport-relay install.sh' "$CADDYFILE" && \
   ! grep -q 'The Caddyfile is an easy way to configure your Caddy web server' "$CADDYFILE" && [ -s "$CADDYFILE" ]; then
  cp "$NEWCF" "$CADDYFILE.bugreport-relay"; chmod 644 "$CADDYFILE.bugreport-relay"; rm -f "$NEWCF"
  die "$CADDYFILE already serves something else, so it was left alone. The relay's part is in $CADDYFILE.bugreport-relay: merge its global block and site into $CADDYFILE by hand, then: systemctl reload caddy"
fi
if [ -f "$CADDYFILE" ] && cmp -s <(grep -v '^# bugreport-relay install.sh' "$NEWCF") <(grep -v '^# bugreport-relay install.sh' "$CADDYFILE"); then
  info "Caddy config unchanged"
  rm -f "$NEWCF"
else
  ask "Write $CADDYFILE and (re)start Caddy?" || { rm -f "$NEWCF"; die "the relay is running but cannot be reached from outside without Caddy"; }
  [ -f "$CADDYFILE" ] && ! grep -q '^# bugreport-relay install.sh' "$CADDYFILE" && cp -n "$CADDYFILE" "$CADDYFILE.before-bugreport-relay"
  install -d -m 755 "$(dirname "$CADDYFILE")"
  install -m 644 -o root -g root "$NEWCF" "$CADDYFILE" && rm -f "$NEWCF" || die "could not write $CADDYFILE"
  ok "$CADDYFILE written"
fi
systemctl enable -q caddy 2>/dev/null
if systemctl is-active -q caddy; then systemctl reload caddy || systemctl restart caddy; else systemctl restart caddy; fi
systemctl is-active -q caddy || { journalctl -u caddy -n 20 --no-pager; die "Caddy did not start (journal above)"; }
ok "Caddy running"

# Firewall: only ever touches the relay's ports, never SSH, and never turns a firewall on.
FW=""
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; then FW=ufw
elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then FW=firewalld
fi
if [ -n "$FW" ] && ! ask "Update the $FW rules for the relay (only its ports: ${WANT_PORTS// /, }${DOMAIN:+, and close $PORT})?"; then
  warn "firewall left as it is: make sure TCP ${WANT_PORTS// /, } can reach this server"; FW=skipped
fi
case "$FW" in
  skipped) ;;
  ufw)
    if [ -n "$DOMAIN" ]; then
      say "  ufw: allow 80/tcp and 443/tcp, remove any allow for $PORT/tcp"
      ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null
      ufw delete allow $PORT/tcp >/dev/null 2>&1 || true
    else
      say "  ufw: allow $PORT/tcp"
      ufw delete deny $PORT/tcp >/dev/null 2>&1 || true
      ufw allow $PORT/tcp >/dev/null
    fi
    ok "firewall (ufw) updated" ;;
  firewalld)
    if [ -n "$DOMAIN" ]; then
      say "  firewalld: add http and https, remove $PORT/tcp"
      firewall-cmd -q --permanent --add-service=http --add-service=https
      firewall-cmd -q --permanent --remove-port=$PORT/tcp 2>/dev/null || true
    else
      say "  firewalld: add $PORT/tcp"
      firewall-cmd -q --permanent --add-port=$PORT/tcp
    fi
    firewall-cmd -q --reload
    ok "firewall (firewalld) updated" ;;
  *)
    warn "no active ufw or firewalld here, so nothing to open on this machine."
    warn "If the provider has its own firewall (a cloud panel) or a router is in front: let in TCP ${WANT_PORTS// /, }." ;;
esac

# ---------------------------------------------------------------------------------------------
step "7. Check"
say "  relay itself (127.0.0.1:$PORT): $(curl -s -m 5 "http://127.0.0.1:$PORT/api/v1/bugreport/health" || echo NO ANSWER)"
if [ -n "$DOMAIN" ]; then
  r=$(curl -s -m 15 ${CADDY_TLS:+-k} --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/v1/bugreport/health" 2>/dev/null)
  if [ -n "$r" ]; then say "  through Caddy (https://$DOMAIN): $r"
  else warn "https://$DOMAIN does not answer yet: the certificate can take a minute. If it stays like that: journalctl -u caddy -n 50 (does the name point here? are 80 and 443 open?)"; fi
  URL="https://$DOMAIN/api/v1/bugreport"
else
  first=${BIND%% *}; host=$first; [[ "$first" == *:* ]] && host="[$first]"
  say "  through Caddy (http://$host:$PORT): $(curl -s -m 5 "http://$host:$PORT/api/v1/bugreport/health" || echo NO ANSWER)"
  URL="http://<this server's public IP>:$PORT/api/v1/bugreport"
fi
echo
say "${B}Last lines of the relay's journal${N}"
journalctl -u "$UNIT" -n 12 --no-pager -o short-iso 2>/dev/null | sed 's/^/  /'
echo
say "${G}${B}Done.${N} The mod's relay URL: ${B}$URL${N}"
say "A real test report is mailed to the receiver and counts against the limits (README, Operator checklist, step 6)."
