import pkg from 'whatsapp-web.js';
import qrcodeTerminal from 'qrcode-terminal';
import { normalizeWhatsAppId } from './formatters.js';

const { Client, LocalAuth } = pkg;

export class WhatsAppClientManager {
  constructor(options = {}) {
    this.sessionDir = options.sessionDir || process.env.WA_SESSION_DIR || './.wwebjs_auth';
    this.clientId = options.clientId || process.env.WA_CLIENT_ID || 'bilik-kucing-admin';
    this.executablePath =
      options.executablePath || process.env.PUPPETEER_EXECUTABLE_PATH || undefined;

    this.state = 'idle';
    this.lastQr = null;
    this.lastQrAt = null;
    this.lastError = null;
    this.connectedNumber = null;
    this.client = null;

    const envDelay = Number(process.env.WA_SEND_DELAY_MS);
    this.sendDelayMs =
      options.sendDelayMs ?? (Number.isFinite(envDelay) && envDelay >= 0 ? envDelay : 1500);
    this.sendChain = Promise.resolve();
    this.pendingQueueCount = 0;
  }

  init() {
    if (this.client) return;

    this.state = 'initializing';
    const puppeteerConfig = {
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    };
    if (this.executablePath) {
      puppeteerConfig.executablePath = this.executablePath;
    }

    this.client = new Client({
      authStrategy: new LocalAuth({
        clientId: this.clientId,
        dataPath: this.sessionDir,
      }),
      puppeteer: puppeteerConfig,
    });

    this.client.on('qr', (qr) => {
      this.state = 'qr_ready';
      this.lastQr = qr;
      this.lastQrAt = new Date().toISOString();
      this.lastError = null;
      console.log('[WA] QR code siap. Scan via WhatsApp Linked Devices atau buka GET /qr');
      qrcodeTerminal.generate(qr, { small: true });
    });

    this.client.on('authenticated', () => {
      this.state = 'authenticated';
      this.lastQr = null;
      this.lastError = null;
      console.log('[WA] Autentikasi berhasil.');
    });

    this.client.on('auth_failure', (msg) => {
      this.state = 'auth_failure';
      this.lastError = msg || 'Auth failure';
      console.error('[WA] Autentikasi gagal:', this.lastError);
    });

    this.client.on('ready', () => {
      this.state = 'ready';
      this.lastQr = null;
      this.lastError = null;
      this.connectedNumber = this.client.info?.wid?.user || null;
      console.log(`[WA] Client siap digunakan (${this.connectedNumber || 'unknown'}).`);
    });

    this.client.on('disconnected', (reason) => {
      this.state = 'disconnected';
      this.connectedNumber = null;
      this.lastError = reason ? String(reason) : 'Disconnected';
      console.warn('[WA] Koneksi terputus:', this.lastError);
    });

    this.client.initialize().catch((err) => {
      this.state = 'error';
      this.lastError = err?.message || 'Failed to initialize WhatsApp client';
      console.error('[WA] Gagal inisialisasi client:', this.lastError);
    });
  }

  getStatus() {
    return {
      state: this.state,
      ready: this.state === 'ready',
      has_qr: Boolean(this.lastQr),
      qr: this.lastQr,
      qr_generated_at: this.lastQrAt,
      connected_number: this.connectedNumber,
      pending_queue_count: this.pendingQueueCount,
      last_error: this.lastError,
    };
  }

  async sendMessage(targetNumber, text) {
    if (this.state !== 'ready' || !this.client) {
      const err = new Error(`WhatsApp client belum siap (state: ${this.state})`);
      err.statusCode = 503;
      throw err;
    }

    const fallbackJid = normalizeWhatsAppId(targetNumber);
    if (!fallbackJid) {
      const err = new Error('Nomor tujuan WhatsApp tidak valid atau kosong');
      err.statusCode = 400;
      throw err;
    }

    this.pendingQueueCount += 1;

    const runTask = async () => {
      try {
        if (this.state !== 'ready' || !this.client) {
          const err = new Error(`WhatsApp client belum siap (state: ${this.state})`);
          err.statusCode = 503;
          throw err;
        }

        // Resolve registered WhatsApp ID so numbers without exact 9/0-prefix match deliver reliably
        const digits = fallbackJid.replace(/@c\.us$|@g\.us$/, '');
        let targetJid = fallbackJid;
        if (!fallbackJid.endsWith('@g.us') && typeof this.client.getNumberId === 'function') {
          const numberId = await this.client.getNumberId(digits);
          if (!numberId) {
            const err = new Error(`Nomor ${digits} tidak terdaftar di WhatsApp`);
            err.statusCode = 422;
            throw err;
          }
          targetJid = numberId._serialized;
        }

        const result = await this.client.sendMessage(targetJid, text);
        return {
          message_id: result?.id?._serialized || null,
          to: targetJid,
        };
      } finally {
        this.pendingQueueCount = Math.max(0, this.pendingQueueCount - 1);
      }
    };

    const taskPromise = this.sendChain.then(runTask);
    this.sendChain = taskPromise
      .catch(() => {})
      .then(() =>
        this.sendDelayMs > 0
          ? new Promise((resolve) => setTimeout(resolve, this.sendDelayMs))
          : undefined
      );

    return taskPromise;
  }

  async destroy() {
    if (!this.client) return;
    await this.client.destroy();
    this.client = null;
    this.state = 'disconnected';
  }
}
