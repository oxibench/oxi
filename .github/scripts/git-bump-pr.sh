#!/bin/sh
# Commit the working tree of a checkout and open a pull request.
# Usage: git-bump-pr.sh <dir> <repo> <branch> <title> <body-file>
# GH_TOKEN must be able to push to <repo> and open a pull request.
# The committer identity is local to that checkout.
#
# External names. Change them here.
COMMIT_NAME="oxibench-release"
COMMIT_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"

set -eu

dir=${1:?directory}
repo=${2:?repository}
branch=${3:?branch}
title=${4:?title}
body=${5:?body file}

git -C "$dir" config user.name "$COMMIT_NAME"
git -C "$dir" config user.email "$COMMIT_EMAIL"
git -C "$dir" checkout -B "$branch"
git -C "$dir" add -A
if git -C "$dir" diff --cached --quiet; then
  echo "no changes to commit"
  exit 0
fi
git -C "$dir" commit -m "$title"
git -C "$dir" push --set-upstream origin "$branch"

base=$(git -C "$dir" symbolic-ref --short refs/remotes/origin/HEAD)
base=${base#origin/}
if gh pr create --repo "$repo" --head "$branch" --base "$base" --title "$title" --body-file "$body"; then
  exit 0
fi
gh pr view --repo "$repo" "$branch" --json url --jq .url
