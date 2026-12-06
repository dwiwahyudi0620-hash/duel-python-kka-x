# Duel Python — KKA Kelas X

Game duel Python 2 pemain/2 kelompok untuk IFP. Mekanik rebut: siapa cepat menekan, dia menjawab. 82 soal paralel terverifikasi.

## Menjalankan lokal

```bash
python3 -m http.server 8826
# buka http://localhost:8826/
```

## Deploy ke GitHub Pages

1. Buat repo publik **kosong** bernama `duel-python-kka-x` di GitHub.
2. Push seluruh isi folder ini ke branch `main`.
3. Aktifkan Pages: Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`.
4. Akses di `https://<username>.github.io/duel-python-kka-x/`.

**Penting — ikon PNG:** push lewat konektor hanya menerima file teks, jadi
`icon-192.png` dan `icon-512.png` TIDAK ikut ter-push. Unggah kedua PNG itu
manual lewat web GitHub (Add file → Upload files) ke root repo. Manifest juga
mencantumkan `icon.svg` (sizes "any") sehingga PWA tetap bisa diinstal di
GitHub Pages sebelum PNG diunggah.

## Mode online (registrasi, tantangan, duel real-time)

Versi online memakai backend Python stdlib + SQLite di **r240 port 8827**:
http://117.102.75.4:8827 (frontend + API satu origin). Lihat
`server/README.md` untuk aturan poin, endpoint, dan cara menjalankan.

- **Akun:** daftar/masuk dari aplikasi (nama, username unik, kelas, asal
  sekolah, absen opsional, kata sandi min 4 karakter). Kata sandi hanya
  disimpan sebagai hash PBKDF2.
- **Poin:** poin = total skor game + bonus hasil (menang +100, seri +50,
  kalah +25). Skor dihitung ulang di server dari jawaban per ronde.
- **Tantangan Async:** tantang pemain lain, mainkan set soal yang sama,
  skor dibandingkan (kedaluwarsa 3 hari).
- **Duel Online:** ruang berkode 4 huruf, rebut real-time via SSE
  (fallback polling 1,5 detik).
- **Mode lokal tetap jalan** bila server tidak terjangkau (GitHub Pages
  HTTPS memblokir HTTP, atau offline) — dengan pemberitahuan dan tautan
  ke versi lengkap di atas.

## Deploy ke server t310

```bash
# dari VM Muse (lihat ~/TOOLS.md untuk resep SSH)
tar czf - -C . . | ssh -i /home/hatch/.ssh/id_ed25519 \
  -o UserKnownHostsFile=/home/hatch/.ssh/known_hosts \
  -o ProxyCommand="python3 ~/workspace/tools/tailscale-ssh-proxy.py %h %p" \
  asistenmuse@100.104.134.77 "mkdir -p /home/asistenmuse/duel-python-kka-x && tar xzf - -C /home/asistenmuse/duel-python-kka-x"
setsid nohup python3 -m http.server 8826 --directory /home/asistenmuse/duel-python-kka-x > /home/asistenmuse/duel-python-kka-x.log 2>&1 < /dev/null &
```

## Catatan PWA

Service worker hanya terdaftar di HTTPS (atau localhost). Di t310 via HTTP
(Tailscale/LAN) aplikasi tetap jalan normal sebagai web app, tetapi browser
tidak mendaftarkan service worker dan tidak menampilkan prompt instal.
PWA penuh (instal + offline) aktif di GitHub Pages (HTTPS).
