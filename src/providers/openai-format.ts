import { z } from 'zod'
import type { OpenAIRoute } from '../config/openai.js'
import type { InferRequestBody } from '../types.js'

const objectEnvelope = z.object({ result: z.array(z.unknown()) })
const detailedHashtagFormat = z.object({
  type: z.literal('array'),
  items: z.object({
    properties: z.object({
      items: z.object({ items: z.object({ properties: z.record(z.unknown()) }) }),
    }),
  }).passthrough(),
})

// Clients deployed before the detailed generation schema still expect this array.
function objectFormat(properties: Record<string, unknown>, type: string | string[] = 'object') {
  return { type, properties, required: Object.keys(properties), additionalProperties: false }
}

const stringFormat = { type: 'string' }
const legacyHashtagFormat = {
  type: 'array',
  items: objectFormat({
    category: { type: 'string', enum: ['Signature Picks'] },
    hashtags: { type: 'array', items: stringFormat },
    items: {
      type: 'array',
      items: objectFormat({
        strategy: { type: 'string', enum: ['semantic', 'coined_name'] },
        hashtag: stringFormat,
        explanation: stringFormat,
        badge: stringFormat,
        language: stringFormat,
        brideEvidence: stringFormat,
        groomEvidence: stringFormat,
        transformation: stringFormat,
        pronunciation: stringFormat,
        meaningEvidence: objectFormat({
          brideMeaning: stringFormat,
          groomMeaning: stringFormat,
          conceptBridge: stringFormat,
        }, ['object', 'null']),
      }),
    },
  }),
}

export class OpenAIProviderError extends Error {
  constructor(message: string, readonly status: number, readonly retryable: boolean) {
    super(message)
    this.name = 'OpenAIProviderError'
  }
}

function closeObjectSchemas(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = z.record(z.record(z.unknown())).safeParse(schema.properties)
  const isObject = schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'))
  if (isObject && properties.success) {
    return {
      ...schema,
      additionalProperties: false,
      properties: Object.fromEntries(
        Object.entries(properties.data).map(([key, property]) => [key, closeObjectSchemas(property)]),
      ),
    }
  }
  const items = z.record(z.unknown()).safeParse(schema.items)
  return items.success ? { ...schema, items: closeObjectSchemas(items.data) } : schema
}

export function buildOpenAIInput(body: InferRequestBody, route: OpenAIRoute) {
  const input = body.messages.map((message) => {
    if (!message.images?.length) return { role: message.role, content: message.content }
    const content = [
      { type: 'input_text', text: message.content },
      ...message.images.map((image) => {
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image) || image.length % 4 || !image.startsWith('/9j/')) {
          throw new OpenAIProviderError('OpenAI image input must be a base64 JPEG', 400, false)
        }
        return { type: 'input_image', image_url: `data:image/jpeg;base64,${image}`, detail: 'high' }
      }),
    ]
    return { role: message.role, content }
  })
  if (route.stage === 'generation') {
    const format = detailedHashtagFormat.safeParse(body.responseFormat)
    const resultFormat = format.success && body.responseFormat ? body.responseFormat : legacyHashtagFormat
    const instruction = format.success
      ? 'Return one JSON object with the single key "result". Set "result" to the exact array requested in the prompt, including all requested item fields.'
      : 'Return the requested array inside a JSON object with the single key "result". Include all candidates in items and leave hashtags empty.'
    const textFormat = {
      type: 'json_schema',
      name: 'wedding_hashtag_picks',
      strict: true,
      schema: closeObjectSchemas(objectFormat({ result: resultFormat })),
    }
    return {
      input: [{ role: 'developer', content: [{ type: 'input_text', text: instruction }] }, ...input],
      text: { format: textFormat },
      unwrap: true,
    }
  }
  if (route.stage === 'name-analysis' && body.responseFormat?.type === 'object') {
    return {
      input,
      text: { format: {
        type: 'json_schema',
        name: 'wedding_name_analysis',
        strict: true,
        schema: closeObjectSchemas(body.responseFormat),
      } },
      unwrap: false,
    }
  }
  if (route.feature === 'menu-import' && body.responseFormat?.type === 'object') {
    return { input, text: { format: { type: 'json_object' } }, unwrap: false }
  }
  if (body.responseFormat) throw new OpenAIProviderError('Unsupported OpenAI response format', 400, false)
  return { input, unwrap: false }
}

export function unwrapHashtagResult(text: string): string {
  try {
    const result = objectEnvelope.safeParse(JSON.parse(text))
    if (result.success) return JSON.stringify(result.data.result)
  } catch {
    // The same safe error is returned for malformed JSON and a missing array.
  }
  throw new OpenAIProviderError('OpenAI returned an invalid hashtag response', 502, false)
}
