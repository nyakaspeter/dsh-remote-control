// A headless browser with an empty profile, in which only the test's tailnet name resolves.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PROGRAM = process.env.BROWSER_PROGRAM ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function openBrowser({ dir, host, port, from = 443 }) {
  const profile = join(dir, 'browser')
  const child = spawn(PROGRAM, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu',
    '--ignore-certificate-errors', `--host-resolver-rules=MAP ${host}:${from} 127.0.0.1:${port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, 'about:blank'], { stdio: 'ignore' })
  const file = join(profile, 'DevToolsActivePort')
  for (let i = 0; !existsSync(file) || !readFileSync(file, 'utf8').includes('\n'); i++) { if (i > 200) throw new Error('The browser did not start'); await sleep(50) }
  const [debugPort, path] = readFileSync(file, 'utf8').split('\n')
  const socket = new WebSocket(`ws://127.0.0.1:${debugPort}${path}`)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const waiting = new Map()
  const listeners = new Set()
  let last = 0
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (!message.id) return listeners.forEach((listener) => listener(message))
    const { resolve, reject } = waiting.get(message.id)
    waiting.delete(message.id)
    message.error ? reject(new Error(message.error.message)) : resolve(message.result)
  }
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++last, { resolve, reject })
    socket.send(JSON.stringify({ id: last, method, params, sessionId }))
  })

  /** A tab with its own cookies. */
  const newPage = async ({ phone = false, script, cookie } = {}) => {
    const { browserContextId } = await send('Target.createBrowserContext')
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    const page = (method, params) => send(method, params, sessionId)
    const errors = []
    listeners.add((message) => {
      if (message.sessionId !== sessionId) return
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map(({ value, description }) => value ?? description).join(' '))
    })
    await Promise.all([page('Page.enable'), page('Runtime.enable'), page('Network.enable')])
    if (script) await page('Page.addScriptToEvaluateOnNewDocument', { source: script })
    if (cookie) await page('Network.setCookie', cookie)
    await page('Emulation.setDeviceMetricsOverride', phone
      ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
    if (phone) {
      await page('Emulation.setUserAgentOverride', { userAgent: IPHONE, platform: 'iPhone' })
      await page('Emulation.setTouchEmulationEnabled', { enabled: true })
    }
    const run = async (expression) => {
      const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    }
    const until = async (expression, what = expression, ms = 10_000) => {
      const end = Date.now() + ms
      for (;;) {
        const value = await run(expression).catch(() => undefined)
        if (value) return value
        if (Date.now() > end) throw new Error(`Waited in vain for: ${what}\n${(await run('location.href + "\\n" + document.body.innerText').catch(String)).slice(0, 1500)}\n${errors.join('\n').slice(0, 2000)}`)
        await sleep(50)
      }
    }
    /** Clicks the last visible element whose first line or label is this, once it has stopped moving. */
    const click = async (label) => {
      const point = await until(`(async () => {
        const wanted = ${JSON.stringify(label)}
        const found = [...document.querySelectorAll('button,a,[role=button],[role=menuitem],[role=treeitem],[role=option],[role=tab],li,span,div')].filter((el) => {
          const box = el.getBoundingClientRect()
          return box.width && box.height && (el.innerText?.trim().split('\\n')[0] === wanted || el.getAttribute('aria-label') === wanted)
        }).at(-1)
        if (!found) return
        found.scrollIntoView({ block: 'nearest' })
        const before = found.getBoundingClientRect()
        await new Promise((resolve) => setTimeout(resolve, 120))
        const box = found.getBoundingClientRect()
        if (!box.width || box.x !== before.x || box.y !== before.y) return
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      })()`, `something to click called "${label}"`)
      for (const type of ['mousePressed', 'mouseReleased']) await page('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
    }
    return {
      run, until, click, errors,
      /** The addresses of all open tabs with this page's cookies, also of those that could not load. */
      tabs: async () => (await send('Target.getTargets')).targetInfos.filter((one) => one.type === 'page' && one.browserContextId === browserContextId).map(({ url }) => url),
      open: (url) => page('Page.navigate', { url }),
      /** Goes back to this tab after another one was opened. In the background its animations stand still. */
      show: () => page('Page.bringToFront'),
      type: (text) => page('Input.insertText', { text }),
      see: (text, ms) => until(`document.body.innerText.includes(${JSON.stringify(text)})`, text, ms),
      picture: async (path) => writeFileSync(path, Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
    }
  }
  return { newPage, close: async () => { await send('Browser.close').catch(() => {}); socket.close() } }
}
