#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
用法: integrations/antigravity/install.sh [-h|--help]

为 Antigravity 安装 Yakumo 原生联合评审入口：
  1. 复用 PATH 中现有的 collab review-mcp，通过 agy mcp 注册用户级 yakumo 服务
     （保留其它服务、原有配置以及已存在的 yakumo 配置）
  2. 将原生 Skill 安装到 ~/.gemini/config/skills/yakumo/SKILL.md
EOF
}

if [ "$#" -gt 0 ]; then
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf '错误：不支持的参数：%s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
fi

if [ -z "${HOME:-}" ]; then
  printf '%s\n' '错误：未设置 HOME 环境变量。' >&2
  exit 1
fi

script_dir="$(cd "$(dirname "$0")" && pwd)"
skill_src="$script_dir/skills/yakumo/SKILL.md"
if [ ! -r "$skill_src" ]; then
  printf '错误：找不到 Skill 源文件：%s\n' "$skill_src" >&2
  exit 1
fi

agy_bin="$(type -P agy || true)"
if [ -z "$agy_bin" ] || [ ! -x "$agy_bin" ]; then
  printf '%s\n' '错误：未在 PATH 中找到可执行的 agy 命令，请先安装 Antigravity CLI。' >&2
  exit 1
fi

collab_bin="$(type -P collab || true)"
if [ -z "$collab_bin" ] || [ ! -x "$collab_bin" ]; then
  printf '%s\n' '错误：未在 PATH 中找到可执行的 collab 命令，请先安装 Yakumo/collab 入口后再重试。' >&2
  exit 1
fi

# Inspect existing user-level MCP servers first so malformed config aborts safely without mutation.
mcp_list="$("$agy_bin" mcp list)"

if printf '%s\n' "$mcp_list" | awk 'NR > 1 && $1 == "yakumo" { found = 1 } END { exit !found }'; then
  mcp_note="已检测到用户级 yakumo MCP 服务，保留原配置。"
else
  "$agy_bin" mcp add yakumo -- "$collab_bin" review-mcp >/dev/null
  mcp_note="已注册用户级 yakumo MCP 服务：$collab_bin review-mcp"
fi

skill_dir="$HOME/.gemini/config/skills/yakumo"
skill_dst="$skill_dir/SKILL.md"
mkdir -p "$skill_dir"
tmp_skill="$(mktemp "$skill_dir/.SKILL.md.tmp.XXXXXX")"
trap 'rm -f "$tmp_skill"' EXIT
cp "$skill_src" "$tmp_skill"
chmod 644 "$tmp_skill"
mv -f "$tmp_skill" "$skill_dst"
trap - EXIT

printf '%s\n' '已安装 Antigravity 的 Yakumo 原生联合评审入口。'
printf '  Skill : %s\n' "$skill_dst"
printf '  MCP   : %s\n' "$mcp_note"
printf '%s\n' '核对方式：运行 `agy mcp list` 确认 yakumo 为 enabled。'
printf '%s\n' '触发方式：打开新的 Antigravity 会话，输入 `/yakumo 联审当前改动` 或直接说「让 Yakumo 联审当前改动」。'
