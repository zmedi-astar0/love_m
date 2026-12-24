// عميل Supabase الوحيد للتطبيق. المكتبة محمّلة من vendor/supabase.js (بدون CDN) كمتغير عام.
import { CONFIG } from '../config.js';

const url = String(CONFIG.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const key = String(CONFIG.SUPABASE_ANON_KEY || '').trim();

export const configured = /^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(url) && key.length > 40;
export const BUCKET = 'love-space';

export const sb = configured && typeof window !== 'undefined' && window.supabase?.createClient
  ? window.supabase.createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'love-space-auth' },
    realtime: { params: { eventsPerSecond: 40 } },
  })
  : null;

// رابط الموقع الحالي (يعمل على github.io/اسم-المستودع/ وعلى النطاقات المخصصة وعلى localhost)
export const siteBase = () => new URL('./', location.href.split('#')[0]).href;
