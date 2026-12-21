#!/bin/bash
# Replay server: everything after the first stage (upgrade.sh) in one run. Run it ON the server,
# as root, from a copy of this repository at the commit to deploy (a git checkout or the tarball
# from deploy/make_unified_package.sh), never from inside the app folder itself:
#
#   sudo bash deploy/deploy_unified.sh --dry-run   prints every step and what is already done; changes nothing
#   sudo bash deploy/deploy_unified.sh             asks once, then runs every pending step
#   sudo bash deploy/deploy_unified.sh --yes       the same without asking
#
# What it does, in this order (each step is skipped when it is already done, so running it again
# after a stop goes on where it stopped):
#   1  backup: the whole database (mariadb-dump) and the code it replaces
#   2  migrations 006, 007, 008, 009, 013 (columns, tables, the upload index)
#   3  tools/backfill_utc.py (match times in UTC, estimated from the upload time)
#   4  the empty summary tables of 010, 011, 012 (the new backend writes them on every upload)
#   5  new backend code + backend restart
#   6  backup of the time columns, then tools/backfill_header.py --times: every stored file read
#      once for its header (stage, colours, rules...) and its exact match time
#   7  migrations 010 and 012 in full (opponents, rivalries, match-setting favourites)
#   8  tools/rebuild_time_summaries.sql (everything counted by match time, incl. 011's table)
#   9  migrations 014, 015 and 016 (indexes for the rarer filters)
#  10  new website (frontend) + frontend restart
#  11  checks against the local endpoints, and the rollback commands
#
# Stops at the first error. Log, backups and the "done" markers: $STATE (/root/replay-server-unified).
# Settings (environment), the same names as upgrade.sh:
#   APP_DIR=/root/flask_app/bbcf-im-replay-server  DB_NAME=test_db  BACKEND_URL=http://127.0.0.1:5000
#   FRONTEND_URL=http://127.0.0.1:2000  BACKEND_UNIT=bbcf-backend  FRONTEND_UNIT=bbcf-frontend
#   (the website passes /api/v2 and /download on to the backend at REPLAY_BACKEND, default
#   http://127.0.0.1:5000, read by the frontend service itself: set it in that unit if the backend is elsewhere)
#   MYSQL_CMD / DUMP_CMD (default: mariadb / mariadb-dump, with --defaults-extra-file=/root/replay-server-upgrade.cnf
#   when that file exists)  PYTHON (default: the python next to the backend's gunicorn, else python3)
#   STATE_DIR  MIN_FREE_GB=5  ALLOW_DIRTY=1 (deploy a checkout with uncommitted changes)
set -Eeuo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"
APP="${APP_DIR:-/root/flask_app/bbcf-im-replay-server}"
DB="${DB_NAME:-test_db}"
CNF="${DB_CNF:-/root/replay-server-upgrade.cnf}"
if [ -r "$CNF" ]; then DEF_MYSQL="mariadb --defaults-extra-file=$CNF"; DEF_DUMP="mariadb-dump --defaults-extra-file=$CNF"
else DEF_MYSQL="mariadb"; DEF_DUMP="mariadb-dump"; fi
MYSQL="${MYSQL_CMD:-$DEF_MYSQL}"
DUMP="${DUMP_CMD:-$DEF_DUMP}"
STATE="${STATE_DIR:-/root/replay-server-unified}"
URL="${BACKEND_URL:-http://127.0.0.1:5000}"
FURL="${FRONTEND_URL:-http://127.0.0.1:2000}"
SYSTEMCTL="${SYSTEMCTL_CMD:-systemctl}"
BACKEND_UNIT="${BACKEND_UNIT:-bbcf-backend}"
FRONTEND_UNIT="${FRONTEND_UNIT:-bbcf-frontend}"
MIN_FREE_GB="${MIN_FREE_GB:-5}"

DRY=0; YES=0
for a in "$@"; do
  case "$a" in
    --dry-run|-n) DRY=1 ;;
    --yes|-y) YES=1 ;;
    -h|--help) sed -n 2,31p "$0"; exit 0 ;;
    *) echo "unknown option $a (try --help)"; exit 2 ;;
  esac
done

B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; D=$'\e[2m'; N=$'\e[0m'
TS=$(date '+%Y%m%d-%H%M%S')
if [ $DRY = 0 ]; then
  mkdir -p "$STATE/done" "$STATE/backup" "$STATE/work"
  chmod 700 "$STATE"
  LOG="$STATE/deploy.log"
  exec > >(tee -a "$LOG") 2>&1
else
  LOG="(dry run: no log)"
fi
echo; echo "${D}---- $(date '+%F %T') deploy_unified.sh $*${N}"

say()  { echo "$@"; }
ok()   { echo "${G}  done${N} $*"; }
warn() { echo "${Y}  $*${N}"; }
die()  { echo "${R}STOPPED: $*${N}"; echo "The steps before this one are finished and remembered; fix the cause and run the script again."
         echo "Log: $LOG"; [ -e "$STATE/ROLLBACK.txt" ] && echo "To go back: $STATE/ROLLBACK.txt"; exit 1; }
trap 'die "a command failed (line $LINENO): $BASH_COMMAND"' ERR
sql()  { $MYSQL "$DB" "$@"; }
q()    { sql -N -e "$1"; }
secs() { local s=$1; printf '%dm%02ds' $((s/60)) $((s%60)); }
is_done() { [ -e "$STATE/done/$1" ]; }
mark()  { [ $DRY = 1 ] || date '+%F %T' > "$STATE/done/$1"; }
has_col()   { [ "$(q "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = '$1' AND column_name = '$2'")" != 0 ]; }
has_table() { [ "$(q "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = '$1'")" != 0 ]; }
has_index() { [ "$(q "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = '$1' AND index_name = '$2'")" != 0 ]; }

# Every SQL file runs with no statement time limit and READ COMMITTED (reading the replay table
# takes no row locks, so uploads keep going); a lock wait (an upload or the website holding the
# table) is retried, anything else stops the script.
# innodb_snapshot_isolation (MariaDB 11.6+, ON by default) aborts a long INSERT ... SELECT with
# error 1020 "Record has changed since last read" when a live upload updates the same summary
# table meanwhile (the new backend is already running by then). Off for this session only, as
# before 11.6; the fill's ON DUPLICATE KEY UPDATE writes whole counts, so nothing is lost.
PRE="SET SESSION max_statement_time = 0; SET SESSION lock_wait_timeout = 30; SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED; SET SESSION innodb_snapshot_isolation = OFF;"
run_sql() {   # run_sql <label> <file or - for stdin text in $SQLTEXT>
  local label=$1 f=$2 n=0 err="$STATE/work/sql.err" t=$SECONDS
  while :; do
    if { echo "$PRE"; if [ "$f" = - ]; then printf '%s\n' "$SQLTEXT"; else cat "$f"; fi; } | sql 2> "$err"; then
      ok "$label in $(secs $((SECONDS - t)))"; return 0
    fi
    if grep -qiE "lock wait timeout|deadlock|record has changed since last read" "$err" && [ $n -lt 5 ]; then
      n=$((n + 1)); warn "$label: the table was busy, trying again in 20 s ($n/5)"; sleep 20; continue
    fi
    cat "$err"; die "$label failed"
  done
}

# step <id> <title> <estimate> <detect-function or -> <function to run> [nomark]
# nomark: the code steps, decided by comparing the files only (so a rollback A is undone by running again)
step() {
  local id=$1 title=$2 est=$3 detect=$4 fn=$5 nomark=${6:-}
  if [ -z "$nomark" ] && is_done "$id"; then say "${D}  [skip] $title (done $(cat "$STATE/done/$id"))${N}"; return 0; fi
  if [ "$detect" != - ] && $detect; then say "${D}  [skip] $title (already $([ -n "$nomark" ] && echo installed || echo in the database))${N}"; [ -n "$nomark" ] || mark "$id"; return 0; fi
  echo; echo "${B}== $title${N}  ${D}($est)${N}"
  if [ $DRY = 1 ]; then "$fn" describe; return 0; fi
  local t=$SECONDS
  "$fn" run
  [ -n "$nomark" ] || mark "$id"; ok "$title: $(secs $((SECONDS - t)))"
}

# python that has the mariadb module (the backend's own, from its gunicorn)
pick_python() {
  if [ -n "${PYTHON:-}" ]; then echo "$PYTHON"; return; fi
  local exec g
  exec=$($SYSTEMCTL cat "$BACKEND_UNIT" 2>/dev/null | grep '^ExecStart=.' | tail -1 | cut -d= -f2- || true)
  g=$(echo "$exec" | tr ' ' '\n' | grep -m1 gunicorn || true)
  if [ -n "$g" ] && [ -x "$(dirname "$g")/python3" ]; then echo "$(dirname "$g")/python3"; else echo python3; fi
}

restart_and_wait() {   # restart_and_wait <unit> <url>
  $SYSTEMCTL restart "$1" || die "could not restart $1 (journalctl -u $1 -n 50)"
  for i in $(seq 1 45); do curl -s -o /dev/null --max-time 5 "$2" && { ok "$1 answers on $2"; return 0; }; sleep 1; done
  die "$1 does not answer on $2 after the restart (journalctl -u $1 -n 50). Rollback: $STATE/ROLLBACK.txt"
}

# =============================================================================================
say "${B}Replay server: the unified deploy${N}"
say "From: $SRC"
say "To:   $APP   database $DB   backend $URL   website $FURL"
say "State, backups, log: $STATE"
[ $DRY = 1 ] && say "${Y}DRY RUN: nothing is changed; the checks below only read.${N}"

# ---- preflight (reads only) --------------------------------------------------------------
echo; echo "${B}== Checks${N}"
[ "$(id -u)" = 0 ] || [ $DRY = 1 ] || [ -n "${ALLOW_NON_ROOT:-}" ] || die "run it as root: sudo bash $0"
[ -f "$SRC/backend/app.py" ] && [ -f "$SRC/migrations/014_rule_indexes.sql" ] && [ -d "$SRC/frontend/web" ] \
  || die "$SRC is not a complete copy of the repository (no backend/app.py, migrations/014 or frontend/web)"
[ -d "$APP/backend/credentials" ] && [ -d "$APP/frontend" ] || die "$APP/backend/credentials or $APP/frontend not found (set APP_DIR=...)"
[ "$(cd "$APP" && pwd -P)" != "$(cd "$SRC" && pwd -P)" ] \
  || die "this copy IS the app folder: the new code would be live before the database is ready. Check the commit out somewhere else (e.g. /root/replay-deploy) and run it from there"
if [ -f "$SRC/deploy/PACKAGE_COMMIT" ]; then COMMIT=$(cat "$SRC/deploy/PACKAGE_COMMIT")
elif command -v git >/dev/null && [ -e "$SRC/.git" ]; then
  COMMIT=$(git -C "$SRC" rev-parse --short HEAD)
  dirty=$(git -C "$SRC" status --porcelain --untracked-files=no)
  if [ -n "$dirty" ]; then
    [ -n "${ALLOW_DIRTY:-}" ] || die "the checkout has uncommitted changes (git -C $SRC status); commit or stash them, or ALLOW_DIRTY=1"
    warn "uncommitted changes in the checkout (ALLOW_DIRTY=1)"
  fi
else COMMIT=unknown; fi
say "  code to deploy: commit $COMMIT"
q "SELECT 1" >/dev/null 2>&1 || die "cannot reach the database as '$MYSQL $DB' (set MYSQL_CMD=\"mariadb -u USER -pPASSWORD\" and DUMP_CMD)"
has_table replay_metadata || die "no replay_metadata in $DB (set DB_NAME=...)"
has_col replay_metadata p1_level && has_table player_characters || die "the first stage (upgrade.sh) is not on this database: run it first"
for u in "$BACKEND_UNIT" "$FRONTEND_UNIT"; do
  $SYSTEMCTL cat "$u" >/dev/null 2>&1 || die "no systemd service '$u' (set BACKEND_UNIT=... FRONTEND_UNIT=...)"
done
curl -s -o /dev/null --max-time 10 "$URL/get_replays?page_size=1" || die "the backend does not answer on $URL (set BACKEND_URL=...)"
FRONT_OK=1
curl -s -o /dev/null --max-time 10 "$FURL/" || { FRONT_OK=0; warn "the website does not answer on $FURL: its checks are skipped (set FRONTEND_URL=...)"; }
PY=$(pick_python)
(cd "$APP/backend" && $PY -c "import mariadb, credentials.config" 2>/dev/null) \
  || die "'$PY' cannot import mariadb and the app's credentials/config.py (set PYTHON=/path/to/the/backend's/python3)"
UPLOADS=$(cd "$APP/backend" && $PY -c "import os; from credentials.config import Config; print(os.path.abspath(Config.UPLOAD_FOLDER))")   # relative to backend/ on the server
[ -d "$UPLOADS" ] || die "the upload folder from credentials/config.py ($UPLOADS) is not a folder"
DATADIR=$(q "SELECT @@datadir")
ROWS=$(q "SELECT COUNT(*) FROM replay_metadata")
FREE_STATE=$(df -BG --output=avail "$( [ -d "$STATE" ] && echo "$STATE" || dirname "$STATE")" | tail -1 | tr -dc 0-9)
FREE_DB=$(df -BG --output=avail "$DATADIR" 2>/dev/null | tail -1 | tr -dc 0-9 || echo "$FREE_STATE")
say "  replays: $ROWS   python: $PY   uploads: $UPLOADS"
say "  free disk: ${FREE_STATE} GB for the backups, ${FREE_DB:-?} GB for the database ($DATADIR)"
[ "$FREE_STATE" -ge "$MIN_FREE_GB" ] || die "less than $MIN_FREE_GB GB free for the backups"
[ -z "$FREE_DB" ] || [ "$FREE_DB" -ge "$MIN_FREE_GB" ] || die "less than $MIN_FREE_GB GB free where the database lives (index builds need room)"

# the code it replaces must be a known version (what upgrade.sh installed), not a hand edit
NEW_BACKEND=$(cd "$SRC/backend" && ls *.py)
changed=""
while read -r f; do
  [ -e "$APP/$f" ] || continue
  sum=$(sha256sum "$APP/$f" | cut -d' ' -f1)
  [ "$sum" = "$(sha256sum "$SRC/$f" | cut -d' ' -f1)" ] && continue          # already the new version
  grep -q "^$sum $f\$" "$SRC/deploy/unified_baseline.sha256" && continue        # a known old version
  changed+=" $f"
done < <(grep -v '^#' "$SRC/deploy/unified_baseline.sha256" | awk '{print $2}' | sort -u)
if [ -n "$changed" ]; then
  warn "these server files are not a version this deploy knows (edited by hand?):$changed"
  warn "the deploy would replace them (the old ones are kept in the code backup)."
  [ -n "${REPLACE_CHANGED:-}" ] || die "send them over to compare first, or run with REPLACE_CHANGED=1 to replace them anyway"
fi
ok "checks"

# ---- the plan ----------------------------------------------------------------------------
echo
say "${B}Plan${N} (about 1 to 1.5 hours for ~1.6 M replays; the site stays up; details: deploy/DEPLOY_CHECKLIST.md)"
say "   1 backup (database + code)               2 migrations 006 007 008 009 013"
say "   3 backfill_utc.py                        4 summary tables of 010 011 012 (empty)"
say "   5 new backend + restart                  6 backfill_header.py --times (header + exact times)"
say "   7 migrations 010 012 (fills)             8 rebuild_time_summaries.sql"
say "   9 migrations 014 015 016                10 new website + restart        11 checks"
if [ $DRY = 0 ] && [ $YES = 0 ]; then
  read -r -p "Run every pending step now? [y/N] " a </dev/tty
  [[ "$a" =~ ^[Yy] ]] || { say "Nothing changed."; exit 0; }
fi

# ---- rollback instructions (written first, so they exist whatever happens) -------------------
DUMPFILE="$STATE/backup/$DB-before-unified.sql.gz"
NO_WEBSITE_BEFORE=""; [ -e "$APP/frontend/website.py" ] || NO_WEBSITE_BEFORE=1
CODETAR="$STATE/backup/code-before-unified.tar.gz"
write_rollback() {
  cat > "$STATE/ROLLBACK.txt" <<EOF
Rollback of the unified deploy (commit $COMMIT), written $(date '+%F %T').

A) The old code only (seconds; enough in almost every case: the old code works with the new
   columns and tables in place):
   tar -xzf $CODETAR -C $APP${NO_WEBSITE_BEFORE:+ && rm -f $APP/frontend/website.py} && $SYSTEMCTL restart $BACKEND_UNIT $FRONTEND_UNIT
   (the old code's /get_replays then shows the UTC match times, not the recorder's clock, until B)

B) Also the database schema, keeping every upload since (after A; online, minutes):
   cd $SRC/migrations && for f in undo_016 undo_015 undo_014 undo_013 undo_012 undo_011 undo_010 undo_009 undo_008 undo_006; do $MYSQL $DB < \$f.sql || break; done

C) Everything exactly as before the deploy (after A and B; uploads since the backup are lost):
   gunzip -c $DUMPFILE | $MYSQL $DB

Only the match times (exact times back to the estimates, after step 6):
   cd $STATE/work && $PY $APP/tools/backfill_header.py --restore $STATE/backup/times_columns.tsv.gz && $MYSQL $DB < $APP/tools/rebuild_time_summaries.sql
EOF
}

# ---- steps ---------------------------------------------------------------------------------
s_backup() {
  if [ "$1" = describe ]; then
    say "   $DUMP --single-transaction --quick $DB | gzip > $DUMPFILE   (online, a few minutes)"
    say "   tar of $APP/backend/*.py, frontend/alt_front.py, website.py, web/, tools/ -> $CODETAR"
    say "   writes $STATE/ROLLBACK.txt"; return; fi
  ( cd "$APP" && tar -czf "$CODETAR" --ignore-failed-read backend/*.py frontend/alt_front.py \
      $(cd "$APP" && ls -d frontend/website.py frontend/web tools 2>/dev/null) ) || die "code backup failed"
  $SYSTEMCTL cat "$BACKEND_UNIT" "$FRONTEND_UNIT" > "$STATE/backup/units.txt" 2>/dev/null || true
  local t=$SECONDS
  say "   dumping $DB ($ROWS replays)..."
  $DUMP --single-transaction --quick "$DB" | gzip -1 > "$DUMPFILE.part" || die "database dump failed"
  gunzip -t "$DUMPFILE.part" || die "the dump is not a valid gzip"
  mv "$DUMPFILE.part" "$DUMPFILE"
  chmod 600 "$DUMPFILE" "$CODETAR"
  ok "dump $(du -h "$DUMPFILE" | cut -f1) in $(secs $((SECONDS - t))), code $(du -h "$CODETAR" | cut -f1)"
  write_rollback
}

d_schema() { has_col replay_metadata recorder_tz && has_table recorder_tz && has_col steam_profiles aliases \
             && has_index replay_metadata idx_upload && has_col replay_metadata match_frames \
             && has_col replay_metadata im_version && has_table im_version_days; }
s_schema() {
  local f
  for f in 006_utc_times 007_steam_profiles 008_upload_index 009_replay_header 013_im_version; do
    if [ "$1" = describe ]; then say "   $MYSQL $DB < migrations/$f.sql"; else run_sql "$f" "$SRC/migrations/$f.sql"; fi
  done
  [ "$1" = describe ] && say "   (006 009 013 instant; 008 builds an index online: ~1 min, up to 10 on a slow disk)"
  return 0
}

install_tools() {
  mkdir -p "$APP/tools"
  cp "$SRC/tools/backfill_utc.py" "$SRC/tools/backfill_header.py" "$SRC/tools/rebuild_time_summaries.sql" "$APP/tools/"
}
s_utc() {
  if [ "$1" = describe ]; then
    say "   copies tools/backfill_utc.py, backfill_header.py, rebuild_time_summaries.sql to $APP/tools/"
    say "   (cd $STATE/work && nice -n 19 ionice -c3 $PY $APP/tools/backfill_utc.py)"
    say "   ~5-10 min; the old website's player/character searches fail while its date indexes are rebuilt"; return; fi
  install_tools
  (cd "$STATE/work" && nice -n 19 ionice -c3 $PY "$APP/tools/backfill_utc.py") || die "backfill_utc.py failed (run the script again: it goes on)"
}

d_tables() { has_table player_opponents && has_table player_hours && has_table player_rank_days && has_table player_rivalries && has_table player_tastes; }
s_tables() {
  local f
  for f in 010_player_profile 011_player_rank_days 012_rivalries_and_tastes; do
    SQLTEXT=$(sed 's/--.*$//' "$SRC/migrations/$f.sql" | awk 'BEGIN{RS=";"} /CREATE TABLE/ {print $0 ";"}')
    if [ "$1" = describe ]; then say "   the CREATE TABLE statements of migrations/$f.sql (instant; filled in steps 7-8)"
    else run_sql "$f (tables)" -; fi
  done
}

s_backend() {
  if [ "$1" = describe ]; then
    say "   copies backend/{$(echo $NEW_BACKEND | tr ' ' ',')} to $APP/backend/ (credentials/ untouched)"
    say "   $SYSTEMCTL restart $BACKEND_UNIT   (a few seconds without answers)"; return; fi
  install_tools
  for f in $NEW_BACKEND; do cp "$SRC/backend/$f" "$APP/backend/$f"; done
  find "$APP/backend" -maxdepth 1 -name '__pycache__' -prune -exec rm -rf {} + 2>/dev/null || true
  restart_and_wait "$BACKEND_UNIT" "$URL/get_replays?page_size=1"
  local caps; caps=$(curl -s --max-time 10 "$URL/api/v2/capabilities" || true)
  [[ "$caps" == *player_profile* ]] || die "the backend restarted but /api/v2/capabilities does not list player_profile (journalctl -u $BACKEND_UNIT -n 50)"
}

s_times() {
  if [ "$1" = describe ]; then
    say "   backup: datetime_/recorder_tz of every row -> $STATE/backup/times_columns.tsv.gz (~1 min)"
    say "   (cd $STATE/work && nice -n 19 ionice -c3 $PY $APP/tools/backfill_header.py --times)"
    say "   reads the first 2 KB of every stored file once: header columns + exact match times"
    say "   ~20-30 min reading, then ~5-10 min writing (the old website's player searches fail in those last minutes)"; return; fi
  if [ ! -s "$STATE/backup/times_columns.tsv.gz" ]; then
    sql --quick -e "SELECT filename, datetime_, recorder_tz, datetime_recorder FROM replay_metadata" | gzip -1 > "$STATE/backup/times_columns.tsv.gz.part" \
      || die "times backup failed"
    mv "$STATE/backup/times_columns.tsv.gz.part" "$STATE/backup/times_columns.tsv.gz"
    ok "times backup $(du -h "$STATE/backup/times_columns.tsv.gz" | cut -f1)"
  fi
  (cd "$STATE/work" && nice -n 19 ionice -c3 $PY "$APP/tools/backfill_header.py" --times) \
    || die "backfill_header.py --times failed (run the script again: it goes on where it stopped)"
}

s_fills() {
  local f
  for f in 010_player_profile 012_rivalries_and_tastes; do
    if [ "$1" = describe ]; then say "   $MYSQL $DB < migrations/$f.sql"; else run_sql "$f" "$SRC/migrations/$f.sql"; fi
  done
  [ "$1" = describe ] && say "   (010: a few minutes; 012: one read of the replay table, ~5-15 min)"
  return 0
}

s_rebuild() {
  if [ "$1" = describe ]; then say "   $MYSQL $DB < tools/rebuild_time_summaries.sql   (1-7 min)"; return; fi
  run_sql rebuild_time_summaries "$SRC/tools/rebuild_time_summaries.sql"
}

d_014() { has_index replay_metadata idx_rules && has_index replay_metadata idx_netplay_stage; }
s_014() {
  if [ "$1" = describe ]; then say "   $MYSQL $DB < migrations/014_rule_indexes.sql   (two indexes online, a few minutes)"; return; fi
  run_sql 014_rule_indexes "$SRC/migrations/014_rule_indexes.sql"
}

d_015() { has_index replay_metadata idx_levels2 && has_index replay_metadata idx_matchup_upload && has_index replay_metadata idx_round_time; }
s_015() {
  if [ "$1" = describe ]; then say "   $MYSQL $DB < migrations/015_level_index.sql   (three indexes online, a few minutes)"; return; fi
  run_sql 015_level_index "$SRC/migrations/015_level_index.sql"
}

d_016() { has_index replay_metadata idx_stage; }
s_016() {
  if [ "$1" = describe ]; then say "   $MYSQL $DB < migrations/016_stage_index.sql   (one index online, seconds)"; return; fi
  run_sql 016_stage_index "$SRC/migrations/016_stage_index.sql"
}

same() { cmp -s "$1" "$2"; }
d_backend() {
  local f; for f in $NEW_BACKEND; do same "$SRC/backend/$f" "$APP/backend/$f" || return 1; done
  for f in backfill_utc.py backfill_header.py rebuild_time_summaries.sql; do same "$SRC/tools/$f" "$APP/tools/$f" || return 1; done
}
d_frontend() {
  same "$SRC/frontend/alt_front.py" "$APP/frontend/alt_front.py" && same "$SRC/frontend/website.py" "$APP/frontend/website.py" \
    && [ -d "$APP/frontend/web" ] && [ -z "$(diff -rq "$SRC/frontend/web" "$APP/frontend/web" 2>&1 | grep -v "^Only in $APP/frontend/web")" ]
}
s_frontend() {
  if [ "$1" = describe ]; then
    say "   copies frontend/alt_front.py, frontend/website.py and frontend/web/ to $APP/frontend/"
    say "   $SYSTEMCTL restart $FRONTEND_UNIT   (the new site at /, the old page at /legacy/)"; return; fi
  cp "$SRC/frontend/alt_front.py" "$SRC/frontend/website.py" "$APP/frontend/"
  mkdir -p "$APP/frontend/web"
  cp -a "$SRC/frontend/web/." "$APP/frontend/web/"
  find "$APP/frontend" -maxdepth 1 -name '__pycache__' -prune -exec rm -rf {} + 2>/dev/null || true
  restart_and_wait "$FRONTEND_UNIT" "$FURL/"
}

echo; echo "${B}== Steps${N}"
step backup   "1  Backup: database and code"                     "a few minutes"     -         s_backup
step schema   "2  Migrations 006 007 008 009 013"                "seconds to minutes" d_schema s_schema
step utc      "3  Match times in UTC (backfill_utc.py)"          "~5-10 min"         -         s_utc
step tables   "4  Summary tables of 010 011 012"                 "instant"           d_tables  s_tables
step backend  "5  New backend code"                              "seconds"           d_backend s_backend  nomark
step times    "6  Header columns + exact match times"            "~30-45 min"        -         s_times
step fills    "7  Opponents, rivalries, favourites (010, 012)"   "~10-20 min"        -         s_fills
step rebuild  "8  Summaries by match time"                       "1-7 min"           -         s_rebuild
step m014     "9  Rule indexes (014)"                            "a few minutes"     d_014     s_014
step m015     "9b Search indexes (015)"                         "a few minutes"     d_015     s_015
step m016     "9c Stage index (016)"                            "seconds"           d_016     s_016
step frontend "10 New website"                                   "seconds"           d_frontend s_frontend nomark

# ---- 11. checks ------------------------------------------------------------------------------
echo; echo "${B}== 11 Checks${N}"
if [ $DRY = 1 ]; then
  say "   GET $URL/get_replays?page_size=1, /api/v2/capabilities, /api/v2/stats/overview, /api/v2/stats/rivalries,"
  say "       /api/v2/replays?limit=1 (has recorder_tz, stage), /api/v2/replays?limit=50&sort=uploaded,"
  say "       /api/v2/players/<busiest>/profile (200), /api/v2/players/<unknown> (404 player_not_found)"
  say "   old routes: /get_replays?filename=<a replay> (datetime_ = the recorder's clock), /get_replays?p1_steamid64=<busiest>,"
  say "       /download/<that replay>, /upload (405 to a GET)"
  say "   GET $FURL/ and $FURL/legacy/ and $FURL/api/v2/capabilities (through the website), $FURL/_dash-dependencies,"
  say "       $FURL/download/<that replay>"
  echo; say "${G}${B}Dry run finished.${N} Nothing was changed. Run without --dry-run to deploy."
  exit 0
fi
FAILED=0
check() {   # check <url> <expected status> [text the answer must contain]
  local out code t body="$STATE/work/check.body"
  out=$(curl -s -o "$body" --max-time 30 -w '%{http_code} %{time_total}' "$1") || true; code=${out% *}; t=${out#* }
  if [ "$code" = "$2" ] && { [ -z "${3:-}" ] || grep -q -- "$3" "$body"; }; then echo "   ${G}ok${N}  $code ${t}s  $1"
  else echo "   ${R}FAIL${N} $code (expected $2${3:+ with \"$3\"})  $1"; head -c 300 "$body"; echo; FAILED=1; fi
}
BUSY=$(q "SELECT steamid64 FROM players ORDER BY replays DESC LIMIT 1")
UNKNOWN=$(q "SELECT COALESCE(MAX(steamid64), 76561197960265728) + 1 FROM players")
check "$URL/get_replays?page_size=1" 200
# the old routes third-party sites read: the same answers as before the deploy (tests/compat_old_routes.py)
OLDROW=$(q "SELECT filename FROM replay_metadata WHERE datetime_recorder IS NOT NULL ORDER BY upload_datetime_ DESC LIMIT 1 OFFSET 100")
if [ -n "$OLDROW" ]; then
  # datetime_ is still the recorder's clock there, as jsonify writes it
  OLDCLOCK=$(q "SELECT DATE_FORMAT(datetime_recorder, '%a, %d %b %Y %H:%i:%s GMT') FROM replay_metadata WHERE filename = '$OLDROW'")
  check "$URL/get_replays?filename=$OLDROW" 200 "\"datetime_\":\"$OLDCLOCK\""
  check "$URL/download/$OLDROW" 200
fi
check "$URL/get_replays?p1_steamid64=$BUSY&page_size=5" 200 '"results"'
check "$URL/upload" 405
check "$URL/api/v2/capabilities" 200 tastes
check "$URL/api/v2/stats/overview" 200
check "$URL/api/v2/stats/rivalries" 200
check "$URL/api/v2/replays?limit=1" 200 recorder_tz
check "$URL/api/v2/replays?limit=1" 200 '"stage"'
check "$URL/api/v2/replays?limit=50&sort=uploaded" 200
check "$URL/api/v2/players/$BUSY/profile" 200
check "$URL/api/v2/players/$UNKNOWN" 404 player_not_found
check "$URL/api/v2/players/$UNKNOWN/profile" 404 player_not_found
if [ $FRONT_OK = 1 ]; then
  check "$FURL/" 200 "<html"
  check "$FURL/legacy/" 200
  check "$FURL/_dash-dependencies" 200 query-results   # the old page's data calls at their old address
  [ -z "$OLDROW" ] || check "$FURL/download/$OLDROW" 200
  check "$FURL/app.js" 200 ignoreColour1
  check "$FURL/api/v2/capabilities" 200 player_profile
fi
A=$(q "SELECT COUNT(*) FROM replay_metadata"); S=$(q "SELECT COALESCE(SUM(matches), 0) FROM activity_months")
say "   replays $A, counted by month $S (equal, or a few apart from uploads arriving meanwhile)"
echo
say "Rollback, if ever needed (also in $STATE/ROLLBACK.txt):"
sed -n '/^A)/,/^$/p;/^C)/,/^$/p' "$STATE/ROLLBACK.txt" | sed 's/^/ /'
echo
if [ $FAILED = 0 ]; then say "${G}${B}Deploy finished.${N} Commit $COMMIT. Log: $LOG"
else say "${R}${B}Deploy finished but some checks failed${N}: journalctl -u $BACKEND_UNIT -n 50 / -u $FRONTEND_UNIT. Rollback: $STATE/ROLLBACK.txt"; exit 1; fi
