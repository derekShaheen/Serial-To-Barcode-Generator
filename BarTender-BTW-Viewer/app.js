const state = {
  file: null,
  bytes: null,
  metadata: {},
  header: {},
  dataJson: null,
  pngs: [],
  primaryPng: null,
  imageBitmap: null,
  crop: null,
  viewMode: 'label',
  zoom: 1.2,
  selectedField: null,
  fields: [],
  layout: null,
  objectStream: null,
  objectStrings: [],
  barcodeBindings: [],
};

const $ = (id) => document.getElementById(id);
const fileInput = $('fileInput');
const openButton = $('openButton');
const emptyOpenButton = $('emptyOpenButton');
const downloadButton = $('downloadButton');
const dropZone = $('dropZone');
const emptyState = $('emptyState');
const viewerState = $('viewerState');
const labelCanvas = $('labelCanvas');
const canvasStage = $('canvasStage');
const overlayLayer = $('overlayLayer');
const zoomRange = $('zoomRange');
const zoomValue = $('zoomValue');
const overlayToggle = $('overlayToggle');

openButton.addEventListener('click', () => fileInput.click());
emptyOpenButton.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) loadFile(fileInput.files[0]);
});

['dragenter', 'dragover'].forEach((eventName) => {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add('dragging');
  });
});
['dragleave', 'drop'].forEach((eventName) => {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove('dragging');
  });
});
dropZone.addEventListener('drop', (event) => {
  const file = event.dataTransfer?.files?.[0];
  if (file) loadFile(file);
});

$('labelViewButton').addEventListener('click', () => setViewMode('label'));
$('fullViewButton').addEventListener('click', () => setViewMode('full'));
overlayToggle.addEventListener('change', renderOverlays);
zoomRange.addEventListener('input', () => setZoom(Number(zoomRange.value) / 100));
$('zoomOut').addEventListener('click', () => setZoom(Math.max(.5, state.zoom - .1)));
$('zoomIn').addEventListener('click', () => setZoom(Math.min(3, state.zoom + .1)));
$('fieldSearch').addEventListener('input', renderFieldList);
downloadButton.addEventListener('click', savePreview);

async function loadFile(file) {
  clearSelection();
  state.file = file;
  state.bytes = new Uint8Array(await file.arrayBuffer());
  state.header = parseHeader(state.bytes);
  state.metadata = parseMetadata(state.bytes);
  state.dataJson = parseDataJson(state.bytes);
  state.pngs = findPngStreams(state.bytes);
  state.primaryPng = choosePrimaryPng(state.pngs);
  state.layout = state.dataJson?.Layouts?.[0] ?? null;
  state.fields = flattenFields(state.dataJson, state.layout);
  state.objectStream = await decompressBarTenderObjectStream(state.bytes, state.pngs);
  state.objectStrings = state.objectStream ? extractUtf16Strings(state.objectStream) : [];
  state.barcodeBindings = extractBarcodeBindings(state.objectStrings, state.fields);
  attachBarcodeBindings(state.fields, state.barcodeBindings);

  if (!state.primaryPng) {
    showViewerError('No embedded PNG preview was found in this file.');
    renderSummary();
    renderDiagnostics();
    return;
  }

  const blob = new Blob([state.primaryPng.bytes], { type: 'image/png' });
  state.imageBitmap = await createImageBitmap(blob);
  state.crop = detectLabelBounds(state.imageBitmap);
  state.viewMode = 'label';
  emptyState.classList.add('hidden');
  viewerState.classList.remove('hidden');
  $('labelViewButton').classList.add('active');
  $('fullViewButton').classList.remove('active');
  downloadButton.disabled = false;
  renderSummary();
  renderFieldList();
  renderDiagnostics();
  renderCanvas();
}

function parseHeader(bytes) {
  const end = Math.min(bytes.length, 4096);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, end));
  const lines = text.split(/\r?\n/);
  const appLine = lines.find((line) => line.startsWith('Application:')) ?? '';
  const docLine = lines.find((line) => line.startsWith('Document:')) ?? '';
  const printerLine = lines.find((line) => line.startsWith('Printer:')) ?? '';
  return {
    application: appLine.replace(/^Application:\s*/, ''),
    document: docLine.replace(/^Document:\s*/, ''),
    printer: printerLine.replace(/^Printer:\s*/, ''),
  };
}

function parseMetadata(bytes) {
  const start = indexOfAscii(bytes, '<Metadata>');
  const endStart = indexOfAscii(bytes, '</Metadata>');
  if (start < 0 || endStart < start) return {};
  const end = endStart + '</Metadata>'.length;
  const xmlText = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(start, end));
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) return {};
  const output = {};
  for (const child of doc.documentElement.children) output[child.tagName] = child.textContent ?? '';
  return output;
}

function parseDataJson(bytes) {
  const start = indexOfAscii(bytes, '{"Header"');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < bytes.length; i++) {
    const c = bytes[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === 0x5c) escaped = true;
      else if (c === 0x22) inString = false;
      continue;
    }
    if (c === 0x22) inString = true;
    else if (c === 0x7b) depth++;
    else if (c === 0x7d) {
      depth--;
      if (depth === 0) {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(start, i + 1));
        try { return JSON.parse(text); } catch { return null; }
      }
    }
  }
  return null;
}

function indexOfAscii(bytes, ascii, from = 0) {
  const needle = new TextEncoder().encode(ascii);
  outer: for (let i = from; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}


async function decompressBarTenderObjectStream(bytes, pngs) {
  if (typeof DecompressionStream === 'undefined') return null;
  const searchStart = pngs.length ? Math.max(...pngs.map((png) => png.end)) : 0;
  let best = null;
  for (let i = searchStart; i < bytes.length - 2; i++) {
    if (!isZlibHeader(bytes[i], bytes[i + 1])) continue;
    try {
      const stream = new Blob([bytes.slice(i)]).stream().pipeThrough(new DecompressionStream('deflate'));
      const buffer = await new Response(stream).arrayBuffer();
      const inflated = new Uint8Array(buffer);
      if (inflated.length < 50000 || !containsUtf16(inflated, 'BarTender')) continue;
      if (!best || inflated.length > best.length) best = inflated;
    } catch {
      continue;
    }
  }
  return best;
}

function isZlibHeader(cmf, flg) {
  if ((cmf & 0x0f) !== 8) return false;
  return (((cmf << 8) | flg) % 31) === 0;
}

function containsUtf16(bytes, text) {
  const needle = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    needle[i * 2] = text.charCodeAt(i) & 0xff;
    needle[i * 2 + 1] = text.charCodeAt(i) >> 8;
  }
  outer: for (let i = 0; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

function extractUtf16Strings(bytes) {
  const strings = [];
  let i = 0;
  while (i + 1 < bytes.length) {
    const start = i;
    let text = '';
    while (i + 1 < bytes.length) {
      const lo = bytes[i];
      const hi = bytes[i + 1];
      if (hi === 0 && lo >= 32 && lo <= 126) {
        text += String.fromCharCode(lo);
        i += 2;
      } else {
        break;
      }
    }
    if (text.length >= 2) strings.push({ start, end: i, text });
    i = Math.max(i + 1, start + 1);
  }
  return strings;
}

function extractBarcodeBindings(strings, fields) {
  const fieldByProxy = new Map(fields.map((field) => [field.Proxy, field]));
  const bindings = [];
  const seen = new Set();

  for (let i = 0; i < strings.length; i++) {
    const item = strings[i];
    const field = fieldByProxy.get(item.text);
    if (!field) continue;

    let rootIndex = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (item.start - strings[j].start > 3200) break;
      if (strings[j].text.startsWith('Root.MasterSelectedObject')) { rootIndex = j; break; }
      if (strings[j].text.startsWith('Root.Folder')) break;
    }
    if (rootIndex < 0) continue;

    const block = strings.slice(rootIndex, i + 1);
    const objectName = getLikelyObjectName(block);
    const rootText = block[0]?.text ?? '';
    const barcodeContext = /barcode/i.test(rootText) || /barcode/i.test(objectName) || block.some((entry) => /SSCC18|SSCC-18/i.test(entry.text));
    if (!barcodeContext) continue;

    const ai = findApplicationIdentifier(block, item.start);
    if (!ai) continue;
    const key = `${field.Proxy}|${ai}|${objectName}`;
    if (seen.has(key)) continue;
    seen.add(key);

    bindings.push({
      proxy: field.Proxy,
      objectName: objectName || 'Barcode',
      applicationIdentifier: ai,
      aiDescription: describeApplicationIdentifier(ai),
      sourceValue: String(field.Value ?? ''),
      encodedComponents: `${ai}${String(field.Value ?? '')}`,
      humanReadableValue: `(${ai}) ${String(field.Value ?? '')}`.trim(),
    });
  }

  return bindings;
}

function getLikelyObjectName(block) {
  const skip = /^(Root\.|TextTransforms$|Data Source$|DataSource$|Text 1$|Arial$|999999$|1000000$|0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$|Enter Data$|Sample Prompt$|Functions and Subs$|OnProcessData$|OnPostSerialize$|\(\?\?\?\) \?\?\?-\?\?\?\?$)/;
  for (const entry of block.slice(1, 8)) {
    if (!skip.test(entry.text) && !entry.text.startsWith('<')) return entry.text;
  }
  return '';
}

function findApplicationIdentifier(block, fieldOffset) {
  const candidates = [];
  for (const entry of block) {
    if (entry.start >= fieldOffset) break;
    if (fieldOffset - entry.end > 900) continue;
    if (!/^\d{2,4}$/.test(entry.text)) continue;
    if (isLikelyGs1ApplicationIdentifier(entry.text)) candidates.push(entry);
  }
  return candidates.length ? candidates[candidates.length - 1].text : '';
}

function isLikelyGs1ApplicationIdentifier(value) {
  if (/^0[01]$/.test(value)) return true;
  if (/^(10|11|12|13|15|16|17|20|21|22|30|37)$/.test(value)) return true;
  if (/^9[0-9]$/.test(value)) return true;
  if (/^4(10|11|12|13|14|15|16|17|20|21|22|23|24|25|26|27)$/.test(value)) return true;
  if (/^(310|311|312|313|314|315|316|320|321|322|323|324|325|326|327|328|329)[0-9]$/.test(value)) return true;
  if (/^(390|391|392|393|394|395)[0-9]$/.test(value)) return true;
  if (/^8(00[1-9]|01[0-9]|02[0-9]|03[0-9]|04[0-9]|10[0-9]|11[0-9]|20[0-9])$/.test(value)) return true;
  return false;
}

function describeApplicationIdentifier(ai) {
  const descriptions = {
    '00': 'SSCC (Serial Shipping Container Code)',
    '01': 'GTIN',
    '10': 'Batch or lot number',
    '11': 'Production date',
    '12': 'Due date',
    '13': 'Packaging date',
    '15': 'Best before date',
    '17': 'Expiration date',
    '20': 'Product variant',
    '21': 'Serial number',
    '30': 'Variable count',
    '37': 'Count of trade items',
    '91': 'Company internal information',
    '92': 'Company internal information',
    '420': 'Ship-to postal code within a single postal authority',
    '421': 'Ship-to postal code with ISO country code',
  };
  return descriptions[ai] || 'GS1 Application Identifier';
}

function attachBarcodeBindings(fields, bindings) {
  const byProxy = new Map();
  for (const binding of bindings) {
    if (!byProxy.has(binding.proxy)) byProxy.set(binding.proxy, []);
    byProxy.get(binding.proxy).push(binding);
  }
  for (const field of fields) field.BarcodeBindings = byProxy.get(field.Proxy) ?? [];
}

function findPngStreams(bytes) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  const found = [];
  for (let i = 0; i <= bytes.length - signature.length; i++) {
    let match = true;
    for (let j = 0; j < signature.length; j++) if (bytes[i + j] !== signature[j]) { match = false; break; }
    if (!match) continue;
    const png = parsePngAt(bytes, i);
    if (png) {
      found.push(png);
      i = png.end - 1;
    }
  }
  return found;
}

function parsePngAt(bytes, start) {
  let pos = start + 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  while (pos + 12 <= bytes.length) {
    const length = readUint32BE(bytes, pos);
    const type = asciiFrom(bytes, pos + 4, 4);
    const dataStart = pos + 8;
    const next = dataStart + length + 4;
    if (next > bytes.length) return null;
    if (type === 'IHDR' && length >= 13) {
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
      colorType = bytes[dataStart + 9];
    }
    pos = next;
    if (type === 'IEND') {
      return { start, end: pos, width, height, colorType, bytes: bytes.slice(start, pos) };
    }
  }
  return null;
}

function readUint32BE(bytes, offset) {
  return ((bytes[offset] << 24) >>> 0) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3];
}

function asciiFrom(bytes, offset, length) {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i]);
  return out;
}

function choosePrimaryPng(pngs) {
  if (!pngs.length) return null;
  return [...pngs].sort((a, b) => b.bytes.length - a.bytes.length)[0];
}

function detectLabelBounds(bitmap) {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imageData.data;
  const corners = [pixelAt(d, canvas.width, 0, 0), pixelAt(d, canvas.width, canvas.width - 1, 0), pixelAt(d, canvas.width, 0, canvas.height - 1), pixelAt(d, canvas.width, canvas.width - 1, canvas.height - 1)];
  const bg = medianRgb(corners);
  let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const o = (y * canvas.width + x) * 4;
      const diff = Math.abs(d[o] - bg[0]) + Math.abs(d[o + 1] - bg[1]) + Math.abs(d[o + 2] - bg[2]);
      if (diff > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return { x: 0, y: 0, width: bitmap.width, height: bitmap.height, background: bg };
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, background: bg };
}

function pixelAt(data, width, x, y) {
  const o = (y * width + x) * 4;
  return [data[o], data[o + 1], data[o + 2]];
}

function medianRgb(colors) {
  return [0, 1, 2].map((channel) => [...colors].map((c) => c[channel]).sort((a, b) => a - b)[Math.floor(colors.length / 2)]);
}

function flattenFields(dataJson, layout) {
  if (!dataJson) return [];
  const byProxy = new Map();
  for (const group of dataJson.FieldGroups ?? []) {
    for (const field of group.Fields ?? []) {
      byProxy.set(field.Proxy, { ...field, Group: group.Name ?? '' });
    }
  }
  const layoutFields = layout?.Fields ?? [];
  const output = [];
  const seen = new Set();
  for (const entry of layoutFields) {
    const field = byProxy.get(entry.Proxy) ?? { Name: entry.Proxy, Proxy: entry.Proxy, Value: '', SrcType: '', DataType: '', Group: '' };
    output.push({ ...field, Rects: entry.Rects ?? [] });
    seen.add(entry.Proxy);
  }
  for (const [proxy, field] of byProxy) if (!seen.has(proxy)) output.push({ ...field, Rects: [] });
  return output;
}

function renderCanvas() {
  if (!state.imageBitmap) return;
  const ctx = labelCanvas.getContext('2d');
  let source;
  if (state.viewMode === 'label') source = state.crop;
  else source = { x: 0, y: 0, width: state.imageBitmap.width, height: state.imageBitmap.height };

  labelCanvas.width = source.width;
  labelCanvas.height = source.height;
  ctx.clearRect(0, 0, source.width, source.height);
  ctx.drawImage(state.imageBitmap, source.x, source.y, source.width, source.height, 0, 0, source.width, source.height);
  applyStageSize();
  renderOverlays();
  $('pixelSize').textContent = `${source.width} × ${source.height} px`;
  $('renderStatus').textContent = state.viewMode === 'label' ? 'Auto-cropped embedded preview' : 'Original embedded preview canvas';
}

function applyStageSize() {
  const baseWidth = labelCanvas.width;
  const baseHeight = labelCanvas.height;
  canvasStage.style.width = `${baseWidth * state.zoom}px`;
  canvasStage.style.height = `${baseHeight * state.zoom}px`;
}

function setZoom(value) {
  state.zoom = Math.round(value * 10) / 10;
  zoomRange.value = String(Math.round(state.zoom * 100));
  zoomValue.textContent = `${Math.round(state.zoom * 100)}%`;
  applyStageSize();
}

function setViewMode(mode) {
  state.viewMode = mode;
  $('labelViewButton').classList.toggle('active', mode === 'label');
  $('fullViewButton').classList.toggle('active', mode === 'full');
  renderCanvas();
}

function renderOverlays() {
  overlayLayer.innerHTML = '';
  const enabled = overlayToggle.checked && state.viewMode === 'label' && state.layout && state.fields.length;
  overlayLayer.style.display = enabled ? 'block' : 'none';
  overlayToggle.disabled = !(state.layout && state.fields.length) || state.viewMode !== 'label';
  if (!enabled) return;
  const width = Number(state.layout.Width) || 1;
  const height = Number(state.layout.Height) || 1;
  for (const field of state.fields) {
    for (const rect of field.Rects ?? []) {
      if (!Array.isArray(rect) || rect.length < 4) continue;
      const box = document.createElement('button');
      box.className = 'field-box';
      if (state.selectedField?.Proxy === field.Proxy) box.classList.add('active');
      box.style.left = `${rect[0] / width * 100}%`;
      box.style.top = `${rect[1] / height * 100}%`;
      box.style.width = `${rect[2] / width * 100}%`;
      box.style.height = `${rect[3] / height * 100}%`;
      box.title = field.Name || field.Proxy;
      box.addEventListener('click', (event) => {
        event.stopPropagation();
        selectField(field.Proxy);
      });
      overlayLayer.appendChild(box);
    }
  }
}

function renderSummary() {
  $('emptySummary').classList.toggle('hidden', !!state.file);
  const box = $('summaryContent');
  if (!state.file) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const items = [
    ['File', state.file.name],
    ['Size', formatBytes(state.file.size)],
    ['Template', state.metadata.TemplateSize || dimensionsFromLayout()],
    ['Title', state.metadata.Title || state.dataJson?.Header?.Name || '—'],
    ['Author', state.metadata.Author || '—'],
    ['BarTender', state.metadata.Application || extractVersion(state.header.application) || '—'],
    ['Printer', state.metadata.Printer || extractHeaderValue(state.header.printer, 'Name') || '—'],
  ];
  box.innerHTML = items.map(([label, value]) => `<div class="summary-item"><div class="summary-label">${escapeHtml(label)}</div><div class="summary-value">${escapeHtml(String(value || '—'))}</div></div>`).join('');
}

function dimensionsFromLayout() {
  if (!state.layout?.Width || !state.layout?.Height) return '—';
  return `${state.layout.Width} × ${state.layout.Height} design units`;
}

function extractVersion(line) {
  return line.match(/Version=([^;]+)/)?.[1]?.trim() ?? '';
}

function extractHeaderValue(line, key) {
  return line.match(new RegExp(`${key}=([^;]+)`))?.[1]?.trim() ?? '';
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function renderFieldList() {
  const section = $('fieldsSection');
  if (!state.file || !state.fields.length) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');
  $('fieldCount').textContent = String(state.fields.length);
  const q = $('fieldSearch').value.trim().toLowerCase();
  const fields = state.fields.filter((f) => [f.Name, f.Proxy, f.Value, f.Group].some((v) => String(v ?? '').toLowerCase().includes(q)));
  $('fieldList').innerHTML = fields.map((field) => {
    const active = state.selectedField?.Proxy === field.Proxy ? ' active' : '';
    const rectCount = field.Rects?.length ?? 0;
    const aiMeta = (field.BarcodeBindings ?? []).map((binding) => `AI ${binding.applicationIdentifier}`).join(', ');
    const meta = `${field.Group || field.SrcType || 'Field'} · ${rectCount} region${rectCount === 1 ? '' : 's'}${aiMeta ? ` · ${aiMeta}` : ''}`;
    return `<button class="field-item${active}" data-proxy="${escapeAttr(field.Proxy)}"><div class="field-name">${escapeHtml(field.Name || field.Proxy)}</div><div class="field-meta">${escapeHtml(meta)}</div></button>`;
  }).join('');
  document.querySelectorAll('.field-item').forEach((el) => el.addEventListener('click', () => selectField(el.dataset.proxy)));
}

function selectField(proxy) {
  state.selectedField = state.fields.find((f) => f.Proxy === proxy) ?? null;
  renderFieldList();
  renderOverlays();
  renderInspector();
}

function clearSelection() {
  state.selectedField = null;
  renderInspector();
}

function renderInspector() {
  const empty = $('inspectorEmpty');
  const content = $('inspectorContent');
  if (!state.selectedField) {
    empty.classList.remove('hidden');
    content.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  content.classList.remove('hidden');
  const f = state.selectedField;
  const rows = [
    ['Proxy', f.Proxy], ['Group', f.Group || '—'], ['Source', f.SrcType || '—'], ['Data type', f.DataType || '—'], ['Value', f.Value || '—'], ['Description', f.Desc || '—'], ['From form', f.FromForm == null ? '—' : String(f.FromForm)],
  ];
  const barcodeUsage = (f.BarcodeBindings ?? []).length
    ? (f.BarcodeBindings ?? []).map((binding) => `<div class="barcode-card"><div class="barcode-object">${escapeHtml(binding.objectName)}</div><div class="inspect-row"><div class="inspect-label">Application identifier</div><div class="inspect-value">${escapeHtml(binding.applicationIdentifier)} · ${escapeHtml(binding.aiDescription)}</div></div><div class="inspect-row"><div class="inspect-label">Source value</div><div class="inspect-value mono">${escapeHtml(binding.sourceValue || '—')}</div></div><div class="inspect-row"><div class="inspect-label">GS1 human-readable</div><div class="inspect-value mono strong">${escapeHtml(binding.humanReadableValue)}</div></div><div class="inspect-row"><div class="inspect-label">Barcode data components</div><div class="inspect-value mono">AI ${escapeHtml(binding.applicationIdentifier)} + ${escapeHtml(binding.sourceValue || '—')}</div></div></div>`).join('')
    : '<div class="muted">No barcode application identifier was recovered for this field.</div>';
  const rects = (f.Rects ?? []).length ? (f.Rects ?? []).map((r) => `<div class="rect-code">x ${r[0]} · y ${r[1]} · w ${r[2]} · h ${r[3]}</div>`).join('') : '<div class="muted">No exposed layout rectangle.</div>';
  content.innerHTML = `<div class="inspector-card"><div class="inspect-name">${escapeHtml(f.Name || f.Proxy)}</div>${rows.map(([k, v]) => `<div class="inspect-row"><div class="inspect-label">${escapeHtml(k)}</div><div class="inspect-value">${escapeHtml(String(v ?? '—'))}</div></div>`).join('')}<div class="inspect-row"><div class="inspect-label">Barcode usage</div><div class="barcode-list">${barcodeUsage}</div></div><div class="inspect-row"><div class="inspect-label">Layout rectangles</div><div class="rect-list">${rects}</div></div></div>`;
}

function renderDiagnostics() {
  const section = $('diagnosticsSection');
  if (!state.file) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');
  const rows = [
    ['BTW signature', startsWithAscii(state.bytes, '\r\nBar Tender Format File') ? 'Recognized' : 'Unknown', startsWithAscii(state.bytes, '\r\nBar Tender Format File') ? 'ok' : 'warn'],
    ['Embedded PNGs', String(state.pngs.length), state.pngs.length ? 'ok' : 'error'],
    ['Metadata XML', Object.keys(state.metadata).length ? 'Present' : 'Not found', Object.keys(state.metadata).length ? 'ok' : 'warn'],
    ['Layout JSON', state.dataJson ? 'Present' : 'Not exposed', state.dataJson ? 'ok' : 'warn'],
    ['Object stream', state.objectStream ? `${formatBytes(state.objectStream.length)} inflated` : 'Unavailable', state.objectStream ? 'ok' : 'warn'],
    ['Barcode bindings', String(state.barcodeBindings.length), state.barcodeBindings.length ? 'ok' : 'warn'],
    ['Field rectangles', String(state.fields.reduce((n, f) => n + (f.Rects?.length ?? 0), 0)), state.fields.length ? 'ok' : 'warn'],
    ['Archive', extractHeaderValue(state.header.document, 'ArchiveVersion') || '—', ''],
  ];
  $('diagnostics').innerHTML = rows.map(([key, value, cls]) => `<div class="diagnostic-row"><span class="diagnostic-key">${escapeHtml(key)}</span><span class="diagnostic-value ${cls}">${escapeHtml(value)}</span></div>`).join('');
}

function startsWithAscii(bytes, text) {
  const needle = new TextEncoder().encode(text);
  if (bytes.length < needle.length) return false;
  for (let i = 0; i < needle.length; i++) if (bytes[i] !== needle[i]) return false;
  return true;
}

function showViewerError(message) {
  emptyState.classList.remove('hidden');
  viewerState.classList.add('hidden');
  emptyState.querySelector('h1').textContent = 'Preview unavailable';
  emptyState.querySelector('p').textContent = message;
  downloadButton.disabled = true;
}

function savePreview() {
  if (!labelCanvas.width || !state.file) return;
  labelCanvas.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${state.file.name.replace(/\.btw$/i, '')}-preview.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
}

function escapeAttr(value) { return escapeHtml(value); }

setZoom(1.2);
