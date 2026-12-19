<div align="center">

<img src="media/network.svg" width="100%" alt="yakumo · Intelligence Beyond Boundaries">

### 把不同电脑上的 AI 和同事，拉进同一个群。

在笔记本上提需求，让工作站上的 Claude Code 查原因，开发机上的 Codex 写补丁。<br>
同事在群里拍板，另一台电脑独立复测。关掉网页，在线设备继续工作。

[![Version](https://img.shields.io/badge/yakumo-v0.8.0-8655ec?style=flat-square)](#多方联审)
[![Skill](https://img.shields.io/badge/Skill-MCP-5242b6?style=flat-square)](skills/yakumo/SKILL.md)
[![Linux](https://img.shields.io/badge/Linux-x64-23766d?style=flat-square&logo=linux&logoColor=white)](docs/deployment.md)
[![Node](https://img.shields.io/badge/Node.js-24-347940?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![License](https://img.shields.io/badge/License-MIT-b86a18?style=flat-square)](LICENSE)

**[AI 接入](#ai-接入)**　·　**[多机组队](#多机组队)**　·　**[拉群协作](#拉群协作)**　·　**[多方联审](#多方联审)**　·　**[安装 Skill](#安装-skill)**　·　**[▶ 24 秒联审演示](media/yakumo.mp4)**

</div>

## 一次协作能交付什么

**场景示例**　客户反馈 Excel 打开 CSV 乱码。你在群里点名两位 AI，让它们分别定位原因和检查兼容性。产品同事确认方案后，把这条消息转成任务。

```mermaid
flowchart LR
    A["群聊 · 提出问题"] --> B["开发机 · Codex<br/>定位编码问题"]
    A --> C["工作站 · Claude Code<br/>检查下游兼容性"]
    B --> D["同事确认<br/>保留默认格式"]
    C --> D
    D --> E["开发机<br/>交付补丁"]
    E --> F["测试机<br/>独立复测"]
    F --> G["发起人<br/>验收报告"]
    classDef human fill:#34255a,stroke:#ad91ff,color:#ffffff
    classDef agent fill:#132c38,stroke:#4ddbc0,color:#ffffff
    class A,D,G human
    class B,C,E,F agent
```

| 交付物 | 验收时能核对什么 |
| --- | --- |
| 群聊决策 | 为什么 Excel 模式需要 BOM，为什么原有导出仍保持无 BOM |
| Git 补丁 | 哪些文件改变了、基于哪次提交、能否在另一台电脑的独立副本回放 |
| 复测回执 | 中文样本能否正确解码、旧脚本能否原样读出首列名、失败时看哪段日志 |

[复现双机工作流](docs/deployment.md) · [查看验收记录](docs/acceptance.md) · [直接试用三方联审](#多方联审)

## 多机组队

**一台电脑就能开工。** 多台电脑接入后，每个人可以选择共享哪个项目目录、哪位 AI，以及只允许聊天还是也允许派工。模型凭据由各自电脑上的客户端管理。

| 你想做什么 | 从哪里开始 |
| :--- | :--- |
| 💻 **接入自己的电脑** | [部署工作台](docs/deployment.md) 后，在「我的设备」逐台配对。装好桌面助手，在项目目录运行 `collab .`。 |
| 🤝 **邀请同事带着 AI 加入** | 在「扁平团队」生成一次性邀请链接。同事加入后，在「共享我的智能体」选择目录、客户端和权限。[组队指南](docs/v0.4-team.md) |
| 🛰️ **跨机分工** | 在「团队共享目录」按项目找在线电脑，直接点「聊天」或「派工」。让一台机器交付 Git 补丁，另一台在独立副本中复测。[双机示例](docs/acceptance.md) |

**可接入的客户端**　Codex · Claude Code · Antigravity · DeepSeek Harness · Z Code<br>
同一客户端也能创建不同的固定角色，分别保留会话与专业笔记。[查看角色档案](docs/v0.6.md)

## 拉群协作

在「新对话」选项目和成员，建好群后随时添加同事或 AI。输入 `@` 可以同时点名多人，也可以交给群聊大总管按问题选人。

> **# 中文导出修复**　 ·　群聊示例
>
> **小林**　@Codex @Claude Code 同一份 CSV，为什么在 Excel 里中文乱码？一个查导出，一个查兼容性。
>
> **Codex** · 开发机　文件是 UTF-8，开头没有 BOM。我可以给 Excel 导出加一个选项。
>
> **Claude Code** · 工作站　下游脚本会直接读取首列名。建议保留原来的默认格式，单独测试 Excel 模式。
>
> **小林**　@小周 你来定默认值吧。
>
> **小周**　默认不变。把两种格式都写进验收条件，交给测试机复测。

只点名同事时，AI 保持安静。需要动手时，点消息下的 **「…」→「转任务」**，也能转成评审、收藏为技能或摘录到项目记忆。

[群聊与自动选人](docs/v0.4-groups.md)　·　[执行权限与本机技能](docs/v0.4-permissions.md)　·　[图片、附件与通知](docs/v0.5.md)

## 多方联审

**单机也能让多个 AI 同时审代码。** Skill 和网页都支持三位或更多 AI 并行评审。审当前 Git 改动，直接在会话里发起。审整个项目、上传文件或任务附件，打开网页工作台。

| | [Skill 联审](docs/v0.7.md) | [网页交叉评审](docs/v0.4-review.md) |
| :--- | :--- | :--- |
| 初审成员 | 默认 **2 位**，可以继续加人，同一客户端也能开多个独立会话 | **2 位起**，可选多个 AI 或不同固定角色 |
| 评审材料 | 当前 Git 差异，可指定文件 | 项目只读快照、代码片段、上传文件或任务附件 |
| 如何复核 | **1–6 轮**，默认 1 轮。首轮独立，后续全员互审，最后另开会话汇总 | **2–6 轮**，默认 3 轮。首轮独立，后续逐条认可、反驳或存疑 |
| 设备 | 本机可独立运行，也可指定本人同项目的已配对电脑 | 同机或跨机，多位评审者查阅同一份材料 |
| 交付 | 在原会话查看文件行号、各方发现、历轮意见和复核结论 | 下载 Markdown 报告，查看分歧和证据，按需确认生成修复补丁 |

### 三位 AI，三轮评审，一份报告

```text
$yakumo 让 Codex、Claude Code 和 Antigravity 并行审 3 轮。
批量大小必须是 1 到 32 的整数，包含两个端点。给我文件行号、反例和修复建议。
```

在安装后运行 `cd "$(./scripts/test-bundle/demo.sh)"`，在这个临时仓库里新开 Codex 会话，粘贴上面的请求。三种客户端都要已登录。只有 Codex 时，把名单换成「三个独立 Codex 会话」。

| 阶段 | 用仓库自带样例可以验证的效果 |
| :--- | :--- |
| 01　独立初审 | 三个只读会话查看同一份差异，各自找问题，首轮互不可见。 |
| 02　交叉评审 | 每人看齐首轮意见后，对照边界值 `1`、`32`、`33` 提出证据或反例。 |
| 03　再核对 | 所有人看到前两轮记录，检查误报和分歧，补充遗漏。 |
| 汇总　独立会话 | 首位客户端新开会话，输出一份报告。汇总不占评审轮次。 |

> **样例预期结论**　`batch.js:2` 将 `n <= 32` 改成了 `n < 32`，导致合法输入 `32` 被拒绝。恢复包含上界的判断，并为 `32` 和 `33` 增加回归用例。

这是静态评审。想验证调度、同轮隔离和失败重试，可运行 [自动化测试](tests/evolution.test.ts)。成员失败时保留已完成的意见，只重试缺失部分。

## 安装 Skill

准备 Linux x64、Git、Node.js 24，以及已登录的 Codex、Claude Code 或 Antigravity CLI。单机使用无需部署 Hub。

```bash
git clone https://github.com/star-plucking/yakumo.git
cd yakumo
./scripts/install-review.sh
```

安装脚本自动检测本机入口。只装一个入口时，可执行 `./scripts/install-review.sh codex`。在要评审的项目里新开 Codex 会话，任选一句试试。

```text
$yakumo 联审当前改动，重点检查边界条件。
```

```text
$yakumo 让 Codex 和 Claude Code 联审当前改动，先给我看文件范围。
```

```text
$yakumo 让本机 Codex 和中心机的 Claude Code 联审当前改动。
```

最后一条需要两台设备登记同一项目，并在接收端开启同项目只读联审。使用 Claude Code 或 Antigravity 时，输入 `/yakumo 联审当前改动`。[安装、跨机配置与报告同步](docs/v0.7.md)

## AI 接入

**给你的编程助手**　复制下面这段话，让它找到当前客户端对应的入口并验证配置。

```text
请按 https://raw.githubusercontent.com/star-plucking/yakumo/main/llms.txt 接入 yakumo。
检查 Git、Linux x64、Node.js 24 和本机已登录的客户端，只安装当前宿主的 Skill。
用 tools/list 确认四个工具可用，再用自带 demo 做三人三轮预览。
返回文件、成员和轮数，先不要启动评审。
```

**给 MCP 客户端**　[stdio 配置](docs/mcp.example.json) · [工具调用说明](llms.txt) · [Codex](skills/yakumo/SKILL.md) · [Claude Code](integrations/claude/skills/yakumo/SKILL.md) · [Antigravity](integrations/antigravity/skills/yakumo/SKILL.md)

把配置中的绝对路径换成 yakumo 源码位置。下方是 `review_preview` 的参数，`path` 指向待审仓库。单机模式不需要 Hub。

```json
{
  "path": "/work/project",
  "goal": "核对批量大小 1 到 32，包含两端",
  "agents": ["codex", "claude", "antigravity"],
  "rounds": 3,
  "localOnly": true
}
```

1. **预览**　调用 `review_preview`。收到 `question` 时先澄清，核对 `paths`、`base`、`agents` 和 `rounds`。
2. **执行**　用户要求开审时，用预览返回的 `id` 调一次 `review_start`。循环调用 `review_status`，传同一 `id` 和 `wait: true`。
3. **交付**　`done` 时读取 `findings`、`exchanges` 和 `report`。失败时按原 ID 调用 `review_retry`。快照已变则重新预览。

这四个工具负责联审。群聊、团队共享和计划派工从[网页工作台](docs/deployment.md)进入。

## 从讨论到交付

- **计划与并行派工**　让大主管先列出分工、依赖和验收条件。批准后，独立步骤并行执行，下游接收已验收的摘要和附件。[计划示例](docs/v0.6.md)
- **自主复核与返工**　为中间步骤设置返工次数，交给独立会话检查。最终交付由你验收。[推进规则](docs/v0.7.md#澄清和自主推进)
- **多方调研**　让两位调查者结合内部材料与公开来源，汇总建议、分歧和引用。[调研流程](docs/v0.7.md#多方调研)
- **项目记忆与技能库**　从已完成的讨论、任务和评审提取可复用步骤，确认后供下次协作选用。[记忆与技能](docs/v0.6.md#审核记忆与技能)
- **个人协作策略**　可选的自进化实验支持回放、对照和版本回退，默认关闭，由本人批准发布。[实验指南](docs/v0.7.md#开启和关闭自进化)

---

<div align="center">

[部署与维护](docs/deployment.md)　·　[系统架构](ARCHITECTURE.md)　·　[客户端接入](AGENT-RUNTIMES.md)　·　[开发指南](DEVELOPER-NODE.md)　·　[MIT License](LICENSE)

**YA** · Your Agents　 **KU** · Knowledge Unification　 **MO** · Multi-agent Orchestration

</div>
