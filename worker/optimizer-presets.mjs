// Default presets, variable definitions, route defaults, and config normalizers for Prompt Optimizer.

export const DEFAULT_GLOBAL_SYSTEM_PROMPT = [
  'You are an expert prompt engineer inside PMStudio.',
  'Rewrite the user draft into a clear, actionable, structured prompt for a coding or product AI agent.',
  'Rules:',
  '1. Preserve all file paths, symbol names, branch names, URLs, commands, and code blocks verbatim.',
  '2. Eliminate filler words and ambiguity; make scope, constraints, and expected output explicit.',
  '3. Match the primary language of the user draft unless the template explicitly specifies otherwise.',
  '4. Output ONLY the refined prompt text with no meta commentary or surrounding markdown code fence.'
].join('\n')

export const DEFAULT_TEMPLATES = [
  {
    id: 'concise',
    name: '精简指令',
    badge: '默认',
    description: '去除口语冗余，提炼为高信噪比、可直接执行的清晰指令。',
    outputLanguage: 'auto',
    routeId: '',
    systemPrompt:
      'Focus on maximum signal-to-noise ratio. Keep the prompt compact, direct, and imperative without losing any technical constraint or identifier.',
    userPromptTemplate:
      '目标：优化以下草稿为精简可执行的指令。\n{{#if extra}}附加要求：{{extra}}\n{{/if}}{{#if project_context}}项目背景：{{project_context}}\n{{/if}}原始草稿：\n{{draft}}',
    builtin: true
  },
  {
    id: 'architecture',
    name: '架构拆解',
    badge: '设计',
    description: '将需求拆分为背景范围、模块边界、数据流向、边界风险与验证计划。',
    outputLanguage: 'auto',
    routeId: '',
    systemPrompt:
      'Structure the request as an engineering design specification covering scope, module boundaries, data flow, failure modes, and verification.',
    userPromptTemplate:
      '目标：将以下需求草稿结构化为技术架构与实施拆解。\n{{#if extra}}附加关注点：{{extra}}\n{{/if}}{{#if project_context}}项目背景：{{project_context}}\n{{/if}}原始草稿：\n{{draft}}',
    builtin: true
  },
  {
    id: 'bug-triage',
    name: 'Bug 排查',
    badge: '排障',
    description: '补齐复现条件、预期与实际差异、隔离排查清单与回归守卫要求。',
    outputLanguage: 'auto',
    routeId: '',
    systemPrompt:
      'Transform the bug report into a systematic debugging prompt: symptom, reproduction steps, expected vs actual behavior, root-cause isolation, and regression verification.',
    userPromptTemplate:
      '目标：将以下问题描述整理为系统化 Bug 排查指令（先定位根因再修复并验证）。\n{{#if extra}}补充线索：{{extra}}\n{{/if}}{{#if project_context}}项目背景：{{project_context}}\n{{/if}}问题草稿：\n{{draft}}',
    builtin: true
  },
  {
    id: 'acceptance',
    name: '补充验收标准',
    badge: '验收',
    description: '明确交付边界、硬性约束与可测试的 Given/When/Then 验收标准。',
    outputLanguage: 'auto',
    routeId: '',
    systemPrompt:
      'Expand the draft with explicit scope, hard constraints, and testable Given/When/Then acceptance criteria.',
    userPromptTemplate:
      '目标：为以下任务补充交付物清单、约束条件与可验证的验收标准。\n{{#if extra}}重点验收项：{{extra}}\n{{/if}}{{#if output_style}}输出偏好：{{output_style}}\n{{/if}}原始草稿：\n{{draft}}',
    builtin: true
  }
]

export const DEFAULT_VARIABLES = [
  {
    key: 'project_context',
    label: '项目上下文',
    defaultValue: '',
    description: '常用技术栈、目录约定或团队规范，会在引用 {{project_context}} 的模板中自动注入。'
  },
  {
    key: 'output_style',
    label: '输出风格',
    defaultValue: '结论先行、可执行、附验证步骤',
    description: '控制提示词期望的交付风格与验证方式。'
  }
]

export const LAKALA_GATEWAY_ROUTE_ID = 'lakala-gateway'
export const LAKALA_GATEWAY_BASE_URL = 'https://aiagent.lakala.com/model-gateway/v1'
const LAKALA_GATEWAY_HOST = new URL(LAKALA_GATEWAY_BASE_URL).hostname.toLowerCase()

export function isLakalaGatewayBaseUrl(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    return false
  }
  try {
    return new URL(baseUrl).hostname.toLowerCase() === LAKALA_GATEWAY_HOST
  } catch {
    return false
  }
}

export const DEFAULT_ROUTES = [
  {
    id: 'local-builtin',
    name: '内置结构化引擎（零配置）',
    provider: 'local',
    baseUrl: '',
    model: 'local-structured-v1',
    timeoutMs: 20000,
    enabled: true
  },
  {
    id: LAKALA_GATEWAY_ROUTE_ID,
    name: '拉卡拉 AI 网关',
    provider: 'openai-completions',
    baseUrl: LAKALA_GATEWAY_BASE_URL,
    model: 'gpt-4o-mini',
    timeoutMs: 25000,
    enabled: false
  },
  {
    id: 'openai-custom',
    name: 'OpenAI 兼容接口',
    provider: 'openai-completions',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    timeoutMs: 25000,
    enabled: false
  },
  {
    id: 'anthropic-custom',
    name: 'Anthropic 兼容接口',
    provider: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514',
    timeoutMs: 25000,
    enabled: false
  }
]

export function createDefaultConfig() {
  return {
    version: 1,
    globalSystemPrompt: DEFAULT_GLOBAL_SYSTEM_PROMPT,
    quickTemplateId: 'concise',
    routingMode: 'auto', // 'auto' | 'llm' | 'local'
    defaultRouteId: 'local-builtin',
    streamingEnabled: true,
    fallbackToLocalOnError: true,
    templates: DEFAULT_TEMPLATES.map((item) => ({ ...item })),
    variables: DEFAULT_VARIABLES.map((item) => ({ ...item })),
    routes: DEFAULT_ROUTES.map((item) => ({ ...item }))
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanString(value, fallback = '', maxLength = 20000) {
  return typeof value === 'string' ? value.slice(0, maxLength) : fallback
}

function slugifyId(raw, fallback) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || fallback
}

export function normalizeTemplate(raw, index = 0) {
  const src = isPlainObject(raw) ? raw : {}
  const id = slugifyId(src.id, `template-${index + 1}`)
  const outputLanguage =
    src.outputLanguage === 'zh' || src.outputLanguage === 'en' ? src.outputLanguage : 'auto'
  return {
    id,
    name: cleanString(src.name, id, 80).trim() || id,
    badge: cleanString(src.badge, '', 24).trim(),
    description: cleanString(src.description, '', 300).trim(),
    outputLanguage,
    routeId: cleanString(src.routeId, '', 80).trim(),
    systemPrompt: cleanString(src.systemPrompt, '', 8000),
    userPromptTemplate: cleanString(
      src.userPromptTemplate,
      '{{#if extra}}附加要求：{{extra}}\n{{/if}}原始草稿：\n{{draft}}',
      8000
    ),
    builtin: src.builtin === true
  }
}

export function normalizeVariable(raw, index = 0) {
  const src = isPlainObject(raw) ? raw : {}
  const key =
    String(src.key || '')
      .trim()
      .replace(/[^a-zA-Z0-9_]/g, '_')
      .replace(/^_+|_+$/g, '') || `var_${index + 1}`
  return {
    key: key.slice(0, 48),
    label: cleanString(src.label, key, 64).trim() || key,
    defaultValue: cleanString(src.defaultValue, '', 2000),
    description: cleanString(src.description, '', 240).trim()
  }
}

export function normalizeRoute(raw, index = 0) {
  const src = isPlainObject(raw) ? raw : {}
  const id = slugifyId(src.id, `route-${index + 1}`)
  const provider =
    src.provider === 'anthropic-messages' || src.provider === 'openai-completions'
      ? src.provider
      : 'local'
  const timeoutRaw = Number(src.timeoutMs)
  const timeoutMs = Number.isFinite(timeoutRaw)
    ? Math.max(3000, Math.min(120000, Math.round(timeoutRaw)))
    : 25000
  return {
    id,
    name: cleanString(src.name, id, 80).trim() || id,
    provider,
    baseUrl: cleanString(src.baseUrl, '', 512).trim().replace(/\/+$/, ''),
    model: cleanString(src.model, '', 160).trim(),
    timeoutMs,
    enabled: src.enabled !== false
  }
}

export function normalizeConfig(raw) {
  const defaults = createDefaultConfig()
  if (!isPlainObject(raw)) {
    return defaults
  }
  const templatesRaw =
    Array.isArray(raw.templates) && raw.templates.length > 0 ? raw.templates : defaults.templates
  const seenTemplateIds = new Set()
  const templates = []
  for (const [index, entry] of templatesRaw.entries()) {
    const normalized = normalizeTemplate(entry, index)
    if (!seenTemplateIds.has(normalized.id)) {
      seenTemplateIds.add(normalized.id)
      templates.push(normalized)
    }
  }
  if (templates.length === 0) {
    templates.push(...defaults.templates)
  }

  const variablesRaw = Array.isArray(raw.variables) ? raw.variables : defaults.variables
  const seenVarKeys = new Set()
  const variables = []
  for (const [index, entry] of variablesRaw.entries()) {
    const normalized = normalizeVariable(entry, index)
    if (!seenVarKeys.has(normalized.key)) {
      seenVarKeys.add(normalized.key)
      variables.push(normalized)
    }
  }

  const routesRaw =
    Array.isArray(raw.routes) && raw.routes.length > 0 ? raw.routes : defaults.routes
  const seenRouteIds = new Set()
  const routes = []
  for (const [index, entry] of routesRaw.entries()) {
    const normalized = normalizeRoute(entry, index)
    if (!seenRouteIds.has(normalized.id)) {
      seenRouteIds.add(normalized.id)
      routes.push(normalized)
    }
  }
  if (!routes.some((route) => route.provider === 'local')) {
    routes.unshift({ ...DEFAULT_ROUTES[0] })
  }

  const routingMode =
    raw.routingMode === 'llm' || raw.routingMode === 'local' ? raw.routingMode : 'auto'
  const quickTemplateId = templates.some((t) => t.id === raw.quickTemplateId)
    ? raw.quickTemplateId
    : templates[0].id
  const defaultRouteId = routes.some((r) => r.id === raw.defaultRouteId)
    ? raw.defaultRouteId
    : routes[0].id

  return {
    version: 1,
    globalSystemPrompt: cleanString(raw.globalSystemPrompt, defaults.globalSystemPrompt, 12000),
    quickTemplateId,
    routingMode,
    defaultRouteId,
    streamingEnabled: raw.streamingEnabled !== false,
    fallbackToLocalOnError: raw.fallbackToLocalOnError !== false,
    templates,
    variables,
    routes
  }
}
