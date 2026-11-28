// Streaming SSE / OpenAI / Anthropic LLM transport helpers for Prompt Optimizer.
import { isLakalaGatewayBaseUrl, LAKALA_GATEWAY_ROUTE_ID } from './optimizer-presets.mjs'

async function consumeSseStream(response, onEvent, signal) {
  const reader = response.body?.getReader()
  if (!reader) {
    return false
  }
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined)
        throw new Error('aborted')
      }
      const { value, done } = await reader.read()
      if (done) {
        break
      }
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith('data:')) {
          continue
        }
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') {
          continue
        }
        try {
          onEvent(JSON.parse(payload))
        } catch {
          // Ignore partial or non-JSON keepalive SSE frames
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
  return true
}

export async function callLlmRoute({
  route,
  apiKey = '',
  systemPrompt,
  userPrompt,
  signal,
  onDelta,
  fetchImpl = globalThis.fetch
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch API is unavailable in plugin worker')
  }
  if (!route.baseUrl || !route.model) {
    throw new Error(`模型路由「${route.name}」缺少 Base URL 或 Model 配置`)
  }
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason)
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
  }
  const timeoutTimer = setTimeout(
    () => controller.abort(new Error('timeout')),
    route.timeoutMs || 25000
  )

  try {
    const stream = typeof onDelta === 'function'
    if (route.provider === 'anthropic-messages') {
      const endpoint = route.baseUrl.endsWith('/messages')
        ? route.baseUrl
        : `${route.baseUrl}/messages`
      const isLakalaGateway =
        route.id === LAKALA_GATEWAY_ROUTE_ID || isLakalaGatewayBaseUrl(route.baseUrl)
      const headers = {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(apiKey
          ? {
              'x-api-key': apiKey,
              ...(isLakalaGateway ? { authorization: `Bearer ${apiKey}` } : {})
            }
          : {})
      }
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: route.model,
          max_tokens: 2048,
          system: systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
          stream
        })
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(
          `Anthropic HTTP ${response.status}: ${detail.slice(0, 240) || response.statusText}`
        )
      }
      const ctype = response.headers?.get('content-type') || ''
      if (stream && ctype.includes('text/event-stream')) {
        let acc = ''
        await consumeSseStream(
          response,
          (evt) => {
            const delta = evt?.delta?.text
            if (typeof delta === 'string' && delta.length > 0) {
              acc += delta
              onDelta(acc)
            }
          },
          controller.signal
        )
        return acc
      }
      const json = await response.json()
      const text = Array.isArray(json?.content)
        ? json.content.map((part) => part?.text || '').join('')
        : ''
      if (stream && text) {
        onDelta(text)
      }
      return text
    }

    // OpenAI-compatible chat/completions
    const endpoint = route.baseUrl.endsWith('/chat/completions')
      ? route.baseUrl
      : `${route.baseUrl}/chat/completions`
    const headers = {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
    }
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: route.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        stream
      })
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`HTTP ${response.status}: ${detail.slice(0, 240) || response.statusText}`)
    }
    const ctype = response.headers?.get('content-type') || ''
    if (stream && ctype.includes('text/event-stream')) {
      let acc = ''
      await consumeSseStream(
        response,
        (evt) => {
          const delta = evt?.choices?.[0]?.delta?.content
          if (typeof delta === 'string' && delta.length > 0) {
            acc += delta
            onDelta(acc)
          }
        },
        controller.signal
      )
      return acc
    }
    const json = await response.json()
    const text = json?.choices?.[0]?.message?.content || ''
    if (stream && text) {
      onDelta(text)
    }
    return text
  } finally {
    clearTimeout(timeoutTimer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export async function streamTextChunks(fullText, onChunk, signal, intervalMs = 18) {
  const text = String(fullText || '')
  if (!text || typeof onChunk !== 'function') {
    return
  }
  const step = Math.max(8, Math.ceil(text.length / 14))
  for (let cursor = step; cursor < text.length; cursor += step) {
    if (signal?.aborted) {
      throw new Error('aborted')
    }
    await onChunk(text.slice(0, cursor))
    if (intervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
  }
  if (signal?.aborted) {
    throw new Error('aborted')
  }
  await onChunk(text)
}
