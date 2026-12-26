import { execFileSync } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { hostname, networkInterfaces } from 'node:os'

const ask = (program, ...args) => execFileSync(program, args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()

/** The name this computer announces on the network, which stays the same when its IP changes. macOS and Avahi, which
 * does this on Linux, can announce another one than the hostname. `cordis.patch.yml` finds it the same way. */
export const localName = () => {
  try {
    const name = process.platform === 'darwin' ? ask('/usr/sbin/scutil', '--get', 'LocalHostName')
      : process.platform === 'linux' ? ask('busctl', '--auto-start=no', 'call', 'org.freedesktop.Avahi', '/', 'org.freedesktop.Avahi.Server', 'GetHostName').slice(3, -1) // s "name"
        : hostname().split('.')[0]
    return `${/^(?!xn--)[a-z0-9-]+$/.exec(name.toLowerCase())[0]}.local`
  } catch {} // Avahi does not run, or DSH would not take the name
}

/** The IP the system would use to reach another network. Nothing is sent. */
const usedIp = () => new Promise((resolve) => {
  const socket = createSocket('udp4')
  const done = (address) => { socket.close(); resolve(address) }
  socket.on('error', () => done())
  socket.connect(9, '192.0.2.1', (error) => done(error ? undefined : socket.address().address))
})

/** This computer's IP on the network, by cable or Wi-Fi. VPNs have no hardware address. When one takes all traffic, or
 * without a router, the usual names of cable and Wi-Fi connections tell them from those of virtual machines. */
export const ip = async () => {
  const all = Object.entries(networkInterfaces()).flatMap(([name, addresses]) => addresses.map((one) => ({ ...one, name })))
    .filter(({ family, internal, mac, address }) => family === 'IPv4' && !internal && mac !== '00:00:00:00:00:00' && !address.startsWith('169.254.'))
  const used = await usedIp()
  return (all.find(({ address }) => address === used) ?? all.find(({ name }) => /^(en|eth|wl|wi-?fi)/i.test(name)) ?? all[0])?.address
}
