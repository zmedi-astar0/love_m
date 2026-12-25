// لوحة الرسم المشتركة بين ألعاب الرسم. الإحداثيات المرسلة مُطبَّعة بين 0 و1.
import { uid as newId, html, toast } from './dom.js';

const PAPER = '#fffdf8';
const COLORS = ['#1b1b24', '#e5334f', '#ff8a2a', '#f6c426', '#2fb56a', '#2a8cff', '#7a4dff', '#ff6fb1'];
const TOOLS = ['brush', 'pencil', 'eraser', 'bucket', 'picker', 'line', 'rect', 'ellipse', 'triangle', 'polygon', 'arrow', 'text', 'hand'];
const clamp = (n, min, max) => Math.min(max, Math.max(min, Number(n) || 0));
const defaultLayer = () => ({ id: 'layer-base', uid: null, name: 'الطبقة 1', visible: true, opacity: 1 });
const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export function createBoard(el, { me, onDraw, readonly = false, tools = true }) {
  el.innerHTML = html`<div class="board">
    ${tools ? html`<div class="board-tools">
      <div class="board-tool-group" role="toolbar" aria-label="أدوات الرسم">
        ${TOOLS.map((tool) => html`<button class="btn btn-sm board-tool" type="button" data-tool="${tool}" title="${tool}" aria-label="${tool}">${{
          brush: 'فرشاة', pencil: 'قلم', eraser: 'ممحاة', bucket: 'تعبئة', picker: 'قطّارة',
          line: 'خط', rect: 'مستطيل', ellipse: 'بيضاوي', triangle: 'مثلث', polygon: 'مضلع',
          arrow: 'سهم', text: 'نص', hand: 'تحريك',
        }[tool]}</button>`)}
      </div>
      <div class="board-tool-group board-colors">
        ${COLORS.map((c) => html`<button class="swatch" type="button" data-color="${c}" style="background:${c}" aria-label="لون ${c}"></button>`)}
        <input type="color" id="bcolor" value="${COLORS[0]}" aria-label="اختيار اللون">
        <input class="input board-hex" id="bhex" value="${COLORS[0]}" maxlength="7" aria-label="كود اللون HEX">
      </div>
      <div class="board-tool-group board-adjust">
        <label>الحجم <input type="range" min="1" max="48" value="6" id="bw" aria-label="حجم الأداة"><output id="bw-out">6</output></label>
        <label>الشفافية <input type="range" min="5" max="100" value="100" id="bo" aria-label="شفافية الأداة"><output id="bo-out">100%</output></label>
        <label>النعومة <input type="range" min="0" max="100" value="75" id="bh" aria-label="نعومة الحواف"><output id="bh-out">75%</output></label>
        <label class="board-fill-option"><input type="checkbox" id="bfill"> تعبئة الأشكال</label>
      </div>
      <div class="board-tool-group">
        <button class="btn btn-icon btn-sm" type="button" data-act="undo" aria-label="تراجع" title="تراجع (Ctrl+Z)">↶</button>
        <button class="btn btn-icon btn-sm" type="button" data-act="redo" aria-label="إعادة" title="إعادة (Ctrl+Y)">↷</button>
        <button class="btn btn-icon btn-sm" type="button" data-act="clear" aria-label="مسح اللوحة" title="مسح اللوحة">مسح</button>
        <button class="btn btn-sm" type="button" data-act="download" aria-label="تنزيل صورة PNG">تنزيل PNG</button>
      </div>
      <div class="board-tool-group board-layers">
        <label>الطبقات <select id="blayers" class="input" aria-label="الطبقة النشطة"></select></label>
        <button class="btn btn-sm" type="button" data-act="layer-add" aria-label="إضافة طبقة">＋ طبقة</button>
        <button class="btn btn-sm" type="button" data-act="layer-visible" aria-label="إخفاء أو إظهار الطبقة">إظهار</button>
        <button class="btn btn-sm" type="button" data-act="layer-up" aria-label="رفع الطبقة">↑</button>
        <button class="btn btn-sm" type="button" data-act="layer-down" aria-label="خفض الطبقة">↓</button>
        <button class="btn btn-sm" type="button" data-act="layer-delete" aria-label="حذف الطبقة">حذف</button>
      </div>
      <div class="board-tool-group board-zoom">
        <button class="btn btn-icon btn-sm" type="button" data-act="zoom-out" aria-label="تصغير">−</button>
        <label>تكبير <input type="range" min="50" max="200" value="100" id="bz" aria-label="تكبير اللوحة"></label>
        <output id="bz-out">100%</output>
        <button class="btn btn-icon btn-sm" type="button" data-act="zoom-in" aria-label="تكبير">＋</button>
      </div>
    </div>` : ''}
    <div class="board-viewport"><canvas width="800" height="600" class="board-canvas" aria-label="لوحة الرسم"></canvas></div>
  </div>`.s;
  const canvas = el.querySelector('canvas'); const ctx = canvas.getContext('2d');
  let strokes = []; let layers = [defaultLayer()]; let activeLayer = layers[0].id;
  let color = COLORS[0]; let width = 6; let opacity = 1; let hardness = .75;
  let tool = 'brush'; let fillShapes = false; let ro = readonly; let cur = null; let buf = [];
  let pan = { x: 0, y: 0 }; let zoom = 1; let dragPan = null; let flushT = null;
  const redoStack = []; const imageCache = new Map(); const layerCanvases = new Map();
  const control = (selector) => el.querySelector(selector);

  function ensureStrokeLayers(list = strokes) {
    for (const stroke of list) {
      const id = stroke.layerId || 'layer-base';
      if (!layers.some((layer) => layer.id === id)) {
        layers.push({ id, uid: stroke.uid, name: `الطبقة ${layers.length + 1}`, visible: true, opacity: 1 });
      }
    }
    if (!layers.length) layers = [defaultLayer()];
    if (!layers.some((layer) => layer.id === activeLayer)) activeLayer = layers.at(-1).id;
  }
  function paintLayerPicker() {
    const select = control('#blayers');
    if (!select) return;
    select.innerHTML = '';
    layers.forEach((layer) => {
      const option = document.createElement('option');
      option.value = layer.id;
      option.textContent = `${layer.visible ? '' : '◌ '}${layer.name}${layer.uid === me ? '' : ' · مشتركة'}`;
      select.appendChild(option);
    });
    select.value = activeLayer;
    const layer = layers.find((item) => item.id === activeLayer);
    const visibility = control('[data-act="layer-visible"]');
    if (visibility) visibility.textContent = layer?.visible ? 'إخفاء' : 'إظهار';
    const canManage = layer?.uid === me || layer?.uid === null;
    for (const action of ['layer-visible', 'layer-up', 'layer-down']) {
      const button = control(`[data-act="${action}"]`);
      if (button) button.disabled = !canManage;
    }
    const remove = control('[data-act="layer-delete"]');
    if (remove) remove.disabled = !canManage || layer?.id === 'layer-base' || layers.length <= 1;
  }
  function paintPath(target, stroke) {
    const points = stroke.p || [];
    const x1 = (points[0] || 0) * canvas.width; const y1 = (points[1] || 0) * canvas.height;
    const x2 = (points[2] ?? points[0] ?? 0) * canvas.width; const y2 = (points[3] ?? points[1] ?? 0) * canvas.height;
    const strokeColor = stroke.e ? '#000' : stroke.c || COLORS[0];
    target.save();
    target.globalAlpha = clamp(stroke.opacity ?? 1, 0.05, 1);
    target.globalCompositeOperation = stroke.e ? 'destination-out' : 'source-over';
    target.strokeStyle = strokeColor; target.fillStyle = strokeColor;
    target.lineWidth = Math.max(1, Number(stroke.w) || 1) * (stroke.tool === 'pencil' ? .65 : 1);
    target.lineCap = 'round'; target.lineJoin = 'round';
    target.shadowColor = strokeColor;
    target.shadowBlur = stroke.e ? 0 : target.lineWidth * (1 - clamp(stroke.hardness ?? 1, 0, 1));
    if (stroke.image) {
      let img = imageCache.get(stroke.id);
      if (!img) {
        img = new Image(); imageCache.set(stroke.id, img);
        img.onload = () => redraw();
        img.src = stroke.image;
      }
      if (img.complete && img.naturalWidth) target.drawImage(img, 0, 0, canvas.width, canvas.height);
    } else if (stroke.tool === 'text') {
      target.shadowBlur = 0;
      target.font = `${Math.max(12, (Number(stroke.w) || 6) * 3)}px sans-serif`;
      target.textBaseline = 'top';
      target.fillText(String(stroke.text || ''), x1, y1, canvas.width - x1);
    } else if (['line', 'rect', 'ellipse', 'triangle', 'polygon', 'arrow'].includes(stroke.tool)) {
      target.beginPath();
      if (stroke.tool === 'line') {
        target.moveTo(x1, y1); target.lineTo(x2, y2);
      } else if (stroke.tool === 'rect') {
        target.rect(x1, y1, x2 - x1, y2 - y1);
      } else if (stroke.tool === 'ellipse') {
        target.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.max(1, Math.abs(x2 - x1) / 2), Math.max(1, Math.abs(y2 - y1) / 2), 0, 0, Math.PI * 2);
      } else if (stroke.tool === 'arrow') {
        const angle = Math.atan2(y2 - y1, x2 - x1); const size = Math.max(10, target.lineWidth * 3);
        target.beginPath(); target.moveTo(x1, y1); target.lineTo(x2, y2);
        target.moveTo(x2, y2);
        target.lineTo(x2 - size * Math.cos(angle - Math.PI / 6), y2 - size * Math.sin(angle - Math.PI / 6));
        target.moveTo(x2, y2);
        target.lineTo(x2 - size * Math.cos(angle + Math.PI / 6), y2 - size * Math.sin(angle + Math.PI / 6));
      } else {
        const left = Math.min(x1, x2); const top = Math.min(y1, y2);
        const w = Math.max(1, Math.abs(x2 - x1)); const h = Math.max(1, Math.abs(y2 - y1));
        const count = stroke.tool === 'triangle' ? 3 : 6;
        for (let i = 0; i < count; i++) {
          const angle = -Math.PI / 2 + (Math.PI * 2 * i) / count;
          const x = left + w / 2 + Math.cos(angle) * w / 2;
          const y = top + h / 2 + Math.sin(angle) * h / 2;
          if (i === 0) target.moveTo(x, y); else target.lineTo(x, y);
        }
        target.closePath();
      }
      if (stroke.fill && stroke.tool !== 'line' && stroke.tool !== 'arrow') target.fill();
      target.stroke();
    } else {
      const points = stroke.p || [];
      if (points.length >= 2) {
        target.beginPath(); target.moveTo(points[0] * canvas.width, points[1] * canvas.height);
        for (let i = 2; i < points.length; i += 2) target.lineTo(points[i] * canvas.width, points[i + 1] * canvas.height);
        target.stroke();
        if (points.length === 2) target.fillRect(points[0] * canvas.width, points[1] * canvas.height, 1, 1);
      }
    }
    target.restore();
  }
  function drawStroke(target, stroke) {
    const layer = layers.find((item) => item.id === (stroke.layerId || 'layer-base'));
    if (layer && !layer.visible) return;
    paintPath(target, stroke);
  }
  function redraw(preview = null) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = PAPER; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ensureStrokeLayers();
    for (const layer of layers) {
      let surface = layerCanvases.get(layer.id);
      if (!surface) {
        surface = document.createElement('canvas');
        surface.width = canvas.width; surface.height = canvas.height;
        layerCanvases.set(layer.id, surface);
      }
      const layerCtx = surface.getContext('2d');
      layerCtx.clearRect(0, 0, canvas.width, canvas.height);
      if (!layer.visible) continue;
      strokes.filter((stroke) => (stroke.layerId || 'layer-base') === layer.id).forEach((stroke) => drawStroke(layerCtx, stroke));
      ctx.save(); ctx.globalAlpha = clamp(layer.opacity ?? 1, 0, 1); ctx.drawImage(surface, 0, 0); ctx.restore();
    }
    if (preview) {
      const layer = layers.find((item) => item.id === (preview.layerId || activeLayer));
      if (layer?.visible) paintPath(ctx, preview);
    }
    paintLayerPicker();
  }
  function sendPoints(stroke, points) {
    if (!points.length) return;
    onDraw?.({
      type: 'draw', id: stroke.id, c: stroke.c, w: stroke.w, e: stroke.e,
      tool: stroke.tool, opacity: stroke.opacity, hardness: stroke.hardness,
      fill: stroke.fill, layerId: stroke.layerId, text: stroke.text, image: stroke.image, pts: points,
    });
  }
  function flush() {
    if (!cur || !buf.length) return;
    const points = buf.splice(0);
    for (let i = 0; i < points.length; i += 200) sendPoints(cur, points.slice(i, i + 200));
  }
  function applyZoom(value) {
    zoom = clamp(value, .5, 2);
    canvas.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
    const slider = control('#bz'); if (slider) slider.value = String(Math.round(zoom * 100));
    const output = control('#bz-out'); if (output) output.value = `${Math.round(zoom * 100)}%`;
  }
  function setTool(next) {
    if (!TOOLS.includes(next)) return;
    tool = next;
    el.querySelectorAll('[data-tool]').forEach((button) => button.classList.toggle('btn-primary', button.dataset.tool === tool));
    canvas.style.cursor = tool === 'hand' ? 'grab' : tool === 'text' ? 'text' : 'crosshair';
  }
  function relativePoint(event) {
    const rect = canvas.getBoundingClientRect();
    return [
      clamp((event.clientX - rect.left) / rect.width, 0, 1),
      clamp((event.clientY - rect.top) / rect.height, 0, 1),
    ];
  }
  async function fillRegion(x, y) {
    redraw();
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const source = image.data; const pixelCount = canvas.width * canvas.height;
    const start = (Math.floor(y * canvas.height) * canvas.width + Math.floor(x * canvas.width)) * 4;
    const target = [source[start], source[start + 1], source[start + 2], source[start + 3]];
    const replacement = hexRgb(color);
    if (target.slice(0, 3).every((channel, i) => Math.abs(channel - replacement[i]) < 8)) return;
    const visited = new Uint8Array(pixelCount); const queue = new Int32Array(pixelCount);
    const pixels = new Uint8ClampedArray(source.length); let read = 0; let write = 0; let filled = 0;
    const seed = Math.floor(y * canvas.height) * canvas.width + Math.floor(x * canvas.width);
    queue[write++] = seed; visited[seed] = 1;
    while (read < write) {
      const index = queue[read++]; const at = index * 4;
      if (Math.abs(source[at] - target[0]) > 28 || Math.abs(source[at + 1] - target[1]) > 28
        || Math.abs(source[at + 2] - target[2]) > 28 || Math.abs(source[at + 3] - target[3]) > 28) continue;
      pixels[at] = replacement[0]; pixels[at + 1] = replacement[1]; pixels[at + 2] = replacement[2];
      pixels[at + 3] = 255;
      filled++;
      const column = index % canvas.width;
      const left = column > 0 ? index - 1 : -1;
      const right = column < canvas.width - 1 ? index + 1 : -1;
      const up = index - canvas.width; const down = index + canvas.width;
      if (left >= 0 && !visited[left]) { visited[left] = 1; queue[write++] = left; }
      if (right >= 0 && !visited[right]) { visited[right] = 1; queue[write++] = right; }
      if (up >= 0 && !visited[up]) { visited[up] = 1; queue[write++] = up; }
      if (down < pixelCount && !visited[down]) { visited[down] = 1; queue[write++] = down; }
    }
    if (!filled) return;
    const fillCanvas = document.createElement('canvas'); fillCanvas.width = canvas.width; fillCanvas.height = canvas.height;
    fillCanvas.getContext('2d').putImageData(new ImageData(pixels, canvas.width, canvas.height), 0, 0);
    const stroke = {
      id: newId().slice(0, 24), uid: me, c: color, w: width, e: false, tool: 'bucket',
      opacity, hardness, fill: false, layerId: activeLayer, p: [x, y], image: fillCanvas.toDataURL('image/png'),
    };
    if (stroke.image.length > 600_000) throw new Error('هذه المنطقة كبيرة جدًا للتعبئة والمزامنة');
    strokes.push(stroke); redoStack.length = 0; redraw(); sendPoints(stroke, stroke.p);
  }
  function begin(event) {
    if (ro) return;
    if (event.button !== undefined && event.button !== 0 && event.button !== 1) return;
    if (tool === 'hand' || event.button === 1 || event.shiftKey) {
      dragPan = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y, id: event.pointerId };
      canvas.setPointerCapture(event.pointerId); canvas.style.cursor = 'grabbing'; return;
    }
    const [x, y] = relativePoint(event);
    if (tool === 'picker') {
      const pixel = ctx.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data;
      color = `#${[pixel[0], pixel[1], pixel[2]].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
      const colorInput = control('#bcolor'); if (colorInput) colorInput.value = color;
      const hexInput = control('#bhex'); if (hexInput) hexInput.value = color;
      setTool('brush'); return;
    }
    if (tool === 'bucket') { fillRegion(x, y).catch((error) => toast(error.message, 'bad')); return; }
    if (tool === 'text') {
      const text = prompt('اكتب النص الذي تريد إضافته إلى اللوحة:')?.trim();
      if (!text) return;
      const stroke = { id: newId().slice(0, 24), uid: me, c: color, w: width, e: false, tool, opacity, hardness, fill: false, layerId: activeLayer, p: [x, y], text: text.slice(0, 120) };
      strokes.push(stroke); redoStack.length = 0; redraw(); sendPoints(stroke, stroke.p); return;
    }
    canvas.setPointerCapture(event.pointerId);
    cur = {
      id: newId().slice(0, 24), uid: me, c: color, w: width, e: tool === 'eraser',
      tool, opacity, hardness, fill: fillShapes, layerId: activeLayer, p: [x, y],
    };
    if (tool === 'brush' || tool === 'pencil' || tool === 'eraser') {
      strokes.push(cur); buf = [x, y]; flushT = setInterval(flush, 70);
    }
    redraw(tool === 'brush' || tool === 'pencil' || tool === 'eraser' ? null : cur);
  }
  function move(event) {
    if (dragPan?.id === event.pointerId) {
      pan = { x: dragPan.panX + event.clientX - dragPan.x, y: dragPan.panY + event.clientY - dragPan.y };
      canvas.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`; return;
    }
    if (!cur) return;
    const [x, y] = relativePoint(event);
    if (['brush', 'pencil', 'eraser'].includes(cur.tool)) {
      cur.p.push(x, y); buf.push(x, y); redraw();
      if (buf.length >= 160) flush();
    } else {
      cur.p[2] = x; cur.p[3] = y; redraw(cur);
    }
  }
  function end(event) {
    if (dragPan?.id === event.pointerId) { dragPan = null; canvas.style.cursor = tool === 'hand' ? 'grab' : 'crosshair'; return; }
    if (!cur) return;
    if (!['brush', 'pencil', 'eraser'].includes(cur.tool)) {
      strokes.push(cur); sendPoints(cur, cur.p);
    } else flush();
    clearInterval(flushT); flushT = null; cur = null; redoStack.length = 0; redraw();
  }
  canvas.addEventListener('pointerdown', begin);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.tabIndex = 0;
  canvas.style.touchAction = 'none';

  el.addEventListener('click', (event) => {
    const swatch = event.target.closest('[data-color]');
    if (swatch) {
      color = swatch.dataset.color; control('#bcolor').value = color; control('#bhex').value = color;
      el.querySelectorAll('.swatch').forEach((item) => item.classList.toggle('on', item === swatch));
    }
    const toolButton = event.target.closest('[data-tool]');
    if (toolButton) setTool(toolButton.dataset.tool);
    const action = event.target.closest('[data-act]');
    if (!action || ro) return;
    const layerIndex = layers.findIndex((layer) => layer.id === activeLayer);
    if (action.dataset.act === 'undo') {
      const index = strokes.map((stroke) => stroke.uid).lastIndexOf(me);
      if (index >= 0) { redoStack.push(strokes[index]); strokes.splice(index, 1); redraw(); onDraw?.({ type: 'undo' }); }
    } else if (action.dataset.act === 'redo') {
      const original = redoStack.pop();
      if (original) {
        const stroke = { ...original, id: newId().slice(0, 24), p: [...original.p] };
        strokes.push(stroke); redraw();
        for (let i = 0; i < stroke.p.length; i += 200) sendPoints(stroke, stroke.p.slice(i, i + 200));
      }
    } else if (action.dataset.act === 'download') {
      canvas.toBlob((blob) => {
        if (!blob) { toast('تعذّر تجهيز صورة اللوحة', 'bad'); return; }
        const url = URL.createObjectURL(blob); const link = document.createElement('a');
        link.href = url; link.download = 'love-space-drawing.png'; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }, 'image/png');
    } else if (action.dataset.act === 'clear') {
      strokes = []; redoStack.length = 0; redraw(); onDraw?.({ type: 'clear' });
    } else if (action.dataset.act === 'layer-add') {
      if (layers.length >= 12) return;
      const id = newId().slice(0, 24);
      const layer = { id, uid: me, name: `الطبقة ${layers.length + 1}`, visible: true, opacity: 1 };
      layers.push(layer); activeLayer = id; redraw(); onDraw?.({ type: 'layer', operation: 'add', layer });
    } else if (action.dataset.act === 'layer-visible' && (layers[layerIndex]?.uid === me || layers[layerIndex]?.uid === null)) {
      layers[layerIndex].visible = !layers[layerIndex].visible;
      redraw(); onDraw?.({ type: 'layer', operation: 'update', layer: layers[layerIndex] });
    } else if (action.dataset.act === 'layer-delete' && layers.length > 1 && layerIndex >= 0 && layers[layerIndex].uid === me && layers[layerIndex].id !== 'layer-base') {
      const [removed] = layers.splice(layerIndex, 1);
      strokes = strokes.filter((stroke) => stroke.layerId !== removed.id);
      activeLayer = layers[Math.max(0, layerIndex - 1)].id; redraw();
      onDraw?.({ type: 'layer', operation: 'delete', id: removed.id });
      redoStack.length = 0;
    } else if (['layer-up', 'layer-down'].includes(action.dataset.act) && layerIndex >= 0 && (layers[layerIndex].uid === me || layers[layerIndex].uid === null)) {
      const to = layerIndex + (action.dataset.act === 'layer-up' ? 1 : -1);
      if (to >= 0 && to < layers.length) {
        [layers[layerIndex], layers[to]] = [layers[to], layers[layerIndex]];
        redraw(); onDraw?.({ type: 'layer', operation: 'move', id: activeLayer, to });
      }
    } else if (action.dataset.act === 'zoom-in' || action.dataset.act === 'zoom-out') {
      applyZoom(zoom + (action.dataset.act === 'zoom-in' ? .1 : -.1));
    }
  });
  el.addEventListener('input', (event) => {
    if (event.target.id === 'bw') { width = +event.target.value; control('#bw-out').value = String(width); }
    if (event.target.id === 'bo') { opacity = +event.target.value / 100; control('#bo-out').value = `${event.target.value}%`; }
    if (event.target.id === 'bh') { hardness = +event.target.value / 100; control('#bh-out').value = `${event.target.value}%`; }
    if (event.target.id === 'bcolor') { color = event.target.value; control('#bhex').value = color; }
    if (event.target.id === 'bhex' && /^#[0-9a-f]{6}$/i.test(event.target.value)) {
      color = event.target.value; control('#bcolor').value = color;
    }
    if (event.target.id === 'bfill') fillShapes = event.target.checked;
    if (event.target.id === 'blayers') { activeLayer = event.target.value; paintLayerPicker(); }
    if (event.target.id === 'bz') applyZoom(+event.target.value / 100);
  });
  el.addEventListener('keydown', (event) => {
    if (ro || event.target.matches('input,select,textarea')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); control('[data-act="undo"]')?.click(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); control('[data-act="redo"]')?.click(); }
  });
  el.tabIndex = 0;
  control('.swatch')?.classList.add('on'); setTool('brush'); redraw();

  return {
    setStrokes(list) { strokes = list.map((stroke) => ({ ...stroke, p: [...(stroke.p || [])] })); ensureStrokeLayers(); redraw(); },
    setLayers(list) {
      if (Array.isArray(list) && list.length) {
        layers = list.map((layer) => ({ ...layer, visible: layer.visible !== false, opacity: clamp(layer.opacity ?? 1, 0, 1) }));
        ensureStrokeLayers();
        if (!layers.some((layer) => layer.id === activeLayer)) activeLayer = layers.at(-1).id;
        redraw();
      }
    },
    signature: () => `${strokes.length}:${strokes[strokes.length - 1]?.id || ''}`,
    drawing: () => !!cur,
    applyEvent(event) {
      if (event.type === 'draw') {
        let stroke = strokes.find((item) => item.id === event.stroke.id);
        if (!stroke) { stroke = { ...event.stroke, p: [] }; strokes.push(stroke); }
        stroke.p.push(...(event.pts || [])); ensureStrokeLayers(); redraw();
      } else if (event.type === 'undo') {
        strokes = strokes.filter((stroke) => stroke.id !== event.id); redraw();
      } else if (event.type === 'layers') {
        layers = event.layers.map((layer) => ({ ...layer }));
        if (event.removed?.length) strokes = strokes.filter((stroke) => !event.removed.includes(stroke.id));
        ensureStrokeLayers(); redraw();
      }
    },
    setReadonly(value) { ro = value; control('.board-tools')?.toggleAttribute('hidden', value); },
    destroy() { clearInterval(flushT); flushT = null; cur = null; },
    toBlob: () => new Promise((resolve) => canvas.toBlob(resolve, 'image/png')),
    canvas,
  };
}
