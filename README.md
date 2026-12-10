# SolSafe

Cek keamanan token Solana sebelum membeli. Tempel alamat mint dan lihat laporan risikonya dalam hitungan detik: skor risiko, risiko yang terdeteksi, otoritas mint/freeze, sebaran holder, liquidity yang terkunci, dan data pasar.

## Tech Stack

### Frontend

![HTML5](https://img.shields.io/badge/HTML5-E34F26?logo=html5&logoColor=white) ![CSS3](https://img.shields.io/badge/CSS3-1572B6?logo=css&logoColor=white) ![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black)

### Data

![Solana](https://img.shields.io/badge/Solana-9945FF?logo=solana&logoColor=white) ![CoinGecko](https://img.shields.io/badge/CoinGecko-8DC63F?logo=coingecko&logoColor=white) ![GeckoTerminal](https://img.shields.io/badge/GeckoTerminal-4BCC00?logo=coingecko&logoColor=white) ![DexScreener](https://img.shields.io/badge/DexScreener-17181C) ![RugCheck](https://img.shields.io/badge/RugCheck-FFD60A)

### Hosting

![GitHub Pages](https://img.shields.io/badge/GitHub_Pages-222222?logo=githubpages&logoColor=white)

Buka langsung: https://minaverse.github.io/solsafe/

## Tampilan

Klik untuk melihat tangkapan layar:

<details>
<summary>Home</summary>

<img src="screenshot-home.png" alt="Home SolSafe" width="700">

</details>

<details>
<summary>Token trending</summary>

<img src="screenshot-tokens.png" alt="Token trending SolSafe" width="700">

</details>

<details>
<summary>Hasil pengecekan token (BONK)</summary>

<img src="screenshot-check.png" alt="Hasil pengecekan BONK" width="700">

</details>

## Fitur

- **Skor risiko** — skor RugCheck (0 = risiko terendah, 100 = risiko tertinggi) dengan level Aman / Peringatan / Bahaya, plus skor mentahnya.
- **Risiko yang terdeteksi** — semua flag yang ditemukan RugCheck, ditampilkan di samping skor, bukan sekadar angka.
- **Otoritas token** — status mint authority dan freeze authority (sudah dicabut atau masih aktif).
- **Sebaran holder** — grafik donat holder teratas, dengan daftar lengkap top 10 di balik tombol "Lihat selengkapnya".
- **Liquidity** — persentase liquidity yang terkunci/dibakar, locker yang terdeteksi (Raydium, Jupiter Lock, …), dan total liquidity.
- **Data pasar** — harga, market cap, FDV, volume 24 jam, pair utama, dan umur pair dari DexScreener.
- **Harga live & grafik harga** — grafik candle (1H / 4H / 1D) dari GeckoTerminal dengan harga live yang diperbarui otomatis tiap 30 detik. Token tanpa pool DEX menampilkan "grafik tidak tersedia".
- **Halaman hasil sendiri** — setiap pengecekan terbuka di halaman penuh (bisa dibagikan lewat `?mint=…`, tombol kembali browser berfungsi). Tepat di bawah nama token ada tautan cepat berupa ikon logo: Solscan, X/Twitter token (hanya bila pair mencantumkannya), dan "Beli di DEX" (membuka pair utama di DexScreener).
- **Token trending** — token Solana yang paling ramai diperdagangkan saat ini, dengan filter 1H / 6H / 24H, refresh otomatis tiap 30 detik (baris yang nilainya berubah diberi highlight halus), dan tombol "Muat lebih banyak"; ketuk "Cek" di baris mana pun untuk memeriksa token itu. Trending bukan sinyal keamanan. Catatan: data sumber hanya berubah tiap beberapa menit, jadi angka tidak bergerak tiap detik.
- **Contoh token trending** — di Home, 10 chip token trending teratas lengkap dengan logonya (SOL / BONK / JUP sebagai cadangan bila data trending gagal dimuat); chip baru yang masuk top-10 diberi highlight halus.
- **Setting** — bahasa, tema terang/gelap, timeframe default grafik, nyala-mati refresh harga live, dan hapus riwayat, semua tersimpan di perangkat.
- **Sidebar** — di desktop sidebar bisa diperkecil menjadi ikon saja (preferensi tersimpan); di mobile sidebar terbuka sebagai drawer dari tombol hamburger.
- **Dwibahasa** — Indonesia dan Inggris, dengan toggle (default: Indonesia).
- **Riwayat** — 10 pengecekan terakhir, tersimpan lokal di browser.

## Cara memakai

1. Buka https://minaverse.github.io/solsafe/
2. Tempel alamat mint token Solana — atau ketuk salah satu chip token trending di bawah kolom input.
3. Baca laporannya. Skor hijau bukan berarti "aman": artinya RugCheck menemukan sedikit atau tidak ada masalah. Selalu lakukan riset sendiri.

## Sumber data

| Sumber | Dipakai untuk | API key |
| --- | --- | --- |
| [RugCheck API](https://api.rugcheck.xyz) | Skor risiko, risiko, otoritas, holder, liquidity terkunci | Tidak |
| [DexScreener API](https://api.dexscreener.com) | Harga, market cap, FDV, volume, pair, harga live | Tidak |
| [GeckoTerminal API](https://api.geckoterminal.com) | Candle grafik harga (OHLCV), token trending | Tidak |

Semua data diambil langsung dari browser. Tidak ada backend, akun, koneksi wallet, atau API key.

## Keamanan

Bila API gagal, timeout, atau mengembalikan data yang tidak lengkap, SolSafe menampilkan "Data tidak lengkap — cek manual" dan bukan verdict hijau. Verdict keamanan tidak pernah ditampilkan dari data yang tidak lengkap.

## Struktur file

| File | Isi |
| --- | --- |
| `index.html` | Struktur halaman |
| `styles.css` | Tampilan |
| `app.js` | Logika pengecekan, grafik, trending, dan setting |
| `lib/` | Library grafik TradingView Lightweight Charts v4.2.3 (Apache 2.0), disimpan lokal — tanpa CDN saat runtime |
| `assets/` | Logo partner (PNG resmi Solscan, DexScreener, Orca, Raydium) |
| `screenshot-home.png` | Tampilan Home |
| `screenshot-tokens.png` | Tampilan tab Token |
| `screenshot-check.png` | Tampilan hasil pengecekan |
| `README.md` | Dokumentasi ini |

Untuk menjalankan lokal, sajikan folder ini dengan server statis apa pun, contoh:

```bash
python3 -m http.server 8000
```

lalu buka http://localhost:8000/

## Contributors

Thanks to all contributors

[![Contributors](https://contrib.rocks/image?repo=minaverse/solsafe)](https://github.com/minaverse/solsafe/graphs/contributors)

- [minaverse](https://github.com/minaverse) — maintainer, pembuat SolSafe
- [srinvokers](https://github.com/srinvokers) — PR #1 (race condition & validasi URL) dan PR #2 (CSP, fmtPrice, donat holder, logo assets)

## Lisensi

MIT — lihat [LICENSE](LICENSE).
