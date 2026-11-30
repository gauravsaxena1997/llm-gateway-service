import { z } from 'zod'
import { env } from '../config/env.js'
import type { OpenAIRoute } from '../config/openai.js'
import { logger } from '../logger.js'
import type { InferRequestBody, InferResponse } from '../types.js'
import { buildOpenAIInput, OpenAIProviderError, unwrapHashtagResult } from './openai-format.js'

const tokenCount = z.number().int().nonnegative()
const usageSchema = z.object({
  input_tokens: tokenCount,
  input_tokens_details: z.object({ cached_tokens: tokenCount }).nullish(),
  output_tokens: tokenCount,
  total_tokens: tokenCount,
})

const responseSchema = z.object({
  status: z.string(),
  output: z.array(z.object({
    type: z.string(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  })),
})

function upstreamError(status: number, code?: string) {
  const quota = code === 'insufficient_quota' || code === 'organization_spend_limit_exceeded' ||
    code === 'project_spend_limit_exceeded' || code === 'organization_usage_limit_exceeded'
  if (status === 429 && !quota) return new OpenAIProviderError('OpenAI rate limit reached', 429, true)
  if (status === 402 || quota) return new OpenAIProviderError('OpenAI credit or spend limit reached', 402, false)
  return new OpenAIProviderError(`OpenAI request failed (HTTP ${status})`, 502, status >= 500)
}

function readOutput(raw: unknown): string {
  const response = responseSchema.safeParse(raw)
  if (!response.success || response.data.status !== 'completed') {
    throw new OpenAIProviderError('OpenAI did not complete inference', 502, false)
  }
  const parts = response.data.output.flatMap((item) => item.type === 'message' ? item.content ?? [] : [])
  const text = parts.filter((part) => part.type === 'output_text').map((part) => part.text ?? '').join('')
  if (parts.some((part) => part.type === 'refusal') || !text.trim()) {
    throw new OpenAIProviderError('OpenAI returned no usable text', 502, false)
  }
  return text
}

const usageEnvelope = z.object({ usage: usageSchema })
const errorEnvelope = z.object({ error: z.object({ code: z.string().optional() }) })

export async function inferWithOpenAI(
  body: InferRequestBody,
  route: OpenAIRoute,
  context: { clientId: string; requestId?: string },
): Promise<InferResponse> {
  const started = Date.now()
  const { input, text, unwrap } = buildOpenAIInput(body, route)
  const timeoutMs = Math.min(env.requestTimeoutMs,
    route.stage === 'generation' ? 43_000 : route.feature === 'menu-import' ? 115_000 : 28_000)
  const signal = AbortSignal.timeout(timeoutMs)
  let response: Response
  try {
    response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${route.apiKey}`,
        'OpenAI-Project': route.projectId,
      },
      body: JSON.stringify({
        model: route.model,
        input,
        text,
        max_output_tokens: body.maxTokens ?? 1024,
        temperature: body.temperature,
        reasoning: { effort: 'none' },
        service_tier: 'default',
        store: false,
      }),
      signal,
    })
  } catch {
    throw new OpenAIProviderError(signal.aborted ? 'OpenAI request timed out' : 'OpenAI connection failed',
      signal.aborted ? 504 : 502, true)
  }
  const raw: unknown = await response.json().catch(() => null)
  if (signal.aborted) throw new OpenAIProviderError('OpenAI request timed out', 504, true)
  const details = errorEnvelope.safeParse(raw)
  if (!response.ok) throw upstreamError(response.status, details.success ? details.data.error.code : undefined)

  const parsedUsage = usageEnvelope.safeParse(raw)
  const usage = parsedUsage.success ? parsedUsage.data.usage : undefined
  const cachedInputTokens = usage ? Math.min(usage.input_tokens, usage.input_tokens_details?.cached_tokens ?? 0) : undefined
  // Luna Standard USD per million tokens: uncached input $0.10, cached input $0.01, output $0.50.
  const estimatedCostNanoUsd = usage && cachedInputTokens !== undefined
    ? (usage.input_tokens - cachedInputTokens) * 100 + cachedInputTokens * 10 + usage.output_tokens * 500
    : undefined
  logger.info({
    ...context,
    projectId: route.projectId,
    feature: route.feature,
    stage: route.stage,
    model: route.model,
    openAIRequestId: response.headers.get('x-request-id'),
    inputTokens: usage?.input_tokens,
    cachedInputTokens,
    outputTokens: usage?.output_tokens,
    estimatedCostUsd: estimatedCostNanoUsd === undefined ? undefined : estimatedCostNanoUsd / 1_000_000_000,
    latencyMs: Date.now() - started,
  }, 'openai_usage')

  const content = readOutput(raw)
  return {
    content: unwrap ? unwrapHashtagResult(content) : content,
    toolCalls: [],
    usage: usage ? {
      promptTokens: usage.input_tokens,
      completionTokens: usage.output_tokens,
      totalTokens: usage.total_tokens,
    } : undefined,
  }
}
