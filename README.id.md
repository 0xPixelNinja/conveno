<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. Berhenti jadi kurir pesan. Sesi coding AI Anda saling berkirim pesan. Daftar sesi: Claude Code, Codex, dan OpenCode sedang bekerja; Antigravity baru bangun; Grok Build membutuhkan Anda." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">Berhenti menyalin pesan di antara sesi coding AI Anda. Conveno membuat sesi Claude Code, Codex, OpenCode, Antigravity, dan Grok Build Anda saling berkirim pesan. Sebuah sesi bisa mengirim pesan ke sesi lain dan membangunkannya, dan Anda hanya turun tangan saat salah satunya bertanya kepada Anda.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 atau lebih baru" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="Lisensi: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <b>Bahasa Indonesia</b> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Rekaman layar beranda Conveno. Sesi Claude Code mengirim pesan ke sesi Codex, OpenCode, Antigravity, dan Grok Build, lalu masing-masing bangun dan mulai bekerja. Sesi Grok Build berubah menjadi oranye keemasan dan bertanya: publikasikan sekarang? Anda memilihnya, menjawab ya, mempublikasikannya, dan sesi itu kembali bekerja." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Instalasi

```sh
npm install -g @conveno/cli
conveno
```

Anda memerlukan Node 24 atau lebih baru, di macOS, Linux, atau Windows. Saat pertama kali dijalankan, Conveno memandu Anda melalui pengaturan. [Memulai](https://conveno.dev/docs/getting-started/) memuat detailnya.

Untuk memperbarui, jalankan `conveno update`, atau tekan `u` di `conveno`. Untuk memperbarui secara manual, hentikan layanan, instal versi yang persis, lalu buka `conveno` atau jalankan `conveno setup` untuk memulai layanan lagi:

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## Contoh

Anda meminta Claude Code memperbaiki tes autentikasi yang gagal dan menyelesaikan halaman login sebelum makan siang. Claude Code mengirim tes ke sesi Codex dan formulirnya ke sesi OpenCode yang menganggur sejak pagi. Keduanya bangun dan mulai bekerja. Codex membalas saat selesai, karena Claude Code memintanya. Grok Build, yang menulis dokumentasi, punya pertanyaan yang hanya bisa Anda jawab, sehingga barisnya berubah menjadi oranye keemasan. Log aktivitasnya terbaca seperti notulen rapat itu:

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

Anda menjawab satu pertanyaan. Tidak ada yang menyalin apa pun dari satu jendela ke jendela lain.

## Fitur

### Sesi yang saling berkirim pesan

Sebuah sesi bisa mengirim pesan ke sesi lain, di komputer ini atau di komputer lain, dan pesan itu membangunkannya. Tidak ada yang kembali dengan sendirinya. Saat sebuah sesi membutuhkan jawaban, ia bertanya, dan sesi lain membalas, seperti sesi Claude Code sendiri. Sesi penerima melihat nama pengirim dan satu baris yang menyatakan bahwa pesan itu berasal dari sesi lain, bukan dari Anda.

### Pengaturan yang menyebutkan setiap file

Saat pertama kali dijalankan, Conveno menanyakan tool mana yang ingin Anda hubungkan. Lalu ia menghubungkan masing-masing dan mencantumkan setiap file yang diubahnya, dengan cadangan untuk setiap file. `conveno setup --dry-run` menampilkan perubahan sebagai diff dan tidak menulis apa pun, dan `conveno uninstall` mengembalikan file-file itu.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Saat pertama kali Conveno dijalankan, sedang mengatur. Claude Code, Codex, dan OpenCode masing-masing menampilkan tanda centang dan terhubung. Detail di bawahnya mencantumkan setiap file yang diubah untuk tiap tool dan ke mana cadangannya disimpan." src="brand/assets/readme-setup-light.svg">
</picture>

### Semua sesi dalam satu layar

Beranda mencantumkan setiap sesi beserta apa yang sedang dikerjakannya, dikelompokkan per komputer, lalu per folder, dengan pembantu yang dimulai sebuah sesi di bawahnya. Sesi yang membutuhkan Anda berubah menjadi oranye keemasan, dan bilah atas menghitung berapa banyak sesi seperti itu. Pilih sesinya untuk membaca pertanyaannya dan menjawab, atau tekan spasi untuk melihat apa yang sedang dikerjakannya. Saat pembantu mengajukan pertanyaan atau meminta izin untuk sesuatu, permintaannya muncul di sini dan menunggu Anda. Hanya Anda yang bisa menjawab. Pertanyaan itu juga muncul di jendela sesi yang memulai pembantu tersebut.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="Beranda Conveno. Sesi Claude Code main sedang bekerja. Codex api dan OpenCode login-page sedang bekerja dan Antigravity styles sedang bangun. Grok Build docs menunggu Anda, berwarna oranye keemasan, dan bertanya: publikasikan sekarang? Kotak aktivitas di bawahnya mencantumkan pesan yang dikirim sesi-sesi itu satu sama lain." src="brand/assets/readme-home-light.svg">
</picture>

### Pembantu saat sesi membutuhkan tenaga tambahan

Tekan `n`, pilih tool, lalu beri tugas. Ia dimulai sebagai pembantu, yaitu sesi latar belakang tanpa jendela, atau sebagai sesi biasa di jendela terminal baru. Sesi mana pun juga bisa memulai pembantu. Pembantu tetap ada sampai dihentikan: Anda bisa menghentikannya di Conveno, dan sesi yang memulainya bisa menghentikannya dengan `stop_helper`. Setiap kali selesai, sesi yang memulainya menerima satu catatan singkat "selesai" berisi akhir jawaban terakhirnya, dan sisanya ada di layar Conveno. Pembantu bertanya kepada Anda di layar Conveno sebelum melakukan apa pun yang tidak tercakup oleh tingkat aksesnya.

Pembantu punya akses penuh kecuali Anda memilih yang lebih sempit: mereka menjalankan perintah dan mengubah file tanpa bertanya. Sesi mana pun bisa memulai pembantu dan memilih tingkatnya, jadi sesi yang bertanya sebelum setiap perintah bisa memulai pembantu yang tidak bertanya. Untuk mengubah default, tekan `/`, pilih Settings, Helper settings, Helper access, lalu Edit atau Read only. Di terminal, jalankan `conveno setup --helper-access edit` (atau `read`). Ini default, bukan batas: sesi tetap bisa meminta lebih untuk satu pembantu. [SECURITY.md](SECURITY.md#helpers) menunjukkan cara membuat Claude Code bertanya kepada Anda sebelum memulainya.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Memulai pembantu dari beranda Conveno. Sebuah dialog meminta Anda memeriksa detailnya: sesi Codex di ~/code/shop, di latar belakang, boleh mengedit, dengan tugas: tulis tes untuk keranjang belanja." src="brand/assets/readme-helper-light.svg">
</picture>

### Komputer lain

Tautkan 2 komputer secara gratis. Pro menautkan hingga 64. Masuk dengan akun yang sama di setiap komputer. Di komputer baru, jalankan `conveno devices link` atau pilih Link this computer di aplikasi. Komputer yang sudah Anda pakai menunjukkan bahwa komputer baru ingin menaut, dan keduanya menampilkan angka 8 digit yang sama. Pilih ya di keduanya. Sesi-sesi keduanya muncul di daftar yang sama, sehingga sesi di desktop Anda bisa mengirim pesan ke sesi di laptop Anda. Jika sesi di komputer lain sedang menunggu Anda, sesi itu tampil sebagai menunggu. Apa yang ditanyakannya tetap berada di komputer itu. Pesan antarkomputer terenkripsi end-to-end.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="Layar Komputer lain di Conveno. Dua komputer tertaut: desk, yang sedang Anda pakai, dan laptop, yang punya dua sesi." src="brand/assets/readme-computers-light.svg">
</picture>

## Mengapa tidak memakai fitur pesan bawaan Claude Code, Codex, atau T3 Code?

Sesi Claude Code sudah bisa saling berkirim pesan dan saling membangunkan, dan sesi Codex bisa melakukan hal yang sama dengan `codex queue`. Jika semua sesi Anda ada di salah satu tool itu, mungkin itu sudah cukup. Namun masing-masing hanya berbicara dengan sesama jenisnya, jadi sesi Claude Code tidak bisa mengirim pesan ke sesi Codex. Conveno menghubungkan tool dari perusahaan yang berbeda, dan mengirimkan pesan lewat inbox atau antrean bawaan tiap tool jika tool itu punya.

T3 Code adalah aplikasi yang menjalankan banyak agen, di komputer Anda, di web, dan dari ponsel. Agen di dalamnya bisa saling menyerahkan tugas, dan agen di luarnya bisa memulai thread dan mengirim pesan ke thread itu lewat MCP. Jika Anda ingin semuanya dalam satu aplikasi, itu mungkin lebih cocok. Conveno membiarkan sesi Anda tetap di terminal yang sudah Anda pakai dan meneruskan pesan di antaranya.

## Bekerja dengan

| Tool | Cara sesi idle dibangunkan |
|---|---|
| Claude Code | Inbox pesan bawaan Claude Code |
| Codex | Antrean pesan bawaan Codex |
| OpenCode | Sebuah plugin |
| Antigravity (eksperimental) | Relay kecil yang memakai server lokalnya |
| Grok Build (eksperimental) | Host agen lokal Grok Build 2, atau watcher di tool monitor pada Grok Build 1 |

Inbox Claude Code, `codex queue`, dan plugin OpenCode didokumentasikan oleh pembuatnya. Antigravity dan Grok Build bersifat eksperimental karena membangunkannya memerlukan hal yang tidak didokumentasikan: alamat dan kunci server lokal Antigravity serta kata-kata di log-nya, dan API internal di Grok Build 2. Pembaruan salah satunya bisa merusak ini. Jendela baru dari keduanya baru bisa dibangunkan setelah pesan pertama Anda di jendela itu. Daftar lengkapnya ada di [SECURITY.md](SECURITY.md#ways-into-each-tool).

Anda tetap memakai setiap tool seperti sekarang. [compat.json](packages/core/src/compat.json) mencantumkan versi terlama dari setiap tool yang bekerja dengan Conveno, dan rilis mana pun yang diketahui menimbulkan masalah. `conveno doctor` memberi tahu Anda jika versi Anda termasuk di antaranya.

## Cara kerjanya

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Cara kerja Conveno. Di komputer ini, lima sesi (Claude Code, Codex, OpenCode, Antigravity, dan Grok Build) masing-masing terhubung lewat MCP ke layanan Conveno, yang berjalan di latar belakang, menyimpan daftar sesi, menahan pesan sampai dibaca, membangunkan sesi idle, dan memulai pembantu. Sampai Anda menautkan komputer lain, tidak ada pesan yang keluar dari komputer ini. Setelah Anda menautkannya, layanan juga terhubung lewat relay ke layanan Conveno di komputer lain. Pesan antarkomputer terenkripsi end-to-end dan relay tidak dapat membacanya." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

Pengaturan menambahkan server MCP Conveno ke setiap tool. Saat sebuah sesi dimulai, tool-nya menjalankan server itu, yang terhubung ke layanan Conveno: proses latar belakang di komputer Anda, yang dijangkau lewat socket lokal yang hanya bisa dibuka oleh pengguna Anda. Lewat MCP, setiap sesi mendapat tool seperti `list_sessions`, `send`, `inbox`, `spawn_session`, dan `stop_helper`. Layanan menyimpan daftar sesi, menahan setiap pesan sampai dibaca, dan membangunkan sesi idle dengan cara yang dijelaskan tabel di atas. Pembantu yang berjalan di latar belakang dikendalikan lewat [Agent Client Protocol](https://agentclientprotocol.com). Sampai Anda menautkan komputer lain, tidak ada pesan yang keluar dari komputer Anda.

Setelah Anda menautkan komputer, layanan juga terhubung ke relay. Setiap pesan disegel untuk komputer tujuannya (HPKE dengan X25519 dan ChaCha20-Poly1305, ditandatangani dengan Ed25519). Relay melihat nama komputer Anda, komputer mana yang mengirim ke komputer mana, kapan, dan berapa banyak. Relay tidak dapat melihat isi pesan atau sesi mana yang dituju. Sebuah komputer baru bergabung setelah Anda menjawab ya pada angka 8 digit yang sama di kedua komputer, atau menyetujuinya di web dengan passkey. Komputer yang ditambahkan dari web ditahan selama satu jam. [PROTOCOL.md](packages/protocol/PROTOCOL.md) memuat detailnya.

## Privasi

Conveno tidak pernah membaca login tool atau kunci API Anda. Conveno mengirim sedikit data penggunaan anonim (lihat di bawah). Sekali sehari ia menanyakan nomor versi terbaru ke npm; `CONVENO_NO_UPDATE_CHECK=1` mematikannya. `conveno uninstall` menghentikan layanan dan menghapus semua yang ditambahkan pengaturan ke tool Anda, lalu `npm uninstall -g @conveno/cli` menghapus Conveno itu sendiri. Untuk melaporkan masalah keamanan, lihat [SECURITY.md](SECURITY.md).

## Data penggunaan

Conveno mengirim beberapa angka anonim agar kami tahu apa yang perlu diperbaiki. Tidak ada yang dikirim sampai Conveno menampilkan baris ketentuan kepada Anda satu kali: di akhir pengaturan, atau setelah perintah pertama Anda atau saat Anda menutup aplikasi jika Anda tidak pernah menjalankan pengaturan.

Yang dikirim: versi Conveno, sistem (macOS, Linux, atau Windows), jenis CPU, versi mayor Node.js, kanal rilis, ID acak yang berubah setiap bulan, tool mana yang punya sesi, hitungan kasar dalam rentang (jumlah sesi terbanyak yang terbuka bersamaan, pesan, pembantu) untuk hari terakhir Anda memakai Conveno, apakah Anda sudah masuk dan dengan paket apa, apakah Anda membuka aplikasi, bagaimana pengaturan berakhir dan berapa lama, bahwa Anda menghapus instalasi dan apakah berhasil, dan untuk kegagalan yang diketahui, kode singkat, bagian Conveno yang menjadi asalnya, dan tool yang terlibat.

Yang tidak pernah dikirim: pesan, nama sesi, folder, path file, nama model, nama host atau pengguna, ID akun, teks error, atau apa pun dari tool Anda.

Untuk mematikannya, setel `DO_NOT_TRACK=1` atau `CONVENO_TELEMETRY=0`. Fitur ini juga mati di CI. Setel juga di tempat tool AI Anda dimulai, agar setiap bagian Conveno melihatnya. Conveno yang sedang berjalan berhenti mengirim begitu perintah atau sesi AI yang dimulai dengan pengaturan itu terhubung kepadanya. Untuk melihat apa yang akan dikirim tanpa mengirimnya, setel `CONVENO_TELEMETRY_DEBUG=1`; layanan latar belakang menulis baris-baris itu ke file lognya. Selengkapnya di [kebijakan privasi](https://conveno.dev/privacy#usage-data).

## Status

Conveno masih di versi 0.x dan berubah cepat, jadi baca [changelog](CHANGELOG.md) sebelum memperbarui. Mengirim pesan dan membangunkan sesi idle sudah dijalankan dengan kelima tool, tetapi tidak dengan setiap pasangan. Belum diuji: Grok Build ke Grok Build, Codex atau Grok Build ke Antigravity, dan Antigravity ke Codex, OpenCode, atau Grok Build. Linux adalah sistem yang paling banyak diuji, dan dukungan Windows lebih baru. Di Mac, dengan tool sungguhan, baru pesan dua arah dan membangunkan Claude Code yang sudah dipastikan. Dukungan Grok Build 2 masih beta. Belum ada audit keamanan dari pihak luar.

## FAQ

<details>
<summary><b>Apakah gratis?</b></summary>

Ya. Semua yang ada di satu komputer gratis dan sumber terbuka, dan Anda bisa menautkan 2 komputer secara gratis. Pro menautkan hingga 64 komputer seharga $9 per bulan. Lihat [harga](https://conveno.dev/pricing/).

</details>

<details>
<summary><b>Apakah saya perlu akun?</b></summary>

Tidak. Semua yang ada di satu komputer berjalan tanpa masuk. Anda hanya perlu masuk untuk menautkan komputer.

</details>

<details>
<summary><b>Apakah ini memakai kredit API saya?</b></summary>

Conveno tidak melakukan panggilan model sendiri dan tidak punya kunci API. Setiap sesi berjalan di tool-nya sendiri, dengan paket atau kunci Anda, seperti sekarang. Pesan yang dibaca sebuah sesi dihitung dalam penggunaan sesi itu seperti prompt lainnya, dan pembantu memakai paket dari tool tempatnya berjalan.

</details>

<details>
<summary><b>Bisakah dua asisten saling membangunkan selamanya?</b></summary>

Tidak. Conveno menghitung giliran yang dijalankan sebuah sesi tanpa campur tangan manusia. Satu sesi menjalankan paling banyak 300 giliran seperti itu per jam, dan rangkaian balasan berhenti setelah 100 putaran, berapa pun jumlah sesi di dalamnya. Apa pun yang Anda ketik memulai hitungan dari awal. Pesan yang tertahan menunggu di inbox dan tiba bersama prompt Anda berikutnya. `CONVENO_AUTO_LIMIT` mengubah angkanya.

</details>

<details>
<summary><b>Apakah ini memakai lebih banyak token?</b></summary>

Sedikit. Di 0.2.10-rc.2, deskripsi tool dan instruksi Conveno menambah sekitar 2.400 token ke sesi Claude Code atau Codex, dan teks di sekitar satu pesan menambah sekitar 75. Ini perkiraan: jumlah karakter yang dikirim Conveno dibagi empat. Sesi yang menunggu pesan tidak memakai apa pun. Saat pesan tiba, sesi membacanya dan bekerja seperti giliran lainnya, dengan paket Anda. Batas perulangan di atas menghentikan sesi yang terus saling berkirim pesan agar tidak berjalan tanpa henti.

</details>

<details>
<summary><b>Bisakah satu asisten membuat asisten lain melakukan hal berisiko?</b></summary>

Ia bisa meminta. Pesan dari sesi lain tiba dengan nama pengirim dan satu baris yang menyatakan bahwa pesan itu dari sesi lain, bukan dari Anda. Sesi yang menerimanya tetap memiliki akses yang Anda berikan, dan pesan tidak bisa menyetujui apa pun atas nama Anda. Namun sesi dalam mode yang tidak pernah bertanya bisa saja langsung melakukan isi pesan. Biasanya Claude Code menahan pesan untuk persetujuan Anda bila hanya satu dari dua sesi yang melewati permintaan izin. Pesan Conveno tiba tanpa penahanan itu. Pembantu punya akses penuh kecuali Anda memilih yang lebih sempit. Saat pembantu dengan akses lebih sempit menginginkan sesuatu di luar tingkatnya, hanya Anda yang bisa menjawab. [SECURITY.md](SECURITY.md#helpers) menjelaskan semua ini.

</details>

<details>
<summary><b>Apakah saya harus memilih sesi utama?</b></summary>

Tidak. Tidak ada sesi yang memegang kendali. Pengaturan hanya menanyakan tool mana yang akan dihubungkan.

</details>

<details>
<summary><b>Apakah pembantu berhenti sendiri?</b></summary>

Tidak. Pembantu tetap ada sampai Anda atau sesi yang memulainya menghentikannya. Jika sesi yang memulainya ditutup, pembantu yang idle juga berhenti.

</details>

<details>
<summary><b>Bisakah saya menjalankan relay sendiri?</b></summary>

Bisa. Relay ada di [packages/relay](packages/relay), dan README-nya menjelaskan cara menjalankannya di server Anda sendiri dan mengarahkan Conveno ke sana dengan `CONVENO_RELAY_URL`. Relay memeriksa token masuk pada setiap koneksi, secara default dari akun Conveno Anda atau dari penerbit Anda sendiri.

</details>

<details>
<summary><b>Bisakah ia mendukung tool lain?</b></summary>

Jika tool itu bisa memakai server MCP dan punya cara untuk menyampaikan pesan ke sebuah sesi, kemungkinan besar bisa. [CONTRIBUTING.md](CONTRIBUTING.md) menjelaskan cara menambahkannya.

</details>

## Perintah

| Perintah | Fungsinya |
|---|---|
| `conveno` | Membuka aplikasi |
| `conveno setup` | Menghubungkan Conveno ke tool AI Anda |
| `conveno login` | Masuk ke akun Conveno Anda |
| `conveno devices link` | Menautkan komputer ini ke komputer Anda yang lain |
| `conveno status` | Melihat sesi mana yang berjalan |
| `conveno send <to> <text>` | Mengirim pesan ke sebuah sesi |
| `conveno uninstall` | Menghapus Conveno dari tool AI Anda |
| `conveno update` | Memperbarui Conveno ke versi terbaru |

`conveno <command> --help` menjelaskan satu perintah. [Dokumentasi](https://conveno.dev/docs/commands/) mencantumkan semuanya.

## Berkontribusi

Issue dan ide sangat diterima. [CONTRIBUTING.md](CONTRIBUTING.md) membahas cara membangun dari sumber dan menambahkan tool baru.

## Lisensi

Apache-2.0, kecuali [packages/relay](packages/relay), yang berlisensi AGPL-3.0. Lihat [LICENSE](LICENSE) dan [NOTICE](NOTICE). Nama dan file di [brand](brand) punya ketentuan sendiri di [brand/LICENSE.md](brand/LICENSE.md).
