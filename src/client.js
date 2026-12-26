window.__ModuleLoader__.load({
  id: 'dsh-remote-control',
  factory(require) {
    const React = require('react')
    const {
      Button, IconGlobeOutlineRegular, IconRemoteConnectionOutlineMedium, IconRemoteConnectionOutlineRegular,
      Modal, SegmentedControl, Switch, Tag, useClipboardCopy,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement

    const post = async (action, body) => {
      const response = await fetch(new URL(`remote-control/${action}`, document.baseURI), { method: 'POST', body: body && JSON.stringify(body) })
      if (!response.ok) throw new Error(`DSH answered with error ${response.status}. Restarting it may help.`)
      return response.json()
    }

    // The same measures and colors as DSH's own settings pages.
    const column = (gap) => ({ display: 'flex', flexDirection: 'column', gap, minWidth: 0 })
    const text = { margin: 0, fontSize: 14, lineHeight: '22px' }
    const small = { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)' }
    const heading = { ...text, fontWeight: 500 }
    const row = { display: 'flex', alignItems: 'center', gap: 16 }
    const card = {
      padding: 16, borderRadius: 'var(--dsw-radius-xl)', background: 'var(--dsw-alias-settings-card-fill)',
      border: '0.5px solid var(--dsw-alias-settings-card-stroke)',
    }
    const Failure = ({ children }) => h('p', { role: 'alert', style: { ...small, color: 'var(--dsw-alias-state-error-primary)' } }, children)
    const Group = ({ title, children }) => h('section', { style: column(10) },
      h('h3', { style: heading }, title),
      h('div', { style: { ...card, ...column(16) } }, children))

    function SignIn({ addresses }) {
      const [chosen, setChosen] = React.useState(null)
      const { host, url, link, qr, error } = addresses.find((address) => address.host === chosen) ?? addresses[0]
      const { copied, onCopy } = useClipboardCopy(link)
      return h(Group, { title: 'Sign in a device' },
        h('div', { style: { ...row, gap: 20, alignItems: 'stretch', flexWrap: 'wrap' } },
          qr && h('img', {
            alt: 'Login code', width: 176, height: 176, style: { borderRadius: 'var(--dsw-radius-md)' },
            src: `data:image/svg+xml,${encodeURIComponent(qr)}`,
          }),
          h('div', { style: { ...column(12), flex: '1 1 260px' } },
            h(SegmentedControl, {
              id: 'remote-control', value: host, onChange: setChosen, label: 'Address',
              options: addresses.map((address) => ({ value: address.host, label: address.host })),
            }),
            h('div', { id: `remote-control-${host}-panel`, role: 'tabpanel', style: { ...column(12), flex: 1, alignItems: 'flex-start' } },
              error ? h(Failure, null, error) : h(React.Fragment, null,
                h('div', { style: column(2) },
                  h('p', { style: text }, 'Scan the code with your phone'),
                  h('p', { style: small }, 'On a computer, open the login link instead.')),
                h(Button, { variant: 'outline', size: 'sm', onClick: onCopy }, copied ? 'Copied' : 'Copy login link'),
                h('p', { style: { ...small, marginTop: 'auto' } }, 'For the next 30 days, that device only needs ',
                  h('span', { style: { userSelect: 'all', color: 'var(--dsw-alias-label-primary)' } }, url)))))))
    }

    /** Loads something now and every two seconds. */
    const useUpdates = (load) => React.useEffect(() => {
      const refresh = () => load().catch(() => {}) // DSH may be reconnecting; the next one tries again
      refresh()
      const timer = setInterval(refresh, 2000)
      return () => clearInterval(timer)
    }, [])

    // The next two look and read like the ones on DSH's own page, which the app does not show.

    /** Devices that opened the address without the code and asked for access on DSH's login page. */
    function Requests({ remoteConnection }) {
      const [requests, setRequests] = React.useState([])
      const [error, setError] = React.useState(null)
      const load = async () => {
        const { ok, value } = await remoteConnection.pairingRequests()
        if (ok) setRequests(value.requests)
      }
      useUpdates(load)
      const decide = async (id, decision) => {
        setError(null)
        try {
          const { ok, value } = await remoteConnection.decidePairing(id, decision)
          if (!ok) setError('Could not confirm your decision.')
          else if (value === 'unavailable') setError('This request is no longer awaiting approval')
          await load()
        } catch (failure) {
          setError(failure.message)
        }
      }
      return h(Group, { title: 'Pairing requests' },
        h('p', { style: small }, 'Open this app on the other device and request pairing. Compare the codes before approving.'),
        error && h(Failure, null, error),
        // DSH also shows the IP a request came from. Here that is always this computer's own, as this plugin passes it on.
        requests.map(({ id, code }) => h('div', {
          key: id, role: 'group', 'aria-label': 'Pairing request',
          style: { ...row, gap: 12, padding: 12, border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)' },
        },
        h('div', { style: { ...row, gap: 8, flex: 1 } },
          h('span', { style: small }, 'Pairing code'),
          h('code', { style: { fontFamily: 'var(--ds-font-family-code)', fontSize: 16, lineHeight: '24px', letterSpacing: 2 } }, `${code.slice(0, 4)} ${code.slice(4)}`)),
        h('div', { style: { ...row, gap: 8 } },
          h(Button, { variant: 'primary', size: 'sm', onClick: () => decide(id, 'allow') }, 'Approve'),
          h(Button, { variant: 'outline', size: 'sm', onClick: () => decide(id, 'deny') }, 'Deny')))))
    }

    function Devices({ deviceHub, onChange }) {
      const [devices, setDevices] = React.useState([])
      const [leaving, setLeaving] = React.useState(null)
      const [error, setError] = React.useState(null)
      const load = async () => {
        const { ok, value } = await deviceHub.list()
        if (ok) setDevices(value.devices.filter(({ lastLoginAt }) => lastLoginAt).sort((a, b) => b.lastLoginAt - a.lastLoginAt))
      }
      useUpdates(load)
      const signOut = async ({ id, name }) => {
        setLeaving(null)
        setError(null)
        try {
          const { signedOut, ...state } = await post('sign-out', { id })
          onChange(state) // with a new login link
          if (!signedOut) setError(`Could not sign out all sessions on ${name}`)
          await load()
        } catch (failure) {
          setError(failure.message)
        }
      }
      if (devices.length === 0) return null
      const date = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      const tiny = { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
      return h('section', { style: column(10) },
        h('h3', { style: heading }, 'Device management'),
        error && h(Failure, null, error),
        h('ul', { style: { ...card, margin: 0, padding: '0 16px', listStyle: 'none' } },
          devices.map(({ id, kind, model, browser, platform, states, lastLoginAt }, index) => {
            const live = states.some(({ status }) => status === 'live')
            const name = model ?? [browser?.name ?? 'Browser', platform].filter(Boolean).join(' on ')
            return h('li', { key: id, style: { display: 'flex' } },
              h('span', { 'aria-hidden': true, style: { width: 26, paddingTop: 15 } },
                h(kind === 'phone' ? IconRemoteConnectionOutlineRegular : IconGlobeOutlineRegular, { size: 16 })),
              h('div', { style: { ...row, flex: 1, padding: '12px 0 14px', borderTop: index ? '0.5px solid var(--dsw-alias-border-l2)' : 'none' } },
                h('div', { style: { ...column(4), flex: 1 } }, h('div', { style: { ...row, gap: 8 } },
                  h('span', { style: heading }, name),
                  h('span', {
                    style: {
                      ...tiny, ...row, gap: 6, padding: '0 6px', borderRadius: 'var(--dsw-radius-xs)', background: 'var(--dsw-alias-interactive-bg-active)',
                      ...live && { color: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 48%, var(--dsw-alias-label-primary))', background: 'var(--dsw-alias-state-success-tertiary)' },
                    },
                  }, h('i', { style: { width: 4, height: 4, borderRadius: '50%', background: 'currentColor' } }), live ? 'Online' : 'Offline')),
                h('span', { style: tiny }, `Last sign-in ${date.format(lastLoginAt)}`)),
                h(Button, { variant: 'outline', size: 'sm', 'aria-label': `Sign out on ${name}`, onClick: () => setLeaving({ id, name }) }, 'Sign out')))
          })),
        leaving && h(Modal, {
          open: true, title: `Sign out on ${leaving.name}?`, closeLabel: 'Close', backdropBlur: false, onClose: () => setLeaving(null),
          footer: h(React.Fragment, null,
            h(Button, { variant: 'outline', 'data-modal-autofocus': true, style: { minHeight: 44 }, onClick: () => setLeaving(null) }, 'Cancel'),
            h(Button, {
              variant: 'primary', onClick: () => signOut(leaving),
              style: {
                minHeight: 44, color: 'var(--dsw-alias-label-primary-foreground)',
                background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 74%, var(--dsw-alias-label-primary))',
              },
            }, 'Sign out')),
        }, h('p', { style: small }, 'This device will need to sign in again to connect.')))
    }

    function Page({ remoteConnection, deviceHub }) {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(true)
      const run = async (action) => {
        setBusy(true)
        try {
          const next = await post(action)
          setState(next)
          setError(next.error ?? null)
        } catch (failure) {
          setError(failure.message)
        }
        setBusy(false)
      }
      React.useEffect(() => { run('state') }, [])

      return h('div', { style: { ...column(24), padding: '8px 0', color: 'var(--dsw-alias-label-primary)' } },
        h('h2', { style: { margin: '0 0 -8px', fontSize: 18, lineHeight: '28px', fontWeight: 500 } }, 'Remote control'),
        h('div', { style: { ...card, ...column(8) } },
          h('div', { style: row },
            h('div', { style: { ...column(2), flex: 1 } },
              h('p', { style: text }, 'Use DSH from other devices'),
              h('p', { style: small }, 'In the browser of your phone or another computer on the same network.')),
            h(Switch, { checked: Boolean(state?.on), disabled: busy, label: 'Remote control', onChange: (on) => run(on ? 'on' : 'off') })),
          error && h(Failure, null, error)),
        state?.addresses && h(React.Fragment, null,
          h(SignIn, { addresses: state.addresses }),
          h(Requests, { remoteConnection }),
          h(Devices, { deviceHub, onChange: setState }),
          h('p', { style: small }, 'Signed-in devices can do everything you can here, including running commands on this computer. '
            + 'The connection is not encrypted, so turn this off on networks you do not trust.')))
    }

    const LINKS = 'dsh-remote-control.links'
    const ownChoice = () => (localStorage.getItem(LINKS) === 'sidebar' ? 'sidebar' : 'new-tab')

    /** DSH saves "Open chat links in" for all devices together. This makes the same setting save it in this browser. */
    const separateLinkSetting = (ctx) => {
      const name = 'settings.general.group.interaction.item'
      ctx.slots.inject(name, () => {
        const stops = []
        const takeOver = () => {
          const row = ctx.slots.entries(name).find(({ options }) => options.id === 'link-opening')
          if (!row || stops.length > 1) return
          const dsh = row.inject()
          const { linkOpening } = dsh.hooks
          const keep = () => { if (linkOpening.getSnapshot() !== ownChoice()) linkOpening.set(ownChoice()) }
          const setLinkOpening = (choice) => { localStorage.setItem(LINKS, choice); keep() }
          keep()
          stops.push(
            linkOpening.subscribe(keep), // DSH sets it again when it is changed in the app
            ctx.slots.register({ ...row.options, name, priority: -1, locale: row.locale, inject: () => ({ ...dsh, setLinkOpening }) }, row.component),
          )
        }
        stops.push(ctx.slots.subscribe(name, takeOver))
        takeOver()
        return () => stops.forEach((stop) => stop())
      })
    }

    const LOCAL = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/

    /** DSH opens chat links in its sidebar, which is only an iframe outside the app, and many sites refuse to load in
     * one. This keeps the click from DSH, so that the browser follows the link itself. */
    const openInOwnBrowser = (event) => {
      if (ownChoice() === 'sidebar') return
      const link = event.target.closest?.('a[href]')
      if (!link || !/^https?:$/.test(link.protocol)) return
      // The agent means a server on DSH's computer, but here "localhost" is this device.
      if (LOCAL.test(link.hostname) && !LOCAL.test(location.hostname)) link.hostname = location.hostname
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.origin === location.origin) return
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      event.stopPropagation()
    }

    // DSH only looks for new versions of plugins from its catalog and npm. This asks GitHub, at most once a day.
    const RELEASES = 'https://api.github.com/repos/nyakaspeter/dsh-remote-control/releases/latest'
    const CHECKED = 'dsh-remote-control.latest-release'
    const latestRelease = async () => {
      const known = JSON.parse(localStorage.getItem(CHECKED) ?? 'null')
      if (known && Date.now() - known.checkedAt < 24 * 60 * 60 * 1000) return known
      const response = await fetch(RELEASES)
      if (!response.ok) throw new Error(`GitHub answered with error ${response.status}`)
      const { tag_name: tag, html_url: url } = await response.json()
      const release = { version: tag.replace(/^v/, ''), url, checkedAt: Date.now() }
      localStorage.setItem(CHECKED, JSON.stringify(release))
      return release
    }

    /** Next to the version on this plugin's page, when there is a newer one. */
    function UpdateTag({ subject }) {
      const installed = subject.kind === 'bundle' && subject.pkg.name === 'dsh-remote-control' ? subject.pkg.version : undefined
      const [release, setRelease] = React.useState(null)
      React.useEffect(() => {
        if (installed) latestRelease().then(setRelease, () => {}) // no answer, no tag
      }, [installed])
      if (!installed || !release || release.version.localeCompare(installed, 'en', { numeric: true }) <= 0) return null
      return h('a', {
        href: release.url, target: '_blank', rel: 'noopener noreferrer', style: { textDecoration: 'none' },
        title: 'Open the release page. To update, add the address of the repository again and restart DSH.',
      }, h(Tag, { tone: 'info' }, `Update available: v${release.version}`))
    }

    return {
      inject: ['slots', 'remote', 'remote.remoteConnection', 'remote.deviceHub'],
      apply(ctx) {
        ctx.slots.inject('plugins.detail.badge', () => ctx.slots.register({ name: 'plugins.detail.badge', id: 'dsh-remote-control' }, UpdateTag))

        if (!('dshDesktop' in globalThis)) {
          ctx.effect(() => {
            document.addEventListener('click', openInOwnBrowser, true)
            return () => document.removeEventListener('click', openInOwnBrowser, true)
          })
          separateLinkSetting(ctx)
          // DSH's own "Remote connection" page has an address that only works on DSH's computer, and the app's page does
          // the rest. DSH has no way to remove a page, but lets its icon be replaced, and this one hides its button.
          ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
            { name: 'settings.section.icon', id: 'remote-connection' },
            () => h('style', { className: 'dsh-remote-control-hide' }, 'button:has(.dsh-remote-control-hide) { display: none }'),
          ))
          return // The page above is only in the app's own window: turning it off from another device would cut that device off.
        }
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'remote-control', order: 25, label: () => 'Remote control' },
          () => h(Page, { remoteConnection: ctx.remote.remoteConnection, deviceHub: ctx.remote.deviceHub }),
        ))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
          { name: 'settings.section.icon', id: 'remote-control', label: () => 'Remote control' },
          ({ size }) => h(IconRemoteConnectionOutlineMedium, { size }),
        ))
      },
    }
  },
})
