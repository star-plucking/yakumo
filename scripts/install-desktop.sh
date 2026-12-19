#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
app="$PWD"
bin="$HOME/.local/bin"
data="$HOME/.local/share"
units="$HOME/.config/systemd/user"
mkdir -p "$bin" "$data/applications" "$data/icons/hicolor/scalable/apps" "$units"
node=$(command -v node)
name=$(node -p 'require("./packages/protocol/brand.json").name')
slogan=$(node -p 'require("./packages/protocol/brand.json").slogan')
cert="$app/.data/cert.pem"
if test -f "$app/.data/tls/cert.pem"; then cert="$app/.data/tls/cert.pem"; fi
test -s "$cert"
cat > "$bin/collab" <<UNIT
#!/usr/bin/env bash
export COLLAB_NODE_DIR="$app/.data/node"
export COLLAB_INSTALL_ROOT="$app"
export NODE_EXTRA_CA_CERTS="$cert"
export PATH="$app/.tools/bin:$(dirname "$node"):\$PATH"
exec "$node" "$app/apps/desktop/cli.ts" "\$@"
UNIT
chmod 755 "$bin/collab"
cp "$app/apps/web/public/icon.svg" "$data/icons/hicolor/scalable/apps/$name.svg"
cat > "$data/applications/collab.desktop" <<UNIT
[Desktop Entry]
Name=$name
Comment=$slogan
Exec="$bin/collab" %u
Type=Application
Terminal=false
Icon=$name
MimeType=x-scheme-handler/collab;
Categories=Development;
UNIT
update-desktop-database "$data/applications"
xdg-mime default collab.desktop x-scheme-handler/collab
cat > "$units/collab-tray.service" <<UNIT
[Unit]
Description=$name desktop tray
PartOf=graphical-session.target
After=collab-node.service

[Service]
WorkingDirectory=$app
Environment="COLLAB_NODE_DIR=$app/.data/node"
ExecStart=/usr/bin/python3 "$app/apps/desktop/tray.py"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=graphical-session.target
UNIT
systemd-analyze --user verify "$units/collab-tray.service"
# Keep existing unit overrides and login/startup preferences on an in-place upgrade.
for service in collab-node collab-hub; do
  unit="$units/$service.service"
  if test -f "$unit" && grep -q '^Description=Super Collab ' "$unit"; then
    sed -i "s/^Description=Super Collab /Description=$name /" "$unit"
  fi
done
systemctl --user daemon-reload
systemctl --user enable collab-tray.service
if systemctl --user is-active --quiet graphical-session.target; then
  systemctl --user restart collab-tray.service
fi
