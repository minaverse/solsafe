/* SolSafe — Fase 1 + Fase 2 + Fase 4 (chart harga live) + Fase 5 (token
 * trending & halaman hasil sendiri) + Fase 6/7 (ikon tautan & sidebar
 * mobile) + Fase 8 (chip contoh = 3 token trending teratas) + Fase 2
 * lanjutan (Scan Dompet & Kartu Laporan)
 * Client-side, tanpa backend. Data dari RugCheck API, DexScreener API, dan
 * GeckoTerminal API (ketiganya gratis, tanpa key), plus Solana JSON-RPC
 * Helius untuk Scan Dompet (key gratis, terlihat di URL RPC_URL di bawah).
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
var RPC_URL = 'https://mainnet.helius-rpc.com/?api-key=4d3334a8-4595-43d0-9d06-63648d4d542c'; /* Helius Solana JSON-RPC,
 * dipakai Scan Dompet (getTokenAccountsByOwner + getBalance). Key gratis
 * (Free, 1M credits/bulan, tanpa kartu) dan terlihat di URL ini — disetujui
 * Karina 2026-12-11; ini BUKAN private key, hanya untuk baca data publik.
 * Harus ada di connect-src CSP di index.html.
 * CATATAN: api.mainnet-beta.solana.com TIDAK dipakai — endpoint itu
 * mengembalikan 403 "Access forbidden" untuk request yang membawa header
 * Origin (browser), jadi tidak bisa dipakai dari GitHub Pages.
 * solana-rpc.publicnode.com JUGA tidak dipakai — getTokenAccountsByOwner
 * tetap 403 "Request blocked" di sana walau sudah memakai token personal
 * Allnodes (token valid, tapi tidak membuka metode terindeks Solana).
 * Helius terverifikasi via curl ber-Origin 2026-12-11: getTokenAccountsByOwner
 * SPL 200 (44 akun) + Token-2022 200 (51 akun), getBalance 200. */
var TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
var TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
var WALLET_MAX_TOKENS = 100; /* token terbanyak yang dicek per scan (saldo terbesar dulu) */
var WALLET_LIST_PAGE = 10; /* baris token yang tampil sebelum "Lihat selengkapnya" */
var WALLET_CONCURRENCY = 3; /* cek RugCheck + DexScreener paralel per token */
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
    walletHowStep1Title: 'Tempel alamat wallet',
    walletHowStep1Body: 'Tempel alamat wallet Solana di kolom di atas.',
    walletHowStep2Title: 'SolSafe memeriksa semua token',
    walletHowStep2Body: 'Skor keamanan tiap token di dompet, diurutkan dari yang paling berisiko, plus donat pembagian nilai.',
    walletHowStep3Title: 'Baca laporannya, putuskan sendiri',
    walletHowStep3Body: 'Donat dan detail token membantumu menilai; tetap riset sendiri sebelum memutuskan.',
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
    chartAutoRefreshOff: 'refresh otomatis mati',
    navWallet: 'Dompet',
    walletTitle: 'Scan Dompet',
    walletSub: 'Tempel alamat wallet Solana, lihat skor keamanan semua token di dalamnya.',
    walletInputLabel: 'Alamat wallet',
    walletScanBtn: 'Scan Dompet',
    walletScanning: 'Memindai…',
    walletInvalid: 'Alamat wallet tidak valid. Harus 32–44 karakter base58 (tanpa 0, O, I, l).',
    walletSol: 'Saldo SOL',
    walletTokens: 'Token',
    walletRisky: 'Token berisiko',
    walletTotalValue: 'Estimasi total nilai',
    walletChecking: 'Mengecek {a} dari {b} token…',
    walletEmpty: 'Wallet ini tidak punya token.',
    walletRpcError: 'Gagal mengambil data wallet. Periksa koneksi internetmu, lalu coba lagi.',
    walletRate: 'Terlalu banyak permintaan. Tunggu sebentar, lalu coba lagi.',
    walletBlocked: 'RPC publik tidak mengizinkan pengecekan dompet dari browser, jadi scan tidak bisa berjalan. Fitur ini butuh kunci RPC.',
    walletTooMany: 'Menampilkan {n} token terbesar — {m} token lain tidak dicek.',
    walletIncomplete: 'Data tidak lengkap',
    walletUnknownToken: 'Token tidak dikenal',
    walletAmount: 'Jumlah',
    walletValue: 'Nilai',
    walletScore: 'Skor',
    walletDonutTitle: 'Pembagian nilai dompet',
    walletDonutCenter: 'Estimasi total',
    walletDonutOthers: 'Lainnya',
    walletNoPrice: 'Token tanpa harga ({n}) tidak masuk grafik',
    walletNoPriced: 'Tidak ada token dengan harga, jadi grafik nilai tidak tersedia.',
    shareBtn: 'Bagikan',
    shareDownloaded: 'Gambar tersimpan',
    shareFailed: 'Gagal membuat gambar. Coba lagi.',
    shareDisclaimer: 'Bukan saran investasi'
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
    walletHowStep1Title: 'Paste the wallet address',
    walletHowStep1Body: 'Paste a Solana wallet address in the box above.',
    walletHowStep2Title: 'SolSafe scans every token',
    walletHowStep2Body: 'The safety score of every token in the wallet, riskiest first, plus a value-share donut.',
    walletHowStep3Title: 'Read the report, decide for yourself',
    walletHowStep3Body: 'The donut and token details help you judge; always do your own research before deciding.',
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
    chartAutoRefreshOff: 'auto-refresh off',
    navWallet: 'Wallet',
    walletTitle: 'Scan Wallet',
    walletSub: 'Paste a Solana wallet address to see the safety score of every token in it.',
    walletInputLabel: 'Wallet address',
    walletScanBtn: 'Scan Wallet',
    walletScanning: 'Scanning…',
    walletInvalid: 'Invalid wallet address. Must be 32–44 base58 characters (no 0, O, I, l).',
    walletSol: 'SOL balance',
    walletTokens: 'Tokens',
    walletRisky: 'Risky tokens',
    walletTotalValue: 'Estimated total value',
    walletChecking: 'Checking {a} of {b} tokens…',
    walletEmpty: 'This wallet holds no tokens.',
    walletRpcError: 'Could not load wallet data. Check your connection and try again.',
    walletRate: 'Too many requests. Wait a moment, then try again.',
    walletBlocked: 'The public RPC does not allow wallet scans from browsers, so the scan cannot run. This feature needs an RPC key.',
    walletTooMany: 'Showing the {n} largest tokens — {m} other tokens were not checked.',
    walletIncomplete: 'Incomplete data',
    walletUnknownToken: 'Unknown token',
    walletAmount: 'Amount',
    walletValue: 'Value',
    walletScore: 'Score',
    walletDonutTitle: 'Wallet value breakdown',
    walletDonutCenter: 'Estimated total',
    walletDonutOthers: 'Others',
    walletNoPrice: 'Tokens without a price ({n}) are not in the chart',
    walletNoPriced: 'No token has a price, so the value chart is not available.',
    shareBtn: 'Share',
    shareDownloaded: 'Image saved',
    shareFailed: 'Could not create the image. Try again.',
    shareDisclaimer: 'Not investment advice'
  }
};

var lang = 'id';
var lastResult = null; /* { mint, name, symbol, score, scoreNormalised, level, risks, mintAuthority, freezeAuthority, holders, liquidity, market } */
var lastMint = '';
var holdersExpanded = false; /* status tombol "Lihat selengkapnya" di bagian holder */
var walletExpanded = false; /* status tombol "Lihat selengkapnya" di daftar dompet */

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

/* URL dari API hanya dipakai bila skemanya http(s): esc() mencegah breakout
 * atribut, tapi URL `javascript:` tetap jalan saat diklik. */
function safeHttpUrl(u) {
  if (typeof u !== 'string' || !u) return '';
  try {
    var p = new URL(u);
    return (p.protocol === 'http:' || p.protocol === 'https:') ? u : '';
  } catch (e) { return ''; }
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

/* Jumlah token di dompet: besar diringkas (9,35T), kecil tampil apa adanya
 * (0,04 tidak boleh jadi "0" seperti fmtCompact). */
function fmtAmount(n) {
  n = Number(n);
  if (!isFinite(n)) return '—';
  if (n >= 1000) return fmtCompact(n);
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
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
      twitterUrl = safeHttpUrl(twitterUrl);
      return {
        dexId: typeof best.dexId === 'string' ? best.dexId : '',
        pairAddress: typeof best.pairAddress === 'string' ? best.pairAddress : '',
        url: safeHttpUrl(typeof best.url === 'string' ? best.url : ''),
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
      uri: safeHttpUrl(typeof l.uri === 'string' ? l.uri : '')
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

/* SVG donat generik (tanpa library): irisan { color, label, pct } dengan
 * total <= 100%. Dipakai donat holder dan donat nilai dompet supaya bentuk,
 * ukuran, dan warna konsisten di light & dark mode. */
function donutSvg(slices, centerMain, centerLabel, ariaLabel) {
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
  return '<svg class="donut-svg" viewBox="0 0 200 200" role="img" aria-label="' +
    esc(ariaLabel) + '">' + circles +
    '<text x="100" y="97" class="donut-center-pct">' + esc(centerMain) + '</text>' +
    '<text x="100" y="118" class="donut-center-label">' + esc(centerLabel) + '</text></svg>';
}

function donutLegendHtml(slices) {
  return '<ul class="donut-legend">' + slices.map(function (s) {
    return '<li><span class="legend-dot" style="background:' + s.color + '"></span>' +
      '<span class="legend-name">' + esc(s.label) + '</span>' +
      '<span class="legend-pct">' + fmtPct(s.pct, 2) + '%</span></li>';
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

  var centerPct = fmtPct(Math.min(100, r.holders.top10Sum), 2) + '%';
  return '<div class="donut-wrap">' +
    donutSvg(slices, centerPct, t('holdersTop10Center'), t('holdersTop10Center') + ' ' + centerPct) +
    donutLegendHtml(slices) + '</div>';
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
 * Keempat logo PNG tersimpan sebagai file di assets/ (bukan data URI
 * base64 lagi, supaya app.js tetap gampang dibaca); artwork ini salinan
 * persis file resmi.
 * Buka di tab baru. */
var LOGO_SOLSCAN = 'assets/solscan-logo.png';
var LOGO_DEXSCREENER = 'assets/dexscreener-logo.png';
var ICON_SOLSCAN = '<img class="token-link-logo" data-logo="solscan" src="' + LOGO_SOLSCAN + '" alt="" width="20" height="20">';
var ICON_X = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>';
var ICON_DEX = '<img class="token-link-logo" data-logo="dexscreener" src="' + LOGO_DEXSCREENER + '" alt="" width="20" height="20">';

/* Ikon tombol aksi di baris mint (Fase 2 revisi): salin tautan, bagikan
 * kartu, dan centang untuk umpan balik berhasil. Gaya Feather (stroke),
 * konsisten dengan ikon SVG navigasi. */
var ICON_COPY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
var ICON_SHARE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>';
var ICON_CHECK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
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
var LOGO_ORCA = 'assets/orca-logo.png';
var LOGO_RAYDIUM = 'assets/raydium-logo.png';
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
        ' <button type="button" id="copyLinkBtn" class="icon-btn" title="' + esc(t('copyLink')) + '" aria-label="' + esc(t('copyLink')) + '">' + ICON_COPY + '</button>' +
        ' <button type="button" id="shareCardBtn" class="icon-btn" title="' + esc(t('shareBtn')) + '" aria-label="' + esc(t('shareBtn')) + '">' + ICON_SHARE + '</button>' +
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
    var done = function () {
      copyBtn.innerHTML = ICON_CHECK; copyBtn.classList.add('is-done'); copyBtn.title = t('copied');
      setTimeout(function () { copyBtn.innerHTML = ICON_COPY; copyBtn.classList.remove('is-done'); copyBtn.title = t('copyLink'); }, 2000);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done, function () { fallbackCopy(url); done(); });
    } else { fallbackCopy(url); done(); }
  });

  var shareBtn = $('#shareCardBtn');
  if (shareBtn) shareBtn.addEventListener('click', function () { shareReportCard(r, shareBtn); });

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

/* ---------------- Kartu Laporan (Fase 2 lanjutan) ---------------- */
/* Gambar PNG 1080x1350 digambar tangan di canvas — tanpa library eksternal,
 * tetap zero-dependency. Desain tetap gelap + aksen biru SolSafe, tidak
 * tergantung tema terang/gelap pengguna. Fail-closed: level 'incomplete'
 * -> kartu abu-abu "Data tidak lengkap", bukan hijau. */
var SHARE_W = 1080;
var SHARE_H = 1350;
var SHARE_LEVEL_COLORS = { good: '#22c55e', warn: '#eab308', danger: '#ef4444', incomplete: '#94a3b8' };

function shareRoundRect(x, rx, ry, w, h, r) {
  x.beginPath();
  x.moveTo(rx + r, ry);
  x.arcTo(rx + w, ry, rx + w, ry + h, r);
  x.arcTo(rx + w, ry + h, rx, ry + h, r);
  x.arcTo(rx, ry + h, rx, ry, r);
  x.arcTo(rx, ry, rx + w, ry, r);
  x.closePath();
}

/* Potong teks dengan '…' supaya muat dalam lebar tertentu. */
function shareFit(ctx, text, maxWidth) {
  text = String(text);
  if (ctx.measureText(text).width <= maxWidth) return text;
  var lo = 0, hi = text.length;
  while (lo < hi) {
    var mid = Math.floor((lo + hi + 1) / 2);
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + '…';
}

/* Bungkus teks ke beberapa baris (maks maxLines, baris terakhir dipotong). */
function shareWrap(ctx, text, maxWidth, maxLines) {
  var words = String(text).split(/\s+/);
  var lines = [], line = '';
  words.forEach(function (w) {
    var test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width <= maxWidth) line = test;
    else { if (line) lines.push(line); line = w; }
  });
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = shareFit(ctx, lines[maxLines - 1], maxWidth);
  }
  return lines;
}

function shareShield(x, cx, cy, s) {
  x.save();
  x.strokeStyle = '#ffffff';
  x.lineWidth = 7;
  x.lineJoin = 'round';
  x.lineCap = 'round';
  x.beginPath();
  x.moveTo(cx, cy - s);
  x.lineTo(cx + s * 0.82, cy - s * 0.62);
  x.lineTo(cx + s * 0.82, cy + s * 0.18);
  x.quadraticCurveTo(cx + s * 0.82, cy + s * 0.78, cx, cy + s * 1.05);
  x.quadraticCurveTo(cx - s * 0.82, cy + s * 0.78, cx - s * 0.82, cy + s * 0.18);
  x.lineTo(cx - s * 0.82, cy - s * 0.62);
  x.closePath();
  x.stroke();
  x.beginPath();
  x.moveTo(cx - s * 0.38, cy + s * 0.02);
  x.lineTo(cx - s * 0.08, cy + s * 0.34);
  x.lineTo(cx + s * 0.44, cy - s * 0.32);
  x.stroke();
  x.restore();
}

function drawReportCard(r) {
  var c = document.createElement('canvas');
  c.width = SHARE_W; c.height = SHARE_H;
  var x = c.getContext('2d');
  var W = SHARE_W, H = SHARE_H, pad = 72;
  var incomplete = !r || r.level === 'incomplete';
  var lvlColor = SHARE_LEVEL_COLORS[(r && r.level) || 'incomplete'] || SHARE_LEVEL_COLORS.incomplete;
  var name = (r && r.name) ? r.name : (r && r.mint ? shortAddr(r.mint) : 'SolSafe');
  var symbol = (r && r.symbol) ? r.symbol : '';

  /* Latar: gradien biru gelap + aksen atas. */
  var g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0b1226');
  g.addColorStop(1, '#101a33');
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  x.fillStyle = '#2e5bff';
  x.fillRect(0, 0, W, 10);

  /* Header: perisai + SolSafe + tanggal. */
  shareShield(x, pad + 34, 118, 34);
  x.fillStyle = '#f8fafc';
  x.font = '800 64px system-ui, -apple-system, "Segoe UI", sans-serif';
  x.textBaseline = 'middle';
  x.fillText('SolSafe', pad + 88, 118);
  var dateStr = new Date().toLocaleDateString(lang === 'id' ? 'id-ID' : 'en-US', {
    day: 'numeric', month: 'short', year: 'numeric'
  });
  x.fillStyle = '#94a3b8';
  x.font = '400 30px system-ui, -apple-system, "Segoe UI", sans-serif';
  x.textAlign = 'right';
  x.fillText(dateStr, W - pad, 118);
  x.textAlign = 'left';
  x.fillStyle = '#24304d';
  x.fillRect(pad, 188, W - pad * 2, 2);

  /* Nama token + chip simbol. */
  x.fillStyle = '#f8fafc';
  x.font = '800 80px system-ui, -apple-system, "Segoe UI", sans-serif';
  x.fillText(shareFit(x, name, W - pad * 2), pad, 300);
  var subY = 368;
  if (symbol) {
    x.font = '700 32px system-ui, -apple-system, "Segoe UI", sans-serif';
    var chipW = x.measureText(symbol).width + 36;
    x.fillStyle = '#2e5bff';
    shareRoundRect(x, pad, subY - 24, chipW, 48, 24);
    x.fill();
    x.fillStyle = '#ffffff';
    x.fillText(symbol, pad + 18, subY);
    x.fillStyle = '#94a3b8';
    x.font = '400 30px system-ui, -apple-system, "Segoe UI", sans-serif';
    x.fillText(shortAddr(r.mint), pad + chipW + 20, subY);
  } else if (r && r.mint) {
    x.fillStyle = '#94a3b8';
    x.font = '400 30px system-ui, -apple-system, "Segoe UI", sans-serif';
    x.fillText(shortAddr(r.mint), pad, subY);
  }

  if (incomplete) {
    /* Fail-closed: panel abu-abu, tanpa skor. */
    x.fillStyle = '#1a2440';
    shareRoundRect(x, pad, 450, W - pad * 2, 260, 20);
    x.fill();
    x.fillStyle = '#cbd5e1';
    x.font = '800 54px system-ui, -apple-system, "Segoe UI", sans-serif';
    shareWrap(x, t('incompleteTitle'), W - pad * 2 - 64, 2).forEach(function (ln, i) {
      x.fillText(ln, pad + 32, 540 + i * 66);
    });
    x.fillStyle = '#94a3b8';
    x.font = '400 32px system-ui, -apple-system, "Segoe UI", sans-serif';
    x.fillText(shareFit(x, t('incompleteBody'), W - pad * 2 - 64), pad + 32, 640);
  } else {
    /* Skor besar + level + bar. */
    var norm = Math.max(0, Math.min(100, Math.round(r.scoreNormalised)));
    x.fillStyle = '#94a3b8';
    x.font = '600 32px system-ui, -apple-system, "Segoe UI", sans-serif';
    x.fillText(t('scoreLabel'), pad, 480);
    x.fillStyle = lvlColor;
    x.font = '800 210px system-ui, -apple-system, "Segoe UI", sans-serif';
    x.fillText(String(norm), pad, 615);
    var numW = x.measureText(String(norm)).width;
    x.font = '800 62px system-ui, -apple-system, "Segoe UI", sans-serif';
    x.fillText(levelLabel(r.level), pad + numW + 28, 615);
    x.fillStyle = '#24304d';
    shareRoundRect(x, pad, 720, W - pad * 2, 18, 9);
    x.fill();
    x.fillStyle = lvlColor;
    shareRoundRect(x, pad, 720, Math.max(18, (W - pad * 2) * norm / 100), 18, 9);
    x.fill();

    /* 2-3 risiko utama. */
    x.fillStyle = '#f8fafc';
    x.font = '800 40px system-ui, -apple-system, "Segoe UI", sans-serif';
    x.fillText(t('risksTitle'), pad, 800);
    var risks = (r.risks || []).slice(0, 3);
    if (risks.length === 0) {
      x.fillStyle = '#94a3b8';
      x.font = '400 34px system-ui, -apple-system, "Segoe UI", sans-serif';
      x.fillText(shareFit(x, t('noRisks'), W - pad * 2), pad, 862);
    } else {
      risks.forEach(function (risk, i) {
        var y = 862 + i * 58;
        var dotColor = (risk && risk.level === 'danger') ? '#ef4444' : '#eab308';
        x.fillStyle = dotColor;
        x.beginPath(); x.arc(pad + 10, y - 12, 10, 0, Math.PI * 2); x.fill();
        x.fillStyle = '#f8fafc';
        x.font = '400 36px system-ui, -apple-system, "Segoe UI", sans-serif';
        var label = risk.name || '';
        var scorePart = (risk && typeof risk.score === 'number') ? '  +' + risk.score : '';
        x.fillText(shareFit(x, label + scorePart, W - pad * 2 - 30), pad + 34, y);
      });
    }

    /* Data pasar: harga, market cap, liquidity terkunci. */
    var m = r.market || {};
    var cols = [
      { label: t('tokensPrice'), value: (m.priceUsd != null) ? '$' + fmtPrice(m.priceUsd) : '—' },
      { label: t('marketCap'), value: (typeof m.marketCap === 'number') ? '$' + fmtCompact(m.marketCap) : '—' },
      { label: t('lockedPct'), value: (r.liquidity && typeof r.liquidity.lpLockedPct === 'number') ? fmtPct(r.liquidity.lpLockedPct, 1) + '%' : '—' }
    ];
    cols.forEach(function (col, i) {
      var cx = pad + i * 320;
      x.fillStyle = '#94a3b8';
      x.font = '600 28px system-ui, -apple-system, "Segoe UI", sans-serif';
      x.fillText(col.label, cx, 1050);
      x.fillStyle = '#f8fafc';
      x.font = '800 44px system-ui, -apple-system, "Segoe UI", sans-serif';
      x.fillText(shareFit(x, col.value, 300), cx, 1105);
    });
  }

  /* Footer: situs + disclaimer. */
  x.fillStyle = '#24304d';
  x.fillRect(pad, 1180, W - pad * 2, 2);
  x.fillStyle = '#94a3b8';
  x.font = '400 32px system-ui, -apple-system, "Segoe UI", sans-serif';
  x.fillText('minaverse.github.io/solsafe', pad, 1240);
  x.textAlign = 'right';
  x.fillText(t('shareDisclaimer'), W - pad, 1240);
  x.textAlign = 'left';
  return c;
}

/* Unduh PNG; bila perangkat mendukung Web Share dengan file, bagikan
 * langsung (fallback ke unduh). Batal share -> tidak mengunduh otomatis. */
function shareReportCard(r, btn) {
  var done = function () {
    if (!btn) return;
    btn.innerHTML = ICON_CHECK; btn.classList.add('is-done'); btn.title = t('shareDownloaded');
    setTimeout(function () { btn.innerHTML = ICON_SHARE; btn.classList.remove('is-done'); btn.title = t('shareBtn'); }, 2000);
  };
  var fail = function () {
    if (!btn) return;
    btn.classList.add('is-failed'); btn.title = t('shareFailed');
    setTimeout(function () { btn.classList.remove('is-failed'); btn.title = t('shareBtn'); }, 2500);
  };
  var canvas;
  try { canvas = drawReportCard(r); } catch (e) { fail(); return; }
  var symbol = (r && r.symbol ? String(r.symbol) : 'token').replace(/[^A-Za-z0-9]+/g, '').toUpperCase() || 'TOKEN';
  var d = new Date();
  var stamp = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  var filename = 'solsafereport-' + symbol + '-' + stamp + '.png';
  if (!canvas.toBlob) { fail(); return; }
  canvas.toBlob(function (blob) {
    if (!blob) { fail(); return; }
    var file = null;
    try { file = new File([blob], filename, { type: 'image/png' }); } catch (e) { /* File tidak didukung */ }
    if (file && navigator.canShare && navigator.share) {
      try {
        if (navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: 'SolSafe', text: (r && r.name ? r.name : 'SolSafe') }).then(done, function () { /* batal: jangan unduh otomatis */ });
          return;
        }
      } catch (e) { /* lanjut ke unduh */ }
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    done();
  }, 'image/png');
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
/* Nomor urut pengecekan: cegah hasil cek lama yang datang belakangan menimpa
 * hasil cek yang lebih baru (cek A lambat, cek B cepat, lalu A selesai
 * setelah B — tanpa ini, laporan A yang tampil padahal URL sudah mint B).
 * Pola yang sama dengan chartState.loadSeq di chart. */
var checkSeq = 0;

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
  var seq = ++checkSeq;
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
    if (seq !== checkSeq) return; /* hasil basi: cek yang lebih baru sudah jalan */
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
    if (seq !== checkSeq) return; /* cek yang lebih baru sudah jalan */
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

/* ---------------- Scan Dompet (Fase 2 lanjutan) ---------------- */
/* Tempel alamat wallet -> daftar token via Solana JSON-RPC publik
 * (getTokenAccountsByOwner, dua program token: SPL Token + Token-2022,
 * tanpa key), lalu tiap mint dicek skor RugCheck (summary saja — cukup
 * untuk skor/level) + harga/nilai via DexScreener (opsional, seperti
 * alur cek biasa). Konkurensi dibatasi 3 supaya tidak kena 429;
 * progress jujur; maksimal 100 token (saldo terbesar dulu).
 * Fail-closed per token: RugCheck gagal -> baris "data tidak lengkap",
 * bukan hijau. RPC gagal -> kartu error + tombol coba lagi.
 * Wallet kosong -> empty state yang jujur. */
var wallet = {
  address: '', items: [], total: 0, truncated: 0, sol: null,
  scanning: false, loaded: false, sorted: false, done: 0, seq: 0
};

function rpcCall(method, params) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
  return fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: method, params: params }),
    signal: controller.signal
  }).then(function (res) {
    clearTimeout(timer);
    if (res.status === 429) { var e = new Error('rate'); e.code = 'rate'; throw e; }
    /* 403 dari RPC publik = endpoint menolak permintaan ini (mis. metode
     * terindeks butuh token, atau Origin browser ditolak) — bukan gangguan
     * sesaat, jadi dibedakan dari 'network' supaya pesannya jujur dan
     * tidak menyuruh coba lagi tanpa guna. */
    if (res.status === 403) { var eB = new Error('blocked'); eB.code = 'blocked'; throw eB; }
    if (!res.ok) { var e2 = new Error('network'); e2.code = 'network'; throw e2; }
    return res.json();
  }).then(function (data) {
    if (!data || data.error) {
      var msg = (data && data.error && data.error.message) ? String(data.error.message) : '';
      var e3 = new Error('rpc');
      e3.code = /request blocked|access forbidden/i.test(msg) ? 'blocked'
        : /rate|too many/i.test(msg) ? 'rate' : 'network';
      throw e3;
    }
    return data.result;
  }).catch(function (err) {
    clearTimeout(timer);
    if (err && err.code) throw err;
    var e4 = new Error('network'); e4.code = 'network'; throw e4;
  });
}

/* Ambil akun token (jsonParsed) dari satu respons RPC; saldo nol dibuang. */
function parseTokenAccounts(value) {
  var out = [];
  (Array.isArray(value) ? value : []).forEach(function (acc) {
    try {
      var info = acc.account.data.parsed.info;
      var amt = info.tokenAmount;
      var n = (amt && typeof amt.uiAmount === 'number') ? amt.uiAmount : parseFloat(amt.uiAmountString);
      if (!isFinite(n) || n <= 0) return;
      if (typeof info.mint !== 'string' || !info.mint) return;
      out.push({ mint: info.mint, amount: n });
    } catch (e) { /* abaikan akun yang tidak bisa dibaca */ }
  });
  return out;
}

/* Daftar token wallet (dua program) + saldo SOL. Token diurutkan dari
 * saldo terbesar; hanya WALLET_MAX_TOKENS pertama yang dicek. */
function fetchWalletTokens(address) {
  return Promise.all([
    rpcCall('getTokenAccountsByOwner', [address, { programId: TOKEN_PROGRAM_ID }, { encoding: 'jsonParsed' }]),
    rpcCall('getTokenAccountsByOwner', [address, { programId: TOKEN_2022_PROGRAM_ID }, { encoding: 'jsonParsed' }]),
    rpcCall('getBalance', [address])
  ]).then(function (parts) {
    var byMint = {};
    parseTokenAccounts(parts[0] && parts[0].value)
      .concat(parseTokenAccounts(parts[1] && parts[1].value))
      .forEach(function (tk) {
        if (!byMint[tk.mint]) byMint[tk.mint] = { mint: tk.mint, amount: 0 };
        byMint[tk.mint].amount += tk.amount;
      });
    var list = Object.keys(byMint).map(function (m) { return byMint[m]; });
    list.sort(function (a, b) { return b.amount - a.amount; });
    var lamports = (parts[2] && typeof parts[2].value === 'number') ? parts[2].value : null;
    return {
      tokens: list.slice(0, WALLET_MAX_TOKENS),
      truncated: Math.max(0, list.length - WALLET_MAX_TOKENS),
      sol: lamports == null ? null : lamports / 1e9
    };
  });
}

/* Skor RugCheck (summary saja) untuk satu token. Tidak pernah melempar:
 * gagal -> null, barisnya jadi "data tidak lengkap". */
function fetchWalletSummary(mint) {
  return fetchWithTimeout(API_BASE + '/' + mint + '/report/summary', FETCH_TIMEOUT_MS)
    .then(function (res) {
      if (!res.ok) return null;
      return res.json();
    })
    .then(function (s) {
      if (!s || typeof s.score !== 'number' || typeof s.score_normalised !== 'number') return null;
      return { score: s.score, scoreNormalised: s.score_normalised, level: levelFromScore(s.score) };
    })
    .catch(function () { return null; });
}

/* Satu token: skor RugCheck + simbol/harga DexScreener (opsional). */
function checkOneWalletToken(it) {
  return Promise.all([fetchWalletSummary(it.mint), fetchDex(it.mint)]).then(function (parts) {
    var sum = parts[0], dex = parts[1];
    it.symbol = (dex && dex.baseSymbol) ? dex.baseSymbol : '';
    it.priceUsd = (dex && dex.priceUsd != null) ? parseFloat(dex.priceUsd) : null;
    if (!isFinite(it.priceUsd)) it.priceUsd = null;
    it.value = it.priceUsd != null ? it.amount * it.priceUsd : null;
    if (sum) {
      it.score = sum.score; it.scoreNormalised = sum.scoreNormalised; it.level = sum.level;
    } else {
      it.score = null; it.scoreNormalised = null; it.level = 'incomplete';
    }
    it.status = 'done';
    return it;
  });
}

/* Antrean pekerja: maksimal WALLET_CONCURRENCY cek berjalan sekaligus. */
function runWalletPool(items, onOne) {
  var idx = 0;
  function worker() {
    function step() {
      if (idx >= items.length) return Promise.resolve();
      var it = items[idx++];
      return checkOneWalletToken(it).then(function () { onOne(it); return step(); });
    }
    return step();
  }
  var workers = [];
  for (var k = 0; k < WALLET_CONCURRENCY; k++) workers.push(worker());
  return Promise.all(workers);
}

/* Urutan daftar: skor tertinggi (paling berisiko) dulu; tanpa skor terakhir. */
function walletSort(a, b) {
  var sa = a.score == null ? -1 : a.score;
  var sb = b.score == null ? -1 : b.score;
  if (sb !== sa) return sb - sa;
  return b.amount - a.amount;
}

function walletRowHtml(it) {
  var name = it.symbol ? it.symbol : shortAddr(it.mint);
  var scoreHtml;
  if (it.status !== 'done') {
    scoreHtml = '<span class="wallet-pending"><span class="spinner spinner-sm" aria-hidden="true"></span></span>';
  } else if (it.level === 'incomplete') {
    scoreHtml = '<span class="level-chip level-incomplete">' + esc(t('walletIncomplete')) + '</span>';
  } else {
    scoreHtml = '<span class="wallet-score">' + esc(String(Math.round(it.scoreNormalised))) + '</span>' +
      '<span class="level-chip level-' + esc(it.level) + '">' + esc(levelLabel(it.level)) + '</span>';
  }
  return '<li><button class="wallet-row" type="button" data-mint="' + esc(it.mint) + '">' +
    '<span class="wallet-id"><span class="wallet-name">' + esc(name) + '</span>' +
    (it.symbol ? '<span class="wallet-mint">' + esc(shortAddr(it.mint)) + '</span>' : '') +
    '</span>' +
    '<span class="wallet-amount"><span class="wallet-amount-label">' + esc(t('walletAmount')) + '</span>' + esc(fmtAmount(it.amount)) + '</span>' +
    '<span class="wallet-value"><span class="wallet-amount-label">' + esc(t('walletValue')) + '</span>' + esc(it.value != null ? '$' + fmtCompact(it.value) : '—') + '</span>' +
    '<span class="wallet-score-wrap">' + scoreHtml + '</span>' +
  '</button></li>';
}

/* Donat nilai dompet: 5 token teratas berdasarkan nilai USD + irisan
 * "Lainnya" untuk sisanya. Memakai helper donat yang sama dengan donat
 * holder (bentuk, ukuran, warna, light/dark konsisten). Token tanpa harga
 * tidak punya nilai, jadi tidak masuk donat — dijelaskan lewat catatan di
 * renderWallet, bukan diam-diam dihilangkan. Tengah donat: total estimasi
 * nilai dompet, sama dengan angka di kartu ringkasan. */
function walletDonutHtml(priced, total) {
  var sorted = priced.slice().sort(function (a, b) { return b.value - a.value; });
  var slices = [];
  sorted.slice(0, 5).forEach(function (it, i) {
    slices.push({
      color: DONUT_COLORS[i],
      label: it.symbol ? it.symbol : shortAddr(it.mint),
      pct: (it.value / total) * 100
    });
  });
  var rest = sorted.slice(5).reduce(function (s, it) { return s + it.value; }, 0);
  if (sorted.length > 5 && rest > 0) {
    slices.push({ color: DONUT_GROUP_COLOR, label: t('walletDonutOthers'), pct: (rest / total) * 100 });
  }
  var center = '$' + fmtCompact(total);
  return '<div class="donut-wrap">' +
    donutSvg(slices, center, t('walletDonutCenter'), t('walletDonutTitle') + ': ' + center) +
    donutLegendHtml(slices) + '</div>';
}

function renderWallet() {
  var area = $('#walletArea');
  if (!area) return;
  var html = '';
  if (wallet.loaded) {
    var risky = wallet.items.filter(function (it) {
      return it.status === 'done' && (it.level === 'warn' || it.level === 'danger');
    }).length;
    var total = wallet.items.reduce(function (s, it) { return s + (it.value || 0); }, 0);
    html += '<div class="card"><div class="stat-grid">' +
      statBox(t('walletSol'), wallet.sol == null ? '—' : fmtAmount(wallet.sol) + ' SOL') +
      statBox(t('walletTokens'), String(wallet.total)) +
      statBox(t('walletRisky'), String(risky)) +
      statBox(t('walletTotalValue'), total > 0 ? '$' + fmtCompact(total) : '—') +
    '</div>';
    if (wallet.scanning) {
      html += '<p class="stamp">' + esc(t('walletChecking')
        .replace('{a}', String(wallet.done)).replace('{b}', String(wallet.items.length))) + '</p>';
    }
    if (wallet.truncated > 0) {
      html += '<p class="note-warn">' + esc(t('walletTooMany')
        .replace('{n}', String(WALLET_MAX_TOKENS)).replace('{m}', String(wallet.truncated))) + '</p>';
    }
    html += '</div>';
  }
  if (wallet.items.length > 0) {
    var rows = wallet.items.slice();
    if (wallet.sorted) rows.sort(walletSort);
    /* Donat nilai dompet (di atas daftar): hanya token dengan harga yang
     * punya nilai USD. Catatan tanpa-harga baru final setelah scan selesai,
     * supaya token yang masih dicek tidak ikut terhitung. */
    var priced = rows.filter(function (it) { return it.value != null && it.value > 0; });
    var pricedTotal = priced.reduce(function (s, it) { return s + it.value; }, 0);
    if (pricedTotal > 0) {
      html += '<div class="card"><h2 class="card-title">' + esc(t('walletDonutTitle')) + '</h2>' +
        walletDonutHtml(priced, pricedTotal);
      if (!wallet.scanning) {
        var noPrice = wallet.items.filter(function (it) { return it.status === 'done' && it.value == null; }).length;
        if (noPrice > 0) {
          html += '<p class="stamp wallet-donut-note">' + esc(t('walletNoPrice').replace('{n}', String(noPrice))) + '</p>';
        }
      }
      html += '</div>';
    } else if (wallet.loaded && !wallet.scanning) {
      /* Semua token tanpa harga: donat berbasis nilai tidak bisa digambar. */
      html += '<div class="card"><p class="stamp">' + esc(t('walletNoPriced')) + '</p></div>';
    }
    /* Daftar terlipat: 10 baris pertama; tombol membuka/menutup sisanya.
     * Urutan tetap berisiko-tertinggi dulu, klik baris tetap ke ?mint=... */
    var visible = walletExpanded ? rows : rows.slice(0, WALLET_LIST_PAGE);
    html += '<div class="card"><ul class="wallet-list">' + visible.map(walletRowHtml).join('') + '</ul>';
    if (rows.length > WALLET_LIST_PAGE) {
      html += '<button class="btn-ghost wallet-toggle" type="button" id="walletToggle" ' +
        'aria-expanded="' + walletExpanded + '">' +
        esc(walletExpanded ? t('showLess') : t('showMore')) + '</button>';
    }
    html += '</div>';
  } else if (wallet.loaded && !wallet.scanning) {
    html += '<div class="card"><p class="empty-state">' + esc(t('walletEmpty')) + '</p></div>';
  }
  area.innerHTML = html;
  area.querySelectorAll('.wallet-row').forEach(function (btn) {
    btn.addEventListener('click', function () { runCheck(btn.getAttribute('data-mint')); });
  });
  var walletToggle = area.querySelector('#walletToggle');
  if (walletToggle) walletToggle.addEventListener('click', function () {
    walletExpanded = !walletExpanded;
    renderWallet();
  });
}

function setWalletScanningUI(scanning) {
  var btn = $('#walletScanBtn');
  if (!btn) return;
  btn.disabled = scanning;
  btn.textContent = scanning ? t('walletScanning') : t('walletScanBtn');
}

function runWalletScan(address) {
  address = (address || '').trim();
  var input = $('#walletInput');
  var errEl = $('#walletError');
  input.classList.remove('input-invalid');
  errEl.hidden = true;
  if (!isValidMint(address)) {
    input.classList.add('input-invalid');
    errEl.textContent = t('walletInvalid');
    errEl.hidden = false;
    input.focus();
    return;
  }
  var seq = ++wallet.seq;
  wallet.address = address;
  wallet.items = [];
  wallet.total = 0;
  wallet.truncated = 0;
  wallet.sol = null;
  wallet.scanning = true;
  wallet.loaded = false;
  wallet.sorted = false;
  wallet.done = 0;
  walletExpanded = false;
  setWalletScanningUI(true);
  var area = $('#walletArea');
  area.innerHTML = '<div class="card"><div class="loading-card"><span class="spinner" aria-hidden="true"></span><span>' +
    esc(t('walletScanning')) + '</span></div></div>';
  fetchWalletTokens(address).then(function (res) {
    if (seq !== wallet.seq) return; /* scan yang lebih baru sudah jalan */
    wallet.total = res.tokens.length + res.truncated;
    wallet.truncated = res.truncated;
    wallet.sol = res.sol;
    wallet.items = res.tokens.map(function (tk) {
      return {
        mint: tk.mint, amount: tk.amount, status: 'pending',
        score: null, scoreNormalised: null, level: null,
        symbol: '', priceUsd: null, value: null
      };
    });
    wallet.loaded = true;
    if (wallet.items.length === 0) {
      wallet.scanning = false;
      setWalletScanningUI(false);
      renderWallet();
      return;
    }
    renderWallet();
    return runWalletPool(wallet.items, function () {
      if (seq !== wallet.seq) return;
      wallet.done++;
      renderWallet();
    }).then(function () {
      if (seq !== wallet.seq) return;
      wallet.scanning = false;
      wallet.sorted = true;
      setWalletScanningUI(false);
      renderWallet();
    });
  }).catch(function (err) {
    if (seq !== wallet.seq) return;
    wallet.scanning = false;
    setWalletScanningUI(false);
    var blocked = err && err.code === 'blocked';
    area.innerHTML = '<div class="card incomplete-card"><p>' +
      esc(t(blocked ? 'walletBlocked' : err && err.code === 'rate' ? 'walletRate' : 'walletRpcError')) + '</p>' +
      (blocked ? '' : '<button class="btn-ghost" type="button" id="walletRetryBtn">' + esc(t('retry')) + '</button>') + '</div>';
    var btn = $('#walletRetryBtn');
    if (btn) btn.addEventListener('click', function () { runWalletScan(address); });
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
    localStorage.removeItem(SIDEBAR_KEY);
  } catch (e) { /* ignore */ }
  lang = 'id';
  applyTheme('light');
  applySidebarCollapsed();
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

  /* Scan Dompet */
  $('#walletScanBtn').addEventListener('click', function () { runWalletScan($('#walletInput').value); });
  $('#walletInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') runWalletScan(e.target.value);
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
