import { S, bus } from '../state.js';
import { api } from '../api.js';
import { html, icon, avatar, nameWithBadge, toast, on, confirmBox, esc, modal } from '../lib/dom.js';
import { shell } from '../shell.js';
import { GAME_META } from '../games/meta.js';
import { disconnectSocket } from '../socket.js';
import { go } from '../router.js';

// الملف الشخصي: صورة شخصية + صورة خلفية (غلاف) مع معاينة فورية وإمكانية الإزالة.
// الصور تُصغَّر وتُضغط في المتصفح قبل الرفع (الصورة الشخصية تُقصّ مربّعة).
export async function mount(el) {
  let prof = await api.get('/api/profile');
  let busy = null; // 'avatar' | 'cover'
  const draw = () => {
    const u = prof.user; const st = prof.stats;
    const cover = u.coverUrl ? `background-image:url('${esc(u.coverUrl)}')` : '';
    el.innerHTML = shell('profile', html`
      <div class="profile-cover" id="cover" style="${cover}">
        ${busy === 'cover' ? html`<div class="spinner" style="position:absolute;inset:0;margin:auto"></div>` : ''}
        <div class="row" style="position:absolute;bottom:12px;inset-inline-end:12px;gap:8px">
          ${u.coverUrl ? html`<button class="btn btn-sm" data-remove="cover" type="button">${icon('trash')} إزالة</button>` : ''}
          <label class="btn btn-sm btn-primary" style="cursor:pointer">${icon('camera')} ${u.coverUrl ? 'تغيير' : 'إضافة'} صورة الخلفية<input type="file" accept="image/*" data-up="cover" ${busy ? 'disabled' : ''} hidden></label>
        </div>
      </div>
      <div class="profile-head">
        <div style="position:relative">${avatar(u, { size: 'xl', badge: false })}
          <label class="btn btn-icon btn-primary" style="position:absolute;bottom:-4px;inset-inline-end:-4px;cursor:pointer;width:38px;height:38px" title="${u.avatarUrl ? 'تغيير' : 'إضافة'} الصورة الشخصية" aria-label="تغيير الصورة الشخصية">${icon('camera')}<input type="file" accept="image/*" data-up="avatar" ${busy ? 'disabled' : ''} hidden></label>
        </div>
        <div class="spacer"><h1 class="h1">${nameWithBadge(u)}</h1><p class="muted">${u.email || ''}</p>
          <div class="row wrap" style="margin-top:6px;gap:8px">
            <label class="btn btn-sm" style="cursor:pointer">${icon('image')} ${u.avatarUrl ? 'تغيير الصورة الشخصية' : 'إضافة صورة شخصية'}<input type="file" accept="image/*" data-up="avatar" ${busy ? 'disabled' : ''} hidden></label>
            ${u.avatarUrl ? html`<button class="btn btn-sm btn-ghost" data-remove="avatar" type="button">${icon('trash')} إزالة الصورة</button>` : ''}
            ${busy === 'avatar' ? html`<span class="hint">جارٍ الرفع…</span>` : ''}
          </div></div></div>
      <div class="col" style="margin-top:20px;gap:16px">
        <form class="card" id="pf"><h2 class="h3">بياناتي</h2>
          <div class="field" style="margin-top:12px"><label>اسم العرض</label><input class="input" name="displayName" value="${u.displayName}" maxlength="30"></div>
          <div class="field"><label>النبذة الشخصية</label><textarea class="input" name="bio" maxlength="200">${u.bio}</textarea></div>
          <p class="error-text" id="perr"></p><button class="btn btn-primary" type="submit">حفظ</button></form>
        <section class="card"><h2 class="h3">مساحة الحب</h2>
          ${S.session?.status === 'active' ? html`<p class="muted" style="margin:8px 0">لديك جلسة نشطة.</p><a class="btn btn-primary" href="#/space">فتح مساحة الحب</a>` :
            S.session?.status === 'pending' ? html`<p class="muted" style="margin:8px 0">دعوتك بانتظار الانضمام${S.session.code ? html` · الرمز <b dir="ltr">${S.session.code}</b>` : ''}.</p><a class="btn btn-primary" href="#/create">إدارة الدعوة</a>` :
              html`<p class="muted" style="margin:8px 0">أنشئ جلسة خاصة أو انضم إلى جلسة باستخدام رمز دعوة.</p><div class="row wrap"><a class="btn btn-primary" href="#/create">إنشاء جلسة</a><a class="btn" href="#/join">الانضمام إلى جلسة</a></div>`}
        </section>
        <div class="card"><h2 class="h3">إحصائيات الألعاب</h2><div class="stat-grid" style="margin:12px 0"><div class="stat"><b>${st.played}</b><span>لُعبت</span></div><div class="stat"><b>${st.wins}</b><span>فوز</span></div><div class="stat"><b>${st.draws}</b><span>تعادل</span></div></div>
          ${Object.entries(st.byGame).map(([k, g]) => html`<div class="row"><span class="spacer">${GAME_META[k]?.name || k}</span><span class="muted">${g.wins} فوز من ${g.played}</span></div>`)}</div>
        <div class="card"><h2 class="h3">الإنجازات والشارات</h2><div class="ach-grid" style="margin-top:12px">${prof.achievements.map((a) => html`<div class="ach ${a.earnedAt ? '' : 'locked'}">${icon(a.icon)}<b>${a.title}</b><div class="hint">${a.description}</div></div>`)}</div></div>
        <div class="card"><button class="btn btn-danger" data-logout type="button">${icon('logout')} تسجيل الخروج</button></div>
      </div>`).s;
  };
  draw();
  const applyProfile = (p) => {
    prof = p;
    S.user = { ...S.user, ...p.user };
    bus.emit('profile', S.user);
  };

  on(el, 'change', '[data-up]', async (input) => {
    const f = input.files[0]; input.value = '';
    if (!f) return;
    if (busy) return toast('انتظر حتى ينتهي الإجراء الحالي', 'bad');
    if (!f.type.startsWith('image/')) return toast('اختر ملف صورة', 'bad');
    const kind = input.dataset.up;
    busy = kind;
    const prev = URL.createObjectURL(f);
    const preview = modal(html`<div class="col" style="gap:14px;max-width:440px">
      <h2 class="h3">${kind === 'cover' ? 'معاينة صورة الخلفية' : 'معاينة الصورة الشخصية'}</h2>
      <div class="profile-image-preview ${kind === 'avatar' ? 'avatar-preview' : ''}">
        <img src="${prev}" alt="${kind === 'cover' ? 'معاينة صورة الخلفية' : 'معاينة الصورة الشخصية'}">
      </div>
      <p class="hint">ستُضغط الصورة وتُحفظ في ملفك الشخصي بعد التأكيد.</p>
      <p class="error-text" data-preview-error role="alert"></p>
      <div class="row"><button class="btn btn-primary spacer" type="button" data-preview-save>حفظ الصورة</button><button class="btn spacer" type="button" data-preview-cancel>إلغاء</button></div>
    </div>`, { onClose: () => { busy = null; URL.revokeObjectURL(prev); } });
    preview.el.querySelector('[data-preview-cancel]').onclick = () => preview.close();
    preview.el.querySelector('[data-preview-save]').onclick = async (buttonEvent) => {
      if (busy !== kind || preview.el.querySelector('[data-preview-save]').disabled) return;
      const save = buttonEvent.currentTarget;
      save.disabled = true;
      preview.el.querySelector('[data-preview-cancel]').disabled = true;
      try {
        applyProfile(await api.upload(`/api/profile/${kind}`, f));
        toast(kind === 'cover' ? 'تم تحديث صورة الخلفية' : 'تم تحديث الصورة الشخصية', 'good');
        preview.close();
        draw();
      } catch (error) {
        preview.el.querySelector('[data-preview-error]').textContent = error.message;
        save.disabled = false;
        preview.el.querySelector('[data-preview-cancel]').disabled = false;
      }
    };
  });
  on(el, 'click', '[data-remove]', async (b) => {
    const kind = b.dataset.remove;
    if (!(await confirmBox(kind === 'cover' ? 'إزالة صورة الخلفية؟' : 'إزالة الصورة الشخصية؟', 'يمكنك إضافة صورة جديدة في أي وقت.', { ok: 'إزالة', danger: true }))) return;
    try { applyProfile(await api.post(`/api/profile/${kind}/remove`)); toast('تمت الإزالة', 'good'); draw(); } catch (e) { toast(e.message, 'bad'); }
  });
  el.addEventListener('submit', async (e) => {
    if (e.target.id !== 'pf') return;
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    try { applyProfile(await api.patch('/api/profile', d)); toast('تم الحفظ', 'good'); draw(); } catch (ex) { el.querySelector('#perr').textContent = ex.message; }
  });
  on(el, 'click', '[data-logout]', async () => {
    if (!(await confirmBox('تسجيل الخروج؟', 'يمكنك العودة في أي وقت.', { ok: 'خروج' }))) return;
    try {
      await api.post('/api/auth/logout');
      disconnectSocket(); S.user = null; S.session = null; go('/');
    } catch (error) { toast(error.message, 'bad'); }
  });
}
