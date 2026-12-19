#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
if [ ! -d apps ]; then cd ..; fi

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
  echo '用法：./install-review.sh [codex] [claude] [antigravity]，默认安装所有已检测到的入口。'
  exit 0
fi
command -v git >/dev/null || { echo '请先安装 Git。' >&2; exit 1; }
if [ "$#" -eq 0 ]; then
  if command -v codex >/dev/null; then set -- "$@" codex; fi
  if command -v claude >/dev/null; then set -- "$@" claude; fi
  if command -v agy >/dev/null; then set -- "$@" antigravity; fi
fi
if [ "$#" -eq 0 ]; then
  echo '没有检测到 AI 命令行客户端。请先安装并登录 codex、claude 或 agy。' >&2
  exit 1
fi
for host in "$@"; do
  case "$host" in
    codex|claude) bin=$host ;;
    antigravity) bin=agy ;;
    *) echo "未知入口 $host，可选 codex、claude、antigravity。" >&2; exit 1 ;;
  esac
  command -v "$bin" >/dev/null || { echo "未找到 $bin，请检查 PATH。" >&2; exit 1; }
done

app="$HOME/.local/share/yakumo-review"
mkdir -p "$app/apps" "$app/packages" "$app/bin" "$HOME/.local/bin"
cp -R --remove-destination apps/node apps/desktop "$app/apps/"
cp -R --remove-destination packages/protocol packages/coordination-core "$app/packages/"
cp package.json "$app/"
node=$(command -v node || true)
if [ -x .tools/bin/node ]; then
  install -m 755 .tools/bin/node "$app/node"
  node="$app/node"
fi
test -x "$node"
"$node" -e 'if (process.platform!=="linux" || process.arch!=="x64" || process.versions.node.split(".")[0]!=="24") throw Error("需要 Linux x64 和 Node.js 24")'

# Host installers expect collab. Keep the local review runtime separate from a paired desktop assistant.
cat > "$app/bin/collab" <<'LAUNCHER'
#!/usr/bin/env bash
paired="$HOME/.local/share/collab/.data"
if [ -f "$paired/node/config.json" ]; then
  export COLLAB_NODE_DIR="$paired/node"
  export NODE_EXTRA_CA_CERTS="$paired/cert.pem"
else
  export COLLAB_NODE_DIR="$HOME/.local/share/yakumo-review/.data/node"
fi
LAUNCHER
printf 'export PATH=%q:"$PATH"\nexec %q %q "$@"\n' \
  "$(dirname "$node")" "$node" "$app/apps/desktop/cli.ts" >> "$app/bin/collab"
chmod 755 "$app/bin/collab"
export PATH="$app/bin:$PATH"
for host in "$@"; do
  if [ "$host" = codex ]; then
    cli="$HOME/.local/bin/yakumo-review"
    printf '#!/usr/bin/env bash\nexec %q review-mcp\n' "$app/bin/collab" > "$cli"
    chmod 755 "$cli"
    if ! codex mcp get yakumo --json >/dev/null 2>&1; then
      codex mcp add yakumo -- "$cli"
    fi
    skills="${CODEX_HOME:-$HOME/.codex}/skills"
    mkdir -p "$skills"
    cp -R --remove-destination skills/yakumo "$skills/"
    printf '%s\n' 'Codex 已安装。新会话输入「$yakumo 联审当前改动」。'
  else
    "integrations/$host/install.sh"
  fi
done
printf '%s\n' '单机联审安装完成。也可在新的 Git 项目会话里说「让 Yakumo 联审当前改动」。'
