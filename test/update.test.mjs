// Renders the "Update available" tag with just enough of React, DSH and GitHub.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')

/** `latest` is the newest release on GitHub, or undefined when it cannot be reached. */
function page(latest) {
  const store = new Map()
  const github = { asked: 0, latest }
  let state = null
  let UpdateTag
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [state, (value) => { state = value }],
    useEffect: (run) => { run() },
  }
  const globals = {
    window: { __ModuleLoader__: { load: ({ factory }) => factory((name) => (name === 'react' ? React : { Tag: 'Tag' })).apply({
      slots: {
        inject: (name, run) => { if (name === 'plugins.detail.badge') run() },
        register: (options, component) => { UpdateTag = component },
      },
      effect() {},
    }) } },
    localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => { store.set(key, value) } },
    fetch: async (url) => {
      github.asked++
      assert.equal(url, 'https://api.github.com/repos/nyakaspeter/dsh-remote-control/releases/latest')
      if (!github.latest) throw new TypeError('Failed to fetch')
      return { ok: true, json: async () => ({ tag_name: `v${github.latest}`, html_url: `https://github.example/v${github.latest}` }) }
    },
  }
  new Function(...Object.keys(globals), source)(...Object.values(globals))
  return {
    github, store,
    show: async (version, subject = { kind: 'bundle', pkg: { name: 'dsh-remote-control', version } }) => {
      state = null
      UpdateTag({ subject })
      await new Promise(setImmediate)
      return UpdateTag({ subject })
    },
  }
}

test('a newer release is shown with a link to it', async () => {
  const tag = await page('0.10.0').show('0.9.2')
  assert.equal(tag.props.href, 'https://github.example/v0.10.0')
  assert.deepEqual(tag.children[0].children, ['Update available: v0.10.0'])
})

test('nothing is shown for the newest version, a newer one, or without an answer', async () => {
  assert.equal(await page('0.10.0').show('0.10.0'), null)
  assert.equal(await page('0.9.9').show('0.10.0'), null)
  assert.equal(await page(undefined).show('0.1.0'), null)
})

test('other plugins and their parts get no tag and ask nothing', async () => {
  const { github, show } = page('9.0.0')
  for (const subject of [
    { kind: 'bundle', pkg: { name: 'another-plugin', version: '0.1.0' } },
    { kind: 'row', pkg: { name: 'dsh-remote-control', version: '0.1.0' }, row: {} },
    { kind: 'item', id: 'something' },
  ]) assert.equal(await show(undefined, subject), null)
  assert.equal(github.asked, 0)
})

test('GitHub is asked again only after a day', async () => {
  const { github, store, show } = page('0.2.0')
  await show('0.1.0')
  github.latest = '0.3.0'
  assert.deepEqual((await show('0.1.0')).children[0].children, ['Update available: v0.2.0'])
  assert.equal(github.asked, 1)
  const [[key, value]] = store
  store.set(key, JSON.stringify({ ...JSON.parse(value), checkedAt: Date.now() - 25 * 60 * 60 * 1000 }))
  assert.deepEqual((await show('0.1.0')).children[0].children, ['Update available: v0.3.0'])
})
