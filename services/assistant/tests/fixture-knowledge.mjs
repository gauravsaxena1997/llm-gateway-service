import { createServer } from 'node:http'

const card = { id: 'golden-hour', name: 'Golden Hour', summary: 'Warm photographic wedding website.',
  path: '/wedding-website/templates/golden-hour' }
createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const input = JSON.parse(body)
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(input.tool === 'resolve_destination' ? { path: input.id === card.id ? card.path : null } :
    { cards: [card], facts: [card.summary] }))
}).listen(4210, '127.0.0.1')
