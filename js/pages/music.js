import { S, bus } from '../state.js';
import { api } from '../api.js';
import { emitAck } from '../socket.js';
import { html, icon, toast, confirmBox } from '../lib/dom.js';
import { getLang, t } from '../i18n.js';

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const FILE_ACCEPT = '.mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/mp4,audio/x-m4a';
const trackCount = (n) => getLang() === 'en' ? `${n} ${n === 1 ? 'track' : 'tracks'}` : `${n} ملف`;

export async function mount(el, { session }) {
  const tracks = new Map();
  let queue = [];
  let queueUrls = [];
  let queueIndex = 0;
  let selectedId = null;
  let uploading = false;
  let alive = true;

  el.innerHTML = html`
    <section class="music-page">
      <header class="row wrap music-head">
        <div class="spacer"><h1 class="h2">${t('مكتبة الموسيقى')}</h1><p class="muted">${t('اختارا أغانيكما، استمعا للمعاينة، ثم أرسلاها لبعضكما.')}</p></div>
        <label class="btn btn-primary music-pick">${icon('plus')} ${t('إضافة ملفات موسيقى')}
          <input type="file" data-music-file accept="${FILE_ACCEPT}" multiple hidden>
        </label>
      </header>
      <p class="hint">${t('يمكن اختيار عدة ملفات MP3 أو WAV أو M4A. الحد الأقصى لكل ملف 4 ميجابايت. لن يبدأ أي ملف تلقائيًا.')}</p>
      <section class="card music-preview" aria-label="${t('معاينة الموسيقى')}">
        <div class="music-art" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
        <div class="spacer music-preview-info"><b data-preview-title>${t('اختاري ملفًا لمعاينته')}</b><span class="hint">${t('المعاينة خاصة بهذا الجهاز حتى تضغطي إرسال')}</span></div>
        <audio data-preview controls preload="none"></audio>
      </section>
      <section class="card music-queue" data-queue-box hidden>
        <div class="row wrap"><h2 class="h3 spacer">${t('قائمة الملفات المحددة')}</h2><button class="btn btn-primary btn-sm" data-upload>${t('إرسال الملفات للشريك')}</button></div>
        <div class="music-track-list" data-queue-list></div>
      </section>
      <section class="music-upload" data-upload-status hidden aria-live="polite">
        <div class="progress"><i data-progress></i></div><p class="hint" data-progress-text></p>
      </section>
      <section class="card music-library">
        <div class="row"><h2 class="h3 spacer">${t('الموسيقى المشتركة')}</h2><span class="hint" data-count>${trackCount(0)}</span></div>
        <p class="hint">${t('الملفات المرسلة محفوظة في رسائل الجلسة، ويمكن حذف الملف الذي أرسلته.')}</p>
        <div class="music-track-list" data-track-list><div class="spinner"></div></div>
      </section>
    </section>`.s;

  const $ = (selector) => el.querySelector(selector);
  const audio = $('[data-preview]');
  const previewTitle = $('[data-preview-title]');

  function revokeQueueUrls() {
    queueUrls.forEach((url) => URL.revokeObjectURL(url));
    queueUrls = [];
  }
  function chooseQueue(index) {
    if (!queue[index] || !queueUrls[index]) return;
    queueIndex = index;
    audio.pause();
    audio.src = queueUrls[index];
    audio.dataset.trackId = `local-${index}`;
    previewTitle.textContent = queue[index].name;
    renderQueue();
  }
  function renderQueue() {
    const box = $('[data-queue-box]');
    box.hidden = !queue.length;
    $('[data-upload]').disabled = uploading || !queue.length;
    $('[data-music-file]').disabled = uploading;
    $('[data-queue-list]').innerHTML = queue.map((file, i) => html`
      <button class="music-track ${i === queueIndex ? 'selected' : ''}" type="button" data-queue="${i}" ${uploading ? 'disabled' : ''}>
        <span class="music-track-art">${icon('music')}</span><span class="music-track-text"><b>${file.name}</b><small>${(file.size / (1024 * 1024)).toFixed(2)} MB · ${t('معاينة قبل الإرسال')}</small></span>
      </button>`).join('');
  }
  function renderTracks() {
    const list = $('[data-track-list]');
    const ordered = [...tracks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    $('[data-count]').textContent = trackCount(ordered.length);
    if (!ordered.some((track) => track.id === selectedId)) selectedId = ordered[0]?.id || null;
    const selected = ordered.find((track) => track.id === selectedId);
    if (selected && audio.dataset.trackId !== selected.id) {
      audio.pause();
      audio.src = selected.attachment.url;
      audio.dataset.trackId = selected.id;
      previewTitle.textContent = selected.body || t('موسيقى مشتركة');
      audio.load();
    } else if (!selected && audio.dataset.trackId && !String(audio.dataset.trackId).startsWith('local-')) {
      audio.pause();
      audio.removeAttribute('src');
      delete audio.dataset.trackId;
      previewTitle.textContent = queue.length ? queue[queueIndex].name : t('اختاري ملفًا لمعاينته');
    }
    if (!ordered.length) {
      list.innerHTML = html`<div class="empty">${t('لا توجد موسيقى مرسلة بعد. أضيفي ملفات لتشاركيها مع الشريك.')}</div>`.s;
      return;
    }
    list.innerHTML = ordered.map((track) => html`
      <div class="music-track ${track.id === selectedId ? 'selected' : ''}">
        <button class="music-track-select" type="button" data-track="${track.id}" aria-label="${t('اختيار')} ${track.body || t('موسيقى مشتركة')}">
          <span class="music-track-art">${icon('music')}</span>
          <span class="music-track-text"><b>${track.body || t('موسيقى مشتركة')}</b><small>${track.senderId === S.user.id ? t('أرسلتها أنت') : `${t('أرسلها')} ${S.session.partner.displayName}`} · ${new Date(track.createdAt).toLocaleDateString()}</small></span>
        </button>
        ${track.senderId === S.user.id ? html`<button class="btn btn-icon btn-ghost btn-sm" type="button" data-delete-track="${track.id}" aria-label="${t('حذف الملف')}">${icon('trash')}</button>` : ''}
      </div>`).join('');
  }
  function addTrack(message) {
    if (message?.kind !== 'audio' || !message.attachment?.url) return;
    tracks.set(message.id, message);
    if (!selectedId) selectedId = message.id;
    renderTracks();
  }
  function setUploadProgress(percent, message) {
    if (!alive) return;
    $('[data-upload-status]').hidden = false;
    $('[data-progress]').style.width = `${Math.max(0, Math.min(100, percent))}%`;
    $('[data-progress-text]').textContent = message;
  }

  el.addEventListener('change', (event) => {
    if (!event.target.matches('[data-music-file]')) return;
    revokeQueueUrls();
    queue = [...event.target.files];
    event.target.value = '';
    queueIndex = 0;
    queueUrls = queue.map((file) => URL.createObjectURL(file));
    if (queue.length) chooseQueue(0);
    renderQueue();
  });
  el.addEventListener('click', async (event) => {
    const queueButton = event.target.closest('[data-queue]');
    if (queueButton) { chooseQueue(Number(queueButton.dataset.queue)); return; }
    if (event.target.closest('[data-upload]')) {
      if (uploading || !queue.length) return;
      uploading = true;
      renderQueue();
      const batch = [...queue];
      const totalBytes = batch.reduce((sum, file) => sum + (file.size <= MAX_FILE_BYTES ? file.size : 0), 0);
      let completedBytes = 0;
      let sent = 0;
      const failures = [];
      for (const file of batch) {
        if (file.size > MAX_FILE_BYTES) {
          failures.push(`${file.name}: ${t('تجاوز الملف 4 ميجابايت')}`);
          continue;
        }
        try {
          setUploadProgress(totalBytes ? (completedBytes / totalBytes) * 100 : 0, `${t('جارٍ رفع')} ${file.name} — 0%`);
          const result = await api.upload(`/api/sessions/${session.id}/upload`, file, {
            fileName: file.name,
            onProgress: (percent) => setUploadProgress(
              totalBytes ? ((completedBytes + (file.size * percent / 100)) / totalBytes) * 100 : 100,
              `${t('جارٍ رفع')} ${file.name} — ${percent}%`,
            ),
          });
          addTrack(result.message);
          sent++;
        } catch (error) {
          failures.push(`${file.name}: ${error.message}`);
        }
        completedBytes += file.size;
      }
      uploading = false;
      if (alive) {
        revokeQueueUrls();
        queue = [];
        if (audio.dataset.trackId?.startsWith('local-')) {
          audio.pause();
          audio.removeAttribute('src');
          delete audio.dataset.trackId;
          previewTitle.textContent = t('اختاري ملفًا لمعاينته');
        }
        renderQueue();
        $('[data-upload-status]').hidden = true;
        if (sent) toast(sent === 1 ? t('تم إرسال ملف موسيقى للشريك') : `${sent} ${t('ملفات موسيقى للشريك')}`, 'good');
        if (failures.length) toast(failures[0], 'bad');
      }
      return;
    }
    const trackButton = event.target.closest('[data-track]');
    if (trackButton) {
      selectedId = trackButton.dataset.track;
      renderTracks();
      return;
    }
    const deleteButton = event.target.closest('[data-delete-track]');
    if (deleteButton) {
      const id = deleteButton.dataset.deleteTrack;
      if (!(await confirmBox(t('حذف ملف الموسيقى؟'), t('سيُحذف الملف من رسائل الجلسة عند الطرفين.'), { ok: t('حذف'), danger: true }))) return;
      try { await emitAck('chat:delete', { id }); } catch (error) { toast(error.message, 'bad'); }
    }
  });

  const offs = [
    bus.on('chat:message', addTrack),
    bus.on('chat:deleted', ({ id }) => { tracks.delete(id); renderTracks(); }),
  ];
  try {
    const { messages } = await api.get(`/api/sessions/${session.id}/music`);
    if (!alive) return { destroy() {} };
    messages.forEach(addTrack);
    renderTracks();
  } catch (error) {
    if (!alive) return { destroy() {} };
    $('[data-track-list]').innerHTML = '';
    toast(error.message, 'bad');
  }

  return {
    destroy() {
      alive = false;
      offs.forEach((off) => off());
      audio.pause();
      revokeQueueUrls();
    },
  };
}
