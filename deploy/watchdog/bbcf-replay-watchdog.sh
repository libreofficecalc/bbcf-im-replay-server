#!/bin/bash
# BBCF-IM replay server watchdog (run every 30 s by bbcf-replay-watchdog.timer).
# Asks each service the same thing a player's mod asks. Stop the services by hand with
# "sudo bbcf-replay stop" (pauses this) and "sudo bbcf-replay start" (resumes it).
# A service that fails 3 checks in a row
# (about 90 s) is restarted; a stopped one is started at once. Covers what Restart=always does not:
# a stop that came from MariaDB being stopped (12-29 unattended upgrade) and a service that is
# "active" but answers nothing (12-06 stuck workers). Everything it does goes to the journal:
#   journalctl -u bbcf-replay-watchdog
STATE=/run/bbcf-replay-watchdog
mkdir -p "$STATE"

# Paused by hand ("sudo bbcf-replay stop"): leave everything as it is.
[ -f /etc/bbcf-replay-watchdog.paused ] && exit 0

# Alerts (bbcf-replay-alert, the bug report relay's mail account): one mail per problem.
# A problem the watchdog fixed is mailed on the next check, once it answers again; one still
# not fixed 5 minutes after it started is mailed then, and again when it is back. Problem
# mails at most once an hour; a single failed check that goes away by itself sends nothing.
LIB=/var/lib/bbcf-replay-watchdog
mkdir -p "$LIB"
ACTED=0; FAILING=0
note() { echo "$*"; echo "$(date -u '+%F %T') UTC  $*" >> "$LIB/incident_log"; }
alert() { command -v bbcf-replay-alert >/dev/null && bbcf-replay-alert "$1" "$2" | sed 's/^/alert: /'; date +%s > "$LIB/last_mail"; }

systemctl is-active --quiet mariadb.service || { note "mariadb was not running: started it"; systemctl start mariadb.service; ACTED=1; FAILING=1; }

check() {
	local unit=$1 url=$2
	if ! systemctl is-active --quiet "$unit"; then
		note "$unit was not running ($(systemctl is-active "$unit")): started it"
		systemctl start "$unit"; rm -f "$STATE/$unit"; ACTED=1; FAILING=1; return
	fi
	local code; code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "$url")
	if [ "$code" = 200 ]; then rm -f "$STATE/$unit"; return; fi
	FAILING=1
	local n=$(( $(cat "$STATE/$unit" 2>/dev/null || echo 0) + 1 ))
	echo "$n" > "$STATE/$unit"
	echo "$unit: $url answered '$code' ($n failed check(s) in a row)"
	if [ "$n" -ge 3 ]; then
		note "$unit did not answer 3 checks in a row (last: '$code'): restarted it"
		systemctl restart "$unit"; rm -f "$STATE/$unit"; ACTED=1
	fi
}
check bbcf-backend.service  'http://127.0.0.1:5000/api/v2/replays?limit=1'
check bbcf-frontend.service 'http://127.0.0.1:2000/'

now=$(date +%s)
mins() { echo $(( ($1 + 59) / 60 )); }
if [ "$FAILING" = 1 ] || [ "$ACTED" = 1 ]; then
	[ -f "$LIB/incident" ] || echo "$now" > "$LIB/incident"
	[ "$ACTED" = 1 ] && touch "$LIB/acted"
	since=$(cat "$LIB/incident")
	if [ $(( now - since )) -ge 300 ] && [ ! -f "$LIB/stuck_mailed" ]; then
		alert "STILL DOWN for $(mins $(( now - since ))) min" "The replay server has not answered for $(mins $(( now - since ))) minutes and restarting did not fix it.

What the watchdog saw:
$(cat "$LIB/incident_log" 2>/dev/null)

Look: journalctl -u bbcf-backend -u bbcf-frontend -n 100
Stop the watchdog while you work on it: sudo bbcf-replay stop"
		touch "$LIB/stuck_mailed"
	fi
elif [ -f "$LIB/incident" ]; then
	since=$(cat "$LIB/incident"); last=$(cat "$LIB/last_mail" 2>/dev/null || echo 0)
	if [ -f "$LIB/stuck_mailed" ]; then
		alert "back up after $(mins $(( now - since ))) min" "The replay server answers again after $(mins $(( now - since ))) minutes.

$(cat "$LIB/incident_log" 2>/dev/null)"
	elif [ -f "$LIB/acted" ] && [ $(( now - last )) -ge 3600 ]; then
		alert "restarted a service, it's back" "The watchdog had to step in, and the replay server answers again ($(( now - since )) s after it was first seen down).

$(cat "$LIB/incident_log" 2>/dev/null)

Why it stopped: journalctl -u bbcf-backend -u bbcf-frontend --since '-10min'"
	fi
	rm -f "$LIB/incident" "$LIB/acted" "$LIB/stuck_mailed" "$LIB/incident_log"
fi
exit 0
