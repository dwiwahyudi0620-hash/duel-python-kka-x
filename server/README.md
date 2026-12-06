# Duel Python — Backend Online (r240, port 8827)

Server tunggal (Python stdlib saja, tanpa dependensi) yang melayani **frontend
Duel (file statis yang sama)** + **API `/api/*`** dalam satu origin, supaya
tidak ada masalah mixed content / CORS.

URL publik: **http://117.102.75.4:8827** (butuh NAT forward dst-nat
117.102.75.4:8827 → r240:8827 di MikroTik — per 6 Des 2026 port ini
TERBLOKIR dari internet; dari LAN/Tailscale jalan normal).

## Menjalankan

```bash
cd /home/asistenmuse/duel-python
setsid nohup python3 server.py > /home/asistenmuse/duel-python.log 2>&1 < /dev/null &
# env opsional: DUEL_PORT=8827 DUEL_DB=/home/asistenmuse/duel-python-data/duel.db
# DUEL_STATIC=/home/asistenmuse/duel-python (default: folder induk server.py)
```

Proses tidak tahan reboot — catat PID dan hidupkan ulang setelah reboot.

## Aturan poin (ditampilkan juga di UI)

**poin = total skor game yang dikumpulkan + bonus hasil**
- menang +100 • seri +50 • kalah +25 (partisipasi)

Skor game: benar +100, bonus kecepatan sampai +50, bonus streak +25
(jawaban benar beruntun ke-3 dan seterusnya). Semua skor dihitung ulang
di server dari jawaban per ronde terhadap kunci soal — skor kiriman
klien tidak pernah dipercaya begitu saja.

## Akun

- Registrasi: nama lengkap, username unik 3–20 karakter (huruf/angka/`_`),
  kelas (X-6 s.d. X-12, Lainnya), asal sekolah (default "SMAN 2 Kota
  Mojokerto"), nomor absen (opsional), kata sandi min 4 karakter.
- Kata sandi HANYA disimpan sebagai hash PBKDF2 (100.000 iterasi) + salt.
- Login → token sesi 30 hari (localStorage `duel-python:auth`).
- Rate limit: login maks 5x/menit/IP, registrasi maks 20x/jam/IP.

## Mode

1. **Duel di HP ini (rebut, sudah ada):** dimainkan dengan profil login;
   poin kedua pemain masuk ke akun masing-masing (pemain ke-2 bisa login
   inline, atau Tamu tanpa poin). Solo vs Bot: poin masuk ke akun pemain 1,
   hasil ditentukan dari skor Bot.
2. **Tantangan Async:** A pilih lawan → 5/10 soal → A mainkan set soal acak
   (seed + daftar ID soal tersimpan di server) → skor A tersimpan →
   B lihat "Tantangan Masuk" → B mainkan set soal YANG SAMA (ID + urutan
   sama) → bandingkan skor → pemenang → poin masuk. Bisa ditolak.
   Kedaluwarsa 3 hari.
3. **Duel Online (real-time):** A buat ruang (kode 4 huruf) → undang B
   (pilih dari daftar pemain / masukkan kode) → B gabung → keduanya tekan
   Siap → soal per ronde dikirim via SSE → rebut (timestamp server yang
   menentukan siapa lebih dulu) → dinilai → ronde berikut → hasil akhir →
   poin masuk. Ruang kedaluwarsa 5 menit bila lawan tak gabung. Bila satu
   pemain putus, match dibatalkan dan lawan diberitahu. Fallback polling
   1,5 detik bila SSE gagal.

## Endpoint (ringkas)

- `GET /api/health` • `POST /api/register` • `POST /api/login`
- `GET /api/me` • `GET /api/leaderboard?kelas=` • `GET /api/players?q=`
- `GET /api/history` • `POST /api/match/local`
- `POST /api/challenge` • `GET /api/challenges`
- `GET /api/challenge/<id>` • `POST /api/challenge/<id>/play`
- `POST /api/challenge/<id>/decline`
- `POST /api/room` • `GET /api/rooms/mine` • `GET /api/room/by-code/<kode>`
- `POST /api/room/<id>/join|ready|buzz|answer|next|leave`
- `GET /api/room/<id>/stream` (SSE) • `GET /api/room/<id>/state` (polling)

## Database

SQLite `duel.db` — tabel: `users`, `sessions`, `matches`, `challenges`,
`rooms`. Statistik pemain dihitung dari tabel `users` (poin, menang/kalah/
seri, pertandingan, tantangan dimenangkan, streak terbaik).

## Fallback mode lokal

Bila API tidak terjangkau (mis. GitHub Pages HTTPS memblokir HTTP, atau
offline), aplikasi tetap jalan: Duel di HP ini dengan profil lokal saja,
plus pemberitahuan jelas dan tautan versi lengkap
(http://117.102.75.4:8827).
