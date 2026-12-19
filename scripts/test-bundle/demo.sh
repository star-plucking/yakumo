#!/usr/bin/env bash
set -eu
dir=$(mktemp -d "$HOME/yakumo-demo-XXXXXXXX")
cd "$dir"
git init -q
printf '%s\n' 'export function isValidBatchSize(n) {' '  return Number.isInteger(n) && n >= 1 && n <= 32' '}' > batch.js
git add batch.js
git -c user.name=Yakumo -c user.email=demo@example.invalid -c commit.gpgSign=false commit -qm 'Accept batch sizes from 1 through 32'
sed -i 's/n <= 32/n < 32/' batch.js
printf '%s\n' "$dir"
