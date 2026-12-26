# Remote control for DeepSeek Harness

Opens the DeepSeek Harness app that is running on your computer in the browser of your phone or another computer: the
same sessions, live.

The app only listens on the computer it runs on, on a port that changes with every start. This plugin opens port 4750 on
your home network and passes everything on. DSH's own login and its host and origin checks stay in place.

It is made for macOS, Windows and Linux, but so far only used on macOS.

## Use

In DSH, open Settings → Remote control and turn it on. Scan the code with your phone, or use **Copy login link** and open
the link on another computer. After that, the address is enough there. The login lasts 30 days and survives restarts
of DSH. The code and the link change with every start of DSH, and when you sign out a device.

You can also open the address without the code and choose **Request to pair**. The request then shows up in Settings →
Remote control, where you compare the codes and approve or deny it. Below that are the devices that are signed in.

You can use either of the computer's addresses, but a login only counts for the one it was made on:

- `http://<name>.local:4750/` stays the same when the computer's IP changes, but some devices and networks do not support
  it. On Linux it needs Avahi, which many distributions come with. Without it, only the IP is shown.
- `http://<IP>:4750/` works on every device. If the computer gets another IP, restart DSH and sign in again.

If neither opens, a firewall may be blocking port 4750. Windows may ask about this when you first turn it on: allow DSH on
private networks, and make sure that your home network is set as one.

### On the home screen

On an iPhone, open DSH in Safari and choose Share → Add to Home Screen. It then opens full screen, like an app. iOS keeps
its login apart from Safari's, so choose **Request to pair** the first time you open it and allow it in the settings.
Use the `.local` address for this, as the icon always opens the address it was added from.

On Android, Chrome may only add a shortcut that opens in the browser, because the address is not HTTPS. This is not tested.

Good to know:

- A signed-in device can do everything you can in DSH, including running commands on your computer.
- The connection is not encrypted. Turn it off on networks you do not trust, and never open the port to the internet.
- Turning it off cuts every device off. One that was signed in can get in again when you turn it back on.
- Other devices get DSH's own folder picker. The app itself keeps the one of your system.
- On other devices, web links open in the device's own browser, as many sites stay blank in DSH's sidebar there. To
  change that, use DSH's setting **Open chat links in** on that device. Outside the app, each browser keeps its own
  choice, separately for each of the computer's addresses and for the home screen icon. The app's is not affected.
- A link to `localhost` opens from the computer DSH runs on, if its server accepts connections from the network. Many only
  accept them from that computer itself until told otherwise: Vite, for example, needs `--host`. Anyone on your network can
  then open that server without DSH's login. The link is not changed when **Open chat links in** is set to the sidebar.
- To sign out a device, use **Sign out** next to it in Settings → Remote control. It is cut off at once, but shows its
  last screen until it is reloaded. To get in again it needs the new login link or your approval, as the old link stops
  working. Your other devices stay signed in.
- The plugin hides DSH's own Settings → Remote connection page on other devices, as its address and link only work on
  the computer DSH runs on. Where DSH's login page sends you there, use Settings → Remote control in the app instead.

## Install

It works with the DSH desktop app. In DSH, open **Plugins → Add plugin**, paste the address of this repository, enable the
plugin, then quit and reopen DSH:

```text
https://github.com/nyakaspeter/dsh-remote-control
```

When there is a newer version, the plugin's page in **Plugins** shows **Update available**. It asks GitHub for this at most
once a day. To update, add the address again and restart DSH.

To use another port, add this to `~/.dsh/profiles/desktop/cordis.patch.yml`:

```yaml
- id: remote-control
  config:
    port: 4751
```

## Development

To run it from a folder, so that your changes are used:

```sh
npm install --omit=peer
dsh plugin --profile desktop add link:/path/to/dsh-remote-control
```

`npm test` starts a separate copy of the installed app's server with a fake model and opens it in a headless
Brave. It does not touch `~/.dsh` or the running app. It was built against DSH 0.3.0-rc.5. This needs macOS, but
`node --test test/network.test.mjs`, which imitates the networks of all three systems, runs anywhere.

Every push to `main` becomes a release. Give commits [conventional](https://www.conventionalcommits.org) titles, then run
`npm test` and `npm run bump` before pushing. The second one works out the version from the titles (`feat` and breaking
changes raise the middle number, anything else the last one) and puts it into the last commit. GitHub then runs only the
tests that do not need the app, on Windows, and publishes the release. The steps are in `scripts/release.sh`.

If something stops working after a DSH update, check these first:

- the `connection` entry in `cordis.patch.yml`, which replaces all of DSH's own settings for it (now only `trustedHosts`)
- the `webserver/entry-url` event, which gives the token of DSH's own login link, and the `webserver/request` event,
  where the plugin puts it in place of its own. Other devices only ever get a link with the plugin's token, as DSH's
  cannot be replaced without a restart
- `remoteConnection.pairingRequests` and `decidePairing`, used to allow or deny requests, and `deviceHub.list`
- `deviceHub.logouts.request`, used to sign out a device. It is internal to DSH, whose public `requestLogout` refuses
  the app
- `__DSH_DIRECTORY_PICKER_BACKEND__`, which keeps the native folder picker in the app
- the `settings.section` and `settings.section.icon` slots and `dshDesktop`, used for the settings page, and to hide
  DSH's `remote-connection` one on other devices by the button around its icon
- chat links being normal links (`a[href]`) that DSH only opens in its sidebar from a click handler of its own. The
  plugin keeps the click from it on other devices, so that the browser follows the link
- the `link-opening` row in the `settings.general.group.interaction.item` slot, which gets its own choice per browser
