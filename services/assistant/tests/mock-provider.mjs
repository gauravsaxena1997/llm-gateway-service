import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'

const sockets = new Set()
let moderationRequests = 0
let responseRequests = 0
const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  if (req.url === '/api/chat') {
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify({ message: { content: 'fixture legacy text' }, prompt_eval_count: 4, eval_count: 3 }))
  }
  if (req.url === '/v1/moderations') {
    moderationRequests++
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify({ results: [{ flagged: false }] }))
  }
  if (req.url === '/v1/responses') {
    responseRequests++
    const request = JSON.parse(body)
    const voice = request.input.some(message => message.content.includes('Current request:'))
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': randomUUID() })
    const latest = request.input.at(-1)?.content ?? ''
    const detail = request.instructions.includes('natural Hinglish')
    const utterance = voice ? 'Golden Hour is a warm photographic template. Would you like me to open it?' :
      /golden hour/i.test(latest) ? (detail ? 'Golden Hour ek warm photographic wedding template hai. Preview se aap design dekh sakte hain.' :
        'Golden Hour is a warm photographic wedding template. Open the preview to explore the design.') :
      detail ? 'Local sample mode mein is sawaal ke liye generated jawab available nahi hai. Neeche relevant options mil sakte hain.' :
        'A generated reply for this question isn’t available in local sample mode. Related options may be shown below.'
    res.write('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: utterance }) + '\n\n')
    setTimeout(() => res.end('data: ' + JSON.stringify({ type: 'response.completed',
      response: { usage: { input_tokens: 50, output_tokens: 15 } } }) + '\n\n'), 900)
  } else if (req.url === '/v1/live/sessions') {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ session: { id: randomUUID() }, transport: { type: 'webrtc', sdp: 'v=0' } }))
  } else if (req.url?.endsWith('/hangup')) {
    res.writeHead(204).end()
  } else if (req.url === '/state') {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ sidebands: sockets.size, moderationRequests, responseRequests }))
  } else {
    res.writeHead(404).end()
  }
})
const sides = new WebSocketServer({ server })
sides.on('connection', socket => {
  sockets.add(socket)
  socket.once('close', () => sockets.delete(socket))
  function delegate(utterance, id) {
    socket.send(JSON.stringify({ type: 'session.input_transcript.delta', delta: utterance }))
    socket.send(JSON.stringify({ type: 'session.delegation.created', delegation: { id, target: 'client' } }))
  }
  setTimeout(() => {
    if (socket.readyState === 1) delegate('Show Golden Hour', 'fixture_one')
  }, 100)
  socket.on('message', bytes => {
    const event = JSON.parse(bytes)
    if (event.type === 'session.commentary.append' && event.delegation_id === 'fixture_one') delegate('yes', 'fixture_two')
    if (event.type === 'session.close') socket.send(JSON.stringify({ type: 'session.closed', usage: { seconds: 2 } }))
  })
})
server.listen(Number(process.env.MOCK_PORT || 4213), process.env.MOCK_BIND_HOST || '127.0.0.1')
