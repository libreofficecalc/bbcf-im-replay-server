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

systemctl is-active --quiet mariadb.service || { echo "mariadb is not running: starting it"; systemctl start mariadb.service; }

check() {
	local unit=$1 url=$2
	if ! systemctl is-active --quiet "$unit"; then
		echo "$unit is not running ($(systemctl is-active "$unit")): starting it"
		systemctl start "$unit"; rm -f "$STATE/$unit"; return
	fi
	local code; code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "$url")
	if [ "$code" = 200 ]; then rm -f "$STATE/$unit"; return; fi
	local n=$(( $(cat "$STATE/$unit" 2>/dev/null || echo 0) + 1 ))
	echo "$n" > "$STATE/$unit"
	echo "$unit: $url answered '$code' ($n failed check(s) in a row)"
	if [ "$n" -ge 3 ]; then
		echo "$unit: restarting it"
		systemctl restart "$unit"; rm -f "$STATE/$unit"
	fi
}
check bbcf-backend.service  'http://127.0.0.1:5000/api/v2/replays?limit=1'
check bbcf-frontend.service 'http://127.0.0.1:2000/'
exit 0
