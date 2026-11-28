#!/usr/bin/env bash
# Lokalna kompilacja sprawozdania z rysunkami TikZ (LuaLaTeX, jak na Overleafie).
# Wymaga tylko Dockera; obraz TeX Live budowany jest przy pierwszym uruchomieniu.
#
#   pnpm sprawozdanie   # → build/sprawozdanie.pdf
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="bd2p-texlive:2"  # zmień numer po zmianie listy pakietów poniżej

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
	echo "Budowanie obrazu $IMAGE (jednorazowo)…"
	docker build -q -t "$IMAGE" - <<'DOCKERFILE'
FROM texlive/texlive:latest-medium
RUN tlmgr install standalone adjustbox collectbox currfile gincltex filemod svn-prov \
    xurl enumitem microtype booktabs float parskip caption
DOCKERFILE
fi

latex() {
	# $1 = katalog wyjściowy (względem ROOT), $2 = plik .tex (względem ROOT)
	docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
		-v "$ROOT:/work" -w /work "$IMAGE" \
		lualatex -interaction=nonstopmode -halt-on-error -output-directory="$1" "$2" \
		>"$ROOT/$1/$(basename "$2" .tex).stdout" 2>&1 || {
		echo "Błąd kompilacji $2 — szczegóły: $1/$(basename "$2" .tex).log" >&2
		grep -E '^!' -A4 "$ROOT/$1/$(basename "$2" .tex).log" >&2 || true
		return 1
	}
}

mkdir -p "$ROOT/build"
echo "sprawozdanie (przebieg 1/2)"
latex build sprawozdanie.tex
echo "sprawozdanie (przebieg 2/2)"
latex build sprawozdanie.tex
echo "Gotowe: build/sprawozdanie.pdf"
