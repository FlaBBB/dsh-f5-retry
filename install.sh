#!/usr/bin/env bash
# Install dsh-f5-retry into a dsh profile: link this checkout into the
# profile's module root as `dsh-f5-retry`, declare it, then add one loader row
# to the profile patch.
#
#   ./install.sh                 # profile "desktop"
#   ./install.sh --profile tui
#   ./install.sh --dry-run       # print the actions, change nothing
#
# Idempotent: a second run re-points the link and leaves the patch alone.
# Restart dsh afterwards; the loader reads the patch at boot and the shell then
# serves this package's client bundle.
set -euo pipefail

PROFILE="${DSH_PROFILE:-desktop}"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
DRY_RUN=0
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="$(sed -n 's/^[[:space:]]*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -1)"
[ -n "$NAME" ] || { echo "install.sh: no package name in $ROOT/package.json" >&2; exit 1; }
ROW="f5-retry"

while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "install.sh: unknown argument $1" >&2; exit 1 ;;
  esac
done

PROFILE_DIR="$DSH_HOME/profiles/$PROFILE"
PATCH="$PROFILE_DIR/cordis.patch.yml"

[ -d "$PROFILE_DIR" ] || { echo "install.sh: no profile at $PROFILE_DIR" >&2; exit 1; }

act() {
  if [ "$DRY_RUN" = 1 ]; then printf 'would  %s\n' "$*"; else "$@"; fi
}

# A profile with its own node_modules resolves plugins there; one without falls
# back to the shared profiles/node_modules.
if [ -d "$PROFILE_DIR/node_modules" ]; then
  MODULES="$PROFILE_DIR/node_modules"
else
  MODULES="$DSH_HOME/profiles/node_modules"
fi
[ -d "$MODULES" ] || { echo "install.sh: no module root at $MODULES" >&2; exit 1; }

act ln -sfn "$ROOT" "$MODULES/$NAME"
printf 'link   %s -> %s\n' "$MODULES/$NAME" "$ROOT"

# The desktop application's patch-entry preflight refuses an inserted row whose
# package is not a dependency of the profile - PATCH_LAYER_ENTRY_UNRESOLVED with
# "declared": false. A node_modules symlink alone is not enough.
MANIFEST="$PROFILE_DIR/package.json"
if [ -f "$MANIFEST" ]; then
  DESIRED="link:$ROOT"
  CURRENT="$(python3 - "$MANIFEST" "$NAME" <<'PY' 2>/dev/null || true
import json, sys
path, name = sys.argv[1], sys.argv[2]
with open(path, encoding='utf-8') as handle:
    document = json.load(handle)
dependencies = document.get('dependencies')
print(dependencies.get(name, '') if isinstance(dependencies, dict) else '')
PY
)"
  if [ "$CURRENT" = "$DESIRED" ]; then
    printf 'declare %s (already present)\n' "$NAME"
  else
    act python3 - "$MANIFEST" "$NAME" "$DESIRED" <<'PY'
import json, sys
path, name, target = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding='utf-8') as handle:
    document = json.load(handle)
dependencies = document.get('dependencies')
if not isinstance(dependencies, dict):
    dependencies = document['dependencies'] = {}
dependencies[name] = target
with open(path, 'w', encoding='utf-8') as handle:
    json.dump(document, handle, indent=2, ensure_ascii=False)
    handle.write('\n')
PY
    printf 'declare %s -> %s\n' "$NAME" "$DESIRED"
  fi
fi

if [ -f "$PATCH" ] && grep -q '^# >>> dsh-f5-retry' "$PATCH"; then
  printf 'patch  %s (already present)\n' "$PATCH"
else
  if [ "$DRY_RUN" = 1 ]; then
    printf 'would  patch %s\n' "$PATCH"
  else
    # A template profile ships `[]` as its whole document. Appending a list
    # after it is a second YAML document, which the loader rejects with
    # "end of the stream or a document separator is expected" - drop it first.
    if [ -f "$PATCH" ] && grep -qx '\[\]' "$PATCH"; then
      sed -i '/^\[\]$/d' "$PATCH"
    fi
    cat >> "$PATCH" <<YAML

# >>> dsh-f5-retry ───────────────────────────────────────────────────────────
# F5 retries the last failed generation: the shortcut sends the same empty
# prompt the composer's Retry button sends. Bindings are editable in
# Settings -> Shortcuts ("Retry the failed request").
# Remove this block (or run uninstall.sh) to drop the key.
- insert:
    - id: $ROW
      name: $NAME
# <<< dsh-f5-retry ───────────────────────────────────────────────────────────
YAML
    printf 'patch  %s\n' "$PATCH"
  fi
fi

# Fail here rather than at boot: a patch list must be one YAML document.
if [ "$DRY_RUN" = 0 ] && command -v python3 >/dev/null 2>&1 && python3 -c 'import yaml' 2>/dev/null; then
  python3 - "$PATCH" <<'PY' || exit 1
import sys
import yaml

yaml.SafeLoader.add_constructor('tag:yaml.org,2002:js', lambda loader, node: None)
with open(sys.argv[1], encoding='utf-8') as handle:
    rows = yaml.safe_load(handle)
if rows is None:
    rows = []
if not isinstance(rows, list):
    raise SystemExit('install.sh: %s is not a YAML list' % sys.argv[1])
PY
fi

# Composition check where the CLI can read the profile. An application-managed
# profile refuses this from the CLI; its row is still read when the app boots.
if [ "$DRY_RUN" = 0 ] && command -v dsh >/dev/null 2>&1; then
  if dump="$(dsh --profile "$PROFILE" --dump-config 2>&1)"; then
    if printf '%s' "$dump" | grep -q "name: $NAME"; then
      printf 'verify composition for profile "%s"\n' "$PROFILE"
    else
      printf 'install.sh: the row is in the patch but did not compose; run\n' >&2
      printf '  dsh --profile %s --dump-config\n' "$PROFILE" >&2
      exit 1
    fi
  else
    printf 'skipped composition check (profile "%s" is application-managed)\n' "$PROFILE"
  fi
fi

printf '\nRestart the "%s" profile, then press F5 in a conversation.\n' "$PROFILE"
