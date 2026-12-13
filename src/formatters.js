const RISK_EMOJI = {
  'Red Flag': '🔴',
  'Perlu Konfirmasi': '🟡',
  Aman: '🟢',
};

/**
 * Normalizes an Indonesian phone number or WhatsApp JID to `<digits>@s.whatsapp.net` (or `@g.us` for groups).
 * Converts legacy `@c.us` JIDs to `@s.whatsapp.net`. Returns null if input is empty or invalid.
 */
export function normalizeWhatsAppId(rawTarget) {
  if (!rawTarget || typeof rawTarget !== 'string') return null;

  const trimmed = rawTarget.trim();
  if (trimmed.endsWith('@s.whatsapp.net') || trimmed.endsWith('@g.us')) {
    return trimmed;
  }
  if (trimmed.endsWith('@c.us')) {
    return `${trimmed.slice(0, -5)}@s.whatsapp.net`;
  }

  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('0')) {
    digits = `62${digits.slice(1)}`;
  } else if (digits.startsWith('8')) {
    digits = `62${digits}`;
  }

  if (digits.length < 9 || digits.length > 16) return null;
  return `${digits}@s.whatsapp.net`;
}

function formatDateValue(value) {
  if (!value) return '-';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value);
  return str.length >= 10 && /^\d{4}-\d{2}-\d{2}/.test(str) ? str.slice(0, 10) : str;
}

function prepareFeedbackFields(data = {}) {
  return {
    customer: data.customer_name || 'Guest',
    rating: data.rating ? `${'★'.repeat(Number(data.rating))} (${data.rating}/5)` : '-',
    sentiment: data.sentiment_label || 'Negatif',
    confidence:
      data.sentiment_confidence != null
        ? `${(Number(data.sentiment_confidence) * 100).toFixed(1)}%`
        : '-',
    comment: data.comment || '-',
  };
}

function prepareAdoptionFields(data = {}) {
  const risk = data.risk_level || 'Aman';
  const readiness = data.readiness_level || '-';
  const interview = data.proposed_interview_date
    ? `${formatDateValue(data.proposed_interview_date)}${data.proposed_interview_time ? ` (${data.proposed_interview_time})` : ''}`
    : null;

  return {
    ticketCode: data.ticket_code || '-',
    catLabel: data.cat_code ? `${data.cat_name || '-'} (${data.cat_code})` : data.cat_name || '-',
    applicant: data.applicant_name || '-',
    whatsapp: data.whatsapp_number || '-',
    city: data.city_or_address || '-',
    readiness: readiness === 'Sangat siap' ? `⚡ ${readiness}` : readiness,
    riskBadge: `${RISK_EMOJI[risk] || '⚪'} ${risk}`,
    interview,
    reasons: Array.isArray(data.red_flag_reasons) ? data.red_flag_reasons : [],
  };
}

function prepareReservationFields(data = {}) {
  return {
    code: data.reservation_code || '-',
    customer: data.customer_name || '-',
    whatsapp: data.whatsapp_number || '-',
    date: formatDateValue(data.reservation_date),
    time: data.reservation_time || '-',
    guests: `${data.guest_count || '-'} orang`,
    area: data.table_area || 'Bebas',
    notes: data.special_requests || '-',
  };
}

function appendRedFlags(lines, reasons, heading) {
  if (reasons.length === 0) return;
  lines.push('', heading);
  reasons.forEach((reason) => lines.push(`- ${reason}`));
}

const FEEDBACK_NEGATIVE_TEMPLATES = [
  (f) => [
    '⚠️ *Alert Ulasan Negatif (Bilik Kucing)*',
    '',
    `• Pelanggan : ${f.customer}`,
    `• Rating    : ${f.rating}`,
    `• Sentimen  : ${f.sentiment} (Confidence: ${f.confidence})`,
    `• Ulasan    : "${f.comment}"`,
    '',
    'Mohon segera dicek di Dashboard Admin.',
  ].join('\n'),

  (f) => [
    'Halo Admin, ada ulasan kurang baik baru dari pengunjung Bilik Kucing.',
    '',
    `Nama: *${f.customer}*`,
    `Nilai: ${f.rating}`,
    `Analisis sentimen: ${f.sentiment} (${f.confidence})`,
    `Komentar: "${f.comment}"`,
    '',
    'Silakan tinjau dan tindak lanjuti lewat Dashboard Admin.',
  ].join('\n'),

  (f) => [
    '*Notifikasi Feedback Pengunjung*',
    `Pelanggan *${f.customer}* baru mengirim ulasan dengan sentimen ${f.sentiment} (${f.confidence}).`,
    '',
    `- Rating: ${f.rating}`,
    `- Isi ulasan: "${f.comment}"`,
    '',
    'Cek detail lengkapnya di panel Admin Bilik Kucing.',
  ].join('\n'),

  (f) => [
    '🔔 *Perlu Perhatian: Ulasan Negatif Masuk*',
    '',
    `Dari: ${f.customer}`,
    `Bintang: ${f.rating}`,
    `Deteksi: ${f.sentiment} | Skor ${f.confidence}`,
    `Pesan: "${f.comment}"`,
    '',
    'Mohon dicek di Dashboard Admin agar bisa segera direspons.',
  ].join('\n'),

  (f) => [
    'Ada masukan negatif yang perlu ditinjau di Bilik Kucing:',
    '',
    `1. Pengunjung: ${f.customer}`,
    `2. Rating: ${f.rating}`,
    `3. Sentimen: ${f.sentiment} (${f.confidence})`,
    `4. Catatan: "${f.comment}"`,
    '',
    'Buka Dashboard Admin untuk melihat konteks ulasannya.',
  ].join('\n'),

  (f) => [
    '*Laporan Ulasan Kafe Bilik Kucing*',
    `Rating ${f.rating} dari ${f.customer} terdeteksi ${f.sentiment} (${f.confidence}).`,
    '',
    'Kutipan ulasan:',
    `"${f.comment}"`,
    '',
    'Silakan cek Dashboard Admin untuk evaluasi tim.',
  ].join('\n'),
];

const ADOPTION_TICKET_TEMPLATES = [
  (a) => {
    const lines = [
      '🐾 *Tiket Adopsi Baru (Bilik Kucing)*',
      '',
      `• Kode Tiket    : *${a.ticketCode}*`,
      `• Kucing        : ${a.catLabel}`,
      `• Pemohon       : ${a.applicant}`,
      `• WhatsApp      : ${a.whatsapp}`,
      `• Domisili      : ${a.city}`,
      `• Kesiapan      : ${a.readiness}`,
      `• Status Risiko : ${a.riskBadge}`,
    ];
    if (a.interview) lines.push(`• Usulan Wawancara : ${a.interview}`);
    appendRedFlags(lines, a.reasons, '*Catatan / Red Flag:*');
    lines.push('', 'Silakan review di Dashboard Admin sebelum menghubungi pemohon.');
    return lines.join('\n');
  },

  (a) => {
    const lines = [
      `Halo Tim Adopsi, ada pengajuan baru untuk *${a.catLabel}* (kode *${a.ticketCode}*).`,
      '',
      `Pemohon: ${a.applicant}`,
      `Nomor WA: ${a.whatsapp}`,
      `Domisili: ${a.city}`,
      `Tingkat kesiapan: ${a.readiness}`,
      `Hasil skrining: ${a.riskBadge}`,
    ];
    if (a.interview) lines.push(`Jadwal wawancara diusulkan: ${a.interview}`);
    appendRedFlags(lines, a.reasons, '*Poin yang perlu dicermati:*');
    lines.push('', 'Mohon cek berkas lengkapnya di Dashboard Admin dulu sebelum follow up.');
    return lines.join('\n');
  },

  (a) => {
    const lines = [
      '*Pengajuan Adopsi Masuk*',
      `Kode *${a.ticketCode}* | Status: ${a.riskBadge}`,
      '',
      `- Kucing: ${a.catLabel}`,
      `- Nama pemohon: ${a.applicant}`,
      `- Kontak WA: ${a.whatsapp}`,
      `- Alamat/kota: ${a.city}`,
      `- Kesiapan adopsi: ${a.readiness}`,
    ];
    if (a.interview) lines.push(`- Rencana wawancara: ${a.interview}`);
    appendRedFlags(lines, a.reasons, '*Daftar Red Flag:*');
    lines.push('', 'Silakan tinjau formulirnya di panel Admin Bilik Kucing.');
    return lines.join('\n');
  },

  (a) => {
    const lines = [
      `Ada calon adopter baru bernama *${a.applicant}* untuk kucing *${a.catLabel}*.`,
      '',
      `Tiket: *${a.ticketCode}*`,
      `Kontak: ${a.whatsapp}`,
      `Domisili: ${a.city}`,
      `Kesiapan: ${a.readiness}`,
      `Risiko: ${a.riskBadge}`,
    ];
    if (a.interview) lines.push(`Usulan wawancara: ${a.interview}`);
    appendRedFlags(lines, a.reasons, '*Catatan skrining:*');
    lines.push('', 'Cek Dashboard Admin untuk verifikasi awal.');
    return lines.join('\n');
  },

  (a) => {
    const lines = [
      '📋 *Ringkasan Tiket Adopsi Bilik Kucing*',
      '',
      `1. Kode: *${a.ticketCode}*`,
      `2. Kucing: ${a.catLabel}`,
      `3. Pemohon: ${a.applicant} (${a.whatsapp})`,
      `4. Domisili: ${a.city}`,
      `5. Kesiapan: ${a.readiness}`,
      `6. Risiko: ${a.riskBadge}`,
    ];
    if (a.interview) lines.push(`7. Usulan jadwal: ${a.interview}`);
    appendRedFlags(lines, a.reasons, '*Indikator Red Flag:*');
    lines.push('', 'Buka Dashboard Admin untuk melanjutkan proses review.');
    return lines.join('\n');
  },

  (a) => {
    const lines = [
      `Notifikasi adopsi Bilik Kucing: tiket *${a.ticketCode}* baru dibuat.`,
      '',
      `Kucing dipilih: ${a.catLabel}`,
      `Calon adopter: ${a.applicant}`,
      `WA pemohon: ${a.whatsapp}`,
      `Area domisili: ${a.city}`,
      `Kesiapan: ${a.readiness} | Risiko: ${a.riskBadge}`,
    ];
    if (a.interview) lines.push(`Sesi interview diajukan: ${a.interview}`);
    appendRedFlags(lines, a.reasons, '*Alasan perhatian khusus:*');
    lines.push('', 'Tinjau detail jawaban pemohon di Dashboard Admin.');
    return lines.join('\n');
  },
];

const RESERVATION_CREATED_TEMPLATES = [
  (r) => [
    '📅 *Reservasi Meja Baru (Bilik Kucing)*',
    '',
    `• Kode Booking : *${r.code}*`,
    `• Pemesan      : ${r.customer}`,
    `• WhatsApp     : ${r.whatsapp}`,
    `• Tanggal/Jam  : ${r.date} pukul ${r.time}`,
    `• Jumlah Tamu  : ${r.guests}`,
    `• Area Meja    : ${r.area}`,
    `• Catatan      : ${r.notes}`,
    '',
    'Silakan konfirmasi meja melalui Dashboard Admin.',
  ].join('\n'),

  (r) => [
    `Halo Admin, ada booking meja baru atas nama *${r.customer}* (${r.guests}).`,
    '',
    `Kode reservasi: *${r.code}*`,
    `Jadwal: ${r.date}, jam ${r.time}`,
    `Area: ${r.area}`,
    `Kontak WA: ${r.whatsapp}`,
    `Permintaan khusus: ${r.notes}`,
    '',
    'Mohon konfirmasi ketersediaan meja di Dashboard Admin.',
  ].join('\n'),

  (r) => [
    '*Booking Meja Kafe Masuk*',
    `Kode *${r.code}* untuk ${r.date} pukul ${r.time}.`,
    '',
    `- Tamu: ${r.customer} (${r.guests})`,
    `- WA: ${r.whatsapp}`,
    `- Pilihan area: ${r.area}`,
    `- Catatan tambahan: ${r.notes}`,
    '',
    'Cek dan konfirmasi reservasi lewat panel Admin Bilik Kucing.',
  ].join('\n'),

  (r) => [
    '🔔 *Info Reservasi Kafe Bilik Kucing*',
    '',
    `Kode: *${r.code}*`,
    `Nama: ${r.customer}`,
    `WhatsApp: ${r.whatsapp}`,
    `Waktu kunjungan: ${r.date} (${r.time})`,
    `Kapasitas: ${r.guests} | Area: ${r.area}`,
    `Catatan: ${r.notes}`,
    '',
    'Silakan proses konfirmasinya di Dashboard Admin.',
  ].join('\n'),

  (r) => [
    `Pesanan meja baru diterima untuk ${r.date} pukul ${r.time}:`,
    '',
    `1. Kode Booking: *${r.code}*`,
    `2. Pemesan: ${r.customer} (${r.whatsapp})`,
    `3. Jumlah tamu: ${r.guests}`,
    `4. Area meja: ${r.area}`,
    `5. Catatan: ${r.notes}`,
    '',
    'Buka Dashboard Admin untuk menandai meja.',
  ].join('\n'),

  (r) => [
    `*Reservasi Masuk: ${r.code}*`,
    `${r.customer} memesan meja area ${r.area} untuk ${r.guests}.`,
    '',
    `Tanggal: ${r.date}`,
    `Jam: ${r.time}`,
    `Nomor WA: ${r.whatsapp}`,
    `Catatan: ${r.notes}`,
    '',
    'Mohon segera dicek dan dikonfirmasi di Dashboard Admin.',
  ].join('\n'),
];

const EVENT_CONFIG = {
  'feedback.negative': {
    prepare: prepareFeedbackFields,
    templates: FEEDBACK_NEGATIVE_TEMPLATES,
  },
  'adoption.ticket_created': {
    prepare: prepareAdoptionFields,
    templates: ADOPTION_TICKET_TEMPLATES,
  },
  'reservation.created': {
    prepare: prepareReservationFields,
    templates: RESERVATION_CREATED_TEMPLATES,
  },
};

const lastTemplateIndexByEvent = new Map();

function pickTemplateIndex(event, count, explicitIndex) {
  if (Number.isInteger(explicitIndex) && explicitIndex >= 0 && explicitIndex < count) {
    return explicitIndex;
  }
  if (count <= 1) return 0;

  const previous = lastTemplateIndexByEvent.get(event);
  let chosen = Math.floor(Math.random() * count);
  if (chosen === previous) {
    chosen = (chosen + 1 + Math.floor(Math.random() * (count - 1))) % count;
  }
  lastTemplateIndexByEvent.set(event, chosen);
  return chosen;
}

export function getEventTemplateCount(event) {
  return EVENT_CONFIG[event]?.templates.length || 0;
}

/**
 * Formats an event payload from BE into a WhatsApp message string using rotating template variants.
 */
export function formatWebhookEvent(event, data = {}, options = {}) {
  const config = EVENT_CONFIG[event];
  if (!config) {
    return null;
  }

  const index = pickTemplateIndex(event, config.templates.length, options.variantIndex);
  return config.templates[index](config.prepare(data));
}
