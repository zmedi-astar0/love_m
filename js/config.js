// =====================================================================
//  إعدادات الاتصال بـ Supabase — هذا هو الملف الوحيد الذي تعدّله.
//  1) أنشئ مشروعًا على https://supabase.com
//  2) من Project Settings ← API انسخ «Project URL» و«anon public key» وضعهما هنا.
//  مفتاح anon مصمَّم ليكون عامًّا (يظهر في المتصفح) والحماية الفعلية في سياسات قاعدة البيانات (schema.sql).
//  ممنوع وضع مفتاح service_role هنا إطلاقًا.
// =====================================================================
export const CONFIG = {
  SUPABASE_URL: 'https://jntlxhkftcdbepkfppdi.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_KIyYdrrserJ07BVMm8BDhw_Phb-X7No',
};
