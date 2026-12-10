/* SolSafe — Fase 1 + Fase 2 + Fase 4 (chart harga live) + Fase 5 (token
 * trending & halaman hasil sendiri) + Fase 6/7 (ikon tautan & sidebar
 * mobile) + Fase 8 (chip contoh = 3 token trending teratas)
 * Client-side, tanpa backend. Data dari RugCheck API, DexScreener API, dan
 * GeckoTerminal API (ketiganya gratis, tanpa key).
 * ATURAN KERAS: kalau data KRITIS RugCheck gagal / timeout / tidak lengkap ->
 * tampilkan "Data tidak lengkap", JANGAN PERNAH menampilkan verdict hijau dari
 * data setengah jadi. DexScreener bersifat opsional per bagian: kalau gagal,
 * bagian Data Pasar menampilkan "data tidak tersedia" sementara verdict
 * RugCheck (yang datanya lengkap) tetap tampil — verdict tidak pernah
 * diturunkan dari DexScreener.
 *
 * Bentuk respons RugCheck (diverifikasi live 2026-12-10):
 *   GET /v1/tokens/{mint}/report/summary ->
 *     { tokenProgram, tokenType, risks: [{name, value, description, score, level}],
 *       score (mentah, aditif, makin tinggi makin berisiko),
 *       score_normalised (0-100, makin tinggi makin berisiko), lpLockedPct }
 *   GET /v1/tokens/{mint}/report ->
 *     { ..., score, score_normalised, risks,
 *       mintAuthority (null = dicabut, string = masih aktif),
 *       freezeAuthority (null = dicabut, string = masih aktif),
 *       tokenMeta: { name, symbol, uri, mutable, updateAuthority },
 *       topHolders: [{address, owner, pct, uiAmount, insider}] (null untuk
 *         token tanpa data holder, mis. Wrapped SOL),
 *       totalHolders (number, 0 kalau tidak ada data),
 *       lockers: {addr: {programID, tokenAccount, owner, uri}},
 *       knownAccounts: {addr: {name, type}},
 *       markets: [...] (null kalau tidak ada market),
 *       totalMarketLiquidity (number) }
 *   Endpoint GET /v1/tokens/{mint}/lockers BUTUH PAKET BERBAYAR (401) — JANGAN
 *   dipakai. Data locker diambil dari field `lockers` di full report.
 *   Error: HTTP 400 + {"error": "..."} untuk mint yang tidak valid / tidak ada laporan.
 * Level dari skor mentah (RugCheck): Good 0-999, Warning 1000-4999, Danger 5000+.
 *
 * Bentuk respons DexScreener (diverifikasi live 2026-12-10):
 *   GET /token-pairs/v1/solana/{mint} -> ARRAY (bukan {pairs:[...]}), maks 30
 *     pair; [] kalau token belum punya pool. Tiap pair:
 *     { dexId, pairAddress, url, baseToken: {symbol}, quoteToken: {symbol},
 *       priceUsd (string, bisa null), marketCap (number|null),
 *       fdv (number|null), liquidity: {usd}, volume: {h24},
 *       pairCreatedAt (ms epoch|null),
 *       info: { socials: [{type, url}] } (type "twitter" bila ada; BONK:
 *         https://twitter.com/bonk_inu — RugCheck report TIDAK punya field
 *         twitter/social sama sekali, jadi DexScreener satu-satunya sumber) }
 *   Pair utama = pair dengan liquidity.usd terbesar.
 *   GET /tokens/v1/solana/{mint} -> ARRAY token, tiap item { priceUsd }
 *     (dipakai polling harga live 30 detik di Fase 4).
 *
 * Bentuk respons GeckoTerminal OHLCV (diverifikasi live 2026-12-10, CORS
 * browser terbuka):
 *   GET /networks/solana/pools/{poolAddress}/ohlcv/{timeframe}?aggregate={n}&limit=168&currency=usd
 *     timeframe: hour | day; aggregate: 1 (1H), 4 (4H), 1 (1D)
 *     -> {data: {attributes: {ohlcv_list: [[ts, open, high, low, close, volume], ...]}}}
 *     (daftar terbaru dulu; diurutkan menaik sebelum di-render). Limit gratis
 *     ~30 req/menit — polling harga hanya ke DexScreener, bukan ke sini.
 *   Library chart: TradingView Lightweight Charts v4.2.3, di-vendor di
 *   lib/lightweight-charts.standalone.production.js (tanpa CDN saat runtime).
 */
'use strict';

var API_BASE = 'https://api.rugcheck.xyz/v1/tokens';
var DX_BASE = 'https://api.dexscreener.com';
var FETCH_TIMEOUT_MS = 15000; /* batas per request: spinner tidak pernah
 * menggantung lebih dari ini; sumber opsional (DexScreener) TIDAK PERNAH
 * memblokir hasil kritis (lihat fetchReport/runCheck) */
/* Nama program locker yang dikenal; program lain ditampilkan sebagai ID singkat. */
var LOCKER_PROGRAMS = {
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium',
  'LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn': 'Jupiter Lock'
};
var HISTORY_KEY = 'solsafe-history';
var HISTORY_MAX = 10;
var LANG_KEY = 'solsafe-lang';
var THEME_KEY = 'solsafe-theme';
var CHART_TF_KEY = 'solsafe-chart-tf';
var AUTO_REFRESH_KEY = 'solsafe-autorefresh';
var GT_TRENDING = 'https://api.geckoterminal.com/api/v2/networks/solana/trending_pools';
var BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

var EXAMPLES = [
  { name: 'Wrapped SOL', symbol: 'SOL', mint: 'So11111111111111111111111111111111111111112' },
  { name: 'Bonk', symbol: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' },
  { name: 'Jupiter', symbol: 'JUP', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' }
];

/* ---------------- i18n ---------------- */
var I18N = {
  id: {
    appTagline: 'Cek keamanan token Solana sebelum beli',
    navCheck: 'Home',
    navTokens: 'Token',
    navHistory: 'Riwayat',
    navHowto: 'Cara Menggunakan',
    navAbout: 'Tentang Kami',
    navSettings: 'Setting',
    menuOpen: 'Buka menu',
    menuClose: 'Tutup menu',
    sidebarCollapse: 'Perkecil sidebar',
    sidebarExpand: 'Perluas sidebar',
    backBtn: 'Kembali',
    checkTitle: 'Cek Token',
    checkSub: 'Tempel alamat mint token Solana, lihat skor risikonya dalam hitungan detik.',
    inputLabel: 'Alamat mint token',
    checkBtn: 'Cek Keamanan',
    checking: 'Memeriksa…',
    invalidFormat: 'Alamat mint tidak valid. Harus 32–44 karakter base58 (tanpa 0, O, I, l).',
    examplesTitle: 'Coba token trending:',
    examplesTitleFallback: 'Coba dengan contoh:',
    resultTitle: 'Hasil Pemeriksaan',
    scoreLabel: 'Skor risiko',
    scoreHint: '0 = risiko terendah, 100 = risiko tertinggi (RugCheck).',
    rawScore: 'Skor mentah RugCheck',
    levelGood: 'Aman',
    levelWarn: 'Hati-hati',
    levelDanger: 'Berbahaya',
    levelIncomplete: 'Data tidak lengkap',
    risksTitle: 'Risiko terdeteksi',
    risksWhy: 'Sinyal yang ditemukan RugCheck dari data on-chain token ini.',
    noRisks: 'Tidak ada risiko terdeteksi oleh RugCheck.',
    riskWarn: 'Peringatan',
    riskDanger: 'Bahaya',
    authTitle: 'Otoritas token',
    authWhy: 'Otoritas menentukan apa yang masih bisa dilakukan pembuat token terhadap token ini.',
    mintAuth: 'Mint authority',
    freezeAuth: 'Freeze authority',
    revoked: 'Dicabut',
    active: 'Masih aktif',
    mintAuthWhy: 'Kalau masih aktif, pembuat token bisa mencetak token baru kapan saja.',
    freezeAuthWhy: 'Kalau masih aktif, pembuat token bisa membekukan token di wallet siapa pun.',
    incompleteTitle: 'Data tidak lengkap — cek manual',
    incompleteBody: 'Laporan tidak bisa dibuat karena data dari RugCheck tidak lengkap atau permintaannya gagal. Jangan anggap token ini aman.',
    retry: 'Coba lagi',
    errNetwork: 'Tidak bisa terhubung ke RugCheck. Periksa koneksi internetmu, lalu coba lagi.',
    errNotFound: 'RugCheck tidak bisa membuat laporan untuk alamat ini. Token mungkin belum terdaftar atau tidak ada.',
    errRate: 'Terlalu banyak permintaan ke RugCheck. Tunggu sebentar, lalu coba lagi.',
    errIncomplete: 'Respons RugCheck tidak berisi data yang dibutuhkan.',
    copyLink: 'Salin tautan hasil',
    copied: 'Tautan disalin',
    historyTitle: 'Riwayat pengecekan',
    historySub: '10 pengecekan terakhir, tersimpan di perangkat ini saja.',
    historyEmpty: 'Belum ada pengecekan.',
    historyClear: 'Hapus riwayat',
    howtoTitle: 'Cara Menggunakan',
    howtoSub: 'Tiga langkah mudah memeriksa token sebelum membeli.',
    howtoStep1Title: 'Tempel alamat mint',
    howtoStep1Body: 'Tempel alamat mint token Solana ke kolom di halaman Home — atau ketuk salah satu token trending di bawah kolom.',
    howtoStep2Title: 'Tekan "Cek Keamanan"',
    howtoStep2Body: 'Tekan tombolnya dan tunggu beberapa detik selagi SolSafe mengambil data dari RugCheck dan DexScreener.',
    howtoStep3Title: 'Baca skor beserta flag-nya',
    howtoStep3Body: 'Jangan baca skor sendirian — selalu lihat daftar flag di bawahnya.',
    howtoSectionsTitle: 'Memahami tiap bagian laporan',
    howtoSecRisks: 'Risiko terdeteksi',
    howtoSecRisksBody: 'Sinyal yang ditemukan RugCheck dari data on-chain token ini — misalnya mint authority masih aktif atau metadata masih bisa diubah.',
    howtoSecAuth: 'Otoritas token',
    howtoSecAuthBody: 'Apakah pembuat token masih bisa mencetak token baru (mint authority) atau membekukan token di wallet siapa pun (freeze authority). Idealnya keduanya sudah dicabut.',
    howtoSecHolders: 'Sebaran holder',
    howtoSecHoldersBody: 'Seberapa besar suplai dipegang segelintir wallet. Ketuk "Lihat selengkapnya" untuk daftar 10 holder teratas.',
    howtoSecLiq: 'Liquidity',
    howtoSecLiqBody: 'Berapa persen liquidity yang terkunci atau dibakar, dan siapa locker-nya.',
    howtoSecMarket: 'Data pasar',
    howtoSecMarketBody: 'Harga, market cap, FDV, dan volume 24 jam dari pool DEX terbesar.',
    howtoSecLinks: 'Tautan keluar',
    howtoSecLinksBody: 'Tautan ke RugCheck, DexScreener, dan Solscan untuk verifikasi sendiri.',
    howtoTipsTitle: 'Tips',
    howtoTip1: 'Cek dulu sebelum membeli — laporan ini screening awal, bukan jaminan token aman.',
    howtoTip2: 'Skor bisa berubah dari waktu ke waktu; cek ulang sebelum mengambil keputusan.',
    howtoTip3: 'Kalau muncul "Data tidak lengkap", datanya belum cukup untuk memberi verdict — bukan berarti token itu aman.',
    aboutTitle: 'Tentang Kami',
    aboutWhatTitle: 'Apa itu SolSafe',
    aboutWhatBody: 'SolSafe adalah alat gratis untuk memeriksa keamanan token Solana sebelum membeli. Tempel alamat mint, dan dalam hitungan detik kamu bisa melihat skor risiko, sebaran holder, liquidity, dan data pasarnya.',
    aboutMadeTitle: 'Dibuat oleh minaverse',
    aboutMadeBody: 'SolSafe dibuat oleh minaverse (Karina) sebagai project open-source di GitHub — kode sumbernya terbuka.',
    aboutDataTitle: 'Sumber data',
    aboutDataBody: 'Data diambil dari tiga API publik gratis: RugCheck (skor risiko dan data on-chain), DexScreener (data pasar), dan GeckoTerminal (grafik harga dan token trending).',
    aboutPrinciplesTitle: 'Prinsip kami',
    aboutPrinciple1: 'Client-side — tidak ada server, semua berjalan di browser kamu.',
    aboutPrinciple2: 'Read-only — aplikasi hanya membaca data publik, tidak pernah mengubah apa pun.',
    aboutPrinciple3: 'Tanpa dompet — tidak perlu menghubungkan wallet apa pun.',
    aboutPrinciple4: 'Tanpa akun — tidak perlu daftar atau masuk.',
    aboutPrinciple5: 'Tanpa pengumpulan data — riwayat cek hanya tersimpan di perangkatmu.',
    aboutPrinciple6: 'Gratis — tanpa biaya, tanpa API key, tanpa iklan.',
    aboutDisclaimerTitle: 'Disclaimer',
    aboutDisclaimerBody: 'SolSafe hanya screening awal berdasarkan data publik. Skor bisa berubah dan tidak menjamin sebuah token aman. Ini bukan saran keuangan — selalu lakukan riset sendiri.',
    holdersTitle: 'Sebaran holder',
    holdersWhy: 'Kalau suplai menumpuk di segelintir wallet, penjualan serentak dari mereka bisa menjatuhkan harga dengan tajam.',
    holdersEmpty: 'RugCheck tidak menyediakan data holder untuk token ini.',
    holdersTotal: 'Total holder: {n}',
    top10Share: 'Top 10 menguasai {p}% suplai',
    holdersConcentrated: 'Konsentrasi tinggi: top 10 holder menguasai lebih dari separuh suplai.',
    showMore: 'Lihat selengkapnya',
    showLess: 'Lihat lebih sedikit',
    holdersRest: 'Sisa suplai',
    holdersTop10Center: 'Top 10 menguasai',
    holdersGroup6to10: 'Holder 6–10',
    insiderTag: 'Insider',
    liquidityTitle: 'Liquidity',
    liquidityWhy: 'Liquidity yang terkunci atau dibakar tidak bisa ditarik pembuat token, jadi risiko rug pull lewat penarikan liquidity lebih kecil.',
    liquidityEmpty: 'Belum ada pool / data liquidity tidak tersedia untuk token ini.',
    lockedPct: 'Liquidity terkunci',
    totalLiq: 'Total likuiditas',
    lockersCount: 'Locker terdeteksi',
    viewLocker: 'Lihat locker',
    moreLockers: '+{n} locker lainnya',
    marketTitle: 'Data pasar',
    marketEmpty: 'Belum ada pool di DEX — data pasar tidak tersedia untuk token ini.',
    marketLoading: 'Memuat data pasar…',
    price: 'Harga',
    marketCap: 'Market cap',
    fdv: 'FDV',
    volume24h: 'Volume 24 jam',
    pairLiq: 'Likuiditas pair',
    dex: 'DEX',
    pairAge: 'Umur pair',
    viewPair: 'Lihat pair di DexScreener',
    chartTitle: 'Grafik harga',
    chartUpdated: 'diperbarui {s} detik lalu',
    chartAutoRefresh: '· refresh otomatis tiap 30 detik',
    chartUnavailable: 'Chart tidak tersedia untuk token ini — token belum punya pool di DEX.',
    chartError: 'Grafik gagal dimuat. Periksa koneksi internetmu, lalu coba lagi.',
    chartRate: 'Terlalu banyak permintaan ke GeckoTerminal. Tunggu sebentar, lalu coba lagi.',
    chartLibError: 'Library chart gagal dimuat. Coba muat ulang halaman.',
    chartLoading: 'Memuat grafik…',
    chartSource: 'Sumber data chart: GeckoTerminal (gratis, tanpa API key).',
    howtoSecChart: 'Grafik harga',
    howtoSecChartBody: 'Grafik candle pool DEX terbesar, harga live tiap 30 detik. Token tanpa pool tidak punya grafik.',
    howtoSecTokens: 'Token Trending',
    howtoSecTokensBody: 'Token Solana yang paling ramai diperdagangkan. Trending bukan berarti aman — ketuk "Cek" di baris mana pun untuk memeriksa token itu.',
    howtoSecSettings: 'Setting',
    howtoSecSettingsBody: 'Atur bahasa, tema, timeframe default chart, dan refresh harga live.',
    linksTitle: 'Tautan keluar',
    linkSolscan: 'Solscan',
    linkTwitter: 'X (Twitter)',
    linkBuyDex: 'Beli di DEX',
    partnersTitle: 'Partner',
    howItWorksTitle: 'Cara Kerja',
    howStep1Title: 'Tempel alamat mint',
    howStep1Body: 'Tempel alamat mint token Solana di kolom cek.',
    howStep2Title: 'SolSafe memeriksa datanya',
    howStep2Body: 'Skor risiko, otoritas, holder, dan liquidity dicek dari data publik.',
    howStep3Title: 'Baca laporan, putuskan sendiri',
    howStep3Body: 'Trending bukan berarti aman — selalu lakukan riset sendiri.',
    aboutShortBody: 'SolSafe adalah alat gratis untuk memeriksa keamanan token Solana sebelum membeli, memakai data publik RugCheck, DexScreener, dan GeckoTerminal. Ini bukan saran keuangan — selalu lakukan riset sendiri.',
    socialGithub: 'GitHub Karina (minaverse)',
    socialX: 'X Karina (@shillerchain)',
    tokenLabel: 'Token',
    tokensTitle: 'Token Trending',
    tokensSub: 'Token Solana yang paling ramai diperdagangkan saat ini.',
    tokensDisclaimer: 'Trending berdasarkan aktivitas trading — bukan rekomendasi dan bukan berarti aman. Selalu cek keamanan token dulu sebelum membeli.',
    tokensSource: 'Data trending: GeckoTerminal (gratis, tanpa API key).',
    tokensRefresh: 'Refresh',
    tokensUpdating: 'Memperbarui…',
    tokensUpdated: 'diperbarui {s} detik lalu',
    tokensUpdateFailed: 'Gagal memperbarui daftar — menampilkan data terakhir.',
    tokensLoading: 'Memuat token trending…',
    tokensError: 'Tidak bisa memuat token trending. Periksa koneksi internetmu, lalu coba lagi.',
    tokensRate: 'Terlalu banyak permintaan ke GeckoTerminal. Tunggu sebentar, lalu coba lagi.',
    tokensLoadMore: 'Muat lebih banyak',
    tokensCheck: 'Cek',
    tokensPrice: 'Harga',
    tokensFdv: 'FDV',
    tokensVolume: 'Volume',
    tokensTxns: 'Transaksi',
    tokensDex: 'DEX',
    tokensAge: 'Umur pool',
    tokensBuys: 'Beli',
    tokensSells: 'Jual',
    settingsTitle: 'Setting',
    settingsLang: 'Bahasa',
    settingsTheme: 'Tema',
    settingsThemeLight: 'Terang',
    settingsThemeDark: 'Gelap',
    settingsChartTf: 'Timeframe default chart',
    settingsChartTfBody: 'Dipakai saat membuka grafik harga.',
    settingsAutoRefresh: 'Refresh harga live',
    settingsAutoRefreshBody: 'Perbarui harga live tiap 30 detik saat melihat grafik.',
    settingsClearHistory: 'Hapus riwayat',
    settingsClearHistoryBody: 'Menghapus 10 pengecekan terakhir.',
    settingsClearConfirm: 'Ketuk lagi untuk mengonfirmasi',
    settingsCleared: 'Riwayat dihapus.',
    settingsReset: 'Reset pengaturan',
    settingsResetBtn: 'Reset',
    settingsResetDone: 'Pengaturan direset.',
    chartAutoRefreshOff: 'refresh otomatis mati'
  },
  en: {
    appTagline: 'Check a Solana token’s safety before you buy',
    navCheck: 'Home',
    navTokens: 'Token',
    navHistory: 'History',
    navHowto: 'How to Use',
    navAbout: 'About Us',
    navSettings: 'Settings',
    menuOpen: 'Open menu',
    menuClose: 'Close menu',
    sidebarCollapse: 'Collapse sidebar',
    sidebarExpand: 'Expand sidebar',
    backBtn: 'Back',
    checkTitle: 'Check a Token',
    checkSub: 'Paste a Solana token mint address and see its risk score in seconds.',
    inputLabel: 'Token mint address',
    checkBtn: 'Check Safety',
    checking: 'Checking…',
    invalidFormat: 'Invalid mint address. Must be 32–44 base58 characters (no 0, O, I, l).',
    examplesTitle: 'Try a trending token:',
    examplesTitleFallback: 'Try an example:',
    resultTitle: 'Check Result',
    scoreLabel: 'Risk score',
    scoreHint: '0 = lowest risk, 100 = highest risk (RugCheck).',
    rawScore: 'Raw RugCheck score',
    levelGood: 'Low risk',
    levelWarn: 'Caution',
    levelDanger: 'High risk',
    levelIncomplete: 'Incomplete data',
    risksTitle: 'Detected risks',
    risksWhy: 'Signals RugCheck found in this token’s on-chain data.',
    noRisks: 'No risks detected by RugCheck.',
    riskWarn: 'Warning',
    riskDanger: 'Danger',
    authTitle: 'Token authorities',
    authWhy: 'Authorities decide what the token creator can still do to this token.',
    mintAuth: 'Mint authority',
    freezeAuth: 'Freeze authority',
    revoked: 'Revoked',
    active: 'Still active',
    mintAuthWhy: 'If still active, the token creator can mint new tokens at any time.',
    freezeAuthWhy: 'If still active, the token creator can freeze tokens in anyone’s wallet.',
    incompleteTitle: 'Incomplete data — check manually',
    incompleteBody: 'The report could not be built because RugCheck data was incomplete or the request failed. Do not treat this token as safe.',
    retry: 'Try again',
    errNetwork: 'Could not reach RugCheck. Check your connection and try again.',
    errNotFound: 'RugCheck could not build a report for this address. The token may not be listed or may not exist.',
    errRate: 'Too many requests to RugCheck. Wait a moment, then try again.',
    errIncomplete: 'The RugCheck response did not contain the data needed.',
    copyLink: 'Copy result link',
    copied: 'Link copied',
    historyTitle: 'Check history',
    historySub: 'Your last 10 checks, stored on this device only.',
    historyEmpty: 'No checks yet.',
    historyClear: 'Clear history',
    howtoTitle: 'How to Use',
    howtoSub: 'Three easy steps to check a token before you buy.',
    howtoStep1Title: 'Paste the mint address',
    howtoStep1Body: 'Paste the Solana token mint address into the box on the Home page — or tap one of the trending tokens below the input.',
    howtoStep2Title: 'Press "Check Safety"',
    howtoStep2Body: 'Press the button and wait a few seconds while SolSafe fetches data from RugCheck and DexScreener.',
    howtoStep3Title: 'Read the score with its flags',
    howtoStep3Body: 'Never read the score alone — always look at the flag list below it.',
    howtoSectionsTitle: 'Understanding each report section',
    howtoSecRisks: 'Detected risks',
    howtoSecRisksBody: 'Signals RugCheck found in this token’s on-chain data — for example, a still-active mint authority or mutable metadata.',
    howtoSecAuth: 'Token authorities',
    howtoSecAuthBody: 'Whether the token creator can still mint new tokens (mint authority) or freeze tokens in anyone’s wallet (freeze authority). Ideally both are revoked.',
    howtoSecHolders: 'Holder distribution',
    howtoSecHoldersBody: 'How much of the supply sits in a few wallets. Tap "Show more" for the top 10 holder list.',
    howtoSecLiq: 'Liquidity',
    howtoSecLiqBody: 'How much liquidity is locked or burned, and who the lockers are.',
    howtoSecMarket: 'Market data',
    howtoSecMarketBody: 'Price, market cap, FDV, and 24h volume from the largest DEX pool.',
    howtoSecLinks: 'External links',
    howtoSecLinksBody: 'Links to RugCheck, DexScreener, and Solscan to verify for yourself.',
    howtoTipsTitle: 'Tips',
    howtoTip1: 'Check before you buy — this report is an early screening step, not a guarantee that a token is safe.',
    howtoTip2: 'Scores can change over time; re-check before making a decision.',
    howtoTip3: 'If you see "Incomplete data", there is not enough data for a verdict — it does not mean the token is safe.',
    aboutTitle: 'About Us',
    aboutWhatTitle: 'What is SolSafe',
    aboutWhatBody: 'SolSafe is a free tool to check a Solana token’s safety before you buy. Paste a mint address and within seconds you can see its risk score, holder distribution, liquidity, and market data.',
    aboutMadeTitle: 'Made by minaverse',
    aboutMadeBody: 'SolSafe is made by minaverse (Karina) as an open-source project on GitHub — the source code is open.',
    aboutDataTitle: 'Data sources',
    aboutDataBody: 'Data comes from three free public APIs: RugCheck (risk scores and on-chain data), DexScreener (market data), and GeckoTerminal (price charts and trending tokens).',
    aboutPrinciplesTitle: 'Our principles',
    aboutPrinciple1: 'Client-side — no server, everything runs in your browser.',
    aboutPrinciple2: 'Read-only — the app only reads public data and never changes anything.',
    aboutPrinciple3: 'No wallet — no need to connect any wallet.',
    aboutPrinciple4: 'No account — no sign-up or sign-in.',
    aboutPrinciple5: 'No data collection — your check history stays on your own device.',
    aboutPrinciple6: 'Free — no cost, no API key, no ads.',
    aboutDisclaimerTitle: 'Disclaimer',
    aboutDisclaimerBody: 'SolSafe is only an early screening step based on public data. Scores can change and never guarantee that a token is safe. This is not financial advice — always do your own research.',
    holdersTitle: 'Holder distribution',
    holdersWhy: 'If supply is concentrated in a few wallets, a coordinated sell-off by them can crash the price.',
    holdersEmpty: 'RugCheck has no holder data for this token.',
    holdersTotal: 'Total holders: {n}',
    top10Share: 'Top 10 hold {p}% of supply',
    holdersConcentrated: 'High concentration: the top 10 holders control more than half of the supply.',
    showMore: 'Show more',
    showLess: 'Show less',
    holdersRest: 'Remaining supply',
    holdersTop10Center: 'Top 10 hold',
    holdersGroup6to10: 'Holder 6–10',
    insiderTag: 'Insider',
    liquidityTitle: 'Liquidity',
    liquidityWhy: 'Locked or burned liquidity cannot be withdrawn by the token creator, so the risk of a liquidity-withdrawal rug pull is lower.',
    liquidityEmpty: 'No pool yet / no liquidity data available for this token.',
    lockedPct: 'Liquidity locked',
    totalLiq: 'Total liquidity',
    lockersCount: 'Lockers found',
    viewLocker: 'View locker',
    moreLockers: '+{n} more lockers',
    marketTitle: 'Market data',
    marketEmpty: 'No DEX pool yet — no market data available for this token.',
    marketLoading: 'Loading market data…',
    price: 'Price',
    marketCap: 'Market cap',
    fdv: 'FDV',
    volume24h: '24h volume',
    pairLiq: 'Pair liquidity',
    dex: 'DEX',
    pairAge: 'Pair age',
    viewPair: 'View pair on DexScreener',
    chartTitle: 'Price chart',
    chartUpdated: 'updated {s}s ago',
    chartAutoRefresh: '· auto-refresh every 30 seconds',
    chartUnavailable: 'Chart not available for this token — it has no DEX pool yet.',
    chartError: 'The chart failed to load. Check your connection, then try again.',
    chartRate: 'Too many requests to GeckoTerminal. Wait a moment, then try again.',
    chartLibError: 'The chart library failed to load. Try reloading the page.',
    chartLoading: 'Loading chart…',
    chartSource: 'Chart data: GeckoTerminal (free, no API key).',
    howtoSecChart: 'Price chart',
    howtoSecChartBody: 'A candle chart of the largest DEX pool, live price every 30 seconds. Tokens without a pool have no chart.',
    howtoSecTokens: 'Trending Tokens',
    howtoSecTokensBody: 'The Solana tokens with the most trading activity. Trending does not mean safe — tap "Check" on any row to check that token.',
    howtoSecSettings: 'Settings',
    howtoSecSettingsBody: 'Adjust the language, theme, default chart timeframe, and live price refresh.',
    linksTitle: 'External links',
    linkSolscan: 'Solscan',
    linkTwitter: 'X (Twitter)',
    linkBuyDex: 'Buy on DEX',
    partnersTitle: 'Partners',
    howItWorksTitle: 'How It Works',
    howStep1Title: 'Paste the mint address',
    howStep1Body: 'Paste a Solana token mint address in the check box.',
    howStep2Title: 'SolSafe checks the data',
    howStep2Body: 'The risk score, authorities, holders, and liquidity are checked from public data.',
    howStep3Title: 'Read the report, decide for yourself',
    howStep3Body: 'Trending doesn’t mean safe — always do your own research.',
    aboutShortBody: 'SolSafe is a free tool to check a Solana token’s safety before you buy, using public RugCheck, DexScreener, and GeckoTerminal data. This is not financial advice — always do your own research.',
    socialGithub: 'Karina’s GitHub (minaverse)',
    socialX: 'Karina’s X (@shillerchain)',
    tokenLabel: 'Token',
    tokensTitle: 'Trending Tokens',
    tokensSub: 'The Solana tokens with the most trading activity right now.',
    tokensDisclaimer: 'Trending is based on trading activity — not a recommendation and not a sign that a token is safe. Always check a token’s safety before you buy.',
    tokensSource: 'Trending data: GeckoTerminal (free, no API key).',
    tokensRefresh: 'Refresh',
    tokensUpdating: 'Updating…',
    tokensUpdated: 'updated {s}s ago',
    tokensUpdateFailed: 'Could not refresh the list — showing the last data.',
    tokensLoading: 'Loading trending tokens…',
    tokensError: 'Could not load trending tokens. Check your connection and try again.',
    tokensRate: 'Too many requests to GeckoTerminal. Wait a moment, then try again.',
    tokensLoadMore: 'Load more',
    tokensCheck: 'Check',
    tokensPrice: 'Price',
    tokensFdv: 'FDV',
    tokensVolume: 'Volume',
    tokensTxns: 'Txns',
    tokensDex: 'DEX',
    tokensAge: 'Pool age',
    tokensBuys: 'Buys',
    tokensSells: 'Sells',
    settingsTitle: 'Settings',
    settingsLang: 'Language',
    settingsTheme: 'Theme',
    settingsThemeLight: 'Light',
    settingsThemeDark: 'Dark',
    settingsChartTf: 'Default chart timeframe',
    settingsChartTfBody: 'Used when opening the price chart.',
    settingsAutoRefresh: 'Live price refresh',
    settingsAutoRefreshBody: 'Update the live price every 30 seconds while viewing a chart.',
    settingsClearHistory: 'Clear history',
    settingsClearHistoryBody: 'Deletes the last 10 checks.',
    settingsClearConfirm: 'Tap again to confirm',
    settingsCleared: 'History cleared.',
    settingsReset: 'Reset settings',
    settingsResetBtn: 'Reset',
    settingsResetDone: 'Settings reset.',
    chartAutoRefreshOff: 'auto-refresh off'
  }
};

var lang = 'id';
var lastResult = null; /* { mint, name, symbol, score, scoreNormalised, level, risks, mintAuthority, freezeAuthority, holders, liquidity, market } */
var lastMint = '';
var holdersExpanded = false; /* status tombol "Lihat selengkapnya" di bagian holder */

/* Palet donat holder: selaras dengan aksen biru royal #2E5BFF, terbaca di
 * light & dark mode. Irisan 6–10 abu-abu kebiruan, sisa suplai abu terang. */
var DONUT_COLORS = ['#2e5bff', '#6d8dff', '#38bdf8', '#2dd4bf', '#a78bfa'];
var DONUT_GROUP_COLOR = '#94a3b8';
var DONUT_REST_COLOR = '#cbd5e1';

/* ---------------- helpers ---------------- */
function $(sel) { return document.querySelector(sel); }
function t(key) { return (I18N[lang] && I18N[lang][key]) || I18N.id[key] || key; }

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function shortAddr(a) {
  if (!a) return '';
  return a.length > 14 ? a.slice(0, 6) + '…' + a.slice(-4) : a;
}

function fmtNum(n) {
  return Number(n).toLocaleString('en-US');
}

/* Harga USD: presisi menyesuaikan besaran (0.000001903 -> "0.000001903").
 * Di bawah 0.01, toPrecision bisa menghasilkan notasi ilmiah (1.234e-7)
 * untuk harga sangat kecil — pakai toFixed dengan jumlah desimal dari
 * orde besarannya, lalu buang nol di ujung. */
function fmtPrice(v) {
  var n = parseFloat(v);
  if (!isFinite(n)) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (n >= 0.01) return parseFloat(n.toFixed(4)).toString();
  if (n <= 0) return '0';
  var digits = Math.min(18, Math.max(4, -Math.floor(Math.log10(n)) + 3));
  return n.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '');
}

/* Angka besar ringkas: 169163775 -> "169.16M". */
function fmtCompact(n) {
  n = Number(n);
  if (!isFinite(n)) return '—';
  if (n >= 1e12) return (n / 1e12).toFixed(2) + 'T';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  return fmtNum(Math.round(n));
}

function fmtPct(n, digits) {
  return Number(n).toFixed(digits == null ? 1 : digits);
}

function fmtDateMs(ms) {
  return new Date(ms).toLocaleDateString(lang === 'id' ? 'id-ID' : 'en-US', {
    day: 'numeric', month: 'short', year: 'numeric'
  });
}

function fmtAge(ms) {
  var mins = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (mins < 60) return lang === 'id' ? mins + ' mnt' : mins + ' min';
  var hours = Math.floor(mins / 60);
  if (hours < 24) return lang === 'id' ? hours + ' jam' : hours + ' h';
  var days = Math.floor(hours / 24);
  if (days < 30) return lang === 'id' ? days + ' hari' : days + ' days';
  var months = Math.floor(days / 30);
  if (months < 12) return lang === 'id' ? months + ' bln' : months + ' mo';
  var years = Math.floor(days / 365);
  return lang === 'id' ? years + ' thn' : years + ' y';
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function lockerName(programID) {
  if (programID && LOCKER_PROGRAMS[programID]) return LOCKER_PROGRAMS[programID];
  return programID ? shortAddr(programID) : '';
}

function isValidMint(m) { return BASE58_RE.test(m); }

function levelFromScore(rawScore) {
  if (rawScore < 1000) return 'good';
  if (rawScore < 5000) return 'warn';
  return 'danger';
}
function levelLabel(level) {
  return level === 'good' ? t('levelGood')
    : level === 'warn' ? t('levelWarn')
    : level === 'danger' ? t('levelDanger')
    : t('levelIncomplete');
}

/* ---------------- theme & language ---------------- */
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* storage unavailable */ }
}
function initTheme() {
  var stored = null;
  try { stored = localStorage.getItem(THEME_KEY); } catch (e) { /* ignore */ }
  if (stored === 'light' || stored === 'dark') return stored;
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  return 'light';
}

function applyI18n() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach(function (el) {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  try { localStorage.setItem(LANG_KEY, lang); } catch (e) { /* ignore */ }
  renderSettings();
  renderSidebarControls();
  renderExampleChips();
  renderHomeSections();
  renderHistory();
  if (lastResult) renderResult(lastResult);
}
function initLang() {
  var stored = null;
  try { stored = localStorage.getItem(LANG_KEY); } catch (e) { /* ignore */ }
  return stored === 'en' ? 'en' : 'id';
}

/* ---------------- pengaturan (Setting) ---------------- */
function getStored(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function setStored(key, val) {
  try { localStorage.setItem(key, val); } catch (e) { /* ignore */ }
}
function getDefaultChartTf() {
  var v = getStored(CHART_TF_KEY);
  return (v === '1h' || v === '4h' || v === '1d') ? v : '1h';
}
function isAutoRefreshEnabled() {
  return getStored(AUTO_REFRESH_KEY) !== '0';
}

/* ---------------- sidebar: collapse desktop + off-canvas mobile (Fase 7) ---------------- */
var SIDEBAR_KEY = 'solsafe-sidebar-collapsed';

function isDesktopNav() {
  return window.matchMedia('(min-width: 901px)').matches;
}

function renderSidebarControls() {
  var sidebar = document.querySelector('.sidebar');
  var collapsed = sidebar && sidebar.classList.contains('collapsed');
  var collapseBtn = $('#collapseBtn');
  if (collapseBtn) {
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    collapseBtn.setAttribute('aria-label', t(collapsed ? 'sidebarExpand' : 'sidebarCollapse'));
    var label = collapseBtn.querySelector('span');
    if (label) label.textContent = t(collapsed ? 'sidebarExpand' : 'sidebarCollapse');
  }
  var menuBtn = $('#menuBtn');
  if (menuBtn) {
    var open = sidebar && sidebar.classList.contains('open');
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', t(open ? 'menuClose' : 'menuOpen'));
  }
  var closeBtn = $('#sidebarCloseBtn');
  if (closeBtn) closeBtn.setAttribute('aria-label', t('menuClose'));
}

function applySidebarCollapsed() {
  var sidebar = document.querySelector('.sidebar');
  if (!sidebar) return;
  sidebar.classList.toggle('collapsed', getStored(SIDEBAR_KEY) === '1');
  renderSidebarControls();
}

function setSidebarCollapsed(collapsed) {
  setStored(SIDEBAR_KEY, collapsed ? '1' : '0');
  applySidebarCollapsed();
}

function openMobileNav() {
  var sidebar = document.querySelector('.sidebar');
  var backdrop = $('#sidebarBackdrop');
  if (!sidebar) return;
  sidebar.classList.add('open');
  if (backdrop) backdrop.hidden = false;
  document.body.classList.add('nav-open');
  renderSidebarControls();
}

function closeMobileNav() {
  var sidebar = document.querySelector('.sidebar');
  var backdrop = $('#sidebarBackdrop');
  if (!sidebar) return;
  sidebar.classList.remove('open');
  if (backdrop) backdrop.hidden = true;
  document.body.classList.remove('nav-open');
  renderSidebarControls();
}

function toggleMobileNav() {
  var sidebar = document.querySelector('.sidebar');
  if (sidebar && sidebar.classList.contains('open')) closeMobileNav();
  else openMobileNav();
}

/* ---------------- views & navigasi ---------------- */
var currentView = 'check';

function showView(name) {
  currentView = name;
  /* Halaman hasil termasuk alur cek, jadi item "Home" tetap aktif. */
  var navName = name === 'result' ? 'check' : name;
  document.querySelectorAll('.nav-item').forEach(function (btn) {
    btn.classList.toggle('active', btn.getAttribute('data-view') === navName);
  });
  document.querySelectorAll('.view').forEach(function (v) {
    v.hidden = v.id !== 'view-' + name;
  });
  /* Polling harga hanya berjalan selagi halaman hasil tampil. */
  if (name === 'result') {
    onChartResize();
    maybeStartPolling();
  } else {
    stopPricePolling();
  }
  /* Auto-refresh trending berjalan selagi tab Token ATAU Home tampil
   * (chip contoh Home ikut refresh dari cache yang sama). */
  if (name === 'tokens') {
    startTokensAutoRefresh();
    maybeLoadTrending();
  } else if (name === 'check') {
    startTokensAutoRefresh();
    ensureTrendingChips();
  } else {
    stopTokensAutoRefresh();
  }
  /* View selain hasil tidak membawa mint: bersihkan ?mint= dari URL supaya
   * reload tidak langsung membuka halaman hasil. */
  if (name !== 'result') {
    try {
      var url = new URL(location.href);
      if (url.searchParams.has('mint')) {
        url.searchParams.delete('mint');
        history.replaceState(null, '', url.toString());
      }
    } catch (e) { /* ignore */ }
  }
}

/* Pindah ke halaman hasil (pushState supaya tombol back browser bekerja). */
function goToResult(mint, noPush) {
  try {
    var url = new URL(location.href);
    url.searchParams.set('mint', mint);
    if (noPush) history.replaceState({ view: 'result', mint: mint }, '', url.toString());
    else history.pushState({ view: 'result', mint: mint }, '', url.toString());
  } catch (e) { /* ignore */ }
  showView('result');
}

/* Kembali ke halaman utama. */
function goHome(noPush) {
  try {
    var url = new URL(location.href);
    url.searchParams.delete('mint');
    if (noPush) history.replaceState({ view: 'check' }, '', url.toString());
    else history.pushState({ view: 'check' }, '', url.toString());
  } catch (e) { /* ignore */ }
  showView('check');
}

/* ---------------- RugCheck API ---------------- */
function fetchWithTimeout(url, ms) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, ms);
  return fetch(url, { signal: controller.signal })
    .then(function (res) { clearTimeout(timer); return res; })
    .catch(function (err) { clearTimeout(timer); throw err; });
}

/* ---------------- DexScreener API (opsional per bagian) ---------------- */
/* Tidak pernah melempar: gagal -> null, bagian Data Pasar menampilkan
 * "data tidak tersedia". Verdict tidak pernah diturunkan dari sini. */
function fetchDex(mint) {
  return fetchWithTimeout(DX_BASE + '/token-pairs/v1/solana/' + mint, FETCH_TIMEOUT_MS)
    .then(function (res) {
      if (!res.ok) return null;
      return res.json();
    })
    .then(function (data) {
      if (!Array.isArray(data) || data.length === 0) return null;
      var best = null;
      var bestLiq = -1;
      data.forEach(function (p) {
        if (!p || typeof p !== 'object') return;
        var liq = (p.liquidity && typeof p.liquidity.usd === 'number') ? p.liquidity.usd : 0;
        if (liq > bestLiq) { best = p; bestLiq = liq; }
      });
      if (!best) return null;
      /* URL X/Twitter token, HANYA bila ada di socials pair utama. Bila
       * tidak ada, field ini '' dan ikon X disembunyikan (jangan menebak). */
      var twitterUrl = '';
      var info = (best.info && typeof best.info === 'object') ? best.info : {};
      if (Array.isArray(info.socials)) {
        info.socials.forEach(function (s) {
          if (s && typeof s.url === 'string' && (s.type === 'twitter' || s.type === 'x') && !twitterUrl) {
            twitterUrl = s.url;
          }
        });
      }
      return {
        dexId: typeof best.dexId === 'string' ? best.dexId : '',
        pairAddress: typeof best.pairAddress === 'string' ? best.pairAddress : '',
        url: typeof best.url === 'string' ? best.url : '',
        twitterUrl: twitterUrl,
        priceUsd: (typeof best.priceUsd === 'string' || typeof best.priceUsd === 'number') ? String(best.priceUsd) : null,
        marketCap: typeof best.marketCap === 'number' ? best.marketCap : null,
        fdv: typeof best.fdv === 'number' ? best.fdv : null,
        liquidityUsd: (best.liquidity && typeof best.liquidity.usd === 'number') ? best.liquidity.usd : null,
        volumeH24: (best.volume && typeof best.volume.h24 === 'number') ? best.volume.h24 : null,
        pairCreatedAt: typeof best.pairCreatedAt === 'number' ? best.pairCreatedAt : null,
        baseSymbol: (best.baseToken && typeof best.baseToken.symbol === 'string') ? best.baseToken.symbol : '',
        quoteSymbol: (best.quoteToken && typeof best.quoteToken.symbol === 'string') ? best.quoteToken.symbol : ''
      };
    })
    .catch(function () { return null; });
}

function buildHolders(full) {
  var top = Array.isArray(full.topHolders) ? full.topHolders : [];
  var total = typeof full.totalHolders === 'number' ? full.totalHolders : 0;
  if (top.length === 0 && !total) return null;
  var known = (full.knownAccounts && typeof full.knownAccounts === 'object') ? full.knownAccounts : {};
  var list = top.slice(0, 10).map(function (h) {
    var label = '';
    if (h.address && known[h.address] && known[h.address].name) label = known[h.address].name;
    else if (h.owner && known[h.owner] && known[h.owner].name) label = known[h.owner].name;
    return {
      address: typeof h.address === 'string' ? h.address : '',
      pct: typeof h.pct === 'number' ? h.pct : null,
      uiAmount: typeof h.uiAmount === 'number' ? h.uiAmount : null,
      insider: h.insider === true,
      label: label
    };
  });
  var top10Sum = list.reduce(function (s, h) { return s + (h.pct || 0); }, 0);
  return { total: total, top: list, top10Sum: top10Sum };
}

function buildLiquidity(summary, full) {
  var markets = Array.isArray(full.markets) ? full.markets : [];
  var lockersObj = (full.lockers && typeof full.lockers === 'object') ? full.lockers : {};
  var lockerAddrs = Object.keys(lockersObj);
  var totalLiq = typeof full.totalMarketLiquidity === 'number' ? full.totalMarketLiquidity : 0;
  /* Tidak ada market, tidak ada locker, tidak ada likuiditas -> tidak ada data. */
  if (markets.length === 0 && lockerAddrs.length === 0 && !totalLiq) return null;
  var lockers = lockerAddrs.slice(0, 5).map(function (addr) {
    var l = lockersObj[addr] || {};
    return {
      address: addr,
      programID: typeof l.programID === 'string' ? l.programID : '',
      name: lockerName(typeof l.programID === 'string' ? l.programID : ''),
      uri: typeof l.uri === 'string' ? l.uri : ''
    };
  });
  return {
    lpLockedPct: typeof summary.lpLockedPct === 'number' ? summary.lpLockedPct : null,
    totalMarketLiquidity: totalLiq,
    lockers: lockers,
    lockerTotal: lockerAddrs.length
  };
}

function fetchReport(mint) {
  var summaryUrl = API_BASE + '/' + mint + '/report/summary';
  var fullUrl = API_BASE + '/' + mint + '/report';
  /* HANYA data kritis RugCheck yang ditunggu di sini. DexScreener sengaja
   * TIDAK di-Promise.all: data pasar bersifat opsional dan diambil terpisah
   * oleh runCheck — bila DexScreener lambat/gagal, hasil RugCheck tetap
   * tampil tepat waktu dan bagian pasar ditambal belakangan
   * (updateMarketDependent). Sebelum perbaikan ini, DexScreener yang
   * menggantung menahan seluruh hasil sampai timeout 25 detik. */
  return Promise.all([
    fetchWithTimeout(summaryUrl, FETCH_TIMEOUT_MS).then(function (res) {
      if (res.status === 429) { var e = new Error('rate'); e.code = 'rate'; throw e; }
      if (!res.ok) { var e2 = new Error('notfound'); e2.code = 'notfound'; e2.status = res.status; throw e2; }
      return res.json();
    }),
    fetchWithTimeout(fullUrl, FETCH_TIMEOUT_MS).then(function (res) {
      if (res.status === 429) { var e = new Error('rate'); e.code = 'rate'; throw e; }
      if (!res.ok) { var e2 = new Error('notfound'); e2.code = 'notfound'; e2.status = res.status; throw e2; }
      return res.json();
    })
  ]).then(function (parts) {
    var summary = parts[0];
    var full = parts[1];
    /* Fail-closed: data kritis harus ada dan bertipe benar. */
    if (!summary || typeof summary.score !== 'number' ||
        typeof summary.score_normalised !== 'number' ||
        !Array.isArray(summary.risks) ||
        !full || !('mintAuthority' in full) || !('freezeAuthority' in full)) {
      var e = new Error('incomplete');
      e.code = 'incomplete';
      throw e;
    }
    var meta = (full.tokenMeta && typeof full.tokenMeta === 'object') ? full.tokenMeta : {};
    return {
      mint: mint,
      name: typeof meta.name === 'string' && meta.name ? meta.name : shortAddr(mint),
      symbol: typeof meta.symbol === 'string' && meta.symbol ? meta.symbol : '',
      score: summary.score,
      scoreNormalised: summary.score_normalised,
      level: levelFromScore(summary.score),
      risks: summary.risks,
      mintAuthority: full.mintAuthority,
      freezeAuthority: full.freezeAuthority,
      holders: buildHolders(full),
      liquidity: buildLiquidity(summary, full),
      /* Data pasar menyusul lewat updateMarketDependent; marketPending=true
       * membuat section pasar/chart menampilkan status "memuat", bukan
       * "tidak tersedia" (yang baru benar bila DexScreener sudah menjawab). */
      market: null,
      marketPending: true
    };
  }).catch(function (err) {
    if (err && err.code) throw err;
    var e = new Error('network');
    e.code = 'network';
    throw e;
  });
}

/* ---------------- rendering ---------------- */
function renderLoading() {
  stopChart();
  var area = $('#resultArea');
  area.dataset.state = 'loading';
  area.innerHTML =
    '<div class="card"><div class="loading-card"><span class="spinner" aria-hidden="true"></span>' +
    '<span>' + esc(t('checking')) + '</span></div></div>';
}

function renderIncomplete(reasonCode) {
  stopChart();
  var area = $('#resultArea');
  area.dataset.state = 'incomplete';
  var reasonKey = reasonCode === 'network' ? 'errNetwork'
    : reasonCode === 'notfound' ? 'errNotFound'
    : reasonCode === 'rate' ? 'errRate'
    : 'errIncomplete';
  area.innerHTML =
    '<div class="card incomplete-card">' +
      '<div class="incomplete-title">' +
        '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.01"/></svg>' +
        '<span>' + esc(t('incompleteTitle')) + '</span>' +
      '</div>' +
      '<p>' + esc(t('incompleteBody')) + '</p>' +
      '<p class="reason">' + esc(t(reasonKey)) + '</p>' +
      '<button class="btn-ghost" type="button" id="retryBtn">' + esc(t('retry')) + '</button>' +
    '</div>';
  var retryBtn = $('#retryBtn');
  if (retryBtn) retryBtn.addEventListener('click', function () { runCheck(lastMint); });
}

function riskChip(risk) {
  var lvl = (risk && risk.level === 'danger') ? 'danger' : 'warn';
  var label = lvl === 'danger' ? t('riskDanger') : t('riskWarn');
  return '<span class="risk-chip">' + esc(label) + '</span>';
}

function statBox(label, value) {
  return '<div class="stat-box"><div class="stat-label">' + esc(label) + '</div>' +
    '<div class="stat-value">' + esc(value) + '</div></div>';
}

/* Daftar detail top 10 (dipakai di balik tombol "Lihat selengkapnya"). */
function holderListHtml(r) {
  return '<ul class="holder-list">' + r.holders.top.map(function (h) {
    var pct = h.pct == null ? null : Math.max(0, Math.min(100, h.pct));
    return '<li class="holder-item">' +
      '<div class="holder-top">' +
        '<span class="holder-addr">' + esc(shortAddr(h.address) || '—') + '</span>' +
        (h.label ? '<span class="holder-tag">' + esc(h.label) + '</span>' : '') +
        (h.insider ? '<span class="holder-tag insider">' + esc(t('insiderTag')) + '</span>' : '') +
        '<span class="holder-pct">' + (pct == null ? '—' : fmtPct(pct, 2) + '%') + '</span>' +
      '</div>' +
      '<div class="holder-bar"><span style="width:' + (pct == null ? 0 : pct) + '%"></span></div>' +
      '<div class="holder-amt">' + (h.uiAmount == null ? '' : esc(fmtCompact(h.uiAmount)) + (r.symbol ? ' ' + esc(r.symbol) : '')) + '</div>' +
    '</li>';
  }).join('') + '</ul>';
}

/* Grafik donat SVG (tanpa library): 5 holder teratas, gabungan holder 6–10,
 * dan sisa suplai. Label tengah: "Top 10 menguasai X%". */
function donutChart(r) {
  var top = r.holders.top;
  /* Data holder seharusnya berjumlah <=100%; kalau API mengembalikan lebih,
   * skalakan irisan supaya donat tidak meluber menumpuk. */
  var scale = r.holders.top10Sum > 100 ? 100 / r.holders.top10Sum : 1;
  var slices = [];
  top.slice(0, 5).forEach(function (h, i) {
    if (h.pct != null && h.pct > 0) {
      slices.push({ color: DONUT_COLORS[i], label: '#' + (i + 1) + ' ' + shortAddr(h.address), pct: h.pct * scale });
    }
  });
  var rest6 = top.slice(5).reduce(function (s, h) { return s + (h.pct || 0); }, 0);
  if (top.length > 5 && rest6 > 0) {
    slices.push({ color: DONUT_GROUP_COLOR, label: t('holdersGroup6to10'), pct: rest6 * scale });
  }
  var rest = Math.max(0, 100 - r.holders.top10Sum * scale);
  if (rest > 0) {
    slices.push({ color: DONUT_REST_COLOR, label: t('holdersRest'), pct: rest });
  }

  var C = 2 * Math.PI * 80;
  var offset = 0;
  var circles = slices.map(function (s) {
    var len = (s.pct / 100) * C;
    var gap = len > 1 ? Math.min(1.5, len * 0.2) : 0;
    var dash = Math.max(0, len - gap);
    var str = '<circle cx="100" cy="100" r="80" fill="none" stroke-width="30" ' +
      'transform="rotate(-90 100 100)" style="stroke:' + s.color + '" ' +
      'stroke-dasharray="' + dash.toFixed(2) + ' ' + (C - dash).toFixed(2) + '" ' +
      'stroke-dashoffset="' + (-offset).toFixed(2) + '">' +
      '<title>' + esc(s.label) + ' · ' + fmtPct(s.pct, 2) + '%</title></circle>';
    offset += len;
    return str;
  }).join('');

  var centerPct = fmtPct(Math.min(100, r.holders.top10Sum), 2) + '%';
  var svg = '<svg class="donut-svg" viewBox="0 0 200 200" role="img" aria-label="' +
    esc(t('holdersTop10Center') + ' ' + centerPct) + '">' + circles +
    '<text x="100" y="97" class="donut-center-pct">' + esc(centerPct) + '</text>' +
    '<text x="100" y="118" class="donut-center-label">' + esc(t('holdersTop10Center')) + '</text></svg>';
  var legend = '<ul class="donut-legend">' + slices.map(function (s) {
    return '<li><span class="legend-dot" style="background:' + s.color + '"></span>' +
      '<span class="legend-name">' + esc(s.label) + '</span>' +
      '<span class="legend-pct">' + fmtPct(s.pct, 2) + '%</span></li>';
  }).join('') + '</ul>';
  return '<div class="donut-wrap">' + svg + legend + '</div>';
}

function holdersSection(r) {
  var html = '<div class="report-section"><h3>' + esc(t('holdersTitle')) + '</h3>' +
    '<p class="why">' + esc(t('holdersWhy')) + '</p>';
  if (!r.holders) {
    html += '<div class="section-empty">' + esc(t('holdersEmpty')) + '</div>';
  } else if (r.holders.top.length === 0) {
    /* Total holder diketahui tapi daftar top-10 tidak ada: tampilkan totalnya
     * saja, bukan pesan "tidak ada data". */
    html += '<p class="holders-head">' + esc(t('holdersTotal').replace('{n}', fmtNum(r.holders.total))) + '</p>';
  } else {
    var head = '';
    if (r.holders.total) head += esc(t('holdersTotal').replace('{n}', fmtNum(r.holders.total)));
    if (r.holders.top.length) head += (head ? ' · ' : '') + esc(t('top10Share').replace('{p}', fmtPct(r.holders.top10Sum, 2)));
    if (head) html += '<p class="holders-head">' + head + '</p>';
    var hasPct = r.holders.top.some(function (h) { return h.pct != null; });
    if (hasPct) {
      html += donutChart(r);
      html += '<div class="holders-detail" id="holdersDetail"' + (holdersExpanded ? '' : ' hidden') + '>' +
        holderListHtml(r) + '</div>';
      html += '<button class="btn-ghost holders-toggle" type="button" id="holdersToggle" ' +
        'aria-expanded="' + holdersExpanded + '">' +
        esc(holdersExpanded ? t('showLess') : t('showMore')) + '</button>';
    } else {
      /* Tanpa persentase, donat tidak bisa digambar — tampilkan daftar saja. */
      html += holderListHtml(r);
    }
    if (r.holders.top10Sum >= 50) {
      html += '<p class="note-warn">' + esc(t('holdersConcentrated')) + '</p>';
    }
  }
  return html + '</div>';
}

function liquiditySection(r) {
  var html = '<div class="report-section"><h3>' + esc(t('liquidityTitle')) + '</h3>' +
    '<p class="why">' + esc(t('liquidityWhy')) + '</p>';
  if (!r.liquidity) {
    html += '<div class="section-empty">' + esc(t('liquidityEmpty')) + '</div>';
  } else {
    html += '<div class="stat-grid">' +
      statBox(t('lockedPct'), r.liquidity.lpLockedPct == null ? '—' : fmtPct(r.liquidity.lpLockedPct, 1) + '%') +
      statBox(t('totalLiq'), r.liquidity.totalMarketLiquidity ? '$' + fmtCompact(r.liquidity.totalMarketLiquidity) : '—') +
      statBox(t('lockersCount'), String(r.liquidity.lockerTotal)) +
    '</div>';
    if (r.liquidity.lockers.length) {
      html += '<ul class="locker-list">' + r.liquidity.lockers.map(function (l) {
        return '<li class="locker-item">' +
          '<span class="locker-name">' + esc(l.name || '—') + '</span>' +
          '<span class="locker-addr">' + esc(shortAddr(l.address)) + '</span>' +
          (l.uri ? '<a class="locker-link" href="' + esc(l.uri) + '" target="_blank" rel="noopener">' + esc(t('viewLocker')) + ' ↗</a>' : '') +
        '</li>';
      }).join('') + '</ul>';
      if (r.liquidity.lockerTotal > r.liquidity.lockers.length) {
        html += '<p class="more-note">' + esc(t('moreLockers').replace('{n}', String(r.liquidity.lockerTotal - r.liquidity.lockers.length))) + '</p>';
      }
    }
  }
  return html + '</div>';
}

function marketSection(r) {
  var html = '<div class="report-section"><h3>' + esc(t('marketTitle')) + '</h3>';
  var m = r.market;
  if (r.marketPending) {
    /* DexScreener masih dimuat (tidak memblokir hasil RugCheck): tampilkan
     * status memuat, BUKAN "tidak tersedia". */
    html += '<div class="section-empty"><span class="spinner" aria-hidden="true"></span> ' + esc(t('marketLoading')) + '</div>';
  } else if (!m) {
    html += '<div class="section-empty">' + esc(t('marketEmpty')) + '</div>';
  } else {
    html += '<div class="stat-grid">' +
      statBox(t('price'), m.priceUsd == null ? '—' : '$' + fmtPrice(m.priceUsd)) +
      statBox(t('marketCap'), m.marketCap == null ? '—' : '$' + fmtCompact(m.marketCap)) +
      statBox(t('fdv'), m.fdv == null ? '—' : '$' + fmtCompact(m.fdv)) +
      statBox(t('volume24h'), m.volumeH24 == null ? '—' : '$' + fmtCompact(m.volumeH24)) +
      statBox(t('pairLiq'), m.liquidityUsd == null ? '—' : '$' + fmtCompact(m.liquidityUsd)) +
      statBox(t('dex'), (m.dexId ? capitalize(m.dexId) : '—') + (m.quoteSymbol ? ' / ' + m.quoteSymbol : '')) +
      statBox(t('pairAge'), m.pairCreatedAt == null ? '—' : fmtDateMs(m.pairCreatedAt) + ' · ' + fmtAge(m.pairCreatedAt)) +
    '</div>';
    if (m.url) {
      html += '<p class="pair-link"><a class="text-link" href="' + esc(m.url) + '" target="_blank" rel="noopener">' + esc(t('viewPair')) + ' ↗</a></p>';
    }
  }
  return html + '</div>';
}

/* Baris ikon tautan di bawah nama + mint token (Fase 6, revisi logo):
 * Solscan selalu, X hanya bila URL twitter ada di socials pair utama
 * DexScreener, "Beli di DEX" hanya bila pair utama ada (tautan ke halaman
 * pair DexScreener). Ketiga tombol tampil sebagai ikon-logo saja (tanpa
 * teks terlihat); label dwibahasa hanya di title/aria-label.
 * Solscan = logo resmi Solscan (mark kaca pembesar: cincin teal + titik
 * ungu, latar transparan), diambil dari docs.solscan.io. DexScreener =
 * logo resmi DexScreener (mark elang putih di atas tile hitam), diambil
 * dari docs.dexscreener.com (dan sama dengan avatar org GitHub resmi
 * DexScreener). X = logo X (path SVG, tidak diubah).
 * Kedua logo PNG di-inline sebagai data URI base64 (bukan file terpisah)
 * karena jalur push snapshot GitHub hanya menerima konten UTF-8; artwork
 * base64 ini adalah salinan persis file resmi (128x128). File sumber PNG
 * tersimpan lokal di assets/solscan-logo.png dan
 * assets/dexscreener-logo.png (bukan bagian dari push ini).
 * Buka di tab baru. */
var LOGO_SOLSCAN = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAMAAAD04JH5AAABblBMVEVHcEwA5bYA5bQA5rQA6bQA47MA5rQA57MA57UA57QA6LQA57QA57QA5rQA57QA6LQA5rTHSuMA6LQA6LQA6bQA57QA57PHTOMA57QA57QA6LQA6LQA6LQA6LTHSuMA57QA6LQA6LQA6bQA6LQA6LQA57QA6LQA57QA6LQA6bQA6LQA6LQA6LQA6LQA6LQA6LTHSuMA6LQA6LQA6LUA6LQA6LUA57QA6LQA6LUA6LTHSuO0UNgA6LTHSuMA6LQA6bTHSuMA6LQA6LQA6LQA6LQA6LQA6LUA6LTGSuPHSuMA6LTHSuMA6LTISuAA6LQA6LTHSuMA6bQA6bQA6bQA6bQA6LQA6LQA6LTHS+MA6LQA6LTISuAA6LUA6LTHSuMA6LTHSuTHSuPHS+MA6LTGSuLHSuPGS+PHSePHSuPHSuPGSuLHSuPHSuPHSuPHSuPHSuPHSuPHSuPHSuHHSuPGjuAA6LTHSuMA6LQA6bTHSuTb7KiYAAAAdXRSTlMAAQMF+AIKExAW/A0YBwjpDP7vVvMxIQUoG3PdP6z7LUlg0P1uJVs1ePFplOegpU7qzETgneweUTip+AHJC8L24sVkvH3ks/tJ8LD0mRM8gYS/2NXTuY6LJJeIAraRxtvSlkCFZ74qcaJUOXqotjJd2Y8bzAJ44PYnAAADBUlEQVR42u2a208TQRTGdwu0C0IpIrGQGqolCI0XNhWsIU1tTZAXCBWIJio+GBMf1KjJTPzztTFp0t3ZmTmX3Qk632vPme+3c9nunJkg8PLy8vLyusaKhiMxVjyM5gq27gqVNosxX/olNFrM216YtZSf+6Ww03k+9iNhrz6//R0B0z6v/YGAa4vPfk7gVGfynxVoFbXy8iToCprKRP8NQVWH5H9TMMjV8DMQCOGWQAi3BLuMAAt5zP9OFP6NDKNzI8EzsP9Q19ws/IX5mHECbKM6jc2/isxr8fh3TZnNzNRXAP8KpR85BiGjhYpd9jyZoEF9AioAfRrTCDr0ZRSSADiWMYVgmeffBA/A9W+GJYgVaeuqwK9yos+q3zeRAHZpJzKhN1xdULNJStmP1eMZTEXO3WTMnlTqeTKurWjsAAGQDJGZYuiCurHocSg1OpyOXYMDmDOkVvD+NGY8hPgnCRQ1lQEUYPr37yaAPVoXbBi+pHrSqBMSQDq8BBqA1CBUyADQDpDyp6HFLgFASnAXAMfANUBZH31mB/AJD9DQ74KkhHdBHQQw0Jd4MAAlEADLFDBOAg/gAUAAoWuAWrEA6WLTeypAGQSwqo8+tvOf2qYcgQBu/Pf/hiaA2zb+PV6AVdonmbFF4Hf8W2gH9IHfhDum+B8m/yviziQdf0HZmDQYALi3Zi/AANsAAsReO6GnrrfnqpzXyZiMr+MvybhTJgBFjs3jI0s0TbusnrlChK3TqbIaqsBvKxP3Y+ti6SPkYRmmUFliPXBgOniMbdIWlAQhCwGl2I8hqOJO0hmPX2dwTTASrKOuWQ0yCE4RBLc4D51QnbCLSW5nEnzEL4WYtoInamIJ+C4v3EMRAHMi/XWAtXRGX3OyjZk9bfO1iNFi9c/baaa2Y56mLcTs3Xd5e8s4DTyBVi//JYIjHMGTwHUnxM4JPjgnYFwL2ZdStGoxEuDudQasAr+Y6wG3Hjh8/Mw6aqH2Y923sp8P8lS7uNcwYlm2gsJUShX03pUDLy8vLy+va6nfmgk6gEF0hvcAAAAASUVORK5CYII=';
var LOGO_DEXSCREENER = 'data:image/png;base64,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';
var ICON_SOLSCAN = '<img class="token-link-logo" data-logo="solscan" src="' + LOGO_SOLSCAN + '" alt="" width="20" height="20">';
var ICON_X = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>';
var ICON_DEX = '<img class="token-link-logo" data-logo="dexscreener" src="' + LOGO_DEXSCREENER + '" alt="" width="20" height="20">';
/* Logo Partner (Home) + sosial (About singkat):
 * - Solana: SVG resmi Simple Icons (cdn.simpleicons.org/solana), warna
 *   brand #14F195 — terlihat di tema terang & gelap.
 * - CoinGecko: Simple Icons TIDAK punya ikon CoinGecko (404 di CDN, situs,
 *   jsDelivr, dan repo GitHub) — dipakai SVG dari react-web3-icons, yang
 *   digambar dari brand kit resmi CoinGecko (koin #FFE866, gecko #4BCC00,
 *   mata #0D1217). Bukan logo karangan.
 * - GitHub: SVG resmi Simple Icons (cdn.simpleicons.org/github); fill
 *   diubah ke currentColor supaya terlihat di kedua tema (tombol .token-link
 *   memakai warna teks tema). X memakai ulang ICON_X dari Fase 6.
 * - DexScreener: pakai ulang LOGO_DEXSCREENER (data URI base64 dari aset
 *   lokal assets/dexscreener-logo.png), seperti revisi ikon Fase 6.
 * - Jupiter: SVG resmi dari favicon jup.ag (mark planet gradien hijau-biru,
 *   viewBox 33x32), sumber lokal assets/jupiter-logo.svg (+ PNG 128x128
 *   assets/jupiter-logo.png). Simple Icons TIDAK punya slug jupiter /
 *   jupiter-exchange (404 di CDN) — logo diambil dari situs resmi jup.ag,
 *   bukan karangan.
 * - Orca: PNG resmi (mark paus orca hitam di atas kuning), sumber lokal
 *   assets/orca-logo.png — avatar resmi organisasi GitHub orca-so
 *   (460x460); mark yang sama dengan favicon resmi orca.so
 *   (/images/favicon.png, 32x32). Simple Icons TIDAK punya slug orca
 *   (404 di CDN).
 * - Raydium: PNG resmi (mark "R" heksagon gradien ungu-biru, latar
 *   transparan), diekstrak dari favicon resmi raydium.io (favicon.ico
 *   berisi PNG 256x256), sumber lokal assets/raydium-logo.png.
 *   Simple Icons TIDAK punya slug raydium (404 di CDN).
 * - Meteora: SVG resmi dari favicon meteora.ag (/icons/v2.svg — mark
 *   gradien kuning-oranye-ungu, viewBox 34x34), sumber lokal
 *   assets/meteora-logo.svg. Simple Icons TIDAK punya slug meteora
 *   (404 di CDN). */
var LOGO_SOLANA = '<svg width="44" height="44" aria-hidden="true" fill="#14F195" role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>Solana</title><path d="m23.8764 18.0313-3.962 4.1393a.9201.9201 0 0 1-.306.2106.9407.9407 0 0 1-.367.0742H.4599a.4689.4689 0 0 1-.2522-.0733.4513.4513 0 0 1-.1696-.1962.4375.4375 0 0 1-.0314-.2545.4438.4438 0 0 1 .117-.2298l3.9649-4.1393a.92.92 0 0 1 .3052-.2102.9407.9407 0 0 1 .3658-.0746H23.54a.4692.4692 0 0 1 .2523.0734.4531.4531 0 0 1 .1697.196.438.438 0 0 1 .0313.2547.4442.4442 0 0 1-.1169.2297zm-3.962-8.3355a.9202.9202 0 0 0-.306-.2106.941.941 0 0 0-.367-.0742H.4599a.4687.4687 0 0 0-.2522.0734.4513.4513 0 0 0-.1696.1961.4376.4376 0 0 0-.0314.2546.444.444 0 0 0 .117.2297l3.9649 4.1394a.9204.9204 0 0 0 .3052.2102c.1154.049.24.0744.3658.0746H23.54a.469.469 0 0 0 .2523-.0734.453.453 0 0 0 .1697-.1961.4382.4382 0 0 0 .0313-.2546.4444.4444 0 0 0-.1169-.2297zM.46 6.7225h18.7815a.9411.9411 0 0 0 .367-.0742.9202.9202 0 0 0 .306-.2106l3.962-4.1394a.4442.4442 0 0 0 .117-.2297.4378.4378 0 0 0-.0314-.2546.453.453 0 0 0-.1697-.196.469.469 0 0 0-.2523-.0734H4.7596a.941.941 0 0 0-.3658.0745.9203.9203 0 0 0-.3052.2102L.1246 5.9687a.4438.4438 0 0 0-.1169.2295.4375.4375 0 0 0 .0312.2544.4512.4512 0 0 0 .1692.196.4689.4689 0 0 0 .2518.0739z"/></svg>';
var LOGO_COINGECKO = '<svg width="44" height="44" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>CoinGecko</title> <g transform="translate(.26)scale(.06349)"> <path fill="#FFE866" d="M1000 501.72c1.24 278.13-221.61 504.6-497.73 505.86C226.12 1008.84 1.26 784.39.01 506.26S221.6 1.66 497.77.39C773.88-.83 998.75 223.6 1000 501.72"/> <path fill="#4BCC00" d="M753.58 323.78c-36.3-10.57-73.87-25.6-111.98-40.75-2.2-9.61-10.64-21.59-27.77-36.28-24.88-21.75-71.63-21.17-112.01-11.56-44.59-10.57-88.64-14.34-130.92-4.12C25.2 327.02 221.2 561.01 94.25 796.3c18.07 38.57 217.37 223.89 494.43 203.32 0 0-96.33-233.15 121.07-345.1 176.34-90.76 303.73-259.32 43.79-330.78z"/> <path fill="#35AF00" d="M494.5 233.78c30.96 12.37 141.78 51.75 190.68 66.53-55.32-79.54-128.37-76.67-190.67-66.53"/> <path fill="white" d="M525.76 379.88c0 53.8-43.3 97.37-96.67 97.37s-96.68-43.57-96.68-97.37 43.3-97.33 96.68-97.33c53.37 0 96.67 43.57 96.67 97.33"/> <path fill="#4BCC00" d="M874.56 520c-78.3 55.6-167.43 97.75-293.77 97.75-59.13 0-71.14-63.3-110.23-32.27-20.2 16.02-91.33 51.84-147.81 49.13-56.98-2.74-147.93-36.09-173.5-157.45-10.12 121.36-15.27 210.8-60.54 313.27C199.84 953.75 393.6 1035 588.67 999.66c-20.95-147.38 106.94-291.71 178.99-365.58 27.27-27.97 79.55-73.63 106.9-114.08"/> <ellipse cx="469.83" cy="379.21" fill="#0D1217" rx="56.73" ry="79.42"/> <path fill="white" d="m469.83 379.2-68.07-45.38v90.77z"/> </g> </svg>';
var LOGO_JUPITER = '<svg width="44" height="44" aria-hidden="true" role="img" viewBox="0 0 33 32" xmlns="http://www.w3.org/2000/svg" fill="none"><title>Jupiter</title><g clip-path="url(#clip0_11565_169621)" filter="url(#filter0_d_11565_169621)"><path fill="url(#paint0_linear_11565_169621)" d="M3.09 25.167a16.433 16.433 0 0 0 11.621 6.75c-1.185-1.784-2.907-3.424-5.057-4.673-2.15-1.25-4.428-1.931-6.563-2.077Z"/><path fill="url(#paint1_linear_11565_169621)" d="M12.543 22.27C8.4 19.864 3.916 19.25.708 20.334c.31 1.024.718 2.015 1.22 2.96 2.787-.065 5.83.692 8.663 2.337 2.832 1.645 4.998 3.915 6.323 6.369 1.07-.033 2.134-.17 3.177-.407-.648-3.323-3.406-6.915-7.548-9.323Z"/><path fill="url(#paint2_linear_11565_169621)" d="M32.285 12.5A16.42 16.42 0 0 0 11.846.627c3.546.434 7.48 1.765 11.34 4.007 3.86 2.242 6.967 5.001 9.1 7.868Z"/><path fill="url(#paint3_linear_11565_169621)" d="M27.127 20.358c-1.815-3.013-4.923-5.9-8.753-8.124-3.83-2.225-7.875-3.495-11.389-3.58-3.091-.072-5.411.826-6.363 2.466l-.02.028c-.085.308-.159.616-.226.925 1.33-.525 2.87-.817 4.584-.85 3.81-.071 8.073 1.147 12.008 3.433 3.935 2.286 7.108 5.388 8.932 8.732.818 1.506 1.329 2.99 1.53 4.407.236-.21.467-.428.691-.654l.016-.032c.952-1.641.584-4.101-1.01-6.75Z"/><path fill="url(#paint4_linear_11565_169621)" d="M15.46 17.248C9.598 13.842 3.117 13.309 0 15.685c.006.745.063 1.488.17 2.224a12.904 12.904 0 0 1 2.817-.522c3.483-.262 7.322.709 10.806 2.734 3.484 2.025 6.23 4.88 7.728 8.033.414.864.73 1.771.941 2.706a16.43 16.43 0 0 0 2.017-.953c.522-3.886-3.152-9.251-9.018-12.659Z"/><path fill="url(#paint5_linear_11565_169621)" d="M30.143 15.314c-1.835-3.01-4.97-5.904-8.827-8.144-3.857-2.239-7.918-3.53-11.443-3.633-2.688-.078-4.77.574-5.848 1.804 4.48-.76 10.392.517 16.121 3.845 5.73 3.329 9.767 7.832 11.326 12.1.534-1.545.07-3.676-1.329-5.972Z"/></g><defs><linearGradient id="paint0_linear_11565_169621" x1="21.5" x2="6.667" y1="6.5" y2="32" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ACF47D"/><stop offset="1" stop-color="#00BEF0"/></linearGradient><linearGradient id="paint1_linear_11565_169621" x1="21.5" x2="6.667" y1="6.5" y2="32" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ACF47D"/><stop offset="1" stop-color="#00BEF0"/></linearGradient><linearGradient id="paint2_linear_11565_169621" x1="21.5" x2="6.667" y1="6.5" y2="32" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ACF47D"/><stop offset="1" stop-color="#00BEF0"/></linearGradient><linearGradient id="paint3_linear_11565_169621" x1="21.5" x2="6.667" y1="6.5" y2="32" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ACF47D"/><stop offset="1" stop-color="#00BEF0"/></linearGradient><linearGradient id="paint4_linear_11565_169621" x1="21.5" x2="6.667" y1="6.5" y2="32" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ACF47D"/><stop offset="1" stop-color="#00BEF0"/></linearGradient><linearGradient id="paint5_linear_11565_169621" x1="21.5" x2="6.667" y1="6.5" y2="32" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ACF47D"/><stop offset="1" stop-color="#00BEF0"/></linearGradient><clipPath id="clip0_11565_169621"><path fill="#fff" d="M0 0h32.285v32H0z"/></clipPath><filter id="filter0_d_11565_169621" width="77.775" height="77.49" x="-22.745" y="-20.47" color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feColorMatrix in="SourceAlpha" result="hardAlpha" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0"/><feOffset dy="2.274"/><feGaussianBlur stdDeviation="11.372"/><feComposite in2="hardAlpha" operator="out"/><feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.1 0"/><feBlend in2="BackgroundImageFix" result="effect1_dropShadow_11565_169621"/><feBlend in="SourceGraphic" in2="effect1_dropShadow_11565_169621" result="shape"/></filter></defs></svg>';
var LOGO_ORCA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAcwAAAHMCAIAAADXuQ/RAABGkElEQVR4nOzUMQ0AMAgAwaapzJpGEUxIIGG4n17BvYx/JEkz3R7IQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCEL2fXIFjv3D9PGGQZgnNZwuPiuOkuWiK5CPiUt8VJKFUdCYXG71BN0QYmUSGFLOyVLWSt1qTrRMZmSsX8yQKcsJc5miVQ6u6l0pkZcTOWa1tiHz9CzjdsKud9QJBQw5BT7nvcykO88okc/vXwykkWySBbJIlkki2SRLJJFskgWySJZJItkkSySRbJIFskiWSSLZJEskkWySBbJIlkki2SRLJJFskgWySJZJItkkSySRbJIFskiWSSLZJEskkWySBbJIlkki2SRLJJFskgWySJZJItkkSySRbJIFskiWSSLZJEskkWySBbJIlkki2SRLJJFskgWySJZJItkkSySRbJIFskiWSSLZJEskkWySBbJIlkki2SRLJJFskgWySJZJItkkSySRbJIFskiWSSLZJEskkWySBbJIlkki2SRLJJFskgWySJZJItkkSySRbJIFskiWSSLZJEskkWySBbJIlkki2SRLJJFskgWySJZJHs8yQ6KHximl8Z2mm6jbTtN22m5zbbbaNf39ut7rYGBgfre/n77b/HB/2Yw8Lo8cvDbLo8MySODweGAKg+pb0qqcvBPfIrIElkiS2R9GVmruGuYFXOjlnteM8yKVazbTuvQZ7qeoBSYmoioijQZC783Hk5cPqcqQ+Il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';
var LOGO_RAYDIUM = 'data:image/png;base64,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';
var LOGO_METEORA = '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 34 34" fill="none"><path d="M25.9321 9.62981C26.3919 9.17001 27.1044 9.19668 27.3989 9.68352C27.7174 10.2064 27.9581 10.7713 28.1294 11.3632C28.2255 11.6997 28.1139 12.0935 27.8345 12.373L18.8276 21.3798C18.2837 21.9237 17.6074 22.2998 16.8892 22.4531L16.1411 22.6122C15.4259 22.7685 14.7435 23.1436 14.2026 23.6845L7.2876 30.5995C6.99316 29.4638 6.86427 28.6978 7.78662 27.7753L25.9321 9.62981ZM27.8833 13.5097C28.1838 13.2095 28.6458 13.3836 28.6157 13.7802C28.4294 16.2083 27.2728 18.7656 25.2114 20.8271C23.6397 22.549 19.2042 25.1822 16.0337 26.9462C15.3846 27.3068 14.8555 26.5377 15.3872 26.0058L27.8794 13.5126L27.8833 13.5097ZM23.7388 5.98724C24.0242 5.70215 24.4445 5.64176 24.7329 5.83977C25.334 6.24849 25.8956 6.84133 26.1841 7.55657C26.2922 7.83303 26.1998 8.17271 25.9624 8.41009L16.2612 18.1103C15.7173 18.6542 15.041 19.0303 14.3228 19.1835L13.5747 19.3427C12.8595 19.499 12.1772 19.875 11.6362 20.4159L5.65283 26.3993C5.35832 25.2634 5.49976 24.2262 6.42236 23.3036L23.7388 5.98724ZM19.6274 4.26263C20.1684 3.72191 20.9436 3.51151 21.5806 3.75188C21.98 3.90507 22.3646 4.09124 22.728 4.31048C23.2089 4.59898 23.2335 5.30305 22.7827 5.75384L13.9106 14.6249C13.4029 15.1325 12.7122 15.4033 12.0513 15.3554C11.3571 15.3043 10.6263 15.5899 10.0884 16.1279L5.229 20.9872C4.9345 19.8513 5.31623 18.5739 6.23877 17.6513L19.6274 4.26263ZM18.2056 3.40032C18.6323 3.39431 18.7977 3.90193 18.4731 4.22649L13.8667 8.83392L9.04346 13.6572C9.04045 13.6602 9.03955 13.6601 9.03955 13.6601L7.54639 15.1533C7.23384 15.4658 6.7715 15.1837 6.9458 14.787L8.3999 11.4814C8.48104 11.28 8.57124 11.0755 8.67041 10.8681L8.6792 10.8476C9.51761 9.07159 10.8671 7.18708 12.1353 5.91888C14.1697 3.88445 15.9969 3.42141 18.2056 3.40032Z" fill="url(#paint0_linear_5428_33)"/><defs><linearGradient id="paint0_linear_5428_33" x1="32.9962" y1="3.43269" x2="9.55939" y2="30.5317" gradientUnits="userSpaceOnUse"><stop stop-color="#F5BD00"/><stop offset="0.364891" stop-color="#F54B00"/><stop offset="1" stop-color="#6E45FF"/></linearGradient></defs></svg>';
var LOGO_GITHUB = '<svg width="20" height="20" aria-hidden="true" fill="currentColor" role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>GitHub</title><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>';


function tokenLinksHtml(r) {
  var html = '<a class="token-link" href="https://solscan.io/token/' + encodeURIComponent(r.mint) +
    '" target="_blank" rel="noopener" title="' + esc(t('linkSolscan')) + '" aria-label="' + esc(t('linkSolscan')) + '">' +
    ICON_SOLSCAN + '</a>';
  if (r.market && r.market.twitterUrl) {
    html += '<a class="token-link" href="' + esc(r.market.twitterUrl) +
      '" target="_blank" rel="noopener" title="' + esc(t('linkTwitter')) + '" aria-label="' + esc(t('linkTwitter')) + '">' +
      ICON_X + '</a>';
  }
  if (r.market && r.market.url) {
    html += '<a class="token-link" href="' + esc(r.market.url) +
      '" target="_blank" rel="noopener" title="' + esc(t('linkBuyDex')) + '" aria-label="' + esc(t('linkBuyDex')) + '">' +
      ICON_DEX + '</a>';
  }
  return html;
}

function linksSection(r) {
  var links = [
    { label: 'RugCheck', url: 'https://rugcheck.xyz/tokens/' + encodeURIComponent(r.mint) },
    { label: 'Solscan', url: 'https://solscan.io/token/' + encodeURIComponent(r.mint) }
  ];
  if (r.market && r.market.url) {
    links.splice(1, 0, { label: 'DexScreener', url: r.market.url });
  }
  return '<div class="report-section"><h3>' + esc(t('linksTitle')) + '</h3>' +
    '<div class="links-row">' + links.map(function (l) {
      return '<a class="link-btn" href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.label) + ' ↗</a>';
    }).join('') + '</div></div>';
}

/* ---------------- chart harga live + candle (Fase 4) ---------------- */
/* Data candle: GeckoTerminal OHLCV (gratis, tanpa key, CORS terbuka).
 * Harga live: DexScreener /tokens/v1/solana/{mint} tiap 30 detik; candle
 * terakhir diperbarui dari harga itu. Polling berhenti saat cek baru,
 * hasil gagal, atau pengguna meninggalkan halaman cek.
 * Chart TIDAK PERNAH memengaruhi verdict: gagal -> pesan + tombol coba lagi,
 * sisa app tetap berfungsi. Token tanpa pool -> "chart tidak tersedia". */
var GT_BASE = 'https://api.geckoterminal.com/api/v2/networks/solana/pools';
var CHART_TF = {
  '1h': { tf: 'hour', agg: 1, bucket: 3600, label: '1H' },
  '4h': { tf: 'hour', agg: 4, bucket: 14400, label: '4H' },
  '1d': { tf: 'day', agg: 1, bucket: 86400, label: '1D' }
};
var PRICE_POLL_MS = 30000;
var chartState = {
  mint: '', pool: '', tf: '1h',
  chart: null, candleSeries: null, volSeries: null,
  candles: [], lastPriceAt: 0,
  priceTimer: null, stampTimer: null, resizeBound: false, loadSeq: 0,
  status: 'idle', /* idle | loading | ok | error | unavailable | nolib */
  fetches: 0, ticks: 0, errors: 0
};
/* Hook pengujian otomatis — hanya aktif dengan ?debug=1, supaya state
 * internal tidak terekspos di penggunaan normal. */
if (/[?&]debug=1(?:&|$)/.test(location.search)) window.__chart = chartState;

function chartColors() {
  var dark = document.documentElement.getAttribute('data-theme') === 'dark';
  return dark
    ? { bg: '#14161f', text: '#9aa1b5', grid: '#1e2231', border: '#262b3a' }
    : { bg: '#ffffff', text: '#334155', grid: '#eef2f7', border: '#cbd5e1' };
}

function onChartResize() {
  var el = $('#priceChart');
  if (!chartState.chart || !el) return;
  /* Lebar dari viewport, BUKAN dari clientWidth .main/chart itu sendiri:
   * library chart menulis inline width piksel pada #priceChart, dan .main
   * memakai `margin: 0 auto` sehingga lebarnya fit-content — saat viewport
   * mengecil (rotasi HP / resize window) .main tertahan selebar chart lama
   * dan halaman jadi overflow horizontal. Menghitung dari viewport + padding
   * (sidebar sticky di desktop, statis di mobile) memutus siklus itu.
   * max-width:100% di CSS jadi jaring pengaman tambahan. */
  function hPad(node) {
    if (!node) return 0;
    var cs = getComputedStyle(node);
    return (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  }
  var vw = document.documentElement.clientWidth;
  var sidebar = document.querySelector('.sidebar');
  var sidebarW = 0;
  if (sidebar && getComputedStyle(sidebar).position === 'sticky') {
    sidebarW = sidebar.getBoundingClientRect().width;
  }
  var mainContent = Math.min(880, vw - sidebarW) - hPad(document.querySelector('.main'));
  var w = Math.min(el.clientWidth, mainContent - hPad(el.closest('.card')));
  if (w > 0) chartState.chart.applyOptions({ width: w });
}

function applyChartTheme() {
  if (!chartState.chart) return;
  var c = chartColors();
  chartState.chart.applyOptions({
    layout: { background: { color: c.bg }, textColor: c.text },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.border },
    timeScale: { borderColor: c.border }
  });
}

function stopPricePolling() {
  if (chartState.priceTimer) { clearInterval(chartState.priceTimer); chartState.priceTimer = null; }
  if (chartState.stampTimer) { clearInterval(chartState.stampTimer); chartState.stampTimer = null; }
}

function stopChart() {
  stopPricePolling();
  if (chartState.chart) { try { chartState.chart.remove(); } catch (e) { /* ignore */ } }
  chartState.chart = null; chartState.candleSeries = null; chartState.volSeries = null;
  chartState.candles = []; chartState.status = 'idle';
  if (chartState.resizeBound) { window.removeEventListener('resize', onChartResize); chartState.resizeBound = false; }
}

function renderStamp() {
  var el = $('#priceStamp');
  if (!el) return;
  if (!isAutoRefreshEnabled()) { el.textContent = t('chartAutoRefreshOff'); return; }
  if (!chartState.lastPriceAt) { el.textContent = t('chartLoading'); return; }
  var s = Math.floor((Date.now() - chartState.lastPriceAt) / 1000);
  el.textContent = t('chartUpdated').replace('{s}', String(s)) + ' ' + t('chartAutoRefresh');
}

function updateLastCandle(price) {
  if (!chartState.candleSeries || chartState.candles.length === 0) return;
  var cfg = CHART_TF[chartState.tf];
  var bucket = Math.floor(Date.now() / 1000 / cfg.bucket) * cfg.bucket;
  var last = chartState.candles[chartState.candles.length - 1];
  if (last.time === bucket) {
    last.close = price;
    last.high = Math.max(last.high, price);
    last.low = Math.min(last.low, price);
    chartState.candleSeries.update(last);
  } else if (last.time < bucket) {
    var nc = { time: bucket, open: last.close, high: price, low: price, close: price, volume: 0 };
    chartState.candles.push(nc);
    chartState.candleSeries.update(nc);
    if (chartState.volSeries) {
      chartState.volSeries.update({
        time: bucket, value: 0,
        color: price >= last.close ? 'rgba(22,163,74,0.35)' : 'rgba(220,38,38,0.35)'
      });
    }
  }
}

function fetchLivePrice() {
  if (!chartState.mint) return;
  chartState.ticks += 1;
  fetchWithTimeout(DX_BASE + '/tokens/v1/solana/' + chartState.mint, 15000)
    .then(function (res) { if (!res.ok) return null; return res.json(); })
    .then(function (data) {
      var p = data && data[0] && data[0].priceUsd;
      if (p == null) return;
      var price = parseFloat(p);
      if (!isFinite(price) || price <= 0) return;
      var el = $('#livePrice');
      if (el) el.textContent = '$' + fmtPrice(price);
      chartState.lastPriceAt = Date.now();
      chartState.fetches += 1;
      renderStamp();
      updateLastCandle(price);
    })
    .catch(function () {
      chartState.errors += 1;
      /* Harga lama tetap tampil; stempel terus berjalan. */
    });
}

function startPricePolling() {
  stopPricePolling();
  if (!isAutoRefreshEnabled()) { renderStamp(); return; }
  fetchLivePrice();
  chartState.priceTimer = setInterval(fetchLivePrice, PRICE_POLL_MS);
  chartState.stampTimer = setInterval(renderStamp, 1000);
}

/* Mulai polling hanya kalau halaman hasil sedang tampil. (Polling soal harga;
 * updateLastCandle sudah menjaga kalau candle belum ada.) */
function maybeStartPolling() {
  if (currentView !== 'result') return;
  startPricePolling();
}

function showChartStatus(key) {
  var statusEl = $('#chartStatus');
  if (!statusEl) return;
  /* Belum ada chart yang berhasil di-render -> sembunyikan bingkai kosong
   * supaya pesan error tampil langsung di bawah tombol timeframe. */
  var chartEl = $('#priceChart');
  if (chartEl && !chartState.chart) chartEl.style.display = 'none';
  statusEl.hidden = false;
  statusEl.innerHTML = '<p>' + esc(t(key)) + '</p>' +
    '<button class="btn-ghost" type="button" id="chartRetryBtn">' + esc(t('retry')) + '</button>';
  var btn = $('#chartRetryBtn');
  if (btn) btn.addEventListener('click', function () { loadChartData(); });
}

function buildChart(candles) {
  var el = $('#priceChart');
  if (!el || !window.LightweightCharts) return;
  el.style.display = '';
  if (chartState.chart) { try { chartState.chart.remove(); } catch (e) { /* ignore */ } chartState.chart = null; }
  var c = chartColors();
  var chart = LightweightCharts.createChart(el, {
    width: el.clientWidth || 600,
    height: 360,
    layout: { background: { color: c.bg }, textColor: c.text, fontSize: 12 },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.border },
    timeScale: { borderColor: c.border, timeVisible: true }
  });
  /* Presisi label harga menyesuaikan besaran harga: token murah seperti BONK
   * (~$0,0000019) butuh banyak desimal, kalau tidak label sumbu-y hanya
   * menampilkan "0.00". */
  var maxP = Math.max.apply(null, candles.map(function (cc) { return cc.high; }));
  var precision = Math.max(2, Math.min(12, -Math.floor(Math.log10(maxP)) + 3));
  var series = chart.addCandlestickSeries({
    upColor: '#16a34a', downColor: '#dc2626',
    wickUpColor: '#16a34a', wickDownColor: '#dc2626', borderVisible: false,
    priceFormat: { type: 'price', precision: precision, minMove: Math.pow(10, -precision) }
  });
  series.setData(candles);
  var vol = chart.addHistogramSeries({
    priceFormat: { type: 'volume' }, priceScaleId: 'vol',
    lastValueVisible: false, priceLineVisible: false
  });
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
  vol.setData(candles.map(function (cc) {
    return { time: cc.time, value: cc.volume, color: cc.close >= cc.open ? 'rgba(22,163,74,0.35)' : 'rgba(220,38,38,0.35)' };
  }));
  chart.timeScale().fitContent();
  chartState.chart = chart;
  chartState.candleSeries = series;
  chartState.volSeries = vol;
  if (!chartState.resizeBound) {
    window.addEventListener('resize', onChartResize);
    chartState.resizeBound = true;
  }
}

function loadChartData() {
  var cfg = CHART_TF[chartState.tf];
  var statusEl = $('#chartStatus');
  if (!window.LightweightCharts) {
    chartState.status = 'nolib';
    showChartStatus('chartLibError');
    return;
  }
  chartState.status = 'loading';
  var chartEl = $('#priceChart');
  if (chartEl && !chartState.chart) chartEl.style.display = 'none';
  if (statusEl) {
    statusEl.hidden = false;
    statusEl.innerHTML = '<span class="spinner" aria-hidden="true"></span> ' + esc(t('chartLoading'));
  }
  var seq = ++chartState.loadSeq;
  fetchWithTimeout(
    GT_BASE + '/' + chartState.pool + '/ohlcv/' + cfg.tf + '?aggregate=' + cfg.agg + '&limit=168&currency=usd',
    FETCH_TIMEOUT_MS
  ).then(function (res) {
    if (res.status === 429) { var e = new Error('rate'); e.code = 'rate'; throw e; }
    if (!res.ok) { var e2 = new Error('http'); e2.code = 'http'; e2.status = res.status; throw e2; }
    return res.json();
  }).then(function (data) {
    if (seq !== chartState.loadSeq) return; /* respons lama dari timeframe sebelumnya */
    var list = data && data.data && data.data.attributes && data.data.attributes.ohlcv_list;
    if (!Array.isArray(list) || list.length === 0) { var e3 = new Error('empty'); e3.code = 'empty'; throw e3; }
    var candles = list.map(function (cc) {
      return { time: cc[0], open: cc[1], high: cc[2], low: cc[3], close: cc[4], volume: cc[5] || 0 };
    }).filter(function (cc) {
      return [cc.open, cc.high, cc.low, cc.close].every(function (v) { return typeof v === 'number' && isFinite(v) && v > 0; });
    }).sort(function (a, b) { return a.time - b.time; });
    if (candles.length === 0) { var e4 = new Error('empty'); e4.code = 'empty'; throw e4; }
    chartState.candles = candles;
    buildChart(candles);
    chartState.status = 'ok';
    if (statusEl) statusEl.hidden = true;
    /* Chart selesai dimuat selagi pengguna sempat pindah view: lanjutkan
     * polling kalau halaman hasil sedang tampil. */
    maybeStartPolling();
  }).catch(function (err) {
    if (seq !== chartState.loadSeq) return;
    chartState.status = 'error';
    chartState.errors += 1;
    showChartStatus(err && err.code === 'rate' ? 'chartRate' : 'chartError');
  });
}

function chartSection(r) {
  var html = '<div class="report-section" id="chartSection"><h3>' + esc(t('chartTitle')) + '</h3>';
  if (r.marketPending) {
    /* Data pasar masih dimuat — pool belum diketahui, jadi chart belum bisa
     * diputuskan tersedia atau tidak. */
    html += '<div class="section-empty"><span class="spinner" aria-hidden="true"></span> ' + esc(t('chartLoading')) + '</div></div>';
    return html;
  }
  if (!r.market || !r.market.pairAddress) {
    html += '<div class="section-empty">' + esc(t('chartUnavailable')) + '</div></div>';
    return html;
  }
  var price = (r.market.priceUsd != null) ? '$' + fmtPrice(r.market.priceUsd) : '—';
  html += '<div class="price-head">' +
      '<span class="live-dot" aria-hidden="true"></span>' +
      '<span class="live-price" id="livePrice">' + esc(price) + '</span>' +
      '<span class="stamp" id="priceStamp"></span>' +
    '</div>' +
    '<div class="tf-row" id="tfRow" role="group" aria-label="Timeframe">' +
      Object.keys(CHART_TF).map(function (k) {
        return '<button type="button" class="tf-btn' + (k === chartState.tf ? ' active' : '') + '" data-tf="' + k + '">' + CHART_TF[k].label + '</button>';
      }).join('') +
    '</div>' +
    '<div class="chart-wrap" id="chartWrap"><div id="priceChart"></div>' +
      '<div class="chart-status" id="chartStatus" hidden></div></div>' +
    '<p class="chart-source">' + esc(t('chartSource')) + '</p>' +
    '</div>';
  return html;
}

function initChartSection(r) {
  stopChart(); /* hentikan chart & polling lama sebelum membangun yang baru */
  var section = $('#chartSection');
  if (!section) return;
  if (!r.market || !r.market.pairAddress) { chartState.status = 'unavailable'; return; }
  chartState.mint = r.mint;
  chartState.pool = r.market.pairAddress;
  chartState.status = 'loading';
  chartState.lastPriceAt = Date.now();
  renderStamp();
  var tfRow = $('#tfRow');
  if (tfRow) tfRow.querySelectorAll('.tf-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var tf = btn.getAttribute('data-tf');
      if (tf === chartState.tf || !CHART_TF[tf]) return;
      chartState.tf = tf;
      tfRow.querySelectorAll('.tf-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      loadChartData();
    });
  });
  /* Polling hanya jalan selagi halaman hasil tampil (lihat maybeStartPolling). */
  maybeStartPolling();
  loadChartData();
}

function renderResult(r) {
  var area = $('#resultArea');
  area.dataset.state = 'done';
  var levelCls = 'level-' + r.level;
  var norm = Math.max(0, Math.min(100, Math.round(r.scoreNormalised)));

  var risksHtml;
  if (!r.risks || r.risks.length === 0) {
    risksHtml =
      '<div class="no-risks">' +
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/></svg>' +
        '<span>' + esc(t('noRisks')) + '</span>' +
      '</div>';
  } else {
    risksHtml = '<ul class="risk-list">' + r.risks.map(function (risk) {
      var lvl = (risk && risk.level === 'danger') ? 'danger' : 'warn';
      var scorePart = (risk && typeof risk.score === 'number') ? ' · +' + risk.score : '';
      return '<li class="risk-item risk-' + lvl + '">' +
        '<span class="risk-dot" aria-hidden="true"></span>' +
        '<span><span class="risk-name">' + esc(risk.name || '') + scorePart + '</span>' +
        (risk.description ? '<br><span class="risk-desc">' + esc(risk.description) + '</span>' : '') +
        '</span>' + riskChip(risk) + '</li>';
    }).join('') + '</ul>';
  }

  function authBlock(label, authority, whyKey) {
    var revoked = authority === null || authority === undefined;
    return '<div class="auth-item">' +
      '<div class="auth-name">' + esc(label) + '</div>' +
      '<span class="auth-status ' + (revoked ? 'revoked' : 'active') + '">' +
        '<span class="dot" aria-hidden="true"></span>' +
        esc(revoked ? t('revoked') : t('active')) +
      '</span>' +
      (revoked ? '' : '<div class="auth-addr">' + esc(String(authority)) + '</div>') +
      '<p class="why">' + esc(t(whyKey)) + '</p>' +
    '</div>';
  }

  area.innerHTML =
    '<div class="card">' +
      '<div class="result-head"><h2>' + esc(r.name) + '</h2>' +
        (r.symbol ? '<span class="token-symbol">' + esc(r.symbol) + '</span>' : '') +
        '<span class="level-chip ' + levelCls + '">' + esc(levelLabel(r.level)) + '</span>' +
      '</div>' +
      '<p class="mint-line">' + esc(r.mint) +
        ' <button type="button" id="copyLinkBtn">' + esc(t('copyLink')) + '</button>' +
      '</p>' +
      '<div class="token-links" id="tokenLinksWrap">' + tokenLinksHtml(r) + '</div>' +

      '<div class="verdict ' + levelCls + '">' +
        '<div class="verdict-score">' + norm + '</div>' +
        '<div class="verdict-meta">' +
          '<div class="verdict-label">' + esc(t('scoreLabel')) + ' · ' + esc(levelLabel(r.level)) + '</div>' +
          '<div class="verdict-hint">' + esc(t('scoreHint')) + '</div>' +
          '<div class="score-bar"><span style="width:' + norm + '%"></span></div>' +
          '<div class="raw-score">' + esc(t('rawScore')) + ': ' + esc(String(r.score)) + '</div>' +
        '</div>' +
      '</div>' +

      '<div class="report-section"><h3>' + esc(t('risksTitle')) + '</h3>' +
        '<p class="why">' + esc(t('risksWhy')) + '</p>' + risksHtml + '</div>' +

      '<div class="report-section"><h3>' + esc(t('authTitle')) + '</h3>' +
        '<p class="why">' + esc(t('authWhy')) + '</p>' +
        '<div class="auth-grid">' +
          authBlock(t('mintAuth'), r.mintAuthority, 'mintAuthWhy') +
          authBlock(t('freezeAuth'), r.freezeAuthority, 'freezeAuthWhy') +
        '</div></div>' +

      holdersSection(r) +
      liquiditySection(r) +
      '<div id="marketWrap">' + marketSection(r) + '</div>' +
      '<div id="chartWrap">' + chartSection(r) + '</div>' +
      '<div id="linksWrap">' + linksSection(r) + '</div>' +
    '</div>';

  var copyBtn = $('#copyLinkBtn');
  if (copyBtn) copyBtn.addEventListener('click', function () {
    var url = location.origin + location.pathname + '?mint=' + encodeURIComponent(r.mint);
    var done = function () { copyBtn.textContent = t('copied'); setTimeout(function () { copyBtn.textContent = t('copyLink'); }, 2000); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done, function () { fallbackCopy(url); done(); });
    } else { fallbackCopy(url); done(); }
  });

  var holdersToggle = $('#holdersToggle');
  if (holdersToggle) holdersToggle.addEventListener('click', function () {
    holdersExpanded = !holdersExpanded;
    var detail = $('#holdersDetail');
    if (detail) detail.hidden = !holdersExpanded;
    holdersToggle.textContent = holdersExpanded ? t('showLess') : t('showMore');
    holdersToggle.setAttribute('aria-expanded', String(holdersExpanded));
  });

  initChartSection(r);
}

/* Menambal bagian yang bergantung pada data pasar SETELAH hasil RugCheck
 * tampil — dipanggil saat fetchDex selesai (berhasil maupun gagal/timeout).
 * Hanya me-render ulang keempat wadah yang bergantung pada market (ikon
 * tautan, data pasar, chart, tautan keluar); skor, holder, dan liquidity
 * tidak disentuh, chart yang sudah jalan tidak di-restart, dan holder yang
 * sedang dibuka tetap terbuka. Diabaikan bila pengguna sudah memulai cek
 * lain atau hasil ini bukan lagi hasil terakhir (cegah tambalan basi
 * menimpa cek yang lebih baru). */
function updateMarketDependent(r) {
  if (!r || lastMint !== r.mint || !lastResult || lastResult.mint !== r.mint) return;
  var links = $('#tokenLinksWrap');
  if (links) links.innerHTML = tokenLinksHtml(r);
  var mw = $('#marketWrap');
  if (mw) mw.innerHTML = marketSection(r);
  var cw = $('#chartWrap');
  if (cw) cw.innerHTML = chartSection(r);
  var lw = $('#linksWrap');
  if (lw) lw.innerHTML = linksSection(r);
  /* Kalau pair sudah ada, chart baru bisa di-init sekarang; kalau tidak ada
   * pair, initChartSection berhenti dini seperti biasa. */
  initChartSection(r);
}

function fallbackCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (e) { /* ignore */ }
  document.body.removeChild(ta);
}

/* ---------------- Token trending (GeckoTerminal) ---------------- */
/* DexScreener TIDAK punya endpoint trending; data trending diambil dari
 * GeckoTerminal trending_pools (organik, gratis, tanpa key, CORS terbuka).
 * Timeframe yang tersedia native: 1H / 6H / 24H (2H tidak ada di API mana pun).
 * Refresh tiap 30 detik (2 req/menit); berbagi budget GT 30 req/menit
 * dengan chart OHLCV (hanya saat halaman hasil dibuka) dan tombol
 * "Muat lebih banyak" (inisiatif pengguna, sesekali) — total tetap jauh
 * di bawah batas. Timer berhenti saat tab browser disembunyikan dan
 * hanya berjalan selagi Home atau tab Token tampil.
 * Catatan kejujuran: data sumber GeckoTerminal sendiri hanya berubah tiap
 * beberapa menit, jadi angka tidak bergerak tiap detik walau refresh 30
 * detik — refresh ini membuat pergerakan yang ADA menjadi kelihatan
 * (plus flash pada nilai yang berubah), bukan menciptakan data baru.
 * Gagal memuat trending tidak pernah merusak tab lain. */
var TRENDING_TF = { h1: '1H', h6: '6H', h24: '24H' };
var TRENDING_MIN_MS = 30000;
var trending = {
  items: [], page: 1, tf: 'h1', loading: false,
  lastFetch: 0, autoTimer: null, stampTimer: null, hasMore: true
};
/* Hook pengujian otomatis — hanya aktif dengan ?debug=1 (lihat __chart). */
if (/[?&]debug=1(?:&|$)/.test(location.search)) window.__trending = trending;

function trendingStamp() {
  var el = $('#tokensStamp');
  if (!el) return;
  if (!trending.lastFetch) { el.textContent = ''; return; }
  var s = Math.floor((Date.now() - trending.lastFetch) / 1000);
  el.textContent = t('tokensUpdated').replace('{s}', String(s));
}

/* Timer auto-refresh dihidupkan ulang (re-arm) setiap kali fetch halaman 1
 * berhasil, supaya refresh berikutnya selalu tepat 30 detik setelah fetch
 * terakhir selesai — bukan 30 detik setelah timer dibuat. Tanpa re-arm,
 * timer 30 detik dan pengecekan umur cache (<30 dtk sejak fetch selesai)
 * saling berpacu: tick pertama setelah fetch selesai selalu dilewati karena
 * umurnya masih ~28 detik, sehingga refresh efektif hanya tiap 60 detik
 * (bug yang membuat tab Token tampak statis; diverifikasi lewat
 * diag-tokens-refresh.js: 1 request dalam 135 detik, di t=60s saja).
 * Timer berjalan selagi Home ATAU tab Token tampil, supaya chip contoh di
 * Home ikut ke-refresh otomatis memakai cache yang sama (tanpa fetch
 * ganda). */
function armTokensAutoTimer() {
  if (trending.autoTimer) { clearInterval(trending.autoTimer); trending.autoTimer = null; }
  if (currentView !== 'tokens' && currentView !== 'check') return;
  trending.autoTimer = setInterval(function () {
    /* Dijeda selagi tab browser disembunyikan; visibilitychange di bawah
     * menyegarkan langsung begitu tab kembali terlihat. */
    if ((currentView === 'tokens' || currentView === 'check') && !document.hidden) refreshTrending(true);
  }, TRENDING_MIN_MS);
}

function startTokensAutoRefresh() {
  stopTokensAutoRefresh();
  trending.stampTimer = setInterval(trendingStamp, 1000);
  armTokensAutoTimer();
}
function stopTokensAutoRefresh() {
  if (trending.autoTimer) { clearInterval(trending.autoTimer); trending.autoTimer = null; }
  if (trending.stampTimer) { clearInterval(trending.stampTimer); trending.stampTimer = null; }
}

function maybeLoadTrending() {
  if (trending.items.length === 0) refreshTrending(true);
  else if (Date.now() - trending.lastFetch >= TRENDING_MIN_MS) refreshTrending(true); /* kembali ke tab dengan data usang: segarkan langsung */
  else { trendingStamp(); renderTrending(); } /* data bisa datang dari chip
    contoh Fase 8: daftar harus di-render saat tab dibuka, bukan hanya saat
    fetch dari tab ini sendiri */
}

function fetchTrendingPage(page) {
  return fetchWithTimeout(
    GT_TRENDING + '?include=base_token,quote_token,dex&page=' + page, FETCH_TIMEOUT_MS
  ).then(function (res) {
    if (res.status === 429) { var e = new Error('rate'); e.code = 'rate'; throw e; }
    if (!res.ok) { var e2 = new Error('http'); e2.code = 'http'; e2.status = res.status; throw e2; }
    return res.json();
  });
}

function parseTrending(data) {
  var tokens = {};
  var dexes = {};
  (data.included || []).forEach(function (inc) {
    if (!inc || typeof inc !== 'object') return;
    if (inc.type === 'token' && inc.attributes) {
      tokens[inc.id] = {
        name: typeof inc.attributes.name === 'string' ? inc.attributes.name : '',
        symbol: typeof inc.attributes.symbol === 'string' ? inc.attributes.symbol : '',
        image: typeof inc.attributes.image_url === 'string' ? inc.attributes.image_url : ''
      };
    } else if (inc.type === 'dex' && inc.attributes) {
      dexes[inc.id] = typeof inc.attributes.name === 'string' ? inc.attributes.name : '';
    }
  });
  function num(v) { var n = parseFloat(v); return isFinite(n) ? n : null; }
  function sub(obj, k) { return (obj && typeof obj === 'object') ? num(obj[k]) : null; }
  var list = (Array.isArray(data.data) ? data.data : []).map(function (p) {
    var a = (p && p.attributes) || {};
    var rel = (p && p.relationships) || {};
    var baseId = rel.base_token && rel.base_token.data && rel.base_token.data.id;
    var dexId = rel.dex && rel.dex.data && rel.dex.data.id;
    var mint = (typeof baseId === 'string' && baseId.indexOf('solana_') === 0) ? baseId.slice(7) : '';
    var tok = tokens[baseId] || {};
    var tx = a.transactions || {};
    return {
      mint: mint,
      name: tok.name || (typeof a.name === 'string' ? a.name.split(' / ')[0] : ''),
      symbol: tok.symbol || '',
      image: tok.image || '',
      dex: dexes[dexId] || '',
      price: num(a.base_token_price_usd),
      fdv: num(a.fdv_usd),
      createdAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
      change: { h1: sub(a.price_change_percentage, 'h1'), h6: sub(a.price_change_percentage, 'h6'), h24: sub(a.price_change_percentage, 'h24') },
      volume: { h1: sub(a.volume_usd, 'h1'), h6: sub(a.volume_usd, 'h6'), h24: sub(a.volume_usd, 'h24') },
      txns: { h1: tx.h1 || null, h6: tx.h6 || null, h24: tx.h24 || null }
    };
  }).filter(function (it) { return it.mint && it.name; });
  return list;
}

function trendingRowHtml(it) {
  var tf = trending.tf;
  var ch = it.change[tf];
  var vol = it.volume[tf];
  var tx = it.txns[tf];
  var chCls = ch == null ? '' : (ch >= 0 ? 'chg-up' : 'chg-down');
  var chTxt = ch == null ? '—' : (ch >= 0 ? '+' : '') + fmtPct(ch, 2) + '%';
  var txTxt = (tx && typeof tx.buys === 'number' && typeof tx.sells === 'number')
    ? fmtNum(tx.buys) + ' ' + t('tokensBuys') + ' / ' + fmtNum(tx.sells) + ' ' + t('tokensSells') : '—';
  var icon = it.image
    ? '<img class="token-icon" src="' + esc(it.image) + '" alt="" loading="lazy">'
    : '<span class="token-icon token-icon-fallback" aria-hidden="true">' + esc((it.symbol || it.name || '?').charAt(0)) + '</span>';
  return '<li class="token-row" data-mint="' + esc(it.mint) + '">' +
    '<div class="token-main">' + icon +
      '<div class="token-id"><span class="token-name">' + esc(it.name) + '</span>' +
      (it.symbol ? ' <span class="token-symbol-sm">' + esc(it.symbol) + '</span>' : '') +
      '<br><span class="token-mint">' + esc(shortAddr(it.mint)) + '</span></div>' +
      '<span class="token-change ' + chCls + '">' + esc(chTxt) + '</span>' +
    '</div>' +
    '<div class="token-stats">' +
      '<div class="token-stat"><span class="token-stat-label">' + esc(t('tokensPrice')) + '</span><span class="token-stat-value">$' + (it.price == null ? '—' : esc(fmtPrice(it.price))) + '</span></div>' +
      '<div class="token-stat"><span class="token-stat-label">' + esc(t('tokensVolume')) + ' ' + TRENDING_TF[tf] + '</span><span class="token-stat-value">' + (vol == null ? '—' : '$' + esc(fmtCompact(vol))) + '</span></div>' +
      '<div class="token-stat"><span class="token-stat-label">' + esc(t('tokensFdv')) + '</span><span class="token-stat-value">' + (it.fdv == null ? '—' : '$' + esc(fmtCompact(it.fdv))) + '</span></div>' +
      '<div class="token-stat"><span class="token-stat-label">' + esc(t('tokensTxns')) + ' ' + TRENDING_TF[tf] + '</span><span class="token-stat-value">' + esc(txTxt) + '</span></div>' +
      '<div class="token-stat"><span class="token-stat-label">' + esc(t('tokensDex')) + '</span><span class="token-stat-value">' + esc(it.dex || '—') + '</span></div>' +
      '<div class="token-stat"><span class="token-stat-label">' + esc(t('tokensAge')) + '</span><span class="token-stat-value">' + (it.createdAt ? esc(fmtAge(it.createdAt)) : '—') + '</span></div>' +
    '</div>' +
    '<button class="btn-primary token-check-btn" type="button" data-mint="' + esc(it.mint) + '">' + esc(t('tokensCheck')) + '</button>' +
  '</li>';
}

/* Flash halus pada baris yang nilainya berubah setelah refresh — supaya
 * pergerakan data kelihatan, bukan diam. Hanya membandingkan nilai yang
 * tampil (harga, volume & perubahan timeframe aktif, FDV); transaksi
 * sengaja tidak dibandingkan karena berubah hampir tiap refresh dan
 * akan membuat semua baris berkedip terus. `prev` adalah snapshot
 * sebelum items diganti (lihat snapshotTrendingVals); tanpa `prev`
 * (mis. ganti timeframe) tidak ada flash. */
function snapshotTrendingVals(items) {
  var m = {};
  (items || []).forEach(function (it) {
    if (!it || !it.mint) return;
    m[it.mint] = { price: it.price, fdv: it.fdv, vol: it.volume || {}, ch: it.change || {} };
  });
  return m;
}

function flashTrendingRows(prev) {
  if (!prev) return;
  var tf = trending.tf;
  var rows = document.querySelectorAll('#tokensList .token-row');
  rows.forEach(function (row) {
    var mint = row.getAttribute('data-mint');
    var cur = null;
    for (var i = 0; i < trending.items.length; i++) {
      if (trending.items[i].mint === mint) { cur = trending.items[i]; break; }
    }
    var old = prev[mint];
    if (!cur || !old) return; /* baris baru: tidak di-flash */
    var priceMoved = cur.price != null && old.price != null && cur.price !== old.price;
    var changed = priceMoved ||
      cur.volume[tf] !== old.vol[tf] ||
      cur.change[tf] !== old.ch[tf] ||
      cur.fdv !== old.fdv;
    if (!changed) return;
    var cls = priceMoved ? (cur.price > old.price ? 'flash-up' : 'flash-down') : 'flash';
    row.classList.add(cls);
    setTimeout(function () { row.classList.remove(cls); }, 1600);
  });
}

function renderTrending(prev) {
  var list = $('#tokensList');
  if (!list) return;
  if (trending.items.length === 0) { list.innerHTML = ''; return; }
  list.innerHTML = '<ul class="token-list">' + trending.items.map(trendingRowHtml).join('') + '</ul>';
  list.querySelectorAll('.token-check-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { runCheck(btn.getAttribute('data-mint')); });
  });
  /* Ikon token yang gagal dimuat disembunyikan — tanpa inline onerror,
   * supaya halaman tetap jalan di bawah Content-Security-Policy. */
  list.querySelectorAll('img.token-icon').forEach(function (img) {
    img.addEventListener('error', function () { img.style.display = 'none'; });
  });
  flashTrendingRows(prev);
  var moreBtn = $('#tokensMoreBtn');
  if (moreBtn) moreBtn.hidden = !trending.hasMore;
}

function showTrendingError(code) {
  var list = $('#tokensList');
  if (!list) return;
  if (trending.items.length > 0) {
    /* Data lama tetap tampil; beri tahu bahwa pembaruan gagal. */
    var note = $('#tokensErrorNote');
    if (!note) {
      note = document.createElement('p');
      note.id = 'tokensErrorNote';
      note.className = 'note-warn';
      list.parentNode.insertBefore(note, list);
    }
    note.textContent = t(code === 'rate' ? 'tokensRate' : 'tokensUpdateFailed');
    return;
  }
  list.innerHTML = '<div class="card incomplete-card"><p>' +
    esc(t(code === 'rate' ? 'tokensRate' : 'tokensError')) + '</p>' +
    '<button class="btn-ghost" type="button" id="tokensRetryBtn">' + esc(t('retry')) + '</button></div>';
  var btn = $('#tokensRetryBtn');
  if (btn) btn.addEventListener('click', function () { refreshTrending(true); });
}

/* Loader bersama untuk data trending halaman 1 (dipakai tab Token + chip
 * contoh Fase 8). Hasil disimpan di trending.items / lastFetch / hasMore /
 * page (cache yang sama). Fetch ganda dicegah: bila ada fetch yang sedang
 * berjalan, pemanggil lain mendapat Promise yang sama. Bila cache masih
 * segar (<30 dtk) dan tidak force, Promise langsung berisi cache.
 * Bila data berhasil dimuat selagi tab Token tampil, daftar token
 * di-render ulang supaya tidak tertinggal (dengan flash pada nilai yang
 * berubah, lihat renderTrending); selagi Home tampil, chip contoh ikut
 * diperbarui dari data yang sama. */
function loadTrendingOnce(force) {
  if (!force && trending.items.length > 0 && trending.lastFetch && Date.now() - trending.lastFetch < TRENDING_MIN_MS) {
    return Promise.resolve(trending.items);
  }
  if (trending._promise) return trending._promise;
  trending.loading = true;
  trending._promise = fetchTrendingPage(1).then(function (data) {
    var prev = snapshotTrendingVals(trending.items); /* untuk flash perubahan */
    var items = parseTrending(data);
    trending.items = items;
    trending.page = 1;
    trending.hasMore = items.length >= 20;
    trending.lastFetch = Date.now();
    trending.loading = false;
    trending._promise = null;
    var note = $('#tokensErrorNote');
    if (note) note.remove();
    trendingStamp();
    if (currentView === 'tokens') { renderTrending(prev); armTokensAutoTimer(); }
    else if (currentView === 'check') { updateChipsFromTrending(items); armTokensAutoTimer(); }
    return items;
  }).catch(function (err) {
    trending.loading = false;
    trending._promise = null;
    throw err;
  });
  return trending._promise;
}

/* Indikator refresh yang terlihat: selama fetch berjalan (dan daftar lama
 * sudah ada), tombol Refresh menampilkan spinner + "Memperbarui…" dan
 * nonaktif — supaya pengguna bisa membedakan diam vs sedang refresh.
 * Stempel "diperbarui X detik lalu" ikut kembali ke 0 detik begitu fetch
 * berhasil (lastFetch diperbarui). */
function setTokensUpdating(on) {
  var btn = $('#tokensRefreshBtn');
  if (!btn) return;
  btn.disabled = on;
  btn.innerHTML = on
    ? '<span class="spinner spinner-sm" aria-hidden="true"></span> ' + esc(t('tokensUpdating'))
    : esc(t('tokensRefresh'));
}

function refreshTrending(force) {
  if (trending.loading) return;
  if (!force && trending.lastFetch && Date.now() - trending.lastFetch < TRENDING_MIN_MS) { trendingStamp(); return; }
  var list = $('#tokensList');
  if (trending.items.length === 0 && list) {
    list.innerHTML = '<div class="loading-card"><span class="spinner" aria-hidden="true"></span><span>' + esc(t('tokensLoading')) + '</span></div>';
  } else if (trending.items.length > 0) {
    setTokensUpdating(true);
  }
  loadTrendingOnce(force).then(function () {
    setTokensUpdating(false);
  }).catch(function (err) {
    setTokensUpdating(false);
    showTrendingError(err && err.code ? err.code : 'network');
  });
}

function loadMoreTrending() {
  if (trending.loading || !trending.hasMore) return;
  trending.loading = true;
  var btn = $('#tokensMoreBtn');
  if (btn) btn.disabled = true;
  fetchTrendingPage(trending.page + 1).then(function (data) {
    trending.loading = false;
    if (btn) btn.disabled = false;
    var items = parseTrending(data);
    trending.items = trending.items.concat(items);
    trending.page += 1;
    trending.hasMore = items.length >= 20;
    trending.lastFetch = Date.now();
    trendingStamp();
    renderTrending();
  }).catch(function () {
    trending.loading = false;
    if (btn) btn.disabled = false;
    /* Gagal muat halaman tambahan: daftar yang sudah ada tetap tampil. */
  });
}

function setTrendingTf(tf) {
  if (!TRENDING_TF[tf] || tf === trending.tf) return;
  trending.tf = tf;
  var row = $('#tokensTfRow');
  if (row) row.querySelectorAll('.tf-btn').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-ttf') === tf);
  });
  renderTrending();
}

/* ---------------- check flow ---------------- */
function setCheckingUI(checking) {
  var btn = $('#checkBtn');
  btn.disabled = checking;
  btn.textContent = checking ? t('checking') : t('checkBtn');
}

function runCheck(mint, opts) {
  mint = (mint || '').trim();
  var input = $('#mintInput');
  var errEl = $('#inputError');
  input.classList.remove('input-invalid');
  errEl.hidden = true;

  if (!isValidMint(mint)) {
    input.classList.add('input-invalid');
    errEl.textContent = t('invalidFormat');
    errEl.hidden = false;
    input.focus();
    return;
  }

  lastMint = mint;
  holdersExpanded = false; /* tiap cek baru, daftar detail mulai tersembunyi */
  stopChart(); /* hentikan chart & polling hasil sebelumnya */
  input.value = mint;
  goToResult(mint, opts && opts.noPush);
  setCheckingUI(true);
  renderLoading();

  /* Data pasar (DexScreener, opsional) diambil PARALEL tapi TIDAK PERNAH
   * menahan hasil kritis: fetchReport hanya menunggu RugCheck. Bila Dex
   * sudah selesai sebelum RugCheck, hasilnya langsung dipakai di render
   * awal; bila belum, hasil tampil dulu dengan status "memuat" di bagian
   * pasar/chart, lalu ditambal saat Dex menjawab (atau gagal). */
  var dexMarket = null;
  var dexSettled = false;
  var dexP = fetchDex(mint).then(function (m) { dexMarket = m; dexSettled = true; return m; });

  fetchReport(mint).then(function (result) {
    if (dexSettled) { result.market = dexMarket; result.marketPending = false; }
    lastResult = result;
    setCheckingUI(false);
    /* Timeframe default dari Setting diterapkan tiap membuka chart baru. */
    chartState.tf = getDefaultChartTf();
    renderResult(result);
    saveHistory(result);
    if (!dexSettled) {
      dexP.then(function (m) {
        if (lastMint !== mint || !lastResult || lastResult.mint !== mint) return;
        lastResult.market = m;
        lastResult.marketPending = false;
        updateMarketDependent(lastResult);
      });
    }
  }).catch(function (err) {
    lastResult = null;
    setCheckingUI(false);
    renderIncomplete(err && err.code ? err.code : 'network');
  });
}

/* ---------------- history ---------------- */
function loadHistory() {
  try {
    var raw = localStorage.getItem(HISTORY_KEY);
    var arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}
function saveHistory(result) {
  var items = loadHistory().filter(function (h) { return h.mint !== result.mint; });
  items.unshift({
    mint: result.mint, name: result.name, symbol: result.symbol,
    score: result.score, scoreNormalised: result.scoreNormalised,
    level: result.level, ts: Date.now()
  });
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, HISTORY_MAX))); } catch (e) { /* ignore */ }
  renderHistory();
}
function renderHistory() {
  var list = $('#historyList');
  var badge = $('#historyCount');
  if (!list) return;
  var items = loadHistory();
  badge.hidden = items.length === 0;
  badge.textContent = String(items.length);
  if (items.length === 0) {
    list.innerHTML = '<p class="empty-state">' + esc(t('historyEmpty')) + '</p>';
    return;
  }
  list.innerHTML = items.map(function (h) {
    var when = new Date(h.ts).toLocaleString(lang === 'id' ? 'id-ID' : 'en-US', {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
    return '<button class="history-item" type="button" data-mint="' + esc(h.mint) + '">' +
      '<span><span class="h-name">' + esc(h.name) + '</span>' +
      (h.symbol ? ' <span class="h-mint">' + esc(h.symbol) + '</span>' : '') +
      '<br><span class="h-mint">' + esc(shortAddr(h.mint)) + '</span></span>' +
      '<span class="level-chip level-' + esc(h.level) + '">' + esc(levelLabel(h.level)) + '</span>' +
      '<span class="h-time">' + esc(when) + '</span>' +
    '</button>';
  }).join('');
  list.querySelectorAll('.history-item').forEach(function (btn) {
    btn.addEventListener('click', function () { runCheck(btn.getAttribute('data-mint')); });
  });
}

/* ---------------- Setting ---------------- */
function renderSettings() {
  var langSeg = $('#langSeg');
  if (langSeg) langSeg.querySelectorAll('.seg-btn').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-lang') === lang);
  });
  var themeSeg = $('#themeSeg');
  if (themeSeg) {
    var cur = document.documentElement.getAttribute('data-theme') || 'light';
    themeSeg.querySelectorAll('.seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-set-theme') === cur);
    });
  }
  var tfSeg = $('#chartTfSeg');
  if (tfSeg) {
    var tf = getDefaultChartTf();
    tfSeg.querySelectorAll('.seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-ctf') === tf);
    });
  }
  var sw = $('#autoRefreshToggle');
  if (sw) sw.setAttribute('aria-checked', String(isAutoRefreshEnabled()));
}

function settingsNote(msgKey) {
  var note = $('#settingsNote');
  if (!note) return;
  note.textContent = t(msgKey);
  note.hidden = false;
  setTimeout(function () { note.hidden = true; }, 3000);
}

/* Hapus riwayat dari Setting memakai konfirmasi dua ketuk. */
var clearArmed = false;
var clearTimer = null;
function armClearHistory(btn) {
  if (!clearArmed) {
    clearArmed = true;
    btn.textContent = t('settingsClearConfirm');
    clearTimer = setTimeout(function () {
      clearArmed = false;
      btn.textContent = t('historyClear');
    }, 3000);
    return;
  }
  clearTimeout(clearTimer);
  clearArmed = false;
  try { localStorage.removeItem(HISTORY_KEY); } catch (e) { /* ignore */ }
  renderHistory();
  btn.textContent = t('historyClear');
  settingsNote('settingsCleared');
}

function resetSettings() {
  try {
    localStorage.removeItem(CHART_TF_KEY);
    localStorage.removeItem(AUTO_REFRESH_KEY);
    localStorage.removeItem(LANG_KEY);
    localStorage.removeItem(THEME_KEY);
  } catch (e) { /* ignore */ }
  lang = 'id';
  applyTheme('light');
  applyChartTheme();
  applyI18n();
  settingsNote('settingsResetDone');
}

/* ---------------- chip contoh trending (Fase 8, revisi: 10 chip berlogo) ---------------- */
/* Chip di halaman cek memakai 10 token teratas dari data trending yang sama
 * dengan tab Token (GeckoTerminal trending_pools). Cache dipakai bersama:
 * bila tab Token sudah memuat, chip langsung memakai datanya; bila belum,
 * fetch saat halaman cek dimuat (sekali, hormati 30 detik & tanpa fetch
 * ganda — lihat loadTrendingOnce). Tiap chip menampilkan logo token
 * (image_url base_token dari GeckoTerminal); bila token tidak punya gambar,
 * dipakai placeholder lingkaran netral berhuruf awal (bukan gambar rusak).
 * Gagal/kosong -> chip statis SOL/BONK/JUP (teks saja, seperti sebelumnya).
 * Urutan chip mengikuti urutan trending terbaru saat fetch; chip yang
 * baru masuk top-10 setelah refresh mendapat flash halus (chip-new). */
var exampleMode = 'fallback'; /* 'trending' | 'fallback' */
var exampleTrending = []; /* [{symbol, mint, image}] */

function updateChipsFromTrending(items) {
  var prevSyms = exampleTrending.map(function (e) { return e.symbol; });
  var top = (Array.isArray(items) ? items : []).filter(function (it) {
    return it && it.mint && it.symbol;
  }).slice(0, 10).map(function (it) { return { symbol: it.symbol, mint: it.mint, image: it.image || '' }; });
  if (top.length > 0) {
    exampleTrending = top;
    exampleMode = 'trending';
  } else {
    exampleMode = 'fallback';
  }
  renderExampleChips();
  /* Flash chip yang baru masuk top-10 (bukan saat pertama kali dimuat). */
  if (exampleMode === 'trending' && prevSyms.length > 0) {
    document.querySelectorAll('#exampleChips .chip').forEach(function (c) {
      if (prevSyms.indexOf(c.getAttribute('data-symbol')) === -1) {
        c.classList.add('chip-new');
        setTimeout(function () { c.classList.remove('chip-new'); }, 1600);
      }
    });
  }
}

function ensureTrendingChips() {
  if (trending.items.length > 0) {
    updateChipsFromTrending(trending.items);
    /* Cache ada tapi sudah usang -> segarkan di latar belakang (sekali). */
    if (Date.now() - trending.lastFetch >= TRENDING_MIN_MS) {
      loadTrendingOnce(false).then(updateChipsFromTrending).catch(function () { /* tetap tampilkan chip lama */ });
    }
    return;
  }
  /* Belum ada cache: chip fallback tampil dulu (tidak pernah kosong),
   * lalu fetch di latar belakang dan ganti ke trending bila berhasil. */
  renderExampleChips();
  loadTrendingOnce(false).then(updateChipsFromTrending).catch(function () { /* tetap fallback */ });
}

/* ---------------- section Partner + About singkat (Home) ---------------- */
/* Di bawah kartu form cek: Partner (Solana, CoinGecko, DexScreener,
 * Jupiter, Orca, Raydium, Meteora — logo resmi, masing-masing tautan ke
 * situsnya, tab baru) dan About Us singkat
 * (teks ringkas dari tab Tentang Kami + ikon sosial Karina: GitHub dan X,
 * gaya tombol ikon yang sama seperti baris ikon di halaman hasil). */
function renderHomeSections() {
  var partners = $('#partnersRow');
  if (partners) {
    partners.innerHTML =
      '<a class="partner-link" href="https://solana.com" target="_blank" rel="noopener" aria-label="Solana">' + LOGO_SOLANA + '<span class="partner-name">Solana</span></a>' +
      '<a class="partner-link" href="https://www.coingecko.com" target="_blank" rel="noopener" aria-label="CoinGecko">' + LOGO_COINGECKO + '<span class="partner-name">CoinGecko</span></a>' +
      '<a class="partner-link" href="https://dexscreener.com" target="_blank" rel="noopener" aria-label="DexScreener"><img class="partner-logo" src="' + LOGO_DEXSCREENER + '" alt="" width="44" height="44"><span class="partner-name">DexScreener</span></a>' +
      '<a class="partner-link" href="https://jup.ag" target="_blank" rel="noopener" aria-label="Jupiter">' + LOGO_JUPITER + '<span class="partner-name">Jupiter</span></a>' +
      '<a class="partner-link" href="https://orca.so" target="_blank" rel="noopener" aria-label="Orca"><img class="partner-logo" src="' + LOGO_ORCA + '" alt="" width="44" height="44"><span class="partner-name">Orca</span></a>' +
      '<a class="partner-link" href="https://raydium.io" target="_blank" rel="noopener" aria-label="Raydium"><img class="partner-logo" src="' + LOGO_RAYDIUM + '" alt="" width="44" height="44"><span class="partner-name">Raydium</span></a>' +
      '<a class="partner-link" href="https://www.meteora.ag" target="_blank" rel="noopener" aria-label="Meteora">' + LOGO_METEORA + '<span class="partner-name">Meteora</span></a>';
  }
  var social = $('#socialLinks');
  if (social) {
    social.innerHTML =
      '<a class="token-link" href="https://github.com/minaverse" target="_blank" rel="noopener" title="' + esc(t('socialGithub')) + '" aria-label="' + esc(t('socialGithub')) + '">' + LOGO_GITHUB + '</a>' +
      '<a class="token-link" href="https://x.com/shillerchain" target="_blank" rel="noopener" title="' + esc(t('socialX')) + '" aria-label="' + esc(t('socialX')) + '">' + ICON_X + '</a>';
  }
}

/* ---------------- examples ---------------- */
function renderExampleChips() {
  var wrap = $('#exampleChips');
  if (!wrap) return;
  var label = $('#examplesLabel');
  if (label) label.textContent = t(exampleMode === 'trending' ? 'examplesTitle' : 'examplesTitleFallback');
  var data = exampleMode === 'trending' ? exampleTrending : EXAMPLES;
  wrap.innerHTML = '';
  wrap.dataset.mode = exampleMode;
  data.forEach(function (ex) {
    var chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.setAttribute('data-mint', ex.mint);
    chip.setAttribute('data-symbol', ex.symbol);
    /* Mode trending: logo token; tanpa gambar -> placeholder huruf awal.
     * Mode fallback (SOL/BONK/JUP): teks saja seperti sebelumnya. */
    if (exampleMode === 'trending') {
      if (ex.image) {
        var img = document.createElement('img');
        img.className = 'chip-logo';
        img.src = ex.image;
        img.alt = '';
        img.loading = 'lazy';
        img.addEventListener('error', function () {
          var fb = document.createElement('span');
          fb.className = 'chip-logo chip-logo-fallback';
          fb.setAttribute('aria-hidden', 'true');
          fb.textContent = (ex.symbol || '?').charAt(0);
          img.replaceWith(fb);
        });
        chip.appendChild(img);
      } else {
        var fb0 = document.createElement('span');
        fb0.className = 'chip-logo chip-logo-fallback';
        fb0.setAttribute('aria-hidden', 'true');
        fb0.textContent = (ex.symbol || '?').charAt(0);
        chip.appendChild(fb0);
      }
    }
    chip.appendChild(document.createTextNode(ex.symbol));
    chip.addEventListener('click', function () { runCheck(ex.mint); });
    wrap.appendChild(chip);
  });
}
/* ---------------- init ---------------- */
document.addEventListener('DOMContentLoaded', function () {
  lang = initLang();
  applyTheme(initTheme());
  applyI18n();
  applySidebarCollapsed();
  ensureTrendingChips(); /* chip contoh: 10 token trending teratas berlogo */

  document.querySelectorAll('.nav-item').forEach(function (btn) {
    btn.addEventListener('click', function () {
      showView(btn.getAttribute('data-view'));
      closeMobileNav(); /* di mobile, memilih tab menutup sidebar */
    });
  });

  /* Fase 7: hamburger / tutup / backdrop / collapse / Escape */
  $('#menuBtn').addEventListener('click', toggleMobileNav);
  $('#sidebarCloseBtn').addEventListener('click', closeMobileNav);
  $('#sidebarBackdrop').addEventListener('click', closeMobileNav);
  $('#collapseBtn').addEventListener('click', function () {
    var sidebar = document.querySelector('.sidebar');
    setSidebarCollapsed(!(sidebar && sidebar.classList.contains('collapsed')));
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeMobileNav();
  });
  /* Kalau viewport membesar ke desktop selagi sidebar mobile terbuka,
   * tutup off-canvas-nya supaya backdrop tidak tertinggal. */
  window.addEventListener('resize', function () {
    if (isDesktopNav()) closeMobileNav();
  });

  $('#backBtn').addEventListener('click', function () { goHome(); });

  /* Tombol back browser: kembalikan view sesuai state history. */
  window.addEventListener('popstate', function (e) {
    var st = e.state;
    if (st && st.view === 'result' && st.mint && isValidMint(st.mint)) {
      if (lastResult && lastResult.mint === st.mint) { showView('result'); }
      else { runCheck(st.mint, { noPush: true }); }
    } else {
      showView('check');
    }
  });

  /* Setting: bahasa */
  $('#langSeg').querySelectorAll('.seg-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      lang = b.getAttribute('data-lang') === 'en' ? 'en' : 'id';
      applyI18n();
    });
  });
  /* Setting: tema */
  $('#themeSeg').querySelectorAll('.seg-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      applyTheme(b.getAttribute('data-set-theme') === 'dark' ? 'dark' : 'light');
      applyChartTheme();
      renderSettings();
    });
  });
  /* Setting: timeframe default chart */
  $('#chartTfSeg').querySelectorAll('.seg-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      setStored(CHART_TF_KEY, b.getAttribute('data-ctf'));
      renderSettings();
    });
  });
  /* Setting: nyala-mati refresh harga live */
  $('#autoRefreshToggle').addEventListener('click', function () {
    setStored(AUTO_REFRESH_KEY, isAutoRefreshEnabled() ? '0' : '1');
    renderSettings();
    renderStamp();
    /* Kalau dimatikan selagi polling berjalan, hentikan pollingnya. */
    if (!isAutoRefreshEnabled()) stopPricePolling();
    else maybeStartPolling();
  });
  /* Setting: hapus riwayat (konfirmasi dua ketuk) + reset */
  $('#settingsClearHistoryBtn').addEventListener('click', function () {
    armClearHistory(this);
  });
  $('#settingsResetBtn').addEventListener('click', resetSettings);

  /* Token trending: filter timeframe, refresh, muat lebih banyak */
  $('#tokensTfRow').querySelectorAll('.tf-btn').forEach(function (b) {
    b.addEventListener('click', function () { setTrendingTf(b.getAttribute('data-ttf')); });
  });
  $('#tokensRefreshBtn').addEventListener('click', function () { refreshTrending(true); });
  $('#tokensMoreBtn').addEventListener('click', loadMoreTrending);
  /* Auto-refresh dijeda selagi tab browser disembunyikan (dicek di
   * armTokensAutoTimer); begitu tab kembali terlihat dan data sudah usang,
   * segarkan langsung — berlaku untuk tab Token maupun Home. */
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && (currentView === 'tokens' || currentView === 'check') &&
        trending.lastFetch && Date.now() - trending.lastFetch >= TRENDING_MIN_MS) {
      refreshTrending(true);
    }
  });

  $('#checkBtn').addEventListener('click', function () { runCheck($('#mintInput').value); });
  $('#mintInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') runCheck(e.target.value);
  });

  $('#clearHistoryBtn').addEventListener('click', function () {
    try { localStorage.removeItem(HISTORY_KEY); } catch (e) { /* ignore */ }
    renderHistory();
  });

  /* Deep link ?mint=... : jalankan cek otomatis kalau formatnya valid. */
  var params = new URLSearchParams(location.search);
  var deepMint = params.get('mint');
  if (deepMint && isValidMint(deepMint.trim())) {
    runCheck(deepMint.trim(), { noPush: true });
  }
});
