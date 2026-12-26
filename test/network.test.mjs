// Imitates the networks of other computers and systems, to test what is found there without having them.
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import { readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { afterEach, mock, test } from 'node:test'
import { ip, localName } from '../src/network.js'

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const [, expression] = /trustedHosts: !!js >-\n([^]+?)\n- insert:/.exec(patch)
/** What DSH gets from `cordis.patch.yml`, which it evaluates this way. */
const trusted = () => new Function('ctx', 'expr', 'with (ctx) { return eval(expr) }')({ webStartup: { trustedHosts: ['own.example'] } }, expression)

const CARD = '3c:52:82:11:22:33'
const NONE = '00:00:00:00:00:00'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')

/** `connections` are [name, IP, hardware address], `used` is the IP the system would use, `commands` what programs print. */
const imitate = ({ system, connections, used, hostname = 'unused', commands = {} }) => {
  Object.defineProperty(process, 'platform', { ...platform, value: system })
  mock.method(os, 'hostname', () => hostname)
  mock.method(os, 'networkInterfaces', () => Object.fromEntries([['loopback', '127.0.0.1', NONE], ...connections].map(([name, address, mac]) => [name, [
    { address: 'fe80::1', family: 'IPv6', mac, internal: name === 'loopback' },
    { address, family: 'IPv4', mac, internal: name === 'loopback' },
  ]])))
  mock.method(childProcess, 'execFileSync', (program) => {
    if (!(program in commands)) throw new Error(`spawnSync ${program} ENOENT`)
    return commands[program]
  })
  mock.method(dgram, 'createSocket', () => ({
    on() {}, close() {}, address: () => ({ address: used }),
    connect: (port, host, done) => setImmediate(done, used ? undefined : new Error('connect ENETUNREACH')),
  }))
  syncBuiltinESMExports()
}
afterEach(() => { mock.restoreAll(); syncBuiltinESMExports(); Object.defineProperty(process, 'platform', platform) })

const LAN = '192.168.1.20'
const mac = { system: 'darwin', connections: [['bridge100', '192.168.139.3', '5e:e9:1e:00:00:64'], ['en0', LAN, CARD], ['utun4', '10.8.0.2', NONE]] }
const windows = { system: 'win32', connections: [['vEthernet (Default Switch)', '172.24.0.1', '00:15:5d:01:02:03'], ['Tailscale', '100.64.0.5', NONE], ['Wi-Fi', LAN, CARD]] }
const linux = { system: 'linux', connections: [['docker0', '172.17.0.1', '02:42:ac:11:00:01'], ['wg0', '10.8.0.2', NONE], ['wlp2s0', LAN, CARD]] }

for (const [name, computer] of Object.entries({ mac, windows, linux })) {
  test(`${name}: the IP is the one on the network, not that of a VPN or a virtual machine`, async () => {
    for (const used of [LAN, '10.8.0.2', '100.64.0.5', undefined]) {
      imitate({ ...computer, used })
      assert.equal(await ip(), LAN, `when the system uses ${used}`)
      assert.ok(trusted().includes(LAN))
      mock.restoreAll()
    }
  })
}

test('the IP is found on connections with other names', async () => {
  imitate({ system: 'win32', used: LAN, connections: [['VirtualBox', '192.168.56.1', '0a:00:27:00:00:05'], ['以太网', LAN, CARD]] })
  assert.equal(await ip(), LAN)
  imitate({ system: 'linux', used: LAN, connections: [['virbr0', '192.168.122.1', '52:54:00:01:02:03'], ['br0', LAN, CARD]] })
  assert.equal(await ip(), LAN)
})

test('without a network there is no IP', async () => {
  for (const connections of [[], [['Wi-Fi', '169.254.10.1', CARD]], [['utun4', '10.8.0.2', NONE]]]) {
    imitate({ system: 'win32', connections })
    assert.equal(await ip(), undefined)
  }
})

test('the name is the one the system announces, and DSH trusts the same', () => {
  const avahi = (name) => ({ busctl: `s "${name}"\n` })
  for (const [computer, name] of [
    [{ ...mac, hostname: 'other.lan', commands: { '/usr/sbin/scutil': 'My-Mac\n' } }, 'my-mac.local'],
    [{ ...windows, hostname: 'DESKTOP-AB12C3' }, 'desktop-ab12c3.local'],
    [{ ...linux, hostname: 'fedora', commands: avahi('fedora-2') }, 'fedora-2.local'],
    [{ ...linux, hostname: 'fedora' }, undefined], // Avahi does not run
    [{ ...windows, hostname: '电脑' }, undefined], // DSH would not start with these
    [{ ...windows, hostname: 'my_pc' }, undefined],
    [{ ...windows, hostname: 'xn--a' }, undefined],
  ]) {
    imitate(computer)
    assert.equal(localName(), name)
    assert.deepEqual(trusted(), ['own.example', ...computer.connections.map(([, address]) => address), name].filter(Boolean))
  }
})
