#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
install_sh="$script_dir/install.sh"
skill_src="$script_dir/skills/yakumo/SKILL.md"
readme_md="$script_dir/README.md"

tmp_root="$(mktemp -d "${TMPDIR:-/tmp}/yakumo-agy-test.XXXXXX")"
trap 'rm -rf "$tmp_root"' EXIT

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

pass() {
  printf 'PASS: %s\n' "$*"
}

# 1. Static & hygiene checks
bash -n "$install_sh"
bash -n "$script_dir/test.sh"
[ -x "$install_sh" ] || fail "install.sh is not executable"
[ -x "$script_dir/test.sh" ] || fail "test.sh is not executable"
[ -f "$skill_src" ] || fail "missing SKILL.md"
[ -f "$readme_md" ] || fail "missing README.md"

if grep -rnE '(/home/[A-Za-z0-9._-]+|/Users/[A-Za-z0-9._-]+|AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,})' \
  "$install_sh" "$skill_src" "$readme_md"; then
  fail "detected hardcoded personal path or credential pattern"
fi

node - "$skill_src" <<'EOF'
const fs = require('node:fs')
const text = fs.readFileSync(process.argv[2], 'utf8')
const fm = text.match(/^---\n([\s\S]*?)\n---\n/)
if (!fm) throw new Error('SKILL.md missing YAML frontmatter')
if (!/^name:\s*yakumo\s*$/m.test(fm[1])) throw new Error('SKILL.md frontmatter missing name: yakumo')
if (!/^description:\s*\S+/m.test(fm[1])) throw new Error('SKILL.md frontmatter missing description')
for (const token of [
  '/yakumo',
  'review_preview',
  'review_start',
  'review_status',
  'review_retry',
  '["antigravity", "codex"]',
  'stale=true',
  '只读',
  '禁止嵌套调用 Yakumo',
  '读取工作区',
  '严禁擅自重试',
  '绝对不要',
]) {
  if (!text.includes(token)) throw new Error('SKILL.md missing required token: ' + token)
}
EOF
pass "static syntax, hygiene, and SKILL.md contract checks"

agy_bin="$(type -P agy || true)"
[ -n "$agy_bin" ] || fail "agy not found in PATH"
real_collab="$(type -P collab || true)"

# Prepare a fake PATH containing a stub collab and a symlink to real agy
stub_bin="$tmp_root/stub-bin"
mkdir -p "$stub_bin"
ln -s "$agy_bin" "$stub_bin/agy"
cat > "$stub_bin/collab" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod 755 "$stub_bin/collab"

# 2. Fresh install in isolated HOME (running from outside script_dir)
home_fresh="$tmp_root/home-fresh"
mkdir -p "$home_fresh"
(
  cd "$tmp_root"
  HOME="$home_fresh" PATH="$stub_bin:/usr/bin:/bin" "$install_sh" >/dev/null
)
cmp -s "$skill_src" "$home_fresh/.gemini/config/skills/yakumo/SKILL.md" || fail "installed SKILL.md differs from source"
node - "$home_fresh/.gemini/config/mcp_config.json" "$stub_bin/collab" <<'EOF'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
assert.equal(cfg.mcpServers.yakumo.command, process.argv[3])
assert.deepEqual(cfg.mcpServers.yakumo.args, ['review-mcp'])
assert.equal(cfg.mcpServers.yakumo.disabled, false)
EOF
HOME="$home_fresh" "$agy_bin" mcp list | awk 'NR > 1 && $1 == "yakumo" && $2 == "stdio" && $3 == "enabled" { ok = 1 } END { exit !ok }' \
  || fail "agy mcp list did not show enabled yakumo server"
pass "fresh isolated install and agy mcp list discovery"

# 3. Install when mcp_config.json already exists as 0-byte file
home_empty="$tmp_root/home-empty"
mkdir -p "$home_empty/.gemini/config"
: > "$home_empty/.gemini/config/mcp_config.json"
HOME="$home_empty" PATH="$stub_bin:/usr/bin:/bin" "$install_sh" >/dev/null
node - "$home_empty/.gemini/config/mcp_config.json" "$stub_bin/collab" <<'EOF'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
assert.equal(cfg.mcpServers.yakumo.command, process.argv[3])
assert.deepEqual(cfg.mcpServers.yakumo.args, ['review-mcp'])
EOF
pass "install on 0-byte mcp_config.json"

# 4. Preserve existing configs, other skills, other MCP servers, and idempotent re-install
home_keep="$tmp_root/home-keep"
mkdir -p "$home_keep/.gemini/config/skills/other-skill"
printf 'keep-other-skill\n' > "$home_keep/.gemini/config/skills/other-skill/SKILL.md"
printf '{"theme":"dark","plugins":{"foo":{"enabled":true}}}\n' > "$home_keep/.gemini/config/config.json"
cat > "$home_keep/.gemini/config/mcp_config.json" <<'EOF'
{
  "customFlag": true,
  "mcpServers": {
    "other-svc": {
      "command": "/bin/echo",
      "args": ["keep-me"],
      "env": { "SAMPLE_KEY": "sample" },
      "disabled": false
    },
    "yakumo-extra": {
      "command": "/bin/echo",
      "args": ["prefix-collision-check"],
      "disabled": false
    }
  }
}
EOF
HOME="$home_keep" PATH="$stub_bin:/usr/bin:/bin" "$install_sh" >/dev/null
HOME="$home_keep" PATH="$stub_bin:/usr/bin:/bin" "$install_sh" >/dev/null

node - "$home_keep/.gemini/config/mcp_config.json" "$stub_bin/collab" <<'EOF'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
assert.equal(cfg.customFlag, true)
assert.equal(cfg.mcpServers['other-svc'].command, '/bin/echo')
assert.deepEqual(cfg.mcpServers['other-svc'].args, ['keep-me'])
assert.deepEqual(cfg.mcpServers['other-svc'].env, { SAMPLE_KEY: 'sample' })
assert.equal(cfg.mcpServers['yakumo-extra'].command, '/bin/echo')
assert.equal(cfg.mcpServers.yakumo.command, process.argv[3])
assert.deepEqual(cfg.mcpServers.yakumo.args, ['review-mcp'])
EOF
[ "$(cat "$home_keep/.gemini/config/skills/other-skill/SKILL.md")" = "keep-other-skill" ] || fail "other skill modified"
[ "$(cat "$home_keep/.gemini/config/config.json")" = '{"theme":"dark","plugins":{"foo":{"enabled":true}}}' ] || fail "config.json modified"

# Preserve a pre-existing custom/disabled yakumo MCP config on reinstall
cat > "$home_keep/.gemini/config/mcp_config.json" <<'EOF'
{
  "mcpServers": {
    "other-svc": { "command": "/bin/echo", "args": ["ok"], "disabled": false },
    "yakumo": { "command": "/custom/yakumo-bin", "args": ["review-mcp", "--custom"], "disabled": true }
  }
}
EOF
HOME="$home_keep" PATH="$stub_bin:/usr/bin:/bin" "$install_sh" >/dev/null
node - "$home_keep/.gemini/config/mcp_config.json" <<'EOF'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
assert.equal(cfg.mcpServers.yakumo.command, '/custom/yakumo-bin')
assert.deepEqual(cfg.mcpServers.yakumo.args, ['review-mcp', '--custom'])
assert.equal(cfg.mcpServers.yakumo.disabled, true)
assert.equal(cfg.mcpServers['other-svc'].command, '/bin/echo')
EOF
pass "idempotent reinstall and preservation of existing configs & services"

# 5. Failure safety (missing collab, missing agy, corrupted mcp_config.json)
home_err="$tmp_root/home-err"
mkdir -p "$home_err/.gemini/config"
no_collab_bin="$tmp_root/no-collab-bin"
mkdir -p "$no_collab_bin"
ln -s "$agy_bin" "$no_collab_bin/agy"
if HOME="$home_err" PATH="$no_collab_bin:/usr/bin:/bin" "$install_sh" >/dev/null 2>&1; then
  fail "expected failure when collab is missing"
fi
[ ! -e "$home_err/.gemini/config/skills/yakumo/SKILL.md" ] || fail "SKILL.md written despite missing collab"

no_agy_bin="$tmp_root/no-agy-bin"
mkdir -p "$no_agy_bin"
cp "$stub_bin/collab" "$no_agy_bin/collab"
if HOME="$home_err" PATH="$no_agy_bin:/usr/bin:/bin" "$install_sh" >/dev/null 2>&1; then
  fail "expected failure when agy is missing"
fi

printf '{corrupted json' > "$home_err/.gemini/config/mcp_config.json"
if HOME="$home_err" PATH="$stub_bin:/usr/bin:/bin" "$install_sh" >/dev/null 2>&1; then
  fail "expected failure on corrupted mcp_config.json"
fi
[ "$(cat "$home_err/.gemini/config/mcp_config.json")" = "{corrupted json" ] || fail "corrupted mcp_config.json was modified"
[ ! -e "$home_err/.gemini/config/skills/yakumo/SKILL.md" ] || fail "SKILL.md written despite corrupted mcp_config.json"
pass "fail-safe behavior on missing binaries and malformed JSON"

# 6. End-to-end MCP protocol verification with real `collab review-mcp` (no model calls)
if [ -n "$real_collab" ] && [ -x "$real_collab" ]; then
  home_mcp="$tmp_root/home-mcp"
  repo_dir="$tmp_root/sample-repo"
  reviews_dir="$tmp_root/reviews"
  mkdir -p "$home_mcp" "$repo_dir" "$reviews_dir"

  HOME="$home_mcp" "$install_sh" >/dev/null

  git -C "$repo_dir" init -q
  printf 'export function positive(n) { return n > 0 }\n' > "$repo_dir/quantity.js"
  git -C "$repo_dir" add quantity.js
  git -C "$repo_dir" -c user.name=test -c user.email=test@example.invalid commit -qm "base"
  printf 'export function positive(n) { return n >= 0 }\n' > "$repo_dir/quantity.js"

  node - "$home_mcp/.gemini/config/mcp_config.json" "$repo_dir" "$reviews_dir" <<'EOF'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const readline = require('node:readline')

const [cfgPath, repoDir, reviewsDir] = process.argv.slice(2)
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
const srv = cfg.mcpServers.yakumo
assert.ok(srv && srv.command && Array.isArray(srv.args))

const child = spawn(srv.command, srv.args, {
  env: { ...process.env, COLLAB_REVIEW_DIR: reviewsDir },
  stdio: ['pipe', 'pipe', 'pipe'],
})

let stderr = ''
child.stderr.on('data', (d) => { stderr += d.toString() })

const rl = readline.createInterface({ input: child.stdout })
const pending = new Map()
let seq = 1
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const resolve = pending.get(msg.id)
  if (resolve) {
    pending.delete(msg.id)
    resolve(msg)
  }
})

function rpc(method, params) {
  const id = seq++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP timeout on ' + method + ': ' + stderr)), 15000)
    pending.set(id, (msg) => {
      clearTimeout(timer)
      resolve(msg)
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}

async function run() {
  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
  assert.ok(init.result && init.result.capabilities && init.result.capabilities.tools)

  const list = await rpc('tools/list', {})
  const names = list.result.tools.map((t) => t.name).sort()
  assert.deepEqual(names, ['review_preview', 'review_retry', 'review_start', 'review_status'])
  const previewTool = list.result.tools.find((t) => t.name === 'review_preview')
  const agentEnum = previewTool.inputSchema.properties.agents.items.enum
  assert.ok(agentEnum.includes('antigravity') && agentEnum.includes('codex'))

  // Ambiguous goal triggers clarification question
  const vague = await rpc('tools/call', {
    name: 'review_preview',
    arguments: { path: repoDir, goal: '优化一下代码', agents: ['antigravity', 'codex'] },
  })
  assert.ok(!vague.result.isError)
  const vagueData = JSON.parse(vague.result.content[0].text)
  assert.ok(vagueData.question && vagueData.question.text)

  // Conflicting permission triggers clarification question
  const conflict = await rpc('tools/call', {
    name: 'review_preview',
    arguments: { path: repoDir, goal: '只读审查并直接修改', agents: ['antigravity', 'codex'] },
  })
  assert.ok(!conflict.result.isError)
  const conflictData = JSON.parse(conflict.result.content[0].text)
  assert.ok(conflictData.question && conflictData.question.text)

  // Clear goal previews with default Antigravity + Codex pair (no model launched)
  const preview = await rpc('tools/call', {
    name: 'review_preview',
    arguments: {
      path: repoDir,
      goal: '检查 positive 函数边界条件变更是否引入回归，仅只读分析',
      criteria: '确认 n=0 的行为并给出位置与证据',
      agents: ['antigravity', 'codex'],
    },
  })
  assert.ok(!preview.result.isError, preview.result.content?.[0]?.text)
  const previewData = JSON.parse(preview.result.content[0].text)
  assert.match(previewData.id, /^[\da-f-]{36}$/)
  assert.deepEqual(previewData.paths, ['quantity.js'])
  assert.deepEqual(previewData.agents, ['antigravity', 'codex'])

  // Status check before changes -> preview, not stale
  const statusFresh = await rpc('tools/call', {
    name: 'review_status',
    arguments: { id: previewData.id },
  })
  const freshData = JSON.parse(statusFresh.result.content[0].text)
  assert.equal(freshData.state, 'preview')
  assert.equal(freshData.stale, false)

  // Calling review_retry on a non-failed preview rejects safely without launching models
  const retryEarly = await rpc('tools/call', {
    name: 'review_retry',
    arguments: { id: previewData.id },
  })
  assert.equal(retryEarly.result.isError, true)
  assert.match(retryEarly.result.content[0].text, /当前状态不能启动或重复派工/)

  // Explicit paths selection supports including untracked new files
  fs.writeFileSync(repoDir + '/new-file.js', 'export const limit = 10\n')
  const withNewFile = await rpc('tools/call', {
    name: 'review_preview',
    arguments: {
      path: repoDir,
      goal: '检查 quantity.js 与新增 new-file.js 的变更，仅只读分析',
      criteria: '确认新增常量与原有函数边界一致',
      paths: ['quantity.js', 'new-file.js'],
      agents: ['codex', 'claude'],
    },
  })
  assert.ok(!withNewFile.result.isError, withNewFile.result.content?.[0]?.text)
  const withNewData = JSON.parse(withNewFile.result.content[0].text)
  assert.deepEqual(withNewData.paths, ['quantity.js', 'new-file.js'])
  assert.deepEqual(withNewData.agents, ['codex', 'claude'])

  // Modify working tree -> stale snapshot detection & start guard (no model launched)
  fs.writeFileSync(repoDir + '/quantity.js', 'export function positive(n) { return n > 1 }\n')
  const statusStale = await rpc('tools/call', {
    name: 'review_status',
    arguments: { id: previewData.id },
  })
  const staleData = JSON.parse(statusStale.result.content[0].text)
  assert.equal(staleData.stale, true)

  const startStale = await rpc('tools/call', {
    name: 'review_start',
    arguments: { id: previewData.id },
  })
  assert.equal(startStale.result.isError, true)
  assert.match(startStale.result.content[0].text, /提交或改动已变化，请重新预览/)

  child.stdin.end()
  await new Promise((resolve) => child.once('exit', resolve))
}

run().catch((err) => {
  child.kill()
  console.error(err)
  process.exit(1)
})
EOF
  pass "real collab review-mcp stdio handshake, 4 tools, clarify, preview (antigravity+codex), and stale detection"
else
  printf 'SKIP: real collab binary not found in PATH; skipped live MCP stdio check\n'
fi

printf 'ALL CHECKS PASSED\n'
