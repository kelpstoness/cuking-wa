# Bilik Kucing - WA Webhook Service

Layanan webhook standalone berbasis Express.js dan `@whiskeysockets/baileys` untuk mengirim notifikasi WhatsApp otomatis ke Admin Bilik Kucing saat terjadi event penting di Backend (`BE`). Service ini dijalankan terpisah dari aplikasi utama melalui koneksi WebSocket Baileys tanpa browser Chromium, agar sesi WhatsApp tetap persisten serta pengiriman pesan terjadwal tidak mengganggu performa `BE`.

## Arsitektur dan Alur Kerja

```mermaid
flowchart LR
    BE["Backend Bilik Kucing (BE)"] -->|"POST /webhook/events\nHeader: x-wa-webhook-secret"| API["Express Webhook API\n(src/app.js)"]
    API -->|"formatWebhookEvent()"| FMT["Event Formatter\n(src/formatters.js)"]
    FMT -->|"Teks + antrean serial"| WA["WhatsAppClientManager\n(src/waClient.js)"]
    WA -->|"Baileys WebSocket + MultiFileAuth"| WAPP["WhatsApp Admin Bilik Kucing"]
    ADMIN["Admin Bilik Kucing"] -->|"GET /qr?secret=..."| API
```

Pemisahan repo ini bertujuan menjaga dua hal:
1. Sesi WhatsApp (`useMultiFileAuthState` di `.baileys_auth`) tidak ikut ter-reset saat `BE` di-deploy ulang.
2. Antrean serial pengiriman pesan (`WA_SEND_DELAY_MS`) dan koneksi WebSocket berjalan independen di proses tersendiri.

## Fitur Utama dan Event yang Didukung

### 1. Event Terstruktur (`POST /webhook/events`)

Service memformat payload JSON dari `BE` menjadi pesan WhatsApp melalui `formatWebhookEvent()` di `src/formatters.js`. Setiap tipe event memiliki 6 variasi template pesan yang dirotasi secara acak tanpa mengulang template yang sama secara berurutan agar pesan tidak terlihat identik di WhatsApp.

| Nama Event | Pemicu di BE | Field Data yang Didukung |
| --- | --- | --- |
| `feedback.negative` | Ulasan pelanggan bersentimen negatif | `customer_name`, `rating`, `sentiment_label`, `sentiment_confidence`, `comment` |
| `adoption.ticket_created` | Pengajuan tiket adopsi baru | `ticket_code`, `cat_name`, `cat_code`, `applicant_name`, `whatsapp_number`, `city_or_address`, `readiness_level`, `risk_level` (`Red Flag`, `Perlu Konfirmasi`, `Aman`), `proposed_interview_date`, `proposed_interview_time`, `red_flag_reasons` |
| `reservation.created` | Booking meja kafe baru | `reservation_code`, `customer_name`, `whatsapp_number`, `reservation_date`, `reservation_time`, `guest_count`, `table_area`, `special_requests` |

### 2. Pengiriman Pesan Kustom (`POST /webhook/send`)

Mendukung pengiriman pesan teks bebas (`{ to, message }`) untuk kebutuhan notifikasi ad-hoc atau uji koneksi dari `BE`.

### 3. Routing Tujuan, Antrean Serial, dan Normalisasi Nomor

- Event `adoption.*` memakai fallback `WA_DEFAULT_ADOPTION_NUMBER` terlebih dahulu sebelum `WA_DEFAULT_ADMIN_NUMBER` jika payload tidak mengirim field `to`. Jika `WA_DEBUG_OVERRIDE_TO` diisi, seluruh pesan keluar dibelokkan ke nomor tersebut.
- Pengiriman pesan diproses secara berurutan (FIFO serial queue) dengan jeda `WA_SEND_DELAY_MS` agar pengiriman bersamaan tidak bertabrakan.
- Fungsi `normalizeWhatsAppId()` menerima nomor tujuan dalam format `08xx`, `8xx`, `+62...`, `62...`, `@c.us` (dikonversi ke `@s.whatsapp.net`), maupun JID `@s.whatsapp.net` / `@g.us` (panjang 9-16 digit). Sebelum mengirim ke nomor personal, `WhatsAppClientManager` memanggil `sock.onWhatsApp()` untuk memastikan nomor terdaftar di WhatsApp.

## Tech Stack

- Runtime: Node.js 20+ (ES Modules)
- HTTP Server & Keamanan: Express `^4.21.2`, Helmet `^8.0.0`, `dotenv ^16.4.7`
- WhatsApp & QR: `@whiskeysockets/baileys ^7.2.1`, `pino ^9.6.0`, `qrcode ^1.5.4`, `qrcode-terminal ^0.12.0`
- Pengujian: Vitest `^3.0.7`, Supertest `^7.0.0`
- Containerization: Docker (`node:20-bookworm-slim`) dan Docker Compose

## Struktur Direktori

```text
WA-Service/
├── src/
│   ├── server.js          # Entry point HTTP server & graceful shutdown (SIGINT/SIGTERM)
│   ├── app.js             # Konfigurasi Express, Helmet CSP, validasi secret, routing & fallback tujuan
│   ├── waClient.js        # Lifecycle Baileys (useMultiFileAuthState, QR, reconnect, serial queue)
│   └── formatters.js      # Normalisasi JID Baileys & formatter template 3 event Bilik Kucing
├── tests/
│   └── webhook.test.js    # Unit & integration test formatter, endpoint, & serial queue (mock socket)
├── .env.example           # Template konfigurasi environment
├── Dockerfile             # Image Node 20 ringan tanpa Chromium
├── docker-compose.yml     # Konfigurasi container & named volume (.baileys_auth)
└── package.json
```

## Konfigurasi Environment (`.env`)

Salin `.env.example` menjadi `.env`, lalu sesuaikan variabel berikut:

| Variabel | Wajib | Default / Contoh | Keterangan |
| --- | --- | --- | --- |
| `PORT` | Tidak | `4000` | Port HTTP tempat Express berjalan |
| `NODE_ENV` | Tidak | `production` | Mode environment Node.js |
| `WA_WEBHOOK_SECRET` | Ya | *(string acak min. 32 karakter)* | Secret autentikasi webhook, harus sama persis dengan `WA_WEBHOOK_SECRET` di `BE` |
| `WA_DEFAULT_ADMIN_NUMBER` | Tidak | `6281234567890` | Nomor WA fallback kafe/reservasi jika payload `BE` tidak mengirim `to` |
| `WA_DEFAULT_ADOPTION_NUMBER` | Tidak | *(kosong)* | Nomor WA fallback khusus event `adoption.*`; kosongkan untuk memakai `WA_DEFAULT_ADMIN_NUMBER` |
| `WA_DEBUG_OVERRIDE_TO` | Tidak | *(kosong/comment di produksi)* | Jika diisi, seluruh pesan keluar dipaksa masuk ke nomor ini untuk uji lokal |
| `WA_SESSION_DIR` | Tidak | `./.baileys_auth` | Direktori penyimpanan kredensial `useMultiFileAuthState` |
| `WA_CLIENT_ID` | Tidak | `bilik-kucing-admin` | Subfolder ID sesi client di dalam `WA_SESSION_DIR` |
| `WA_SEND_DELAY_MS` | Tidak | `1500` | Jeda antar pengiriman pesan berurutan dalam milidetik |

Generate `WA_WEBHOOK_SECRET` acak 64 karakter hex:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## Cara Menjalankan

### A. Menjalankan Secara Lokal (Node.js 20+)

1. Install dependensi:
   ```bash
   npm install
   ```
2. Salin `.env.example` menjadi `.env` dan isi `WA_WEBHOOK_SECRET`:
   ```bash
   cp .env.example .env
   ```
3. Jalankan service:
   ```bash
   # Mode development (auto-reload saat file berubah)
   npm run dev

   # Mode production
   npm start
   ```

### B. Menjalankan dengan Docker Compose (Server Terpisah)

1. Pastikan file `.env` sudah disiapkan.
2. Build dan jalankan container di background:
   ```bash
   docker compose up -d --build
   ```
3. Pantau log container:
   ```bash
   docker compose logs -f wa-service
   ```
   Data kredensial Baileys disimpan ke named volume `wa_auth_data` (`/app/.baileys_auth`) agar sesi tetap aktif saat container restart.

   Port `4000` hanya terikat ke `127.0.0.1`, jadi layanan ini harus diakses lewat reverse proxy di host yang sama. Container punya healthcheck ke `/health`; cek dengan `docker ps` (kolom STATUS menunjukkan `healthy`).

### Berkas yang hanya ada di server production

Di VPS Oracle (`/opt/cuking-wa`) ada berkas yang sengaja tidak masuk repo karena berisi alamat atau secret khusus server:

- `Caddyfile`: reverse proxy HTTPS `wa.bilikkucing.com` ke `127.0.0.1:4000`, dijalankan container `caddy-wa`.
- `qr-url.sh` dan `qr-url-public.sh`: membuat tautan halaman QR untuk menautkan ulang akun WhatsApp. Tautan itu memuat secret, jadi jangan dibagikan atau ditempel di chat.

### C. Tautkan Akun WhatsApp (Scan QR)

Saat pertama kali dijalankan dengan state `qr_ready`, lakukan scan QR melalui salah satu cara berikut:
- Terminal logs: scan QR ASCII yang tercetak di output console / `docker compose logs -f wa-service`.
- Browser: buka `http://<SERVER_IP>:4000/qr?secret=<WA_WEBHOOK_SECRET>` (atau akses `/qr` dengan header `x-wa-webhook-secret`).
- Di aplikasi WhatsApp ponsel: buka **Perangkat Tertaut** > **Tautkan Perangkat**, lalu arahkan kamera ke QR. Setelah scan pertama, Baileys akan melakukan reconnect otomatis (`515 restartRequired`) lalu masuk ke state `ready`.

## Integrasi dengan Backend (`BE`)

Atur variabel environment berikut pada repo Backend (`BE`) agar terhubung ke service ini:

```env
WA_WEBHOOK_URL=https://wa-bot.domainkamu.com/webhook/events
WA_WEBHOOK_SECRET=<sama_dengan_WA_WEBHOOK_SECRET_di_WA-Service>
WA_WEBHOOK_TIMEOUT_MS=8000
```

## Referensi API

### Ringkasan Endpoint

| Method | Path | Autentikasi | Keterangan |
| --- | --- | --- | --- |
| `GET` | `/health` | Publik | Cek service aktif beserta `wa_state` dan `wa_ready` |
| `GET` | `/status` | Header `x-wa-webhook-secret` atau `?secret=` | Detail status client WA (`state`, `ready`, `has_qr`, `qr_generated_at`, `connected_number`, `pending_queue_count`, `last_error`) |
| `GET` | `/qr` | Header `x-wa-webhook-secret` atau `?secret=` | Halaman HTML berisi QR code (atau status sudah terhubung) |
| `POST` | `/webhook/events` | Header `x-wa-webhook-secret` | Mengirim notifikasi terformat berdasarkan event dari `BE` |
| `POST` | `/webhook/send` | Header `x-wa-webhook-secret` | Mengirim pesan teks kustom (`to`, `message`) |

### Contoh Request `POST /webhook/events`

Header wajib:
```http
Content-Type: application/json
x-wa-webhook-secret: <WA_WEBHOOK_SECRET>
```

Contoh payload event `adoption.ticket_created`:
```json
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

Contoh respons sukses (`200 OK`):
```json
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

Contoh uji cepat via `curl` ke `/webhook/send`:
```bash
curl -X POST http://localhost:4000/webhook/send \
  -H "Content-Type: application/json" \
  -H "x-wa-webhook-secret: <WA_WEBHOOK_SECRET>" \
  -d '{"to":"081234567890","message":"Tes koneksi WA-Service Bilik Kucing"}'
```

### Kode Status HTTP

| Status | Kondisi |
| --- | --- |
| `200` | Request valid dan pesan / halaman QR / status berhasil diproses |
| `400` | Field `event` atau `message` kosong, nama `event` tidak dikenali, atau nomor `to` tidak valid / kosong |
| `401` | Header `x-wa-webhook-secret` (atau query `secret`) tidak ada atau tidak cocok |
| `422` | Nomor tujuan valid secara format, tetapi tidak terdaftar di WhatsApp (`onWhatsApp`) |
| `503` | `WA_WEBHOOK_SECRET` belum dikonfigurasi di server, atau client WhatsApp belum berstatus `ready` |

## Pengujian (Testing)

Pengujian otomatis ditulis menggunakan Vitest dan Supertest di `tests/webhook.test.js`. Karena `createApp()` menerima `waManager` melalui dependency injection dan `WhatsAppClientManager` mendukung mock socket, seluruh test berjalan cepat tanpa koneksi WhatsApp aktif.

```bash
npm test
```

Cakupan test saat ini (11 test cases):
- Normalisasi nomor lokal (`08xx`, `+62`, `@c.us` ke `@s.whatsapp.net`, dan `@g.us`) serta penolakan nomor tidak valid
- Pemformatan seluruh 3 event (`feedback.negative`, `adoption.ticket_created`, `reservation.created`) di semua 6 variasi template per event, rotasi anti-duplikat berurutan, dan penolakan event tidak dikenal
- Penolakan `401` saat secret webhook kosong atau salah
- Pengiriman event valid menggunakan `WA_DEFAULT_ADMIN_NUMBER` fallback
- Routing `adoption.*` ke `WA_DEFAULT_ADOPTION_NUMBER` dan override field `to`
- Pembelokan seluruh pesan keluar ke `WA_DEBUG_OVERRIDE_TO` saat mode debug aktif
- Rendering halaman HTML `/qr` dengan QR payload dalam format base64 PNG
- Respons `503` ketika client WhatsApp belum berstatus `ready`
- Antrean pengiriman serial FIFO pada `WhatsAppClientManager` agar pesan paralel tetap berurutan dan tidak macet saat satu pengiriman gagal
- Penolakan `422` ketika `sock.onWhatsApp` melaporkan nomor tujuan tidak terdaftar

## Keamanan, Operasional, dan Batasan

- Validasi secret menggunakan `crypto.timingSafeEqual` untuk mencegah timing attack, dengan batas payload JSON `256kb` dan header keamanan dari `helmet` (termasuk CSP untuk halaman QR).
- Shutdown server menangani sinyal `SIGINT` dan `SIGTERM` untuk menutup HTTP server serta memanggil `waManager.destroy()` secara bersih.
- Batasan teknis: `@whiskeysockets/baileys` menggunakan protokol WebSocket WhatsApp Web (bukan WhatsApp Business API resmi). Disarankan memakai nomor WhatsApp khusus operasional kafe atau notifikasi admin dan menjaga `WA_SEND_DELAY_MS` tetap aktif untuk mengurangi risiko pemutusan sesi akibat pengiriman beruntun.

## Troubleshooting

| Gejala / Pesan Error | Penyebab | Solusi |
| --- | --- | --- |
| `503 WA_WEBHOOK_SECRET belum dikonfigurasi di server.` | Variabel `WA_WEBHOOK_SECRET` kosong di `.env` | Isi `WA_WEBHOOK_SECRET` minimal 32 karakter lalu restart service |
| `401 Invalid or missing webhook secret.` | Nilai `x-wa-webhook-secret` tidak sama dengan `.env` | Samakan `WA_WEBHOOK_SECRET` di `WA-Service` dan `BE` |
| `503 WhatsApp client belum siap (state: qr_ready / initializing / disconnected)` | QR belum di-scan atau koneksi WebSocket sedang menyambung ulang | Cek `GET /status`, lalu scan QR lewat `GET /qr` atau log terminal |
| `state: auth_failure` setelah logout dari ponsel | Perangkat tertaut dihapus dari WhatsApp utama (`DisconnectReason.loggedOut`) | Hapus folder sesi di `.baileys_auth/<WA_CLIENT_ID>` lalu restart dan scan QR ulang |
| `422 Nomor ... tidak terdaftar di WhatsApp` | Nomor tujuan tidak aktif di WhatsApp | Periksa nomor pada payload `to`, `WA_DEFAULT_ADMIN_NUMBER`, atau `WA_DEFAULT_ADOPTION_NUMBER` |
