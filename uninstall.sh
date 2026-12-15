#!/usr/bin/env bash
# Remove dsh-f5-retry from a dsh profile: drop the patch block, the dependency
# declaration, and the module link.
#
#   ./uninstall.sh               # profile "desktop"
#   ./uninstall.sh --profile tui
#   ./uninstall.sh --dry-run
set -euo pipefail

PROFILE="${DSH_PROFILE:-desktop}"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
DRY_RUN=0
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="$(sed -n 's/^[[:space:]]*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -1)"

while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "uninstall.sh: unknown argument $1" >&2; exit 1 ;;
  esac
done

act() {
  if [ "$DRY_RUN" = 1 ]; then printf 'would  %s\n' "$*"; else "$@"; fi
}

PROFILE_DIR="$DSH_HOME/profiles/$PROFILE"
PATCH="$PROFILE_DIR/cordis.patch.yml"
MODULES="$PROFILE_DIR/node_modules"
[ -d "$MODULES" ] || MODULES="$DSH_HOME/profiles/node_modules"

if [ -f "$PATCH" ] && grep -q '^# >>> dsh-f5-retry' "$PATCH"; then
  if [ "$DRY_RUN" = 1 ]; then
    printf 'would  unpatch %s\n' "$PATCH"
  else
    tmp="$(mktemp)"
    awk '
      /^# >>> dsh-f5-retry/ { skip = 1 }
      !skip { print }
      /^# <<< dsh-f5-retry/ { skip = 0 }
    ' "$PATCH" > "$tmp"
    cat "$tmp" > "$PATCH"
    rm -f "$tmp"
    # A comments-only file parses as a null document; the loader wants an array.
    if ! grep -qvE '^[[:space:]]*(#|$)' "$PATCH"; then
      printf '[]\n' >> "$PATCH"
    fi
    printf 'unpatch %s\n' "$PATCH"
  fi
else
  printf 'unpatch %s (no block)\n' "$PATCH"
fi

MANIFEST="$PROFILE_DIR/package.json"
if [ -f "$MANIFEST" ] && python3 -c 'import json,sys' 2>/dev/null; then
  CURRENT="$(python3 - "$MANIFEST" "$NAME" <<'PY' 2>/dev/null || true
import json, sys
path, name = sys.argv[1], sys.argv[2]
with open(path, encoding='utf-8') as handle:
    document = json.load(handle)
dependencies = document.get('dependencies')
print(dependencies.get(name, '') if isinstance(dependencies, dict) else '')
PY
)"
  if [ -n "$CURRENT" ]; then
    act python3 - "$MANIFEST" "$NAME" <<'PY'
import json, sys
path, name = sys.argv[1], sys.argv[2]
with open(path, encoding='utf-8') as handle:
    document = json.load(handle)
dependencies = document.get('dependencies')
if isinstance(dependencies, dict):
    dependencies.pop(name, None)
with open(path, 'w', encoding='utf-8') as handle:
    json.dump(document, handle, indent=2, ensure_ascii=False)
    handle.write('\n')
PY
    printf 'undeclare %s\n' "$NAME"
  fi
fi

if [ -L "$MODULES/$NAME" ]; then
  act rm -f "$MODULES/$NAME"
  printf 'unlink %s\n' "$NAME"
fi

printf '\nRestart the "%s" profile to drop the shortcut.\n' "$PROFILE"
