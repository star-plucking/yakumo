import type { Decide, Question } from './types.ts'

function unresolved(goal: string, criteria: string, answers: string[]): Question | undefined {
  if (answers.length) return
  const text = goal + ' ' + criteria
  const restricted = /只读|不要(?:修改|改|写)|保持.{0,10}不变|不允许改/.test(text)
  const writes = /(?:直接|同时|还要|立即|并且|必须|需要)(?:修改|改写|实现|写入|修复)|重构|提交补丁/.test(
    text,
  )
  if (restricted && writes)
    return {
      text: '目标中同时提到了只读或保持不变，以及修改要求。这次允许交付到哪一步？',
      options: ['只读分析，给出具体修改建议', '生成供我审核的补丁，不改动原目录'],
    }
  if (criteria.trim()) return
  const vagueReference =
    /(?:这个|那个|之前的|上述|上次的)(?:东西|事情|问题|任务|需求|事)(?:搞定|弄|做|处理|改|解决)|按之前说的|照旧办/.test(
      goal,
    )
  const vagueChange =
    /(?:优化|改善|改进|提升|处理|弄|搞|修复|完善|调整|解决|看看|设计|调研|研究|分析|做)(?:一下|下)?(?:这个|它|这些|项目|系统|东西|问题|代码|功能|协作能力|性能|方案|需求|任务|页面|体验|流程|工作|平台|架构|工具|软件|产品|一下|吧|下|了|快一点就好|[。！？?!， ]|[a-z0-9_-])*$/i.test(
      goal,
    )
  const english =
    /^(?:please )?(?:fix|improve|optimize|change|do) (?:this|it|everything|the project)[.!]?$/i.test(
      goal,
    )
  if (
    vagueReference ||
    english ||
    (goal.length < 42 && vagueChange && !/列出|提交|报告|交付|给出|验证|对比|结果/.test(goal))
  )
    return {
      text: '这次希望解决哪个具体问题，交付什么结果？',
      options: ['先调查现状，交付按优先级排列的问题与建议', '给出可验证的改进方案和验收标准'],
    }
}

// Pure decisions. Positions in order are zero-based, plan dependencies are one-based.
export const decide: Decide = (input) => {
  switch (input.phase) {
    case 'plan':
      return {
        order: input.steps.flatMap((step, i) =>
          step.state === 'pending' && step.dependsOn.every((n) => input.steps[n - 1].state === 'done')
            ? [i]
            : [],
        ),
      }
    case 'review':
      return { roles: ['审查行为正确性、边界条件和回归', '独立审查接口、状态一致性和异常路径'] }
    case 'research':
      return {
        roles: ['逐项核对需求与原始证据', '寻找反例，核对版本、来源及潜在冲突'],
        order: input.sources.map((_, index) => index),
        followups: [
          {
            agent: 1,
            dependsOn: [0, 1],
            goal: '从原始材料定向补查相互矛盾的判断、错误引用、缺少证据的结论。列出依据和仍待验证的项。',
          },
        ],
      }
    case 'clarify':
      return { question: unresolved(input.goal.trim(), input.criteria, input.answers) }
  }
}
