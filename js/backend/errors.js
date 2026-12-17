// أخطاء موحّدة برسائل عربية جاهزة للعرض.
export class ApiError extends Error {
  constructor(msg, code = 'error', status = 400) { super(msg); this.code = code; this.status = status; }
}

const RPC_MESSAGES = {
  unauthorized: 'يجب تسجيل الدخول أولًا',
  forbidden: 'هذه الجلسة ليست لك',
  forbidden_own_only: 'يمكنك حذف رسائلك فقط',
  forbidden_card: 'هذه البطاقة ليست لك',
  session_not_found: 'الجلسة غير موجودة',
  session_pending: 'بانتظار انضمام الطرف الآخر',
  session_inactive: 'انتهت الجلسة',
  already_ended: 'الجلسة منتهية بالفعل',
  busy: 'لديك جلسة نشطة بالفعل. أنهِها أو تابعها أولًا',
  bad_duration: 'مدة الجلسة غير مدعومة',
  bad_message: 'الرسالة فارغة أو طويلة جدًا',
  bad_sticker: 'ملصق غير معروف',
  bad_kind: 'نوع الرسالة غير مدعوم',
  bad_reply: 'الرسالة المردود عليها غير موجودة',
  bad_file: 'ملف غير صالح',
  bad_template: 'قالب البطاقة غير معروف',
  bad_gift: 'هدية غير صالحة لهذا الاستخدام',
  bad_players: 'لاعبون غير صالحين',
  not_owned: 'لم تستلم هذه الهدية بعد',
  gift_not_found: 'الهدية غير موجودة',
  card_not_found: 'البطاقة غير موجودة',
  message_not_found: 'الرسالة غير موجودة',
  no_partner: 'بانتظار انضمام الطرف الآخر',
  code_generation_failed: 'تعذّر إنشاء كود الدعوة، حاول مرة أخرى',
};

const AUTH_PATTERNS = [
  [/invalid login credentials/i, 'البريد أو كلمة المرور غير صحيحة'],
  [/email not confirmed/i, 'أكّد بريدك الإلكتروني أولًا من الرسالة المرسلة إليك'],
  [/already (been )?registered|already exists|user_already_exists/i, 'هذا البريد مسجّل بالفعل'],
  [/rate limit|too many|over_.*_rate_limit|429/i, 'محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى'],
  [/password should be|weak_password|at least \d+ characters/i, 'كلمة المرور ضعيفة. استخدم 8 أحرف على الأقل مع حروف وأرقام'],
  [/same_password|different from the old/i, 'اختر كلمة مرور مختلفة عن القديمة'],
  [/signup.*disabled|signups not allowed/i, 'إنشاء الحسابات متوقف حاليًا في إعدادات Supabase'],
  [/jwt|refresh token|session.*(missing|not found)/i, 'انتهت جلسة الدخول. سجّل الدخول من جديد'],
  [/invalid.*(email|address)/i, 'بريد إلكتروني غير صالح'],
];

// يحوّل أي خطأ (Supabase/شبكة/عادي) إلى ApiError برسالة عربية.
export function toApiError(e) {
  if (e instanceof ApiError) return e;
  const raw = String(e?.message || e || '');
  if (!navigator.onLine || /failed to fetch|networkerror|load failed|network request failed/i.test(raw)) {
    return new ApiError('تعذّر الاتصال بالخادم. تحقق من الإنترنت', 'network', 0);
  }
  if (RPC_MESSAGES[raw]) return new ApiError(RPC_MESSAGES[raw], raw, 400);
  for (const [re, msg] of AUTH_PATTERNS) if (re.test(raw) || re.test(String(e?.code || ''))) return new ApiError(msg, e?.code || 'auth', e?.status || 400);
  if (/row-level security|violates row-level|permission denied/i.test(raw)) return new ApiError('غير مسموح لك بهذا الإجراء', 'forbidden', 403);
  if (/bucket not found/i.test(raw)) return new ApiError('لم يُنفَّذ ملف schema.sql في Supabase بعد (التخزين غير جاهز)', 'setup', 500);
  if (/could not find the function|schema cache|relation .* does not exist/i.test(raw)) {
    return new ApiError('قاعدة البيانات غير جاهزة. نفّذ ملف supabase/schema.sql في SQL Editor ثم أعد تحميل الصفحة', 'setup', 500);
  }
  if (/payload too large|too large|exceeded the maximum/i.test(raw)) return new ApiError('حجم الملف أكبر من المسموح', 'too_large', 413);
  console.error('[backend]', e);
  return new ApiError('حدث خطأ غير متوقع', 'unknown', 500);
}
