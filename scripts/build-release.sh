#!/bin/bash
# Builds battstat-<version>.zip and its release notes. Used by .github/workflows/release.yml.
# Usage: bash scripts/build-release.sh <output folder>
set -euo pipefail

OUT="${1:?Usage: build-release.sh <output folder>}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "ERROR: $*" >&2; exit 1; }

V="$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' package.json)"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "No valid version in package.json"
grep -qF "**Current version: ${V}**" README.md || fail "README.md does not say version ${V}"
grep -qxF "### ${V}" README.md || fail "README.md has no changelog entry for ${V}"
! git rev-parse -q --verify "refs/tags/v${V}" >/dev/null || fail "v${V} is already released. Bump the version first."

# Changelog entries since the last release (the newest 5 if there is none)
LAST="$(git tag --list 'v*' --sort=-v:refname | sed -n '1s/^v//p')"
CHANGES="$(awk -v from="### ${V}" -v last="### ${LAST:-none}" '
  $0 == last { exit }
  $0 == from { on = 1 }
  on && /^### / && ++n > 5 && last == "### none" { exit }
  on && /^(## |---)/ { exit }
  on' README.md)"

cat > "${OUT}/notes.md" <<EOF
**New install:** download \`battstat-${V}.zip\` below, then:

\`\`\`bash
unzip battstat-${V}.zip -d ~
cd ~/battstat
sudo bash install.sh
\`\`\`

**Upgrade from git:** \`cd ~/battstat && git pull && sudo bash upgrade.sh\`

## Changes

${CHANGES}
EOF

git archive --format=zip --prefix=battstat/ -o "${OUT}/battstat-${V}.zip" HEAD
echo "$V" > "${OUT}/version"
echo "Built battstat-${V}.zip"
