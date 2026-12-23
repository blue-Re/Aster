export type TemplateCategory = 'writing' | 'coding' | 'analysis' | 'automation';
export type TemplateCategoryId = 'all' | TemplateCategory;

export type TaskTemplate = {
  id: string;
  category: TemplateCategory;
  title: { zh: string; en: string };
  description: { zh: string; en: string };
  prompt: { zh: string; en: string };
};

export const TEMPLATE_CATEGORIES: Array<{ id: TemplateCategoryId; label: { zh: string; en: string } }> = [
  { id: 'all', label: { zh: '全部', en: 'All' } },
  { id: 'writing', label: { zh: '写作整理', en: 'Writing' } },
  { id: 'coding', label: { zh: '编程调试', en: 'Coding' } },
  { id: 'analysis', label: { zh: '分析调研', en: 'Analysis' } },
  { id: 'automation', label: { zh: '自动化', en: 'Automation' } },
];

/** 示例任务库：对话欢迎页与 Onboarding 2.0 共用 */
export const TASK_TEMPLATES: TaskTemplate[] = [
  {
    id: 'meeting-notes',
    category: 'writing',
    title: { zh: '把会议记录整理成结构化纪要', en: 'Turn meeting notes into structured minutes' },
    description: { zh: '结论 / 待办 / 负责人 / 截止时间', en: 'Decisions, action items, owners, due dates' },
    prompt: {
      zh: '帮我把下面这段会议记录整理成结构化纪要：先给结论，再列待办（负责人 + 截止时间），最后列出还没定下来的问题。\n\n会议记录：\n（把会议记录或录音转写粘贴在这里）',
      en: 'Turn the meeting notes below into structured minutes: decisions first, then action items with owners and due dates, then open questions.\n\nNotes:\n(paste the meeting notes or transcript here)',
    },
  },
  {
    id: 'weekly-report',
    category: 'writing',
    title: { zh: '把零散要点写成一份周报', en: 'Draft a weekly update from rough notes' },
    description: { zh: '本周完成 / 进行中 / 风险 / 下周计划', en: 'Done / in progress / risks / next week' },
    prompt: {
      zh: '根据下面的工作要点帮我写一份周报，分成「本周完成 / 进行中 / 风险与阻塞 / 下周计划」四部分，语言简洁、能量化的地方用数字说明。\n\n本周要点：\n（列出你记得的工作要点）',
      en: 'Write a weekly update from the notes below, in four sections: Done / In progress / Risks & blockers / Next week. Keep it concise and quantify outcomes where possible.\n\nNotes:\n(list your work items here)',
    },
  },
  {
    id: 'workspace-implement',
    category: 'coding',
    title: { zh: '在当前工作区实现一个需求', en: 'Implement a feature in the current workspace' },
    description: { zh: '先检查项目，再改代码并运行验证', en: 'Inspect the project, edit code, and verify it' },
    prompt: {
      zh: '请先检查当前工作区的项目结构、脚本和 Git 状态，再实现下面的需求。修改完成后运行最相关的测试 / 类型检查，并用 diff 总结改动和验证结果。\n\n需求：\n（描述要实现的功能或行为）',
      en: 'Inspect the current workspace structure, scripts, and Git status, then implement the requirement below. Run the most relevant tests / type checks and summarize the diff and verification.\n\nRequirement:\n(describe the feature or behavior)',
    },
  },
  {
    id: 'workspace-fix-tests',
    category: 'coding',
    title: { zh: '定位并修复测试失败', en: 'Find and fix failing tests' },
    description: { zh: '复现失败 → 定位根因 → 最小修复 → 复测', en: 'Reproduce, find the root cause, patch, and retest' },
    prompt: {
      zh: '当前工作区有检查或测试失败。请先复现失败并定位根因，再做最小必要修改，修完后重新运行相关检查并报告结果。\n\n失败现象 / 命令：\n（粘贴报错或要运行的命令）',
      en: 'A check or test is failing in the current workspace. Reproduce it, identify the root cause, make the smallest necessary fix, then rerun the relevant checks and report the result.\n\nFailure / command:\n(paste the error or command)',
    },
  },
  {
    id: 'workspace-refactor',
    category: 'coding',
    title: { zh: '重构并跑通检查', en: 'Refactor and pass checks' },
    description: { zh: '保持行为不变，拆分实现并完成验证', en: 'Preserve behavior, improve structure, and verify' },
    prompt: {
      zh: '请在当前工作区完成下面的重构：先理解相关代码与测试，保持对外行为不变，分步修改并运行测试 / 类型检查，最后说明改动范围与剩余风险。\n\n重构目标：\n（描述要拆分、整理或优化的部分）',
      en: 'Refactor the code in the current workspace as described below. Understand the implementation and tests first, preserve behavior, make focused changes, run tests / type checks, and summarize the scope and remaining risks.\n\nRefactoring goal:\n(describe what to split, clean up, or improve)',
    },
  },
  {
    id: 'code-review',
    category: 'coding',
    title: { zh: '审查一段代码或改动', en: 'Review a piece of code or a diff' },
    description: { zh: '按严重 / 中等 / 轻微分级给出问题和修复建议', en: 'Issues ranked by severity with fixes' },
    prompt: {
      zh: '请审查下面这段代码（或改动），按「严重 / 中等 / 轻微」分级列出问题，每条说明原因和修复建议，最后给出一句话结论。\n\n代码：\n（粘贴代码或 diff）',
      en: 'Review the code (or diff) below. List issues by severity (critical / major / minor), explain why and suggest a fix for each, then give a one-line verdict.\n\nCode:\n(paste the code or diff here)',
    },
  },
  {
    id: 'explain-error',
    category: 'coding',
    title: { zh: '解释报错并给出修复方案', en: 'Explain an error and how to fix it' },
    description: { zh: '先定位原因，再给最小改动步骤', en: 'Root cause first, then the smallest fix' },
    prompt: {
      zh: '我遇到了下面这个报错，请先解释最可能的原因（按可能性排序），再给出最小改动的修复步骤和验证方式。\n\n报错信息：\n（粘贴完整报错栈）\n\n相关代码：\n（粘贴相关代码）',
      en: 'I hit the error below. Explain the most likely causes in order, then give the smallest fix and how to verify it.\n\nError:\n(paste the full stack trace)\n\nRelevant code:\n(paste the code)',
    },
  },
  {
    id: 'compare-options',
    category: 'analysis',
    title: { zh: '对比两个方案并给建议', en: 'Compare two options and recommend one' },
    description: { zh: '维度对比表 + 适用场景 + 明确建议', en: 'Comparison table, trade-offs, clear recommendation' },
    prompt: {
      zh: '请对比下面两个方案，从成本、复杂度、可维护性、风险、适用场景几个维度列一张表，最后给出你的明确建议和前提条件。\n\n方案 A：\n方案 B：',
      en: 'Compare the two options below across cost, complexity, maintainability, risk and best-fit scenarios in a table, then give a clear recommendation with its preconditions.\n\nOption A:\nOption B:',
    },
  },
  {
    id: 'summarize-doc',
    category: 'analysis',
    title: { zh: '把长文提炼成要点和行动项', en: 'Summarize a long document into takeaways' },
    description: { zh: '一句话结论 + 关键要点 + 待办', en: 'TL;DR, key points and action items' },
    prompt: {
      zh: '请把下面这篇内容提炼成：一句话结论、5 条以内的关键要点、以及需要我采取行动的事项。\n\n内容：\n（粘贴文章 / 文档）',
      en: 'Summarize the content below into: a one-sentence TL;DR, at most 5 key points, and any action items for me.\n\nContent:\n(paste the article or document here)',
    },
  },
  {
    id: 'daily-brief',
    category: 'automation',
    title: { zh: '每日简报：把信息整理成一页摘要', en: 'Daily brief: compress updates into one page' },
    description: { zh: '适合配成定时任务，每天固定时间运行', en: 'Great as a scheduled automation' },
    prompt: {
      zh: '请帮我生成今天的简报：按「最重要的事 / 需要我跟进的事 / 可以稍后处理的事」三档整理下面的信息，每条不超过两行。\n\n今天的信息：\n（粘贴邮件、消息或待办；也可以把它设成每天定时运行的自动化任务）',
      en: 'Produce today’s brief from the information below, grouped into Must know / Needs my follow-up / Can wait, two lines max each.\n\nToday’s inputs:\n(paste emails, messages or to-dos — or save this as a daily automation)',
    },
  },
  {
    id: 'checklist-plan',
    category: 'automation',
    title: { zh: '把目标拆成可执行的清单', en: 'Break a goal into an actionable plan' },
    description: { zh: '里程碑 + 具体步骤 + 验证标准', en: 'Milestones, steps and how to verify' },
    prompt: {
      zh: '我想完成下面这个目标，请帮我拆成：阶段里程碑、每阶段的具体步骤、每一步的验证标准，以及最可能踩的 3 个坑。\n\n目标：\n（描述目标、时间限制和现有条件）',
      en: 'I want to achieve the goal below. Break it into milestones, concrete steps per milestone, how to verify each step, and the 3 most likely pitfalls.\n\nGoal:\n(describe the goal, deadline and current constraints)',
    },
  },
];
