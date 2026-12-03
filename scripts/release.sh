#!/usr/bin/env bash
# Usage:
#   scripts/release.sh prepare X.Y.Z <entry-file>   in the card worktree: bump, openapi, CHANGELOG, gate, commit
#   scripts/release.sh ship X.Y.Z <branch>          merge into developer, release PR, tag, GitHub release
# `ship` merges the PR once CI is green, tags `vX.Y.Z` on main, fast-forwards developer to main and
# removes the card worktree and branch. Prints one line per step.
set -euo pipefail

usage="usage: scripts/release.sh prepare X.Y.Z <entry-file> | ship X.Y.Z <branch>"
command=${1:?$usage}
version=${2:?$usage}
target=${3:?$usage}
step() { printf '%s\n' "$*"; }

[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { step "error: '$version' is not X.Y.Z"; exit 1; }

prepare() {
  [ -s "$1" ] || { step "error: entry file '$1' is empty or missing"; exit 1; }
  local entry
  entry=$(realpath "$1")
  cd "$(git rev-parse --show-toplevel)"
  grep -q "^## $version\$" CHANGELOG.md && { step "error: CHANGELOG.md already has '## $version'"; exit 1; }
  [ "$(sed -n 1p CHANGELOG.md)" = "# Changelog" ] || { step "error: CHANGELOG.md does not start with '# Changelog'"; exit 1; }

  npm pkg set version="$version"
  pnpm openapi > /dev/null 2>&1 || { step "error: pnpm openapi failed"; exit 1; }
  { printf '# Changelog\n\n## %s\n\n' "$version"; cat "$entry"; printf '\n'; tail -n +3 CHANGELOG.md; } > CHANGELOG.md.new
  mv CHANGELOG.md.new CHANGELOG.md
  step "version $version, contract regenerated, CHANGELOG entry added"

  local log
  log=$(mktemp)
  for task in format:check lint typecheck test:coverage; do
    pnpm "$task" > "$log" 2>&1 || { step "error: pnpm $task failed"; grep -m5 -E "FAIL|Error|error" "$log"; exit 1; }
  done
  step "gate green: $(grep -m1 -E "Tests +[0-9]" "$log" | tr -s ' ')"

  local card
  card=$(git rev-parse --abbrev-ref HEAD | grep -oE 'SOL-[0-9]+' || true)
  git add package.json CHANGELOG.md contract/openapi.json
  git commit -q -m "chore${card:+($card)}: release $version"
  step "committed $(git log --oneline -1)"
}

ship() {
  local branch=$1
  local main worktree pr sha notes
  main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
  cd "$main"
  [ "$(git rev-parse --abbrev-ref HEAD)" = developer ] || { step "error: $main is not on developer"; exit 1; }
  git rev-parse -q --verify "refs/tags/v$version" > /dev/null && { step "error: tag v$version exists"; exit 1; }
  git pull -q --ff-only
  git merge -q --no-ff "$branch" -m "Merge branch '$branch' into developer"
  grep -q "^## $version\$" CHANGELOG.md || { step "error: CHANGELOG.md has no '## $version' section"; exit 1; }
  git push -q origin developer
  step "merged $branch into developer"

  notes=$(awk -v heading="## $version" '$0 == heading { on = 1; next } on && /^## / { exit } on' CHANGELOG.md)
  pr=$(gh pr create --base main --head developer --title "Release $version" --body "$notes" | tail -1)
  step "release PR $pr"

  sleep 20
  if ! gh pr checks "$pr" --watch --interval 30 > /dev/null 2>&1; then
    step "error: CI failed on $pr"
    gh pr checks "$pr" | awk '$2 != "pass" { print "  " $1, $2 }'
    exit 1
  fi
  gh pr merge "$pr" --merge --subject "Release $version" --body "" > /dev/null
  git fetch -q origin
  sha=$(git rev-parse origin/main)
  git tag -a "v$version" "$sha" -m "v$version"
  git push -q origin "v$version"
  gh release create "v$version" --title "v$version" --notes "$notes" > /dev/null
  step "merged and tagged v$version at ${sha:0:7}"

  git merge -q --ff-only origin/main
  git push -q origin developer
  worktree=$(git worktree list --porcelain | awk -v ref="branch refs/heads/$branch" '/^worktree / { path = substr($0, 10) } $0 == ref { print path }')
  [ -n "$worktree" ] && git worktree remove "$worktree"
  git branch -q -D "$branch"
  git push -q origin --delete "$branch" 2> /dev/null || true
  step "released v$version; main=${sha:0:7} developer=$(git rev-parse --short developer)"
}

case $command in
  prepare) prepare "$target" ;;
  ship) ship "$target" ;;
  *) step "$usage"; exit 1 ;;
esac
