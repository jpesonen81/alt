#!/usr/bin/env bash
# Print true when a component's deployable code changed between BEFORE_SHA and GITHUB_SHA.
# Markdown-only edits and test-only edits do not count as code changes.
set -euo pipefail

component="${1:-}"
event_name="${EVENT_NAME:-${GITHUB_EVENT_NAME:-push}}"
before="${BEFORE_SHA:-}"
after="${GITHUB_SHA:-HEAD}"

if [[ -z "$component" ]]; then
  echo "usage: changed-code.sh frontend|api|ws-service" >&2
  exit 2
fi

if [[ "$event_name" == "workflow_dispatch" ]]; then
  echo true
  exit 0
fi

if [[ -z "$before" || "$before" == "0000000000000000000000000000000000000000" ]]; then
  echo true
  exit 0
fi

if ! git cat-file -e "${before}^{commit}" 2>/dev/null; then
  echo true
  exit 0
fi

is_ignored_change() {
  local file=$1
  [[ "$file" == *.md ]] && return 0
  [[ "$file" == */test/* || "$file" == */tests/* ]] && return 0
  [[ "$file" == *_test.go || "$file" == *.test.ts || "$file" == *.test.tsx || "$file" == *.test.js || "$file" == *.test.mjs ]] && return 0
  [[ "$file" == api/vitest.config.ts || "$file" == api/scripts/manual-auth-test.mjs ]] && return 0
  return 1
}

changed=false
while IFS= read -r file; do
  [[ -z "$file" ]] && continue
  is_ignored_change "$file" && continue
  case "$component" in
    frontend)
      # Rebuild when UI source changes, or when a frontend build input changes.
      if [[ "$file" == frontend/src/* ]]; then
        changed=true
        break
      fi
      case "$file" in
        frontend/index.html|frontend/vite.config.ts|frontend/tsconfig.json|frontend/package.json|frontend/package-lock.json|frontend/cloudflare.config.ts)
          changed=true
          break
          ;;
      esac
      ;;
    api)
      # API tests import turso/scripts and apply turso/drizzle, so those files
      # must run the API job even when Worker source is unchanged.
      if [[ "$file" == api/* || "$file" == turso/* ]]; then
        changed=true
        break
      fi
      ;;
    ws-service)
      if [[ "$file" == ws-service/* ]]; then
        changed=true
        break
      fi
      ;;
    *)
      echo "unknown component: $component" >&2
      exit 2
      ;;
  esac
done < <(git diff --no-renames --name-only "$before" "$after")

echo "$changed"
