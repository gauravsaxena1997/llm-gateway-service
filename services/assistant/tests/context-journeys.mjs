import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

const origin = process.env.VANI_TEST_ORIGIN
assert.ok(/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin ?? ''), 'Set VANI_TEST_ORIGIN to the local test app')

const fixtureAddress = '198.18.' + [...randomBytes(2)].join('.')
const cookies = new Map()

async function chat(type, params, language = 'en') {
  const response = await fetch(origin + '/api/assistant/chat', {
    method: 'POST',
    headers: { origin, cookie: cookies.get(params.thread_id) ?? '', 'content-type': 'application/json', 'x-assistant-language': language, 'x-vercel-forwarded-for': fixtureAddress },
    body: JSON.stringify({ type, params }),
  })
  assert.equal(response.status, 200)
  return response
}

async function readEvents(response) {
  const events = (await response.text()).split('\n').filter(line => line.startsWith('data:'))
    .map(line => JSON.parse(line.slice(5)))
  assert.ok(!events.some(event => event.type === 'error'))
  return events
}

async function ask(text, thread, language = 'en') {
  const params = {
    input: { content: [{ type: 'input_text', text }], attachments: [], inference_options: {} },
    ...(thread ? { thread_id: thread } : {}),
  }
  const response = await chat(thread ? 'threads.add_user_message' : 'threads.create', params, language)
  const events = await readEvents(response)
  if (!thread) {
    thread = events.find(event => event.type === 'thread.created')?.thread.id
    cookies.set(thread, response.headers.get('set-cookie')?.split(';')[0] ?? '')
  }
  const widgets = events.filter(event => event.type === 'thread.item.done' && event.item?.type === 'widget')
    .map(event => event.item)
  assert.ok(widgets.length)
  return {
    thread,
    reply: widgets[0].copy_text,
    widgets,
    events,
    cards: widgets.flatMap(item => item.widget.children.filter(child => child.type === 'Title').map(child => child.value)),
  }
}

// Runs real turns when the local app points to the live gateway.
for (const hi of [false, true]) {
  const lang = hi ? 'hinglish' : 'en'
  const stage = await ask(hi ? 'Main kahaan se shuru karun?' : 'Where should I start?', undefined, lang)
  const stageChoice = await ask(hi ? 'doosra wala' : 'the second one', stage.thread, lang)
  assert.match(JSON.stringify(stageChoice.widgets), /wedding-planner|pricing#included/)
  const first = await ask('Compare wedding website templates', undefined, lang)
  assert.ok(first.cards.includes('Ivory Bloom'))
  const tooFar = await ask('Give me the preview of the fifth one', first.thread, lang)
  assert.equal(tooFar.cards.length, 0)
  const position = await ask(hi ? 'Teesre wala preview dikhao' : 'Give me the preview of the third one', first.thread, lang)
  assert.deepEqual(position.cards, [first.cards[2]])
  assert.ok(position.widgets.some(w => w.widget.key?.startsWith('requested-preview:')))
  const detail = await ask(hi ? 'Doosre wala details kholo' : 'Navigate to the detail page of the second one', first.thread, lang)
  assert.deepEqual(detail.cards, [first.cards[1]])
  assert.ok(detail.widgets.some(w => w.widget.key?.startsWith('requested-details:')))
  await ask('Compare wedding website templates', first.thread, lang)
  const ambiguous = await ask(hi ? 'Woh wala kholo' : 'Open that one', first.thread, lang)
  assert.match(ambiguous.reply, /which did you mean|kaunsa/i)
  assert.equal(ambiguous.cards.length, 0)
  const described = await ask(hi ? 'Inme se kaunsa carved gate aur lotus courtyard wala invitation hai?' : 'Open the preview of the one with the carved doors and a lotus courtyard', first.thread, lang)
  assert.deepEqual(described.cards, ['Ivory Courtyard'])
  const more = await ask('Compare wedding website templates', first.thread, lang)
  assert.ok(more.cards.includes('Ivory Bloom'))
  const chosen = await ask(hi ? 'Bloom wala preview dikhao' : 'open the preview of the bloom one', first.thread, lang)
  assert.deepEqual(chosen.cards, ['Ivory Bloom'])
  assert.ok(chosen.widgets.some(w => w.widget.key === 'requested-preview:ivory-bloom'))
  assert.match(chosen.reply, /ivory/i)
  const next = await ask(hi ? 'Uska preview kholo' : 'Open that one', first.thread, lang)
  assert.deepEqual(next.cards, ['Ivory Bloom'])
  assert.ok(next.widgets.some(w => w.widget.key === 'requested-preview:ivory-bloom'))
  const rejected = await ask('Write Python code', first.thread, lang)
  assert.equal(rejected.cards.length, 0)
  const bio = await ask('What is the best biodata template?', undefined, lang)
  assert.equal(bio.cards.length, 3)
  const neutral = await ask('Community-neutral', bio.thread, lang)
  assert.equal(neutral.cards.length, 3)
  const hindu = await ask(hi ? 'Hindu wala dikhao' : 'Show me the Hindu one', bio.thread, lang)
  assert.equal(hindu.cards.length, 3)
  assert.match(hindu.reply, /Hindu/i)
  assert.notDeepEqual(hindu.cards, neutral.cards)
  console.log('PASS', lang, 'ambiguous selection, partial template name, current selection, off-topic, community switch')
}
