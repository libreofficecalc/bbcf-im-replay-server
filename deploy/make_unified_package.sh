#!/bin/bash
# Builds deploy/build/replay-server-unified.tar.gz: what deploy_unified.sh needs (backend, frontend,
# migrations, tools, deploy), for a server that should not clone the repository. On the server:
#   tar -xzf replay-server-unified.tar.gz -C /root && sudo bash /root/replay-server-unified-src/deploy/deploy_unified.sh --dry-run
set -euo pipefail
cd "$(dirname "$0")/.."
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "uncommitted changes: commit first, the package names its commit"; exit 1; }
OUT=deploy/build/replay-server-unified-src
rm -rf "$OUT" deploy/build/replay-server-unified.tar.gz; mkdir -p "$OUT"
git archive HEAD backend frontend migrations tools deploy | tar -x -C "$OUT"
git rev-parse --short HEAD > "$OUT/deploy/PACKAGE_COMMIT"
(cd deploy/build && tar -czf replay-server-unified.tar.gz replay-server-unified-src)
echo "deploy/build/replay-server-unified.tar.gz (commit $(cat "$OUT/deploy/PACKAGE_COMMIT"), $(du -h deploy/build/replay-server-unified.tar.gz | cut -f1))"
