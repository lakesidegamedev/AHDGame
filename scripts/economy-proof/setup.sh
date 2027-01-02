#!/usr/bin/env bash
# Installs the statistics tools and starts the local database the economy lab
# runs on. Safe to run again.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
STATS="${ECONOMY_PROOF_HOME:-$HOME/.cache/ahd-economy-proof}/stats"
if [ ! -x "$STATS/venv/bin/python" ]; then
  mkdir -p "$STATS"
  python3 -m venv "$STATS/venv"
fi
"$STATS/venv/bin/pip" install --quiet --requirement "$HERE/stats/requirements.txt"

NAME=ahd-econ-proof-mongo
PORT="${ECONOMY_PROOF_PORT:-27118}"

if ! docker inspect "$NAME" >/dev/null 2>&1; then
  # The file limit matters: a world has over 400 collections, each with its own indexes.
  docker run -d --name "$NAME" --label owner=econ-proof --ulimit nofile=64000:64000 \
    --memory 9g -p "127.0.0.1:${PORT}:27017" \
    mongo:7 --wiredTigerCacheSizeGB 3 --replSet econProof --oplogSize 1024 >/dev/null
else
  docker start "$NAME" >/dev/null
fi

for _ in $(seq 1 30); do
  if docker exec "$NAME" mongosh --quiet --eval 'db.runCommand({ ping: 1 }).ok' >/dev/null 2>&1; then
    docker exec "$NAME" mongosh --quiet --eval \
      'try { rs.status().ok } catch { rs.initiate({ _id: "econProof", members: [{ _id: 0, host: "127.0.0.1:27017" }] }).ok }' >/dev/null
    echo "Economy proof database is ready on port ${PORT}"
    exit 0
  fi
  sleep 1
done
echo "The database did not start. See: docker logs $NAME" >&2
exit 1
