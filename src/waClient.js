import fs from 'node:fs/promises';
import path from 'node:path';
import {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeWASocket,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcodeTerminal from 'qrcode-terminal';
import { normalizeWhatsAppId } from './formatters.js';

export class WhatsAppClientManager {
  constructor(options = {}) {
    this.sessionDir = options.sessionDir || process.env.WA_SESSION_DIR || './.baileys_auth';
    this.clientId = options.clientId || process.env.WA_CLIENT_ID || 'bilik-kucing-admin';

    this.state = 'idle';
    this.lastQr = null;
    this.lastQrAt = null;
    this.lastError = null;
    this.connectedNumber = null;
    this.sock = null;
    this.isDestroyed = false;
    this.reconnectTimer = null;
    this.resettingPromise = null;

    const envDelay = Number(process.env.WA_SEND_DELAY_MS);
    this.sendDelayMs =
      options.sendDelayMs ?? (Number.isFinite(envDelay) && envDelay >= 0 ? envDelay : 1500);
    this.sendChain = Promise.resolve();
    this.pendingQueueCount = 0;
  }

  async init() {
    if (this.sock || this.state === 'initializing') return;

    this.isDestroyed = false;
    this.state = 'initializing';

    try {
      const authPath = path.join(this.sessionDir, this.clientId);
      const { state, saveCreds } = await useMultiFileAuthState(authPath);
      const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

      if (this.isDestroyed) return;

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: Browsers.ubuntu('Chrome'),
        syncFullHistory: false,
      });

      this.sock = sock;
      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', (update) => {
        if (this.sock !== sock) return;

        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.state = 'qr_ready';
          this.lastQr = qr;
          this.lastQrAt = new Date().toISOString();
          this.lastError = null;
          console.log('[WA] QR code siap. Scan via WhatsApp Linked Devices atau buka GET /qr');
          qrcodeTerminal.generate(qr, { small: true });
        }

        if (connection === 'open') {
          this.state = 'ready';
          this.lastQr = null;
          this.lastError = null;
          this.connectedNumber = sock.user?.id?.split('@')[0]?.split(':')[0] || null;
          console.log(`[WA] Client siap digunakan (${this.connectedNumber || 'unknown'}).`);
          return;
        }

        if (connection === 'close') {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const errorMessage = lastDisconnect?.error?.message || 'Disconnected';
          this.sock = null;
          this.connectedNumber = null;

          if (this.isDestroyed) {
            this.state = 'disconnected';
            return;
          }

          if (statusCode === DisconnectReason.loggedOut) {
            this.state = 'auth_failure';
            this.lastQr = null;
            this.lastError = 'Sesi logout dari perangkat utama; hapus folder auth dan scan QR ulang.';
            console.error('[WA] Sesi logout:', this.lastError);
            return;
          }

          this.state = 'disconnected';
          this.lastError = errorMessage;
          console.warn(`[WA] Koneksi terputus (${statusCode ?? 'unknown'}): ${errorMessage}. Menyambung ulang...`);

          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            if (!this.isDestroyed) {
              this.init();
            }
          }, 2000);
        }
      });
    } catch (err) {
      this.sock = null;
      this.state = 'error';
      this.lastError = err?.message || 'Failed to initialize WhatsApp socket';
      console.error('[WA] Gagal inisialisasi client:', this.lastError);
    }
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
    if (this.state !== 'ready' || !this.sock) {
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
        if (this.state !== 'ready' || !this.sock) {
          const err = new Error(`WhatsApp client belum siap (state: ${this.state})`);
          err.statusCode = 503;
          throw err;
        }

        const digits = fallbackJid.replace(/@s\.whatsapp\.net$|@g\.us$/, '');
        let targetJid = fallbackJid;

        if (!fallbackJid.endsWith('@g.us') && typeof this.sock.onWhatsApp === 'function') {
          const results = await this.sock.onWhatsApp(digits);
          const match = Array.isArray(results) ? results[0] : undefined;
          if (!match?.exists) {
            const err = new Error(`Nomor ${digits} tidak terdaftar di WhatsApp`);
            err.statusCode = 422;
            throw err;
          }
          targetJid = match.jid;
        }

        const result = await this.sock.sendMessage(targetJid, { text });
        return {
          message_id: result?.key?.id || null,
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

  async resetSession() {
    if (this.resettingPromise) {
      return this.resettingPromise;
    }

    const doReset = async () => {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;

      const oldSock = this.sock;
      const wasReady = this.state === 'ready';
      // Clear active socket reference first so stale close events are ignored.
      this.sock = null;

      if (oldSock) {
        if (wasReady && typeof oldSock.logout === 'function') {
          await oldSock.logout().catch(() => {});
        }
        if (typeof oldSock.end === 'function') {
          await oldSock.end(undefined);
        }
      }

      this.connectedNumber = null;
      this.lastQr = null;
      this.lastQrAt = null;
      this.lastError = null;
      this.state = 'idle';
      this.isDestroyed = false;

      const authPath = path.join(this.sessionDir, this.clientId);
      await fs.rm(authPath, { recursive: true, force: true });

      await this.init();
      return this.getStatus();
    };

    this.resettingPromise = doReset().finally(() => {
      this.resettingPromise = null;
    });

    return this.resettingPromise;
  }

  async destroy() {
    this.isDestroyed = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;

    if (this.sock) {
      if (typeof this.sock.end === 'function') {
        await this.sock.end(undefined);
      } else if (typeof this.sock.destroy === 'function') {
        await this.sock.destroy();
      }
      this.sock = null;
    }

    this.connectedNumber = null;
    this.state = 'disconnected';
  }
}
