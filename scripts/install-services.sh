#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
dir="$HOME/.config/systemd/user"
mkdir -p "$dir"
node=$(command -v node)
name=$(node -p 'require("./packages/protocol/brand.json").name')
units=(collab-node.service)
after=
case "$1" in
  center)
    test "$(loginctl show-user "$USER" -p Linger --value)" = yes || loginctl enable-linger "$USER"
    cert=$(realpath -e .data/tls/cert.pem)
    units=(collab-hub.service collab-node.service)
    after=collab-hub.service
    cat > "$dir/collab-hub.service" <<UNIT
[Unit]
Description=$name HTTPS Hub
StartLimitIntervalSec=0

[Service]
WorkingDirectory=$PWD
Environment=HOST=${2:?请输入中心机 IP}
Environment=PORT=9443
ExecStart=$node apps/hub/src/main.ts
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=default.target
UNIT
    ;;
  laptop) cert=$(realpath -e .data/cert.pem) ;;
  *) echo 'install-services.sh center <IP> | laptop' >&2; exit 2 ;;
esac
test -f .data/node/config.json
cat > "$dir/collab-node.service" <<UNIT
[Unit]
Description=$name execution node
After=$after
StartLimitIntervalSec=0

[Service]
WorkingDirectory=$PWD
Environment="PATH=$PWD/.tools/bin:$(dirname "$node"):$HOME/.local/bin:$HOME/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"
Environment="NODE_EXTRA_CA_CERTS=$cert"
EnvironmentFile=-$PWD/.data/node/clients.env
ExecStart=$node apps/node/src/main.ts start
KillMode=mixed
TimeoutStopSec=30
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=default.target
UNIT
for unit in "${units[@]}"; do
  systemd-analyze --user verify "$dir/$unit"
  if [[ $(systemctl --user show "$unit" -p UnitFileState --value) == transient ]]; then
    systemctl --user stop "$unit"
  fi
done
systemctl --user daemon-reload
systemctl --user enable "${units[@]}"
systemctl --user restart "${units[@]}"
systemctl --user is-enabled "${units[@]}"
systemctl --user is-active "${units[@]}"
