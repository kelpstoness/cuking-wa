const RISK_EMOJI = {
  'Red Flag': '🔴',
  'Perlu Konfirmasi': '🟡',
  Aman: '🟢',
};

/**
 * Normalizes an Indonesian phone number or WhatsApp JID to `<digits>@c.us`.
 * Returns null if input is empty or too short to be valid.
 */
export function normalizeWhatsAppId(rawTarget) {
  if (!rawTarget || typeof rawTarget !== 'string') return null;

  const trimmed = rawTarget.trim();
  if (trimmed.endsWith('@c.us') || trimmed.endsWith('@g.us')) {
    return trimmed;
  }

  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('0')) {
    digits = `62${digits.slice(1)}`;
  } else if (digits.startsWith('8')) {
    digits = `62${digits}`;
  }

  if (digits.length < 9 || digits.length > 16) return null;
  return `${digits}@c.us`;
}

function formatDateValue(value) {
  if (!value) return '-';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value);
  return str.length >= 10 && /^\d{4}-\d{2}-\d{2}/.test(str) ? str.slice(0, 10) : str;
}

const EVENT_FORMATTERS = {
  'feedback.negative': (data = {}) => {
    const confidence =
      data.sentiment_confidence != null
        ? `${(Number(data.sentiment_confidence) * 100).toFixed(1)}%`
        : '-';
    const stars = data.rating ? `${'★'.repeat(Number(data.rating))} (${data.rating}/5)` : '-';

    return [
      '⚠️ *ALERT ULASAN NEGATIF — BILIK KUCING*',
      '',
      `• Pelanggan : ${data.customer_name || 'Guest'}`,
      `• Rating    : ${stars}`,
      `• Sentimen  : ${data.sentiment_label || 'Negatif'} (Confidence: ${confidence})`,
      `• Ulasan    : "${data.comment || '-'}"`,
      '',
      'Mohon segera dicek di Dashboard Admin.',
    ].join('\n');
  },

  'adoption.ticket_created': (data = {}) => {
    const risk = data.risk_level || 'Aman';
    const badge = `${RISK_EMOJI[risk] || '⚪'} ${risk}`;
    const reasons = Array.isArray(data.red_flag_reasons) ? data.red_flag_reasons : [];
    const catLabel = data.cat_code
      ? `${data.cat_name || '-'} (${data.cat_code})`
      : data.cat_name || '-';

    const readiness = data.readiness_level || '-';
    const readinessDisplay = readiness === 'Sangat siap' ? `⚡ ${readiness}` : readiness;

    const lines = [
      '🐾 *TIKET ADOPSI BARU — BILIK KUCING*',
      '',
      `• Kode Tiket : *${data.ticket_code || '-'}*`,
      `• Kucing     : ${catLabel}`,
      `• Pemohon    : ${data.applicant_name || '-'}`,
      `• WhatsApp   : ${data.whatsapp_number || '-'}`,
      `• Domisili   : ${data.city_or_address || '-'}`,
      `• Kesiapan   : ${readinessDisplay}`,
      `• Status Risiko : ${badge}`,
    ];

    if (data.proposed_interview_date) {
      lines.push(
        `• Usulan Wawancara : ${formatDateValue(data.proposed_interview_date)}${data.proposed_interview_time ? ` (${data.proposed_interview_time})` : ''}`
      );
    }

    if (reasons.length > 0) {
      lines.push('', '*Catatan / Red Flag:*');
      reasons.forEach((reason) => lines.push(`- ${reason}`));
    }

    lines.push('', 'Silakan review di Dashboard Admin sebelum menghubungi pemohon.');
    return lines.join('\n');
  },

  'reservation.created': (data = {}) =>
    [
      '📅 *RESERVASI MEJA BARU — BILIK KUCING*',
      '',
      `• Kode Booking : *${data.reservation_code || '-'}*`,
      `• Pemesan      : ${data.customer_name || '-'}`,
      `• WhatsApp     : ${data.whatsapp_number || '-'}`,
      `• Tanggal/Jam  : ${formatDateValue(data.reservation_date)} pukul ${data.reservation_time || '-'}`,
      `• Jumlah Tamu  : ${data.guest_count || '-'} orang`,
      `• Area Meja    : ${data.table_area || 'Bebas'}`,
      `• Catatan      : ${data.special_requests || '-'}`,
      '',
      'Silakan konfirmasi meja melalui Dashboard Admin.',
    ].join('\n'),
};

/**
 * Formats an event payload from BE into a WhatsApp message string.
 */
export function formatWebhookEvent(event, data = {}) {
  const formatter = EVENT_FORMATTERS[event];
  if (!formatter) {
    return null;
  }
  return formatter(data);
}
