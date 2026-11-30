import WebSocket from 'ws'
import { z } from 'zod'
import { logger } from '../logger.js'

const createdSchema = z.object({
  session: z.object({ id: z.string().min(1) }),
  transport: z.object({ sdp: z.string().startsWith('v=0'), type: z.literal('webrtc') }),
})
type Options = { appId: string; sdp: string; instructions: string; language: 'en' | 'hinglish'; seconds: number }
type Delegation = { delegationId: string; utterance: string; sequence: number; receivedAt: number }
let opening = 0
export const voiceSessions = new Map<string, LiveSession>()
const finished = new Map<string, { appId: string; usedSeconds?: number }>()
export function finishedVoice(id: string, appId: string) {
  const result = finished.get(id)
  return result?.appId === appId ? result : undefined
}

class LiveSession {
  readonly appId: string
  private events: Delegation[] = []
  private pending = new Set<string>()
  private seen = new Set<string>()
  private transcript = ''
  private lastSpeech = Date.now()
  private timer: NodeJS.Timeout
  private closed = false
  private closing = false
  private usage: unknown
  private usedSeconds: number | undefined

  constructor(private id: string, private url: string, private key: string,
    private socket: WebSocket, private model: string, options: Options) {
    this.appId = options.appId
    const deadline = Date.now() + options.seconds * 1000
    this.timer = setInterval(() => {
      const now = Date.now()
      if (now >= deadline || now - this.lastSpeech >= 120_000) void this.close()
    }, 1000)
    this.timer.unref()
    socket.on('message', bytes => this.receive(bytes.toString()))
    socket.on('close', () => { if (!this.closed) void this.close() })
    socket.on('error', () => { void this.close() })
  }

  private receive(raw: string) {
    try {
      const event = JSON.parse(raw)
      if (event.type === 'session.input_transcript.delta' && typeof event.delta === 'string') {
        this.lastSpeech = Date.now()
        const waiting = this.events.at(-1)
        if (waiting && Date.now() - waiting.receivedAt < 300) {
          waiting.utterance = (waiting.utterance + event.delta).slice(-4000)
        } else {
          this.transcript = (this.transcript + event.delta).slice(-4000)
        }
      }
      if (event.type === 'session.delegation.created' && event.delegation?.target === 'client') {
        const delegationId = event.delegation.id
        if (typeof delegationId !== 'string' || this.seen.has(delegationId)) return
        if (this.events.length >= 20) return void this.close()
        this.seen.add(delegationId)
        this.pending.add(delegationId)
        this.events.push({ delegationId, utterance: this.transcript, sequence: this.events.length + 1, receivedAt: Date.now() })
        this.transcript = ''
      }
      if (event.type === 'session.usage.updated' || event.type === 'session.closed') this.usage = event.usage ?? this.usage
      if (event.type === 'session.closed') {
        if (typeof event.usage?.seconds === 'number' && Number.isFinite(event.usage.seconds)) {
          this.usedSeconds = Math.max(0, event.usage.seconds)
        }
        this.finish(true)
      }
    } catch {
      void this.close()
    }
  }

  poll(cursor: number) {
    const ready = Date.now() - 300
    return { events: this.events.filter(event => event.sequence > cursor && event.receivedAt <= ready),
      closed: this.closed, usedSeconds: this.usedSeconds }
  }

  reply(delegationId: string, text: string) {
    if (this.socket.readyState !== WebSocket.OPEN || !this.pending.delete(delegationId)) return false
    this.socket.send(JSON.stringify({ type: 'session.commentary.append', delegation_id: delegationId, text }))
    return true
  }

  async close() {
    if (this.closed || this.closing) return
    this.closing = true
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send('{"type":"session.close"}')
      await new Promise<void>(resolve => setTimeout(resolve, 1500))
    }
    if (!this.closed) {
      await fetch(this.url + '/hangup', { method: 'POST', headers: { authorization: 'Bearer ' + this.key },
        signal: AbortSignal.timeout(3000) }).catch(() => undefined)
      this.finish(false)
    }
  }

  private finish(finalized: boolean) {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    this.socket.terminate()
    voiceSessions.delete(this.id)
    finished.set(this.id, { appId: this.appId, usedSeconds: this.usedSeconds })
    setTimeout(() => finished.delete(this.id), 60_000).unref()
    logger.info({ appId: this.appId, feature: 'assistant_voice', model: this.model,
      sessionId: this.id, usage: this.usage, finalized,
      estimatedUsdUpperBound: this.usedSeconds === undefined ? undefined : this.usedSeconds * .05 / 60 }, 'openai_usage')
  }
}

export async function openVoice(base: string, key: string, model: string, id: string, options: Options) {
  if (voiceSessions.size + opening >= 5) return
  opening++
  let url: string | undefined
  let socket: WebSocket | undefined
  try {
    const response = await fetch(base + '/live/sessions', {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({
        transport: { type: 'webrtc', sdp: options.sdp },
        session: { model, store: false, instructions: options.instructions,
          audio: { output: { voice: 'nira' } },
          client: { data_channel: { allowed_client_events: [], allowed_server_events: [] } }, delegation: { type: 'client' } },
      }),
    })
    if (!response.ok) {
      logger.warn({ appId: options.appId, status: response.status,
        providerRequestId: response.headers.get('x-request-id') }, 'assistant_voice_rejected')
      throw new Error('Voice rejected')
    }
    const raw = await response.json()
    if (typeof raw.session?.id === 'string') url = base + '/live/sessions/' + encodeURIComponent(raw.session.id)
    const created = createdSchema.parse(raw)
    if (!url) throw new Error('Voice ID missing')
    const connection = new WebSocket(url.replace(/^http/, 'ws') + '/attach', {
      headers: { authorization: 'Bearer ' + key }, handshakeTimeout: 5000, maxPayload: 256_000,
    })
    socket = connection
    await new Promise<void>((resolve, reject) => {
      connection.once('open', resolve)
      connection.once('error', reject)
      connection.once('close', () => reject(new Error('Voice connection closed')))
    })
    const session = new LiveSession(id, url, key, connection, model, options)
    voiceSessions.set(id, session)
    return { id, sdp: created.transport.sdp, session }
  } catch (error) {
    socket?.terminate()
    if (url) await fetch(url + '/hangup', { method: 'POST', headers: { authorization: 'Bearer ' + key },
      signal: AbortSignal.timeout(3000) }).catch(() => undefined)
    throw error
  } finally {
    opening--
  }
}
