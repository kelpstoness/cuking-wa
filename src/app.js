import crypto from 'node:crypto';
import express from 'express';
import helmet from 'helmet';
import QRCode from 'qrcode';
import { formatWebhookEvent } from './formatters.js';

function isValidSecret(provided, expected) {
  if (!expected || !provided || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Builds the Express application with injected WhatsApp manager so it can be unit-tested without a live socket.
 */
export function createApp({
  waManager,
  webhookSecret = '',
  defaultAdminNumber = '',
  defaultAdoptionNumber = '',
  debugOverrideTo = '',
}) {
  const app = express();

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      },
    })
  );
  app.use(express.json({ limit: '256kb' }));

  const requireSecret = ({ allowQuery = false } = {}) => (req, res, next) => {
    if (!webhookSecret) {
      return res.status(503).json({
        success: false,
        message: 'WA_WEBHOOK_SECRET belum dikonfigurasi di server.',
      });
    }

    const headerSecret = req.get('x-wa-webhook-secret');
    const querySecret = allowQuery && typeof req.query.secret === 'string' ? req.query.secret : '';
    const candidate = headerSecret || querySecret;

    if (!isValidSecret(candidate, webhookSecret)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or missing webhook secret.',
      });
    }

    return next();
  };

  app.get('/health', (_req, res) => {
    const status = waManager.getStatus();
    res.status(200).json({
      success: true,
      service: 'bilik-kucing-wa-service',
      wa_state: status.state,
      wa_ready: status.ready,
    });
  });

  app.get('/status', requireSecret({ allowQuery: true }), async (_req, res, next) => {
    try {
      const status = waManager.getStatus();
      const qrDataUrl =
        !status.ready && status.qr
          ? await QRCode.toDataURL(status.qr, { width: 320, margin: 2 })
          : null;
      return res.status(200).json({
        success: true,
        data: {
          state: status.state,
          ready: status.ready,
          has_qr: status.has_qr,
          qr_data_url: qrDataUrl,
          qr_generated_at: status.qr_generated_at,
          connected_number: status.connected_number,
          pending_queue_count: status.pending_queue_count ?? 0,
          last_error: status.last_error,
        },
      });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/session/reset', requireSecret(), async (_req, res, next) => {
    try {
      const status = await waManager.resetSession();
      return res.status(200).json({
        success: true,
        message: 'Sesi WhatsApp berhasil direset. Tunggu beberapa detik hingga QR baru muncul.',
        data: {
          state: status.state,
          ready: status.ready,
          has_qr: status.has_qr,
          qr_generated_at: status.qr_generated_at,
          connected_number: status.connected_number,
        },
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get('/qr', requireSecret({ allowQuery: true }), async (_req, res, next) => {
    try {
      const status = waManager.getStatus();
      if (status.ready) {
        return res
          .status(200)
          .type('html')
          .send(
            `<!doctype html><html><body style="font-family:sans-serif;padding:32px;text-align:center">
              <h2>WhatsApp Sudah Terhubung</h2>
              <p>Nomor aktif: <strong>${status.connected_number || '-'}</strong></p>
            </body></html>`
          );
      }

      if (!status.qr) {
        return res
          .status(200)
          .type('html')
          .send(
            `<!doctype html><html><body style="font-family:sans-serif;padding:32px;text-align:center">
              <h2>QR Belum Tersedia</h2>
              <p>Status saat ini: <strong>${status.state}</strong>. Refresh beberapa detik lagi.</p>
            </body></html>`
          );
      }

      const dataUrl = await QRCode.toDataURL(status.qr, { width: 320, margin: 2 });
      return res
        .status(200)
        .type('html')
        .send(
          `<!doctype html><html><body style="font-family:sans-serif;padding:32px;text-align:center">
            <h2>Scan QR WhatsApp — Bilik Kucing</h2>
            <p>Buka WhatsApp &gt; Perangkat Tertaut &gt; Tautkan Perangkat</p>
            <img src="${dataUrl}" alt="WhatsApp QR Code" style="border:1px solid #ddd;border-radius:12px" />
            <p style="color:#666;font-size:13px">Dibuat pada: ${status.qr_generated_at}</p>
          </body></html>`
        );
    } catch (error) {
      return next(error);
    }
  });

  app.post('/webhook/events', requireSecret(), async (req, res, next) => {
    try {
      const { event, to, data, event_id: eventId } = req.body || {};
      if (!event || typeof event !== 'string') {
        return res.status(400).json({
          success: false,
          message: 'Field "event" wajib diisi.',
        });
      }

      const text = formatWebhookEvent(event, data);
      if (!text) {
        return res.status(400).json({
          success: false,
          message: `Event "${event}" tidak dikenali.`,
        });
      }

      const fallbackTarget = event.startsWith('adoption.')
        ? defaultAdoptionNumber || defaultAdminNumber
        : defaultAdminNumber;
      const target = debugOverrideTo || to || fallbackTarget;
      const result = await waManager.sendMessage(target, text);

      return res.status(200).json({
        success: true,
        message: 'Notifikasi WhatsApp berhasil dikirim.',
        data: {
          event_id: eventId || null,
          event,
          ...result,
        },
      });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/webhook/send', requireSecret(), async (req, res, next) => {
    try {
      const { to, message } = req.body || {};
      if (!message || typeof message !== 'string' || !message.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Field "message" wajib diisi.',
        });
      }

      const target = debugOverrideTo || to || defaultAdminNumber;
      const result = await waManager.sendMessage(target, message.trim());

      return res.status(200).json({
        success: true,
        message: 'Pesan WhatsApp berhasil dikirim.',
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  });

  app.use((err, _req, res, _next) => {
    const status = err.statusCode || 500;
    res.status(status).json({
      success: false,
      message: err.message || 'Internal Server Error',
    });
  });

  return app;
}
