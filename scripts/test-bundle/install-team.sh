#!/usr/bin/env bash
set -eu
if [ "$#" -ne 2 ] || [[ $1 != https://* ]]; then
  echo '用法：./install-team.sh <团队 Hub 的 HTTPS 地址> <管理员提供的公开 PEM 证书文件>' >&2
  exit 1
fi
hub=$1
cert=$(realpath -e "$2")
app="$HOME/.local/share/collab"
socket="$app/.data/node/assistant.sock"
if (( $(printf %s "$socket" | wc -c) > 107 )); then
  echo "桌面助手的本地套接字路径超过 107 字节，请使用主目录较短的账号。单机联审不受影响。" >&2
  exit 1
fi
cd "$(dirname "$0")"
export PATH="$PWD/.tools/bin:$HOME/.local/bin:$PATH"
node -e 'new URL(process.argv[1]); new (require("node:crypto").X509Certificate)(require("fs").readFileSync(process.argv[2]))' "$hub" "$cert"
if [ -f "$app/.data/node/config.json" ]; then
  node -e 'const cfg=require(process.argv[1]); if (new URL(process.argv[2]).origin!==cfg.url) throw Error("已有其他 Hub 绑定，未修改。")' "$app/.data/node/config.json" "$hub"
fi
mkdir -p "$app/.data"
cp -R --remove-destination apps packages scripts .tools package.json NODE-LICENSE "$app/"
node -e 'const {X509Certificate}=require("node:crypto"),fs=require("node:fs"); fs.writeFileSync(process.argv[2],new X509Certificate(fs.readFileSync(process.argv[1])).toString())' "$cert" "$app/.data/cert.pem"
export PATH="$app/.tools/bin:$PATH"
"$app/scripts/install-desktop.sh"
if [ -f "$app/.data/node/config.json" ]; then
  systemctl --user restart collab-node.service
else
  "$HOME/.local/bin/collab" connect "$hub"
fi
