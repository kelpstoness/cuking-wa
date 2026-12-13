# Bilik Kucing — WA Webhook Service

Layanan Express.js terpisah berbasis `whatsapp-web.js` untuk mengirim notifikasi WhatsApp otomatis ke Admin Bilik Kucing saat terjadi event penting di Backend (`BE`):

- `feedback.negative`: Ulasan pelanggan bersentimen negatif.
- `adoption.ticket_created`: Pengajuan tiket adopsi baru (termasuk badge `risk_level` & daftar Red Flag).
- `reservation.created`: Booking meja kafe baru.

## Prasyarat

- Node.js 20+ (lokal) atau Docker + Docker Compose (server terpisah)
- Nomor WhatsApp khusus notifikasi/admin untuk scan QR `LocalAuth`

## Menjalankan di Server Terpisah (Docker)

1. Salin `.env.example` menjadi `.env`:
   ```bash
   cp .env.example .env
   ```
2. Isi `WA_WEBHOOK_SECRET` (samakan dengan `WA_WEBHOOK_SECRET` di repo `BE`) dan opsional `WA_DEFAULT_ADMIN_NUMBER` (format `628...`).
3. Jalankan container:
   ```bash
   docker compose up -d --build
   ```
4. Scan QR WhatsApp lewat salah satu cara berikut:
   - Terminal logs: `docker compose logs -f wa-service`
   - Browser: buka `http://<SERVER_IP>:4000/qr?secret=<WA_WEBHOOK_SECRET>` (atau kirim header `x-wa-webhook-secret`).
5. Hubungkan `BE` dengan mengatur env di `BE`:
   ```env
   WA_WEBHOOK_URL=https://wa-bot.domainkamu.com/webhook/events
   WA_WEBHOOK_SECRET=<sama_dengan_WA_WEBHOOK_SECRET>
   WA_WEBHOOK_TIMEOUT_MS=8000
   ```

## Endpoint

| Method | Path | Auth | Keterangan |
| --- | --- | --- | --- |
| `GET` | `/health` | Publik | Cek service hidup |
| `GET` | `/status` | `x-wa-webhook-secret` / `?secret=` | Status koneksi WA (`initializing`, `qr_ready`, `authenticated`, `ready`, `disconnected`) |
| `GET` | `/qr` | `x-wa-webhook-secret` / `?secret=` | Halaman HTML QR code untuk scan dari browser |
| `POST` | `/webhook/events` | `x-wa-webhook-secret` | Menerima event terstruktur dari `BE` |
| `POST` | `/webhook/send` | `x-wa-webhook-secret` | Kirim pesan teks kustom (`{ to, message }`) |

## Test

```bash
npm test
```
