#!/usr/bin/env bash
set -eu
dir=$1
mkdir "$dir"
cp tests/fixtures/csv-export/* "$dir/"
cd "$dir"
git init -qb main
git add .
export GIT_AUTHOR_DATE=2026-12-14T00:00:00Z GIT_COMMITTER_DATE=2026-12-14T00:00:00Z
git -c user.name=Collab -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -qm 'CSV baseline'
git rev-parse HEAD
