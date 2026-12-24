// دعوات الألعاب وإشعارات المغادرة تعمل في جميع صفحات الجلسة.
import { S, bus } from './state.js';
import { emitAck } from './socket.js';
import { html, icon, toast, modal } from './lib/dom.js';
import { go } from './router.js';
import { t } from './i18n.js';

const seen = new Set();
let open = null; let status = null;
const partnerName = () => S.session?.partner?.displayName || t('شريكك');
const dismiss = () => { const current = open; open = null; current?.close(); };

function show({ id, roomId, key, name, from }) {
  const inviteId = id || roomId;
  if (!inviteId || seen.has(inviteId) || S.session?.isOwner) return;
  seen.add(inviteId);
  dismiss();
  const title = name || (S.config?.games || []).find((game) => game.key === key)?.name || key;
  let timer;
  const dialog = modal(html`<div class="center invite-pop"><div class="invite-art">${icon('gamepad')}</div>
    <p class="muted">${from || partnerName()} ${t('يدعوك للعب')}</p><h2 class="h2">${t(title)}</h2>
    <div class="row" style="margin-top:20px"><button class="btn btn-primary spacer" data-yes>${t('قبول')}</button><button class="btn spacer" data-no>${t('رفض')}</button></div></div>`,
  { onClose: () => clearTimeout(timer) });
  open = dialog;
  timer = setTimeout(dismiss, 60000);
  dialog.el.querySelector('[data-yes]').onclick = () => { dismiss(); go('/space/play'); };
  dialog.el.querySelector('[data-no]').onclick = () => {
    dismiss();
    emitAck('game:decline').catch((error) => toast(error.message, 'bad'));
  };
}

bus.on('game:invite', show);
bus.on('game:state', (room) => { status = room?.status || null; });
bus.on('game:closed', () => { status = null; dismiss(); });
bus.on('game:declined', () => toast(`${partnerName()} ${t('رفض الدعوة')}`));
bus.on('game:left', () => toast(`${partnerName()} ${t('غادر اللعبة، ويمكنه العودة إليها')}`));
bus.on('presence', (online) => { if (!online && status === 'playing') toast(`${t('انقطع اتصال')} ${partnerName()}`, 'bad'); });
bus.on('socket:connect', async () => {
  if (S.session?.isOwner) return;
  try {
    const { room } = await emitAck('game:snapshot');
    if (room?.status === 'waiting') show(room);
  } catch { /* تُعاد المحاولة عند الاتصال التالي */ }
});
