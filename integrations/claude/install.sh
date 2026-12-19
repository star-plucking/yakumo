#!/usr/bin/env bash
# 为 Claude Code 安装 Yakumo 联合评审：用户级 Skill 与用户级 yakumo MCP 服务。可重复运行。
set -eu
here=$(cd "$(dirname "$0")" && pwd)
collab=$(command -v collab || true)
if [ -z "$collab" ]; then
  echo '未在 PATH 中找到 collab，请先安装 Yakumo。' >&2
  exit 1
fi
if ! command -v claude >/dev/null; then
  echo '未在 PATH 中找到 claude，请先安装 Claude Code。' >&2
  exit 1
fi
skills="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/yakumo"
mkdir -p "$skills"
cp "$here/skills/yakumo/SKILL.md" "$skills/SKILL.md.tmp"
mv "$skills/SKILL.md.tmp" "$skills/SKILL.md"
# 在根目录查询，避免当前项目的 .mcp.json 或本地范围同名服务干扰判断
if (cd / && claude mcp get yakumo >/dev/null 2>&1); then
  echo '已存在名为 yakumo 的 MCP 服务，保留原配置。'
else
  (cd / && claude mcp add -s user yakumo -- "$collab" review-mcp)
fi
printf '%s\n' '已安装 Yakumo 联合评审。打开新的 Claude Code 会话，输入「/yakumo 联审当前改动」或「让 Yakumo 联审当前改动」。'
