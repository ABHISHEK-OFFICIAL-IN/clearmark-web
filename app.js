(() => {
  'use strict';

  const isNative = () => typeof window.AndroidBridge !== 'undefined' && !!window.AndroidBridge.isNativeApp?.();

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

  // ---- State ----
  const state = {
    sourceImage: null,
    fileName: 'gemini-image.png',
    width: 0,
    height: 0,
    viewMode: 'split', // split | after | before | zoom
    splitPos: 0.5,
    method: 'reverse', // reverse | inpaint
    logoSize: 48,
    marginRight: 32,
    marginBottom: 32,
    alphaPeak: 0.38,
    autoStrength: true,
    smooth: true,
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
    img.onload = () => {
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

  // ---- Gemini Sparkle Alpha Map Generator ----
  // Generates a normalized [0..1] alpha mask for Gemini's 4-pointed star logo.
  // Uses a smooth astroid / superellipse SDF: (|x|^p + |y|^p)^(1/p) <= r
  function buildSparkleMask(size) {
    const mask = new Float32Array(size * size);
    const half = (size - 1) / 2;
    const invHalf = half > 0 ? 1 / half : 1;
    // Exponent ~0.58 closely matches Gemini's concave 4-point sparkle curve
    const p = 0.58;
    const softEdge = Math.max(0.03, 1.35 / size);

    for (let y = 0; y < size; y++) {
      const ny = Math.abs((y - half) * invHalf);
      for (let x = 0; x < size; x++) {
        const nx = Math.abs((x - half) * invHalf);
        const d = Math.pow(Math.pow(nx, p) + Math.pow(ny, p), 1 / p);
        // Smoothstep from edge inward
        let v = (1.0 - d) / softEdge;
        if (v <= 0) {
          v = 0;
        } else if (v >= 1) {
          v = 1;
        } else {
          v = v * v * (3 - 2 * v);
        }
        mask[y * size + x] = v;
      }
    }
    return mask;
  }

  // ---- Auto-detect Geometry & Alpha Strength ----
  function autoDetectParams() {
    const w = state.width;
    const h = state.height;

    // Gemini's standard visible watermark placement spec:
    // >1024x1024 -> 96x96 with 64px margin
    // <=1024     -> 48x48 with 32px margin
    if (w > 1024 && h > 1024) {
      state.logoSize = 96;
      state.marginRight = 64;
      state.marginBottom = 64;
    } else if (Math.min(w, h) < 320) {
      state.logoSize = Math.max(20, Math.round(Math.min(w, h) * 0.1));
      state.marginRight = Math.max(6, Math.round(state.logoSize * 0.55));
      state.marginBottom = Math.max(6, Math.round(state.logoSize * 0.55));
    } else {
      state.logoSize = 48;
      state.marginRight = 32;
      state.marginBottom = 32;
    }

    // Clamp margins/size inside image bounds
    state.logoSize = Math.min(state.logoSize, Math.max(20, Math.floor(Math.min(w, h) * 0.45)));
    state.marginRight = Math.min(state.marginRight, Math.max(0, w - state.logoSize));
    state.marginBottom = Math.min(state.marginBottom, Math.max(0, h - state.logoSize));

    // Estimate optimal alphaPeak via gradient/variance minimization
    state.alphaPeak = estimateAlphaStrength(state.logoSize, state.marginRight, state.marginBottom);
    state.autoStrength = true;

    syncControls();
  }

  function estimateAlphaStrength(size, marginR, marginB) {
    const x0 = Math.max(0, state.width - marginR - size);
    const y0 = Math.max(0, state.height - marginB - size);
    if (x0 + size > state.width || y0 + size > state.height) return 0.38;

    const bCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = bCtx.getImageData(x0, y0, size, size).data;
    const mask = buildSparkleMask(size);

    // Compute luminance inside star vs immediate outside ring
    let lumInSum = 0, wInSum = 0;
    let lumOutSum = 0, wOutSum = 0;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const m = mask[i];
        const p = i * 4;
        const lum = 0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
        if (m > 0.75) {
          lumInSum += lum * m;
          wInSum += m;
        } else if (m < 0.05) {
          lumOutSum += lum;
          wOutSum += 1;
        }
      }
    }

    if (wInSum < 5 || wOutSum < 5) return 0.38;

    const meanIn = lumInSum / wInSum;
    const meanOut = lumOutSum / wOutSum;
    const denom = 255 - meanOut;

    // Direct statistical estimate of alpha when logo is white (255)
    if (denom > 18 && meanIn > meanOut + 2) {
      const est = (meanIn - meanOut) / denom;
      if (est >= 0.08 && est <= 0.75) {
        // Round neatly to 2 decimals
        return Math.round(est * 100) / 100;
      }
    }

    // Fallback: common Gemini alpha strength
    return 0.38;
  }

  function syncControls() {
    const maxDim = Math.max(40, Math.min(220, Math.floor(Math.min(state.width, state.height) * 0.5)));
    rangeSize.max = String(maxDim);
    rangeRight.max = String(Math.min(180, Math.max(20, state.width - state.logoSize)));
    rangeBottom.max = String(Math.min(180, Math.max(20, state.height - state.logoSize)));

    rangeSize.value = String(state.logoSize);
    rangeRight.value = String(state.marginRight);
    rangeBottom.value = String(state.marginBottom);
    rangeStrength.value = String(state.alphaPeak);

    valSize.textContent = `${state.logoSize}px`;
    valRight.textContent = `${state.marginRight}px`;
    valBottom.textContent = `${state.marginBottom}px`;
    valStrength.textContent = state.autoStrength
      ? `Auto (${Math.round(state.alphaPeak * 100)}%)`
      : `${Math.round(state.alphaPeak * 100)}%`;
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

    const bCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
    const aCtx = afterCanvas.getContext('2d', { willReadFrequently: true });

    // Start from fresh copy of original
    aCtx.drawImage(beforeCanvas, 0, 0);

    const region = aCtx.getImageData(x0, y0, size, size);
    const data = region.data;
    const mask = buildSparkleMask(size);

    if (state.method === 'reverse') {
      applyReverseAlphaBlend(data, mask, size, state.alphaPeak, state.smooth);
    } else {
      applySmartPatch(data, mask, size);
    }

    aCtx.putImageData(region, x0, y0);
    renderCornerZoom(x0, y0, size);

    const elapsed = Math.max(1, Math.round(performance.now() - t0));
    metaDims.textContent = `${w} × ${h}`;
    metaLogo.textContent = `${size}px (${state.method === 'reverse' ? 'Reverse' : 'Patch'})`;
    metaTime.textContent = `${elapsed} ms`;

    processingPill.classList.add('hidden');
  }

  function applyReverseAlphaBlend(data, mask, size, alphaPeak, doSmooth) {
    const logoVal = 255;
    const copy = doSmooth ? new Uint8ClampedArray(data) : null;

    for (let i = 0; i < size * size; i++) {
      const m = mask[i];
      if (m <= 0.002) continue;

      const alpha = Math.min(0.92, Math.max(0, m * alphaPeak));
      const inv = 1 - alpha;
      const p = i * 4;

      for (let c = 0; c < 3; c++) {
        const restored = (data[p + c] - alpha * logoVal) / inv;
        data[p + c] = Math.max(0, Math.min(255, Math.round(restored)));
      }
    }

    // Subtle edge smoothing on the anti-aliased boundary to reduce JPEG ringing
    if (doSmooth && copy) {
      const out = new Uint8ClampedArray(data);
      for (let y = 1; y < size - 1; y++) {
        for (let x = 1; x < size - 1; x++) {
          const i = y * size + x;
          const m = mask[i];
          if (m > 0.06 && m < 0.88) {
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

  // Iterative neighbor diffusion inside the sparkle mask
  function applySmartPatch(data, mask, size) {
    const fill = new Uint8Array(size * size);
    const work = new Float32Array(size * size * 3);

    for (let i = 0; i < size * size; i++) {
      const p = i * 4;
      work[i * 3] = data[p];
      work[i * 3 + 1] = data[p + 1];
      work[i * 3 + 2] = data[p + 2];
      if (mask[i] > 0.08) {
        fill[i] = 1;
      }
    }

    const dirs = [-1, 1, -size, size, -size - 1, -size + 1, size - 1, size + 1];
    const nextWork = new Float32Array(work);

    // 45 quick diffusion passes for smooth local fill
    for (let iter = 0; iter < 45; iter++) {
      for (let y = 1; y < size - 1; y++) {
        for (let x = 1; x < size - 1; x++) {
          const i = y * size + x;
          if (!fill[i]) continue;

          let sr = 0, sg = 0, sb = 0, wSum = 0;
          for (let d = 0; d < dirs.length; d++) {
            const ni = i + dirs[d];
            const weight = fill[ni] ? 0.35 : 1.0;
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

    // Soft-blend result back using mask
    for (let i = 0; i < size * size; i++) {
      const m = mask[i];
      if (m <= 0.02) continue;
      const p = i * 4;
      const blend = Math.min(1, m * 1.15);
      data[p] = Math.round(data[p] * (1 - blend) + work[i * 3] * blend);
      data[p + 1] = Math.round(data[p + 1] * (1 - blend) + work[i * 3 + 1] * blend);
      data[p + 2] = Math.round(data[p + 2] * (1 - blend) + work[i * 3 + 2] * blend);
    }
  }

  function renderCornerZoom(x0, y0, size) {
    const pad = Math.round(size * 0.45);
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
    state.renderTimer = setTimeout(processImage, 45);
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
        if (e.name !== 'AbortError') showToast('Share failed — saved option works best.');
        return;
      }
    }
    showToast('Sharing not supported here — tap Save Image instead.');
  }

  // ---- Wire Events ----
  function initEvents() {
    // Pick / drop / paste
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

    // View mode tabs
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => setViewMode(btn.dataset.view));
    });

    // Slider dragging (pointer events cover mouse + touch smoothly)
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

    // Save & Share
    saveBtn.addEventListener('click', saveImage);
    shareBtn.addEventListener('click', shareImage);

    // Removal method pills
    document.querySelectorAll('.pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.pill-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.method = btn.dataset.method;
        rangeStrength.disabled = state.method !== 'reverse';
        scheduleProcess();
      });
    });

    // Sliders
    rangeStrength.addEventListener('input', () => {
      state.alphaPeak = parseFloat(rangeStrength.value);
      state.autoStrength = false;
      valStrength.textContent = `${Math.round(state.alphaPeak * 100)}%`;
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
      showToast('Auto-detected watermark position & strength');
    });

    // Native UI wording tweaks
    if (isNative()) {
      pickBtnLabel.textContent = 'Open Gallery';
      dropHint.textContent = 'Uses Android Photo Picker · 100% private';
      saveBtnLabel.textContent = 'Save to Gallery';
    }
  }

  initTheme();
  initEvents();
})();
