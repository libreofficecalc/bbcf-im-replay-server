# Deploy checklist (everything after the first stage)

One script does it all: `deploy/deploy_unified.sh`. About 1 to 1.5 hours on ~1.6 M replays; the
site and uploads stay up (a few seconds per service restart). Safe to run again: finished steps
are skipped.

1. **Get the code next to the app, not into it** (~1 min):
   `git clone https://github.com/libreofficecalc/bbcf-im-replay-server /root/replay-deploy && cd /root/replay-deploy && git checkout <COMMIT>`
   (or unpack the tarball from `deploy/make_unified_package.sh`). Never `git pull` inside
   `/root/flask_app/bbcf-im-replay-server`: the new code must not go live before the database is ready.
2. **Open `tmux`** (the run is long; if the connection drops it keeps going): `tmux new -s deploy`.
3. **Dry run** (~10 s): `sudo bash deploy/deploy_unified.sh --dry-run`.
   Expect: `ok checks`, then steps 1-10 listed, then `Dry run finished`. If it says STOPPED, the
   line says which setting to give (e.g. `MYSQL_CMD=...`, `BACKEND_UNIT=...`, `PYTHON=...`).
4. **Run it** (~1-1.5 h): `sudo bash deploy/deploy_unified.sh --yes`.
   | Step | Time |
   |---|---|
   | 1 backup (full dump + code) | 2-5 min |
   | 2 migrations 006 007 008 009 013 | ~1 min (008 up to 10 on a slow disk) |
   | 3 backfill_utc.py | 5-10 min |
   | 4-5 empty tables, new backend | seconds |
   | 6 header + exact times (reads every file) | 20-30 min reading + 5-10 min writing |
   | 7 migrations 010 + 012 fills | 10-20 min |
   | 8 rebuild_time_summaries.sql | 1-7 min |
   | 9 migration 014 | a few minutes |
   | 10 new website | seconds |
   During steps 3 and the end of 6 the old site's player/character searches say "database error"
   for a few minutes (date indexes being rebuilt); uploads and downloads keep working.
5. **Expect at the end:** every check `ok` and `Deploy finished.` Then open the site: the new
   website at `/`, the old page at `/legacy/`.
6. **If it STOPS:** read the red line, fix that, run the same command again (it goes on where it
   stopped). Send Kam `/root/replay-server-unified/deploy.log` if unsure.
7. **If the site misbehaves afterwards:** rollback A in `/root/replay-server-unified/ROLLBACK.txt`
   (old code back, seconds; the old code works with the new database). C restores the full dump
   taken in step 1.
