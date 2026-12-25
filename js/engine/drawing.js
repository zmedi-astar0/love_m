// بروتوكول رسم مشترك بين ألعاب الرسم الثلاث. الإحداثيات مُطبَّعة بين 0 و1.
// action: {type:'draw', id, c, w, e, pts:[x,y,...]} يضيف نقاطًا لخط، 'undo' يحذف آخر خط لك، 'clear' يمسح اللوحة.
import { GameError } from './util.js';

const MAX_STROKES = 600;
const MAX_POINTS = 6000;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const TOOLS = new Set(['brush', 'pencil', 'eraser', 'bucket', 'line', 'rect', 'ellipse', 'triangle', 'polygon', 'arrow', 'text']);

export function applyDraw(strokes, uid, a, layers = []) {
  if (!Array.isArray(layers)) throw new GameError('طبقات الرسم غير صالحة');
  if (!layers.length) layers.push({ id: 'layer-base', uid: null, name: 'الطبقة 1', visible: true, opacity: 1 });
  if (a.type === 'layer') {
    const ownLayer = layers.find((layer) => layer.id === a.id && (layer.uid === uid || layer.uid === null));
    if (a.operation === 'add') {
      const layer = a.layer;
      if (layers.length >= 12 || !layer || typeof layer.id !== 'string' || !layer.id || layers.some((item) => item.id === layer.id)) {
        throw new GameError('لا يمكن إضافة هذه الطبقة');
      }
      layers.push({
        id: layer.id.slice(0, 40), uid, name: String(layer.name || 'طبقة جديدة').slice(0, 40),
        visible: true, opacity: 1,
      });
    } else if (a.operation === 'update') {
      if (!ownLayer) throw new GameError('لا يمكنك تعديل هذه الطبقة');
      ownLayer.visible = a.layer?.visible !== false;
      ownLayer.opacity = Math.min(1, Math.max(0, Number(a.layer?.opacity) || 0));
    } else if (a.operation === 'move') {
      if (!ownLayer || !Number.isInteger(a.to) || a.to < 0 || a.to >= layers.length) throw new GameError('ترتيب الطبقة غير صالح');
      layers.splice(layers.indexOf(ownLayer), 1);
      layers.splice(a.to, 0, ownLayer);
    } else if (a.operation === 'delete') {
      if (!ownLayer || ownLayer.id === 'layer-base' || layers.length <= 1) throw new GameError('لا يمكن حذف هذه الطبقة');
      layers.splice(layers.indexOf(ownLayer), 1);
      const removed = strokes.filter((stroke) => stroke.layerId === ownLayer.id).map((stroke) => stroke.id);
      for (let i = strokes.length - 1; i >= 0; i--) if (strokes[i].layerId === ownLayer.id) strokes.splice(i, 1);
      return { silent: true, event: { type: 'layers', layers: layers.map((layer) => ({ ...layer })), removed } };
    } else {
      throw new GameError('عملية الطبقة غير صالحة');
    }
    return { silent: true, event: { type: 'layers', layers: layers.map((layer) => ({ ...layer })), removed: [] } };
  }
  if (a.type === 'draw') {
    const id = String(a.id || '').slice(0, 40);
    if (!id) throw new GameError('خط غير صالح');
    let s = strokes.find((x) => x.id === id);
    if (!s) {
      if (strokes.length >= MAX_STROKES) throw new GameError('وصلت للحد الأقصى من الخطوط');
      const layerId = String(a.layerId || 'layer-base').slice(0, 40);
      const layer = layers.find((item) => item.id === layerId);
      if (!layer || (layer.uid && layer.uid !== uid)) throw new GameError('طبقة الرسم غير صالحة');
      const requestedTool = TOOLS.has(a.tool) ? a.tool : 'brush';
      if (a.image !== undefined && (typeof a.image !== 'string' || a.image.length > 650_000
        || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(a.image))) throw new GameError('صورة التعبئة غير صالحة');
      if (requestedTool === 'bucket' && !a.image) throw new GameError('صورة التعبئة مطلوبة');
      const image = a.image || '';
      s = {
        id, uid, c: COLOR.test(a.c) ? a.c : '#ffffff',
        w: Math.min(48, Math.max(1, Number(a.w) || 4)), e: !!a.e,
        tool: requestedTool,
        opacity: Math.min(1, Math.max(.05, Number(a.opacity) || 1)),
        hardness: Math.min(1, Math.max(0, Number(a.hardness) || 0)),
        fill: !!a.fill, layerId, text: typeof a.text === 'string' ? a.text.slice(0, 120) : '', image, p: [],
      };
      strokes.push(s);
    }
    if (s.uid !== uid) throw new GameError('لا يمكنك تعديل خط غيرك');
    const added = [];
    for (const v of Array.isArray(a.pts) ? a.pts.slice(0, 200) : []) {
      if (s.p.length >= MAX_POINTS) break;
      const n = Math.min(1, Math.max(0, Number(v) || 0));
      s.p.push(n);
      added.push(Math.round(n * 10000) / 10000);
    }
    const { p, ...stroke } = s;
    return { silent: true, event: { type: 'draw', stroke, pts: added } };
  }
  if (a.type === 'undo') {
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (strokes[i].uid === uid) {
        const [r] = strokes.splice(i, 1);
        return { silent: true, event: { type: 'undo', id: r.id } };
      }
    }
    return { silent: true };
  }
  if (a.type === 'clear') {
    strokes.length = 0;
    return {}; // بث كامل للحالة
  }
  return null;
}
