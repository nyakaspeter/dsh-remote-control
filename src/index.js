import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import { connect, createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { json } from 'node:stream/consumers'
import { renderSVG } from 'uqr'

export const name = 'dsh-remote-control'
export const inject = ['webServer']

/** This Mac's IP on the network, by cable or Wi-Fi; not the ones of VPNs and virtual machines. */
const ip = () => Object.entries(networkInterfaces()).filter(([name]) => name.startsWith('en')).flatMap(([, all]) => all)
  .find(({ family, address }) => family === 'IPv4' && !address.startsWith('169.254.'))?.address

/** The name this Mac announces on the network, which stays the same when its IP changes. */
const localName = () => {
  try { return `${execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).trim().toLowerCase()}.local` } catch {}
}

/** Passes everything on a fixed port to DSH's own, which changes with every start. DSH itself checks who gets in. */
export function apply(ctx, { port }) {
  const file = ctx.dshHomePath('remote-control.json')
  const open = new Set()
  let server
  let error

  const start = () => new Promise((resolve) => {
    if (server) return resolve()
    error = undefined
    const starting = server = createServer((phone) => {
      const dsh = connect(ctx.webServer.port, '127.0.0.1')
      for (const [from, to] of [[phone, dsh], [dsh, phone]]) {
        open.add(from)
        from.on('error', () => to.destroy())
        from.on('close', () => { open.delete(from); to.destroy() })
        from.pipe(to)
      }
    })
    starting.on('error', ({ code, message }) => {
      error = code === 'EADDRINUSE' ? `Another program is using port ${port}.` : message
      if (server === starting) server = undefined
      resolve()
    })
    // IPv4 only: a home router does not pass that on from the internet by itself.
    starting.listen(port, '0.0.0.0', resolve)
  })
  const stop = () => {
    server?.close()
    server = undefined
    error = undefined
    for (const socket of open) socket.destroy()
  }
  ctx.effect(() => stop)

  /** What DSH's own login link has. It stays the same until DSH restarts. */
  const dshToken = () => {
    const entries = []
    ctx.emit(ctx.webServer, 'webserver/entry-url', `http://127.0.0.1:${ctx.webServer.port}/`, entries)
    return entries.map(({ url }) => new URL(url).searchParams.get('token')).find(Boolean)
  }

  // So other devices get a token from here, which is replaced when one is signed out, and DSH's does not work for them.
  // Like DSH's, it is only for signing in: a browser that did stays signed in for 30 days.
  const newToken = () => randomBytes(32).toString('base64url')
  let token = newToken()
  ctx.on('webserver/request', (req, res, next) => {
    const url = new URL(req.url, 'http://dsh.invalid')
    if (url.searchParams.has('token') && [...open].some(({ localPort }) => localPort === req.socket.remotePort)) {
      const valid = url.searchParams.getAll('token').join() === token
      url.searchParams.delete('token') // without one, DSH shows its login page
      if (valid) url.searchParams.set('token', dshToken())
      req.url = url.pathname + url.search
    }
    return next()
  }, { prepend: true })

  /** DSH reads which addresses to trust when it starts, and answers 403 to all others. */
  const isTrusted = (host) => new Promise((resolve, reject) => {
    get({ host: '127.0.0.1', port: ctx.webServer.port, headers: { host } }, (res) => {
      res.resume()
      resolve(res.statusCode !== 403)
    }).on('error', reject)
  })

  /** A login only counts for the address it was made on, so each one has its own link. */
  const describe = async (host) => {
    const url = `http://${host}:${port}/`
    if (!await isTrusted(`${host}:${port}`)) return { host, url, error: `${host} is new since DSH started. Restart DSH to use it.` }
    const link = `${url}?token=${token}`
    return { host, url, link, qr: renderSVG(link, { border: 2 }) }
  }

  const state = async () => {
    if (!server) return { on: false, error }
    if (!ip()) return { on: true, error: 'This Mac is not connected to a network.' }
    return { on: true, addresses: await Promise.all([localName(), ip()].filter(Boolean).map(describe)) }
  }

  // With remote addresses to trust, DSH uses its own folder picker everywhere. The app's window can still open the
  // system's, on every platform, so only other browsers need DSH's. DSH sets its choice before or after this runs.
  ctx.on('webserver/index-inject', (table) => {
    table.push({
      kind: 'script', placement: 'head',
      text: `if ('__DSH_DIRECTORY_PICKER__' in globalThis) Object.defineProperty(globalThis, '__DSH_DIRECTORY_PICKER_BACKEND__', {
        configurable: true, get: () => ({ kind: 'native' }), set() {},
      })`,
    })
  })

  const remember = (on) => writeFileSync(file, `${JSON.stringify({ on })}\n`)
  const actions = {
    state() {},
    async on() { await start(); if (server) remember(true) },
    off() { stop(); remember(false) },
    // DSH's own way to do this only takes a call from another signed-in device, so that none signs itself out. The app
    // is not one of them, so this starts the same thing from here.
    async 'sign-out'(req) {
      const { id } = await json(req)
      token = newToken()
      const { status } = await ctx.get('deviceHub').logouts.request(id)
      return { ...await state(), signedOut: status === 'completed' }
    },
  }
  for (const [action, run] of Object.entries(actions)) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: `/remote-control/${action}`,
      handler: async (req, res) => {
        const result = req.method === 'POST' ? await run(req) : undefined
        const answer = JSON.stringify(result ?? await state())
        res.writeHead(req.method === 'POST' ? 200 : 405, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(answer)
      },
    }))
  }

  let on = false
  try { ({ on } = JSON.parse(readFileSync(file, 'utf8'))) } catch {} // never turned on
  if (on) start()
}
