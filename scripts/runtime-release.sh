#!/usr/bin/env bash
# Run only from a reviewed Git checkout on the deployment host.
set -euo pipefail
set +x
umask 077
action=${1:-}
[[ $action == prepare || $action == switch || $action == rollback ]] || exit 2
shift
BASE=d26fe523c7ce1d6c2fe5a60cc674b09635343b43
CHECKOUT=$(git rev-parse --show-toplevel)
[[ ${SHA:?reviewed SHA required} =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse HEAD)" = "$SHA"
test "$(git rev-parse "$SHA^")" = "$BASE"
test -z "$(git status --porcelain --untracked-files=no)"
LIVE=/opt/SlotGuard-recovery
SITE=/var/www/lavie/site
R=/opt/slotguard-updates/patch-$SHA
assets=(policy.js site.js widget/slotguard-widget.js)
cd "$LIVE"
test ! -L "$SITE"
test ! -L "$SITE/widget"
C=(docker compose -p slotguard)
while (( $# )); do
  [[ $1 == --env-file && ${2:-} == /* && -f $2 ]]
  C+=("$1" "$2")
  shift 2
done
cid=$(docker ps -q --filter label=com.docker.compose.project=slotguard --filter label=com.docker.compose.service=backend)
if [[ $action == prepare ]]; then
  [[ "$cid" =~ ^[0-9a-f]+$ ]]
  test "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$cid")" = "$LIVE"
  files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$cid")
  IFS=, read -ra paths <<<"$files"
else
  [[ -d "$R" && ! -L "$R" && $(stat -c %a "$R") == 700 ]]
  mapfile -t paths <"$R/compose-paths"
fi
for f in "${paths[@]}"; do
  [[ $f == /* && -f $f ]]
  C+=(-f "$f")
done
for f in docker-compose.yml docker-compose.telegram.yml docker-compose.schedule.yml docker-compose.timezone.yml runtime.yml; do
  printf '%s\n' "${paths[@]##*/}" | grep -Fxq "$f" || { echo "STOP: missing $f"; exit 1; }
done
"${C[@]}" config --quiet
N=("${C[@]}" -f "$R/patch.yml")
O=("${C[@]}" -f "$R/rollback.yml")
check_candidate() {
  "${N[@]}" config --quiet
  "${N[@]}" run -T --rm --no-deps --pull never --entrypoint node backend - <"$R/src/scripts/check-runtime.cjs"
}
publish_slotguard_assets() {
  local source="$1" f tmp
  for f in "${assets[@]}"; do
    [[ -f "$SITE/$f" && ! -L "$SITE/$f" && -f "$source/$f" ]]
    tmp=$(mktemp "$SITE/$f.XXXXXXXX")
    install -m 0644 "$source/$f" "$tmp"
    chown --reference="$SITE/$f" "$tmp"
    mv -T "$tmp" "$SITE/$f"
  done
}
health() {
  curl -q --noproxy '*' -fsS --max-time 5 --retry 10 --retry-connrefused --retry-delay 2 http://127.0.0.1:3000/health >/dev/null
}
case "$action" in
  prepare)
    test "$("${C[@]}" ps -q backend)" = "$cid"
    for f in "${assets[@]}"; do
      [[ -f "$SITE/$f" && ! -L "$SITE/$f" ]]
      git -C "$CHECKOUT" show "$BASE:site/$f" | cmp -s - "$SITE/$f" || { echo "STOP: local changes to $f"; exit 1; }
    done
    mkdir -m 700 "$R"
    mkdir "$R/src" "$R/before" "$R/before/widget"
    printf '%s\n' "${paths[@]}" >"$R/compose-paths"
    git -C "$CHECKOUT" archive "$SHA" | tar -xf - -C "$R/src"
    for f in "${assets[@]}"; do cp -p "$SITE/$f" "$R/before/$f"; done
    docker inspect -f '{{.Image}}' "$cid" >"$R/old-id"
    docker image tag "$(cat "$R/old-id")" "slotguard-backend:before-$SHA"
    docker build --label "org.opencontainers.image.revision=$SHA" -t "slotguard-backend:$SHA" "$R/src/backend"
    docker image inspect -f '{{.Id}}' "slotguard-backend:$SHA" >"$R/new-id"
    printf 'services:\n  backend:\n    image: slotguard-backend:%s\n' "$SHA" >"$R/patch.yml"
    printf 'services:\n  backend:\n    image: slotguard-backend:before-%s\n' "$SHA" >"$R/rollback.yml"
    "${O[@]}" config --quiet
    check_candidate
    printf '%s\n' "$cid" >"$R/ready"
    echo "Prepared. Review compose-paths before switching."
    ;;
  switch)
    test "$cid" = "$(cat "$R/ready")"
    test "$(docker image inspect -f '{{.Id}}' "slotguard-backend:$SHA")" = "$(cat "$R/new-id")"
    test "$(docker image inspect -f '{{.Id}}' "slotguard-backend:before-$SHA")" = "$(cat "$R/old-id")"
    for f in "${assets[@]}"; do cmp -s "$SITE/$f" "$R/before/$f"; done
    check_candidate
    touch "$R/switch-started"
    "${N[@]}" up -d --no-deps --no-build --pull never backend
    health
    "${N[@]}" exec -T backend node - <"$R/src/scripts/check-runtime.cjs"
    publish_slotguard_assets "$R/src/site"
    echo "Backend and three site assets updated. Check the user interface."
    ;;
  rollback)
    test -f "$R/switch-started"
    if [[ -n "$cid" ]]; then
      running=$(docker inspect -f '{{.Image}}' "$cid")
      [[ "$running" == "$(cat "$R/old-id")" || "$running" == "$(cat "$R/new-id")" ]] || exit 1
    fi
    test "$(docker image inspect -f '{{.Id}}' "slotguard-backend:before-$SHA")" = "$(cat "$R/old-id")"
    for f in "${assets[@]}"; do
      cmp -s "$SITE/$f" "$R/before/$f" || cmp -s "$SITE/$f" "$R/src/site/$f" || exit 1
    done
    "${O[@]}" config --quiet
    "${O[@]}" up -d --no-deps --no-build --pull never backend
    publish_slotguard_assets "$R/before"
    health
    test "$(docker inspect -f '{{.Image}}' "$("${O[@]}" ps -q backend)")" = "$(cat "$R/old-id")"
    echo "Previous image and site assets restored."
    ;;
esac
