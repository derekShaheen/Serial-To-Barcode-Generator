const sides = {
  reference: createSideState('reference'),
  candidate: createSideState('candidate'),
};

const GS = '\x1d';
const $ = (id) => document.getElementById(id);

const AI_DEFS = [
  { ai: '00', fixed: 18, label: 'SSCC' },
  { ai: '01', fixed: 14, label: 'GTIN' },
  { ai: '02', fixed: 14, label: 'GTIN of contained trade items' },
  { ai: '10', variable: 20, label: 'Batch / lot' },
  { ai: '11', fixed: 6, label: 'Production date' },
  { ai: '12', fixed: 6, label: 'Due date' },
  { ai: '13', fixed: 6, label: 'Packaging date' },
  { ai: '15', fixed: 6, label: 'Best before date' },
  { ai: '16', fixed: 6, label: 'Sell by date' },
  { ai: '17', fixed: 6, label: 'Expiration date' },
  { ai: '20', fixed: 2, label: 'Product variant' },
  { ai: '21', variable: 20, label: 'Serial number' },
  { ai: '22', variable: 20, label: 'Consumer product variant' },
  { ai: '30', variable: 8, label: 'Variable count' },
  { ai: '37', variable: 8, label: 'Count of trade items' },
  { ai: '400', variable: 30, label: 'Customer purchase order' },
  { ai: '401', variable: 30, label: 'GINC' },
  { ai: '402', fixed: 17, label: 'GSIN' },
  { ai: '410', fixed: 13, label: 'Ship-to GLN' },
  { ai: '411', fixed: 13, label: 'Bill-to GLN' },
  { ai: '412', fixed: 13, label: 'Purchased-from GLN' },
  { ai: '413', fixed: 13, label: 'Ship-for / deliver-for GLN' },
  { ai: '414', fixed: 13, label: 'Physical location GLN' },
  { ai: '415', fixed: 13, label: 'Invoicing party GLN' },
  { ai: '416', fixed: 13, label: 'Production / service location GLN' },
  { ai: '417', fixed: 13, label: 'Party GLN' },
  { ai: '420', variable: 20, label: 'Ship-to postal code' },
  { ai: '421', variable: 15, label: 'Ship-to postal code + country' },
  { ai: '422', fixed: 3, label: 'Country of origin' },
  { ai: '423', variable: 15, label: 'Country of initial processing' },
  { ai: '424', fixed: 3, label: 'Country of processing' },
  { ai: '425', fixed: 3, label: 'Country of disassembly' },
  { ai: '426', fixed: 3, label: 'Country covering full process chain' },
  ...Array.from({ length: 10 }, (_, i) => ({ ai: `9${i}`, variable: 90, label: 'Company internal information' })),
].sort((a, b) => b.ai.length - a.ai.length);

for (const side of Object.keys(sides)) bindSide(side);
$('compareButton').addEventListener('click', runComparison);
$('strictOrder').addEventListener('change', () => {
  if (canCompare()) runComparison();
});

function createSideState(side) {
  return {
    side,
    file: null,
    sourceType: '',
    sourceName: '',
    bytes: null,
    barcodes: [],
    notes: [],
    imageUrl: '',
  };
}

function bindSide(side) {
  const open = $(`${side}Open`);
  const input = $(`${side}File`);
  const drop = $(`${side}Drop`);
  const parseText = $(`${side}ParseText`);
  const applyManual = $(`${side}ApplyManual`);

  open.addEventListener('click', (event) => {
    event.stopPropagation();
    input.click();
  });
  drop.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    input.click();
  });
  drop.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') input.click();
  });
  input.addEventListener('change', () => {
    if (input.files?.[0]) loadSourceFile(side, input.files[0]);
  });

  ['dragenter', 'dragover'].forEach((eventName) => {
    drop.addEventListener(eventName, (event) => {
      event.preventDefault();
      drop.classList.add('dragging');
    });
  });
  ['dragleave', 'drop'].forEach((eventName) => {
    drop.addEventListener(eventName, (event) => {
      event.preventDefault();
      drop.classList.remove('dragging');
    });
  });
  drop.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) loadSourceFile(side, file);
  });

  parseText.addEventListener('click', () => {
    const text = $(`${side}Text`).value;
    loadTextSource(side, text, 'Pasted ZPL / text');
  });
  applyManual.addEventListener('click', () => {
    const text = $(`${side}Manual`).value;
    const barcodes = parseManualBarcodes(text, side);
    setSideResult(side, {
      sourceType: 'manual',
      sourceName: 'Manual scanner output',
      barcodes,
      notes: barcodes.length ? ['Manual values are treated as scanner-visible payloads.'] : ['No manual barcode values were entered.'],
    });
  });
}

async function loadSourceFile(side, file) {
  const state = sides[side];
  cleanupImageUrl(state);
  state.file = file;
  setStatus(side, `Reading ${file.name}…`);

  try {
    const ext = extensionOf(file.name);
    if (file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'].includes(ext)) {
      await loadImageSource(side, file);
      return;
    }
    if (ext === 'btw') {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = await parseBtwForValidation(bytes, file.name, side);
      setSideResult(side, parsed);
      return;
    }
    const text = await file.text();
    loadTextSource(side, text, file.name);
  } catch (error) {
    setSideResult(side, {
      sourceType: 'error',
      sourceName: file.name,
      barcodes: [],
      notes: [`Could not parse this source: ${error?.message || error}`],
    });
  }
}

function loadTextSource(side, text, sourceName) {
  if (!text.trim()) {
    setSideResult(side, {
      sourceType: 'text',
      sourceName,
      barcodes: [],
      notes: ['No text was supplied.'],
    });
    return;
  }

  const zpl = normalizeSqlWrappedZpl(text);
  const barcodes = parseZplBarcodes(zpl, side);
  const notes = [];
  if (!/\^XA/i.test(zpl)) notes.push('No ^XA start command was found. The parser still searched for barcode commands.');
  if (!barcodes.length) notes.push('No supported ZPL barcode fields were found. You can enter scanner output manually below.');
  if (zpl !== text) notes.push('SQL string concatenation was normalized into placeholders before ZPL analysis.');
  setSideResult(side, {
    sourceType: 'zpl',
    sourceName,
    barcodes,
    notes,
  });
}

async function loadImageSource(side, file) {
  const state = sides[side];
  cleanupImageUrl(state);
  const url = URL.createObjectURL(file);
  state.imageUrl = url;
  const preview = $(`${side}Preview`);
  preview.innerHTML = `<img src="${escapeAttr(url)}" alt="${escapeAttr(file.name)}" />`;
  preview.classList.remove('hidden');

  let barcodes = [];
  const notes = [];
  if ('BarcodeDetector' in window) {
    try {
      barcodes = await decodeImageWithNativeDetector(file, side);
      if (barcodes.length) notes.push(`Decoded ${barcodes.length} barcode${barcodes.length === 1 ? '' : 's'} with the browser barcode API.`);
    } catch (error) {
      notes.push(`Browser barcode API could not decode this image: ${error?.message || error}.`);
    }
  }

  if (!barcodes.length) {
    try {
      barcodes = await decodeImageCode128Locally(file, side);
      if (barcodes.length) notes.push(`Decoded ${barcodes.length} Code 128 barcode${barcodes.length === 1 ? '' : 's'} with the built-in image scanner.`);
    } catch (error) {
      notes.push(`Built-in Code 128 image scanning could not read this image: ${error?.message || error}.`);
    }
  }

  if (!barcodes.length && window.ZXingBrowser?.BrowserMultiFormatReader) {
    try {
      barcodes = await decodeImageWithZxing(file, side);
      if (barcodes.length) notes.push(`Decoded ${barcodes.length} barcode${barcodes.length === 1 ? '' : 's'} with the ZXing image fallback.`);
    } catch (error) {
      notes.push(`ZXing image decoding could not read this image: ${error?.message || error}.`);
    }
  }

  if (!barcodes.length) {
    notes.push('No barcode was decoded from the image. Try a tighter crop or enter scanner output manually below.');
    if (!('BarcodeDetector' in window) && !window.ZXingBrowser?.BrowserMultiFormatReader) {
      notes.push('No image barcode engine is available. The ZXing fallback may have been blocked by the browser or network policy.');
    }
  }

  setSideResult(side, {
    sourceType: 'image',
    sourceName: file.name,
    barcodes,
    notes,
    keepPreview: true,
  });
}

async function decodeImageWithNativeDetector(file, side) {
  let supported = [];
  if (typeof BarcodeDetector.getSupportedFormats === 'function') supported = await BarcodeDetector.getSupportedFormats();
  const preferred = ['code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'data_matrix', 'qr_code', 'pdf417'];
  const formats = supported.length ? preferred.filter((format) => supported.includes(format)) : preferred;
  const detector = formats.length ? new BarcodeDetector({ formats }) : new BarcodeDetector();
  const bitmap = await createImageBitmap(file);
  const detections = await detector.detect(bitmap);
  bitmap.close?.();
  return detections.map((item, index) => makeBarcode({
    id: `${side}-image-native-${index + 1}`,
    sourceKind: 'image',
    name: `Detected barcode ${index + 1}`,
    symbology: normalizeSymbologyName(item.format),
    rawData: item.rawValue ?? '',
    leadingFnc1: null,
    evidence: 'decoded',
    evidenceNote: 'Decoded from image. A leading GS1/FNC1 flag may not be exposed by the browser decoder.',
  }));
}

const CODE128_PATTERNS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
].map((pattern) => [...pattern].map(Number));

async function decodeImageCode128Locally(file, side) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  bitmap.close?.();

  const gray = grayscalePixels(imageData.data);
  const threshold = otsuThreshold(gray);
  const step = Math.max(2, Math.floor(canvas.height / 220));
  const hits = [];
  for (let y = Math.floor(step / 2); y < canvas.height; y += step) {
    const binary = new Uint8Array(canvas.width);
    const offset = y * canvas.width;
    for (let x = 0; x < canvas.width; x++) binary[x] = gray[offset + x] < threshold ? 1 : 0;
    const runs = binaryRuns(binary);
    const rowHits = decodeCode128Runs(runs);
    for (const hit of rowHits) hits.push({ ...hit, y });
  }

  const grouped = clusterCode128Hits(hits, canvas.width, canvas.height);
  grouped.sort((a, b) => a.centerY - b.centerY || a.centerX - b.centerX);
  return grouped.map((hit, index) => makeBarcode({
    id: `${side}-image-code128-${index + 1}`,
    sourceKind: 'image',
    name: `Detected Code 128 ${index + 1}`,
    symbology: 'Code 128',
    rawData: hit.text,
    leadingFnc1: hit.leadingFnc1,
    evidence: 'decoded',
    evidenceNote: 'Decoded locally from Code 128 bar/space patterns with checksum validation. Interior FNC1 is represented as ASCII 29 Group Separator.',
  }));
}

function grayscalePixels(rgba) {
  const gray = new Uint8Array(rgba.length / 4);
  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
    gray[p] = Math.round(rgba[i] * .299 + rgba[i + 1] * .587 + rgba[i + 2] * .114);
  }
  return gray;
}

function otsuThreshold(gray) {
  const histogram = new Uint32Array(256);
  for (const value of gray) histogram[value]++;
  const total = gray.length;
  let totalSum = 0;
  for (let i = 0; i < 256; i++) totalSum += i * histogram[i];
  let backgroundWeight = 0;
  let backgroundSum = 0;
  let bestThreshold = 128;
  let bestVariance = -1;
  for (let threshold = 0; threshold < 256; threshold++) {
    backgroundWeight += histogram[threshold];
    if (!backgroundWeight) continue;
    const foregroundWeight = total - backgroundWeight;
    if (!foregroundWeight) break;
    backgroundSum += threshold * histogram[threshold];
    const backgroundMean = backgroundSum / backgroundWeight;
    const foregroundMean = (totalSum - backgroundSum) / foregroundWeight;
    const variance = backgroundWeight * foregroundWeight * (backgroundMean - foregroundMean) ** 2;
    if (variance > bestVariance) {
      bestVariance = variance;
      bestThreshold = threshold;
    }
  }
  return Math.max(45, Math.min(225, bestThreshold));
}

function binaryRuns(binary) {
  if (!binary.length) return [];
  const runs = [];
  let value = binary[0];
  let start = 0;
  for (let i = 1; i < binary.length; i++) {
    if (binary[i] === value) continue;
    runs.push({ black: value === 1, start, width: i - start });
    value = binary[i];
    start = i;
  }
  runs.push({ black: value === 1, start, width: binary.length - start });
  return runs;
}

function decodeCode128Runs(runs) {
  const results = [];
  for (let startIndex = 0; startIndex + 6 < runs.length; startIndex++) {
    if (!runs[startIndex].black) continue;
    const startWidths = runs.slice(startIndex, startIndex + 6).map((run) => run.width);
    const startMatch = bestCode128Match(startWidths, [103, 104, 105]);
    if (!startMatch || startMatch.error > .52) continue;

    const codes = [startMatch.code];
    let index = startIndex + 6;
    let stopped = false;
    while (index < runs.length) {
      if (index + 7 <= runs.length) {
        const stopMatch = code128PatternError(runs.slice(index, index + 7).map((run) => run.width), 106);
        if (stopMatch <= .52) {
          codes.push(106);
          index += 7;
          stopped = true;
          break;
        }
      }
      if (index + 6 > runs.length) break;
      const symbol = bestCode128Match(runs.slice(index, index + 6).map((run) => run.width));
      if (!symbol || symbol.error > .52 || symbol.code >= 103) break;
      codes.push(symbol.code);
      index += 6;
      if (codes.length > 120) break;
    }
    if (!stopped || codes.length < 4) continue;

    const dataCodes = codes.slice(1, -2);
    const checksum = codes[codes.length - 2];
    let calculated = codes[0];
    for (let i = 0; i < dataCodes.length; i++) calculated += dataCodes[i] * (i + 1);
    if (calculated % 103 !== checksum) continue;

    const decoded = decodeCode128Codewords(codes[0], dataCodes);
    if (!decoded) continue;
    const lastRun = runs[index - 1];
    results.push({
      x1: runs[startIndex].start,
      x2: lastRun.start + lastRun.width,
      text: decoded.text,
      leadingFnc1: decoded.leadingFnc1,
    });
  }
  return results;
}

function bestCode128Match(widths, allowedCodes = null) {
  const candidates = allowedCodes || Array.from({ length: 103 }, (_, index) => index);
  let best = null;
  for (const code of candidates) {
    if (CODE128_PATTERNS[code].length !== widths.length) continue;
    const error = code128PatternError(widths, code);
    if (!best || error < best.error) best = { code, error };
  }
  return best;
}

function code128PatternError(widths, code) {
  const pattern = CODE128_PATTERNS[code];
  if (!pattern || pattern.length !== widths.length) return Infinity;
  const observedTotal = widths.reduce((sum, value) => sum + value, 0);
  const moduleTotal = pattern.reduce((sum, value) => sum + value, 0);
  const scale = observedTotal / moduleTotal;
  if (!Number.isFinite(scale) || scale <= 0) return Infinity;
  let error = 0;
  for (let i = 0; i < widths.length; i++) error += ((widths[i] / scale) - pattern[i]) ** 2;
  return error / widths.length;
}

function decodeCode128Codewords(startCode, codes) {
  let codeSet = startCode === 103 ? 'A' : startCode === 104 ? 'B' : startCode === 105 ? 'C' : '';
  if (!codeSet) return null;
  let text = '';
  let leadingFnc1 = false;
  let shift = false;

  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (code === 102) {
      if (!text.length) leadingFnc1 = true;
      else text += GS;
      continue;
    }
    if (code === 99) {
      codeSet = 'C';
      shift = false;
      continue;
    }
    if (code === 100) {
      codeSet = 'B';
      shift = false;
      continue;
    }
    if (code === 101) {
      codeSet = 'A';
      shift = false;
      continue;
    }
    if (code === 98 && codeSet !== 'C') {
      shift = true;
      continue;
    }
    const activeSet = shift ? (codeSet === 'A' ? 'B' : 'A') : codeSet;
    shift = false;
    if (activeSet === 'C') {
      if (code > 99) return null;
      text += String(code).padStart(2, '0');
    } else if (activeSet === 'B') {
      if (code > 95) return null;
      text += String.fromCharCode(code + 32);
    } else if (activeSet === 'A') {
      if (code <= 63) text += String.fromCharCode(code + 32);
      else if (code <= 95) text += String.fromCharCode(code - 64);
      else return null;
    }
  }
  return { text, leadingFnc1 };
}

function clusterCode128Hits(hits, width, height) {
  const groups = [];
  for (const hit of hits) {
    const centerX = (hit.x1 + hit.x2) / 2;
    const span = Math.max(1, hit.x2 - hit.x1);
    let group = groups.find((item) =>
      item.text === hit.text &&
      item.leadingFnc1 === hit.leadingFnc1 &&
      Math.abs(item.centerX - centerX) < Math.max(24, span * .18) &&
      Math.abs(item.centerY - hit.y) < Math.max(80, height * .17)
    );
    if (!group) {
      group = { ...hit, centerX, centerY: hit.y, count: 1 };
      groups.push(group);
    } else {
      group.centerX = (group.centerX * group.count + centerX) / (group.count + 1);
      group.centerY = (group.centerY * group.count + hit.y) / (group.count + 1);
      group.count++;
      group.x1 = Math.min(group.x1, hit.x1);
      group.x2 = Math.max(group.x2, hit.x2);
    }
  }
  return groups;
}

async function decodeImageWithZxing(file, side) {
  const bitmap = await createImageBitmap(file);
  const width = bitmap.width;
  const height = bitmap.height;
  const reader = new ZXingBrowser.BrowserMultiFormatReader();
  const crops = buildImageScanCrops(width, height);
  const found = [];

  for (const crop of crops) {
    const canvas = document.createElement('canvas');
    canvas.width = crop.width;
    canvas.height = crop.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    try {
      const result = await reader.decodeFromCanvas(canvas);
      const text = result.getText?.() ?? result.text ?? '';
      if (!text) continue;
      const formatValue = result.getBarcodeFormat?.();
      const formatName = formatZxingSymbology(formatValue);
      const points = result.getResultPoints?.() ?? [];
      let centerX = crop.x + crop.width / 2;
      let centerY = crop.y + crop.height / 2;
      if (points.length) {
        const localX = points.reduce((sum, point) => sum + Number(point.getX?.() ?? point.x ?? 0), 0) / points.length;
        const localY = points.reduce((sum, point) => sum + Number(point.getY?.() ?? point.y ?? 0), 0) / points.length;
        centerX = crop.x + localX;
        centerY = crop.y + localY;
      }
      const duplicate = found.some((item) => item.text === text && item.formatName === formatName && Math.hypot(item.centerX - centerX, item.centerY - centerY) < Math.max(60, Math.min(width, height) * .08));
      if (!duplicate) found.push({ text, formatName, centerX, centerY });
    } catch {
      continue;
    }
  }
  bitmap.close?.();
  reader.reset?.();
  found.sort((a, b) => a.centerY - b.centerY || a.centerX - b.centerX);
  return found.map((item, index) => makeBarcode({
    id: `${side}-image-zxing-${index + 1}`,
    sourceKind: 'image',
    name: `Detected barcode ${index + 1}`,
    symbology: item.formatName,
    rawData: item.text,
    leadingFnc1: null,
    evidence: 'decoded',
    evidenceNote: 'Decoded locally from image with ZXing. Leading GS1/FNC1 state is not assumed when the decoder does not expose it.',
  }));
}

function buildImageScanCrops(width, height) {
  const crops = [{ x: 0, y: 0, width, height }];
  for (const parts of [2, 3, 4, 5]) {
    const band = height / parts;
    const overlap = Math.min(band * .16, 60);
    for (let i = 0; i < parts; i++) {
      const y = Math.max(0, Math.floor(i * band - overlap));
      const bottom = Math.min(height, Math.ceil((i + 1) * band + overlap));
      crops.push({ x: 0, y, width, height: bottom - y });
    }
  }
  if (width > height * .8) {
    for (const parts of [2, 3]) {
      const band = width / parts;
      const overlap = Math.min(band * .12, 50);
      for (let i = 0; i < parts; i++) {
        const x = Math.max(0, Math.floor(i * band - overlap));
        const right = Math.min(width, Math.ceil((i + 1) * band + overlap));
        crops.push({ x, y: 0, width: right - x, height });
      }
    }
  }
  return crops.filter((crop) => crop.width >= 40 && crop.height >= 40);
}

function formatZxingSymbology(value) {
  const enumName = window.ZXingBrowser?.BarcodeFormat?.[value];
  return normalizeSymbologyName(enumName || String(value ?? 'Barcode'));
}

function normalizeSymbologyName(value) {
  const raw = String(value || '').trim().toLowerCase();
  const map = {
    code_128: 'Code 128',
    code128: 'Code 128',
    code_39: 'Code 39',
    code39: 'Code 39',
    ean_13: 'EAN-13',
    ean13: 'EAN-13',
    ean_8: 'EAN-8',
    ean8: 'EAN-8',
    upc_a: 'UPC-A',
    upca: 'UPC-A',
    upc_e: 'UPC-E',
    upce: 'UPC-E',
    qr_code: 'QR Code',
    qrcode: 'QR Code',
    data_matrix: 'Data Matrix',
    datamatrix: 'Data Matrix',
    pdf_417: 'PDF417',
    pdf417: 'PDF417',
    itf: 'ITF',
  };
  return map[raw.replace(/[^a-z0-9_]+/g, '')] || String(value || 'Barcode').replaceAll('_', ' ');
}

function setSideResult(side, result) {
  const state = sides[side];
  state.sourceType = result.sourceType || '';
  state.sourceName = result.sourceName || state.file?.name || '';
  state.barcodes = result.barcodes || [];
  state.notes = result.notes || [];
  if (!result.keepPreview) {
    cleanupImageUrl(state);
    const preview = $(`${side}Preview`);
    preview.innerHTML = '';
    preview.classList.add('hidden');
  }
  renderSide(side);
  refreshCompareButton();
  if (canCompare()) runComparison();
}

function renderSide(side) {
  const state = sides[side];
  $(`${side}Count`).textContent = String(state.barcodes.length);
  const status = $(`${side}Status`);
  const typeLabel = sourceTypeLabel(state.sourceType);
  const noteHtml = state.notes.map((note) => `<div>${escapeHtml(note)}</div>`).join('');
  status.innerHTML = state.sourceName
    ? `<strong>${escapeHtml(state.sourceName)}</strong>${typeLabel ? ` · ${escapeHtml(typeLabel)}` : ''}${noteHtml ? `<div class="status-notes">${noteHtml}</div>` : ''}`
    : 'No source loaded.';

  const box = $(`${side}Barcodes`);
  if (!state.barcodes.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = state.barcodes.map((barcode, index) => renderBarcodeCard(barcode, index)).join('');
}

function renderBarcodeCard(barcode, index) {
  const a = barcode.analysis;
  const evidenceClass = barcode.evidence === 'decoded' || barcode.evidence === 'direct' ? 'pass' : 'warn';
  return `<div class="source-barcode-card">
    <div class="source-barcode-head">
      <span class="barcode-number">${index + 1}</span>
      <div>
        <div class="barcode-title">${escapeHtml(barcode.name || `Barcode ${index + 1}`)}</div>
        <div class="barcode-subtitle">${escapeHtml(barcode.symbology || 'Unknown symbology')}</div>
      </div>
      <span class="evidence-badge ${evidenceClass}">${escapeHtml(evidenceLabel(barcode.evidence))}</span>
    </div>
    <div class="payload-block">
      <div class="payload-label">Scannable payload</div>
      <code>${renderVisiblePayload(barcode.rawData)}</code>
    </div>
    <div class="barcode-facts">
      <span>${escapeHtml(a.formatSignature)}</span>
      <span>${a.gsPositions.length ? `${a.gsPositions.length} GS separator${a.gsPositions.length === 1 ? '' : 's'}` : 'No GS separators'}</span>
      <span>${barcode.leadingFnc1 === true ? 'Leading FNC1' : barcode.leadingFnc1 === false ? 'No leading FNC1' : 'Leading FNC1 unknown'}</span>
    </div>
    ${barcode.evidenceNote ? `<div class="barcode-note">${escapeHtml(barcode.evidenceNote)}</div>` : ''}
  </div>`;
}

function setStatus(side, message) {
  $(`${side}Status`).textContent = message;
}

function refreshCompareButton() {
  $('compareButton').disabled = !canCompare();
  if (!canCompare()) {
    $('analysisEmpty').classList.remove('hidden');
    $('analysisResults').classList.add('hidden');
  }
}

function canCompare() {
  return sides.reference.barcodes.length > 0 && sides.candidate.barcodes.length > 0;
}

function runComparison() {
  if (!canCompare()) return;
  const strictOrder = $('strictOrder').checked;
  const pairs = pairBarcodes(sides.reference.barcodes, sides.candidate.barcodes, strictOrder);
  const compared = pairs.map((pair) => ({ ...pair, comparison: compareBarcodeFormats(pair.reference, pair.candidate) }));
  renderComparison(compared);
}

function pairBarcodes(reference, candidate, strictOrder) {
  if (strictOrder) {
    const count = Math.max(reference.length, candidate.length);
    return Array.from({ length: count }, (_, index) => ({
      reference: reference[index] || null,
      candidate: candidate[index] || null,
      referenceIndex: index,
      candidateIndex: index,
    }));
  }

  const unused = new Set(candidate.map((_, index) => index));
  const pairs = [];
  reference.forEach((ref, referenceIndex) => {
    let bestIndex = -1;
    let bestScore = -Infinity;
    for (const candidateIndex of unused) {
      const score = pairingScore(ref, candidate[candidateIndex]);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = candidateIndex;
      }
    }
    if (bestIndex >= 0) {
      unused.delete(bestIndex);
      pairs.push({ reference: ref, candidate: candidate[bestIndex], referenceIndex, candidateIndex: bestIndex });
    } else {
      pairs.push({ reference: ref, candidate: null, referenceIndex, candidateIndex: -1 });
    }
  });
  for (const candidateIndex of unused) {
    pairs.push({ reference: null, candidate: candidate[candidateIndex], referenceIndex: -1, candidateIndex });
  }
  return pairs;
}

function pairingScore(a, b) {
  if (!a || !b) return -1000;
  let score = 0;
  const aiA = a.analysis.aiSegments.map((segment) => segment.ai);
  const aiB = b.analysis.aiSegments.map((segment) => segment.ai);
  if (aiA.length && aiB.length) {
    if (aiA[0] === aiB[0]) score += 100;
    score += commonPrefixCount(aiA, aiB) * 30;
  }
  if (normalizeSymbology(a.symbology) === normalizeSymbology(b.symbology)) score += 20;
  if (a.analysis.gsPositions.length === b.analysis.gsPositions.length) score += 10;
  score -= Math.abs(a.analysis.valueShapeLength - b.analysis.valueShapeLength) * 2;
  if (a.name && b.name && normalizeName(a.name) === normalizeName(b.name)) score += 60;
  return score;
}

function compareBarcodeFormats(reference, candidate) {
  if (!reference) return { status: 'fail', issues: [{ severity: 'fail', text: 'Candidate has an extra barcode with no reference match.' }], info: [] };
  if (!candidate) return { status: 'fail', issues: [{ severity: 'fail', text: 'Reference barcode has no candidate match.' }], info: [] };

  const issues = [];
  const info = [];
  const ra = reference.analysis;
  const ca = candidate.analysis;

  if (reference.symbology && candidate.symbology && normalizeSymbology(reference.symbology) !== normalizeSymbology(candidate.symbology)) {
    issues.push({ severity: 'fail', text: `Symbology differs: reference ${reference.symbology}, candidate ${candidate.symbology}.` });
  }

  if (reference.leadingFnc1 != null && candidate.leadingFnc1 != null && reference.leadingFnc1 !== candidate.leadingFnc1) {
    issues.push({ severity: 'fail', text: reference.leadingFnc1 ? 'Candidate is missing the reference leading FNC1 / GS1 marker.' : 'Candidate contains a leading FNC1 / GS1 marker that the reference does not.' });
  } else if (reference.leadingFnc1 !== candidate.leadingFnc1 && (reference.leadingFnc1 == null || candidate.leadingFnc1 == null)) {
    info.push({ severity: 'warn', text: 'Leading FNC1 cannot be fully compared because one source does not expose that flag.' });
  }

  if (!arraysEqual(ra.gsPositions, ca.gsPositions)) {
    issues.push({ severity: 'fail', text: `GS separator placement differs: reference ${formatPositions(ra.gsPositions)}, candidate ${formatPositions(ca.gsPositions)}.` });
  }

  const refAis = ra.aiSegments.map((segment) => segment.ai);
  const candAis = ca.aiSegments.map((segment) => segment.ai);
  if (refAis.length || candAis.length) {
    if (!arraysEqual(refAis, candAis)) {
      const missing = refAis.filter((ai) => !candAis.includes(ai));
      const extra = candAis.filter((ai) => !refAis.includes(ai));
      const exactPrefixOmission = refAis.length && !candAis.length && ca.plainPayload === ra.payloadWithoutRecognizedAis;
      if (exactPrefixOmission) {
        issues.push({ severity: 'fail', text: `Candidate data matches the reference value portion but omits prefix ${refAis.join('')}.` });
      } else {
        if (missing.length) issues.push({ severity: 'fail', text: `Candidate is missing application identifier prefix${missing.length === 1 ? '' : 'es'}: ${missing.join(', ')}.` });
        if (extra.length) issues.push({ severity: 'fail', text: `Candidate has additional application identifier prefix${extra.length === 1 ? '' : 'es'}: ${extra.join(', ')}.` });
        if (!missing.length && !extra.length) issues.push({ severity: 'fail', text: `Application identifier order differs: reference ${refAis.join(' → ')}, candidate ${candAis.join(' → ')}.` });
      }
    }
  }

  if (refAis.length && candAis.length && arraysEqual(refAis, candAis)) {
    compareAiSegments(ra.aiSegments, ca.aiSegments, issues, info);
  } else if (!refAis.length && !candAis.length) {
    compareGenericShape(ra, ca, issues, info);
  }

  if (!issues.length) {
    if (ra.plainPayload !== ca.plainPayload) info.push({ severity: 'pass', text: 'Business data differs, but the barcode format matches.' });
    else info.push({ severity: 'pass', text: 'Barcode payload and format match.' });
  }

  const status = issues.some((issue) => issue.severity === 'fail') ? 'fail' : info.some((item) => item.severity === 'warn') ? 'warn' : 'pass';
  return { status, issues, info };
}

function compareAiSegments(referenceSegments, candidateSegments, issues, info) {
  for (let i = 0; i < Math.min(referenceSegments.length, candidateSegments.length); i++) {
    const ref = referenceSegments[i];
    const cand = candidateSegments[i];
    if (ref.ai !== cand.ai) continue;
    if (!ref.valueLengthKnown || !cand.valueLengthKnown) {
      info.push({ severity: 'warn', text: `AI ${ref.ai} contains a runtime placeholder on one side; prefix/control format can be checked, but runtime value type and length cannot be verified.` });
    } else {
      if (ref.valueClass !== cand.valueClass) {
        issues.push({ severity: 'fail', text: `AI ${ref.ai} value type differs: reference ${ref.valueClass}, candidate ${cand.valueClass}.` });
      }
      if (ref.value.length !== cand.value.length) {
        issues.push({ severity: 'fail', text: `AI ${ref.ai} value length differs: reference ${ref.value.length}, candidate ${cand.value.length}.` });
      }
    }
    if (cand.lengthValid === false) {
      const rule = cand.fixedLength != null ? `exactly ${cand.fixedLength}` : `no more than ${cand.maxLength}`;
      issues.push({ severity: 'fail', text: `AI ${cand.ai} candidate value length is invalid; GS1 expects ${rule} data characters.` });
    }
    if (cand.checkDigitValid === false) issues.push({ severity: 'fail', text: `AI ${cand.ai} candidate check digit is invalid.` });
    if (ref.checkDigitValid === false) info.push({ severity: 'warn', text: `Reference AI ${ref.ai} check digit does not validate; confirm the reference data before relying on this comparison.` });
    if (ref.value === cand.value) info.push({ severity: 'pass', text: `AI ${ref.ai} value is identical.` });
  }
}

function compareGenericShape(reference, candidate, issues, info) {
  if (reference.characterClass !== candidate.characterClass) {
    issues.push({ severity: 'fail', text: `Payload character type differs: reference ${reference.characterClass}, candidate ${candidate.characterClass}.` });
  }
  if (!reference.hasPlaceholder && !candidate.hasPlaceholder && reference.plainPayload.length !== candidate.plainPayload.length) {
    issues.push({ severity: 'fail', text: `Payload length differs: reference ${reference.plainPayload.length}, candidate ${candidate.plainPayload.length}.` });
  }
  if (reference.plainPayload !== candidate.plainPayload) info.push({ severity: 'pass', text: 'Literal data differs; comparison is based on structure.' });
}

function renderComparison(pairs) {
  $('analysisEmpty').classList.add('hidden');
  $('analysisResults').classList.remove('hidden');
  const passCount = pairs.filter((pair) => pair.comparison.status === 'pass').length;
  const warnCount = pairs.filter((pair) => pair.comparison.status === 'warn').length;
  const failCount = pairs.filter((pair) => pair.comparison.status === 'fail').length;
  const overall = failCount ? 'fail' : warnCount ? 'warn' : 'pass';
  const title = overall === 'pass' ? 'Formats match' : overall === 'warn' ? 'Formats mostly match — review evidence' : 'Format differences found';
  $('analysisSummary').innerHTML = `<div class="verdict ${overall}"><div class="verdict-icon">${overall === 'pass' ? '✓' : overall === 'warn' ? '!' : '×'}</div><div><div class="verdict-title">${title}</div><div class="verdict-subtitle">${passCount} pass · ${warnCount} review · ${failCount} mismatch</div></div></div>`;
  $('pairResults').innerHTML = pairs.map((pair, index) => renderPairResult(pair, index)).join('');
}

function renderPairResult(pair, index) {
  const comparison = pair.comparison;
  const ref = pair.reference;
  const cand = pair.candidate;
  const messages = [...comparison.issues, ...comparison.info];
  return `<article class="pair-card ${comparison.status}">
    <div class="pair-head">
      <div><span class="pair-index">${index + 1}</span><strong>${escapeHtml(ref?.name || cand?.name || `Barcode ${index + 1}`)}</strong></div>
      <span class="pair-status ${comparison.status}">${comparison.status === 'pass' ? 'Match' : comparison.status === 'warn' ? 'Review' : 'Mismatch'}</span>
    </div>
    <div class="pair-columns">
      ${renderPairSide('Reference', ref)}
      <div class="pair-arrow">→</div>
      ${renderPairSide('Candidate', cand)}
    </div>
    <div class="finding-list">
      ${messages.map((message) => `<div class="finding ${message.severity}"><span>${message.severity === 'fail' ? '×' : message.severity === 'warn' ? '!' : '✓'}</span><div>${escapeHtml(message.text)}</div></div>`).join('')}
    </div>
  </article>`;
}

function renderPairSide(label, barcode) {
  if (!barcode) return `<div class="pair-side missing"><div class="pair-side-label">${label}</div><div class="missing-text">No barcode</div></div>`;
  const a = barcode.analysis;
  return `<div class="pair-side">
    <div class="pair-side-label">${label}</div>
    <div class="pair-payload">${renderVisiblePayload(barcode.rawData)}</div>
    <div class="pair-meta"><span>${escapeHtml(barcode.symbology || 'Unknown')}</span><span>${escapeHtml(a.formatSignature)}</span></div>
    <div class="pair-controls"><span>${barcode.leadingFnc1 === true ? 'FNC1 start' : barcode.leadingFnc1 === false ? 'No FNC1 start' : 'FNC1 start ?'}</span><span>${a.gsPositions.length ? `GS @ ${a.gsPositions.join(', ')}` : 'No GS'}</span></div>
  </div>`;
}

function makeBarcode(input) {
  const rawData = normalizeControlNotation(input.rawData ?? '');
  const analysis = analyzePayload(rawData, input.aiHints || []);
  return {
    id: input.id || crypto.randomUUID?.() || Math.random().toString(36).slice(2),
    sourceKind: input.sourceKind || '',
    name: input.name || 'Barcode',
    symbology: input.symbology || '',
    rawData,
    leadingFnc1: input.leadingFnc1 ?? null,
    evidence: input.evidence || 'recovered',
    evidenceNote: input.evidenceNote || '',
    analysis,
  };
}

function analyzePayload(rawData, aiHints = []) {
  const normalized = normalizeControlNotation(rawData);
  const gsPositions = [];
  let visibleIndex = 0;
  for (const char of normalized) {
    if (char === GS) gsPositions.push(visibleIndex);
    else visibleIndex++;
  }
  const plainPayload = normalized.replaceAll(GS, '');
  const hasPlaceholder = /\{\{[^}]+\}\}/.test(plainPayload);
  const aiSegments = parseGs1Segments(normalized, aiHints);
  const recognizedAiText = aiSegments.map((segment) => segment.ai).join('');
  const payloadWithoutRecognizedAis = aiSegments.length
    ? aiSegments.map((segment) => segment.value).join('')
    : plainPayload;
  const formatSignature = aiSegments.length
    ? aiSegments.map((segment) => `AI ${segment.ai} · ${shapeLabel(segment.value)}`).join(' / ') + (gsPositions.length ? ` · ${gsPositions.length} GS` : '')
    : `${shapeLabel(plainPayload)}${gsPositions.length ? ` · ${gsPositions.length} GS` : ''}`;
  return {
    plainPayload,
    gsPositions,
    aiSegments,
    recognizedAiText,
    payloadWithoutRecognizedAis,
    formatSignature,
    characterClass: charClass(plainPayload),
    hasPlaceholder,
    valueShapeLength: plainPayload.replace(/\{\{[^}]+\}\}/g, '').length,
  };
}

function parseGs1Segments(payload, aiHints = []) {
  const hints = aiHints.filter(Boolean);
  if (hints.length) {
    const noGs = payload.replaceAll(GS, '');
    const segments = [];
    let cursor = 0;
    for (const ai of hints) {
      if (noGs.slice(cursor, cursor + ai.length) === ai) cursor += ai.length;
      const def = findAiDef(ai);
      let value = '';
      if (def?.fixed != null) {
        value = noGs.slice(cursor, cursor + def.fixed);
        cursor += value.length;
      } else {
        value = noGs.slice(cursor);
        cursor = noGs.length;
      }
      segments.push(makeAiSegment(ai, value, def));
    }
    return segments;
  }

  const segments = [];
  let cursor = 0;
  while (cursor < payload.length) {
    if (payload[cursor] === GS) {
      cursor++;
      continue;
    }
    const remaining = payload.slice(cursor);
    const def = AI_DEFS.find((item) => remaining.startsWith(item.ai));
    if (!def) break;
    cursor += def.ai.length;
    let value = '';
    if (def.fixed != null) {
      const rawSlice = payload.slice(cursor);
      let consumed = 0;
      for (const char of rawSlice) {
        if (char === GS) break;
        if (consumed >= def.fixed) break;
        value += char;
        consumed++;
      }
      cursor += consumed;
      if (payload[cursor] === GS) cursor++;
    } else {
      const gsIndex = payload.indexOf(GS, cursor);
      if (gsIndex >= 0) {
        value = payload.slice(cursor, gsIndex);
        cursor = gsIndex + 1;
      } else {
        value = payload.slice(cursor);
        cursor = payload.length;
      }
    }
    segments.push(makeAiSegment(def.ai, value, def));
  }
  return segments;
}

function makeAiSegment(ai, value, def) {
  const valueLengthKnown = !/\{\{[^}]+\}\}/.test(value);
  const fixedLength = def?.fixed ?? null;
  const maxLength = def?.variable ?? null;
  const lengthValid = !valueLengthKnown ? null : fixedLength != null ? value.length === fixedLength : maxLength != null ? value.length <= maxLength : true;
  const checkDigitValid = valueLengthKnown && ['00', '01', '02'].includes(ai) && /^\d+$/.test(value) && lengthValid
    ? validateGs1Mod10(value)
    : null;
  return {
    ai,
    label: def?.label || 'GS1 application identifier',
    value,
    valueClass: charClass(value),
    valueLengthKnown,
    fixedLength,
    maxLength,
    lengthValid,
    checkDigitValid,
  };
}

function validateGs1Mod10(value) {
  if (!/^\d{2,}$/.test(value)) return false;
  const digits = [...value].map(Number);
  const check = digits.pop();
  let sum = 0;
  let weight = 3;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += digits[i] * weight;
    weight = weight === 3 ? 1 : 3;
  }
  return ((10 - (sum % 10)) % 10) === check;
}

function findAiDef(ai) {
  return AI_DEFS.find((item) => item.ai === ai) || null;
}

function shapeLabel(value) {
  if (!value) return 'empty';
  if (/\{\{[^}]+\}\}/.test(value)) {
    const literal = value.replace(/\{\{[^}]+\}\}/g, '');
    return literal ? `${charClass(literal)} + variable` : 'variable value';
  }
  return `${charClass(value)} ${value.length}`;
}

function charClass(value) {
  if (!value) return 'empty';
  if (/\{\{[^}]+\}\}/.test(value)) return 'dynamic';
  if (/^\d+$/.test(value)) return 'numeric';
  if (/^[A-Za-z]+$/.test(value)) return 'alpha';
  if (/^[A-Za-z0-9]+$/.test(value)) return 'alphanumeric';
  return 'mixed';
}

function parseManualBarcodes(text, side) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line, index) => {
    let symbology = 'Scanner output';
    let payload = line;
    const divider = line.indexOf('|');
    if (divider >= 0) {
      symbology = line.slice(0, divider).trim() || symbology;
      payload = line.slice(divider + 1).trim();
    }
    return makeBarcode({
      id: `${side}-manual-${index + 1}`,
      sourceKind: 'manual',
      name: `Manual barcode ${index + 1}`,
      symbology,
      rawData: payload,
      leadingFnc1: null,
      evidence: 'direct',
      evidenceNote: 'Entered as scanner-visible data.',
    });
  });
}

function parseZplBarcodes(text, side) {
  const tokens = tokenizeZpl(text);
  const barcodes = [];
  let activeBarcode = null;
  let hexIndicator = null;
  let fieldIndex = 0;

  for (const token of tokens) {
    if (isBarcodeCommand(token.command)) {
      activeBarcode = parseBarcodeCommand(token);
      hexIndicator = null;
      continue;
    }
    if (token.command === 'FH') {
      hexIndicator = token.params?.[0] || '_';
      continue;
    }
    if (token.command === 'FD' && activeBarcode) {
      fieldIndex++;
      const decoded = decodeZplFieldData(token.data, activeBarcode.command, hexIndicator);
      barcodes.push(makeBarcode({
        id: `${side}-zpl-${fieldIndex}`,
        sourceKind: 'zpl',
        name: `${activeBarcode.label} ${fieldIndex}`,
        symbology: activeBarcode.symbology,
        rawData: decoded.data,
        leadingFnc1: decoded.leadingFnc1,
        evidence: 'direct',
        evidenceNote: decoded.notes.join(' '),
      }));
      activeBarcode = null;
      hexIndicator = null;
      continue;
    }
    if (token.command === 'FS') {
      activeBarcode = null;
      hexIndicator = null;
    }
  }
  return barcodes;
}

function tokenizeZpl(text) {
  const tokens = [];
  const re = /\^([A-Z0-9@]{1,2})([^\^~]*)/gi;
  let match;
  while ((match = re.exec(text))) {
    const command = match[1].toUpperCase();
    const data = match[2] ?? '';
    tokens.push({ command, data, params: data.split(',') });
  }
  return tokens;
}

function isBarcodeCommand(command) {
  return ['BC', 'B3', 'BE', 'BU', 'B8', 'B9', 'BQ', 'BX', 'B7', 'BI', 'BJ', 'BK', 'BL', 'BM', 'BS'].includes(command);
}

function parseBarcodeCommand(token) {
  const map = {
    BC: ['Code 128', 'Code 128'],
    B3: ['Code 39', 'Code 39'],
    BE: ['EAN-13', 'EAN-13'],
    BU: ['UPC-A', 'UPC-A'],
    B8: ['EAN-8', 'EAN-8'],
    B9: ['UPC-E', 'UPC-E'],
    BQ: ['QR Code', 'QR Code'],
    BX: ['Data Matrix', 'Data Matrix'],
    B7: ['PDF417', 'PDF417'],
    BI: ['Industrial 2 of 5', 'Industrial 2 of 5'],
    BJ: ['Standard 2 of 5', 'Standard 2 of 5'],
    BK: ['ANSI Codabar', 'Codabar'],
    BL: ['LOGMARS', 'LOGMARS'],
    BM: ['MSI', 'MSI'],
    BS: ['UPC/EAN extensions', 'UPC/EAN'],
  };
  const [symbology, label] = map[token.command] || [token.command, token.command];
  return { command: token.command, symbology, label, params: token.params };
}

function decodeZplFieldData(data, barcodeCommand, hexIndicator) {
  let value = data;
  const notes = [];
  let leadingFnc1 = false;

  if (hexIndicator) value = decodeFieldHex(value, hexIndicator);
  value = normalizeControlNotation(value);

  if (barcodeCommand === 'BC') {
    let output = '';
    for (let i = 0; i < value.length; i++) {
      if (value[i] === '>' && i + 1 < value.length) {
        const code = value[i + 1];
        if (code === ';') {
          notes.push('Code 128 subset C start instruction detected.');
          i++;
          continue;
        }
        if (code === '8') {
          if (!output.length) {
            leadingFnc1 = true;
            notes.push('Leading FNC1 / GS1 marker detected.');
          } else {
            output += GS;
            notes.push('Interior FNC1 treated as GS separator.');
          }
          i++;
          continue;
        }
      }
      output += value[i];
    }
    value = output;
  }

  return { data: value, leadingFnc1, notes };
}

function decodeFieldHex(value, indicator) {
  const escaped = indicator.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return value.replace(new RegExp(`${escaped}([0-9A-Fa-f]{2})`, 'g'), (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function normalizeSqlWrappedZpl(text) {
  let out = text;
  out = out.replace(/'\s*\+\s*ISNULL\(\s*(@[A-Za-z0-9_]+)\s*,\s*''\s*\)\s*\+\s*'/g, (_, variable) => `{{${variable}}}`);
  out = out.replace(/'\s*\+\s*COALESCE\(\s*(@[A-Za-z0-9_]+)\s*,\s*''\s*\)\s*\+\s*'/g, (_, variable) => `{{${variable}}}`);
  out = out.replace(/'\s*\+\s*(@[A-Za-z0-9_]+)\s*\+\s*'/g, (_, variable) => `{{${variable}}}`);
  const start = out.indexOf('^XA');
  const end = out.lastIndexOf('^XZ');
  if (start >= 0 && end >= start) out = out.slice(start, end + 3);
  return out;
}

async function parseBtwForValidation(bytes, sourceName, side) {
  const dataJson = parseDataJson(bytes);
  const layout = dataJson?.Layouts?.[0] ?? null;
  const fields = flattenFields(dataJson, layout);
  const pngs = findPngStreams(bytes);
  const objectStream = await decompressBarTenderObjectStream(bytes, pngs);
  const strings = objectStream ? extractUtf16Strings(objectStream) : [];
  const recovered = extractBtwBarcodeObjects(strings, fields, side);
  const notes = [];
  if (!objectStream) notes.push('The BarTender object stream could not be inflated in this browser.');
  if (!fields.length) notes.push('This BTW file does not expose field JSON; barcode payload recovery may be partial.');
  if (!recovered.length) notes.push('No scannable barcode payloads were recovered. Use image/scanner output for an exact comparison.');
  return {
    sourceType: 'btw',
    sourceName,
    barcodes: recovered,
    notes,
  };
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

function extractBtwBarcodeObjects(strings, fields, side) {
  const fieldByProxy = new Map(fields.map((field) => [field.Proxy, field]));
  const roots = [];
  for (let i = 0; i < strings.length; i++) {
    if (/^Root\.MasterSelectedObject\.Barcode/i.test(strings[i].text)) roots.push(i);
  }

  const barcodes = [];
  const seen = new Set();
  let counter = 0;
  for (const rootIndex of roots) {
    const root = strings[rootIndex];
    const block = [];
    for (let i = rootIndex; i < strings.length; i++) {
      if (i > rootIndex && strings[i].text.startsWith('Root.MasterSelectedObject')) break;
      if (strings[i].start - root.start > 9000) break;
      block.push(strings[i]);
    }
    const objectName = getLikelyBtwObjectName(block) || `Barcode ${counter + 1}`;
    const fieldEntries = block.filter((entry) => fieldByProxy.has(entry.text));
    if (!fieldEntries.length) continue;

    const components = [];
    for (const entry of fieldEntries) {
      const field = fieldByProxy.get(entry.text);
      const ai = findNearbyAi(block, entry.start);
      const value = String(field.Value ?? '');
      const component = ai && !value.startsWith(ai) ? `${ai}${value}` : value;
      components.push({ ai, value, component, proxy: entry.text, offset: entry.start });
    }
    components.sort((a, b) => a.offset - b.offset);
    const deduped = [];
    const componentSeen = new Set();
    for (const component of components) {
      const key = `${component.proxy}|${component.ai}|${component.value}`;
      if (componentSeen.has(key)) continue;
      componentSeen.add(key);
      deduped.push(component);
    }
    const rawData = deduped.map((component) => component.component).join('');
    if (!rawData) continue;
    const aiHints = deduped.map((component) => component.ai).filter(Boolean);
    const controlEvidence = block.map((entry) => entry.text).join(' ');
    const hasLiteralGs = /\{GS\}|<GS>|Group Separator/i.test(controlEvidence);
    const leadingFnc1 = /FNC1|GS1-128|GS1 128/i.test(controlEvidence) ? true : null;
    const symbology = block.some((entry) => /Code 128/i.test(entry.text)) ? 'Code 128' : 'Barcode (BTW recovered)';
    const key = `${objectName}|${rawData}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counter++;
    const barcode = makeBarcode({
      id: `${side}-btw-${counter}`,
      sourceKind: 'btw',
      name: objectName,
      symbology,
      rawData: hasLiteralGs ? normalizeControlNotation(rawData) : rawData,
      aiHints,
      leadingFnc1,
      evidence: 'recovered',
      evidenceNote: 'Recovered from BarTender object/data-source structures. Control markers are only reported when exposed by the file.',
    });
    if (aiHints.length) barcode.analysis = analyzePayload(barcode.rawData, aiHints);
    barcodes.push(barcode);
  }

  if (barcodes.length) return barcodes;
  return extractBtwBindingsFallback(strings, fields, side);
}

function extractBtwBindingsFallback(strings, fields, side) {
  const fieldByProxy = new Map(fields.map((field) => [field.Proxy, field]));
  const barcodes = [];
  const seen = new Set();
  let counter = 0;
  for (let i = 0; i < strings.length; i++) {
    const item = strings[i];
    const field = fieldByProxy.get(item.text);
    if (!field) continue;
    let rootIndex = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (item.start - strings[j].start > 3600) break;
      if (strings[j].text.startsWith('Root.MasterSelectedObject')) { rootIndex = j; break; }
    }
    if (rootIndex < 0) continue;
    const block = strings.slice(rootIndex, i + 1);
    const rootText = block[0]?.text ?? '';
    const objectName = getLikelyBtwObjectName(block);
    if (!/barcode/i.test(rootText) && !/barcode|SSCC/i.test(objectName)) continue;
    const ai = findNearbyAi(block, item.start);
    const value = String(field.Value ?? '');
    const rawData = ai && !value.startsWith(ai) ? `${ai}${value}` : value;
    const key = `${objectName}|${item.text}|${rawData}`;
    if (seen.has(key) || !rawData) continue;
    seen.add(key);
    counter++;
    const barcode = makeBarcode({
      id: `${side}-btw-fallback-${counter}`,
      sourceKind: 'btw',
      name: objectName || field.Name || `Barcode ${counter}`,
      symbology: 'Barcode (BTW recovered)',
      rawData,
      aiHints: ai ? [ai] : [],
      leadingFnc1: null,
      evidence: 'recovered',
      evidenceNote: 'Recovered from a BarTender barcode/data-source association.',
    });
    if (ai) barcode.analysis = analyzePayload(barcode.rawData, [ai]);
    barcodes.push(barcode);
  }
  return barcodes;
}

function getLikelyBtwObjectName(block) {
  const skip = /^(Root\.|TextTransforms$|Data Source$|DataSource$|Text 1$|Arial$|999999$|1000000$|0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$|Enter Data$|Sample Prompt$|Functions and Subs$|OnProcessData$|OnPostSerialize$|Box Options$|Box 1$|<ErrorHandling>)/;
  for (const entry of block.slice(1, 12)) {
    if (!skip.test(entry.text) && !entry.text.startsWith('<') && entry.text.length < 120) return entry.text;
  }
  return '';
}

function findNearbyAi(block, fieldOffset) {
  const candidates = [];
  for (const entry of block) {
    if (entry.start >= fieldOffset) break;
    if (fieldOffset - entry.end > 1200) continue;
    if (!/^\d{2,4}$/.test(entry.text)) continue;
    if (findAiDef(entry.text)) candidates.push(entry.text);
  }
  return candidates.length ? candidates[candidates.length - 1] : '';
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
  return (cmf & 0x0f) === 8 && (((cmf << 8) | flg) % 31) === 0;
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
      } else break;
    }
    if (text.length >= 2) strings.push({ start, end: i, text });
    i = Math.max(i + 1, start + 1);
  }
  return strings;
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
  while (pos + 12 <= bytes.length) {
    const length = readUint32BE(bytes, pos);
    const type = asciiFrom(bytes, pos + 4, 4);
    const dataStart = pos + 8;
    const next = dataStart + length + 4;
    if (next > bytes.length) return null;
    if (type === 'IHDR' && length >= 13) {
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
    }
    pos = next;
    if (type === 'IEND') return { start, end: pos, width, height, bytes: bytes.slice(start, pos) };
  }
  return null;
}

function readUint32BE(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function asciiFrom(bytes, offset, length) {
  let result = '';
  for (let i = 0; i < length; i++) result += String.fromCharCode(bytes[offset + i]);
  return result;
}

function indexOfAscii(bytes, ascii, from = 0) {
  const needle = new TextEncoder().encode(ascii);
  outer: for (let i = from; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function normalizeControlNotation(value) {
  return String(value)
    .replace(/\{GS\}/gi, GS)
    .replace(/<GS>/gi, GS)
    .replace(/\\x1d/gi, GS)
    .replace(/\\u001d/gi, GS);
}

function renderVisiblePayload(value) {
  const chunks = String(value).split(GS);
  return chunks.map((chunk, index) => `${escapeHtml(chunk)}${index < chunks.length - 1 ? '<span class="gs-token" title="ASCII 29 Group Separator">{GS}</span>' : ''}`).join('');
}

function formatPositions(positions) {
  return positions.length ? positions.join(', ') : 'none';
}

function commonPrefixCount(a, b) {
  let count = 0;
  while (count < a.length && count < b.length && a[count] === b[count]) count++;
  return count;
}

function arraysEqual(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function normalizeName(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function normalizeSymbology(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function sourceTypeLabel(type) {
  return ({ btw: 'BarTender BTW', zpl: 'ZPL', image: 'Image', manual: 'Manual values', error: 'Error' })[type] || '';
}

function evidenceLabel(value) {
  return ({ direct: 'Direct', decoded: 'Decoded', recovered: 'Recovered' })[value] || 'Partial';
}

function extensionOf(name) {
  return String(name).split('.').pop()?.toLowerCase() || '';
}

function cleanupImageUrl(state) {
  if (state.imageUrl) URL.revokeObjectURL(state.imageUrl);
  state.imageUrl = '';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
}

function escapeAttr(value) {
  return escapeHtml(value);
}
