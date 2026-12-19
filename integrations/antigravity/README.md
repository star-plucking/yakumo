# Antigravity 原生 Yakumo 联合评审入口

本目录提供 Antigravity（CLI / App / IDE）的独立原生接入实现，让用户在当前 Antigravity 会话中直接用中文发起本仓库 Git 改动的 Yakumo 联合评审并取回报告，无需额外修改共享源码、服务端或切换网页。

## 入口形态与选择依据

依据本机 `agy --help`、`agy mcp --help`、内置 `agy-customizations` 规范与 Antigravity 文档核实：

- **全局技能发现**：Antigravity 自动扫描 `~/.gemini/config/skills/<name>/SKILL.md`（渐进式披露，按 `description` 自动匹配自然语言，同时自动注册为原生斜杠命令 `/<name>`）。
- **用户级 MCP 服务**：`agy mcp add/list/enable/disable/remove` 直接维护 `~/.gemini/config/mcp_config.json`，支持 `stdio` 入口并保留已有顶层键与其它服务。
- **为什么选择原生 Skill + 用户级 MCP（而非 Plugin）**：
  - 更轻量：无需 `plugin.json`、`import_manifest.json` 或插件商店元数据，也不引入插件侧的工具/技能命名空间前缀。
  - 更直接：注册后的 `yakumo` 服务直接出现在 `agy mcp list` 中，可用原生 `agy mcp enable/disable/remove yakumo` 独立管理，与 `collab review-mcp` 的四个工具（`review_preview`、`review_start`、`review_status`、`review_retry`）完全一致。

## 前置条件

- `PATH` 中已有可执行的 `agy`（Antigravity CLI）与 `collab`（提供 `collab review-mcp`）。
- 发起真实联审时，参与评审的各个客户端需已在当前机器登录可用（默认 `antigravity` 与 `codex`）。

## 安装与重复安装

在仓库根目录或任意目录运行：

```bash
integrations/antigravity/install.sh
```

脚本会：

1. 检查 `PATH` 中的 `agy` 与 `collab`，并用 `agy mcp list` 校验现有用户级 MCP 配置（若 JSON 损坏则安全中止，不覆盖原文件）。
2. 若尚未注册 `yakumo`，调用 `agy mcp add yakumo -- <PATH中的collab> review-mcp` 写入 `~/.gemini/config/mcp_config.json`；若已存在 `yakumo`，保留其原有配置，并始终保留其它服务与已有配置。
3. 以原子替换方式写入 `~/.gemini/config/skills/yakumo/SKILL.md`，不影响其它全局 Skill。

核对安装结果：

```bash
agy mcp list
ls -l ~/.gemini/config/skills/yakumo/SKILL.md
```

## 在 Antigravity 会话中使用

打开新的 Antigravity 会话，进入目标 Git 仓库后，可通过显式斜杠命令或自然语言触发：

- **显式触发（斜杠命令）**：
  - `/yakumo 联审当前改动`
  - `/yakumo 只预览当前改动，等我确认后再开始`
  - `/yakumo 让 Codex 和 Claude 联审当前改动，重点核对边界条件`
- **自然语言触发**：
  - `让 Yakumo 联审当前改动`
  - `让 Antigravity 和 Codex 一起审查这次改动，完成后把报告带回这里`
  - `查看刚才那次 Yakumo 联审的进度` / `重试刚才失败的 Yakumo 联审`

默认行为约定：

- **默认评审组合**：未指定时显式使用 `["antigravity", "codex"]`；用户点名一位其它客户端时与 `antigravity` 配对；点名两位或更多时保持用户指定组合与顺序。
- **默认只读与澄清**：范围、目标或权限不清时先逐个澄清；评审过程严格只读，不自动改代码。
- **完整流程支持**：支持仅预览、沿用同一 `id` 等待完成并取回报告、失败重试（`review_retry`）以及工作区变化后的旧快照提醒（`stale=true`）。

## 卸载

```bash
agy mcp remove yakumo
rm -rf ~/.gemini/config/skills/yakumo
```

## 隔离自测

在临时隔离的 `HOME` 和临时 Git 仓库中验证安装幂等性、既有配置保留、异常保护及 `collab review-mcp` 协议交互（不修改真实家目录，不启动真实交互模型）：

```bash
integrations/antigravity/test.sh
```
