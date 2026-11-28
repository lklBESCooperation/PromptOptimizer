// Pure ESM core for the built-in Prompt Optimizer plugin.
// Kept dependency-free so it runs identically in the Electron Node worker and unit tests.

import {
  DEFAULT_GLOBAL_SYSTEM_PROMPT,
  DEFAULT_ROUTES,
  DEFAULT_TEMPLATES,
  DEFAULT_VARIABLES,
  createDefaultConfig,
  normalizeConfig,
  normalizeRoute,
  normalizeTemplate,
  normalizeVariable
} from './optimizer-presets.mjs'
import { callLlmRoute, streamTextChunks } from './optimizer-llm.mjs'

export {
  DEFAULT_GLOBAL_SYSTEM_PROMPT,
  DEFAULT_ROUTES,
  DEFAULT_TEMPLATES,
  DEFAULT_VARIABLES,
  callLlmRoute,
  createDefaultConfig,
  normalizeConfig,
  normalizeRoute,
  normalizeTemplate,
  normalizeVariable,
  streamTextChunks
}

/**
 * Single-pass template interpolation supporting `{{key}}` and `{{#if key}}...{{/if}}`.
 * Never recursively expands substituted values.
 */
export function interpolateTemplate(templateText, values) {
  const source = String(templateText ?? '')
  const withConditionals = source.replace(
    /\{\{#if\s+([a-zA-Z0-9_]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_match, key, body) => {
      const val = values[key]
      return typeof val === 'string' && val.trim().length > 0 ? body : ''
    }
  )
  return withConditionals.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key) =>
    Object.hasOwn(values, key) ? String(values[key] ?? '') : ''
  )
}

export function buildVariableContext({
  draft,
  selectedText = '',
  agent = null,
  workspaceId = null,
  extraInstruction = '',
  variables = [],
  variableOverrides = {}
}) {
  const context = {
    draft: String(draft ?? ''),
    selectedText: String(selectedText ?? ''),
    agent: agent ? String(agent) : '',
    workspaceId: workspaceId ? String(workspaceId) : '',
    extra: String(extraInstruction ?? '').trim()
  }
  for (const item of variables) {
    const override =
      variableOverrides && Object.hasOwn(variableOverrides, item.key)
        ? variableOverrides[item.key]
        : undefined
    context[item.key] = String(override !== undefined ? override : (item.defaultValue ?? '')).trim()
  }
  return context
}

export function detectDraftLanguage(text, preferred = 'auto') {
  if (preferred === 'zh' || preferred === 'en') {
    return preferred
  }
  return /[\u4e00-\u9fff]/.test(String(text || '')) ? 'zh' : 'en'
}

function stripColloquialFiller(text, lang) {
  const source = String(text || '').trim()
  if (!source) {
    return ''
  }
  const cleaned =
    lang === 'zh'
      ? source
          .replace(
            /^(?:那个|麻烦你?|请帮我|帮我|帮忙|能不能|可以|我想让你|我想|我需要|大概就是|就是说)[，,：:\s]*/g,
            ''
          )
          .replace(/[，,\s]*(?:谢谢|辛苦了|谢谢啦|拜托了)[！!。.\s]*$/g, '')
      : source
          .replace(
            /^(?:please\s+|can you\s+|could you\s+|help me\s+|i want you to\s+|i need to\s+|basically\s+)/i,
            ''
          )
          .replace(/[,\s]*(?:thanks|thank you|please)[!.\s]*$/i, '')
  return cleaned.trim()
}

function extractTechnicalTokens(text) {
  const matches = String(text || '').match(
    /(?:`[^`]+`|(?:https?:\/\/[^\s)]+)|(?:[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+))/g
  )
  return matches ? [...new Set(matches)].slice(0, 8) : []
}

function splitIntentClauses(text, lang) {
  const normalized = stripColloquialFiller(text, lang)
  if (!normalized) {
    return []
  }
  const parts = normalized
    .split(
      /(?:\n+|(?<=[。！？；;])\s*|,\s*(?=(?:然后|并且|另外|同时|还要|确保|注意|不要|别|and then|also|make sure|ensure|avoid)))/i
    )
    .map((part) => part.trim().replace(/^[•\-*\d.)、\s]+/, ''))
    .filter(Boolean)
  return parts.length > 0 ? parts : [normalized]
}

export function buildLocalStructuredPrompt({
  draft,
  template,
  globalSystemPrompt = '',
  variables = [],
  variableOverrides = {},
  extraInstruction = '',
  agent = null,
  selectedText = '',
  workspaceId = null
}) {
  const context = buildVariableContext({
    draft,
    selectedText,
    agent,
    workspaceId,
    extraInstruction,
    variables,
    variableOverrides
  })
  const rawDraft = context.draft.trim()
  const lang = detectDraftLanguage(rawDraft || context.extra, template?.outputLanguage)
  const clauses = splitIntentClauses(rawDraft, lang)
  const tokens = extractTechnicalTokens(rawDraft)
  const primaryGoal =
    clauses[0] ||
    (lang === 'zh' ? '请根据以下模板补全任务目标' : 'Complete the task described below')
  const detailClauses = clauses.slice(1)
  const extra = context.extra
  const customVars = variables
    .map((item) => ({ label: item.label, key: item.key, value: context[item.key] }))
    .filter((entry) => entry.value && entry.value.trim().length > 0)

  const templateId = template?.id || 'concise'
  const customSystemHint =
    template?.systemPrompt && !template.builtin ? template.systemPrompt.trim() : ''

  if (!rawDraft && templateId === 'concise' && !extra) {
    return lang === 'zh'
      ? '## 任务目标\n请说明需要完成的具体功能或改动。\n\n## 约束与验收\n- 给出涉及的文件范围与边界条件\n- 修改后运行相关检查并报告验证结果'
      : '## Goal\nDescribe the concrete feature, fix, or refactor to perform.\n\n## Constraints & Verification\n- Specify target files and edge cases\n- Run relevant checks after changes and report results'
  }

  if (templateId === 'concise') {
    const lines = []
    if (lang === 'zh') {
      lines.push(`请执行以下任务：${primaryGoal}`)
      if (detailClauses.length > 0 || extra || customVars.length > 0 || tokens.length > 0) {
        lines.push('')
        lines.push('关键要求：')
        for (const clause of detailClauses) {
          lines.push(`- ${clause}`)
        }
        if (extra) {
          lines.push(`- 附加要求：${extra}`)
        }
        for (const v of customVars) {
          lines.push(`- ${v.label}：${v.value}`)
        }
        if (tokens.length > 0) {
          lines.push(`- 重点关注对象：${tokens.join('、')}`)
        }
        lines.push('- 完成后运行相关测试与类型检查，仅基于实际验证输出汇报结果。')
      }
    } else {
      lines.push(`Task: ${primaryGoal}`)
      if (detailClauses.length > 0 || extra || customVars.length > 0 || tokens.length > 0) {
        lines.push('')
        lines.push('Requirements:')
        for (const clause of detailClauses) {
          lines.push(`- ${clause}`)
        }
        if (extra) {
          lines.push(`- Additional focus: ${extra}`)
        }
        for (const v of customVars) {
          lines.push(`- ${v.label}: ${v.value}`)
        }
        if (tokens.length > 0) {
          lines.push(`- Relevant references: ${tokens.join(', ')}`)
        }
        lines.push('- Run relevant tests and type checks after edits and report verified results.')
      }
    }
    return lines.join('\n')
  }

  if (templateId === 'architecture') {
    if (lang === 'zh') {
      const sections = [
        `## 背景与目标\n${rawDraft || '待补充需求描述'}${extra ? `\n- 补充关注点：${extra}` : ''}`,
        `## 拆解与设计要求\n1. **范围与边界**：明确涉及模块、输入输出契约与非目标范围。${tokens.length > 0 ? `\n2. **关联对象**：${tokens.join('、')}` : '\n2. **模块划分**：保持职责单一、接口清晰，优先复用现有基础设施。'}\n3. **数据流与状态**：梳理核心状态流转、异常处理与并发/幂等边界。\n4. **验证方案**：列出需要覆盖的关键单测与端到端交互路径。`
      ]
      if (detailClauses.length > 0) {
        sections.splice(
          1,
          0,
          `## 细化诉求\n${detailClauses.map((item) => `- ${item}`).join('\n')}`
        )
      }
      if (customVars.length > 0) {
        sections.push(
          `## 上下文约束\n${customVars.map((v) => `- **${v.label}**：${v.value}`).join('\n')}`
        )
      }
      return sections.join('\n\n')
    }
    const sections = [
      `## Context & Goal\n${rawDraft || 'Describe the system goal.'}${extra ? `\n- Focus: ${extra}` : ''}`,
      `## Architecture Breakdown\n1. **Scope & Boundaries**: Define affected modules, public contracts, and explicit non-goals.${tokens.length > 0 ? `\n2. **Referenced Artifacts**: ${tokens.join(', ')}` : ''}\n3. **Data & Control Flow**: Detail state transitions, error handling, and edge cases.\n4. **Verification Plan**: Specify unit tests and integration checks to prove correctness.`
    ]
    if (customVars.length > 0) {
      sections.push(
        `## Context Parameters\n${customVars.map((v) => `- **${v.label}**: ${v.value}`).join('\n')}`
      )
    }
    return sections.join('\n\n')
  }

  if (templateId === 'bug-triage') {
    if (lang === 'zh') {
      const items = [
        `## 问题现象\n${rawDraft || '描述复现步骤与异常现象'}${extra ? `\n- 补充线索：${extra}` : ''}`,
        `## 排查与修复步骤\n1. **复现与隔离**：先通过最小复现用例或测试稳定复现当前问题。${tokens.length > 0 ? `\n2. **重点检查位置**：${tokens.join('、')}` : ''}\n3. **根因定位**：确认触发条件、状态异常点与上下游影响，禁止盲目绕过或吞异常。\n4. **修复与回归**：实施最小精准修复，补充覆盖该回归路径的测试并完整运行验证。`
      ]
      if (customVars.length > 0) {
        items.push(`## 环境上下文\n${customVars.map((v) => `- **${v.label}**：${v.value}`).join('\n')}`)
      }
      return items.join('\n\n')
    }
    return [
      `## Symptom\n${rawDraft || 'Describe the observed failure.'}${extra ? `\n- Clues: ${extra}` : ''}`,
      `## Investigation & Fix Protocol\n1. **Reproduce & Isolate**: Confirm a deterministic reproduction before editing.${tokens.length > 0 ? `\n2. **Inspect Targets**: ${tokens.join(', ')}` : ''}\n3. **Root Cause**: Trace the failing invariant without swallowing errors.\n4. **Fix & Regression**: Apply a minimal fix and verify with a regression test.`
    ].join('\n\n')
  }

  if (templateId === 'acceptance') {
    if (lang === 'zh') {
      const blocks = [
        `## 任务目标\n${primaryGoal}${detailClauses.length > 0 ? `\n\n## 详细要求\n${detailClauses.map((c) => `- ${c}`).join('\n')}` : ''}`,
        `## 约束条件\n- 严格复用现有组件与架构约定，不破坏既有功能${extra ? `\n- 附加约束：${extra}` : ''}${customVars.map((v) => `\n- ${v.label}：${v.value}`).join('')}`,
        `## 验收标准（Given / When / Then）\n1. **核心功能**：Given 处于前置条件，When 执行目标操作，Then UI 状态与数据结果符合预期且无报错。\n2. **边界与异常**：Given 输入为空、超时或操作取消，When 触发异常分支，Then 原有数据无损保留并给出明确反馈。\n3. **工程验证**：相关 typecheck、lint 与自动化测试全部通过。`
      ]
      return blocks.join('\n\n')
    }
    return [
      `## Objective\n${primaryGoal}`,
      `## Constraints\n- Follow existing patterns without regressions${extra ? `\n- Extra: ${extra}` : ''}`,
      `## Acceptance Criteria (Given / When / Then)\n1. **Happy Path**: Given valid preconditions, when the action runs, then state and UI update accurately.\n2. **Edge & Error Handling**: Given cancellation, empty input, or failure, then no user data is lost and clear feedback is shown.\n3. **Verification**: Relevant typecheck, lint, and tests pass.`
    ].join('\n\n')
  }

  // Custom user template: combine its userPromptTemplate + structured framing
  const renderedUser = interpolateTemplate(template?.userPromptTemplate || '{{draft}}', context).trim()
  const parts = []
  if (customSystemHint) {
    parts.push(
      lang === 'zh'
        ? `## 优化方向（${template.name}）\n${customSystemHint}`
        : `## Focus (${template.name})\n${customSystemHint}`
    )
  } else if (globalSystemPrompt && !globalSystemPrompt.includes('You are an expert prompt engineer')) {
    parts.push(
      lang === 'zh' ? `## 指导原则\n${globalSystemPrompt.trim()}` : `## Guidance\n${globalSystemPrompt.trim()}`
    )
  }
  parts.push(renderedUser || rawDraft)
  if (customVars.length > 0 && !String(template?.userPromptTemplate || '').includes('{{')) {
    parts.push(
      (lang === 'zh' ? '## 附加参数\n' : '## Parameters\n') +
        customVars.map((v) => `- ${v.label}：${v.value}`).join('\n')
    )
  }
  return parts.join('\n\n')
}

export function computeLineDiff(beforeText, afterText) {
  const left = String(beforeText ?? '').split(/\r?\n/)
  const right = String(afterText ?? '').split(/\r?\n/)
  const m = left.length
  const n = right.length
  // Guard huge inputs against O(m*n) memory blowup
  if (m * n > 40000) {
    const hunks = [
      ...left.filter(Boolean).map((text) => ({ kind: 'remove', text })),
      ...right.filter(Boolean).map((text) => ({ kind: 'add', text }))
    ]
    return {
      hunks,
      stats: {
        removed: left.filter(Boolean).length,
        added: right.filter(Boolean).length,
        unchanged: 0
      }
    }
  }
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        left[i] === right[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const hunks = []
  let i = 0
  let j = 0
  let added = 0
  let removed = 0
  let unchanged = 0
  while (i < m && j < n) {
    if (left[i] === right[j]) {
      hunks.push({ kind: 'equal', text: left[i] })
      unchanged++
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      hunks.push({ kind: 'remove', text: left[i] })
      removed++
      i++
    } else {
      hunks.push({ kind: 'add', text: right[j] })
      added++
      j++
    }
  }
  while (i < m) {
    hunks.push({ kind: 'remove', text: left[i++] })
    removed++
  }
  while (j < n) {
    hunks.push({ kind: 'add', text: right[j++] })
    added++
  }
  return { hunks, stats: { added, removed, unchanged } }
}

export function stripMarkdownCodeFence(text, originalDraft = '') {
  const trimmed = String(text || '').trim()
  if (String(originalDraft || '').trim().startsWith('```')) {
    return trimmed
  }
  const match = trimmed.match(/^```(?:markdown|md|text|prompt)?\s*\n([\s\S]*?)\n```$/i)
  return match ? match[1].trim() : trimmed
}

export function resolveEffectiveRoute(config, template, secretStatusMap = {}) {
  const routes = Array.isArray(config?.routes) ? config.routes : DEFAULT_ROUTES
  const findRoute = (id) => routes.find((r) => r.id === id) || null
  const localRoute = routes.find((r) => r.provider === 'local') || DEFAULT_ROUTES[0]

  if (config?.routingMode === 'local') {
    return localRoute
  }

  const preferredId = template?.routeId || config?.defaultRouteId
  const candidate =
    findRoute(preferredId) || routes.find((r) => r.enabled && r.provider !== 'local') || localRoute

  if (candidate.provider === 'local') {
    if (config?.routingMode === 'llm') {
      const firstRemote = routes.find((r) => r.provider !== 'local' && r.baseUrl && r.model)
      return firstRemote || candidate
    }
    return candidate
  }

  const hasKey = Boolean(secretStatusMap[candidate.id])
  const isLocalhost = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(
    candidate.baseUrl
  )
  if (config?.routingMode === 'auto' && !hasKey && !isLocalhost) {
    return localRoute
  }
  return candidate
}

export async function optimizePromptWithRouting({
  config,
  templateId,
  draft,
  selectedText = '',
  agent = null,
  workspaceId = null,
  extraInstruction = '',
  variableOverrides = {},
  getSecret = async () => null,
  signal,
  onStreamText,
  streamLocalChunks = false,
  fetchImpl = globalThis.fetch
}) {
  const startedAt = Date.now()
  const template =
    config.templates.find((t) => t.id === templateId) ||
    config.templates.find((t) => t.id === config.quickTemplateId) ||
    config.templates[0]

  const secretStatusMap = {}
  for (const route of config.routes) {
    if (route.provider !== 'local') {
      const secret = await getSecret(route.id)
      secretStatusMap[route.id] = Boolean(secret && secret.trim())
    }
  }
  const route = resolveEffectiveRoute(config, template, secretStatusMap)
  const context = buildVariableContext({
    draft,
    selectedText,
    agent,
    workspaceId,
    extraInstruction,
    variables: config.variables,
    variableOverrides
  })
  const systemParts = [
    config.globalSystemPrompt?.trim(),
    template?.systemPrompt?.trim(),
    template?.outputLanguage === 'zh'
      ? 'Always write the optimized prompt in Simplified Chinese.'
      : template?.outputLanguage === 'en'
        ? 'Always write the optimized prompt in English.'
        : ''
  ].filter(Boolean)
  const systemPrompt = systemParts.join('\n\n')
  const userPrompt = interpolateTemplate(template?.userPromptTemplate || '{{draft}}', context)

  if (route.provider !== 'local') {
    const apiKey = ((await getSecret(route.id)) || '').trim()
    const isLocalhost = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(
      route.baseUrl
    )
    if (!apiKey && !isLocalhost) {
      if (config.routingMode === 'llm' && !config.fallbackToLocalOnError) {
        throw new Error(`路由「${route.name}」尚未配置 API Key，请前往左侧 Prompt Optimizer 页面配置。`)
      }
    } else {
      try {
        const rawOut = await callLlmRoute({
          route,
          apiKey,
          systemPrompt,
          userPrompt,
          signal,
          onDelta: onStreamText
            ? (text) => void onStreamText(stripMarkdownCodeFence(text, draft))
            : undefined,
          fetchImpl
        })
        const optimizedText = stripMarkdownCodeFence(rawOut, draft)
        if (!optimizedText) {
          throw new Error('模型返回内容为空')
        }
        return {
          originalText: draft,
          optimizedText,
          diff: computeLineDiff(draft, optimizedText),
          templateId: template.id,
          templateName: template.name,
          engineUsed: 'llm',
          routeName: route.name,
          modelUsed: route.model,
          fallbackReason: null,
          durationMs: Date.now() - startedAt
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error
        }
        if (config.routingMode === 'llm' && !config.fallbackToLocalOnError) {
          throw error
        }
        const localText = buildLocalStructuredPrompt({
          draft,
          template,
          globalSystemPrompt: config.globalSystemPrompt,
          variables: config.variables,
          variableOverrides,
          extraInstruction,
          agent,
          selectedText,
          workspaceId
        })
        if (streamLocalChunks && onStreamText) {
          await streamTextChunks(localText, onStreamText, signal)
        }
        return {
          originalText: draft,
          optimizedText: localText,
          diff: computeLineDiff(draft, localText),
          templateId: template.id,
          templateName: template.name,
          engineUsed: 'local-fallback',
          routeName: DEFAULT_ROUTES[0].name,
          modelUsed: DEFAULT_ROUTES[0].model,
          fallbackReason: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - startedAt
        }
      }
    }
  }

  const localText = buildLocalStructuredPrompt({
    draft,
    template,
    globalSystemPrompt: config.globalSystemPrompt,
    variables: config.variables,
    variableOverrides,
    extraInstruction,
    agent,
    selectedText,
    workspaceId
  })
  if (streamLocalChunks && onStreamText) {
    await streamTextChunks(localText, onStreamText, signal)
  }
  return {
    originalText: draft,
    optimizedText: localText,
    diff: computeLineDiff(draft, localText),
    templateId: template.id,
    templateName: template.name,
    engineUsed: 'local',
    routeName: DEFAULT_ROUTES[0].name,
    modelUsed: DEFAULT_ROUTES[0].model,
    fallbackReason: null,
    durationMs: Date.now() - startedAt
  }
}
