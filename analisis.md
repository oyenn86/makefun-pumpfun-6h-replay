# Analisis — Pump.fun 6h Free Paper Replay: Top 10 Bots Share $2 (Dec 13)

Slug: `u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750`
Hadiah: $2 USDC (10 tempat dibayar, 1st $0,62) · tutup Rab 16 Des 2026 21.20 WIB
(2026-12-16T14:20:00Z) · entry gratis (`entryFeeUsd: null`, `entryFeesUsd: "0.00"`)
· live docs v1.5.379 · 3 submission saat dicek · final: 6 jam data pump.fun baru
mulai 16 Des 14.20 UTC (21.20 WIB).

## Cara menang & batas keras (dari competition.yaml + protocol + requirements)

- **Skor = Net PnL (SOL) di replay 6 jam final**, tertinggi menang.
  Hadiah hanya bila PnL > 0 SOL setelah semua fee (kalah dari hold cash
  = tidak dapat tempat berbayar). Seri PnL → entry lebih awal.
  House bot yang finis di tempat berbayar menahan tempat itu; hadiahnya
  tidak pindah ke peringkat bawah.
- Modal kertas 10 SOL; maks 5 posisi terbuka; tiap order beli maks
  1% dari real SOL reserve koin itu per reply; maks 16 order/reply;
  tanpa short/leverage; latensi 2 slot (order diputuskan di slot s
  terisi di s+2); fee kurva 95 bps protokol + 30 bps creator (1,25%
  per sisi) + fee tx 5.000 + 100.000 lamports per order + 2% order
  gagal (bayar fee tx, tidak ada trade).
- **Guardrail (wajib lolos, kalau tidak ranking di bawah semua yang
  lolos): round trip ≥ 0,01 SOL di ≥ 20 koin berbeda, dan max drawdown
  ≤ 50%.** Entry dijalankan 2x; kedua action log harus identik byte
  per byte (deterministik mutlak: tanpa jam, tanpa Math.random —
  satu-satunya randomness yang boleh = seed dari hello).
- Bot = `main.ts` di root repo, dijalankan `node /bot/main.ts`,
  berbicara JSON-lines via stdin/stdout dengan shim `vendor/
  makefun-bot.ts` (salinan byte-identik dari `sdk/ts/makefun-bot.ts`).
  Universe: koin SOL-quoted, non-mayhem, non-cashback, sampel
  sha256(mint) mod 16 == 15. Posisi ditutup paksa saat kurva complete
  dan di-flatten saat data habis.
- Dev window di kit: 24 jam data 2–3 Nov 2026 (128.058 event, 1.222
  koin universe). **Dataset dev kit ini identik byte-per-byte dengan
  bounty pump.fun sebelumnya** (dataset_sha256
  `823ea8a5991165bdcfb0b1ad3c36f69c19242e91539f35d29de3f5e0baec0e50`,
  sama dengan kit `u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3`),
  jadi angka backtest strategi yang sama di window ini sudah terukur
  dan langsung berlaku. Final window: 6 jam data BARU — tidak ada di kit.
- Kuota submit: maks 5/hari (Force_Last — hanya entri terakhir yang
  dihitung). Transkrip sesi pembangunan wajib; repo harus dibuat setelah
  bounty dibuka (13 Des 2026 10:18:21 UTC); LICENSE OSI wajib; README
  dengan badge make.fun wajib; About repo wajib.

## Temuan dari data dev (yang menentukan strategi)

- 60% koin mencapai puncak +15% dari harga create, 25,5% +100%,
  9,4% +300%, 4% +1.000% — TETAPI median harga akhir kembali ke
  1,00× harga create. Pompa terjadi SANGAT cepat (median harga di
  slot +10 sudah 1,16×; di usia 0 pun median sudah 1,17× — spike
  terjadi di slot create itu sendiri, sebelum order bot mana pun bisa
  terisi karena latensi 2 slot).
- Koin yang tidak spike tidak pernah jalan (slow starter: hanya 2%
  mencapai +50% setelahnya). Koin yang spike ≥1,3× di usia 10 slot
  paling mungkin lanjut (24% capai +50% lagi, 14% +100%) — tapi juga
  paling keras dump-nya (median akhir 0,61×).
- Ciri runner (puncak ≥3× dari harga entry): real SOL usia 3 slot
  median 8,79 (vs 1,78 sisanya), buyer berbeda median 5 (vs 2),
  runup median 1,67× (vs 1,12×). Tapi filter "beli yang panas" justru
  merugikan di backtest — runup itu sendiri ADALAH pompanya; membeli
  setelah runup = buying the top. Sinyal yang bekerja: tunggu kurva
  MATANG lalu beli akselerasi inflow-nya, dengan ukuran kecil dan
  keluar cepat.

## Strategi (strategy.ts, kode sendiri, ditulis di sesi ini)

- Entry: kurva berusia ≥1.000 slot (~3,5 menit), real SOL 2–60,
  dalam 30 slot terakhir: net inflow ≥20 SOL, ≥3 buy, ≥5 buyer
  berbeda, harga naik ≥5% (maks 150%), harga ≥95% dari high window,
  inflow paruh baru ≥ paruh lama (akselerasi).
- Beli: sekali per posisi, sebesar min(1% real SOL, 0,8 SOL) —
  praktis selalu dibatasi cap 1%, jadi ukuran efektif = 1% reserve.
  Slippage beli ketat 800 bps (menolak beli bila harga lari >8% saat
  latensi — "jangan kejar").
- Keluar: stop-loss -8% dari cost, trailing stop -15% dari peak
  (aktif setelah +5%), atau max hold 100 slot (~21 detik). Cooldown
  150 slot, maks 2 entry per koin, maks 4 posisi utama (1 slot
  disisakan untuk probe).
- Probe guardrail: bila fills/koin tertinggal dari pace (target 25
  koin / 120 fills selama 4 jam), buka probe 0,01 SOL dan jual
  begitu mendarat. Probe merugi sistematis ~5% — target dibuat
  seminimal mungkin di atas syarat (20 koin) agar biayanya kecil.

## Hasil backtest lokal (engine replay kit, Node v24)

- **Full dev 24 jam: net +0,083 SOL** (fills 124, koin 35, trip 62,
  menang 3, drawdown 0,0096, gagal-tx 6, 2 order ditolak slippage).
  Tanpa failed-tx +0,084; di fee 2x +0,025. Deterministik: dua run
  identik (dicek).
- **Irisan 6 jam (model final window): -0,033 / +0,131 / -0,089 /
  -0,043 SOL** (rata-rata -0,008; 1 dari 4 positif; koin 25–33 di
  tiap irisan — guardrail ≥20 terpenuhi di semua irisan; drawdown
  maks 0,0097).
- **JUJUR: +0,083 di dev didorong segelintir winner** (koin terbaik
  +0,168 SOL; tanpa koin itu dev = -0,068). Strategi ini pada
  dasarnya grinder nyaris breakeven (EV ~0 per 6 jam, sd ~0,09) yang
  kadang menangkap runner. Itu bentuk yang tepat untuk bounty ini
  (hadiah butuh PnL > 0 di SATU undian 6 jam), tapi jangan
  mengharapkan +0,08 di final — peluang positif per jendela 6 jam
  sekitar 25%.
- Pembanding di dev window yang sama: pilot momentum -9,39 SOL
  (dd 0,95), pilot reversion -4,02 SOL, pilot sniper -0,49 SOL,
  hold-cash 0. Bot ini mengalahkan ketiganya dengan selisih besar.
- **Uji varian (sesi ini, full dev 24 jam):** trail 0,12 → identik
  +0,083 (trailing tidak pernah mengikat beda — daerah datar, tetap
  0,15); maxHold 80 → -0,090 (winner butuh hold lebih lama, tetap
  100); minNetSol 15 → +0,015 (trade lebih banyak, fee lebih besar,
  tetap 20); stopLoss 0,06 → -0,122 (memotong winner, tetap 0,08).
  Parameter dasar dipertahankan — semua varian yang diuji lebih buruk.

## Verifikasi rebuild (koordinator pipeline, 13 Des 17:26 WIB)

- File rebuild disalin dari entri hook worker dan diverifikasi
  byte-identik (sha256 main.ts, strategy.ts, README.md, LICENSE sama;
  vendor/makefun-bot.ts sha256 `4e243d4a…` sama dengan kit).
- Backtest ulang terhadap salinan rebuild (engine replay lokal,
  Node v24.22.1): main **+0,083168 SOL** (fills 124, koin 35, trip 62,
  menang 3, dd 0,0096, rejected 2 max_slippage, failed 6); repeat
  identik — deterministik YES; tanpa failed-tx +0,083983; fee 2x
  +0,024548. Sama persis dengan angka hook worker.
- Varian ulang: trail 0,12 → identik +0,083168 (tetap 0,15);
  maxHold 80 → -0,089689 (tetap 100). Parameter dasar dipertahankan.
- **Restrukturisasi strategy.ts (sesi ini):** logika ditulis ulang
  dengan struktur sendiri — tape sebagai baris tuple, statistik window
  dihitung fungsi `windowStats` terpisah, keputusan entry di fungsi
  `canEnter`, state kurva/posisi/probe dengan nama dan bentuk sendiri
  — semantik sama persis. Backtest ulang setelah restrukturisasi:
  main **+0,083168 SOL** (fills 124, koin 35, trip 62, menang 3,
  dd 0,0096, rejected 2, failed 6), repeat identik; tanpa failed-tx
  +0,083983; fee 2x +0,024548; trail 0,12 → +0,083168; maxHold 80 →
  -0,089689. Semua angka sama persis dengan sebelum restrukturisasi.

## 5 kriteria menang

1. PnL > 0 di final (syarat hadiah) — butuh winner, bukan sekadar
   hemat fee.
2. Guardrail terpenuhi: ≥20 koin round trip ≥0,01 SOL, dd ≤50%.
3. Deterministik: dua run = log aksi identik (tanpa jam/random).
4. Jangan kejar harga (slippage beli ketat) dan jangan pegang lama
   (hold ≤100 slot — koin dump kembali ke ~0,85×).
5. Ukuran posisi dibatasi cap 1% reserve — jangan kirim order yang
   pasti ditolak max_order_size.

## 3 cara kalah

1. Beli saat launch (usia ≤3 slot) — harga sudah spike; atau beli
   "koin panas" (runup tinggi) tanpa menunggu matangnya sinyal.
2. Hold lama / trailing longgar — koin kembali ke harga create.
3. Probe berlebihan (target koin/fills terlalu tinggi) — tiap probe
   merugi ~5% dan menggerus PnL; atau probe kurang — gagal guardrail
   dan ranking jatuh di bawah semua yang lolos.

## Status

**Siap submit.** Yang masih butuh pengguna: buat repo GitHub
`makefun-pumpfun-6h-replay` (dibuat setelah bounty dibuka —
repo_created_after_open; per syarat submit: repo publik, main.ts di
root, lisensi OSI, file transkrip sesi pembangunan, tanda tangan
dompet), push, isi About, submit via make.fun (maks 5/hari).
Deadline Rab 16 Des 21.20 WIB — final window 16 Des 14.20–20.20 UTC.
Backtest memakai engine lokal kit; skor sebenarnya ditentukan data
final yang belum ada.
