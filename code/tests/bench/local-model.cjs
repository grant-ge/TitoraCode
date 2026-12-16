// Local provider for the installed CLIs. Never forward a request, log its
// contents or use a real account. Each resumed request must carry its own
// previous reply, including when the desktop page has been reloaded.
const { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { zstdDecompressSync } = require('node:zlib')

function events(engine, n, answer) {
  if (engine === 'claude') {
    return [
      { type: 'message_start', message: { id: 'msg_' + n, type: 'message', role: 'assistant', model: 'claude-sonnet-4-6',
        content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ]
  }
  const item = { type: 'message', id: 'msg_' + n, role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: answer, annotations: [] }] }
  const response = { id: 'resp_' + n, object: 'response', model: 'gpt-5', output: [item], status: 'completed' }
  return [
    { type: 'response.created', response: { ...response, output: [], status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], status: 'in_progress' } },
    { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: answer },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ]
}

async function handle(req, res) {
  const path = req.url.split('?')[0]
  const engine = path === '/v1/messages' ? 'claude' : path === '/v1/responses' ? 'codex' : null
  if (!engine || req.method !== 'POST') return res.writeHead(404).end()
  const data = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 4 * 1024 * 1024) return res.writeHead(413).end()
    data.push(chunk)
  }
  const packed = Buffer.concat(data)
  const raw = req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(packed, { maxOutputLength: 4194304 }) : packed
  const body = JSON.parse(raw)
  const transcript = JSON.stringify(body.messages ?? body.input ?? [])
  const prompt = Array.from(transcript.matchAll(/project-(claude|codex)-(\d+)/g)).at(-1)
  const n = Number(prompt?.[2])
  const other = engine === 'claude' ? 'codex' : 'claude'
  const intact = prompt?.[1] === engine && !transcript.includes('project-' + other + '-') &&
    (n === 1 || transcript.includes('reply-' + engine + '-' + (n - 1) + '-结束'))
  const answer = intact ? 'reply-' + engine + '-' + n + '-结束🌱' : 'invalid-context'
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  for (const event of events(engine, n, answer)) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  res.end()
}

module.exports = async serve => {
  const server = await serve((req, res) => handle(req, res).catch(() => res.destroy()))
  const port = server.address().port
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'titora-projects-'))
  process.once('exit', () => rmSync(home, { recursive: true, force: true }))
  for (const dir of ['.claude', '.codex', '项目 A', 'Project B']) mkdirSync(join(home, dir))
  writeFileSync(join(home, '.codex/config.toml'), [
    'model = "gpt-5"', 'model_provider = "fixture"', 'check_for_update_on_startup = false',
    '[model_providers.fixture]', 'name = "fixture"', 'wire_api = "responses"',
    'base_url = "http://127.0.0.1:' + port + '/v1"', 'request_max_retries = 0', 'stream_max_retries = 0',
  ].join('\n'))
  return { HOME: home, CFFIXED_USER_HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'), TITORA_TEST_MODEL_PORT: String(port) }
}
