#!/bin/sh
set -eu
cd "$(dirname "$0")"
fail() { echo "$*" >&2; exit 1; }
[ -d .git ] || fail "Updates require a Git clone. For ZIP installs follow the README."
[ "$(git branch --show-current)" = v2 ] || fail "Switch to the v2 branch first."
[ -z "$(git status --porcelain)" ] || fail "Save local changes before updating."
git fetch origin refs/heads/v2
target=$(git rev-parse FETCH_HEAD)
[ "$(git rev-parse HEAD)" != "$target" ] || { echo "Already up to date."; exit 0; }
git merge-base --is-ancestor HEAD "$target" || fail "Update requires a fast-forward."
[ -z "$(git ls-tree --name-only "$target" -- .env data)" ] || fail "Refusing to overwrite instance data."
echo "Current revision: $(git rev-parse HEAD)"
git log --oneline HEAD.."$target"
printf 'Confirm you have an off-server backup and trust this update [y/N] '
read -r answer
case "$answer" in y|Y) ;; *) exit 1 ;; esac
sh stop.sh
git merge --ff-only "$target"
exec sh start.sh
