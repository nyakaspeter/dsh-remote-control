// Starts the installed app's desktop server the way Electron does, but with its own DSH_HOME, its own HOME,
// a fake model and no way out to the internet. The app itself is only read.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const APP = '/Applications/DeepSeek Harness.app/Contents'
const RUNTIME = join(APP, 'Resources/app.asar/dsh')

/** A model that answers slowly, word by word, and runs a command when asked to with `run: <command>`, or
 * with `ask: <command>` one that needs the user's permission. `link: <address>` makes it answer with a Markdown link. */
export async function fakeModel() {
  const requests = []
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    if (req.method === 'GET') return res.end(JSON.stringify({ data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-chat' }] }))
    const body = JSON.parse(text)
    requests.push(body)
    const last = body.messages.at(-1)
    const said = [last.content].flat().map((block) => (typeof block === 'string' ? block : block.text ?? '')).join('\n')
    const [, how, command] = /(run|ask): (.+)/.exec(said) ?? []
    const [, address] = /link: (\S+)/.exec(said) ?? []
    const tool = body.tools?.find(({ name }) => name === 'bash')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    send({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } })
    if (command && tool) {
      send({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `call_${requests.length}`, name: 'bash', input: {} } })
      send({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({
        command, description: 'Test command', ...how === 'ask' && { sandbox_permissions: 'danger-full-access', justification: 'Test' },
      }) } })
    } else {
      send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      const words = said.includes('slow') ? Array.from({ length: 60 }, (_, i) => `word${i} `) : address && tool ? ['Here is ', `[a link](${address}).`] : ['Fake ', 'answer.']
      for (const word of words) {
        if (res.destroyed) return
        send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word } })
        if (words.length > 2) await new Promise((resolve) => setTimeout(resolve, 150))
      }
    }
    send({ type: 'content_block_stop', index: 0 })
    send({ type: 'message_delta', delta: { stop_reason: command && tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } })
    send({ type: 'message_stop' })
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}/anthropic`, requests, close: () => server.close() }
}

/** The same files the app writes for a new desktop profile, plus `plugins` as installed bundles. */
export function createProfile(home, { plugins = {}, patch = '[]\n' } = {}) {
  const dir = join(home, 'profiles/desktop')
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host', ...Object.keys(plugins)]
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-desktop', private: true,
    dependencies: Object.fromEntries(Object.entries(plugins).map(([name, path]) => [name, `link:${path}`])),
    dsh: { profile: { bundles } },
  }, null, 2))
  writeFileSync(join(dir, 'cordis.patch.yml'), patch)
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  for (const [name, path] of Object.entries(plugins)) {
    if (!existsSync(join(dir, 'node_modules', name))) symlinkSync(path, join(dir, 'node_modules', name))
  }
  return dir
}

/** Runs the desktop server. `cookie` is what the desktop window signs its requests with,
 * and `injections` the settings it applies to its own page, in this order. */
export async function startDesktop({ home, userHome, modelUrl, env = {} }) {
  const secret = randomBytes(32).toString('base64url')
  const dir = join(home, 'profiles/desktop')
  const child = spawn(join(APP, 'MacOS/DeepSeek Harness'), [
    '--expose-internals', join(RUNTIME, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'), RUNTIME, dir, '',
    join(APP, 'Resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs'), join(APP, 'Resources/runtime/bin'),
  ], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8', SHELL: '/bin/zsh',
      HOME: userHome, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1',
      DEEPSEEK_BASE_URL: modelUrl, DEEPSEEK_API_KEY: 'fake-key',
      HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost',
      ...env,
    },
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const { url, injections } = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer from the desktop server.\n${output}`)), 90_000)
    child.on('message', (message) => {
      if (message.type === 'starting') child.send({ type: 'desktop-auth', secret })
      if (message.type === 'ready') { clearTimeout(timer); resolve(message) }
      if (message.type === 'fatal') { clearTimeout(timer); reject(new Error(`${message.message}\n${message.diagnostic ?? ''}`)) }
    })
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`The desktop server stopped (${code}).\n${output}`)) })
  })
  return {
    url, injections, pid: child.pid, cookie: `dsh-desktop-session=${secret}`, output: () => output,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve()
      child.once('exit', resolve)
      child.send({ type: 'shutdown' })
      setTimeout(() => child.kill('SIGKILL'), 10_000).unref()
    }),
  }
}

/** Calls one of DSH's remote methods, as its page does. `fetchWith` replaces fetch to go another way. */
export async function call(base, cookie, method, payload = [], headers = {}, fetchWith = fetch) {
  const response = await fetchWith(new URL(`/api/${method}`, base), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...cookie && { cookie }, ...headers },
    body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload }),
  })
  const text = await response.text()
  return { status: response.status, body: text.startsWith('{') ? JSON.parse(text) : text }
}
