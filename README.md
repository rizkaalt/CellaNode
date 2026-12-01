<div align="center">

[![Typing SVG](https://readme-typing-svg.demolab.com?font=Pacifico&size=26&duration=3000&pause=800&color=C9A8E0&center=true&vCenter=true&multiline=false&width=600&lines=Cella;Dashboard+server+untuk+HP+Android;Tanpa+root%2C+jalan+di+Termux)](https://github.com/rizkaalt/CellaNode)

![Termux](https://img.shields.io/badge/Termux-C9A8E0?style=for-the-badge&logo=gnometerminal&logoColor=1a0533&labelColor=1a0533)
![Node.js](https://img.shields.io/badge/Node.js-C9A8E0?style=for-the-badge&logo=nodedotjs&logoColor=1a0533&labelColor=1a0533)
![Tanpa Root](https://img.shields.io/badge/Tanpa-Root-C9A8E0?style=for-the-badge&labelColor=1a0533)
![MIT](https://img.shields.io/badge/Lisensi-MIT-C9A8E0?style=for-the-badge&labelColor=1a0533)

English: [README.en.md](README.en.md)

</div>

---

# CellaNode

Dashboard web dan panel server open source untuk HP Android. Pantau CPU, RAM, storage dan baterai,
kelola proses PM2, buka terminal, kelola file, dan buka akses publik, semuanya dari browser.

```text
Tentang Cella

Nama     : CellaNode
Platform : Android 8+ (Termux)
Root     : tidak perlu
Stack    : Node.js · Express · Socket.IO
Port     : 8080 (otomatis naik kalau terpakai)
Install  : satu perintah, di bawah ini
```

## Install cepat

Salin dan tempel satu perintah ini di Termux. Perintah ini memasang dashboard beserta semua dependensinya,
lalu langsung menjalankannya.

```bash
pkg update -y && pkg upgrade -y && pkg install -y git && git clone https://github.com/rizkaalt/CellaNode.git && cd CellaNode && chmod +x install.sh && ./install.sh
```

Di akhir instalasi kamu akan diminta membuat **username dan password admin**, lalu buka
`http://localhost:8080` di browser HP. Langkah lengkapnya ada di [Tutorial install](#tutorial-install).

---

<div align="center">

**Tampilan**

<table>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/b5e722fd7e88.jpg" width="240" alt="Home" /><br /><sub>Home</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/ccb37e6b27bd.jpg" width="240" alt="App management" /><br /><sub>App management</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/78eb6ced4072.jpg" width="240" alt="Notifikasi" /><br /><sub>Notifikasi</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/9a6ada40c5d0.jpg" width="240" alt="Files" /><br /><sub>Files</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/7db3302822d5.jpg" width="240" alt="Tema" /><br /><sub>Tema</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/219919e79336.jpg" width="240" alt="Free tunnel" /><br /><sub>Free tunnel</sub></td>
  </tr>
</table>

</div>

---

## Fitur

- **Dashboard**: CPU, RAM, storage, baterai, uptime, jaringan, dan info perangkat. Semua terdeteksi otomatis.
- **PM2 manager**: lihat, start, stop, restart, dan bersihkan log proses.
- **Terminal web**: shell Termux asli di browser.
- **File manager**: jelajah, upload, download (folder jadi ZIP), edit, dan ekstrak.
- **Galeri media**: upload foto dan video, thumbnail lewat ffmpeg.
- **Notifikasi**: notifikasi Android tampil di dashboard (lewat `termux-api`).
- **Apps**: shortcut aplikasi dan installer 9router.
- **SSH**: menjaga `sshd` Termux tetap hidup.
- **Free tunnel**: akses publik gratis lewat Try Cloudflare, tanpa akun dan tanpa domain.
- **Tema**: tema, wallpaper, dan foto profil sendiri.
- **Perintah `cella`**: dashboard TUI di terminal (lihat bawah).

## TUI di terminal

Ketik `cella` di Termux untuk membuka dashboard interaktif (navigasi panah dan Enter). Perintah ini dipasang
otomatis oleh `install.sh`, lengkap dengan alias di `~/.bashrc`.

<div align="center">
  <img src="https://raw.githubusercontent.com/calisadb/database-uploader/main/uploads/2026/12/c6c9721d42cf.jpg" width="300" alt="TUI cella" />
</div>

```bash
cella                # TUI interaktif
cella status         # status sistem dan layanan
cella logs           # log PM2 langsung
cella restart        # restart server
cella help           # semua perintah
```

## Tanpa root, ada batasnya

Android membatasi aplikasi biasa, jadi sebagian data dibaca lewat jalur cadangan:

- **CPU**: `/proc/stat` diblokir di Android 8+. Cella memakai `/proc/uptime` untuk total, cpuidle untuk per core, dan frekuensi CPU sebagai perkiraan (ditandai `est.`).
- **Suhu**: baris SoC dan CPU hanya tampil kalau HP membuka sensornya. Suhu baterai selalu ada lewat `termux-api`.
- **Port** di bawah 1024 tidak bisa dipakai.

Android 12+: aktifkan Opsi pengembang > **Nonaktifkan batasan proses turunan**, nyalakan Wake lock di dashboard,
dan kecualikan Termux dari penghemat baterai.

---

## Tutorial install

**1. Siapkan aplikasi**

- Pasang **Termux** dari F-Droid atau GitHub. Versi Play Store sudah usang dan tidak jalan.
- Pasang **Termux:API** dari sumber yang sama dengan Termux (untuk baterai dan notifikasi).

**2. Jalankan satu perintah**

Buka Termux, salin dan tempel:

```bash
pkg update -y && pkg upgrade -y && pkg install -y git && git clone https://github.com/rizkaalt/CellaNode.git && cd CellaNode && chmod +x install.sh && ./install.sh
```

Perintah ini mengerjakan semuanya berurutan: update paket, pasang git, clone repo, lalu `install.sh`
memasang nodejs, pm2, yarn, cloudflared, ffmpeg dan modul project, kemudian menjalankan `./start.sh`.
Kalau muncul dialog izin storage di HP, pilih **Izinkan**.

**3. Buat username dan password admin**

Saat pertama kali jalan, kamu akan ditanya:

```text
=== Setup login Cella ===
Username admin [admin]:      <- ketik username, atau Enter untuk "admin"
Password:                    <- minimal 6 karakter (tidak tampil saat diketik)
Ulangi password:
```

Tidak ada password bawaan. Login ini kamu yang buat sendiri, disimpan sebagai hash bcrypt di `.env`.
Session secret dibuat otomatis, tidak perlu diisi.

**4. Buka dashboard**

Setelah muncul `Cella berjalan`, buka browser di HP dan masuk ke:

```text
http://localhost:8080
```

Dari perangkat lain yang satu WiFi, pakai alamat yang tampil di akhir instalasi, contoh `http://192.168.1.10:8080`.
Kalau port 8080 sudah terpakai, Cella otomatis memakai port berikutnya dan menampilkannya di layar.
Login dengan username dan password yang tadi dibuat.

**5. Selesai**

Perintah sehari-hari:

```bash
cd ~/CellaNode
./start.sh            # jalankan atau restart
./start.sh --reset    # ganti username dan password admin
cella                 # buka TUI
pm2 logs cella        # lihat log
```

Update ke versi terbaru:

```bash
cd ~/CellaNode && git pull && yarn install --production && ./start.sh
```

Pengaturan lain (port, folder media, tunnel otomatis, dan seterusnya) ada di
[`.env.example`](.env.example). Salin ke `.env` kalau mau mengubahnya manual.

---

<div align="center">

Dibuat oleh [rizkaalt](https://github.com/rizkaalt) · Lisensi MIT

</div>
