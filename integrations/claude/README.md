# Yakumo 联合评审 · Claude Code

在 Claude Code 原会话里用中文请求 Yakumo 联审当前仓库的 Git 改动，并在同一会话取回报告。入口是用户级 Skill `yakumo`，服务是用户级 MCP 服务 `yakumo`，它复用 PATH 中的 `collab review-mcp`，提供 `review_preview`、`review_start`、`review_status`、`review_retry` 四个工具。

## 安装

需要 PATH 中已有 `collab`（Yakumo）和 `claude`（Claude Code）。默认评审者 Claude 与 Codex 需要本机都已登录。

```bash
integrations/claude/install.sh
```

- Skill 复制到 `${CLAUDE_CONFIG_DIR:-~/.claude}/skills/yakumo/SKILL.md`，重复运行时覆盖为当前版本。
- 用 `claude mcp add -s user yakumo -- <collab 绝对路径> review-mcp` 注册用户级服务。已存在名为 `yakumo` 的服务时保留原配置，其它服务不受影响。
- 删除：`claude mcp remove -s user yakumo`，再删掉上面的 Skill 目录。

## 使用

打开新的 Claude Code 会话，在 Git 仓库中输入任一句：

> /yakumo 只预览当前改动，等我确认后再开始。

> 让 Yakumo 联审当前改动，重点核对边界条件，完成后把报告带回这里。

> /yakumo 让 Claude 和 Antigravity 联审 src/a.ts，查看报告。

Claude Code 根据 Skill 描述自动匹配自然语言请求，也可以用 `/yakumo` 显式调用。未指定评审者时使用 `["claude","codex"]`。默认只读，只审相对 HEAD 的已跟踪改动，新文件需要在请求里点名。报告列出位置、双方发现、分歧和证据。工作区改变后提示报告针对旧快照。失败后可以说「重试这次联审」。首次调用 MCP 工具时 Claude Code 可能请求授权。

## 测试

```bash
integrations/claude/test.sh
# PATH 中的 claude 若是依赖 $HOME 的启动脚本，指定真实可执行文件：
CLAUDE_BIN=/path/to/claude integrations/claude/test.sh
```

测试在临时主目录中运行安装器两次，检查 Skill、用户级注册、其它服务和已有 `yakumo` 配置都被保留，再通过 stdio 调用 `collab review-mcp`，检查四个工具、默认评审组合和旧快照拒绝启动。测试不启动评审模型。
