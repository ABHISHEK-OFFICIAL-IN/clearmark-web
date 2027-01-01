(() => {
  'use strict';

  const isNative = () => typeof window.AndroidBridge !== 'undefined' && !!window.AndroidBridge.isNativeApp?.();

  // Reverse alpha blending constants (matched to pixel-captured Gemini alpha maps)
  const ALPHA_NOISE_FLOOR = 3 / 255;
  const ALPHA_THRESHOLD = 0.002;
  const MAX_ALPHA = 0.99;
  const LOGO_VALUE = 255;

  // ---- Elements ----
  const $ = (id) => document.getElementById(id);
  const themeToggle = $('themeToggle');
  const metaThemeColor = $('meta-theme-color');
  const emptyState = $('emptyState');
  const editorState = $('editorState');
  const dropzone = $('dropzone');
  const pickBtn = $('pickBtn');
  const pickBtnLabel = $('pickBtnLabel');
  const dropHint = $('dropHint');
  const changeImageBtn = $('changeImageBtn');
  const fileInput = $('fileInput');

  const stage = $('stage');
  const beforeCanvas = $('beforeCanvas');
  const afterCanvas = $('afterCanvas');
  const afterClip = $('afterClip');
  const cornerOverlay = $('cornerOverlay');
  const zoomBeforeCanvas = $('zoomBeforeCanvas');
  const zoomAfterCanvas = $('zoomAfterCanvas');
  const zoomAfterClip = $('zoomAfterClip');
  const sliderHandle = $('sliderHandle');
  const labelLeft = $('labelLeft');
  const labelRight = $('labelRight');
  const processingPill = $('processingPill');

  const metaDims = $('metaDims');
  const metaLogo = $('metaLogo');
  const metaTime = $('metaTime');

  const saveBtn = $('saveBtn');
  const saveBtnLabel = $('saveBtnLabel');
  const shareBtn = $('shareBtn');

  const rangeStrength = $('rangeStrength');
  const rangeSize = $('rangeSize');
  const rangeRight = $('rangeRight');
  const rangeBottom = $('rangeBottom');
  const valStrength = $('valStrength');
  const valSize = $('valSize');
  const valRight = $('valRight');
  const valBottom = $('valBottom');
  const exportFormat = $('exportFormat');
  const smoothEdges = $('smoothEdges');
  const autoTuneBtn = $('autoTuneBtn');
  const toastEl = $('toast');

  // ---- Alpha Map Cache ----
  const alphaMaps = {
    48: null,
    96: null,
    ready: null,
  };

  function calculateAlphaMap(imgData) {
    const { width, height, data } = imgData;
    const map = new Float32Array(width * height);
    for (let i = 0; i < map.length; i++) {
      const idx = i * 4;
      const maxChannel = Math.max(data[idx], data[idx + 1], data[idx + 2]);
      map[i] = maxChannel / 255.0;
    }
    return map;
  }

  function loadAlphaImage(src, expectedSize) {
    return new Promise((resolve) => {
      if (!src) return resolve(null);
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = expectedSize;
        c.height = expectedSize;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, expectedSize, expectedSize);
        resolve(calculateAlphaMap(ctx.getImageData(0, 0, expectedSize, expectedSize)));
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function ensureAlphaMaps() {
    if (!alphaMaps.ready) {
      alphaMaps.ready = Promise.all([
        loadAlphaImage(window.CLEARMARK_BG_48, 48),
        loadAlphaImage(window.CLEARMARK_BG_96, 96),
      ]).then(([m48, m96]) => {
        alphaMaps[48] = m48;
        alphaMaps[96] = m96;
      });
    }
    return alphaMaps.ready;
  }

  // Bilinear scaling of an alpha map to any target square size
  function interpolateAlphaMap(src, srcSize, dstSize) {
    if (!src) return null;
    if (srcSize === dstSize) return src;
    const dst = new Float32Array(dstSize * dstSize);
    const scale = (srcSize - 1) / Math.max(1, dstSize - 1);

    for (let y = 0; y < dstSize; y++) {
      const sy = y * scale;
      const y0 = Math.floor(sy);
      const y1 = Math.min(srcSize - 1, y0 + 1);
      const fy = sy - y0;

      for (let x = 0; x < dstSize; x++) {
        const sx = x * scale;
        const x0 = Math.floor(sx);
        const x1 = Math.min(srcSize - 1, x0 + 1);
        const fx = sx - x0;

        const v00 = src[y0 * srcSize + x0];
        const v10 = src[y0 * srcSize + x1];
        const v01 = src[y1 * srcSize + x0];
        const v11 = src[y1 * srcSize + x1];

        const top = v00 + (v10 - v00) * fx;
        const bot = v01 + (v11 - v01) * fx;
        dst[y * dstSize + x] = top + (bot - top) * fy;
      }
    }
    return dst;
  }

  function getAlphaMapForSize(size) {
    if (size === 48 && alphaMaps[48]) return alphaMaps[48];
    if (size === 96 && alphaMaps[96]) return alphaMaps[96];
    if (size <= 64 && alphaMaps[48]) return interpolateAlphaMap(alphaMaps[48], 48, size);
    if (alphaMaps[96]) return interpolateAlphaMap(alphaMaps[96], 96, size);
    if (alphaMaps[48]) return interpolateAlphaMap(alphaMaps[48], 48, size);
    return null;
  }

  // ---- State ----
  const state = {
    sourceImage: null,
    fileName: 'gemini-image.png',
    width: 0,
    height: 0,
    viewMode: 'split', // split | after | before | zoom
    splitPos: 0.5,
    method: 'auto', // auto | reverse | inpaint
    logoSize: 48,
    marginRight: 32,
    marginBottom: 32,
    alphaGain: 1.0,
    autoGain: true,
    autoDetectedLabel: 'Auto',
    smooth: false,
    dragging: false,
    renderTimer: null,
  };

  let toastTimer = null;

  // ---- Theme ----
  function getEffectiveTheme() {
    const saved = localStorage.getItem('clearmark-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const isDark = theme === 'dark';
    metaThemeColor.setAttribute('content', isDark ? '#0b0e14' : '#f6f7fb');
    if (isNative() && window.AndroidBridge.setTheme) {
      try { window.AndroidBridge.setTheme(isDark); } catch (_) {}
    }
  }

  function initTheme() {
    applyTheme(getEffectiveTheme());
    themeToggle.addEventListener('click', () => {
      const next = getEffectiveTheme() === 'dark' ? 'light' : 'dark';
      localStorage.setItem('clearmark-theme', next);
      applyTheme(next);
    });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (!localStorage.getItem('clearmark-theme')) {
        applyTheme(getEffectiveTheme());
      }
    });
  }

  // ---- Toast ----
  function showToast(msg, duration = 2600) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), duration);
  }

  // ---- Native bridge hooks ----
  window.onNativeImagePicked = (dataUrl, fileName) => {
    if (!dataUrl) return;
    loadImageFromSrc(dataUrl, fileName || 'image.png');
  };

  window.onNativeToast = (msg) => {
    if (msg) showToast(msg);
  };

  function openPicker() {
    if (isNative() && window.AndroidBridge.pickImage) {
      try {
        window.AndroidBridge.pickImage();
        return;
      } catch (e) {
        console.warn('Native picker failed, falling back to file input', e);
      }
    }
    fileInput.value = '';
    fileInput.click();
  }

  // ---- Load Image ----
  function loadFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      showToast('Please select a valid image file.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => loadImageFromSrc(reader.result, file.name);
    reader.onerror = () => showToast('Could not read the image.');
    reader.readAsDataURL(file);
  }

  function loadImageFromSrc(src, name) {
    const img = new Image();
    img.onload = async () => {
      await ensureAlphaMaps();
      state.sourceImage = img;
      state.fileName = sanitizeBaseName(name || 'image');
      state.width = img.naturalWidth;
      state.height = img.naturalHeight;

      beforeCanvas.width = state.width;
      beforeCanvas.height = state.height;
      afterCanvas.width = state.width;
      afterCanvas.height = state.height;

      const bCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
      bCtx.drawImage(img, 0, 0);

      emptyState.classList.add('hidden');
      editorState.classList.remove('hidden');

      autoDetectParams();
      setViewMode('split');
      setSplitPosition(0.5);
      processImage();
    };
    img.onerror = () => showToast('Unsupported or corrupted image.');
    img.src = src;
  }

  function sanitizeBaseName(name) {
    return name.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48) || 'image';
  }

  // ---- Spatial Correlation (NCC) for Automatic Gemini Watermark Detection ----
  function computeNCC(imageData, alphaMap, x0, y0, size) {
    if (x0 < 0 || y0 < 0 || x0 + size > imageData.width || y0 + size > imageData.height) {
      return -1;
    }
    const data = imageData.data;
    const n = size * size;
    let sumI = 0, sumA = 0;

    for (let row = 0; row < size; row++) {
      const yOff = (y0 + row) * imageData.width + x0;
      const aOff = row * size;
      for (let col = 0; col < size; col++) {
        const p = (yOff + col) * 4;
        const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        sumI += lum;
        sumA += alphaMap[aOff + col];
      }
    }

    const meanI = sumI / n;
    const meanA = sumA / n;
    let cov = 0, varI = 0, varA = 0;

    for (let row = 0; row < size; row++) {
      const yOff = (y0 + row) * imageData.width + x0;
      const aOff = row * size;
      for (let col = 0; col < size; col++) {
        const p = (yOff + col) * 4;
        const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        const di = lum - meanI;
        const da = alphaMap[aOff + col] - meanA;
        cov += di * da;
        varI += di * di;
        varA += da * da;
      }
    }

    const denom = Math.sqrt(varI * varA);
    const spatial = denom > 1e-6 ? cov / denom : 0;

    // Gradient correlation matches the sharp 4-point star edges even near bright rings/text
    let gCov = 0, gVarI = 0, gVarA = 0;
    for (let row = 1; row < size - 1; row++) {
      const yOff = (y0 + row) * imageData.width + x0;
      const aOff = row * size;
      for (let col = 1; col < size - 1; col++) {
        const pL = (yOff + col - 1) * 4;
        const pR = (yOff + col + 1) * 4;
        const pU = (yOff - imageData.width + col) * 4;
        const pD = (yOff + imageData.width + col) * 4;

        const gIx = (0.299 * (data[pR] - data[pL]) + 0.587 * (data[pR + 1] - data[pL + 1]) + 0.114 * (data[pR + 2] - data[pL + 2]));
        const gIy = (0.299 * (data[pD] - data[pU]) + 0.587 * (data[pD + 1] - data[pU + 1]) + 0.114 * (data[pD + 2] - data[pU + 2]));
        const gAx = alphaMap[aOff + col + 1] - alphaMap[aOff + col - 1];
        const gAy = alphaMap[aOff + size + col] - alphaMap[aOff - size + col];

        gCov += gIx * gAx + gIy * gAy;
        gVarI += gIx * gIx + gIy * gIy;
        gVarA += gAx * gAx + gAy * gAy;
      }
    }
    const gDenom = Math.sqrt(gVarI * gVarA);
    const grad = gDenom > 1e-6 ? gCov / gDenom : 0;

    return spatial * 0.45 + grad * 0.55;
  }

  function autoDetectParams() {
    const w = state.width;
    const h = state.height;
    const bCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
    const fullImg = bCtx.getImageData(0, 0, w, h);

    // 1. Official & common Gemini watermark configs checked via NCC
    const primaryDefault = (w > 1024 && h > 1024)
      ? { logoSize: 96, marginRight: 64, marginBottom: 64 }
      : { logoSize: 48, marginRight: 32, marginBottom: 32 };

    const candidates = [
      { logoSize: 96, marginRight: 64, marginBottom: 64 },
      { logoSize: 48, marginRight: 32, marginBottom: 32 },
      { logoSize: 48, marginRight: 96, marginBottom: 96 },
      { logoSize: 96, marginRight: 192, marginBottom: 192 },
      { logoSize: 36, marginRight: 96, marginBottom: 96 },
      { logoSize: 96, marginRight: 32, marginBottom: 32 },
      { logoSize: 96, marginRight: 48, marginBottom: 48 },
      { logoSize: 48, marginRight: 24, marginBottom: 24 },
      { logoSize: 48, marginRight: 89, marginBottom: 89 },
      { logoSize: 46, marginRight: 32, marginBottom: 32 },
      { logoSize: 64, marginRight: 42, marginBottom: 42 },
      { logoSize: 72, marginRight: 48, marginBottom: 48 },
      { logoSize: 80, marginRight: 48, marginBottom: 48 },
      { logoSize: 88, marginRight: 52, marginBottom: 52 },
    ];

    let best = primaryDefault;
    let bestScore = -1;

    for (const c of candidates) {
      if (c.logoSize > w - c.marginRight || c.logoSize > h - c.marginBottom) continue;
      const map = getAlphaMapForSize(c.logoSize);
      if (!map) continue;
      const x0 = w - c.marginRight - c.logoSize;
      const y0 = h - c.marginBottom - c.logoSize;
      const score = computeNCC(fullImg, map, x0, y0, c.logoSize);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }

    // 2. If standard anchors didn't lock strongly, scan the bottom-right quadrant across scales
    if (bestScore < 0.62) {
      const searchW = Math.min(w, Math.max(200, Math.round(w * 0.28)));
      const searchH = Math.min(h, Math.max(200, Math.round(h * 0.28)));
      const scales = [48, 60, 72, 84, 96, 112].filter((s) => s < Math.min(searchW, searchH));

      for (const s of scales) {
        const map = getAlphaMapForSize(s);
        if (!map) continue;
        const maxMR = Math.max(0, searchW - s);
        const maxMB = Math.max(0, searchH - s);
        for (let mr = 8; mr <= maxMR; mr += 8) {
          for (let mb = 8; mb <= maxMB; mb += 8) {
            const x0 = w - mr - s;
            const y0 = h - mb - s;
            const score = computeNCC(fullImg, map, x0, y0, s);
            if (score > bestScore) {
              bestScore = score;
              best = { logoSize: s, marginRight: mr, marginBottom: mb };
            }
          }
        }
      }
    }

    // 3. Fine 1px/2px local refinement around the winning anchor
    if (bestScore >= 0.18) {
      const baseMap = getAlphaMapForSize(best.logoSize);
      if (baseMap) {
        let localBest = { ...best };
        let localScore = bestScore;
        for (let dr = -8; dr <= 8; dr += 2) {
          for (let db = -8; db <= 8; db += 2) {
            const mr = best.marginRight + dr;
            const mb = best.marginBottom + db;
            if (mr < 0 || mb < 0 || mr + best.logoSize > w || mb + best.logoSize > h) continue;
            const x0 = w - mr - best.logoSize;
            const y0 = h - mb - best.logoSize;
            const s = computeNCC(fullImg, baseMap, x0, y0, best.logoSize);
            if (s > localScore) {
              localScore = s;
              localBest = { logoSize: best.logoSize, marginRight: mr, marginBottom: mb };
            }
          }
        }
        best = localBest;
        bestScore = localScore;
      }
    }

    // Fallback to Gemini's standard rule if corner has no star signal
    if (bestScore < 0.18) {
      best = primaryDefault;
    }

    state.logoSize = Math.min(best.logoSize, Math.max(20, Math.floor(Math.min(w, h) * 0.45)));
    state.marginRight = Math.min(best.marginRight, Math.max(0, w - state.logoSize));
    state.marginBottom = Math.min(best.marginBottom, Math.max(0, h - state.logoSize));
    state.alphaGain = 1.0;
    state.autoGain = true;
    state.autoDetectedLabel = bestScore >= 0.45 ? 'Locked' : 'Auto';

    syncControls();
  }

  function computeStarResidual(data, alphaMap, size) {
    let inSum = 0, inN = 0;
    let outSum = 0, outN = 0;
    for (let i = 0; i < size * size; i++) {
      const a = alphaMap[i];
      const p = i * 4;
      const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      if (a > 0.12) {
        inSum += lum;
        inN++;
      } else if (a < 0.01) {
        outSum += lum;
        outN++;
      }
    }
    if (inN < 4 || outN < 4) return 0;
    return (inSum / inN) - (outSum / outN);
  }

  function syncControls() {
    const maxDim = Math.max(40, Math.min(220, Math.floor(Math.min(state.width, state.height) * 0.5)));
    rangeSize.max = String(maxDim);
    rangeRight.max = String(Math.min(220, Math.max(20, state.width - state.logoSize)));
    rangeBottom.max = String(Math.min(220, Math.max(20, state.height - state.logoSize)));

    rangeSize.value = String(state.logoSize);
    rangeRight.value = String(state.marginRight);
    rangeBottom.value = String(state.marginBottom);
    rangeStrength.value = String(state.alphaGain.toFixed(2));

    valSize.textContent = `${state.logoSize}px`;
    valRight.textContent = `${state.marginRight}px`;
    valBottom.textContent = `${state.marginBottom}px`;
    valStrength.textContent = state.autoGain ? 'Auto' : `${state.alphaGain.toFixed(2)}×`;
  }

  // ---- Watermark Removal Engine ----
  function processImage() {
    if (!state.sourceImage) return;
    const t0 = performance.now();
    processingPill.classList.remove('hidden');

    const w = state.width;
    const h = state.height;
    const size = Math.min(state.logoSize, Math.min(w, h));
    const x0 = Math.max(0, Math.min(w - size, w - state.marginRight - size));
    const y0 = Math.max(0, Math.min(h - size, h - state.marginBottom - size));

    const aCtx = afterCanvas.getContext('2d', { willReadFrequently: true });
    aCtx.drawImage(beforeCanvas, 0, 0);

    const region = aCtx.getImageData(x0, y0, size, size);
    const data = region.data;
    const origCopy = new Uint8ClampedArray(data);
    const alphaMap = getAlphaMapForSize(size);

    let modeLabel = 'Exact Reverse';

    if (alphaMap) {
      if (state.method === 'auto') {
        // 1. Auto-pick best alphaGain minimizing star-vs-ring residual
        let bestGain = 1.0;
        let bestAbsRes = Infinity;
        for (const g of [0.85, 0.95, 1.0, 1.1, 1.25, 1.45, 1.7, 1.95]) {
          const test = new Uint8ClampedArray(origCopy);
          applyReverseAlphaBlend(test, alphaMap, size, g, false);
          const res = Math.abs(computeStarResidual(test, alphaMap, size));
          if (res < bestAbsRes) {
            bestAbsRes = res;
            bestGain = g;
          }
        }

        // Apply best reverse blend
        applyReverseAlphaBlend(data, alphaMap, size, bestGain, state.smooth);

        // 2. Check if a ghost star still remains (e.g., high-opacity white star / heavy JPEG)
        const postRes = Math.abs(computeStarResidual(data, alphaMap, size));
        if (postRes > 6 || bestGain >= 1.45) {
          // Run clean harmonic/diffusion inpainting on the exact star mask
          data.set(origCopy);
          applySmartPatch(data, alphaMap, size);
          modeLabel = 'Auto Patch';
        } else {
          modeLabel = `Auto (${bestGain.toFixed(2)}×)`;
        }
      } else if (state.method === 'reverse') {
        applyReverseAlphaBlend(data, alphaMap, size, state.alphaGain, state.smooth);
        modeLabel = 'Reverse';
      } else {
        applySmartPatch(data, alphaMap, size);
        modeLabel = 'Smart Patch';
      }
      aCtx.putImageData(region, x0, y0);
    }

    renderCornerZoom(x0, y0, size);

    const elapsed = Math.max(1, Math.round(performance.now() - t0));
    metaDims.textContent = `${w} × ${h}`;
    metaLogo.textContent = `${size}px · ${modeLabel}`;
    metaTime.textContent = `${elapsed} ms`;

    processingPill.classList.add('hidden');
  }

  function applyReverseAlphaBlend(data, alphaMap, size, alphaGain, doSmooth) {
    for (let i = 0; i < size * size; i++) {
      const rawAlpha = alphaMap[i];
      const alphaMagnitude = Math.abs(rawAlpha);
      const signalAlpha = Math.max(0, alphaMagnitude - ALPHA_NOISE_FLOOR) * alphaGain;

      if (signalAlpha < ALPHA_THRESHOLD) continue;

      const alpha = Math.min(alphaMagnitude * alphaGain, MAX_ALPHA);
      const oneMinusAlpha = 1.0 - alpha;
      const p = i * 4;

      for (let c = 0; c < 3; c++) {
        const original = (data[p + c] - alpha * LOGO_VALUE) / oneMinusAlpha;
        data[p + c] = Math.max(0, Math.min(255, Math.round(original)));
      }
    }

    // Optional light boundary-only smoothing for heavily JPEG-compressed images
    if (doSmooth) {
      const out = new Uint8ClampedArray(data);
      for (let y = 1; y < size - 1; y++) {
        for (let x = 1; x < size - 1; x++) {
          const i = y * size + x;
          const a = alphaMap[i];
          if (a > 0.04 && a < 0.25) {
            const p = i * 4;
            for (let c = 0; c < 3; c++) {
              const avg =
                (out[p + c] * 2 +
                  out[((y - 1) * size + x) * 4 + c] +
                  out[((y + 1) * size + x) * 4 + c] +
                  out[(y * size + x - 1) * 4 + c] +
                  out[(y * size + x + 1) * 4 + c]) / 6;
              data[p + c] = Math.round(avg);
            }
          }
        }
      }
    }
  }

  // Iterative neighbor diffusion inside the exact (slightly dilated) sparkle alpha mask
  function applySmartPatch(data, alphaMap, size) {
    const baseFill = new Uint8Array(size * size);
    const fill = new Uint8Array(size * size);
    const work = new Float32Array(size * size * 3);

    for (let i = 0; i < size * size; i++) {
      const p = i * 4;
      work[i * 3] = data[p];
      work[i * 3 + 1] = data[p + 1];
      work[i * 3 + 2] = data[p + 2];
      if (alphaMap[i] > 0.02) {
        baseFill[i] = 1;
      }
    }

    // Dilate mask by 2px so faint white anti-aliasing halo is completely eliminated
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let hit = 0;
        for (let dy = -2; dy <= 2 && !hit; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= size) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= size) continue;
            if (baseFill[ny * size + nx]) {
              hit = 1;
              break;
            }
          }
        }
        fill[y * size + x] = hit;
      }
    }

    // Seed fill pixels with mean of the outer ring so diffusion converges fast & cleanly
    let mr = 0, mg = 0, mb = 0, mn = 0;
    for (let i = 0; i < size * size; i++) {
      if (!fill[i]) {
        mr += work[i * 3];
        mg += work[i * 3 + 1];
        mb += work[i * 3 + 2];
        mn++;
      }
    }
    if (mn > 0) {
      mr /= mn; mg /= mn; mb /= mn;
      for (let i = 0; i < size * size; i++) {
        if (fill[i]) {
          work[i * 3] = mr;
          work[i * 3 + 1] = mg;
          work[i * 3 + 2] = mb;
        }
      }
    }

    const dirs = [-1, 1, -size, size, -size - 1, -size + 1, size - 1, size + 1];
    const nextWork = new Float32Array(work);

    for (let iter = 0; iter < 80; iter++) {
      for (let y = 1; y < size - 1; y++) {
        for (let x = 1; x < size - 1; x++) {
          const i = y * size + x;
          if (!fill[i]) continue;

          let sr = 0, sg = 0, sb = 0, wSum = 0;
          for (let d = 0; d < dirs.length; d++) {
            const ni = i + dirs[d];
            const weight = fill[ni] ? 0.5 : 1.0;
            sr += work[ni * 3] * weight;
            sg += work[ni * 3 + 1] * weight;
            sb += work[ni * 3 + 2] * weight;
            wSum += weight;
          }
          if (wSum > 0) {
            nextWork[i * 3] = sr / wSum;
            nextWork[i * 3 + 1] = sg / wSum;
            nextWork[i * 3 + 2] = sb / wSum;
          }
        }
      }
      work.set(nextWork);
    }

    for (let i = 0; i < size * size; i++) {
      if (!fill[i]) continue;
      const p = i * 4;
      data[p] = Math.round(work[i * 3]);
      data[p + 1] = Math.round(work[i * 3 + 1]);
      data[p + 2] = Math.round(work[i * 3 + 2]);
    }
  }

  function renderCornerZoom(x0, y0, size) {
    const pad = Math.round(size * 0.4);
    const zx = Math.max(0, x0 - pad);
    const zy = Math.max(0, y0 - pad);
    const zw = Math.min(state.width - zx, size + pad * 2);
    const zh = Math.min(state.height - zy, size + pad * 2);

    zoomBeforeCanvas.width = zw;
    zoomBeforeCanvas.height = zh;
    zoomAfterCanvas.width = zw;
    zoomAfterCanvas.height = zh;

    const zb = zoomBeforeCanvas.getContext('2d');
    const za = zoomAfterCanvas.getContext('2d');
    zb.imageSmoothingEnabled = false;
    za.imageSmoothingEnabled = false;

    zb.drawImage(beforeCanvas, zx, zy, zw, zh, 0, 0, zw, zh);
    za.drawImage(afterCanvas, zx, zy, zw, zh, 0, 0, zw, zh);
  }

  function scheduleProcess() {
    clearTimeout(state.renderTimer);
    state.renderTimer = setTimeout(processImage, 40);
  }

  // ---- View Modes & Split Slider ----
  function setViewMode(mode) {
    state.viewMode = mode;
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === mode);
    });

    if (mode === 'split') {
      cornerOverlay.classList.add('hidden');
      afterClip.style.clipPath = `inset(0 0 0 ${state.splitPos * 100}%)`;
      sliderHandle.classList.remove('hidden');
      labelLeft.classList.remove('hidden');
      labelRight.classList.remove('hidden');
      labelLeft.textContent = 'Before';
      labelRight.textContent = 'After';
    } else if (mode === 'after') {
      cornerOverlay.classList.add('hidden');
      afterClip.style.clipPath = 'inset(0 0 0 0%)';
      sliderHandle.classList.add('hidden');
      labelLeft.classList.add('hidden');
      labelRight.classList.remove('hidden');
      labelRight.textContent = 'After';
    } else if (mode === 'before') {
      cornerOverlay.classList.add('hidden');
      afterClip.style.clipPath = 'inset(0 0 0 100%)';
      sliderHandle.classList.add('hidden');
      labelLeft.classList.remove('hidden');
      labelRight.classList.add('hidden');
      labelLeft.textContent = 'Before';
    } else if (mode === 'zoom') {
      cornerOverlay.classList.remove('hidden');
      zoomAfterClip.style.clipPath = `inset(0 0 0 ${state.splitPos * 100}%)`;
      sliderHandle.classList.remove('hidden');
      labelLeft.classList.add('hidden');
      labelRight.classList.add('hidden');
    }
  }

  function setSplitPosition(ratio) {
    state.splitPos = Math.max(0.02, Math.min(0.98, ratio));
    const pct = state.splitPos * 100;
    sliderHandle.style.left = `${pct}%`;
    sliderHandle.setAttribute('aria-valuenow', String(Math.round(pct)));
    if (state.viewMode === 'split') {
      afterClip.style.clipPath = `inset(0 0 0 ${pct}%)`;
    } else if (state.viewMode === 'zoom') {
      zoomAfterClip.style.clipPath = `inset(0 0 0 ${pct}%)`;
    }
  }

  function updateSliderFromPointer(clientX) {
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0) return;
    setSplitPosition((clientX - rect.left) / rect.width);
  }

  // ---- Export / Save / Share ----
  function getOutputData() {
    const isJpeg = exportFormat.value === 'jpeg';
    const mime = isJpeg ? 'image/jpeg' : 'image/png';
    const ext = isJpeg ? 'jpg' : 'png';
    const dataUrl = isJpeg
      ? afterCanvas.toDataURL('image/jpeg', 0.95)
      : afterCanvas.toDataURL('image/png');
    const fileName = `${state.fileName}_clearmark.${ext}`;
    return { dataUrl, mime, fileName };
  }

  async function saveImage() {
    if (!state.sourceImage) return;
    const { dataUrl, fileName } = getOutputData();

    if (isNative() && window.AndroidBridge.saveImage) {
      window.AndroidBridge.saveImage(dataUrl, fileName);
      return;
    }

    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast(`Saved ${fileName}`);
  }

  async function shareImage() {
    if (!state.sourceImage) return;
    const { dataUrl, mime, fileName } = getOutputData();

    if (isNative() && window.AndroidBridge.shareImage) {
      window.AndroidBridge.shareImage(dataUrl, fileName);
      return;
    }

    if (navigator.share) {
      try {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const file = new File([blob], fileName, { type: mime });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: 'ClearMark' });
          return;
        }
      } catch (e) {
        if (e.name !== 'AbortError') showToast('Share failed — tap Save Image instead.');
        return;
      }
    }
    showToast('Sharing not supported here — tap Save Image instead.');
  }

  // ---- Wire Events ----
  function initEvents() {
    pickBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openPicker();
    });
    dropzone.addEventListener('click', () => openPicker());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openPicker();
      }
    });
    changeImageBtn.addEventListener('click', openPicker);

    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files[0]) loadFile(fileInput.files[0]);
    });

    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
      });
    });
    dropzone.addEventListener('drop', (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (f) loadFile(f);
    });

    document.addEventListener('paste', (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) loadFile(f);
          break;
        }
      }
    });

    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => setViewMode(btn.dataset.view));
    });

    stage.addEventListener('pointerdown', (e) => {
      if (state.viewMode !== 'split' && state.viewMode !== 'zoom') return;
      state.dragging = true;
      stage.setPointerCapture?.(e.pointerId);
      updateSliderFromPointer(e.clientX);
    });
    stage.addEventListener('pointermove', (e) => {
      if (!state.dragging) return;
      updateSliderFromPointer(e.clientX);
    });
    const stopDrag = () => { state.dragging = false; };
    stage.addEventListener('pointerup', stopDrag);
    stage.addEventListener('pointercancel', stopDrag);

    sliderHandle.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') setSplitPosition(state.splitPos - 0.04);
      if (e.key === 'ArrowRight') setSplitPosition(state.splitPos + 0.04);
    });

    saveBtn.addEventListener('click', saveImage);
    shareBtn.addEventListener('click', shareImage);

    document.querySelectorAll('.pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.pill-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.method = btn.dataset.method;
        rangeStrength.disabled = state.method === 'inpaint';
        if (state.method === 'auto') {
          state.autoGain = true;
          valStrength.textContent = 'Auto';
        }
        scheduleProcess();
      });
    });

    rangeStrength.addEventListener('input', () => {
      state.alphaGain = parseFloat(rangeStrength.value);
      state.autoGain = false;
      if (state.method === 'auto') {
        state.method = 'reverse';
        document.querySelectorAll('.pill-btn').forEach((b) => {
          b.classList.toggle('active', b.dataset.method === 'reverse');
        });
      }
      valStrength.textContent = `${state.alphaGain.toFixed(2)}×`;
      scheduleProcess();
    });

    rangeSize.addEventListener('input', () => {
      state.logoSize = parseInt(rangeSize.value, 10);
      valSize.textContent = `${state.logoSize}px`;
      scheduleProcess();
    });

    rangeRight.addEventListener('input', () => {
      state.marginRight = parseInt(rangeRight.value, 10);
      valRight.textContent = `${state.marginRight}px`;
      scheduleProcess();
    });

    rangeBottom.addEventListener('input', () => {
      state.marginBottom = parseInt(rangeBottom.value, 10);
      valBottom.textContent = `${state.marginBottom}px`;
      scheduleProcess();
    });

    smoothEdges.addEventListener('change', () => {
      state.smooth = smoothEdges.checked;
      scheduleProcess();
    });

    autoTuneBtn.addEventListener('click', () => {
      if (!state.sourceImage) return;
      autoDetectParams();
      processImage();
      showToast('Re-detected watermark position using exact template');
    });

    if (isNative()) {
      pickBtnLabel.textContent = 'Open Gallery';
      dropHint.textContent = 'Uses Android Photo Picker · 100% private';
      saveBtnLabel.textContent = 'Save to Gallery';
    }
  }

  initTheme();
  ensureAlphaMaps();
  initEvents();
})();
