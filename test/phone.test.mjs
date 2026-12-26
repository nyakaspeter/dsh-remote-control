import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { openBrowser } from './browser.mjs'
import { call, createProfile, fakeModel, startDesktop } from './desktop.mjs'

const HOST = Object.entries(networkInterfaces()).filter(([name]) => name.startsWith('en')).flatMap(([, all]) => all).find(({ family }) => family === 'IPv4').address
const NAME = `${execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).trim().toLowerCase()}.local`
const root = mkdtempSync(join(tmpdir(), 'dsh-remote-control-test-'))
const home = join(root, 'dsh')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const step = async (page, name) => { if (process.env.PICTURES) await page.picture(join(process.env.PICTURES, `${name}.png`)) }
let model, desktop, port, patch

const start = async () => { desktop = await startDesktop({ home, userHome: join(root, 'user'), modelUrl: model.url }) }
const desk = async (method, args = {}) => {
  const { body } = await call(desktop.url, desktop.cookie, method, { args })
  assert.equal(body.result?.ok, true, JSON.stringify(body))
  return body.result.value
}
const own = async (action) => (await fetch(new URL(`/remote-control/${action}`, desktop.url), { method: 'POST', headers: { cookie: desktop.cookie } })).json()
/** A request as a phone's browser sends it, through this Mac's address on the network. */
const get = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  const req = request({ host: HOST, port, path, method, headers: { host: `${HOST}:${port}`, ...headers } }, (res) => {
    res.resume()
    resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.map((one) => one.split(';')[0]).join('; ') })
  })
  req.on('upgrade', (res, socket) => { resolve({ status: res.statusCode, socket }) })
  req.on('error', reject)
  req.end()
})
const signIn = async (address = HOST) => {
  const { link } = (await own('state')).addresses.find(({ host }) => host === address)
  assert.equal(new URL(link).host, `${address}:${port}`)
  return (await get(`/${new URL(link).search}`, { host: new URL(link).host })).cookie
}
/** Signs in without the link, by asking for access and allowing it from the app. */
const signInByRequest = async () => {
  const origin = `http://${HOST}:${port}`
  const ticket = { id: randomUUID(), secret: randomBytes(32).toString('base64url') }
  const post = (action) => fetch(`${origin}/pairing/${action}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(ticket) })
  assert.equal((await post('request')).status, 200)
  assert.equal(await desk('remoteConnection/decidePairing', { id: ticket.id, decision: 'allow' }), 'approved')
  await sleep(2100)
  return (await post('status')).headers.getSetCookie()[0].split(';')[0]
}
const socketHeaders = () => ({ connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64') })

before(async () => {
  const free = createServer().listen(0)
  await new Promise((resolve) => free.once('listening', resolve))
  port = free.address().port
  await new Promise((resolve) => free.close(resolve))
  patch = `- id: remote-control\n  config:\n    port: ${port}\n`
  createProfile(home, { plugins: { 'dsh-remote-control': join(import.meta.dirname, '..') }, patch })
  model = await fakeModel()
  await start()
})
after(async () => { await desktop?.stop(); model?.close(); rmSync(root, { recursive: true, force: true }) })

test('it is off until turned on in the settings', async () => {
  assert.equal((await own('state')).on, false)
  await assert.rejects(get('/'), { code: 'ECONNREFUSED' })
})

test('a phone follows and controls the session the app is running', async () => {
  const folder = join(root, 'ws')
  mkdirSync(folder)
  const { workspace } = await desk('workspace/create', { request: { path: folder } })
  const { sessionId } = await desk('session/create', { request: { workspaceId: workspace.workspaceId ?? workspace.id } })
  const browser = await openBrowser({ dir: root, host: HOST, port, from: port })
  try {
    const [name, value] = desktop.cookie.split('=')
    const [mac, phone, second, third] = await Promise.all([
      browser.newPage({ script: 'globalThis.dshDesktop = { protocolVersion: 1 }; globalThis.__DSH_DIRECTORY_PICKER__ = { pick: async () => { globalThis.nativePicker = true; return null } }; navigator.clipboard.writeText = async (text) => { globalThis.copied = text }', cookie: { name, value, url: desktop.url } }),
      browser.newPage({ phone: true }), browser.newPage({ phone: true }), browser.newPage({ phone: true }),
    ])
    await mac.open(desktop.url)
    await mac.click('Add workspace')
    await mac.until('globalThis.nativePicker')
    // The app applies these settings to its own page one by one, where DSH's choice can come last.
    const rows = desktop.injections.filter((row) => JSON.stringify(row).includes('DIRECTORY_PICKER'))
    assert.equal(rows.length, 2)
    for (const order of [rows, rows.toReversed()]) {
      assert.equal(await mac.run(`(() => {
        delete globalThis.__DSH_DIRECTORY_PICKER_BACKEND__
        for (const { kind, name, value, text } of ${JSON.stringify(order)}) kind === 'global' ? globalThis[name] = value : new Function(text)()
        return globalThis.__DSH_DIRECTORY_PICKER_BACKEND__.kind
      })()`), 'native')
    }
    await mac.click('Account menu')
    await mac.click('Settings')
    await mac.click('Remote control')
    const toggle = 'document.querySelector("[role=switch][aria-label=\\"Remote control\\"]:not(:disabled)")'
    await mac.until(`!!${toggle}`)
    assert.equal(await mac.run(`${toggle}.ariaChecked`), 'false')
    await mac.run(`${toggle}.click()`)
    await mac.see(`http://${NAME}:${port}/`)
    await mac.until('document.querySelector("img[alt=\\"Login code\\"]")?.naturalWidth > 0')
    await step(mac, 'settings')
    await mac.click('Copy login link')
    await mac.see('Copied')
    await mac.until(`globalThis.copied.startsWith("http://${NAME}:${port}/?token=")`)
    await mac.click(HOST)
    await mac.see(`http://${HOST}:${port}/`)
    await mac.click('Copy login link')
    const link = await mac.until(`globalThis.copied.startsWith("http://${HOST}:${port}/?token=") && globalThis.copied`)

    await phone.open(link)
    await phone.click('Continue')
    assert.equal(await phone.run('location.origin'), `http://${HOST}:${port}`)
    await desk('session/prompt', { request: { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Be slow please' }] } })
    await phone.click('Open sidebar')
    await phone.click('Be slow please')
    const words = 'document.body.innerText.match(/word\\d+/g)?.length'
    const first = await phone.until(words)
    assert.ok(await phone.until(`(${words}) > ${first + 5} && ${words}`) < 60, 'seen while it was still being written')
    await phone.see('word59', 15_000)

    const send = async (text) => {
      await phone.run('[...document.querySelectorAll("textarea,[contenteditable=true]")].at(-1).focus()')
      await phone.type(text)
      await phone.click('Send message')
    }
    const appears = async (path) => { for (let i = 0; !existsSync(path); i++) { assert.ok(i < 100, `no ${path}`); await sleep(100) } }
    await send('run: echo from-the-phone > proof.txt')
    await appears(join(folder, 'proof.txt'))
    await phone.see('Fake answer.')
    const outside = join(root, 'user', 'outside.txt')
    mkdirSync(join(root, 'user'), { recursive: true })
    await send(`ask: touch '${outside}'`)
    await phone.see('Allow once')
    assert.equal(existsSync(outside), false)
    await phone.click('Allow once')
    await appears(outside)
    await step(phone, 'phone')

    // The phone gets DSH's own folder picker, as the native one would open on the Mac.
    await phone.click('Open sidebar')
    await sleep(800) // it slides in
    await phone.click('Add workspace')
    await phone.see('Select Workspace Directory')
    await step(phone, 'picker')

    // Two devices without the link ask for access; one is allowed in from the settings, the other is not.
    const request = 'document.querySelector("[aria-label=\\"Pairing request\\"]")'
    const ask = async (page) => {
      await page.open(`http://${HOST}:${port}/`)
      await page.click('Request to pair')
      const code = await page.until('(document.body.innerText + [...document.querySelectorAll("dsh-device-pairing")].map((el) => el.shadowRoot?.textContent ?? el.textContent).join()).match(/[2-9A-Z]{4} [2-9A-Z]{4}/)?.[0]')
      await mac.until(`${request}?.innerText.includes("${code}")`)
    }
    await ask(second)
    await step(mac, 'request')
    await mac.click('Approve')
    await second.see('Into the Unknown')
    await mac.until(`!${request}`)
    await ask(third)
    await mac.click('Deny')
    await mac.until(`!${request}`)
    await sleep(2500)
    assert.equal(await third.run('fetch("/").then(({ status }) => status)'), 401)
    assert.deepEqual(phone.errors.concat(mac.errors, second.errors), [])

    // The app signs out one device at a time: first the one that used the link, then the one it allowed in.
    const access = (page) => page.run('fetch("/").then(({ status }) => status)')
    const signedIn = '[...document.querySelectorAll("li")].filter((el) => el.innerText.includes("Last sign-in")).length'
    const signOutLast = async () => {
      await mac.click('Sign out')
      await mac.see('This device will need to sign in again to connect.')
      await sleep(400) // it fades in
      assert.equal(await mac.run('document.activeElement.innerText'), 'Cancel')
      await step(mac, 'sign-out')
      await mac.click('Sign out')
    }
    await mac.until(`${signedIn} === 2`)
    await signOutLast()
    await mac.until(`${signedIn} === 1`)
    assert.deepEqual([await access(phone), await access(second)], [401, 200])
    await phone.open(link)
    await phone.see('Connect to this Host')
    assert.deepEqual([await access(phone), await access(second)], [401, 200], 'the link it had is of no use anymore')
    await signOutLast()
    await mac.until(`${signedIn} === 0`)
    assert.equal(await access(second), 401)
    await mac.click('Copy login link')
    await phone.open(await mac.until(`globalThis.copied !== "${link}" && globalThis.copied`))
    await phone.see('Into the Unknown')
    assert.equal(await access(phone), 200)
    assert.deepEqual(mac.errors, [])
  } finally {
    await browser.close()
  }
})

test('a chat link opens in the browser of a phone and in the sidebar of the app, and each has its own setting for it', async () => {
  await own('on')
  const address = 'https://example.com/page'
  const origin = `http://${HOST}:${port}/`
  const folder = join(root, 'links')
  mkdirSync(folder)
  const { workspace } = await desk('workspace/create', { request: { path: folder } })
  const { sessionId } = await desk('session/create', { request: { workspaceId: workspace.workspaceId ?? workspace.id } })
  const ask = (url) => desk('session/prompt', { request: { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: `link: ${url}` }] } })
  await ask(address)
  const browser = await openBrowser({ dir: mkdtempSync(join(root, 'links-')), host: HOST, port, from: port })
  const openChat = async (page) => {
    await page.open((await own('state')).addresses.find(({ host }) => host === HOST).link)
    // DSH shows its welcome notice only until it is closed once, which another test may have done.
    if (!readFileSync(join(home, 'profiles/desktop/cordis.patch.yml'), 'utf8').includes('welcomeNoticeVersion')) {
      await page.click('Continue')
      await page.until('!document.body.innerText.includes("Continue")') // until it is gone, it takes the clicks
    }
    await page.click('Open sidebar')
    await page.click('Fake answer.') // the name the fake model gave the chat
  }
  const tapLink = async (page) => {
    // The list of chats covers the link until it has slid out.
    await page.until(`(() => {
      const link = [...document.links].findLast(({ innerText }) => innerText === 'a link')
      const box = link.getBoundingClientRect()
      return link.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })()`, 'the link to be uncovered')
    await page.click('a link')
  }
  /** The test browser cannot reach the sites, so only the tabs that were opened for them count, the newest last. */
  const opensTab = async (page, ...urls) => {
    const url = urls.at(-1)
    for (let i = 0; !(await page.tabs()).includes(url); i++) { assert.ok(i < 100, `no tab for ${url} but ${await page.tabs()}`); await sleep(100) }
    await sleep(500)
    assert.deepEqual((await page.tabs()).sort(), [await page.run('location.href'), ...urls].sort())
    assert.equal(await page.run(`document.querySelector('iframe[src="${url}"]')`), null)
    await page.see('Here is a link.')
    await page.show()
  }
  const opensInSidebar = (page) => page.until(`!!document.querySelector('iframe[src="${address}"]')`)
  const openSettings = async (page) => {
    await page.click('Account menu')
    await page.click('Settings')
    await page.see('Open chat links in')
  }
  const closeSettings = (page) => page.click('Close')
  try {
    const [name, value] = desktop.cookie.split('=')
    const [mac, phone] = await Promise.all([
      browser.newPage({ script: 'globalThis.dshDesktop = { protocolVersion: 1 }', cookie: { name, value, url: desktop.url } }),
      browser.newPage({ phone: true }),
    ])
    await openChat(phone)
    await tapLink(phone)
    await opensTab(phone, address)

    await mac.open(desktop.url)
    await mac.click('Fake answer.')
    await mac.click('a link')
    await opensInSidebar(mac)
    assert.deepEqual(await mac.tabs(), [desktop.url])

    // DSH's setting for this is shared by all devices, but the phone has its own.
    await phone.click('Open sidebar')
    await sleep(800) // it slides in
    await openSettings(phone)
    await phone.click('Default Browser')
    await phone.click('In-App Sidebar')
    await phone.until('!document.body.innerText.includes("Default Browser")')
    await step(phone, 'settings-phone')
    await openSettings(mac)
    await mac.click('In-App Sidebar')
    await mac.click('Default Browser')
    await mac.until('!document.body.innerText.includes("In-App Sidebar")')
    await sleep(500)
    await phone.see('In-App Sidebar')
    await closeSettings(phone)
    await phone.click('Collapse sidebar')
    await tapLink(phone)
    await opensInSidebar(phone)
    assert.equal((await phone.tabs()).length, 2)

    await mac.click('Remote control')
    for (const text of ['Device management', 'Safari on iOS', 'Online', 'Last sign-in']) await mac.see(text)
    await mac.run('[...document.querySelectorAll("h3")].at(-1).scrollIntoView()')
    await step(mac, 'devices')

    await phone.click('Collapse right sidebar')
    await phone.open(origin)
    await phone.see('Here is a link.')
    await phone.click('Open sidebar')
    await sleep(800)
    await openSettings(phone)
    await phone.see('In-App Sidebar')
    await phone.see('Agent presets')
    assert.doesNotMatch(await phone.run('document.body.innerText'), /Remote (connection|control)/)
    await step(phone, 'menu-phone')

    // "localhost" is the Mac in the app, but would be the phone on the phone.
    const [atHome, fromPhone] = ['localhost', HOST].map((host) => `http://${host}:3000/page?a=1#b`)
    await closeSettings(phone)
    await phone.click('Collapse sidebar')
    await closeSettings(mac)
    await ask(atHome)
    for (const page of [phone, mac]) await page.until('[...document.links].filter(({ innerText }) => innerText === "a link").length === 2')
    await phone.run('localStorage.removeItem("dsh-remote-control.links")')
    await tapLink(phone)
    await opensTab(phone, address, fromPhone)
    await mac.click('a link')
    await opensTab(mac, atHome)
    assert.deepEqual(phone.errors.concat(mac.errors), [])
  } finally {
    await browser.close()
  }
})

test('without the login link nobody gets in, and other names and sites are still refused', async () => {
  await own('on')
  const origin = `http://${HOST}:${port}`
  assert.equal((await get('/')).status, 401)
  assert.equal((await get('/?token=wrong')).status, 401)
  assert.equal((await get('/remote-control/state', { origin }, 'POST')).status, 401)
  assert.equal((await get('/remote-control/sign-out', { origin }, 'POST')).status, 401)
  assert.equal((await get('/api/remote.mux', { ...socketHeaders(), origin })).status, 401)
  const cookie = await signIn()
  assert.equal((await get('/', { cookie })).status, 200)
  assert.equal((await get('/', { cookie, host: `evil.example:${port}` })).status, 403)
  assert.equal((await get('/remote-control/state', { cookie, origin: 'http://evil.example' }, 'POST')).status, 403)
  assert.equal((await get('/api/remote.mux', { ...socketHeaders(), cookie, origin: 'http://evil.example' })).status, 403)
})

test('the login link of DSH itself, which a sign-out does not replace, only works on this Mac', async () => {
  const { search } = new URL(await desk('remoteConnection/loginUrl'))
  const direct = (path) => fetch(new URL(path, desktop.url), { redirect: 'manual' }).then(({ status }) => status)
  assert.deepEqual([await direct(`/${search}`), await direct(`/connect${search}`)], [303, 302])
  for (const host of [`${HOST}:${port}`, new URL(desktop.url).host]) {
    for (const path of [`/${search}`, `/connect${search}`, `/${search}${search.replace('?', '&')}`, `/${search.replace('token', '%74oken')}`, `http://${host}/${search}`]) {
      const { status, cookie } = await get(path, { host })
      assert.deepEqual([status, cookie], [401, undefined], `${path} as ${host}`)
    }
  }
})

test('the .local name works as well, with its own login', async () => {
  const cookie = await signIn(NAME)
  assert.equal((await get('/', { cookie, host: `${NAME}:${port}` })).status, 200)
  assert.equal((await get('/', { cookie })).status, 401)
})

test('turning it off cuts a connected phone off', async () => {
  await own('on')
  const { status, socket } = await get('/api/remote.mux', { ...socketHeaders(), cookie: await signIn(), origin: `http://${HOST}:${port}` })
  assert.equal(status, 101)
  const closed = new Promise((resolve) => { socket.once('close', resolve); socket.on('error', () => {}); socket.resume() })
  assert.equal((await own('off')).on, false)
  await closed
  await assert.rejects(get('/'), { code: 'ECONNREFUSED' })
})

test('after a restart it is as it was left, and a signed-in phone still gets in', async () => {
  await own('on')
  const cookie = await signIn()
  const allowed = await signInByRequest()
  const { url } = desktop
  await desktop.stop()
  await start()
  assert.notEqual(desktop.url, url)
  assert.equal((await get('/', { cookie })).status, 200)
  assert.equal((await get('/', { cookie: allowed })).status, 200)
  await own('off')
  await desktop.stop()
  await start()
  assert.equal((await own('state')).on, false)
  await assert.rejects(get('/', { cookie }), { code: 'ECONNREFUSED' })
})

test('a port that is taken is reported and does not keep DSH from starting', async () => {
  await own('on')
  await desktop.stop()
  const other = createServer().listen(port, '0.0.0.0')
  await new Promise((resolve) => other.once('listening', resolve))
  await start()
  const state = await own('on')
  assert.deepEqual([state.on, state.error], [false, `Another program is using port ${port}.`])
  await new Promise((resolve) => other.close(resolve))
  assert.equal((await own('on')).on, true)
})

test('an IP DSH does not know yet is reported instead of a code that would not work', async () => {
  await own('on')
  await desktop.stop()
  writeFileSync(join(home, 'profiles/desktop/cordis.patch.yml'), `${patch}- id: connection\n  config:\n    trustedHosts: [10.9.8.7, ${NAME}]\n`)
  await start()
  const [byName, byIp] = (await own('state')).addresses
  assert.deepEqual([byIp.link, byIp.error], [undefined, `${HOST} is new since DSH started. Restart DSH to use it.`])
  assert.equal((await get('/')).status, 403)
  assert.ok(byName.link)
})
