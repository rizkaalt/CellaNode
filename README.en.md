<div align="center">

[![Typing SVG](https://readme-typing-svg.demolab.com?font=Pacifico&size=26&duration=3000&pause=800&color=C9A8E0&center=true&vCenter=true&multiline=false&width=600&lines=Cella;Server+dashboard+for+Android;No+root%2C+runs+in+Termux)](https://github.com/rizkaalt/CellaNode)

![Termux](https://img.shields.io/badge/Termux-C9A8E0?style=for-the-badge&logo=gnometerminal&logoColor=1a0533&labelColor=1a0533)
![Node.js](https://img.shields.io/badge/Node.js-C9A8E0?style=for-the-badge&logo=nodedotjs&logoColor=1a0533&labelColor=1a0533)
![No Root](https://img.shields.io/badge/No-Root-C9A8E0?style=for-the-badge&labelColor=1a0533)
![MIT](https://img.shields.io/badge/License-MIT-C9A8E0?style=for-the-badge&labelColor=1a0533)

Bahasa Indonesia: [README.md](README.md)

</div>

---

# CellaNode

Open source web dashboard and server panel for Android phones, running in [Termux](https://termux.dev).
Monitor CPU, RAM, storage and battery, manage PM2 processes, open a terminal, manage files, and expose the
panel publicly, all from the browser. No root required, Android 8+.

## Quick install

Paste this single command into Termux. It installs the dashboard and every dependency, then starts it.

```bash
pkg update -y && pkg upgrade -y && pkg install -y git && git clone https://github.com/rizkaalt/CellaNode.git && cd CellaNode && chmod +x install.sh && ./install.sh
```

At the end you are asked to create the **admin username and password**, then open `http://localhost:8080`
in the phone browser. There is no default password: you choose it on first run.

<div align="center">

<table>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/b5e722fd7e88.jpg" width="240" alt="Home" /><br /><sub>Home</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/ccb37e6b27bd.jpg" width="240" alt="App management" /><br /><sub>App management</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/78eb6ced4072.jpg" width="240" alt="Notifications" /><br /><sub>Notifications</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/9a6ada40c5d0.jpg" width="240" alt="Files" /><br /><sub>Files</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/7db3302822d5.jpg" width="240" alt="Theme" /><br /><sub>Theme</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/219919e79336.jpg" width="240" alt="Free tunnel" /><br /><sub>Free tunnel</sub></td>
  </tr>
</table>

</div>

## Features

- **Dashboard**: CPU, RAM, storage, battery, uptime, network and device info, all auto-detected
- **PM2 manager**, **web terminal**, **file manager**, **media gallery**
- **Notifications**: Android notifications mirrored to the dashboard (via `termux-api`)
- **Apps**: app shortcuts and a 9router installer
- **Free tunnel**: public access through Try Cloudflare, no account or domain needed
- **Themes**, wallpaper and profile photo
- **`cella` command**: terminal TUI dashboard (see below)

## Terminal TUI

Type `cella` in Termux to open the interactive dashboard (arrow keys and Enter). `install.sh` sets it up
automatically, including an alias in `~/.bashrc`.

<div align="center">
  <img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/c6c9721d42cf.jpg" width="300" alt="cella TUI" />
</div>

```bash
cella                # interactive TUI
cella status         # system and service status
cella logs           # live PM2 logs
cella restart        # restart the server
cella help           # all commands
```

## Without root

Android restricts normal apps, so some readings use fallbacks. CPU usage comes from `/proc/uptime`, cpuidle
and CPU frequency (estimates are marked `est.`). SoC and CPU temperature rows only appear when the phone
exposes those sensors; battery temperature always comes from `termux-api`. Ports below 1024 are not available.

## Install tutorial

1. Install **Termux** from F-Droid or GitHub (the Play Store build is outdated) and **Termux:API** from the same source.
2. Paste the quick install command above into Termux. Allow the storage permission if asked.
3. When prompted, enter an admin username (Enter for `admin`) and a password of at least 6 characters.
4. Open `http://localhost:8080` in the phone browser. From another device on the same WiFi use the address printed at the end, for example `http://192.168.1.10:8080`. If port 8080 is taken, Cella picks the next free port and prints it.
5. Log in with the username and password you just created.

Daily use:

```bash
cd ~/CellaNode
./start.sh            # start or restart
./start.sh --reset    # change admin username and password
cella                 # open the TUI
pm2 logs cella        # view logs
```

Update:

```bash
cd ~/CellaNode && git pull && yarn install --production && ./start.sh
```

More options (port, media folder, auto tunnel) are documented in [`.env.example`](.env.example).

---

<div align="center">

Made by [rizkaalt](https://github.com/rizkaalt) · MIT License

</div>
