// الملفات: روابط موقّعة للتخزين الخاص، فحص النوع من المحتوى، ضغط الصور قبل الرفع.
import { sb, BUCKET } from './supa.js';
import { ApiError } from './errors.js';
import { CONFIG } from '../config.js';

const TTL = 6 * 3600; // ست ساعات: أطول من أقصى مدة جلسة (4 ساعات)
const cache = new Map(); // path -> { url, exp }
const fresh = (h) => h && h.exp > Date.now() + 10 * 60 * 1000;

export async function signedUrl(path) {
  if (!path) return null;
  const hit = cache.get(path);
  if (fresh(hit)) return hit.url;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, TTL);
  if (error || !data?.signedUrl) return null;
  cache.set(path, { url: data.signedUrl, exp: Date.now() + TTL * 1000 });
  return data.signedUrl;
}

// طلب واحد لعدة ملفات (للشات: عشرات المرفقات دفعة واحدة)
export async function signedUrlsMap(paths) {
  const out = new Map();
  const missing = [];
  for (const p of new Set(paths.filter(Boolean))) {
    const hit = cache.get(p);
    if (fresh(hit)) out.set(p, hit.url); else missing.push(p);
  }
  if (missing.length) {
    const { data } = await sb.storage.from(BUCKET).createSignedUrls(missing, TTL);
    for (const r of data || []) {
      if (r?.signedUrl && !r.error) { cache.set(r.path, { url: r.signedUrl, exp: Date.now() + TTL * 1000 }); out.set(r.path, r.signedUrl); }
    }
  }
  return out;
}
export const forgetUrl = (path) => cache.delete(path);

// ---- فحص النوع من المحتوى (Magic Bytes)، وليس من الامتداد ----
const starts = (b, sig, off = 0) => sig.every((v, i) => b[off + i] === v);
export function sniff(b) {
  if (!b || b.length < 12) return null;
  if (starts(b, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
  if (starts(b, [0x89, 0x50, 0x4e, 0x47])) return { kind: 'image', mime: 'image/png', ext: 'png' };
  if (starts(b, [0x47, 0x49, 0x46, 0x38])) return { kind: 'image', mime: 'image/gif', ext: 'gif' };
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return { kind: 'image', mime: 'image/webp', ext: 'webp' };
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x41, 0x56, 0x45], 8)) return { kind: 'audio', mime: 'audio/wav', ext: 'wav' };
  if (starts(b, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'audio', mime: 'audio/webm', ext: 'webm' };
  if (starts(b, [0x4f, 0x67, 0x67, 0x53])) return { kind: 'audio', mime: 'audio/ogg', ext: 'ogg' };
  if (starts(b, [0x66, 0x74, 0x79, 0x70], 4)) return { kind: 'audio', mime: 'audio/mp4', ext: 'm4a' };
  if (starts(b, [0x49, 0x44, 0x33]) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3' };
  return null;
}
export async function sniffBlob(blob) {
  return sniff(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
}

async function decode(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* نجرب الطريقة التقليدية */ }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('decode')); i.src = url; });
  } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
}
const toBlob = (canvas, type, q) => new Promise((res) => canvas.toBlob(res, type, q));

// تصغير الصورة وتحويلها إلى JPEG (square=true: قص مركزي مربّع للصورة الشخصية)
export async function compressImage(file, { max = 1600, quality = 0.85, square = false } = {}) {
  let img;
  try { img = await decode(file); } catch { throw new ApiError('تعذّر قراءة الصورة. جرّب صورة أخرى', 'bad_file'); }
  const w0 = img.naturalWidth || img.width; const h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) throw new ApiError('الصورة غير صالحة', 'bad_file');
  let sx = 0; let sy = 0; let sw = w0; let sh = h0;
  if (square) { const s = Math.min(w0, h0); sx = (w0 - s) / 2; sy = (h0 - s) / 2; sw = sh = s; }
  const scale = Math.min(1, max / Math.max(sw, sh));
  const cw = Math.max(1, Math.round(sw * scale)); const ch = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, cw, ch); // يحمي الصور الشفافة من الخلفية السوداء في JPEG
  g.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
  img.close?.();
  const blob = await toBlob(canvas, 'image/jpeg', quality);
  if (!blob) throw new ApiError('تعذّر معالجة الصورة', 'bad_file');
  return blob;
}

export async function putFile(path, blob, mime, onProgress) {
  if (typeof onProgress === 'function') {
    const { data, error } = await sb.auth.getSession();
    if (error) throw error;
    if (!data.session?.access_token) throw new ApiError('انتهت جلسة الدخول. سجّل الدخول مجددًا', 'unauthorized', 401);
    const base = String(CONFIG.SUPABASE_URL).replace(/\/+$/, '');
    const objectPath = path.split('/').map(encodeURIComponent).join('/');
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${base}/storage/v1/object/${encodeURIComponent(BUCKET)}/${objectPath}`);
      xhr.setRequestHeader('apikey', CONFIG.SUPABASE_ANON_KEY);
      xhr.setRequestHeader('Authorization', `Bearer ${data.session.access_token}`);
      xhr.setRequestHeader('Content-Type', mime);
      xhr.setRequestHeader('cache-control', '3600');
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.timeout = 120000;
      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      });
      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) { onProgress(100); resolve(); return; }
        let message = 'تعذّر رفع الملف إلى التخزين';
        try { const response = JSON.parse(xhr.responseText); message = response.message || response.error || message; } catch { /* رسالة افتراضية */ }
        reject(new ApiError(message, 'upload_failed', xhr.status));
      });
      xhr.addEventListener('error', () => reject(new ApiError('انقطع الاتصال أثناء رفع الملف', 'upload_failed')));
      xhr.addEventListener('timeout', () => reject(new ApiError('انتهت مهلة رفع الملف. تحقق من اتصالك وحاول مجددًا', 'upload_timeout')));
      xhr.addEventListener('abort', () => reject(new ApiError('تم إلغاء رفع الملف', 'upload_aborted')));
      xhr.send(blob);
    });
    return;
  }
  const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: mime, cacheControl: '3600', upsert: false });
  if (error) throw error;
}
export async function removeFiles(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  try { await sb.storage.from(BUCKET).remove(list); } catch { /* ليس حرجًا */ }
  list.forEach(forgetUrl);
}
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); }));
