#!/usr/bin/env bash
# Osobny, lokalny PostgreSQL 17 do testów wydajnościowych (pnpm bench:loans).
# Nie używa DATABASE_URL — baza deweloperska jest zarazem produkcyjną.
#
#   pnpm bench:db   # → postgresql://postgres:bench@127.0.0.1:5433/bd2p_bench
set -euo pipefail

NAME="bd2p-bench-pg"
IMAGE="postgres:17"
PORT=5433

if docker container inspect "$NAME" >/dev/null 2>&1; then
	docker start "$NAME" >/dev/null
	echo "Uruchomiono istniejący kontener $NAME"
else
	docker run -d --name "$NAME" \
		-e POSTGRES_PASSWORD=bench -e POSTGRES_DB=bd2p_bench \
		-p "127.0.0.1:$PORT:5432" "$IMAGE" >/dev/null
	echo "Utworzono kontener $NAME ($IMAGE)"
fi

for _ in $(seq 1 30); do
	if docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d bd2p_bench >/dev/null 2>&1; then
		echo "Gotowe: BENCH_DATABASE_URL=postgresql://postgres:bench@127.0.0.1:$PORT/bd2p_bench"
		exit 0
	fi
	sleep 1
done
echo "PostgreSQL nie odpowiada" >&2
exit 1
