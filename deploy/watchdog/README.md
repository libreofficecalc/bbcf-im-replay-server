# Replay server watchdog

Brings the replay services back on its own when they stop or stop answering.

- `bbcf-replay-watchdog.sh` → `/usr/local/sbin/` (755), run every 30 s by
  `bbcf-replay-watchdog.service` + `.timer` → `/etc/systemd/system/`.
  It starts a stopped service at once, and restarts one that fails 3 checks in a row (about 90 s).
  The checks ask the same URLs the mod asks.
- `bbcf-replay` → `/usr/local/sbin/` (755): start or stop the services by hand.

## Stopping the services by hand

    sudo bbcf-replay stop      # stops both and pauses the watchdog (until start, even across reboots)
    sudo bbcf-replay start     # starts both and turns the watchdog back on
    sudo bbcf-replay restart
    bbcf-replay status

A plain `systemctl stop bbcf-backend` is undone by the watchdog within 30 s. Use `bbcf-replay stop`,
or pause the watchdog alone with `sudo touch /etc/bbcf-replay-watchdog.paused`
(remove the file to resume).

Why: on 2026-12-29 an automatic security update restarted MariaDB. The services have
`Requires=mariadb.service`, so they stopped with it and stayed down for about 10 hours.
`Restart=always` does not cover that case, nor a service that runs but answers nothing (2026-12-06).

Install:

    sudo install -m 755 bbcf-replay-watchdog.sh bbcf-replay /usr/local/sbin/
    sudo install -m 644 bbcf-replay-watchdog.service bbcf-replay-watchdog.timer /etc/systemd/system/
    sudo systemctl daemon-reload && sudo systemctl enable --now bbcf-replay-watchdog.timer

What it did: `journalctl -u bbcf-replay-watchdog`
