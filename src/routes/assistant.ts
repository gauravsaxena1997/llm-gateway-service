import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { authMiddleware } from '../middleware/auth.js'
import { allowAssistantInput } from '../providers/assistant-moderation.js'
import { logger } from '../logger.js'
import { finishedVoice, openVoice, voiceSessions } from '../providers/live-assistant.js'

export const assistantRouter = Router()
const models = { text: 'gpt-6-luna', voice: 'gpt-live-1.1' }
const tenant = z.string().regex(/^[A-Z0-9_]{1,64}$/)
const textInput = z.object({
  appId: tenant, instructions: z.string().max(25_000),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(4000) })).min(1).max(16),
}).strict()
const voiceInput = z.object({
  appId: tenant, sdp: z.string().startsWith('v=0').max(24_000),
  instructions: z.string().max(8000), language: z.enum(['en', 'hinglish']), seconds: z.number().int().min(1).max(300),
}).strict()
const controlInput = z.object({
  appId: tenant, sessionId: z.string().uuid(),
  operation: z.enum(['poll', 'reply', 'close']), cursor: z.number().int().nonnegative().default(0),
  delegationId: z.string().max(128).optional(), text: z.string().max(1500).optional(),
}).strict()
function providerBase() {
  const liveBase = 'https://api.openai.com/v1'
  if (process.env.NODE_ENV === 'production') return liveBase
  const mockBase = process.env.ASSISTANT_OPENAI_TEST_BASE_URL
  if (!mockBase) return process.env.ASSISTANT_LOCAL_LIVE_PROVIDER === 'true' ? liveBase : undefined
  try {
    const url = new URL(mockBase)
    if (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) &&
        !url.username && !url.password && !url.search && !url.hash) {
      return url.href.replace(/\/$/, '')
    }
  } catch {
    return undefined
  }
}
const base = providerBase()
const voiceEnabled = process.env.NODE_ENV !== 'production' || process.env.ASSISTANT_VOICE_ENABLED === 'true'
let streaming = 0

function estimateTextUsd(usage: { input_tokens?: number; output_tokens?: number;
  input_tokens_details?: { cached_tokens?: number } } | undefined) {
  if (typeof usage?.input_tokens !== 'number' || typeof usage.output_tokens !== 'number') return undefined
  const cached = usage.input_tokens_details?.cached_tokens ?? 0
  return ((usage.input_tokens - cached) * 0.05 + cached * 0.005 + usage.output_tokens * 0.25) / 1_000_000
}

function keyFor(client: string | undefined, appId: string) {
  if (client !== process.env.ASSISTANT_GATEWAY_CLIENT_ID || !client) return
  return process.env['OPENAI_API_KEY_' + appId] ?? process.env['OPENAI_API_KEY_' + client] ?? process.env.OPENAI_API_KEY
}

assistantRouter.post('/assistant/text', authMiddleware, async (req, res) => {
  const parsed = textInput.safeParse(req.body)
  if (!parsed.success) return void res.sendStatus(400)
  const { appId, messages, instructions } = parsed.data
  const key = keyFor(req.gatewayClientId, appId)
  if (!key) return void res.sendStatus(403)
  if (!base) return void res.sendStatus(503)
  if (streaming >= 10) return void res.sendStatus(429)

  const abort = new AbortController()
  res.once('close', () => abort.abort())
  streaming++
  try {
    const latest = messages.filter(message => message.role === 'user').at(-1)
    if (!await allowAssistantInput(base, key, latest?.content ?? '', abort.signal)) return void res.sendStatus(422)
    const upstream = await fetch(base + '/responses', {
      method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)]),
      body: JSON.stringify({ model: models.text, instructions, input: messages, store: false, stream: true, max_output_tokens: 300 }),
    })
    if (!upstream.ok || !upstream.body) {
      logger.warn({ appId, status: upstream.status, providerRequestId: upstream.headers.get('x-request-id') }, 'assistant_text_rejected')
      return void res.sendStatus(upstream.status === 429 ? 429 : 502)
    }
    res.set({ 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
    res.flushHeaders()
    const reader = upstream.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    let completed = false
    try {
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        buffer += next.value.replaceAll('\r', '')
        if (buffer.length > 1_000_000) throw new Error('Provider frame exceeded limit')
        const frames = buffer.split('\n\n')
        buffer = frames.pop() ?? ''
        for (const frame of frames) {
          const payload = frame.split('\n').find(line => line.startsWith('data: '))
          if (!payload || payload === 'data: [DONE]') continue
          const event = JSON.parse(payload.slice(6))
          if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
            res.write(JSON.stringify({ delta: event.delta }) + '\n')
          }
          if (event.type === 'response.completed') {
            completed = true
            logger.info({ appId, feature: 'assistant_text', model: models.text,
              providerRequestId: upstream.headers.get('x-request-id'), usage: event.response?.usage,
              estimatedUsd: estimateTextUsd(event.response?.usage) }, 'openai_usage')
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
    res.end(JSON.stringify(completed ? { done: true } : { error: 'incomplete' }) + '\n')
  } catch {
    if (!res.headersSent) res.sendStatus(502)
    else res.end('{"error":"unavailable"}\n')
  } finally {
    streaming--
  }
})

assistantRouter.post('/assistant/voice', authMiddleware, async (req, res) => {
  if (!voiceEnabled) return void res.sendStatus(404)
  const parsed = voiceInput.safeParse(req.body)
  if (!parsed.success) return void res.sendStatus(400)
  const key = keyFor(req.gatewayClientId, parsed.data.appId)
  if (!key) return void res.sendStatus(403)
  if (!base) return void res.sendStatus(503)
  try {
    const result = await openVoice(base, key, models.voice, randomUUID(), parsed.data)
    if (!result) return void res.sendStatus(429)
    if (res.destroyed) {
      void result.session.close()
      return
    }
    res.json({ sessionId: result.id, sdp: result.sdp })
  } catch {
    res.sendStatus(502)
  }
})

assistantRouter.post('/assistant/voice/control', authMiddleware, async (req, res) => {
  if (!voiceEnabled) return void res.sendStatus(404)
  const parsed = controlInput.safeParse(req.body)
  if (!parsed.success) return void res.sendStatus(400)
  const { appId, sessionId, operation, cursor, delegationId, text } = parsed.data
  if (!keyFor(req.gatewayClientId, appId)) return void res.sendStatus(403)
  const session = voiceSessions.get(sessionId)
  if (!session || session.appId !== appId) {
    const ended = finishedVoice(sessionId, appId)
    if (!ended) return void res.sendStatus(404)
    return void res.json({ closed: true, events: [], usedSeconds: ended.usedSeconds })
  }
  if (operation === 'poll') return void res.json(session.poll(cursor))
  if (operation === 'reply') {
    if (!delegationId || !text || !session.reply(delegationId, text)) return void res.sendStatus(409)
  } else {
    await session.close()
  }
  res.json({ ok: true, usedSeconds: finishedVoice(sessionId, appId)?.usedSeconds })
})
