import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildLocalStructuredPrompt,
  callLlmRoute,
  computeLineDiff,
  createDefaultConfig,
  interpolateTemplate,
  normalizeConfig,
  optimizePromptWithRouting,
  stripMarkdownCodeFence
} from '../worker/optimizer-core.mjs'
import {
  isLakalaGatewayBaseUrl,
  LAKALA_GATEWAY_BASE_URL,
  LAKALA_GATEWAY_ROUTE_ID
} from '../worker/optimizer-presets.mjs'

describe('Prompt Optimizer core engine', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('interpolates variables in a single pass without recursive substitution', () => {
    const out = interpolateTemplate(
      'Draft: {{draft}}{{#if extra}} | Focus: {{extra}}{{/if}}{{#if missing}} | Hidden{{/if}}',
      {
        draft: 'Keep {{extra}} literal',
        extra: 'concurrency'
      }
    )
    expect(out).toBe('Draft: Keep {{extra}} literal | Focus: concurrency')
  })

  it('normalizes persisted configs while preserving defaults and custom templates', () => {
    const config = normalizeConfig({
      quickTemplateId: 'custom-review',
      templates: [
        ...createDefaultConfig().templates,
        {
          id: 'custom-review',
          name: '代码审查',
          userPromptTemplate: 'Review:\n{{draft}}'
        }
      ],
      variables: [{ key: 'team style!', label: '风格', defaultValue: '简洁' }]
    })
    expect(config.quickTemplateId).toBe('custom-review')
    expect(config.templates.map((t) => t.id)).toContain('custom-review')
    expect(config.variables[0]?.key).toBe('team_style')
    expect(config.routes.some((r) => r.provider === 'local')).toBe(true)
  })

  it('produces structured prompts across presets and preserves technical identifiers', () => {
    const config = createDefaultConfig()
    const draft =
      '帮我看看 src/main/plugins/bootstrap/plugin-bundled-approval.ts 为什么没有自动启用'
    const bugTpl = config.templates.find((t) => t.id === 'bug-triage')
    expect(bugTpl).toBeDefined()
    const result = buildLocalStructuredPrompt({
      draft,
      template: bugTpl,
      variables: config.variables,
      extraInstruction: '注意保留禁用态行为'
    })
    expect(result).toContain('src/main/plugins/bootstrap/plugin-bundled-approval.ts')
    expect(result).toContain('补充线索：注意保留禁用态行为')
    expect(result).toContain('复现与隔离')
  })

  it('computes accurate line diffs and strips redundant outer code fences', () => {
    const diff = computeLineDiff('a\nb\nc', 'a\nx\nc\nd')
    expect(diff.stats).toEqual({ added: 2, removed: 1, unchanged: 2 })
    expect(stripMarkdownCodeFence('```markdown\n# Prompt\nLine 1\n```', 'raw draft')).toBe(
      '# Prompt\nLine 1'
    )
    expect(stripMarkdownCodeFence('```ts\nconst x = 1\n```', '```ts\nconst x = 0\n```')).toBe(
      '```ts\nconst x = 1\n```'
    )
  })

  it('routes to configured OpenAI-compatible LLM and falls back safely on error in auto mode', async () => {
    const config = normalizeConfig({
      routingMode: 'auto',
      defaultRouteId: 'openai-custom',
      fallbackToLocalOnError: true
    })

    const llmOut = await optimizePromptWithRouting({
      config,
      templateId: 'concise',
      draft: '帮我写个登录表单校验',
      getSecret: async () => 'sk-test-123',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '## Goal\nImplement login form validation.' } }]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    })
    expect(llmOut.engineUsed).toBe('llm')
    expect(llmOut.optimizedText).toBe('## Goal\nImplement login form validation.')

    const fallbackOut = await optimizePromptWithRouting({
      config,
      templateId: 'acceptance',
      draft: '帮我加个导出CSV按钮',
      getSecret: async () => 'sk-test-123',
      fetchImpl: async () => new Response('upstream error', { status: 502 })
    })
    expect(fallbackOut.engineUsed).toBe('local-fallback')
    expect(fallbackOut.fallbackReason).toContain('502')
    expect(fallbackOut.optimizedText).toContain('验收标准')
  })

  it('propagates abort signal cleanly without swallowing cancellation', async () => {
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    const config = normalizeConfig({
      routingMode: 'llm',
      defaultRouteId: 'openai-custom',
      fallbackToLocalOnError: true
    })
    await expect(
      optimizePromptWithRouting({
        config,
        templateId: 'concise',
        draft: 'test',
        getSecret: async () => 'sk-test',
        signal: controller.signal,
        fetchImpl: async (_url, init) => {
          if (init?.signal?.aborted) {
            throw new Error('aborted')
          }
          return new Response('{}', { status: 200 })
        }
      })
    ).rejects.toThrow()
  })

  it('routes lakala-gateway with client API key over HTTP (streaming and anthropic-messages) without leaking share token', async () => {
    const defaults = createDefaultConfig()
    const presetLakala = defaults.routes.find((r) => r.id === 'lakala-gateway')
    expect(presetLakala).toMatchObject({
      id: 'lakala-gateway',
      provider: 'openai-completions',
      baseUrl: 'https://aiagent.lakala.com/model-gateway/v1'
    })

    const received = []
    const server = createServer((req, res) => {
      received.push({
        url: req.url ?? '',
        auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
        xApiKey: typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : undefined
      })
      if (req.url === '/model-gateway/v1/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: {"choices":[{"delta":{"content":"优化后"}}]}\n\n')
        res.write('data: {"choices":[{"delta":{"content":"提示词"}}]}\n\n')
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (req.url === '/model-gateway/v1/messages') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ content: [{ type: 'text', text: 'OK' }] }))
        return
      }
      res.writeHead(404).end()
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    vi.stubEnv('ORCA_CLOUD_AUTH_TOKEN', 'ABCDefgh123456789')

    try {
      const clientKey = 'sk-lakala-optimizer-client-key'
      const config = normalizeConfig({
        routingMode: 'llm',
        defaultRouteId: 'lakala-gateway',
        fallbackToLocalOnError: false,
        routes: defaults.routes.map((route) =>
          route.id === 'lakala-gateway'
            ? { ...route, baseUrl: `http://127.0.0.1:${port}/model-gateway/v1` }
            : route
        )
      })
      const streamed = []
      const optimized = await optimizePromptWithRouting({
        config,
        templateId: 'concise',
        draft: '优化登录校验逻辑',
        getSecret: async (routeId) => (routeId === 'lakala-gateway' ? clientKey : null),
        onStreamText: (text) => streamed.push(text)
      })
      expect(optimized.engineUsed).toBe('llm')
      expect(optimized.optimizedText).toBe('优化后提示词')
      expect(streamed).toEqual(['优化后', '优化后提示词'])

      const tested = await callLlmRoute({
        route: {
          id: 'lakala-gateway',
          name: '拉卡拉 AI 网关',
          provider: 'anthropic-messages',
          baseUrl: `http://127.0.0.1:${port}/model-gateway/v1`,
          model: 'claude-sonnet-4-6',
          timeoutMs: 10000
        },
        apiKey: clientKey,
        systemPrompt: 'Respond concisely.',
        userPrompt: 'Reply with OK.'
      })
      expect(tested).toBe('OK')

      expect(received).toEqual([
        {
          url: '/model-gateway/v1/chat/completions',
          auth: `Bearer ${clientKey}`,
          xApiKey: undefined
        },
        {
          url: '/model-gateway/v1/messages',
          auth: `Bearer ${clientKey}`,
          xApiKey: clientKey
        }
      ])
    } finally {
      await new Promise((resolve) => server.close(() => resolve()))
    }
  })

  it('recognizes Lakala gateway URLs strictly by hostname via shared helper', () => {
    expect(LAKALA_GATEWAY_ROUTE_ID).toBe('lakala-gateway')
    expect(isLakalaGatewayBaseUrl(LAKALA_GATEWAY_BASE_URL)).toBe(true)
    expect(isLakalaGatewayBaseUrl('https://AIAGENT.LAKALA.COM/model-gateway/v1')).toBe(true)
    expect(isLakalaGatewayBaseUrl('https://evil-aiagent.lakala.com.example/v1')).toBe(false)
    expect(isLakalaGatewayBaseUrl('not-a-url')).toBe(false)
  })
})
