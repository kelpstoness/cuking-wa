# Bilik Kucing - Cat Cafe & Eatery (WhatsApp Webhook Service)

Layanan webhook dan manajemen sesi WhatsApp standalone untuk platform **Bilik Kucing - Cat Cafe & Eatery** (*Capstone Project*). Dibangun di atas **Node.js (ESM)**, **Express.js**, dan **`@whiskeysockets/baileys`** melalui koneksi WebSocket tanpa browser Chromium, serta terintegrasi dengan **cuking-be** (Backend REST API) untuk mengirim notifikasi event operasional dan menampilkan QR code serta kontrol sesi di Dashboard Admin (**cuking-fe**).

---

## Repository Terkait

| Repository | Deskripsi | Tautan |
| :--- | :--- | :--- |
| **cuking-be** | Backend REST API | https://github.com/kelpstoness/cuking-be |
| **cuking-fe** | Frontend Web & Admin Dashboard | https://github.com/kelpstoness/cuking-fe |
| **cuking-ai** | Layanan AI (Rekomendasi Adopsi, Sentimen, & Chatbot RAG) | https://github.com/kelpstoness/cuking-ai |
| **cuking-ds** | Data Science, Dataset, & Pemodelan ML | https://github.com/kelpstoness/cuking-ds |

---

## Daftar Isi

1. [Arsitektur Sistem & Tech Stack](#1-arsitektur-sistem--tech-stack)
2. [Fitur Utama & Aturan Operasional](#2-fitur-utama--aturan-operasional)
3. [Struktur Proyek](#3-struktur-proyek)
4. [Instalasi & Konfigurasi Environment](#4-instalasi--konfigurasi-environment)
5. [Menjalankan Aplikasi & Deployment Production](#5-menjalankan-aplikasi--deployment-production)
6. [Konvensi API & Keamanan](#6-konvensi-api--keamanan)
7. [Referensi Lengkap Endpoint API](#7-referensi-lengkap-endpoint-api)
8. [Kontrak Integrasi dengan cuking-be & cuking-fe](#8-kontrak-integrasi-dengan-cuking-be--cuking-fe)
9. [Pengujian (Testing)](#9-pengujian-testing)
10. [Troubleshooting](#10-troubleshooting)

---

## 1. Arsitektur Sistem & Tech Stack

`cuking-wa` dipisahkan dari `cuking-be` agar sesi autentikasi WhatsApp (`useMultiFileAuthState` di `.baileys_auth`), antrean pengiriman pesan berurutan, dan koneksi WebSocket berjalan di proses tersendiri. Browser `cuking-fe` tidak pernah memanggil `cuking-wa` secara langsung; seluruh akses admin melewati proxy `cuking-be` (`/api/v1/whatsapp/*`) agar `WA_WEBHOOK_SECRET` tetap berada di sisi server.

```mermaid
flowchart LR
    FE["Admin Dashboard (cuking-fe)"] -->|Bearer JWT Admin| BE["Backend API (cuking-be)"]
    BE -->|HTTPS + x-wa-webhook-secret| PROXY["Reverse Proxy (Caddy / Host)"]
    PROXY --> API["Express Webhook API (src/app.js)"]
    API -->|"formatWebhookEvent()"| FMT["Event Formatter (src/formatters.js)"]
    FMT -->|"Teks + antrean FIFO"| WA["WhatsAppClientManager (src/waClient.js)"]
    API -->|"/status & /session/reset"| WA
    WA -->|"Baileys WebSocket + MultiFileAuth"| WAPP["WhatsApp Admin / Tim Adopsi"]
    ADMIN["Admin (Fallback Scan QR)"] -.->|"GET /qr?secret=..."| PROXY
```

### Alasan Pemisahan dari `cuking-be`

1. Sesi WhatsApp (`useMultiFileAuthState` di volume `/app/.baileys_auth`) tidak ikut ter-reset saat `cuking-be` di-deploy ulang.
2. Antrean pengiriman serial (`WA_SEND_DELAY_MS`) dan reconnect WebSocket Baileys terisolasi dari request API utama.

### Tech Stack

| Komponen | Teknologi | Kegunaan |
| :--- | :--- | :--- |
| **Runtime & Bahasa** | Node.js 20+ (ES Modules) | Runtime JavaScript sisi server (`import/export`) |
| **Web Framework** | Express.js `^4.21.2` | Routing HTTP, middleware autentikasi, dan endpoint webhook/sesi |
| **WhatsApp Client** | `@whiskeysockets/baileys ^7.2.1` | Koneksi WebSocket WhatsApp Web dan manajemen sesi `useMultiFileAuthState` tanpa Chromium |
| **Logging & QR** | `pino ^9.6.0`, `qrcode ^1.5.4`, `qrcode-terminal ^0.12.0` | Silent logger Baileys, generator PNG Base64 (`qr_data_url` & `/qr`), dan QR ASCII di terminal |
| **Keamanan & Config** | Helmet `^8.0.0`, `dotenv ^16.4.7`, `node:crypto` | Header HTTP + CSP gambar `data:`, loader `.env`, dan `timingSafeEqual` secret |
| **Testing** | Vitest `^3.0.7` + Supertest `^7.0.0` | **1 test suite / 14 unit & integration tests** (mock socket & manager) |
| **Containerization** | Docker (`node:20-bookworm-slim`) & Docker Compose | Image ringan tanpa Chromium, binding `127.0.0.1`, healthcheck `/health`, & named volume |

---

## 2. Fitur Utama & Aturan Operasional

1. **Notifikasi Event Terstruktur & Rotasi 6 Variasi Template**
   - `formatWebhookEvent()` di `src/formatters.js` menangani 3 event utama Bilik Kucing: `feedback.negative`, `adoption.ticket_created`, dan `reservation.created`.
   - Setiap tipe event memiliki **6 variasi template pesan** (bullet, list bernomor, naratif, dan gaya laporan/ringkasan). `pickTemplateIndex()` menyimpan indeks terakhir per event di memori agar dua pengiriman berurutan untuk event yang sama tidak mengulang template yang identik.
   - Mendukung pengiriman teks bebas melalui `POST /webhook/send` untuk tes koneksi dari Dashboard Admin atau notifikasi ad-hoc dari `cuking-be`.
2. **Routing Tujuan Dinamis & Mode Debug**
   - Prioritas pemilihan nomor tujuan pada `POST /webhook/events`: `WA_DEBUG_OVERRIDE_TO` > field `to` dari payload `cuking-be` > `WA_DEFAULT_ADOPTION_NUMBER` *(khusus event `adoption.*`)* > `WA_DEFAULT_ADMIN_NUMBER`.
   - Pada `POST /webhook/send`, prioritasnya: `WA_DEBUG_OVERRIDE_TO` > field `to` > `WA_DEFAULT_ADMIN_NUMBER`.
   - Jika `WA_DEBUG_OVERRIDE_TO` diisi, seluruh pesan keluar dibelokkan ke satu nomor uji (jangan diisi di production).
3. **Antrean Serial FIFO & Normalisasi JID Baileys**
   - Semua panggilan `sendMessage()` masuk ke rantai promise FIFO (`sendChain`) dengan jeda `WA_SEND_DELAY_MS` (default `1500` ms) agar pengiriman paralel tidak saling bertabrakan dan kegagalan satu pesan tidak memblokir antrean berikutnya.
   - `normalizeWhatsAppId()` menerima `08xx`, `8xx`, `+62...`, `62...`, JID lama `@c.us` (dikonversi ke `@s.whatsapp.net`), serta JID `@s.whatsapp.net` / `@g.us` (panjang 9-16 digit).
   - Sebelum mengirim ke nomor personal (`@s.whatsapp.net`), `WhatsAppClientManager` memanggil `sock.onWhatsApp()` dan mengembalikan HTTP `422` jika nomor tidak terdaftar di WhatsApp.
4. **Kontrol Sesi & Login QR dari Dashboard Admin**
   - `GET /status` mengembalikan status koneksi beserta `qr_data_url` (`data:image/png;base64,...`) saat `state` belum `ready` dan QR tersedia (`null` saat sudah `ready`).
   - `POST /session/reset` (dilindungi `resettingPromise` untuk mencegah race condition reset paralel) melakukan logout socket aktif bila `ready`, menutup koneksi lama, menghapus folder `.baileys_auth/<WA_CLIENT_ID>`, mereset state, dan memanggil `init()` ulang agar QR baru segera terbentuk.
   - Koneksi yang terputus selain `DisconnectReason.loggedOut` (termasuk `515 restartRequired` setelah scan QR pertama) otomatis mencoba reconnect setelah 2 detik. Jika perangkat dilepas dari ponsel (`DisconnectReason.loggedOut`), state berubah ke `auth_failure` dan tidak reconnect otomatis sampai sesi direset.

---

## 3. Struktur Proyek

```text
cuking-wa/
├── src/
│   ├── server.js          # Entry point HTTP server & graceful shutdown (SIGINT/SIGTERM)
│   ├── app.js             # Setup Express, Helmet CSP, validasi secret, routing & fallback tujuan
│   ├── waClient.js        # Lifecycle Baileys (useMultiFileAuthState, QR, reconnect, resetSession, FIFO queue)
│   └── formatters.js      # Normalisasi JID Baileys & 6 variasi template per event Bilik Kucing
├── tests/
│   └── webhook.test.js    # Unit & integration test formatter, endpoint, queue, & resetSession
├── .dockerignore          # Mengecualikan node_modules, .env, .git, .baileys_auth, *.log
├── .env.example           # Template 9 variabel environment
├── .gitignore             # Mengecualikan node_modules, .env, .baileys_auth, *.log
├── Dockerfile             # Image Node 20 bookworm-slim ringan tanpa Chromium
├── docker-compose.yml     # Container port 127.0.0.1:4000, healthcheck /health, volume wa_auth_data
└── package.json
```

---

## 4. Instalasi & Konfigurasi Environment

Salin template environment sebelum menjalankan aplikasi:

```bash
cp .env.example .env
```

Seluruh **9 variabel** pada `.env.example`:

| Variabel | Wajib | Default / Contoh | Keterangan |
| :--- | :---: | :--- | :--- |
| `PORT` | Tidak | `4000` | Port HTTP tempat Express berjalan |
| `NODE_ENV` | Tidak | `production` | Mode runtime Node.js |
| `WA_WEBHOOK_SECRET` | Ya | *(min. 32 karakter acak)* | Shared secret autentikasi; harus sama persis dengan `WA_WEBHOOK_SECRET` di `cuking-be` |
| `WA_DEFAULT_ADMIN_NUMBER` | Tidak | `6281234567890` | Nomor WA fallback kafe/reservasi bila payload `cuking-be` tidak mengirim field `to` |
| `WA_DEFAULT_ADOPTION_NUMBER` | Tidak | *(kosong)* | Nomor WA fallback khusus event `adoption.*`; kosongkan untuk fallback ke `WA_DEFAULT_ADMIN_NUMBER` |
| `WA_DEBUG_OVERRIDE_TO` | Tidak | *(comment di production)* | Memaksa seluruh pesan keluar dikirim ke satu nomor uji saat debug lokal |
| `WA_SESSION_DIR` | Tidak | `./.baileys_auth` | Direktori penyimpanan kredensial `useMultiFileAuthState` |
| `WA_CLIENT_ID` | Tidak | `bilik-kucing-admin` | Subfolder ID sesi client di dalam `WA_SESSION_DIR` |
| `WA_SEND_DELAY_MS` | Tidak | `1500` | Jeda antar pengiriman pesan berurutan (milidetik) |

Generate `WA_WEBHOOK_SECRET` acak 64 karakter hex:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

---

## 5. Menjalankan Aplikasi & Deployment Production

### Opsi 1 - Docker Compose (Direkomendasikan)

```bash
cp .env.example .env
docker compose up -d --build
docker compose logs -f wa-service
```

Detail konfigurasi `docker-compose.yml`:
- Data autentikasi Baileys disimpan pada named volume `wa_auth_data:/app/.baileys_auth` agar sesi tetap aktif saat container di-restart atau di-rebuild.
- Port `4000` hanya di-bind ke `127.0.0.1:${PORT:-4000}:4000`, sehingga layanan wajib diakses melalui reverse proxy di host yang sama agar tidak terbuka langsung ke internet.
- Healthcheck Docker memanggil `http://127.0.0.1:4000/health` setiap `30s` (`timeout: 5s`, `retries: 3`, `start_period: 20s`); cek dengan `docker ps` (kolom `STATUS` menunjukkan `healthy`).

### Opsi 2 - Host Lokal (Node.js 20+)

```bash
npm install
cp .env.example .env
npm run dev   # auto-reload via node --watch
# atau
npm start     # mode production
```

### Daftar Skrip NPM

| Command | Fungsi |
| :--- | :--- |
| `npm start` | Menjalankan server (`node src/server.js`) |
| `npm run dev` | Menjalankan server development dengan `node --watch src/server.js` |
| `npm test` | Menjalankan seluruh unit & integration test (`vitest run`) |

### Berkas yang Hanya Ada di Server Production

Di VPS Oracle (`/opt/cuking-wa`) terdapat berkas operasional yang sengaja tidak dimasukkan ke repository karena berisi alamat atau secret server:

- `Caddyfile`: reverse proxy HTTPS `wa.bilikkucing.com` ke `127.0.0.1:4000`, dijalankan oleh container `caddy-wa`.
- `qr-url.sh` dan `qr-url-public.sh`: membuat tautan halaman QR untuk menautkan ulang akun WhatsApp. Tautan tersebut memuat secret, jadi jangan dibagikan atau ditempel di chat.

### Menautkan Akun WhatsApp (Scan QR)

Saat state berada pada `qr_ready`, tautkan akun WhatsApp melalui salah satu dari 3 cara berikut:
1. **Dashboard Admin (`cuking-fe`)**: buka menu integrasi WhatsApp di dashboard admin yang memanggil `GET /api/v1/whatsapp/status` dan `POST /api/v1/whatsapp/reset` di `cuking-be` untuk menampilkan `qr_data_url` atau mereset sesi.
2. **Browser (fallback langsung)**: buka `<WA_BASE_URL>/qr?secret=<WA_WEBHOOK_SECRET>` atau akses `/qr` dengan header `x-wa-webhook-secret`.
3. **Terminal logs**: scan QR ASCII dari output console atau `docker compose logs -f wa-service`.

Pada WhatsApp ponsel, buka **Perangkat Tertaut** > **Tautkan Perangkat** lalu pindai QR. Setelah pemindaian pertama, Baileys akan melakukan reconnect otomatis (`515 restartRequired`) lalu masuk ke state `ready`.

---

## 6. Konvensi API & Keamanan

### Skema Autentikasi

- **`GET /health`**: publik (tanpa autentikasi) untuk healthcheck Docker dan probe dari `cuking-be`.
- **`GET /status` & `GET /qr`**: wajib header `x-wa-webhook-secret: <WA_WEBHOOK_SECRET>`, atau query `?secret=<WA_WEBHOOK_SECRET>` sebagai fallback khusus browser.
- **`POST /session/reset`, `POST /webhook/events`, `POST /webhook/send`**: wajib header `x-wa-webhook-secret` (query string tidak diterima).
- Perbandingan secret memakai `crypto.timingSafeEqual` pada `Buffer` untuk mencegah timing attack.

### Keamanan HTTP, Shutdown, & Batasan

- Helmet aktif dengan CSP (`defaultSrc: ["'self'"]`, `imgSrc: ["'self'", 'data:']`, `styleSrc: ["'self'", "'unsafe-inline'"]`) agar gambar QR Base64 dapat dirender tanpa melonggarkan kebijakan script.
- Batas body JSON ditetapkan `256kb` (`express.json({ limit: '256kb' })`).
- Server menangani sinyal `SIGINT` dan `SIGTERM` untuk menutup HTTP server lalu memanggil `waManager.destroy()`.
- Batasan teknis: `@whiskeysockets/baileys` mengotomasi protokol WebSocket WhatsApp Web (bukan WhatsApp Business API resmi). Gunakan nomor khusus operasional admin/kafe dan pertahankan jeda `WA_SEND_DELAY_MS` untuk menekan risiko pemutusan sesi akibat pengiriman beruntun.

### Format Response Seragam

```json
{
  "success": true,
  "message": "Notifikasi WhatsApp berhasil dikirim.",
  "data": { "...": "..." }
}
```

### Kode Status HTTP

| Kode | Arti | Kondisi Umum |
| :---: | :--- | :--- |
| `200` | OK | Request valid dan pesan, status, reset sesi, atau halaman QR berhasil diproses |
| `400` | Bad Request | Field `event`/`message` kosong, nama `event` tidak dikenali, atau nomor `to` kosong/tidak valid |
| `401` | Unauthorized | Header `x-wa-webhook-secret` (atau query `secret` pada `/status` & `/qr`) hilang atau tidak cocok |
| `422` | Unprocessable Entity | Format nomor valid, tetapi `sock.onWhatsApp()` melaporkan nomor tidak terdaftar di WhatsApp |
| `503` | Service Unavailable | `WA_WEBHOOK_SECRET` belum dikonfigurasi di server, atau client WhatsApp belum berstatus `ready` |

---

## 7. Referensi Lengkap Endpoint API

### Daftar Endpoint

| Method | Endpoint | Akses | Parameter / Body | Deskripsi & Perilaku |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | - | Mengembalikan status proses Express (`success`, `service`, `wa_state`, `wa_ready`). |
| `GET` | `/status` | Secret (Header / `?secret=`) | - | Mengembalikan status client WA (`state`, `ready`, `has_qr`, `qr_data_url`, `qr_generated_at`, `connected_number`, `pending_queue_count`, `last_error`). `qr_data_url` berisi PNG Base64 hanya saat `!ready && qr`. |
| `GET` | `/qr` | Secret (Header / `?secret=`) | - | Mengembalikan halaman HTML berisi gambar QR code, status sudah terhubung, atau pesan menunggu QR. |
| `POST` | `/session/reset` | Secret (Header) | - | Logout socket aktif (jika `ready`), hapus `.baileys_auth/<WA_CLIENT_ID>`, reset state, dan jalankan `init()` ulang untuk menghasilkan QR baru. |
| `POST` | `/webhook/events` | Secret (Header) | `event`, opsional `event_id`, `to`, `data` | Memformat event menggunakan salah satu dari 6 template rotasi lalu mengirimkannya lewat antrean FIFO. |
| `POST` | `/webhook/send` | Secret (Header) | `message`, opsional `to` | Mengirim pesan teks bebas (di-trim) lewat antrean FIFO. |

### Daftar Event `POST /webhook/events`

| Nama Event | Pemicu di `cuking-be` | Field `data` yang Didukung |
| :--- | :--- | :--- |
| `feedback.negative` | Ulasan pelanggan bersentimen negatif | `customer_name`, `rating`, `sentiment_label`, `sentiment_confidence`, `comment` |
| `adoption.ticket_created` | Pengajuan tiket adopsi baru | `ticket_code`, `cat_name`, `cat_code`, `applicant_name`, `whatsapp_number`, `city_or_address`, `readiness_level`, `risk_level` (`Red Flag`, `Perlu Konfirmasi`, `Aman`), `proposed_interview_date`, `proposed_interview_time`, `red_flag_reasons` |
| `reservation.created` | Booking meja kafe baru | `reservation_code`, `customer_name`, `whatsapp_number`, `reservation_date`, `reservation_time`, `guest_count`, `table_area`, `special_requests` |

<details>
<summary>Contoh Response `GET /status` & `POST /session/reset`</summary>

```json
// GET /status (saat menunggu scan QR)
{
  "success": true,
  "data": {
    "state": "qr_ready",
    "ready": false,
    "has_qr": true,
    "qr_data_url": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg...",
    "qr_generated_at": "2026-12-19T02:00:00.000Z",
    "connected_number": null,
    "pending_queue_count": 0,
    "last_error": null
  }
}
```

```json
// POST /session/reset
{
  "success": true,
  "message": "Sesi WhatsApp berhasil direset. Tunggu beberapa detik hingga QR baru muncul.",
  "data": {
    "state": "initializing",
    "ready": false,
    "has_qr": false,
    "qr_generated_at": null,
    "connected_number": null
  }
}
```
</details>

<details>
<summary>Contoh Request & Response `POST /webhook/events` (`adoption.ticket_created`)</summary>

```json
// Request Body (Header: x-wa-webhook-secret: <WA_WEBHOOK_SECRET>)
{
  "event_id": "evt-20261213-001",
  "event": "adoption.ticket_created",
  "to": "081234567890",
  "data": {
    "ticket_code": "ADP-2026-ABCDEF12",
    "cat_name": "Mochi",
    "cat_code": "BK001",
    "applicant_name": "Budi Santoso",
    "whatsapp_number": "081234567890",
    "city_or_address": "Bandung",
    "readiness_level": "Sangat siap",
    "risk_level": "Red Flag",
    "proposed_interview_date": "2026-12-20",
    "proposed_interview_time": "14:00 WIB",
    "red_flag_reasons": [
      "Belum memiliki penghasilan tetap"
    ]
  }
}
```

```json
// Response 200 OK
{
  "success": true,
  "message": "Notifikasi WhatsApp berhasil dikirim.",
  "data": {
    "event_id": "evt-20261213-001",
    "event": "adoption.ticket_created",
    "message_id": "3EB0A1B2C3D4...",
    "to": "6281234567890@s.whatsapp.net"
  }
}
```
</details>

<details>
<summary>Contoh Uji Cepat `POST /webhook/send` via `curl`</summary>

```bash
curl -X POST http://127.0.0.1:4000/webhook/send \
  -H "Content-Type: application/json" \
  -H "x-wa-webhook-secret: <WA_WEBHOOK_SECRET>" \
  -d '{"to":"081234567890","message":"Tes koneksi WA-Service Bilik Kucing"}'
```
</details>

---

## 8. Kontrak Integrasi dengan `cuking-be` & `cuking-fe`

Konfigurasi environment wajib pada repository `cuking-be`:

```env
WA_WEBHOOK_URL=https://wa.bilikkucing.com/webhook/events
WA_WEBHOOK_SECRET=<sama_dengan_WA_WEBHOOK_SECRET_di_cuking-wa>
WA_WEBHOOK_TIMEOUT_MS=8000
```

Di `cuking-be` (`src/utils/waWebhook.js`), base URL dihitung otomatis dengan menghapus suffix `/webhook` dari `WA_WEBHOOK_URL`. Pemetaan endpoint antara `cuking-be` dan `cuking-wa`:

| Endpoint / Aksi di `cuking-be` | Akses di `cuking-be` | Target di `cuking-wa` | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/health` | Public | `GET /health` | Probe kesehatan layanan WA (`connected` / `degraded` / `disconnected` / `unconfigured`). |
| `GET /api/v1/whatsapp/status` | **Admin Only** | `GET /status` | Dipolling `cuking-fe` untuk menampilkan status sesi dan `qr_data_url`. |
| `POST /api/v1/whatsapp/reset` | **Admin Only** | `POST /session/reset` | Tombol putuskan/ganti nomor atau reset sesi dari Dashboard Admin. |
| `POST /api/v1/whatsapp/test` | **Admin Only** | `POST /webhook/send` | Kirim pesan tes dari Dashboard Admin (default tujuan `site_settings.whatsapp_number`). |
| Outbound alert (queue BullMQ) | Internal BE | `POST /webhook/events` | Dispatch `feedback.negative`, `adoption.ticket_created` (default `adoption_whatsapp_number` lalu `whatsapp_number`), dan `reservation.created`. |

---

## 9. Pengujian (Testing)

Seluruh unit dan integration test berada di `tests/webhook.test.js` dan berjalan terisolasi tanpa koneksi WhatsApp aktif karena `createApp()` menerima mock `waManager` dan `WhatsAppClientManager` mendukung mock socket.

```bash
npm test
```

Cakupan saat ini (**1 test suite / 14 tests**):
- Normalisasi nomor lokal (`08xx`, `+62`, `@c.us` ke `@s.whatsapp.net`, `@g.us`) dan penolakan nomor tidak valid
- Pemformatan 3 event (`feedback.negative`, `adoption.ticket_created`, `reservation.created`) di semua 6 variasi template unik per event serta penolakan event tidak dikenal
- Rotasi template acak yang tidak mengulang template identik dua kali berturut-turut
- Penolakan `401` saat secret webhook hilang atau salah pada `/webhook/events` dan `/session/reset`
- Pengiriman event valid menggunakan fallback `WA_DEFAULT_ADMIN_NUMBER`
- Routing event `adoption.*` ke `WA_DEFAULT_ADOPTION_NUMBER` dan override field `to`
- Pembelokan seluruh pesan keluar ke `WA_DEBUG_OVERRIDE_TO` saat mode debug aktif
- Rendering halaman HTML `/qr` dengan payload QR base64 PNG
- Penyertaan `qr_data_url` di `GET /status` hanya saat status menunggu scan QR (`null` saat `ready`)
- Proteksi secret dan pemanggilan `waManager.resetSession()` pada `POST /session/reset`
- Respons `503` ketika client WhatsApp belum berstatus `ready`
- Antrean pengiriman serial FIFO pada `WhatsAppClientManager` (tetap berurutan dan tidak macet saat satu pengiriman gagal)
- Penolakan `422` ketika `sock.onWhatsApp()` melaporkan nomor tujuan tidak terdaftar
- Alur `WhatsAppClientManager.resetSession()`: logout socket lama, hapus folder auth, reset state, dan panggil `init()` ulang

---

## 10. Troubleshooting

| Gejala / Pesan Error | Penyebab | Solusi |
| :--- | :--- | :--- |
| `503 WA_WEBHOOK_SECRET belum dikonfigurasi di server.` | Variabel `WA_WEBHOOK_SECRET` kosong di `.env` | Isi `WA_WEBHOOK_SECRET` minimal 32 karakter lalu restart service |
| `401 Invalid or missing webhook secret.` | Nilai `x-wa-webhook-secret` tidak sama dengan `.env` | Samakan `WA_WEBHOOK_SECRET` di `cuking-wa` dan `cuking-be` |
| `503 WhatsApp client belum siap (state: qr_ready / initializing / disconnected)` | QR belum di-scan atau koneksi WebSocket sedang menyambung ulang | Cek `GET /status` (atau panel WA di Dashboard Admin), lalu scan QR |
| `state: auth_failure` setelah logout dari ponsel | Perangkat tertaut dihapus dari WhatsApp utama (`DisconnectReason.loggedOut`) | Klik reset sesi di Dashboard Admin (`POST /session/reset`), atau hapus `.baileys_auth/<WA_CLIENT_ID>` lalu restart & scan QR ulang |
| `422 Nomor ... tidak terdaftar di WhatsApp` | Nomor tujuan tidak aktif di WhatsApp | Periksa nomor pada payload `to`, `site_settings`, `WA_DEFAULT_ADMIN_NUMBER`, atau `WA_DEFAULT_ADOPTION_NUMBER` |
