#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node -e 'if (process.platform !== "linux" || process.arch !== "x64" || process.versions.node.split(".")[0] !== "24") throw Error("请在 Linux x64 使用 Node.js 24 打包")'
version=$(node -p 'require("./package.json").version')
mkdir -p dist
stage=$(mktemp -d "$PWD/dist/.yakumo-XXXXXXXX")
trap 'rm -r -- "$stage"' EXIT
pkg="$stage/yakumo-review"
mkdir -p "$pkg"/{.tools/bin,scripts}

# Copy only runtime sources, adapters and tester instructions. No Hub data or local CLI wrappers.
cp --parents package.json apps/desktop/{cli.ts,review.ts,tray.py} apps/web/public/icon.svg \
  apps/node/package.json apps/node/src/{*.ts,moderator.yml} \
  packages/protocol/{*.ts,package.json,brand.json} packages/coordination-core/*.ts \
  skills/yakumo/{SKILL.md,agents/openai.yaml} \
  integrations/{claude,antigravity}/{install.sh,skills/yakumo/SKILL.md} \
  scripts/install-{desktop,services}.sh "$pkg/"
cp scripts/install-review.sh "$pkg/"
cp scripts/install-review.sh "$pkg/install.sh"
cp scripts/test-bundle/{README.md,反馈模板.md,demo.sh,install-team.sh} "$pkg/"
binary=$(realpath "$(command -v node)")
install -m 755 "$binary" "$pkg/.tools/bin/node"
cp "$(dirname "$binary")/../LICENSE" "$pkg/NODE-LICENSE"

cd dist
archive="yakumo-v$version-linux-x64.tar.gz"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode='u+rwX,go+rX,go-w' \
  -C "$stage" -czf "$stage/$archive" yakumo-review
mv "$stage/$archive" "$archive"
cp "$archive" yakumo-review-linux-x64.tar.gz
sha256sum "$archive" | tee "$archive.sha256"
