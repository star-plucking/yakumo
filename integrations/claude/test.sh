#!/usr/bin/env bash
# 隔离测试：临时主目录内检查安装器和 yakumo MCP 工具，不触碰真实配置，不启动评审模型。
# 用法：integrations/claude/test.sh
# PATH 中的 claude 若是依赖 $HOME 的启动脚本，用 CLAUDE_BIN 指向真实可执行文件。
set -eu
here=$(cd "$(dirname "$0")" && pwd)
claude_bin=${CLAUDE_BIN:-$(readlink -f "$(command -v claude)")}
collab_bin=$(command -v collab)
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
mkdir -p "$t/bin" "$t/home"
ln -s "$claude_bin" "$t/bin/claude"
ln -s "$collab_bin" "$t/bin/collab"
run() { (cd / && env -i HOME="$t/home" PATH="$t/bin:/usr/bin:/bin" "$@"); }
fail() { echo "失败：$*" >&2; exit 1; }
config="$t/home/.claude.json"

run claude mcp add -s user other -- echo keep >/dev/null
run "$here/install.sh" >/dev/null
run "$here/install.sh" | grep -q 保留原配置 || fail '重复安装未保留已有服务'
cmp -s "$here/skills/yakumo/SKILL.md" "$t/home/.claude/skills/yakumo/SKILL.md" || fail 'Skill 未安装'
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).mcpServers
if (s.other?.command !== "echo") throw Error("其它服务被改动")
if (s.yakumo?.command !== process.argv[2] || s.yakumo.args.join(" ") !== "review-mcp") throw Error("yakumo 注册不正确")
' "$config" "$t/bin/collab" || fail '配置检查'
echo '通过 安装、重复安装、保留其它服务'

# 已有的 yakumo 自定义配置保持不变
run claude mcp remove -s user yakumo >/dev/null
run claude mcp add -s user yakumo -- /opt/custom review-mcp >/dev/null
run "$here/install.sh" >/dev/null
grep -q /opt/custom "$config" || fail '覆盖了已有 yakumo 配置'
echo '通过 保留已有 yakumo 配置'

# CLAUDE_CONFIG_DIR 下的技能目录
mkdir -p "$t/alt"
run env CLAUDE_CONFIG_DIR="$t/alt" "$here/install.sh" >/dev/null
test -f "$t/alt/skills/yakumo/SKILL.md" || fail 'CLAUDE_CONFIG_DIR 未生效'
echo '通过 CLAUDE_CONFIG_DIR'

# Skill 元数据
head -1 "$here/skills/yakumo/SKILL.md" | grep -qx -- --- || fail 'Skill 缺少 frontmatter'
grep -q '^name: yakumo$' "$here/skills/yakumo/SKILL.md" || fail 'Skill 名称'
for tool in review_preview review_start review_status review_retry; do
  grep -q "$tool" "$here/skills/yakumo/SKILL.md" || fail "Skill 未引用 $tool"
done
echo '通过 Skill 元数据'

# MCP 冒烟：临时仓库，预览默认 claude+codex，start 后旧快照拒绝启动
repo="$t/repo"
git init -q "$repo"
printf 'a\n' > "$repo/a.txt"
git -C "$repo" add a.txt
git -C "$repo" -c user.name=t -c user.email=t@t commit -qm init
printf 'b\n' > "$repo/a.txt"
node - "$t/bin/collab" "$repo" "$t/reviews" <<'JS'
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const [collab, repo, dir] = process.argv.slice(2)
const p = spawn(collab, ['review-mcp'], { env: { ...process.env, COLLAB_REVIEW_DIR: dir } })
const waits = new Map()
createInterface({ input: p.stdout }).on('line', (l) => {
  const m = JSON.parse(l)
  waits.get(m.id)?.(m)
})
let n = 0
const rpc = (method, params) =>
  new Promise((ok) => {
    const id = ++n
    waits.set(id, ok)
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
const call = async (name, args) => {
  const r = (await rpc('tools/call', { name, arguments: args })).result
  return { error: r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) }
}
;(async () => {
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } })
  const names = (await rpc('tools/list', {})).result.tools.map((t) => t.name).sort().join()
  if (names !== 'review_preview,review_retry,review_start,review_status') throw Error('工具列表 ' + names)
  const preview = await call('review_preview', {
    path: repo,
    goal: '检查 a.txt 改动是否引入回归',
    criteria: '指出位置和证据',
    agents: ['claude', 'codex'],
  })
  if (preview.data.question) {
    console.log('提示 核心返回澄清问题：' + preview.data.question)
  } else {
    const v = preview.data
    if (preview.error || v.agents.join() !== 'claude,codex' || v.paths.join() !== 'a.txt')
      throw Error('预览 ' + JSON.stringify(preview))
    const status = await call('review_status', { id: v.id })
    if (status.data.state !== 'preview' || status.data.stale) throw Error('状态 ' + JSON.stringify(status))
    require('node:fs').writeFileSync(repo + '/a.txt', 'c\n')
    const stale = await call('review_status', { id: v.id })
    if (!stale.data.stale) throw Error('未识别旧快照')
    const start = await call('review_start', { id: v.id })
    if (!start.error || !/重新预览/.test(start.data)) throw Error('旧快照仍可启动 ' + JSON.stringify(start))
    const retry = await call('review_retry', { id: v.id })
    if (!retry.error) throw Error('预览状态不应允许重试')
  }
  console.log('通过 MCP 四个工具、默认评审组合、旧快照提醒')
  p.kill()
})().catch((e) => {
  console.error('失败：' + e.message)
  p.kill()
  process.exit(1)
})
JS
grep -q "$HOME" "$here/install.sh" "$here/skills/yakumo/SKILL.md" "$here/README.md" && fail '含个人路径'
echo '全部通过'
