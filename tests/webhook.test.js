import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import {
  formatWebhookEvent,
  getEventTemplateCount,
  normalizeWhatsAppId,
} from '../src/formatters.js';
import { WhatsAppClientManager } from '../src/waClient.js';

function createMockManager(overrides = {}) {
  return {
    getStatus: vi.fn().mockReturnValue({
      state: 'ready',
      ready: true,
      has_qr: false,
      qr: null,
      qr_generated_at: null,
      connected_number: '628111111111',
      last_error: null,
    }),
    sendMessage: vi.fn().mockResolvedValue({
      message_id: 'msg-123',
      to: '628123456789@s.whatsapp.net',
    }),
    resetSession: vi.fn().mockResolvedValue({
      state: 'initializing',
      ready: false,
      has_qr: false,
      qr: null,
      qr_generated_at: null,
      connected_number: null,
      last_error: null,
    }),
    ...overrides,
  };
}

describe('WA-Service formatters', () => {
  it('normalizes local 08xx, +62, legacy @c.us, and group @g.us into Baileys JID', () => {
    expect(normalizeWhatsAppId('0812-3456-7890')).toBe('6281234567890@s.whatsapp.net');
    expect(normalizeWhatsAppId('+62 812 3456 7890')).toBe('6281234567890@s.whatsapp.net');
    expect(normalizeWhatsAppId('6281234567890@c.us')).toBe('6281234567890@s.whatsapp.net');
    expect(normalizeWhatsAppId('6281234567890@s.whatsapp.net')).toBe('6281234567890@s.whatsapp.net');
    expect(normalizeWhatsAppId('120363012345678901@g.us')).toBe('120363012345678901@g.us');
    expect(normalizeWhatsAppId('123')).toBeNull();
  });

  it('formats all 3 Bilik Kucing events across >5 distinct template variants and rejects unknown event', () => {
    const feedbackCount = getEventTemplateCount('feedback.negative');
    const adoptionCount = getEventTemplateCount('adoption.ticket_created');
    const reservationCount = getEventTemplateCount('reservation.created');

    expect(feedbackCount).toBeGreaterThan(5);
    expect(adoptionCount).toBeGreaterThan(5);
    expect(reservationCount).toBeGreaterThan(5);

    const feedbackOutputs = Array.from({ length: feedbackCount }, (_, variantIndex) =>
      formatWebhookEvent(
        'feedback.negative',
        {
          customer_name: 'Rina',
          rating: 2,
          comment: 'Ruangan agak panas',
          sentiment_confidence: 0.912,
        },
        { variantIndex }
      )
    );
    expect(new Set(feedbackOutputs).size).toBe(feedbackCount);
    for (const msg of feedbackOutputs) {
      expect(msg).toContain('Rina');
      expect(msg).toContain('91.2%');
      expect(msg).toContain('Ruangan agak panas');
    }

    const adoptionOutputs = Array.from({ length: adoptionCount }, (_, variantIndex) =>
      formatWebhookEvent(
        'adoption.ticket_created',
        {
          ticket_code: 'ADP-2026-ABCDEF12',
          cat_name: 'Mochi',
          cat_code: 'BK001',
          applicant_name: 'Budi',
          readiness_level: 'Sangat siap',
          risk_level: 'Red Flag',
          red_flag_reasons: ['Pekerjaan tidak bekerja'],
        },
        { variantIndex }
      )
    );
    expect(new Set(adoptionOutputs).size).toBe(adoptionCount);
    for (const msg of adoptionOutputs) {
      expect(msg).toContain('ADP-2026-ABCDEF12');
      expect(msg).toContain('⚡ Sangat siap');
      expect(msg).not.toContain('Usulan Wawancara');
      expect(msg).toContain('🔴 Red Flag');
      expect(msg).toContain('Pekerjaan tidak bekerja');
    }

    const reservationOutputs = Array.from({ length: reservationCount }, (_, variantIndex) =>
      formatWebhookEvent(
        'reservation.created',
        {
          reservation_code: 'RSV-2026-12345678',
          customer_name: 'Sari',
          reservation_date: '2026-12-20',
          reservation_time: '15:00 WIB',
          guest_count: 3,
        },
        { variantIndex }
      )
    );
    expect(new Set(reservationOutputs).size).toBe(reservationCount);
    for (const msg of reservationOutputs) {
      expect(msg).toContain('RSV-2026-12345678');
      expect(msg).toContain('Sari');
      expect(msg).toContain('3 orang');
    }

    expect(formatWebhookEvent('unknown.event', {})).toBeNull();
  });

  it('never repeats the exact same template twice in a row for consecutive events', () => {
    const payload = {
      reservation_code: 'RSV-2026-12345678',
      customer_name: 'Sari',
      reservation_date: '2026-12-20',
      reservation_time: '15:00 WIB',
      guest_count: 3,
    };

    let previous = null;
    for (let i = 0; i < 10; i += 1) {
      const current = formatWebhookEvent('reservation.created', payload);
      expect(current).not.toBe(previous);
      previous = current;
    }
  });
});

describe('WA-Service Express endpoints', () => {
  const secret = 'test-secret-key-32chars-minimum-ok';

  it('rejects webhook requests with missing or invalid secret', async () => {
    const waManager = createMockManager();
    const app = createApp({ waManager, webhookSecret: secret });

    const missingRes = await request(app).post('/webhook/events').send({ event: 'reservation.created' });
    expect(missingRes.status).toBe(401);

    const wrongRes = await request(app)
      .post('/webhook/events')
      .set('x-wa-webhook-secret', 'wrong-secret')
      .send({ event: 'reservation.created' });
    expect(wrongRes.status).toBe(401);
  });

  it('dispatches valid event to waManager using defaultAdminNumber fallback', async () => {
    const waManager = createMockManager();
    const app = createApp({
      waManager,
      webhookSecret: secret,
      defaultAdminNumber: '081234567890',
    });

    const res = await request(app)
      .post('/webhook/events')
      .set('x-wa-webhook-secret', secret)
      .send({
        event_id: 'evt-1',
        event: 'feedback.negative',
        data: {
          customer_name: 'Andi',
          rating: 1,
          comment: 'Kurang bersih',
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(waManager.sendMessage).toHaveBeenCalledWith(
      '081234567890',
      expect.stringContaining('Kurang bersih')
    );
  });

  it('routes adoption.* events to defaultAdoptionNumber and allows explicit "to" override', async () => {
    const waManager = createMockManager();
    const app = createApp({
      waManager,
      webhookSecret: secret,
      defaultAdminNumber: '6281111111111',
      defaultAdoptionNumber: '6282222222222',
    });

    const adoptRes = await request(app)
      .post('/webhook/events')
      .set('x-wa-webhook-secret', secret)
      .send({
        event: 'adoption.ticket_created',
        data: { ticket_code: 'ADP-2026-ABCDEF12', cat_name: 'Mochi' },
      });
    expect(adoptRes.status).toBe(200);
    expect(waManager.sendMessage).toHaveBeenLastCalledWith(
      '6282222222222',
      expect.stringContaining('ADP-2026-ABCDEF12')
    );

    const rsvRes = await request(app)
      .post('/webhook/events')
      .set('x-wa-webhook-secret', secret)
      .send({
        event: 'reservation.created',
        data: { reservation_code: 'RSV-2026-12345678', customer_name: 'Sari' },
      });
    expect(rsvRes.status).toBe(200);
    expect(waManager.sendMessage).toHaveBeenLastCalledWith(
      '6281111111111',
      expect.stringContaining('RSV-2026-12345678')
    );

    const overrideRes = await request(app)
      .post('/webhook/events')
      .set('x-wa-webhook-secret', secret)
      .send({
        event: 'adoption.ticket_created',
        to: '089911223344',
        data: { ticket_code: 'ADP-2026-99887766', cat_name: 'Oyen' },
      });
    expect(overrideRes.status).toBe(200);
    expect(waManager.sendMessage).toHaveBeenLastCalledWith(
      '089911223344',
      expect.stringContaining('ADP-2026-99887766')
    );
  });

  it('redirects all outgoing webhook messages to debugOverrideTo when configured', async () => {
    const waManager = createMockManager();
    const app = createApp({
      waManager,
      webhookSecret: secret,
      defaultAdminNumber: '6281111111111',
      debugOverrideTo: '6285888768152',
    });

    const eventRes = await request(app)
      .post('/webhook/events')
      .set('x-wa-webhook-secret', secret)
      .send({
        event: 'adoption.ticket_created',
        to: '089999999999',
        data: { ticket_code: 'ADP-2026-00001111', cat_name: 'Mochi' },
      });
    expect(eventRes.status).toBe(200);
    expect(waManager.sendMessage).toHaveBeenLastCalledWith(
      '6285888768152',
      expect.stringContaining('ADP-2026-00001111')
    );

    const sendRes = await request(app)
      .post('/webhook/send')
      .set('x-wa-webhook-secret', secret)
      .send({ to: '089999999999', message: 'Halo test' });
    expect(sendRes.status).toBe(200);
    expect(waManager.sendMessage).toHaveBeenLastCalledWith('6285888768152', 'Halo test');
  });

  it('renders QR HTML when client is waiting for scan', async () => {
    const waManager = createMockManager({
      getStatus: vi.fn().mockReturnValue({
        state: 'qr_ready',
        ready: false,
        has_qr: true,
        qr: 'dummy-qr-payload',
        qr_generated_at: '2026-12-13T10:00:00.000Z',
        connected_number: null,
        last_error: null,
      }),
    });
    const app = createApp({ waManager, webhookSecret: secret });

    const res = await request(app).get(`/qr?secret=${secret}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('data:image/png;base64,');
  });

  it('includes qr_data_url in GET /status only when waiting for QR scan', async () => {
    const qrManager = createMockManager({
      getStatus: vi.fn().mockReturnValue({
        state: 'qr_ready',
        ready: false,
        has_qr: true,
        qr: 'dummy-qr-payload',
        qr_generated_at: '2026-12-19T02:00:00.000Z',
        connected_number: null,
        pending_queue_count: 0,
        last_error: null,
      }),
    });
    const qrApp = createApp({ waManager: qrManager, webhookSecret: secret });

    const qrRes = await request(qrApp).get('/status').set('x-wa-webhook-secret', secret);
    expect(qrRes.status).toBe(200);
    expect(qrRes.body.data.qr_data_url).toContain('data:image/png;base64,');

    const readyApp = createApp({ waManager: createMockManager(), webhookSecret: secret });
    const readyRes = await request(readyApp).get('/status').set('x-wa-webhook-secret', secret);
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.data.qr_data_url).toBeNull();
  });

  it('protects POST /session/reset with secret and calls waManager.resetSession()', async () => {
    const waManager = createMockManager();
    const app = createApp({ waManager, webhookSecret: secret });

    const unauthRes = await request(app).post('/session/reset');
    expect(unauthRes.status).toBe(401);
    expect(waManager.resetSession).not.toHaveBeenCalled();

    const okRes = await request(app)
      .post('/session/reset')
      .set('x-wa-webhook-secret', secret);
    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(waManager.resetSession).toHaveBeenCalledTimes(1);
    expect(okRes.body.data.state).toBe('initializing');
  });

  it('returns 503 on webhook when WhatsApp client is not ready', async () => {
    const err = new Error('WhatsApp client belum siap');
    err.statusCode = 503;
    const waManager = createMockManager({
      sendMessage: vi.fn().mockRejectedValue(err),
    });
    const app = createApp({
      waManager,
      webhookSecret: secret,
      defaultAdminNumber: '6281234567890',
    });

    const res = await request(app)
      .post('/webhook/send')
      .set('x-wa-webhook-secret', secret)
      .send({ message: 'Ping test' });

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
  });
});

describe('WhatsAppClientManager serial paced queue', () => {
  it('processes concurrent sendMessage calls sequentially in FIFO order without blocking after a failure', async () => {
    const manager = new WhatsAppClientManager({ sendDelayMs: 5 });
    const events = [];
    let inFlight = 0;
    let maxConcurrent = 0;

    manager.state = 'ready';
    manager.sock = {
      onWhatsApp: vi.fn(async (digits) => [{ exists: true, jid: `${digits}@s.whatsapp.net` }]),
      sendMessage: vi.fn(async (_jid, { text }) => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        events.push(`start:${text}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (text === 'msg-1') {
          inFlight -= 1;
          events.push(`fail:${text}`);
          throw new Error('Temporary send failure');
        }
        inFlight -= 1;
        events.push(`done:${text}`);
        return { key: { id: `id-${text}` } };
      }),
    };

    const results = await Promise.allSettled([
      manager.sendMessage('081200000001', 'msg-1'),
      manager.sendMessage('081200000002', 'msg-2'),
      manager.sendMessage('081200000003', 'msg-3'),
    ]);

    expect(maxConcurrent).toBe(1);
    expect(results[0].status).toBe('rejected');
    expect(results[1].status).toBe('fulfilled');
    expect(results[1].value).toEqual({
      message_id: 'id-msg-2',
      to: '6281200000002@s.whatsapp.net',
    });
    expect(results[2].status).toBe('fulfilled');
    expect(events).toEqual([
      'start:msg-1',
      'fail:msg-1',
      'start:msg-2',
      'done:msg-2',
      'start:msg-3',
      'done:msg-3',
    ]);
    expect(manager.getStatus().pending_queue_count).toBe(0);
  });

  it('rejects with 422 when onWhatsApp reports number is not registered', async () => {
    const manager = new WhatsAppClientManager({ sendDelayMs: 0 });
    manager.state = 'ready';
    manager.sock = {
      onWhatsApp: vi.fn(async () => [{ exists: false, jid: '6281200000099@s.whatsapp.net' }]),
      sendMessage: vi.fn(),
    };

    await expect(manager.sendMessage('081200000099', 'test')).rejects.toMatchObject({
      statusCode: 422,
    });
    expect(manager.sock.sendMessage).not.toHaveBeenCalled();
  });

  it('resetSession logs out old socket, clears auth dir, resets state, and calls init()', async () => {
    const tempBase = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-reset-test-'));
    const clientId = 'test-admin';
    const authDir = path.join(tempBase, clientId);
    await fs.mkdir(authDir, { recursive: true });
    await fs.writeFile(path.join(authDir, 'creds.json'), '{}');

    try {
      const manager = new WhatsAppClientManager({ sessionDir: tempBase, clientId });
      const oldSock = {
        logout: vi.fn().mockResolvedValue(undefined),
        end: vi.fn(),
      };
      manager.sock = oldSock;
      manager.state = 'ready';
      manager.connectedNumber = '6281234567890';
      manager.lastError = 'old error';
      manager.lastQr = 'stale-qr';
      manager.init = vi.fn(async () => {
        manager.state = 'initializing';
      });

      const status = await manager.resetSession();

      expect(oldSock.logout).toHaveBeenCalledTimes(1);
      expect(oldSock.end).toHaveBeenCalledTimes(1);
      expect(manager.init).toHaveBeenCalledTimes(1);
      expect(status.state).toBe('initializing');
      expect(status.connected_number).toBeNull();
      expect(status.last_error).toBeNull();
      expect(status.qr).toBeNull();
      await expect(fs.access(authDir)).rejects.toThrow();
    } finally {
      await fs.rm(tempBase, { recursive: true, force: true });
    }
  });
});
