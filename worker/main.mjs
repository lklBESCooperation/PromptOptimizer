import {
  callLlmRoute,
  createDefaultConfig,
  normalizeConfig,
  optimizePromptWithRouting
} from './optimizer-core.mjs'

const STORAGE_CONFIG_KEY = 'promptOptimizer.config.v1'
const SECRET_PREFIX = 'promptOptimizer.routeKey.'

function maskSecretPreview(secret) {
  const trimmed = String(secret || '').trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.length <= 8) {
    return '••••••••'
  }
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`
}

/** @type {import('orca/worker').Activate} */
export default async function activate(orca) {
  async function loadConfig() {
    const raw = await orca.storage.get(STORAGE_CONFIG_KEY)
    return normalizeConfig(raw)
  }

  async function readSecretStatus(config) {
    const status = {}
    for (const route of config.routes) {
      if (route.provider === 'local') {
        continue
      }
      const secret = await orca.secrets.get(`${SECRET_PREFIX}${route.id}`)
      const trimmed = typeof secret === 'string' ? secret.trim() : ''
      status[route.id] = {
        configured: trimmed.length > 0,
        preview: maskSecretPreview(trimmed)
      }
    }
    return status
  }

  const getRouteSecret = (routeId) => orca.secrets.get(`${SECRET_PREFIX}${routeId}`)

  // One-click in-place streaming optimization in chat composer
  orca.composer.handle('quick-optimize', async (ctx) => {
    const config = await loadConfig()
    const hasPartialSelection =
      typeof ctx.selectedText === 'string' &&
      ctx.selectedText.trim().length > 0 &&
      ctx.selectedText.length < ctx.draft.length
    const sourceText = hasPartialSelection ? ctx.selectedText : ctx.draft
    const target = hasPartialSelection ? 'selection' : 'all'

    let lastPreviewAt = 0
    let lastPreviewText = ''

    const pushPreview = async (text) => {
      if (ctx.signal.aborted || !config.streamingEnabled) {
        return
      }
      const now = Date.now()
      if (text === lastPreviewText || now - lastPreviewAt < 40) {
        return
      }
      lastPreviewAt = now
      lastPreviewText = text
      try {
        await orca.composer.setStreamingPreview({
          actionSessionId: ctx.actionSessionId,
          text,
          done: false
        })
      } catch {
        // Ignore transient preview errors while cancelled or composing
      }
    }

    const result = await optimizePromptWithRouting({
      config,
      templateId: config.quickTemplateId,
      draft: sourceText,
      selectedText: ctx.selectedText,
      agent: ctx.agent,
      workspaceId: ctx.workspaceId,
      getSecret: getRouteSecret,
      signal: ctx.signal,
      onStreamText: config.streamingEnabled ? pushPreview : undefined,
      streamLocalChunks: config.streamingEnabled
    })

    if (ctx.signal.aborted) {
      return { cancelled: true }
    }

    await orca.composer.replaceDraft({
      actionSessionId: ctx.actionSessionId,
      text: result.optimizedText,
      target,
      selection: 'end',
      recordUndo: true
    })

    return {
      applied: true,
      templateId: result.templateId,
      engineUsed: result.engineUsed,
      modelUsed: result.modelUsed
    }
  })

  // RPC endpoints shared by Popover & Full-Page Config Workbench
  orca.panels.handle('optimizer.getState', async () => {
    const config = await loadConfig()
    const secretStatus = await readSecretStatus(config)
    return { config, secretStatus }
  })

  orca.panels.handle('optimizer.saveConfig', async (input) => {
    const payload = typeof input === 'object' && input !== null ? input : {}
    const nextConfig = normalizeConfig(payload.config ?? payload)
    await orca.storage.set(STORAGE_CONFIG_KEY, nextConfig)

    if (payload.secretUpdates && typeof payload.secretUpdates === 'object') {
      for (const [routeId, rawSecret] of Object.entries(payload.secretUpdates)) {
        const keyName = `${SECRET_PREFIX}${routeId}`
        if (rawSecret === null || rawSecret === '') {
          await orca.secrets.delete(keyName)
        } else if (typeof rawSecret === 'string' && rawSecret.trim()) {
          await orca.secrets.set(keyName, rawSecret.trim())
        }
      }
    }

    const secretStatus = await readSecretStatus(nextConfig)
    orca.panels.post('optimizer.configChanged', { config: nextConfig, secretStatus })
    return { config: nextConfig, secretStatus }
  })

  orca.panels.handle('optimizer.resetDefaults', async () => {
    const current = await loadConfig()
    const defaults = createDefaultConfig()
    // Preserve user's non-builtin route settings unless full reset requested
    const nextConfig = normalizeConfig({
      ...defaults,
      routes: current.routes
    })
    await orca.storage.set(STORAGE_CONFIG_KEY, nextConfig)
    const secretStatus = await readSecretStatus(nextConfig)
    orca.panels.post('optimizer.configChanged', { config: nextConfig, secretStatus })
    return { config: nextConfig, secretStatus }
  })

  orca.panels.handle('optimizer.preview', async (input) => {
    const payload = typeof input === 'object' && input !== null ? input : {}
    const config = await loadConfig()
    const result = await optimizePromptWithRouting({
      config,
      templateId: typeof payload.templateId === 'string' ? payload.templateId : config.quickTemplateId,
      draft: typeof payload.draft === 'string' ? payload.draft : '',
      selectedText: typeof payload.selectedText === 'string' ? payload.selectedText : '',
      agent: typeof payload.agent === 'string' ? payload.agent : null,
      workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : null,
      extraInstruction: typeof payload.extraInstruction === 'string' ? payload.extraInstruction : '',
      variableOverrides:
        typeof payload.variableOverrides === 'object' && payload.variableOverrides !== null
          ? payload.variableOverrides
          : {},
      getSecret: getRouteSecret
    })
    return result
  })

  orca.panels.handle('optimizer.testRoute', async (input) => {
    const payload = typeof input === 'object' && input !== null ? input : {}
    const config = await loadConfig()
    const route = config.routes.find((r) => r.id === payload.routeId)
    if (!route) {
      return { ok: false, message: '未找到指定模型路由' }
    }
    if (route.provider === 'local') {
      return { ok: true, latencyMs: 1, model: route.model, message: '内置结构化引擎始终就绪（零配置离线可用）' }
    }
    const candidateKey =
      typeof payload.apiKey === 'string' && payload.apiKey.trim()
        ? payload.apiKey.trim()
        : ((await getRouteSecret(route.id)) || '').trim()
    const effectiveRoute = {
      ...route,
      baseUrl:
        typeof payload.baseUrl === 'string' && payload.baseUrl.trim()
          ? payload.baseUrl.trim().replace(/\/+$/, '')
          : route.baseUrl,
      model:
        typeof payload.model === 'string' && payload.model.trim()
          ? payload.model.trim()
          : route.model,
      provider:
        payload.provider === 'anthropic-messages' || payload.provider === 'openai-completions'
          ? payload.provider
          : route.provider
    }
    const startedAt = Date.now()
    const text = await callLlmRoute({
      route: effectiveRoute,
      apiKey: candidateKey,
      systemPrompt: 'Respond concisely.',
      userPrompt: 'Reply with OK.'
    })
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      model: effectiveRoute.model,
      message: `连接成功：${String(text).trim().slice(0, 60)}`
    }
  })
}
