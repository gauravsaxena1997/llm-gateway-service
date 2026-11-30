import { Router } from 'express'
import { z } from 'zod'
import { authMiddleware } from '../middleware/auth.js'
import { CerebrasProviderError, inferWithCerebras, streamWithCerebras } from '../providers/cerebras.js'
import { inferWithOllama, OllamaProviderError, streamWithOllama } from '../providers/ollama.js'
import { env } from '../config/env.js'
import { selectOpenAIRoute } from '../config/openai.js'
import { inferWithOpenAI } from '../providers/openai.js'
import { OpenAIProviderError } from '../providers/openai-format.js'

const maxImageBase64Characters = 6_000_000

const messageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string().min(1),
  toolCallId: z.string().min(1).optional(),
  images: z.array(z.string().min(16).max(maxImageBase64Characters)).min(1).max(1).optional(),
})

const toolSchema = z.object({
  type: z.literal('function'),
  function: z.object({
    name: z.string().min(1),
    description: z.string().min(1),
    parameters: z.record(z.unknown()),
  }),
})

const inferSchema = z.object({
  appId: z.string().min(1).optional(),
  provider: z.enum(['cerebras', 'ollama', 'openai']).optional(),
  model: z.string().min(1).optional(),
  messages: z.array(messageSchema).min(1),
  tools: z.array(toolSchema).optional(),
  responseFormat: z.record(z.unknown()).optional(),
  maxTokens: z.number().int().positive().max(16384).optional(),
  temperature: z.number().min(0).max(2).optional(),
  metadata: z.record(z.unknown()).optional(),
  stream: z.boolean().optional().default(false),
}).superRefine((body, context) => {
  for (const [index, message] of body.messages.entries()) {
    if (message.images && message.role !== 'user') {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Images are only allowed on user messages', path: ['messages', index, 'images'] })
    }
  }
})

export const inferRouter = Router()

inferRouter.post('/infer', authMiddleware, async (req, res) => {
  const parsed = inferSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      requestId: req.requestId,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid request body',
      },
    })
  }

  const body = parsed.data
  const appId = req.gatewayClientId
  if (!appId) return res.sendStatus(401)
  const openAIRoute = selectOpenAIRoute(env.openAIProjects, appId, body)
  if (body.provider === 'openai') {
    if (!openAIRoute) {
      return res.status(403).json({
        success: false,
        requestId: req.requestId,
        error: { code: 'OPENAI_NOT_ALLOWED', message: 'OpenAI is unavailable for this client or request' },
      })
    }
    if (body.model && body.model !== openAIRoute.model) {
      return res.status(400).json({
        success: false,
        requestId: req.requestId,
        error: { code: 'VALIDATION_ERROR', message: 'OpenAI model is not allowed for this client' },
      })
    }
  }

  const provider = openAIRoute ? 'openai' : body.provider || env.providerDefault
  try {
    if (body.stream) {
      res.status(200)
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      res.setHeader('Cache-Control', 'no-cache, no-transform')
      res.setHeader('Connection', 'keep-alive')
      res.flushHeaders()
      const write = (event: string, payload: Record<string, unknown>) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
      }
      try {
        const stream = provider === 'ollama' ? streamWithOllama(body) : streamWithCerebras(body)
        for await (const delta of stream) write('delta', { text: delta })
        write('done', { success: true, requestId: req.requestId, appId, provider })
        res.end()
        return
      } catch (streamError) {
        const message = streamError instanceof Error ? streamError.message : 'Streaming provider failed'
        write('error', { code: 'PROVIDER_ERROR', message })
        res.end()
        return
      }
    }

    const result = openAIRoute
      ? await inferWithOpenAI(body, openAIRoute, { clientId: appId, requestId: req.requestId })
      : provider === 'ollama' ? await inferWithOllama(body) : await inferWithCerebras(body)
    const model = openAIRoute?.model ?? (body.model || (provider === 'ollama' ? env.ollamaModel : env.cerebrasModel))

    return res.json({
      success: true,
      requestId: req.requestId,
      appId,
      provider,
      model,
      output: {
        text: result.content,
        json: null,
        toolCalls: result.toolCalls,
      },
      usage: result.usage,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    const providerError = error instanceof CerebrasProviderError || error instanceof OllamaProviderError ||
      error instanceof OpenAIProviderError ? error : undefined
    const status =
      providerError
        ? providerError.status
        : message.includes('HTTP 429')
          ? 429
          : message.includes('HTTP 5')
            ? 502
            : 500
    const retryable = providerError?.retryable ?? (status === 429 || status >= 500)

    return res.status(status).json({
      success: false,
      requestId: req.requestId,
        error: {
          code: 'PROVIDER_ERROR',
          message,
          retryable,
          retryAfterMs: error instanceof OllamaProviderError ? error.retryAfterMs : undefined,
        },
    })
  }
})
