/**
 * SIPROPEMPERDA API — Cloudflare Worker + D1
 *
 * Kontrak yang dipakai front end (index.html):
 *   POST  /                  (atau /api/survey)   form-urlencoded:
 *         nama, q1..q15 (1-5), kelebihan, kekurangan, fitur, saran
 *         -> { "status": "success" }  atau  { "status": "error", "message": "..." }
 *
 * Tambahan (opsional, tidak merusak front end lama):
 *   POST  /api/visit         tambah penghitung pengunjung -> { status, count }
 *   GET   /api/visitors      baca penghitung              -> { status, count }
 *   GET   /api/admin/survey      (Basic Auth) ringkasan + daftar jawaban
 *   GET   /api/admin/survey.csv  (Basic Auth) ekspor CSV
 *
 * Binding / konfigurasi:
 *   env.DB              D1 database
 *   env.CORS_ORIGIN     daftar origin yang diizinkan, pisahkan dengan koma
 *   env.ADMIN_USER      nama pengguna admin (var biasa)
 *   env.ADMIN_PASSWORD  kata sandi admin (SECRET: wrangler secret put ADMIN_PASSWORD)
 */

const QUESTION_COUNT = 15;
const MAX_NAME = 100;
const MAX_TEXT = 2000;
const MAX_BODY_BYTES = 32 * 1024;
const TEXT_FIELDS = ['kelebihan', 'kekurangan', 'fitur', 'saran'];

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, '') || '/';
      const method = request.method;

      if (method === 'POST' && (path === '/' || path === '/api/survey')) {
        return await handleSurvey(request, env, cors);
      }
      if (method === 'POST' && path === '/api/visit') {
        return await handleVisit(env, cors);
      }
      if (method === 'GET' && path === '/api/visitors') {
        return await handleVisitors(env, cors);
      }
      if (method === 'GET' && (path === '/api/admin/survey' || path === '/api/admin/survey.csv')) {
        if (!(await isAdmin(request, env))) {
          return json({ status: 'error', message: 'Tidak diizinkan' }, 401, {
            ...cors,
            'WWW-Authenticate': 'Basic realm="SIPROPEMPERDA Admin", charset="UTF-8"',
          });
        }
        return path.endsWith('.csv')
          ? await handleAdminCsv(env, cors)
          : await handleAdminSurvey(url, env, cors);
      }
      if ((method === 'GET' || method === 'HEAD') && path === '/') {
        return json({ status: 'success', message: 'SIPROPEMPERDA API aktif' }, 200, cors);
      }

      return json({ status: 'error', message: 'Endpoint tidak ditemukan' }, 404, cors);
    } catch (err) {
      console.error('Unhandled error:', err);
      return json({ status: 'error', message: 'Terjadi kesalahan pada server' }, 500, cors);
    }
  },
};

/* ------------------------------------------------------------------ */
/* Survei                                                              */
/* ------------------------------------------------------------------ */

async function handleSurvey(request, env, cors) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) {
    return json({ status: 'error', message: 'Data terlalu besar' }, 413, cors);
  }

  let data;
  try {
    const type = request.headers.get('Content-Type') || '';
    if (type.includes('application/json')) {
      data = await request.json();
    } else {
      data = Object.fromEntries((await request.formData()).entries());
    }
  } catch {
    return json({ status: 'error', message: 'Format data tidak valid' }, 400, cors);
  }
  if (!data || typeof data !== 'object') {
    return json({ status: 'error', message: 'Format data tidak valid' }, 400, cors);
  }

  const nama = clean(data.nama);
  if (!nama || nama.length > MAX_NAME) {
    return json({ status: 'error', message: 'Nama wajib diisi (maksimal 100 karakter)' }, 400, cors);
  }

  const ratings = [];
  for (let i = 1; i <= QUESTION_COUNT; i += 1) {
    const value = Number(data[`q${i}`]);
    if (!Number.isInteger(value) || value < 1 || value > 5) {
      return json({ status: 'error', message: `Nilai pertanyaan ${i} harus 1 sampai 5` }, 400, cors);
    }
    ratings.push(value);
  }

  const texts = [];
  for (const field of TEXT_FIELDS) {
    const value = clean(data[field]);
    if (!value || value.length > MAX_TEXT) {
      return json(
        { status: 'error', message: `Isian "${field}" wajib diisi (maksimal ${MAX_TEXT} karakter)` },
        400,
        cors
      );
    }
    texts.push(value);
  }

  const ratingCols = ratings.map((_, i) => `q${i + 1}`).join(', ');
  const placeholders = new Array(1 + QUESTION_COUNT + TEXT_FIELDS.length).fill('?').join(', ');

  await env.DB.prepare(
    `INSERT INTO survey_responses (nama, ${ratingCols}, ${TEXT_FIELDS.join(', ')}) VALUES (${placeholders})`
  )
    .bind(nama, ...ratings, ...texts)
    .run();

  return json({ status: 'success' }, 200, cors);
}

/* ------------------------------------------------------------------ */
/* Penghitung pengunjung                                               */
/* ------------------------------------------------------------------ */

async function handleVisit(env, cors) {
  const row = await env.DB.prepare(
    `UPDATE site_counters SET value = value + 1 WHERE name = 'visitors' RETURNING value`
  ).first();
  return json({ status: 'success', count: row ? row.value : 0 }, 200, cors);
}

async function handleVisitors(env, cors) {
  const row = await env.DB.prepare(`SELECT value FROM site_counters WHERE name = 'visitors'`).first();
  return json({ status: 'success', count: row ? row.value : 0 }, 200, cors);
}

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

async function handleAdminSurvey(url, env, cors) {
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '200', 10) || 200, 1), 1000);

  const avgCols = Array.from({ length: QUESTION_COUNT }, (_, i) => `ROUND(AVG(q${i + 1}), 2) AS q${i + 1}`).join(', ');
  const summary = await env.DB.prepare(`SELECT COUNT(*) AS total, ${avgCols} FROM survey_responses`).first();
  const { results } = await env.DB.prepare(
    `SELECT * FROM survey_responses ORDER BY id DESC LIMIT ?`
  )
    .bind(limit)
    .all();

  const { total, ...averages } = summary || { total: 0 };
  return json({ status: 'success', total, averages, responses: results }, 200, {
    ...cors,
    'Cache-Control': 'no-store',
  });
}

async function handleAdminCsv(env, cors) {
  const { results } = await env.DB.prepare(`SELECT * FROM survey_responses ORDER BY id ASC`).all();
  const columns = [
    'id',
    'created_at',
    'nama',
    ...Array.from({ length: QUESTION_COUNT }, (_, i) => `q${i + 1}`),
    ...TEXT_FIELDS,
  ];
  const lines = [columns.join(',')];
  for (const row of results) {
    lines.push(columns.map((c) => csvCell(row[c])).join(','));
  }
  // BOM agar Excel membaca UTF-8 dengan benar
  return new Response('\uFEFF' + lines.join('\r\n'), {
    status: 200,
    headers: {
      ...cors,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="survei-sipropemperda.csv"',
      'Cache-Control': 'no-store',
    },
  });
}

async function isAdmin(request, env) {
  if (!env.ADMIN_USER || !env.ADMIN_PASSWORD) return false;

  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Basic ')) return false;

  let decoded;
  try {
    decoded = atob(header.slice(6).trim());
  } catch {
    return false;
  }
  const idx = decoded.indexOf(':');
  if (idx < 0) return false;

  const userOk = await safeEqual(decoded.slice(0, idx), env.ADMIN_USER);
  const passOk = await safeEqual(decoded.slice(idx + 1), env.ADMIN_PASSWORD);
  return userOk && passOk;
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  // timingSafeEqual adalah ekstensi Cloudflare Workers; fallback XOR untuk runtime lain
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(ha, hb);
  }
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ y[i];
  return diff === 0;
}

/* ------------------------------------------------------------------ */
/* Util                                                                */
/* ------------------------------------------------------------------ */

function corsHeaders(request, env) {
  const allowed = (env.CORS_ORIGIN || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const origin = request.headers.get('Origin');

  const headers = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // cegah CSV/formula injection di Excel
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
