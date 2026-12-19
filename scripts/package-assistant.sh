#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
stage=$(mktemp -d)
pkg="$stage/collab-linux-x64"
mkdir -p "$pkg"/{apps/web/public,packages,skills,integrations,.data,.tools/bin,scripts} .data/releases
cp -r skills/yakumo "$pkg/skills/"
cp -r integrations/antigravity integrations/claude "$pkg/integrations/"
cp -r apps/node apps/desktop "$pkg/apps/"
cp -r packages/protocol packages/coordination-core "$pkg/packages/"
cp package.json "$pkg/"
cp scripts/install-review.sh "$pkg/"
cp scripts/install-{desktop,services}.sh "$pkg/scripts/"
cp apps/web/public/icon.svg "$pkg/apps/web/public/"
binary=$(realpath "$(command -v node)")
cp "$binary" "$pkg/.tools/bin/node"
cp "$(dirname "$binary")/../LICENSE" "$pkg/NODE-LICENSE"
cp .data/tls/cert.pem "$pkg/.data/cert.pem"
cat > "$pkg/install.sh" <<'INSTALL'
#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
target="$HOME/.local/share/collab"
mkdir -p "$target"
cp -R --remove-destination . "$target/"
export PATH="$target/.tools/bin:$PATH"
node -e 'const brand = require("./packages/protocol/brand.json"); console.log(brand.name + " · " + brand.slogan)'
"$target/scripts/install-desktop.sh"
if test ! -e "$target/.data/node/config.json"; then
  "$HOME/.local/bin/collab" connect "${1:?请提供 Hub 的 HTTPS 地址}"
else
  systemctl --user restart collab-node.service
fi
INSTALL
chmod 755 "$pkg/install.sh"
tar -C "$stage" -czf .data/releases/collab-linux-x64.tar.gz collab-linux-x64
rm -r -- "$stage"
