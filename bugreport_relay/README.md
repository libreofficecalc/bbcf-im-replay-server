# Bug report relay

The mod's **Report a bug** button (BBCF Improvement Mod 9.0.2 and later) sends one zip with the
player's logs, settings.ini and, after a crash, the crash report. This small service receives
it, checks it, **e-mails it to the developer and forgets it**.

- **Nothing is stored.** The upload stays in memory for the length of the request and is never
  written to disk (not even to a temp file). The only trace is one log line per report in the
  journal: the report id, its size, the time and a salted hash of the sender's IP, for abuse
  control. The rate limits live on tmpfs (`/run/bugreport-relay`) and vanish at restart.
- **The upload itself is never forwarded.** The relay copies each allowed file out of it,
  checking it while copying, into a new zip of its own, and mails that.
- **Separate from the replay backend.** Its own process, port and systemd unit. It shares no
  code, database or worker with the replay server.
- **No secrets in the mod or in this repository.** The mod knows only the relay's URL. The
  addresses, the app password and the salt live only in files on the server (below). Reading
  this code tells an attacker how the relay works, not where it sends or with what.

## Deploy in one command

From the PC that already runs a local relay (WSL bash), in this folder:

```
bash deploy_from_pc.sh root@<server>                      # no domain yet: http://<server>:5090
bash deploy_from_pc.sh root@<server> --domain <name>      # HTTPS on <name>
```

The server needs Debian 12+ or Ubuntu 24.04+ (systemd 247+, Python 3.9+; on older releases
install Caddy from caddyserver.com/docs/install first, the script says so), SSH access as root
or as a user with sudo, and internet access to apt and pypi.org. The SSH password or key
passphrase is asked once (one shared connection; sudo may ask for its own password once more).

What happens:

- The first time, the settings and secrets of the PC's own relay go with it, so nothing is
  typed again: `~/.bbcf_relay/relay.env` (only the known settings are used: the addresses,
  SMTP/IMAP host and port, the Discord webhook, the limits; never a password, salt, path or
  state dir in it), `~/.bbcf_relay/creds/smtp_password` and, if there,
  `~/.bbcf_relay/creds/ip_hash_salt` (else the server makes a new salt). Other files:
  `--env`, `--password-file`, `--salt-file` or `BBCF_RELAY_ENV`, `BBCF_RELAY_PASSWORD_FILE`,
  `BBCF_RELAY_SALT_FILE`. A file that is missing is asked for on the server instead.
- They are copied into a private folder on the server (mode 700, in RAM where `/dev/shm`
  exists) next to the code, then `install.sh` runs there as root and does the
  [operator checklist](#operator-checklist) below: the `bugrelay` user, `/opt/bugreport-relay`
  with its venv (`pip --require-hashes`), `/etc/bugreport-relay.env` and the two secret files
  (root only), the unit (enabled, restarted), Caddy and the firewall (ufw or firewalld: only the
  relay's ports, never SSH, never switched on if it was off). Each step says what it does and
  asks first; `--yes` skips the questions. It ends with the health check through Caddy and the
  last journal lines. The copies are shredded and the folder removed whatever happens.
- MAIL_TO must not be the sender account: it stops before writing anything if it is.

**Without a domain** Caddy still sits in front: plain HTTP on port 5090 of the server's own
addresses (gunicorn keeps 127.0.0.1:5090, so a wildcard bind would collide with it), with the
same 17 MB cap, buffering, timeouts and 404 for every other path. Port 5090 is opened. Reports
then cross the internet unencrypted: once there is a name, run the command again with
`--domain <name>`; that switches to HTTPS on 80/443 and closes 5090. If an address of the server
changes, run the command again. If something else already holds port 80 or 443 (a website),
`--domain` stops and says so instead of taking them.

**Updating later**: the same command. It installs the new code and restarts the relay; the
server's settings, app password and salt are kept and nothing secret is sent. It remembers the
domain (`--no-domain` goes back to port 5090).

**New app password** (rotation, or after a compromise): create it in Google, then
`bash deploy_from_pc.sh root@<server> --new-password` and type it when the server asks (hidden),
send a test report, delete the old one in Google. `--replace-settings` sends `relay.env` again
and uses it (for changed addresses or limits).

`install.sh` also works on its own, on the server: `sudo bash install.sh` asks for everything;
`--from DIR` takes `relay.env`, `smtp_password`, `ip_hash_salt` from DIR (shredded afterwards).
`bash install.sh --help` lists the options.

## What it checks

| Check | Limit |
|---|---|
| Body size | 17 MB at Caddy, 16 MB in the relay (the mod keeps zips under 15 MB, so they fit in a 25 MB mail after base64) |
| Report id | `BR-XXXX-XXXX`, Crockford base32 (made by the mod) |
| Zip | must open; at most 64 files; every name on a whitelist of what the mod sends (below), no `..`, no duplicates; no encryption; stored or deflate only; CRC checked |
| Unpacked size | report.json and note.txt 64 KB, DEBUG.txt and DebugHistory logs 34 MB (the mod sends them whole up to 33 MB), other logs and settings 10 MB, crash.dmp and crash_report.dmp.lzma 60 MB, 96 MB in all; no entry packed more than 200:1 (counted on the real bytes, not the sizes the zip claims) |
| Contents | crash.dmp starts with `MDMP`; crash_report.dmp.lzma (LZMA "alone" format, stored) is unpacked to the end while it is checked: it must declare its size (at most 256 MB), unpack to exactly that, start with `MDMP` and have nothing after it; text files contain no NUL byte |
| Per IP | 5 an hour, 10 a day |
| Per /24 (IPv6: /64) | 15 an hour |
| Everyone | 50 reports and 300 MB a day |
| Same id twice in a day | 409 (the mod treats that as delivered) |

The cheap limits are checked before the zip is even opened.

The whitelist (`ALLOWED` in relay.py; the mod's `BugReportPack::IsAllowedEntry` and the local
reader's `fetcher.py` hold the same list): `report.json`, `note.txt`, `settings.ini`,
`DEBUG.txt`, `DEBUG_capture.txt`, `FrameStallIncidents.log`, `DCodeIncidents.log`,
`DebugHistory/DEBUG_*.txt`, `CrashReports/Crash_*/{crash_context.txt, logs.txt, crash.dmp,
crash_report.dmp.lzma}`, `LargeAddressSpace.log`, `Updater/updater.log`, `Updater/state.ini`,
`palettes.ini`, `menus.ini`, `controllers.ini`, `dummy_actions.ini`,
`ReplayAI/Trainer/installed.ini`, `ReplayAI/timing.ini`, the three files the mod generates
(`WindowsErrorReports.txt`, `GameFolder.txt`, `Modules.txt`),
`BotWorkers/DEBUG_worker<1-3 digits>[_try<1-3 digits>].txt` and
`Incidents/late_device_<8 digits>_<6 digits>.txt`. Everything but the two dumps must be text.

When a mail cannot be sent the relay answers 502 and the mod keeps the zip and tries again at
its next start. The report's slot is given back only when the mail never left (no connection,
or a 4xx "try later"); a refused mail (5xx, refused data or recipients) still counts, so a
flood of reports built to be refused cannot hammer the account for free. After 3 failed sends
within an hour the relay stops trying for an hour (503). If Gmail refuses the login, the relay
stops sending entirely (503) until the service is restarted and logs it at CRITICAL.

## The two mail accounts

Make **two new Gmail accounts**, used for nothing else:

| | Holds | On the server |
|---|---|---|
| **Sender** (`SMTP_USER`) | nothing: its copies are deleted after each send | its app password |
| **Receiver** (`MAIL_TO`) | the reports | nothing at all |

The relay refuses to start if `MAIL_TO` is the sender account. Do not make `MAIL_TO` the
developer's main inbox either: anyone can make the relay send it mail (rate-limited, but junk
all the same). Forward from the receiver to a main inbox with a filter if wanted.

**Sender account setup**

1. Turn on 2-Step Verification (Google Account > Security), with the developer's phone or an
   authenticator app. That phone is only seen by Google; nothing on the server reveals it.
2. Create an app password (Google Account > Security > App passwords), name it after the
   server. This is the secret that goes on the server.
3. Gmail > Settings > See all settings > **Forwarding and POP/IMAP**:
   - IMAP access: **Enable IMAP** (if the option is shown).
   - When I mark a message in IMAP as deleted: **Auto-Expunge on**.
   - When a message is marked as deleted and expunged from the last visible IMAP folder:
     **Immediately delete the message forever**.
   - Forwarding: off. Leave POP off.

Gmail keeps a copy of everything sent over SMTP in the sender's Sent folder. After each send
the relay logs into the sender over IMAP, deletes the relay's mails from Sent and Trash and
expunges them (it finds the folders by their IMAP flags, so a Gmail in Spanish works too).
Each run sweeps every relay mail still in Sent, so one that failed is cleaned up by the next.
A failed purge never fails the report. `IMAP_PURGE=0` turns it off.

**What a stolen app password gives**: sending mail as the sender account, and reading the
sender mailbox, which is empty. It does not open the receiver account, the Google account's
settings, its recovery phone or e-mail, or any other account of the developer. An app password
cannot change the account's password or turn off 2-Step Verification, and it can be revoked in
one click.

## A domain name and HTTPS

Reports go through Caddy, which handles HTTPS by itself (Let's Encrypt). It needs a name:

1. Get a free subdomain, e.g. at [DuckDNS](https://www.duckdns.org): sign in, pick a name
   (`something.duckdns.org`), set its IP to the server's public IP. If the server's IP
   changes (home connections), install DuckDNS's update cron job from its "install" page.
   Any domain the operator already owns works too: add an `A` record for a subdomain.
2. Put the name into `Caddyfile` instead of `reports.example.duckdns.org`.
3. Open **80/tcp and 443/tcp** (80 is used once in a while to get and renew the certificate)
   and keep **5090 closed**: gunicorn listens on 127.0.0.1 only. Behind a home router, forward
   80 and 443 to the server.
4. The mod's relay URL becomes `https://<name>/api/v1/bugreport`.

**No domain yet?** The Caddyfile has a commented fallback: plain HTTP on port 5090 on the
server's own address, through the same Caddy (same body cap and timeouts). Uncomment it, put
the address in (`ip -4 addr`; behind a router, the LAN address), open 5090/tcp. The reports
then travel unencrypted, so switch to the domain as soon as there is one and close 5090.

## Operator checklist

What `install.sh` does, by hand. As root on Debian/Ubuntu (systemd 247 or newer):

```
# 1. user and code (the code belongs to root; the service only runs it)
useradd --system --no-create-home --shell /usr/sbin/nologin bugrelay
mkdir -p /opt/bugreport-relay
cp relay.py requirements.txt /opt/bugreport-relay/
python3 -m venv /opt/bugreport-relay/venv
/opt/bugreport-relay/venv/bin/pip install --require-hashes -r /opt/bugreport-relay/requirements.txt
chown -R root:root /opt/bugreport-relay && chmod -R go-w /opt/bugreport-relay

# 2. settings and secrets: root only
cp env.example /etc/bugreport-relay.env       # fill in MAIL_TO, MAIL_FROM/SMTP_USER (sender)
chown root:root /etc/bugreport-relay.env && chmod 600 /etc/bugreport-relay.env
install -d -m 700 -o root -g root /etc/bugreport-relay
openssl rand -hex 32 > /etc/bugreport-relay/ip_hash_salt
read -rs -p "app password: " P && printf '%s' "$P" > /etc/bugreport-relay/smtp_password; unset P; echo
chmod 600 /etc/bugreport-relay/*

# 3. the service
cp bugreport-relay.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now bugreport-relay
curl http://127.0.0.1:5090/api/v1/bugreport/health          # {"ok":true}

# 4. Caddy (Debian 12+/Ubuntu 22.04+ ship it; else see caddyserver.com/docs/install).
#    Their Caddy is 2.6, which calls request_buffers "buffer_requests" + "max_buffer_size 17MB":
#    change those two lines in the Caddyfile (install.sh does it by itself).
apt install caddy
cp Caddyfile /etc/caddy/Caddyfile                            # with the real name in it
systemctl reload caddy

# 5. firewall
ufw allow 80/tcp && ufw allow 443/tcp && ufw deny 5090/tcp

# 6. a test report from another machine (it really is mailed to MAIL_TO, and counts
#    against the limits)
printf '{"test":true}' > report.json && zip sample.zip report.json
curl -F id=BR-0000-0001 -F version=test -F note="operator test" -F report=@sample.zip \
     https://<name>/api/v1/bugreport                         # {"id":"BR-0000-0001"}
journalctl -u bugreport-relay -n 20                          # "mailed id=BR-0000-0001", "purged ..."
```

The secrets reach the service as systemd credentials (`LoadCredential=`): readable only by
it, never in its environment. To keep them in the env file instead, set `SMTP_PASSWORD` and
`RELAY_IP_HASH_SALT` there and delete the two `LoadCredential=` lines from the unit.
`RELAY_IP_HASH_SALT` is **required** either way: without it the service does not start.

**Rotate a secret**

- App password: in the sender's Google Account > Security > App passwords, create a new one,
  write it to `/etc/bugreport-relay/smtp_password`, `systemctl restart bugreport-relay`, send
  a test report, then delete the old app password in Google.
- Salt: `openssl rand -hex 32 > /etc/bugreport-relay/ip_hash_salt`, restart. (Old journal
  hashes stop matching new ones; nothing else changes.)

## If the account is compromised

Signs: Google security alert for the sender, mail in the receiver you did not expect, a
`THE MAIL ACCOUNT REFUSED THE LOGIN` block in `journalctl -u bugreport-relay`.

1. Stop the relay: `systemctl stop bugreport-relay` (the mod keeps reports and retries later).
2. In the **sender** account: revoke every app password, change the account password, Security
   > "Your devices" > sign out everywhere, check Settings > Filters and Forwarding for anything
   added, check the recovery phone and e-mail are still yours.
3. If the server itself may be compromised, treat both secrets as leaked: new app password,
   new salt (see Rotate), and have the operator check the box before starting the relay again.
4. The **receiver** account needs nothing unless its own password leaked somewhere else: no
   credential of it was ever on the server.
5. Create the new app password, put it on the server, restart, send a test report.

## Dependencies

`requirements.txt` pins every package to an exact version and its hashes; `pip install
--require-hashes` refuses anything else. To update, edit `requirements.in` and regenerate:

```
pip install pip-tools
pip-compile --generate-hashes requirements.in -o requirements.txt
```

## Resources

Two gunicorn workers, ~32 MB each idle. Measured with a 15.8 MB report that does not compress:
one worker peaks at ~145 MB while it checks, re-packs and mails it, so two at once plus the
master stay near 320 MB, under the unit's 512 MB cap. CPU: a fraction of a second per report.

## Test it locally, without sending mail

```
pip install flask gunicorn aiosmtpd
RELAY_STATE_DIR=$(mktemp -d) python test_relay.py           # every check, offline
python smtp_sink.py /tmp/mails 8025 &                       # saves every mail as .eml
MAIL_TO=dev@example.invalid RELAY_IP_HASH_SALT=$(openssl rand -hex 32) \
  SMTP_HOST=127.0.0.1 SMTP_PORT=8025 SMTP_SECURITY=none IMAP_PURGE=0 \
  RELAY_STATE_DIR=/tmp/relaystate gunicorn -w 2 --timeout 60 -b 127.0.0.1:5090 relay:app
```

The tests use a fake IMAP server and the local SMTP sink; they never reach Google or Discord.

A developer build of the mod sends to a test relay named in `BBCF_IM\bugreport_url.txt`
(`http://127.0.0.1:5090/api/v1/bugreport`), or in the `BBCF_IM_BUGREPORT_URL` environment
variable in any build.

Optional: `DISCORD_WEBHOOK_URL` pings a (private) channel with the id of each report. The
player's note and name are shown as inline code: no mentions, links or formatting from them.

The optional `name` field is what the player typed in "Player name (optional)": printable
characters only, at most 32. It is in the subject after the version (`- name: <name>`) and in
the mail body as "Player name (untrusted)". It is whatever the player typed, not an identity.
