import 'dotenv/config';
import { createApp } from './app.js';
import { WhatsAppClientManager } from './waClient.js';

const PORT = Number(process.env.PORT) || 4000;
const WEBHOOK_SECRET = process.env.WA_WEBHOOK_SECRET || '';
const DEFAULT_ADMIN_NUMBER = process.env.WA_DEFAULT_ADMIN_NUMBER || '';
const DEFAULT_ADOPTION_NUMBER = process.env.WA_DEFAULT_ADOPTION_NUMBER || '';

if (!WEBHOOK_SECRET) {
  console.warn('[WA] Peringatan: WA_WEBHOOK_SECRET belum diatur; endpoint webhook akan mengembalikan 503.');
}

const waManager = new WhatsAppClientManager();
const app = createApp({
  waManager,
  webhookSecret: WEBHOOK_SECRET,
  defaultAdminNumber: DEFAULT_ADMIN_NUMBER,
  defaultAdoptionNumber: DEFAULT_ADOPTION_NUMBER,
});

const server = app.listen(PORT, () => {
  console.log(`[WA] Webhook service berjalan di port ${PORT}`);
  waManager.init();
});

async function shutdown(signal) {
  console.log(`[WA] Menerima ${signal}, menutup server...`);
  server.close(async () => {
    await waManager.destroy();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
