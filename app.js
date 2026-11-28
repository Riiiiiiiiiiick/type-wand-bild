(function () {
  'use strict';

  // =========================================================================
  // 1. CONSTANTS & UNIT CONVERSION SYSTEM (96 DPI CSS REFERENCE)
  // =========================================================================
  const PX_PER_MM = 96 / 25.4;
  const PX_PER_PT = 96 / 72;
  const MAX_PERSPECTIVE_DEG = 72;
  const ZENITH_ECCENTRICITY = 2.85;
  const MAX_BUFFER_DIM = 8192;

  const UNIT_FACTORS = {
    px: 1,
    mm: PX_PER_MM,
    pt: PX_PER_PT
  };

  function toPx(val, unit) {
    if (unit === 'px') return val;
    if (UNIT_FACTORS[unit]) return val * UNIT_FACTORS[unit];
    return val;
  }

  function fromPx(pxVal, unit) {
    if (unit === 'px') return pxVal;
    if (UNIT_FACTORS[unit]) return pxVal / UNIT_FACTORS[unit];
    return pxVal;
  }

  // =========================================================================
  // 2. APPLICATION STATE
  // =========================================================================
  const DEFAULT_STATE = {
    foldDirection: 'vertical', // 'vertical' | 'horizontal'
    targetScrollNorm: 0,
    currentScrollNorm: 0,
    lockView: false,
    showFolds: false,
    fitCanvas: true,
    includeFoldsInExport: false,

    troughDepthPx: 22,
    finHeightPx: 26,

    colCount: 8,
    ratio: 1.0,
    cycleK: 4,
    cyclePattern: 'progressive',
    unfoldRatio: 0.0,
    stretchY: 1.0,

    text: 'DAS RAUM\nWAND BILD\n1957–1959',
    fontFamily: 'ABC Areal',
    originalFontName: 'ABC Areal',
    customFontName: null,
    customFontDataUrl: null,
    customOpenTypeFont: null,
    orientation: 'horizontal',
    fontSizePx: 128,
    fontWeight: 700, // massimo disponibile in ABC Areal Variable
    trackingPx: 2,
    leadingMult: 0.92,
    offsetXPx: 0,
    offsetYPx: 0,
    inkColor: '#111111',
    paperColor: '#ffffff',

    canvasSizeMode: 'auto',
    canvasWidthMm: 210,
    canvasHeightMm: 297,
    linkMargins: false,
    marginLeftPx: 0,
    marginRightPx: 0,
    marginTopPx: 0,
    marginBottomPx: 0,

    timeline: {
      playing: false,
      loop: true,
      easing: 'easeInOut',
      durationSec: 4.0,
      playheadT: 0.0,
      selectedKfId: null,
      keyframes: []
    }
  };

  let state = JSON.parse(JSON.stringify(DEFAULT_STATE));

  // =========================================================================
  // 3. DOM REFERENCES & OFFSCREEN BUFFERS
  // =========================================================================
  const canvasViewport = document.getElementById('canvasViewport');
  const canvasFrame = document.getElementById('canvasFrame');
  const mainCanvas = document.getElementById('mainCanvas');
  const ctx = mainCanvas.getContext('2d', { alpha: false });

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d', { willReadFrequently: true });

  const textBufferCanvas = document.createElement('canvas');
  const textBufferCtx = textBufferCanvas.getContext('2d');

  const zenithContainer = document.getElementById('zenithContainer');
  const zenithSvg = document.getElementById('zenithSvg');
  const zenithReadout = document.getElementById('zenithReadout');
  const badgeCanvasPx = document.getElementById('badgeCanvasPx');
  const badgeCanvasMm = document.getElementById('badgeCanvasMm');
  const toastBanner = document.getElementById('toastBanner');

  let toastTimer = null;
  function showToast(msg) {
    if (!toastBanner) return;
    toastBanner.textContent = msg;
    toastBanner.classList.remove('opacity-0', 'translate-y-2');
    toastBanner.classList.add('opacity-100', 'translate-y-0');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastBanner.classList.remove('opacity-100', 'translate-y-0');
      toastBanner.classList.add('opacity-0', 'translate-y-2');
    }, 2600);
  }

  // Intervallo di peso (asse wght) di ciascun font variabile
  const FONT_WEIGHT_RANGES = {
    'ABC Areal': [400, 700],
    'ABC Gaisyr': [200, 900],
    'ABC Marist': [350, 900],
    'ABC Schengen': [200, 1000],
    'ABC Schengen Line': [200, 1000]
  };

  function getFontWeightRange() {
    // Per i font caricati con "+ LOAD FONT" resta l'intervallo generico
    if (state.customFontName) return [100, 900];
    return FONT_WEIGHT_RANGES[state.fontFamily] || [100, 900];
  }

  function clampFontWeight(weight) {
    const [min, max] = getFontWeightRange();
    return Math.max(min, Math.min(max, weight));
  }

  // Il canvas non ridisegna da solo quando un font finisce di caricarsi
  function loadActiveFont() {
    if (!document.fonts) return;
    document.fonts.load(getActiveFontCss(64), state.text)
      .then(() => renderFrame())
      .catch((err) => {
        console.error(err);
        showToast('Unable to load font file');
      });
  }

  function getActiveFontCss(sizePx) {
    const family = state.customFontName
      ? `"${state.customFontName}", ${state.fontFamily}, sans-serif`
      : `${state.fontFamily}, sans-serif`;
    return `${state.fontWeight} ${sizePx}px ${family}`;
  }

  // =========================================================================
  // 4. TYPOGRAPHY LAYOUT & OFFSCREEN TEXT BUFFER
  // =========================================================================
  function computeTypographyLayout() {
    const fontSize = Math.max(4, state.fontSizePx);
    const tracking = state.trackingPx;
    const lineHeight = Math.max(4, fontSize * state.leadingMult);
    const rawLines = (state.text || ' ').split(/\r?\n/);

    measureCtx.font = getActiveFontCss(fontSize);
    measureCtx.textBaseline = 'alphabetic';

    const glyphs = [];
    let minInkX = Infinity;
    let maxInkX = -Infinity;
    let minInkY = Infinity;
    let maxInkY = -Infinity;
    let fallbackW = 1;
    let fallbackH = fontSize;

    if (state.orientation === 'horizontal') {
      for (let li = 0; li < rawLines.length; li++) {
        const line = rawLines[li];
        const chars = Array.from(line);
        const baselineY = li * lineHeight;
        let prevPrefixWidth = 0;

        for (let ci = 0; ci < chars.length; ci++) {
          const ch = chars[ci];
          const prefix = chars.slice(0, ci + 1).join('');
          const currPrefixWidth = measureCtx.measureText(prefix).width;
          const charAdvance = Math.max(0, currPrefixWidth - prevPrefixWidth);
          const x = prevPrefixWidth + ci * tracking;

          const m = measureCtx.measureText(ch);
          const gAsc = typeof m.actualBoundingBoxAscent === 'number' ? m.actualBoundingBoxAscent : fontSize * 0.74;
          const gDesc = typeof m.actualBoundingBoxDescent === 'number' ? m.actualBoundingBoxDescent : 0;
          const gLeft = typeof m.actualBoundingBoxLeft === 'number' ? m.actualBoundingBoxLeft : 0;
          const gRight = typeof m.actualBoundingBoxRight === 'number' ? m.actualBoundingBoxRight : charAdvance;

          if (gRight > -gLeft && (gAsc + gDesc) > 0) {
            if (x - gLeft < minInkX) minInkX = x - gLeft;
            if (x + gRight > maxInkX) maxInkX = x + gRight;
            if (baselineY - gAsc < minInkY) minInkY = baselineY - gAsc;
            if (baselineY + gDesc > maxInkY) maxInkY = baselineY + gDesc;
          }

          glyphs.push({ char: ch, x, y: baselineY, rotateRad: 0, advance: charAdvance });
          prevPrefixWidth = currPrefixWidth;
        }

        const lineTotalW = chars.length > 0
          ? prevPrefixWidth + Math.max(0, chars.length - 1) * tracking
          : 0;
        if (lineTotalW > fallbackW) fallbackW = lineTotalW;
      }
      fallbackH = Math.max(fontSize, fontSize * 0.8 + (rawLines.length - 1) * lineHeight);
    } else if (state.orientation === 'vertical-stack') {
      const colStep = fontSize * 0.95 + tracking;
      const rowStep = lineHeight;
      let maxCols = rawLines.length;
      let maxRows = 1;

      for (let li = 0; li < rawLines.length; li++) {
        const chars = Array.from(rawLines[li]);
        if (chars.length > maxRows) maxRows = chars.length;
        const colX = li * colStep;
        for (let ci = 0; ci < chars.length; ci++) {
          const ch = chars[ci];
          const m = measureCtx.measureText(ch);
          const cw = m.width || fontSize * 0.6;
          const x = colX + (fontSize * 0.95 - cw) * 0.5;
          const y = ci * rowStep;

          const gAsc = typeof m.actualBoundingBoxAscent === 'number' ? m.actualBoundingBoxAscent : fontSize * 0.74;
          const gDesc = typeof m.actualBoundingBoxDescent === 'number' ? m.actualBoundingBoxDescent : 0;
          const gLeft = typeof m.actualBoundingBoxLeft === 'number' ? m.actualBoundingBoxLeft : 0;
          const gRight = typeof m.actualBoundingBoxRight === 'number' ? m.actualBoundingBoxRight : cw;

          if (gRight > -gLeft && (gAsc + gDesc) > 0) {
            if (x - gLeft < minInkX) minInkX = x - gLeft;
            if (x + gRight > maxInkX) maxInkX = x + gRight;
            if (y - gAsc < minInkY) minInkY = y - gAsc;
            if (y + gDesc > maxInkY) maxInkY = y + gDesc;
          }

          glyphs.push({ char: ch, x, y, rotateRad: 0, advance: cw });
        }
      }
      fallbackW = Math.max(fontSize * 0.95, maxCols * colStep - tracking);
      fallbackH = Math.max(fontSize, fontSize * 0.8 + (maxRows - 1) * rowStep);
    } else {
      for (let li = 0; li < rawLines.length; li++) {
        const line = rawLines[li];
        const chars = Array.from(line);
        const colX = (rawLines.length - 1 - li) * lineHeight;
        let prevPrefixWidth = 0;

        for (let ci = 0; ci < chars.length; ci++) {
          const ch = chars[ci];
          const prefix = chars.slice(0, ci + 1).join('');
          const currPrefixWidth = measureCtx.measureText(prefix).width;
          const charAdvance = Math.max(0, currPrefixWidth - prevPrefixWidth);
          const y = prevPrefixWidth + ci * tracking;

          const m = measureCtx.measureText(ch);
          const gAsc = typeof m.actualBoundingBoxAscent === 'number' ? m.actualBoundingBoxAscent : fontSize * 0.74;
          const gDesc = typeof m.actualBoundingBoxDescent === 'number' ? m.actualBoundingBoxDescent : 0;
          const gLeft = typeof m.actualBoundingBoxLeft === 'number' ? m.actualBoundingBoxLeft : 0;
          const gRight = typeof m.actualBoundingBoxRight === 'number' ? m.actualBoundingBoxRight : charAdvance;

          if (gRight > -gLeft && (gAsc + gDesc) > 0) {
            if (colX - gDesc < minInkX) minInkX = colX - gDesc;
            if (colX + gAsc > maxInkX) maxInkX = colX + gAsc;
            if (y - gLeft < minInkY) minInkY = y - gLeft;
            if (y + gRight > maxInkY) maxInkY = y + gRight;
          }

          glyphs.push({ char: ch, x: colX, y, rotateRad: Math.PI / 2, advance: charAdvance });
          prevPrefixWidth = currPrefixWidth;
        }

        const lineTotalH = chars.length > 0
          ? prevPrefixWidth + Math.max(0, chars.length - 1) * tracking
          : 0;
        if (lineTotalH > fallbackH) fallbackH = lineTotalH;
      }
      fallbackW = Math.max(fontSize, fontSize * 0.8 + (rawLines.length - 1) * lineHeight);
    }

    if (!Number.isFinite(minInkX) || !Number.isFinite(maxInkX) || maxInkX <= minInkX) {
      minInkX = 0;
      maxInkX = Math.max(1, fallbackW);
    }
    if (!Number.isFinite(minInkY) || !Number.isFinite(maxInkY) || maxInkY <= minInkY) {
      minInkY = 0;
      maxInkY = Math.max(1, fallbackH);
    }

    for (let i = 0; i < glyphs.length; i++) {
      glyphs[i].x -= minInkX;
      glyphs[i].y -= minInkY;
    }

    const maxTextWidth = Math.max(1, maxInkX - minInkX);
    const maxTextHeight = Math.max(1, maxInkY - minInkY);

    const isHorizFolds = state.foldDirection === 'horizontal';
    const textOriginX = state.marginLeftPx + state.offsetXPx;
    const textOriginY = state.marginTopPx + state.offsetYPx;
    const textArcSpan = Math.max(4, isHorizFolds ? maxTextHeight : maxTextWidth);
    const textCrossSpan = Math.max(4, isHorizFolds ? maxTextWidth * state.stretchY : maxTextHeight * state.stretchY);

    let totalArcSpan, crossSpan, totalArcWidth, totalCanvasHeight;
    let foldArcSpan, foldCrossSpan, foldOriginP, foldOriginCross;
    let bufSpanW, bufSpanH;

    if (state.canvasSizeMode === 'custom') {
      const targetPageW = Math.max(12, toPx(Math.max(1, state.canvasWidthMm), 'mm'));
      const targetPageH = Math.max(12, toPx(Math.max(1, state.canvasHeightMm), 'mm'));

      totalArcSpan = isHorizFolds ? targetPageH : targetPageW;
      crossSpan = isHorizFolds ? targetPageW : targetPageH;
      totalArcWidth = targetPageW;
      totalCanvasHeight = targetPageH;

      foldArcSpan = textArcSpan;
      foldCrossSpan = textCrossSpan;
      foldOriginP = isHorizFolds ? textOriginY : textOriginX;
      foldOriginCross = isHorizFolds ? textOriginX : textOriginY;

      const textUnfoldedW = isHorizFolds ? textCrossSpan : textArcSpan;
      const textUnfoldedH = isHorizFolds ? textArcSpan : textCrossSpan;
      bufSpanW = Math.max(targetPageW, textOriginX + textUnfoldedW);
      bufSpanH = Math.max(targetPageH, textOriginY + textUnfoldedH);
    } else {
      const unstretchedW = Math.max(12, state.marginLeftPx + maxTextWidth + state.marginRightPx);
      const unstretchedH = Math.max(12, state.marginTopPx + maxTextHeight + state.marginBottomPx);

      totalArcSpan = isHorizFolds ? unstretchedH : unstretchedW;
      crossSpan = isHorizFolds ? unstretchedW * state.stretchY : unstretchedH * state.stretchY;
      totalArcWidth = isHorizFolds ? crossSpan : totalArcSpan;
      totalCanvasHeight = isHorizFolds ? totalArcSpan : crossSpan;

      foldArcSpan = totalArcSpan;
      foldCrossSpan = crossSpan;
      foldOriginP = 0;
      foldOriginCross = 0;
      bufSpanW = totalArcWidth;
      bufSpanH = totalCanvasHeight;
    }

    return {
      fontSize,
      tracking,
      lineHeight,
      glyphs,
      textWidth: maxTextWidth,
      textHeight: maxTextHeight,
      textOriginX,
      textOriginY,
      textArcSpan,
      textCrossSpan,
      totalArcSpan,
      crossSpan,
      totalArcWidth,
      totalCanvasHeight,
      foldArcSpan,
      foldCrossSpan,
      foldOriginP,
      foldOriginCross,
      bufSpanW,
      bufSpanH
    };
  }

  function renderTextBuffer(layout, supersample) {
    const bufW = Math.max(1, Math.min(MAX_BUFFER_DIM, Math.round(layout.bufSpanW * supersample)));
    const bufH = Math.max(1, Math.min(MAX_BUFFER_DIM, Math.round(layout.bufSpanH * supersample)));

    if (textBufferCanvas.width !== bufW || textBufferCanvas.height !== bufH) {
      textBufferCanvas.width = bufW;
      textBufferCanvas.height = bufH;
    }

    const isHorizFolds = state.foldDirection === 'horizontal';
    const baseScaleX = bufW / Math.max(1e-4, layout.bufSpanW);
    const baseScaleY = bufH / Math.max(1e-4, layout.bufSpanH);

    textBufferCtx.save();
    textBufferCtx.fillStyle = state.paperColor;
    textBufferCtx.fillRect(0, 0, bufW, bufH);

    textBufferCtx.fillStyle = state.inkColor;
    textBufferCtx.font = getActiveFontCss(layout.fontSize);
    textBufferCtx.textBaseline = 'alphabetic';

    const scaleX = baseScaleX * (isHorizFolds ? state.stretchY : 1);
    const scaleY = baseScaleY * (isHorizFolds ? 1 : state.stretchY);

    if (state.canvasSizeMode === 'custom') {
      textBufferCtx.translate(layout.textOriginX * baseScaleX, layout.textOriginY * baseScaleY);
      textBufferCtx.scale(scaleX, scaleY);
      for (let i = 0; i < layout.glyphs.length; i++) {
        const g = layout.glyphs[i];
        if (g.rotateRad !== 0) {
          textBufferCtx.save();
          textBufferCtx.translate(g.x, g.y);
          textBufferCtx.rotate(g.rotateRad);
          textBufferCtx.fillText(g.char, 0, 0);
          textBufferCtx.restore();
        } else {
          textBufferCtx.fillText(g.char, g.x, g.y);
        }
      }
    } else {
      textBufferCtx.scale(scaleX, scaleY);
      const baseX = layout.textOriginX;
      const baseY = layout.textOriginY;
      for (let i = 0; i < layout.glyphs.length; i++) {
        const g = layout.glyphs[i];
        if (g.rotateRad !== 0) {
          textBufferCtx.save();
          textBufferCtx.translate(baseX + g.x, baseY + g.y);
          textBufferCtx.rotate(g.rotateRad);
          textBufferCtx.fillText(g.char, 0, 0);
          textBufferCtx.restore();
        } else {
          textBufferCtx.fillText(g.char, baseX + g.x, baseY + g.y);
        }
      }
    }

    textBufferCtx.restore();
    return textBufferCanvas;
  }

  // =========================================================================
  // 5. INEXTENSIBLE ACCORDION CROSS-SECTION & 2D LENTICULAR PROJECTION
  // =========================================================================
  function getCycleWeight(index) {
    const r = Math.max(1.0, state.ratio);
    if (Math.abs(r - 1.0) < 1e-6) return 1.0;
    const k = Math.max(1, Math.round(state.cycleK));
    const pos = index % k;

    if (state.cyclePattern === 'reverse') {
      return Math.pow(r, k - 1 - pos);
    }
    if (state.cyclePattern === 'mirrored') {
      const half = (k - 1) * 0.5;
      const dist = Math.abs(pos - half);
      return Math.pow(r, half - dist);
    }
    return Math.pow(r, pos);
  }

  function buildAccordionProfileAtUnfold(totalArcSpan, unfoldVal) {
    const cols = Math.max(2, Math.round(state.colCount));
    const u = Math.max(0, Math.min(1, unfoldVal));

    const weights = [];
    let weightSum = 0;
    for (let c = 0; c < cols; c++) {
      const w = getCycleWeight(c);
      weights.push(w);
      weightSum += w;
    }

    const facets = [];
    const vertices = [];
    let currP = 0;
    let currS = 0;

    for (let c = 0; c < cols; c++) {
      const sMod = totalArcSpan * (weights[c] / weightSum);
      const halfMod = sMod * 0.5;

      const rawDepth = Math.max(0, state.troughDepthPx);
      const rawFin = Math.max(0, state.finHeightPx);
      const totalFoldIntent = rawDepth + rawFin;

      let lv, lfin;
      if (totalFoldIntent <= 1e-4) {
        lv = halfMod;
        lfin = 0;
      } else {
        const finShare = Math.min(0.68, Math.max(0.0, rawFin / (totalFoldIntent + halfMod * 0.35)));
        lfin = halfMod * finShare;
        lv = halfMod - lfin;
      }

      const zV0 = Math.min(rawDepth, lv * 0.92);
      const thetaV0 = lv > 1e-6 ? Math.asin(Math.min(1, zV0 / lv)) : 0;
      const thetaV = thetaV0 * (1 - u);
      const thetaFin = (Math.PI * 0.5) * (1 - u);

      const dpV = lv * Math.cos(thetaV);
      const zV = lv * Math.sin(thetaV);
      const dpFin = lfin * Math.cos(thetaFin);
      const zFin = lfin * Math.sin(thetaFin);

      if (c === 0) {
        vertices.push({ p: 0, z: zV, s: 0, type: 'valley' });
      }

      const p0 = currP;
      const s0 = currS;
      const p1 = p0 + dpV;
      const s1 = s0 + lv;
      facets.push({ pA: p0, zA: zV, sA: s0, pB: p1, zB: 0, sB: s1, kind: 'trough-l', col: c });
      vertices.push({ p: p1, z: 0, s: s1, type: 'shoulder' });

      let pBeforeRightTrough = p1;
      let sBeforeRightTrough = s1;
      if (lfin > 1e-5) {
        const p2 = p1 + dpFin;
        const s2 = s1 + lfin;
        facets.push({ pA: p1, zA: 0, sA: s1, pB: p2, zB: -zFin, sB: s2, kind: 'fin-l', col: c });
        vertices.push({ p: p2, z: -zFin, s: s2, type: 'crest' });

        const p3 = p2 + dpFin;
        const s3 = s2 + lfin;
        facets.push({ pA: p2, zA: -zFin, sA: s2, pB: p3, zB: 0, sB: s3, kind: 'fin-r', col: c });
        vertices.push({ p: p3, z: 0, s: s3, type: 'shoulder' });

        pBeforeRightTrough = p3;
        sBeforeRightTrough = s3;
      }

      const p4 = pBeforeRightTrough + dpV;
      const s4 = sBeforeRightTrough + lv;
      facets.push({ pA: pBeforeRightTrough, zA: 0, sA: sBeforeRightTrough, pB: p4, zB: zV, sB: s4, kind: 'trough-r', col: c });
      vertices.push({ p: p4, z: zV, s: s4, type: 'valley' });

      currP = p4;
      currS = s4;
    }

    return {
      wallSpan: Math.max(12, currP),
      totalArcSpan: currS,
      facets,
      vertices
    };
  }

  function buildAccordionProfile(totalArcSpan) {
    return buildAccordionProfileAtUnfold(totalArcSpan, state.unfoldRatio);
  }

  function computeFoldedProjectionFor(layout, scrollNorm, unfoldVal) {
    const isHorizFolds = state.foldDirection === 'horizontal';
    const isCustomPage = state.canvasSizeMode === 'custom';
    const profile = buildAccordionProfileAtUnfold(layout.foldArcSpan, unfoldVal);
    const wallSpan = profile.wallSpan;

    const canvasWidth = isCustomPage
      ? Math.max(12, layout.totalArcWidth)
      : (isHorizFolds ? Math.max(12, layout.crossSpan) : Math.max(12, wallSpan));
    const canvasHeight = isCustomPage
      ? Math.max(12, layout.totalCanvasHeight)
      : (isHorizFolds ? Math.max(12, wallSpan) : Math.max(12, layout.crossSpan));

    if (unfoldVal >= 0.9999) {
      return {
        isHorizFolds,
        isCustomPage,
        profile,
        canvasWidth,
        canvasHeight,
        foldOriginP: layout.foldOriginP,
        foldOriginCross: layout.foldOriginCross,
        foldCrossSpan: layout.foldCrossSpan,
        bufSpanW: layout.bufSpanW,
        bufSpanH: layout.bufSpanH,
        obsP: wallSpan * 0.5,
        obsZ: Math.max(220, wallSpan * 1.4),
        angleDeg: 0,
        strips: [
          { p0: 0, p1: wallSpan, s0: 0, s1: layout.foldArcSpan, facetKind: 'flat' }
        ]
      };
    }

    const norm = Math.max(-1, Math.min(1, scrollNorm));
    const angleDeg = norm * MAX_PERSPECTIVE_DEG;
    const angleRad = (angleDeg * Math.PI) / 180;
    const obsZ = Math.max(220, wallSpan * 1.35, state.finHeightPx * 3 + 120);
    const obsP = wallSpan * 0.5 + Math.tan(angleRad) * obsZ;

    const projSegments = [];
    const criticalU = [0, wallSpan];

    for (let i = 0; i < profile.facets.length; i++) {
      const f = profile.facets[i];
      const dp = f.pB - f.pA;
      const dz = f.zB - f.zA;

      const frontDot = dz * (obsP - f.pA) + dp * (obsZ + f.zA);
      if (frontDot <= 1e-6) continue;

      const invWA = 1 / (obsZ + f.zA);
      const invWB = 1 / (obsZ + f.zB);
      const uA = obsP + (f.pA - obsP) * obsZ * invWA;
      const uB = obsP + (f.pB - obsP) * obsZ * invWB;

      if (uB - uA <= 1e-6) continue;
      if (uB <= 0 || uA >= wallSpan) continue;

      if (uA > 0 && uA < wallSpan) criticalU.push(uA);
      if (uB > 0 && uB < wallSpan) criticalU.push(uB);

      projSegments.push({
        uA, uB, uMin: uA, uMax: uB, invWA, invWB, sA: f.sA, sB: f.sB, kind: f.kind
      });
    }

    criticalU.sort((a, b) => a - b);
    const uniqueU = [criticalU[0]];
    for (let i = 1; i < criticalU.length; i++) {
      if (criticalU[i] - uniqueU[uniqueU.length - 1] > 1e-5) {
        uniqueU.push(criticalU[i]);
      }
    }

    const rawStrips = [];
    for (let i = 0; i < uniqueU.length - 1; i++) {
      const p0 = uniqueU[i];
      const p1 = uniqueU[i + 1];
      if (p1 - p0 <= 1e-5) continue;
      const uMid = 0.5 * (p0 + p1);

      let bestSeg = null;
      let bestInvW = -Infinity;

      for (let j = 0; j < projSegments.length; j++) {
        const seg = projSegments[j];
        if (uMid >= seg.uMin - 1e-6 && uMid <= seg.uMax + 1e-6) {
          const t = (uMid - seg.uA) / (seg.uB - seg.uA);
          const invW = seg.invWA + t * (seg.invWB - seg.invWA);
          if (invW > bestInvW) {
            bestInvW = invW;
            bestSeg = seg;
          }
        }
      }

      if (!bestSeg) continue;

      const t0 = Math.max(0, Math.min(1, (p0 - bestSeg.uA) / (bestSeg.uB - bestSeg.uA)));
      const t1 = Math.max(0, Math.min(1, (p1 - bestSeg.uA) / (bestSeg.uB - bestSeg.uA)));

      const invW0 = bestSeg.invWA + t0 * (bestSeg.invWB - bestSeg.invWA);
      const invW1 = bestSeg.invWA + t1 * (bestSeg.invWB - bestSeg.invWA);

      const sOverW0 = bestSeg.sA * bestSeg.invWA + t0 * (bestSeg.sB * bestSeg.invWB - bestSeg.sA * bestSeg.invWA);
      const sOverW1 = bestSeg.sA * bestSeg.invWA + t1 * (bestSeg.sB * bestSeg.invWB - bestSeg.sA * bestSeg.invWA);

      const s0 = Math.max(0, Math.min(layout.foldArcSpan, sOverW0 / invW0));
      const s1 = Math.max(0, Math.min(layout.foldArcSpan, sOverW1 / invW1));

      rawStrips.push({ p0, p1, s0, s1, facetKind: bestSeg.kind });
    }

    const strips = [];
    for (let i = 0; i < rawStrips.length; i++) {
      const cur = rawStrips[i];
      if (strips.length > 0) {
        const prev = strips[strips.length - 1];
        const prevScale = (prev.s1 - prev.s0) / Math.max(1e-6, prev.p1 - prev.p0);
        const curScale = (cur.s1 - cur.s0) / Math.max(1e-6, cur.p1 - cur.p0);
        if (Math.abs(prev.p1 - cur.p0) < 1e-4 &&
            Math.abs(prev.s1 - cur.s0) < 1e-3 &&
            Math.abs(prevScale - curScale) < 1e-4) {
          prev.p1 = cur.p1;
          prev.s1 = cur.s1;
          continue;
        }
      }
      strips.push(cur);
    }

    return {
      isHorizFolds,
      isCustomPage,
      profile,
      canvasWidth,
      canvasHeight,
      foldOriginP: layout.foldOriginP,
      foldOriginCross: layout.foldOriginCross,
      foldCrossSpan: layout.foldCrossSpan,
      bufSpanW: layout.bufSpanW,
      bufSpanH: layout.bufSpanH,
      obsP,
      obsZ,
      angleDeg,
      strips
    };
  }

  function computeFoldedProjection(layout) {
    return computeFoldedProjectionFor(layout, state.currentScrollNorm, state.unfoldRatio);
  }

  function drawProjectedStrips(targetCtx, projection, bufferCanvas, outWidth, outHeight) {
    targetCtx.save();
    targetCtx.fillStyle = state.paperColor;
    targetCtx.fillRect(0, 0, outWidth, outHeight);

    const bufW = bufferCanvas.width;
    const bufH = bufferCanvas.height;
    const bufSpanW = Math.max(1e-4, projection.bufSpanW);
    const bufSpanH = Math.max(1e-4, projection.bufSpanH);
    const originP = projection.foldOriginP || 0;
    const overlapPx = 1.0;
    const strips = projection.strips;

    if (!projection.isHorizFolds) {
      const scaleOutX = outWidth / Math.max(1e-4, projection.canvasWidth);
      const cropH = Math.min(bufH, (projection.canvasHeight / bufSpanH) * bufH);

      for (let i = 0; i < strips.length; i++) {
        const st = strips[i];
        const destX = (originP + st.p0) * scaleOutX;
        const rawDrawW = (st.p1 - st.p0) * scaleOutX;
        if (rawDrawW <= 0.01) continue;

        const isLast = i === strips.length - 1;
        const drawW = isLast ? rawDrawW : Math.min(outWidth - destX, rawDrawW + overlapPx);
        const ratioExt = drawW / rawDrawW;

        const sMin = Math.min(st.s0, st.s1);
        const sMax = Math.max(st.s0, st.s1);
        const srcX = Math.max(0, Math.min(bufW - 0.01, ((originP + sMin) / bufSpanW) * bufW));
        const srcW = Math.max(0.01, ((sMax - sMin) / bufSpanW) * bufW);
        const extSrcW = Math.min(bufW - srcX, srcW * ratioExt);

        targetCtx.drawImage(bufferCanvas, srcX, 0, extSrcW, cropH, destX, 0, drawW, outHeight);
      }
    } else {
      const scaleOutY = outHeight / Math.max(1e-4, projection.canvasHeight);
      const cropW = Math.min(bufW, (projection.canvasWidth / bufSpanW) * bufW);

      for (let i = 0; i < strips.length; i++) {
        const st = strips[i];
        const destY = (originP + st.p0) * scaleOutY;
        const rawDrawH = (st.p1 - st.p0) * scaleOutY;
        if (rawDrawH <= 0.01) continue;

        const isLast = i === strips.length - 1;
        const drawH = isLast ? rawDrawH : Math.min(outHeight - destY, rawDrawH + overlapPx);
        const ratioExt = drawH / rawDrawH;

        const sMin = Math.min(st.s0, st.s1);
        const sMax = Math.max(st.s0, st.s1);
        const srcY = Math.max(0, Math.min(bufH - 0.01, ((originP + sMin) / bufSpanH) * bufH));
        const srcH = Math.max(0.01, ((sMax - sMin) / bufSpanH) * bufH);
        const extSrcH = Math.min(bufH - srcY, srcH * ratioExt);

        targetCtx.drawImage(bufferCanvas, 0, srcY, cropW, extSrcH, 0, destY, outWidth, drawH);
      }
    }

    targetCtx.restore();
  }

  function getVisibleFoldLines(projection) {
    const wallSpan = Math.max(1e-4, projection.profile.wallSpan);
    const verts = projection.profile.vertices || [];
    const facets = projection.profile.facets || [];
    const isFlat = state.unfoldRatio >= 0.9999;
    const obsP = projection.obsP;
    const obsZ = projection.obsZ;

    const foldPs = [];
    for (let i = 0; i < verts.length; i++) {
      const v = verts[i];
      if (v.type !== 'crest' && v.type !== 'valley') continue;

      let u = v.p;
      if (!isFlat) {
        const vInvW = 1 / (obsZ + v.z);
        u = obsP + (v.p - obsP) * obsZ * vInvW;

        let occluded = false;
        for (let j = 0; j < facets.length; j++) {
          const f = facets[j];
          const dp = f.pB - f.pA;
          const dz = f.zB - f.zA;
          const frontDot = dz * (obsP - f.pA) + dp * (obsZ + f.zA);
          if (frontDot <= 1e-6) continue;

          const invWA = 1 / (obsZ + f.zA);
          const invWB = 1 / (obsZ + f.zB);
          const uA = obsP + (f.pA - obsP) * obsZ * invWA;
          const uB = obsP + (f.pB - obsP) * obsZ * invWB;
          if (uB - uA <= 1e-6) continue;

          if (u > uA + 1e-4 && u < uB - 1e-4) {
            const t = (u - uA) / (uB - uA);
            const facetInvW = invWA + t * (invWB - invWA);
            if (facetInvW > vInvW + 1e-4) {
              occluded = true;
              break;
            }
          }
        }
        if (occluded) continue;
      }

      if (u > 0.5 && u < wallSpan - 0.5) {
        foldPs.push(u);
      }
    }

    foldPs.sort((a, b) => a - b);
    const uniquePs = [];
    for (let i = 0; i < foldPs.length; i++) {
      if (uniquePs.length === 0 || foldPs[i] - uniquePs[uniquePs.length - 1] > 0.25) {
        uniquePs.push(foldPs[i]);
      }
    }
    return uniquePs;
  }

  function drawFoldGuidesOnCanvas(targetCtx, projection, outWidth, outHeight, lineWidthPx = 1, forceShow = false) {
    if (!state.showFolds && !forceShow) return;
    const foldPs = getVisibleFoldLines(projection);
    const lw = Math.max(1, lineWidthPx);
    const halfOffset = Math.round(lw) % 2 === 1 ? 0.5 : 0;
    const originP = projection.foldOriginP || 0;
    const originCross = projection.foldOriginCross || 0;
    const crossSpan = projection.foldCrossSpan || (projection.isHorizFolds ? projection.canvasWidth : projection.canvasHeight);

    targetCtx.save();
    targetCtx.strokeStyle = '#000000';
    targetCtx.lineWidth = lw;
    targetCtx.setLineDash([]);

    if (!projection.isHorizFolds) {
      const scaleOutX = outWidth / Math.max(1e-4, projection.canvasWidth);
      const scaleOutY = outHeight / Math.max(1e-4, projection.canvasHeight);
      const y0 = Math.max(0, originCross * scaleOutY);
      const y1 = Math.min(outHeight, (originCross + crossSpan) * scaleOutY);
      if (y1 > y0) {
        for (let i = 0; i < foldPs.length; i++) {
          const x = Math.round((originP + foldPs[i]) * scaleOutX) + halfOffset;
          if (x > 0 && x < outWidth) {
            targetCtx.beginPath();
            targetCtx.moveTo(x, y0);
            targetCtx.lineTo(x, y1);
            targetCtx.stroke();
          }
        }
      }
    } else {
      const scaleOutX = outWidth / Math.max(1e-4, projection.canvasWidth);
      const scaleOutY = outHeight / Math.max(1e-4, projection.canvasHeight);
      const x0 = Math.max(0, originCross * scaleOutX);
      const x1 = Math.min(outWidth, (originCross + crossSpan) * scaleOutX);
      if (x1 > x0) {
        for (let i = 0; i < foldPs.length; i++) {
          const y = Math.round((originP + foldPs[i]) * scaleOutY) + halfOffset;
          if (y > 0 && y < outHeight) {
            targetCtx.beginPath();
            targetCtx.moveTo(x0, y);
            targetCtx.lineTo(x1, y);
            targetCtx.stroke();
          }
        }
      }
    }
    targetCtx.restore();
  }

  // =========================================================================
  // 6. ZENITHAL / LATERAL PLAN RENDERING ON PURE BLACK (#000000) SQUARE
  // =========================================================================
  function renderZenithalPlan(projection) {
    if (!zenithSvg) return;

    const isHorizFolds = state.foldDirection === 'horizontal';
    const W = 320;
    const H = 140;
    zenithSvg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    const norm = Math.max(-1, Math.min(1, state.currentScrollNorm));
    const verts = projection.profile.vertices;
    const wallSpan = Math.max(1, projection.profile.wallSpan);
    const maxFoldDepth = Math.max(1, state.troughDepthPx, state.finHeightPx);

    if (!isHorizFolds) {
      const obsSvgY = 44;
      const wallY = H - 28;
      const baseHalfSpan = 64;
      const expandFactor = 1 + state.unfoldRatio * 0.42;
      const halfWallSvg = Math.min(116, baseHalfSpan * expandFactor);
      const stBX = W * 0.5;
      const wallLeft = stBX - halfWallSvg;
      const wallRight = stBX + halfWallSvg;
      const wallSvgW = wallRight - wallLeft;

      const stationTravel = Math.min(144, halfWallSvg * (ZENITH_ECCENTRICITY * 0.68));
      const stAX = stBX - stationTravel;
      const stCX = stBX + stationTravel;
      const obsSvgX = stBX + norm * stationTravel;

      const scaleP = wallSvgW / wallSpan;
      const scaleZ = Math.min(0.42, 18 / maxFoldDepth);

      let polyPts = '';
      let crestRays = '';
      for (let i = 0; i < verts.length; i++) {
        const vx = wallLeft + verts[i].p * scaleP;
        const vy = wallY + verts[i].z * scaleZ;
        polyPts += `${vx.toFixed(1)},${vy.toFixed(1)} `;
        if (verts[i].type === 'crest' && state.unfoldRatio < 0.98) {
          crestRays += `<line x1="${obsSvgX.toFixed(1)}" y1="${obsSvgY}" x2="${vx.toFixed(1)}" y2="${vy.toFixed(1)}" stroke="rgba(255,255,255,0.22)" stroke-width="0.8" />`;
        }
      }

      const firstVertY = verts.length > 0 ? wallY + verts[0].z * scaleZ : wallY;
      const lastVertY = verts.length > 0 ? wallY + verts[verts.length - 1].z * scaleZ : wallY;
      const backingBaseY = wallY + Math.max(4, state.troughDepthPx * scaleZ + 4);
      const backingPolyPts = `${wallLeft.toFixed(1)},${backingBaseY.toFixed(1)} ${polyPts.trim()} ${wallRight.toFixed(1)},${backingBaseY.toFixed(1)}`;

      zenithSvg.innerHTML = `
        <line x1="14" y1="${wallY}" x2="${W - 14}" y2="${wallY}" stroke="#333333" stroke-width="1" stroke-dasharray="3 3" />
        <line x1="${stBX}" y1="26" x2="${stBX}" y2="${H - 14}" stroke="#333333" stroke-width="1" stroke-dasharray="2 3" />

        <polygon points="${obsSvgX.toFixed(1)},${obsSvgY} ${wallLeft.toFixed(1)},${firstVertY.toFixed(1)} ${wallRight.toFixed(1)},${lastVertY.toFixed(1)}"
          fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.45)" stroke-width="1" />
        ${crestRays}
        <line x1="${obsSvgX.toFixed(1)}" y1="${obsSvgY}" x2="${stBX}" y2="${wallY}"
          stroke="rgba(255,255,255,0.4)" stroke-width="1" stroke-dasharray="2 2" />

        <circle cx="${stAX.toFixed(1)}" cy="${obsSvgY}" r="2.8" fill="#000000" stroke="#ffffff" stroke-width="1.3" />
        <text x="${stAX.toFixed(1)}" y="${obsSvgY - 7}" text-anchor="middle" font-family="'ABC Areal', 'Areal', 'Helvetica Neue', 'Inter', Arial, sans-serif" font-size="12pt" font-weight="700" fill="#cccccc">A</text>

        <circle cx="${stBX.toFixed(1)}" cy="${obsSvgY}" r="2.8" fill="#000000" stroke="#ffffff" stroke-width="1.3" />
        <text x="${stBX.toFixed(1)}" y="${obsSvgY - 7}" text-anchor="middle" font-family="'ABC Areal', 'Areal', 'Helvetica Neue', 'Inter', Arial, sans-serif" font-size="12pt" font-weight="700" fill="#cccccc">B</text>

        <circle cx="${stCX.toFixed(1)}" cy="${obsSvgY}" r="2.8" fill="#000000" stroke="#ffffff" stroke-width="1.3" />
        <text x="${stCX.toFixed(1)}" y="${obsSvgY - 7}" text-anchor="middle" font-family="'ABC Areal', 'Areal', 'Helvetica Neue', 'Inter', Arial, sans-serif" font-size="12pt" font-weight="700" fill="#cccccc">C</text>

        <circle cx="${obsSvgX.toFixed(1)}" cy="${obsSvgY}" r="4.5" fill="#ffffff" />

        <polygon points="${backingPolyPts}" fill="#262626" stroke="none" />
        <polyline points="${polyPts.trim()}" fill="none" stroke="#ffffff" stroke-width="1.7" stroke-linejoin="miter" stroke-linecap="square" />
      `;

      const deg = norm * MAX_PERSPECTIVE_DEG;
      let stationLabel = 'Center B';
      if (norm < -0.35) stationLabel = 'Left A';
      else if (norm > 0.35) stationLabel = 'Right C';

      if (zenithReadout) {
        zenithReadout.textContent = `${stationLabel} · ${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`;
      }
    } else {
      // Lateral Section (Horizontal Folds: Top A <-> Center B <-> Bottom C)
      const obsSvgX = 56;
      const wallX = W - 44;
      const baseHalfSpan = 36;
      const expandFactor = 1 + state.unfoldRatio * 0.25;
      const halfWallSvg = Math.min(44, baseHalfSpan * expandFactor);
      const stBY = 72;
      const wallTop = stBY - halfWallSvg;
      const wallBottom = stBY + halfWallSvg;
      const wallSvgH = wallBottom - wallTop;

      const stationTravel = Math.min(36, halfWallSvg * 0.9);
      const stAY = stBY - stationTravel;
      const stCY = stBY + stationTravel;
      const obsSvgY = stBY + norm * stationTravel;

      const scaleP = wallSvgH / wallSpan;
      const scaleZ = Math.min(0.45, 22 / maxFoldDepth);

      let polyPts = '';
      let crestRays = '';
      for (let i = 0; i < verts.length; i++) {
        const vx = wallX + verts[i].z * scaleZ;
        const vy = wallTop + verts[i].p * scaleP;
        polyPts += `${vx.toFixed(1)},${vy.toFixed(1)} `;
        if (verts[i].type === 'crest' && state.unfoldRatio < 0.98) {
          crestRays += `<line x1="${obsSvgX}" y1="${obsSvgY.toFixed(1)}" x2="${vx.toFixed(1)}" y2="${vy.toFixed(1)}" stroke="rgba(255,255,255,0.22)" stroke-width="0.8" />`;
        }
      }

      const firstVertX = verts.length > 0 ? wallX + verts[0].z * scaleZ : wallX;
      const lastVertX = verts.length > 0 ? wallX + verts[verts.length - 1].z * scaleZ : wallX;
      const backingBaseX = wallX + Math.max(4, state.troughDepthPx * scaleZ + 4);
      const backingPolyPts = `${backingBaseX.toFixed(1)},${wallTop.toFixed(1)} ${polyPts.trim()} ${backingBaseX.toFixed(1)},${wallBottom.toFixed(1)}`;

      zenithSvg.innerHTML = `
        <line x1="${wallX}" y1="24" x2="${wallX}" y2="${H - 22}" stroke="#333333" stroke-width="1" stroke-dasharray="3 3" />
        <line x1="24" y1="${stBY}" x2="${W - 20}" y2="${stBY}" stroke="#333333" stroke-width="1" stroke-dasharray="2 3" />

        <polygon points="${obsSvgX},${obsSvgY.toFixed(1)} ${firstVertX.toFixed(1)},${wallTop.toFixed(1)} ${lastVertX.toFixed(1)},${wallBottom.toFixed(1)}"
          fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.45)" stroke-width="1" />
        ${crestRays}
        <line x1="${obsSvgX}" y1="${obsSvgY.toFixed(1)}" x2="${wallX}" y2="${stBY}"
          stroke="rgba(255,255,255,0.4)" stroke-width="1" stroke-dasharray="2 2" />

        <circle cx="${obsSvgX}" cy="${stAY.toFixed(1)}" r="2.8" fill="#000000" stroke="#ffffff" stroke-width="1.3" />
        <text x="${obsSvgX - 13}" y="${(stAY + 5).toFixed(1)}" text-anchor="middle" font-family="'ABC Areal', 'Areal', 'Helvetica Neue', 'Inter', Arial, sans-serif" font-size="12pt" font-weight="700" fill="#cccccc">A</text>

        <circle cx="${obsSvgX}" cy="${stBY.toFixed(1)}" r="2.8" fill="#000000" stroke="#ffffff" stroke-width="1.3" />
        <text x="${obsSvgX - 13}" y="${(stBY + 5).toFixed(1)}" text-anchor="middle" font-family="'ABC Areal', 'Areal', 'Helvetica Neue', 'Inter', Arial, sans-serif" font-size="12pt" font-weight="700" fill="#cccccc">B</text>

        <circle cx="${obsSvgX}" cy="${stCY.toFixed(1)}" r="2.8" fill="#000000" stroke="#ffffff" stroke-width="1.3" />
        <text x="${obsSvgX - 13}" y="${(stCY + 5).toFixed(1)}" text-anchor="middle" font-family="'ABC Areal', 'Areal', 'Helvetica Neue', 'Inter', Arial, sans-serif" font-size="12pt" font-weight="700" fill="#cccccc">C</text>

        <circle cx="${obsSvgX}" cy="${obsSvgY.toFixed(1)}" r="4.5" fill="#ffffff" />

        <polygon points="${backingPolyPts}" fill="#262626" stroke="none" />
        <polyline points="${polyPts.trim()}" fill="none" stroke="#ffffff" stroke-width="1.7" stroke-linejoin="miter" stroke-linecap="square" />
      `;

      const deg = norm * MAX_PERSPECTIVE_DEG;
      let stationLabel = 'Center B';
      if (norm < -0.35) stationLabel = 'Top A';
      else if (norm > 0.35) stationLabel = 'Bottom C';

      if (zenithReadout) {
        zenithReadout.textContent = `${stationLabel} · ${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`;
      }
    }
  }

  // =========================================================================
  // 7. MAIN CANVAS RENDER PIPELINE
  // =========================================================================
  function renderFrame() {
    if (!canvasViewport || !mainCanvas || !ctx) return;

    const layout = computeTypographyLayout();
    const projection = computeFoldedProjection(layout);

    const vpRect = canvasViewport.getBoundingClientRect();
    const pad = window.innerWidth < 768 ? 28 : 56;
    const availW = Math.max(40, vpRect.width - pad);
    const availH = Math.max(40, vpRect.height - pad);

    let displayScale = 1;
    if (state.fitCanvas) {
      displayScale = Math.min(availW / projection.canvasWidth, availH / projection.canvasHeight);
      if (!Number.isFinite(displayScale) || displayScale <= 0) displayScale = 1;
    }

    const dispW = Math.max(1, Math.round(projection.canvasWidth * displayScale));
    const dispH = Math.max(1, Math.round(projection.canvasHeight * displayScale));

    if (canvasFrame) {
      canvasFrame.style.width = `${dispW}px`;
      canvasFrame.style.height = `${dispH}px`;
    }

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const outW = Math.max(1, Math.round(dispW * dpr));
    const outH = Math.max(1, Math.round(dispH * dpr));

    if (mainCanvas.width !== outW || mainCanvas.height !== outH) {
      mainCanvas.width = outW;
      mainCanvas.height = outH;
    }
    mainCanvas.style.width = `${dispW}px`;
    mainCanvas.style.height = `${dispH}px`;

    const supersample = Math.max(1, Math.min(2.5, displayScale * dpr * 1.25));
    const buf = renderTextBuffer(layout, supersample);

    drawProjectedStrips(ctx, projection, buf, outW, outH);
    drawFoldGuidesOnCanvas(ctx, projection, outW, outH, Math.max(1, dpr));

    if (badgeCanvasPx) {
      badgeCanvasPx.textContent = `${Math.round(projection.canvasWidth)} × ${Math.round(projection.canvasHeight)} PX`;
    }
    if (badgeCanvasMm) {
      const mmW = fromPx(projection.canvasWidth, 'mm');
      const mmH = fromPx(projection.canvasHeight, 'mm');
      badgeCanvasMm.textContent = `${mmW.toFixed(1)} × ${mmH.toFixed(1)} MM`;
    }

    const activeStation = state.currentScrollNorm < -0.35 ? -1 : (state.currentScrollNorm > 0.35 ? 1 : 0);
    document.querySelectorAll('.station-btn').forEach((btn) => {
      const st = parseFloat(btn.getAttribute('data-station'));
      if (st === activeStation) {
        btn.classList.remove('bg-[#262626]', 'text-white');
        btn.classList.add('bg-white', 'text-black');
      } else {
        btn.classList.remove('bg-white', 'text-black');
        btn.classList.add('bg-[#262626]', 'text-white');
      }
    });

    renderZenithalPlan(projection);
  }

  // =========================================================================
  // 8. KEYFRAME TIMELINE ENGINE
  // =========================================================================
  function addKeyframe(track, t, value) {
    const dur = Math.max(0.5, state.timeline.durationSec);
    const clampedT = Math.max(0, Math.min(dur, t));
    const threshold = Math.max(0.03, dur * 0.01);

    const existing = state.timeline.keyframes.find(
      (k) => k.track === track && Math.abs(k.t - clampedT) <= threshold
    );
    if (existing) {
      existing.t = clampedT;
      existing.value = value;
      state.timeline.selectedKfId = existing.id;
    } else {
      const id = `kf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      state.timeline.keyframes.push({ id, track, t: clampedT, value });
      state.timeline.selectedKfId = id;
    }
    renderTimelineUI();
  }

  function evaluateTrackAt(track, t, fallbackVal) {
    const list = state.timeline.keyframes
      .filter((k) => k.track === track)
      .sort((a, b) => a.t - b.t);

    if (list.length === 0) return fallbackVal;
    if (t <= list[0].t) return list[0].value;
    if (t >= list[list.length - 1].t) return list[list.length - 1].value;

    for (let i = 0; i < list.length - 1; i++) {
      const k0 = list[i];
      const k1 = list[i + 1];
      if (t >= k0.t && t <= k1.t) {
        const span = Math.max(1e-6, k1.t - k0.t);
        let alpha = (t - k0.t) / span;
        if (state.timeline.easing === 'easeInOut') {
          alpha = alpha < 0.5
            ? 2 * alpha * alpha
            : 1 - Math.pow(-2 * alpha + 2, 2) / 2;
        }
        return k0.value + (k1.value - k0.value) * alpha;
      }
    }
    return list[list.length - 1].value;
  }

  function evaluateTimelineAt(t) {
    return {
      perspective: evaluateTrackAt('perspective', t, state.targetScrollNorm),
      unfold: evaluateTrackAt('unfold', t, state.unfoldRatio)
    };
  }

  function renderTimelineTicks() {
    const ticksLayer = document.getElementById('timelineTicksLayer');
    if (!ticksLayer) return;

    const rect = ticksLayer.getBoundingClientRect();
    const width = Math.floor(rect.width);
    if (width <= 0) return;

    const barW = 4;
    const gapW = 4;
    const step = barW + gapW;
    const count = Math.floor((width + gapW) / step);
    if (count <= 0) {
      ticksLayer.innerHTML = '';
      return;
    }

    const dur = Math.max(0.5, state.timeline.durationSec);
    const maxBarX = (count - 1) * step;
    const secondIndices = new Set();
    const maxWholeSec = Math.floor(dur + 1e-6);

    for (let s = 0; s <= maxWholeSec; s++) {
      const targetX = maxBarX > 0 ? (s / dur) * maxBarX : 0;
      const idx = Math.max(0, Math.min(count - 1, Math.round(targetX / step)));
      secondIndices.add(idx);
    }

    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const bar = document.createElement('div');
      const isSecond = secondIndices.has(i);
      bar.style.position = 'absolute';
      bar.style.left = `${i * step}px`;
      bar.style.top = '50%';
      bar.style.transform = 'translateY(-50%)';
      bar.style.width = `${barW}px`;
      bar.style.height = isSecond ? '30pt' : '20pt';
      bar.style.backgroundColor = '#cccccc';
      frag.appendChild(bar);
    }

    ticksLayer.innerHTML = '';
    ticksLayer.appendChild(frag);
  }

  function renderTimelineUI() {
    const dur = Math.max(0.5, state.timeline.durationSec);
    const pct = Math.max(0, Math.min(100, (state.timeline.playheadT / dur) * 100));

    const playheadEl = document.getElementById('tlPlayhead');
    if (playheadEl) playheadEl.style.left = `${pct.toFixed(2)}%`;

    const lblTime = document.getElementById('lblTlTime');
    if (lblTime) {
      lblTime.textContent = `${state.timeline.playheadT.toFixed(2)}s / ${dur.toFixed(2)}s`;
    }

    renderTimelineTicks();

    const renderLane = (trackName, containerId) => {
      const container = document.getElementById(containerId);
      if (!container) return;
      container.innerHTML = '';

      const kfs = state.timeline.keyframes
        .filter((k) => k.track === trackName)
        .sort((a, b) => a.t - b.t);

      for (let i = 0; i < kfs.length; i++) {
        const kf = kfs[i];
        const leftPct = Math.max(0, Math.min(100, (kf.t / dur) * 100));
        const diamond = document.createElement('button');
        diamond.type = 'button';
        const isSelected = kf.id === state.timeline.selectedKfId;
        diamond.className = `kf-diamond absolute top-1/2 w-2.5 h-2.5 border border-black ${
          isSelected ? 'selected bg-black' : 'bg-white'
        }`;
        diamond.style.left = `${leftPct.toFixed(2)}%`;
        diamond.title = `${kf.t.toFixed(2)}s`;

        diamond.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          state.timeline.selectedKfId = kf.id;
          state.timeline.playheadT = kf.t;
          const vals = evaluateTimelineAt(kf.t);
          state.targetScrollNorm = vals.perspective;
          state.currentScrollNorm = vals.perspective;
          state.unfoldRatio = vals.unfold;
          syncInputsFromState();
          renderTimelineUI();

          const onMove = (mv) => {
            const rect = container.getBoundingClientRect();
            const normX = Math.max(0, Math.min(1, (mv.clientX - rect.left) / Math.max(1, rect.width)));
            kf.t = normX * dur;
            state.timeline.playheadT = kf.t;
            const v2 = evaluateTimelineAt(kf.t);
            state.targetScrollNorm = v2.perspective;
            state.currentScrollNorm = v2.perspective;
            state.unfoldRatio = v2.unfold;
            syncInputsFromState();
            renderTimelineUI();
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });

        container.appendChild(diamond);
      }
    };

    renderLane('perspective', 'kfLayerPerspective');
    renderLane('unfold', 'kfLayerUnfold');
  }

  // =========================================================================
  // 9. VECTOR OUTLINE EXTRACTION, STRIP SLICING & EXPORT PIPELINE
  // =========================================================================
  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // Ramer-Douglas-Peucker simplification for closed polygon rings
  function simplifyRingRDP(points, epsilon) {
    if (!points || points.length <= 4) return points;
    const sqEps = epsilon * epsilon;

    const sqSegDist = (p, a, b) => {
      let x = a[0];
      let y = a[1];
      let dx = b[0] - x;
      let dy = b[1] - y;
      if (dx !== 0 || dy !== 0) {
        const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
        if (t > 1) {
          x = b[0];
          y = b[1];
        } else if (t > 0) {
          x += dx * t;
          y += dy * t;
        }
      }
      dx = p[0] - x;
      dy = p[1] - y;
      return dx * dx + dy * dy;
    };

    const rdp = (pts) => {
      let maxSq = 0;
      let idx = 0;
      const end = pts.length - 1;
      for (let i = 1; i < end; i++) {
        const d = sqSegDist(pts[i], pts[0], pts[end]);
        if (d > maxSq) {
          maxSq = d;
          idx = i;
        }
      }
      if (maxSq > sqEps) {
        const left = rdp(pts.slice(0, idx + 1));
        const right = rdp(pts.slice(idx));
        return left.slice(0, -1).concat(right);
      }
      return [pts[0], pts[end]];
    };

    const closed = points.concat([points[0]]);
    const simplified = rdp(closed);
    if (simplified.length > 3) simplified.pop();
    return simplified.length >= 3 ? simplified : points;
  }

  // Sub-pixel Marching Squares vectorizer: converts any rendered glyph canvas into closed vector polygon rings
  function traceBitmapToRings(imgData, width, height, offsetX, offsetY, scaleFactor, simplifyEps) {
    const data = imgData.data;
    const alphaAt = (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return 0;
      return data[(y * width + x) * 4 + 3];
    };

    const thresh = 128;
    const interp = (a0, a1) => {
      const denom = a1 - a0;
      if (Math.abs(denom) < 1e-4) return 0.5;
      return Math.max(0.001, Math.min(0.999, (thresh - a0) / denom));
    };

    const segments = [];
    for (let y = 0; y < height - 1; y++) {
      for (let x = 0; x < width - 1; x++) {
        const aTL = alphaAt(x, y);
        const aTR = alphaAt(x + 1, y);
        const aBR = alphaAt(x + 1, y + 1);
        const aBL = alphaAt(x, y + 1);

        const code =
          (aTL >= thresh ? 8 : 0) |
          (aTR >= thresh ? 4 : 0) |
          (aBR >= thresh ? 2 : 0) |
          (aBL >= thresh ? 1 : 0);

        if (code === 0 || code === 15) continue;

        const top = [x + interp(aTL, aTR), y];
        const right = [x + 1, y + interp(aTR, aBR)];
        const bottom = [x + interp(aBL, aBR), y + 1];
        const left = [x, y + interp(aTL, aBL)];

        switch (code) {
          case 1:  segments.push([left, bottom]); break;
          case 2:  segments.push([bottom, right]); break;
          case 3:  segments.push([left, right]); break;
          case 4:  segments.push([right, top]); break;
          case 5: {
            const center = (aTL + aTR + aBR + aBL) * 0.25;
            if (center >= thresh) {
              segments.push([left, top]);
              segments.push([right, bottom]);
            } else {
              segments.push([left, bottom]);
              segments.push([right, top]);
            }
            break;
          }
          case 6:  segments.push([bottom, top]); break;
          case 7:  segments.push([left, top]); break;
          case 8:  segments.push([top, left]); break;
          case 9:  segments.push([top, bottom]); break;
          case 10: {
            const center = (aTL + aTR + aBR + aBL) * 0.25;
            if (center >= thresh) {
              segments.push([top, right]);
              segments.push([bottom, left]);
            } else {
              segments.push([top, left]);
              segments.push([bottom, right]);
            }
            break;
          }
          case 11: segments.push([top, right]); break;
          case 12: segments.push([right, left]); break;
          case 13: segments.push([right, bottom]); break;
          case 14: segments.push([bottom, left]); break;
        }
      }
    }

    if (segments.length === 0) return [];

    const keyOf = (pt) => `${Math.round(pt[0] * 1000)},${Math.round(pt[1] * 1000)}`;
    const startMap = new Map();
    for (let i = 0; i < segments.length; i++) {
      const k = keyOf(segments[i][0]);
      if (!startMap.has(k)) startMap.set(k, []);
      startMap.get(k).push(i);
    }

    const used = new Uint8Array(segments.length);
    const rings = [];

    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const chain = [segments[i][0], segments[i][1]];
      let curr = segments[i][1];
      const startKey = keyOf(segments[i][0]);

      let guard = 0;
      while (guard++ < segments.length + 4) {
        const k = keyOf(curr);
        if (k === startKey && chain.length > 3) break;
        const candidates = startMap.get(k);
        if (!candidates) break;
        let nextIdx = -1;
        for (let c = 0; c < candidates.length; c++) {
          if (!used[candidates[c]]) {
            nextIdx = candidates[c];
            break;
          }
        }
        if (nextIdx === -1) break;
        used[nextIdx] = 1;
        curr = segments[nextIdx][1];
        chain.push(curr);
      }

      if (chain.length >= 4) {
        chain.pop();
        const simplified = simplifyRingRDP(chain, simplifyEps);
        if (simplified.length >= 3) {
          rings.push(simplified.map((p) => [offsetX + p[0] * scaleFactor, offsetY + p[1] * scaleFactor]));
        }
      }
    }

    return rings;
  }

  // Convert opentype.Path commands into subdivided closed polygon rings
  function opentypePathToRings(otPath, curveSteps = 14) {
    const rings = [];
    let current = [];
    let cx = 0;
    let cy = 0;

    for (let i = 0; i < otPath.commands.length; i++) {
      const cmd = otPath.commands[i];
      if (cmd.type === 'M') {
        if (current.length >= 3) rings.push(current);
        current = [[cmd.x, cmd.y]];
        cx = cmd.x;
        cy = cmd.y;
      } else if (cmd.type === 'L') {
        current.push([cmd.x, cmd.y]);
        cx = cmd.x;
        cy = cmd.y;
      } else if (cmd.type === 'Q') {
        for (let s = 1; s <= curveSteps; s++) {
          const t = s / curveSteps;
          const mt = 1 - t;
          const x = mt * mt * cx + 2 * mt * t * cmd.x1 + t * t * cmd.x;
          const y = mt * mt * cy + 2 * mt * t * cmd.y1 + t * t * cmd.y;
          current.push([x, y]);
        }
        cx = cmd.x;
        cy = cmd.y;
      } else if (cmd.type === 'C') {
        for (let s = 1; s <= curveSteps; s++) {
          const t = s / curveSteps;
          const mt = 1 - t;
          const x = mt * mt * mt * cx + 3 * mt * mt * t * cmd.x1 + 3 * mt * t * t * cmd.x2 + t * t * t * cmd.x;
          const y = mt * mt * mt * cy + 3 * mt * mt * t * cmd.y1 + 3 * mt * t * t * cmd.y2 + t * t * t * cmd.y;
          current.push([x, y]);
        }
        cx = cmd.x;
        cy = cmd.y;
      } else if (cmd.type === 'Z') {
        if (current.length >= 3) rings.push(current);
        current = [];
      }
    }
    if (current.length >= 3) rings.push(current);
    return rings;
  }

  // Extract unfolded vector rings for a single character at (0, baselineY)
  function getSingleCharUnfoldedRings(ch, fontSize) {
    if (!ch || /^\s$/.test(ch)) return [];

    if (state.customOpenTypeFont) {
      try {
        const otPath = state.customOpenTypeFont.getPath(ch, 0, 0, fontSize);
        const rings = opentypePathToRings(otPath, 14);
        if (rings.length > 0) return rings;
      } catch (_) {}
    }

    // High-resolution vector trace fallback for system/web fonts
    const traceScale = Math.max(2, Math.min(4, 240 / Math.max(16, fontSize)));
    const pad = 12;
    measureCtx.font = getActiveFontCss(fontSize);
    const m = measureCtx.measureText(ch);
    const asc = typeof m.actualBoundingBoxAscent === 'number' ? m.actualBoundingBoxAscent : fontSize * 0.85;
    const desc = typeof m.actualBoundingBoxDescent === 'number' ? m.actualBoundingBoxDescent : fontSize * 0.25;
    const left = typeof m.actualBoundingBoxLeft === 'number' ? m.actualBoundingBoxLeft : 0;
    const right = typeof m.actualBoundingBoxRight === 'number' ? m.actualBoundingBoxRight : (m.width || fontSize * 0.6);

    const rawW = Math.max(4, right + left + 4);
    const rawH = Math.max(4, asc + desc + 4);
    const cW = Math.min(2048, Math.ceil(rawW * traceScale + pad * 2));
    const cH = Math.min(2048, Math.ceil(rawH * traceScale + pad * 2));

    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = cW;
    tmpCanvas.height = cH;
    const tCtx = tmpCanvas.getContext('2d', { willReadFrequently: true });
    tCtx.clearRect(0, 0, cW, cH);
    tCtx.fillStyle = '#000000';
    tCtx.font = getActiveFontCss(fontSize * traceScale);
    tCtx.textBaseline = 'alphabetic';

    const drawX = pad + left * traceScale;
    const drawY = pad + asc * traceScale;
    tCtx.fillText(ch, drawX, drawY);

    const imgData = tCtx.getImageData(0, 0, cW, cH);
    const invScale = 1 / traceScale;
    return traceBitmapToRings(
      imgData,
      cW,
      cH,
      -drawX * invScale,
      -drawY * invScale,
      invScale,
      0.45
    );
  }

  // Build all unfolded vector rings for the entire layout
  function extractAllUnfoldedRings(layout) {
    const isHorizFolds = state.foldDirection === 'horizontal';
    const sx = isHorizFolds ? state.stretchY : 1;
    const sy = isHorizFolds ? 1 : state.stretchY;
    const charCache = new Map();
    const allRings = [];

    for (let i = 0; i < layout.glyphs.length; i++) {
      const g = layout.glyphs[i];
      if (!g.char || /^\s$/.test(g.char)) continue;

      if (!charCache.has(g.char)) {
        charCache.set(g.char, getSingleCharUnfoldedRings(g.char, layout.fontSize));
      }
      const baseRings = charCache.get(g.char);
      const cosR = g.rotateRad !== 0 ? Math.cos(g.rotateRad) : 1;
      const sinR = g.rotateRad !== 0 ? Math.sin(g.rotateRad) : 0;

      for (let r = 0; r < baseRings.length; r++) {
        const ring = baseRings[r];
        const transformed = new Array(ring.length);
        for (let p = 0; p < ring.length; p++) {
          const px = ring[p][0];
          const py = ring[p][1];
          const rx = g.rotateRad !== 0 ? (px * cosR - py * sinR) : px;
          const ry = g.rotateRad !== 0 ? (px * sinR + py * cosR) : py;
          const ux = (layout.textOriginX + g.x + rx) * sx;
          const uy = (layout.textOriginY + g.y + ry) * sy;
          transformed[p] = [ux, uy];
        }
        allRings.push(transformed);
      }
    }
    return allRings;
  }

  // Sutherland-Hodgman polygon clipping against axis-aligned rectangle [minX, maxX] x [minY, maxY]
  function clipPolygonToRect(poly, minX, maxX, minY, maxY) {
    const clipEdge = (pts, isInside, intersect) => {
      if (!pts || pts.length === 0) return [];
      const out = [];
      let prev = pts[pts.length - 1];
      let prevIn = isInside(prev);
      for (let i = 0; i < pts.length; i++) {
        const curr = pts[i];
        const currIn = isInside(curr);
        if (currIn) {
          if (!prevIn) out.push(intersect(prev, curr));
          out.push(curr);
        } else if (prevIn) {
          out.push(intersect(prev, curr));
        }
        prev = curr;
        prevIn = currIn;
      }
      return out;
    };

    let pts = poly;
    // 1. x >= minX
    pts = clipEdge(
      pts,
      (p) => p[0] >= minX,
      (a, b) => {
        const t = (minX - a[0]) / (b[0] - a[0]);
        return [minX, a[1] + t * (b[1] - a[1])];
      }
    );
    if (pts.length < 3) return [];

    // 2. x <= maxX
    pts = clipEdge(
      pts,
      (p) => p[0] <= maxX,
      (a, b) => {
        const t = (maxX - a[0]) / (b[0] - a[0]);
        return [maxX, a[1] + t * (b[1] - a[1])];
      }
    );
    if (pts.length < 3) return [];

    // 3. y >= minY
    pts = clipEdge(
      pts,
      (p) => p[1] >= minY,
      (a, b) => {
        const t = (minY - a[1]) / (b[1] - a[1]);
        return [a[0] + t * (b[0] - a[0]), minY];
      }
    );
    if (pts.length < 3) return [];

    // 4. y <= maxY
    pts = clipEdge(
      pts,
      (p) => p[1] <= maxY,
      (a, b) => {
        const t = (maxY - a[1]) / (b[1] - a[1]);
        return [a[0] + t * (b[0] - a[0]), maxY];
      }
    );
    return pts.length >= 3 ? pts : [];
  }

  // Slice unfolded rings across lenticular projection strips into projected vector rings
  function projectRingsThroughStrips(unfoldedRings, projection, clipW, clipH) {
    const isHoriz = projection.isHorizFolds;
    const originP = projection.foldOriginP || 0;
    const projectedRings = [];

    for (let i = 0; i < projection.strips.length; i++) {
      const st = projection.strips[i];
      const dest0 = originP + st.p0;
      const dest1 = originP + st.p1;
      const destSpan = dest1 - dest0;
      if (destSpan <= 1e-4) continue;

      const src0 = originP + Math.min(st.s0, st.s1);
      const src1 = originP + Math.max(st.s0, st.s1);
      const srcSpan = src1 - src0;
      if (srcSpan <= 1e-4) continue;

      const scaleRatio = destSpan / srcSpan;

      for (let r = 0; r < unfoldedRings.length; r++) {
        const ring = unfoldedRings[r];
        if (!isHoriz) {
          const clipped = clipPolygonToRect(ring, src0, src1, 0, clipH);
          if (clipped.length < 3) continue;
          const mapped = new Array(clipped.length);
          for (let p = 0; p < clipped.length; p++) {
            const px = dest0 + (clipped[p][0] - src0) * scaleRatio;
            const py = clipped[p][1];
            mapped[p] = [px, py];
          }
          projectedRings.push(mapped);
        } else {
          const clipped = clipPolygonToRect(ring, 0, clipW, src0, src1);
          if (clipped.length < 3) continue;
          const mapped = new Array(clipped.length);
          for (let p = 0; p < clipped.length; p++) {
            const px = clipped[p][0];
            const py = dest0 + (clipped[p][1] - src0) * scaleRatio;
            mapped[p] = [px, py];
          }
          projectedRings.push(mapped);
        }
      }
    }

    return projectedRings;
  }

  // -------------------------------------------------------------------------
  // 9A. EXPORT PNG (HIGH-RESOLUTION RASTER)
  // -------------------------------------------------------------------------
  function exportPNG() {
    try {
      const layout = computeTypographyLayout();
      const projection = computeFoldedProjection(layout);
      const baseW = Math.max(1, projection.canvasWidth);
      const baseH = Math.max(1, projection.canvasHeight);

      const maxDim = Math.max(baseW, baseH);
      const exportScale = Math.min(2, MAX_BUFFER_DIM / Math.max(1, maxDim));
      const outW = Math.max(1, Math.round(baseW * exportScale));
      const outH = Math.max(1, Math.round(baseH * exportScale));

      const buf = renderTextBuffer(layout, Math.max(1, exportScale));
      const expCanvas = document.createElement('canvas');
      expCanvas.width = outW;
      expCanvas.height = outH;
      const expCtx = expCanvas.getContext('2d', { alpha: false });

      drawProjectedStrips(expCtx, projection, buf, outW, outH);
      drawFoldGuidesOnCanvas(
        expCtx,
        projection,
        outW,
        outH,
        Math.max(1, Math.round(exportScale)),
        state.includeFoldsInExport
      );

      expCanvas.toBlob((blob) => {
        if (!blob) {
          showToast('PNG export failed');
          return;
        }
        triggerDownload(blob, 'type-wand-bild.png');
        showToast(`PNG exported (${outW} × ${outH} px)`);
      }, 'image/png');
    } catch (err) {
      console.error(err);
      showToast('PNG export failed');
    }
  }

  // -------------------------------------------------------------------------
  // 9B. EXPORT SVG (VECTOR POLYGON STRIPS)
  // -------------------------------------------------------------------------
  function exportSVG() {
    try {
      const layout = computeTypographyLayout();
      const projection = computeFoldedProjection(layout);
      const w = Math.max(1, projection.canvasWidth);
      const h = Math.max(1, projection.canvasHeight);
      const mmW = fromPx(w, 'mm').toFixed(2);
      const mmH = fromPx(h, 'mm').toFixed(2);

      const unfoldedRings = extractAllUnfoldedRings(layout);
      const projectedRings = projectRingsThroughStrips(unfoldedRings, projection, w, h);

      let pathData = '';
      for (let i = 0; i < projectedRings.length; i++) {
        const ring = projectedRings[i];
        if (!ring || ring.length < 3) continue;
        for (let p = 0; p < ring.length; p++) {
          const cmd = p === 0 ? 'M' : 'L';
          pathData += `${cmd}${ring[p][0].toFixed(2)} ${ring[p][1].toFixed(2)} `;
        }
        pathData += 'Z ';
      }

      let foldLinesSvg = '';
      if (state.includeFoldsInExport) {
        const foldPs = getVisibleFoldLines(projection);
        const originP = projection.foldOriginP || 0;
        const originCross = projection.foldOriginCross || 0;
        const crossSpan = projection.foldCrossSpan || (projection.isHorizFolds ? w : h);
        const lines = [];

        if (!projection.isHorizFolds) {
          const y0 = Math.max(0, originCross);
          const y1 = Math.min(h, originCross + crossSpan);
          if (y1 > y0) {
            for (let i = 0; i < foldPs.length; i++) {
              const x = originP + foldPs[i];
              if (x > 0 && x < w) {
                lines.push(
                  `    <line x1="${x.toFixed(2)}" y1="${y0.toFixed(2)}" x2="${x.toFixed(2)}" y2="${y1.toFixed(2)}" />`
                );
              }
            }
          }
        } else {
          const x0 = Math.max(0, originCross);
          const x1 = Math.min(w, originCross + crossSpan);
          if (x1 > x0) {
            for (let i = 0; i < foldPs.length; i++) {
              const y = originP + foldPs[i];
              if (y > 0 && y < h) {
                lines.push(
                  `    <line x1="${x0.toFixed(2)}" y1="${y.toFixed(2)}" x2="${x1.toFixed(2)}" y2="${y.toFixed(2)}" />`
                );
              }
            }
          }
        }

        if (lines.length > 0) {
          foldLinesSvg = `\n  <g id="fold-guides" stroke="#000000" stroke-width="1" fill="none">\n${lines.join('\n')}\n  </g>`;
        }
      }

      const svgParts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<svg xmlns="http://www.w3.org/2000/svg" width="${mmW}mm" height="${mmH}mm" viewBox="0 0 ${w.toFixed(2)} ${h.toFixed(2)}">`,
        `  <rect x="0" y="0" width="${w.toFixed(2)}" height="${h.toFixed(2)}" fill="${state.paperColor}" />`
      ];

      if (pathData.trim().length > 0) {
        svgParts.push(`  <path d="${pathData.trim()}" fill="${state.inkColor}" fill-rule="evenodd" />`);
      }
      if (foldLinesSvg) {
        svgParts.push(foldLinesSvg.trimStart());
      }
      svgParts.push('</svg>');

      const blob = new Blob([svgParts.join('\n')], { type: 'image/svg+xml;charset=utf-8' });
      triggerDownload(blob, 'type-wand-bild.svg');
      showToast('SVG exported');
    } catch (err) {
      console.error(err);
      showToast('SVG export failed');
    }
  }

  // -------------------------------------------------------------------------
  // 9C. EXPORT MP4 (TIMELINE ANIMATION VIA WEBCODECS + MP4-MUXER)
  // -------------------------------------------------------------------------
  let isExportingMp4 = false;

  async function exportMP4() {
    if (isExportingMp4) return;
    if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined' || typeof Mp4Muxer === 'undefined') {
      showToast('MP4 encoding not supported in this browser');
      return;
    }

    isExportingMp4 = true;
    const lblBtn = document.getElementById('lblExportMp4');
    const prevPlaying = state.timeline.playing;
    const prevPlayheadT = state.timeline.playheadT;
    const prevTargetScroll = state.targetScrollNorm;
    const prevCurrentScroll = state.currentScrollNorm;
    const prevUnfold = state.unfoldRatio;

    state.timeline.playing = false;
    updateToggleButtonsUI();

    try {
      const layout = computeTypographyLayout();
      const baseProj = computeFoldedProjection(layout);
      const rawW = Math.max(16, baseProj.canvasWidth);
      const rawH = Math.max(16, baseProj.canvasHeight);

      const maxSide = 1920;
      const scale = Math.min(1.5, maxSide / Math.max(rawW, rawH));
      let encW = Math.max(16, Math.round(rawW * scale));
      let encH = Math.max(16, Math.round(rawH * scale));
      if (encW % 2 !== 0) encW += 1;
      if (encH % 2 !== 0) encH += 1;

      const codecCandidates = ['avc1.640028', 'avc1.4d0028', 'avc1.42001f', 'avc1.42E01E'];
      let selectedConfig = null;
      for (let i = 0; i < codecCandidates.length; i++) {
        const cfg = {
          codec: codecCandidates[i],
          width: encW,
          height: encH,
          bitrate: 6_000_000,
          framerate: 30
        };
        try {
          const support = await VideoEncoder.isConfigSupported(cfg);
          if (support && support.supported) {
            selectedConfig = cfg;
            break;
          }
        } catch (_) {}
      }

      if (!selectedConfig) {
        throw new Error('No supported H.264 encoder configuration');
      }

      const muxer = new Mp4Muxer.Muxer({
        target: new Mp4Muxer.ArrayBufferTarget(),
        video: {
          codec: 'avc',
          width: encW,
          height: encH
        },
        fastStart: 'in-memory'
      });

      let encoderError = null;
      const encoder = new VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (err) => {
          encoderError = err;
        }
      });
      encoder.configure(selectedConfig);

      const fps = 30;
      const dur = Math.max(0.5, state.timeline.durationSec);
      const totalFrames = Math.max(1, Math.round(dur * fps));
      const frameDurationUs = Math.round(1_000_000 / fps);

      const buf = renderTextBuffer(layout, Math.max(1, encW / Math.max(1, rawW)));
      const encCanvas = document.createElement('canvas');
      encCanvas.width = encW;
      encCanvas.height = encH;
      const encCtx = encCanvas.getContext('2d', { alpha: false });

      for (let f = 0; f < totalFrames; f++) {
        if (encoderError) throw encoderError;

        const t = f / fps;
        let scrollNorm;
        let unfoldVal;

        if (state.timeline.keyframes.length > 0) {
          const vals = evaluateTimelineAt(t);
          scrollNorm = vals.perspective;
          unfoldVal = vals.unfold;
        } else {
          scrollNorm = -Math.cos((t / dur) * Math.PI * 2);
          unfoldVal = prevUnfold;
        }

        const frameProj = computeFoldedProjectionFor(layout, scrollNorm, unfoldVal);
        drawProjectedStrips(encCtx, frameProj, buf, encW, encH);
        drawFoldGuidesOnCanvas(encCtx, frameProj, encW, encH, 1, state.includeFoldsInExport);

        const videoFrame = new VideoFrame(encCanvas, {
          timestamp: f * frameDurationUs,
          duration: frameDurationUs
        });
        encoder.encode(videoFrame, { keyFrame: f % fps === 0 });
        videoFrame.close();

        if (lblBtn && f % 3 === 0) {
          lblBtn.textContent = `${Math.round(((f + 1) / totalFrames) * 100)}%`;
        }
        if (f % 5 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      await encoder.flush();
      encoder.close();
      muxer.finalize();

      const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
      triggerDownload(blob, 'type-wand-bild.mp4');
      showToast(`MP4 exported (${encW} × ${encH} · ${dur.toFixed(1)}s)`);
    } catch (err) {
      console.error(err);
      showToast('MP4 export failed');
    } finally {
      isExportingMp4 = false;
      if (lblBtn) lblBtn.textContent = 'MP4';
      state.timeline.playing = prevPlaying;
      state.timeline.playheadT = prevPlayheadT;
      state.targetScrollNorm = prevTargetScroll;
      state.currentScrollNorm = prevCurrentScroll;
      state.unfoldRatio = prevUnfold;
      syncInputsFromState();
      renderTimelineUI();
      renderFrame();
    }
  }

  // -------------------------------------------------------------------------
  // 9D. EXPORT OTF (SOLO LETTERE DEL CANVAS CON DISTORSIONE PROSPETTICA)
  // -------------------------------------------------------------------------
  function mapUnfoldedCoordToProjected(uCoord, projection) {
    const originP = projection.foldOriginP || 0;
    const strips = projection.strips || [];
    if (strips.length === 0) return uCoord;

    const segments = [];
    for (let i = 0; i < strips.length; i++) {
      const st = strips[i];
      const src0 = originP + Math.min(st.s0, st.s1);
      const src1 = originP + Math.max(st.s0, st.s1);
      const dest0 = originP + st.p0;
      const dest1 = originP + st.p1;
      if (src1 - src0 > 1e-6) {
        segments.push({ src0, src1, dest0, dest1 });
      }
    }

    if (segments.length === 0) return uCoord;

    // 1. Ricerca diretta all'interno di una striscia visibile
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (uCoord >= seg.src0 - 1e-5 && uCoord <= seg.src1 + 1e-5) {
        const t = Math.max(0, Math.min(1, (uCoord - seg.src0) / (seg.src1 - seg.src0)));
        return seg.dest0 + t * (seg.dest1 - seg.dest0);
      }
    }

    // 2. Esterni agli estremi delle strisce visibili
    if (uCoord < segments[0].src0) {
      return segments[0].dest0 + (uCoord - segments[0].src0);
    }
    const last = segments[segments.length - 1];
    if (uCoord > last.src1) {
      return last.dest1 + (uCoord - last.src1);
    }

    // 3. Punto occluso tra due pieghe: interpolazione lineare tra le strisce adiacenti
    for (let i = 0; i < segments.length - 1; i++) {
      const a = segments[i];
      const b = segments[i + 1];
      if (uCoord >= a.src1 && uCoord <= b.src0) {
        const span = b.src0 - a.src1;
        const t = span > 1e-6 ? (uCoord - a.src1) / span : 0;
        return a.dest1 + t * (b.dest0 - a.dest1);
      }
    }

    return uCoord;
  }

  function exportOTF() {
    if (typeof opentype === 'undefined') {
      showToast('OpenType library unavailable');
      return;
    }
    try {
      const layout = computeTypographyLayout();
      const projection = computeFoldedProjection(layout);
      const w = projection.canvasWidth;
      const h = projection.canvasHeight;
      const isHorizFolds = projection.isHorizFolds;
      const sx = isHorizFolds ? state.stretchY : 1;
      const sy = isHorizFolds ? 1 : state.stretchY;

      // Filtra solo i glifi effettivamente presenti sul canvas (esclusi spazi/a capo)
      const visibleGlyphInstances = layout.glyphs.filter((g) => g.char && !/\s/.test(g.char));
      if (visibleGlyphInstances.length === 0) {
        showToast('No letters on canvas to export');
        return;
      }

      const unitsPerEm = 1000;
      const emScale = unitsPerEm / Math.max(4, layout.fontSize);

      const rawOrigStyle = (state.originalFontName || state.fontFamily || 'Regular').trim();
      const styleName = rawOrigStyle || 'Regular';
      const styleSlug = styleName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'regular';

      // Larghezza spazio coerente con il font e la scala corrente
      measureCtx.font = getActiveFontCss(layout.fontSize);
      const spaceAdvancePx = measureCtx.measureText(' ').width || layout.fontSize * 0.28;
      const spaceAdvanceEm = Math.max(120, Math.round(spaceAdvancePx * sx * emScale));

      // .notdef obbligatorio all'indice 0 e space all'indice 1
      const notdefPath = new opentype.Path();
      notdefPath.moveTo(50, 0);
      notdefPath.lineTo(500, 0);
      notdefPath.lineTo(500, 700);
      notdefPath.lineTo(50, 700);
      notdefPath.close();

      const glyphsList = [
        new opentype.Glyph({
          name: '.notdef',
          unicode: 0,
          index: 0,
          advanceWidth: 550,
          path: notdefPath
        }),
        new opentype.Glyph({
          name: 'space',
          unicode: 32,
          index: 1,
          advanceWidth: spaceAdvanceEm,
          path: new opentype.Path()
        })
      ];

      // Estrae i contorni base per ogni carattere unico del canvas e li raggruppa per carattere
      const charRingsCache = new Map();
      const instancesByChar = new Map();

      for (let i = 0; i < visibleGlyphInstances.length; i++) {
        const g = visibleGlyphInstances[i];
        if (!charRingsCache.has(g.char)) {
          charRingsCache.set(g.char, getSingleCharUnfoldedRings(g.char, layout.fontSize));
        }
        if (!instancesByChar.has(g.char)) {
          instancesByChar.set(g.char, []);
        }
        instancesByChar.get(g.char).push(g);
      }

      let maxAscender = 800;
      let minDescender = -200;
      let glyphIdx = 2;

      for (const [ch, instances] of instancesByChar.entries()) {
        const codePoint = ch.codePointAt(0);
        if (!codePoint || codePoint <= 32) continue;

        const baseRings = charRingsCache.get(ch) || [];
        const builtVariants = [];

        for (let instIdx = 0; instIdx < instances.length; instIdx++) {
          const g = instances[instIdx];
          const cosR = g.rotateRad !== 0 ? Math.cos(g.rotateRad) : 1;
          const sinR = g.rotateRad !== 0 ? Math.sin(g.rotateRad) : 0;

          // Posiziona i contorni del carattere nelle sue coordinate esatte sul canvas non piegato
          const unfoldedGlyphRings = baseRings.map((ring) =>
            ring.map(([px, py]) => {
              const rx = g.rotateRad !== 0 ? (px * cosR - py * sinR) : px;
              const ry = g.rotateRad !== 0 ? (px * sinR + py * cosR) : py;
              return [
                (layout.textOriginX + g.x + rx) * sx,
                (layout.textOriginY + g.y + ry) * sy
              ];
            })
          );

          // Taglia e deforma il glifo attraverso le strisce prospettiche correnti del canvas
          const slicedRings = projectRingsThroughStrips(unfoldedGlyphRings, projection, w, h);

          let projOriginX;
          let projBaselineY;
          let projAdvancePx;

          if (!isHorizFolds) {
            const uOriginX = (layout.textOriginX + g.x) * sx;
            const advSpan = g.rotateRad !== 0 ? layout.lineHeight : g.advance;
            const uEndX = (layout.textOriginX + g.x + advSpan) * sx;

            projOriginX = mapUnfoldedCoordToProjected(uOriginX, projection);
            const projEndX = mapUnfoldedCoordToProjected(uEndX, projection);
            projBaselineY = (layout.textOriginY + g.y) * sy;
            projAdvancePx = Math.max(0, projEndX - projOriginX);
          } else {
            projOriginX = (layout.textOriginX + g.x) * sx;
            const advSpan = g.rotateRad !== 0 ? layout.lineHeight : g.advance;
            projAdvancePx = Math.max(0, advSpan * sx);
            const uBaselineY = (layout.textOriginY + g.y) * sy;
            projBaselineY = mapUnfoldedCoordToProjected(uBaselineY, projection);
          }

          const glyphPath = new opentype.Path();
          let maxRelX = 0;

          for (let r = 0; r < slicedRings.length; r++) {
            const ring = slicedRings[r];
            if (ring.length < 3) continue;
            for (let p = 0; p < ring.length; p++) {
              const relX = ring[p][0] - projOriginX;
              if (relX > maxRelX) maxRelX = relX;

              const ox = Math.round(relX * emScale);
              const oy = Math.round((projBaselineY - ring[p][1]) * emScale);

              if (oy > maxAscender) maxAscender = oy;
              if (oy < minDescender) minDescender = oy;

              if (p === 0) glyphPath.moveTo(ox, oy);
              else glyphPath.lineTo(ox, oy);
            }
            glyphPath.close();
          }

          const effectiveAdvPx = slicedRings.length > 0
            ? Math.max(projAdvancePx, maxRelX)
            : projAdvancePx;
          const advWidth = Math.max(60, Math.round(effectiveAdvPx * emScale));

          builtVariants.push({
            hasVisibleInk: slicedRings.length > 0,
            path: glyphPath,
            advanceWidth: advWidth
          });
        }

        // Assegna lo Unicode principale alla prima istanza visibile sul canvas
        let primaryIdx = builtVariants.findIndex((v) => v.hasVisibleInk);
        if (primaryIdx === -1) primaryIdx = 0;

        const baseGlyphName = codePoint < 128
          ? `char_${codePoint}`
          : `uni${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;

        const primary = builtVariants[primaryIdx];
        glyphsList.push(
          new opentype.Glyph({
            name: baseGlyphName,
            unicode: codePoint,
            index: glyphIdx++,
            advanceWidth: primary.advanceWidth,
            path: primary.path
          })
        );

        // Eventuali altre occorrenze visibili dello stesso carattere nel canvas come glifi alternativi
        let altCounter = 1;
        for (let vIdx = 0; vIdx < builtVariants.length; vIdx++) {
          if (vIdx === primaryIdx || !builtVariants[vIdx].hasVisibleInk) continue;
          const alt = builtVariants[vIdx];
          glyphsList.push(
            new opentype.Glyph({
              name: `${baseGlyphName}.alt${altCounter++}`,
              index: glyphIdx++,
              advanceWidth: alt.advanceWidth,
              path: alt.path
            })
          );
        }
      }

      const font = new opentype.Font({
        familyName: 'type-wand-bild',
        styleName: styleName,
        unitsPerEm: unitsPerEm,
        ascender: Math.ceil(maxAscender),
        descender: Math.floor(minDescender),
        glyphs: glyphsList
      });

      const arrayBuf = font.toArrayBuffer();
      const blob = new Blob([arrayBuf], { type: 'font/otf' });
      triggerDownload(blob, `type-wand-bild-${styleSlug}.otf`);
      showToast(`OTF exported (${instancesByChar.size} canvas glyphs · ${styleName})`);
    } catch (err) {
      console.error(err);
      showToast('OTF export failed');
    }
  }

  // =========================================================================
  // 10. UI SYNC & TOGGLE STATE HELPERS
  // =========================================================================
  function updateToggleButtonsUI() {
    const isHoriz = state.foldDirection === 'horizontal';

    const btnVert = document.getElementById('btnFoldDirVertical');
    const btnHoriz = document.getElementById('btnFoldDirHorizontal');
    if (btnVert) btnVert.classList.toggle('is-active', !isHoriz);
    if (btnHoriz) btnHoriz.classList.toggle('is-active', isHoriz);

    const setToggle = (btnId, lblId, active) => {
      const btn = document.getElementById(btnId);
      const lbl = document.getElementById(lblId);
      if (btn) btn.classList.toggle('is-active', active);
      if (lbl) lbl.textContent = active ? 'ON' : 'OFF';
    };
    setToggle('btnToggleFolds', 'lblToggleFolds', state.showFolds);
    setToggle('btnToggleLock', 'lblToggleLock', state.lockView);
    setToggle('btnToggleFitCanvas', 'lblToggleFitCanvas', state.fitCanvas);
    setToggle('btnToggleExportFolds', 'lblToggleExportFolds', state.includeFoldsInExport);

    const isCustomPage = state.canvasSizeMode === 'custom';
    const btnAuto = document.getElementById('btnCanvasSizeAuto');
    const btnCust = document.getElementById('btnCanvasSizeCustom');
    const customBox = document.getElementById('customCanvasSizeBox');
    if (btnAuto) btnAuto.classList.toggle('is-active', !isCustomPage);
    if (btnCust) btnCust.classList.toggle('is-active', isCustomPage);
    if (customBox) customBox.classList.toggle('hidden', !isCustomPage);

    const btnLink = document.getElementById('btnLinkMargins');
    if (btnLink) {
      btnLink.classList.toggle('is-active', state.linkMargins);
      btnLink.textContent = state.linkMargins ? 'LINKED: ON' : 'LINKED: OFF';
    }

    const btnPlay = document.getElementById('btnTlPlay');
    if (btnPlay) btnPlay.textContent = state.timeline.playing ? '❚❚ PAUSE' : '▶ PLAY';

    const btnLoop = document.getElementById('btnTlLoop');
    if (btnLoop) {
      btnLoop.classList.toggle('is-active', state.timeline.loop);
      btnLoop.textContent = state.timeline.loop ? 'LOOP: ON' : 'LOOP: OFF';
    }

    const btnEase = document.getElementById('btnTlEasing');
    if (btnEase) {
      btnEase.classList.toggle('is-active', state.timeline.easing === 'easeInOut');
      btnEase.textContent = state.timeline.easing === 'easeInOut' ? 'EASE' : 'LINEAR';
    }

    const lblPlanTitle = document.getElementById('lblPlanTitle');
    const lblPlanHint = document.getElementById('lblPlanHint');
    const lblColCount = document.getElementById('lblColCount');
    const unitColCount = document.getElementById('unitColCount');
    const lblStretchCross = document.getElementById('lblStretchCross');
    const lblStageHint = document.getElementById('lblStageHint');

    if (!isHoriz) {
      if (lblPlanTitle) lblPlanTitle.textContent = 'Zenithal Plan · A B C';
      if (lblPlanHint) lblPlanHint.textContent = 'Drag Horiz.';
      if (lblColCount) lblColCount.textContent = 'Column Frequency';
      if (unitColCount) unitColCount.textContent = 'col';
      if (lblStretchCross) lblStretchCross.textContent = 'Vertical Stretch';
      if (lblStageHint) lblStageHint.textContent = 'MOVE POINTER HORIZONTALLY · CLICK TO LOCK';
      zenithContainer.classList.remove('cursor-ns-resize');
      zenithContainer.classList.add('cursor-ew-resize');
      canvasViewport.classList.remove('cursor-ns-resize');
      canvasViewport.classList.add('cursor-ew-resize');
    } else {
      if (lblPlanTitle) lblPlanTitle.textContent = 'Lateral Section · A B C';
      if (lblPlanHint) lblPlanHint.textContent = 'Drag Vert.';
      if (lblColCount) lblColCount.textContent = 'Band Frequency';
      if (unitColCount) unitColCount.textContent = 'row';
      if (lblStretchCross) lblStretchCross.textContent = 'Horizontal Stretch';
      if (lblStageHint) lblStageHint.textContent = 'MOVE POINTER VERTICALLY · CLICK TO LOCK';
      zenithContainer.classList.remove('cursor-ew-resize');
      zenithContainer.classList.add('cursor-ns-resize');
      canvasViewport.classList.remove('cursor-ew-resize');
      canvasViewport.classList.add('cursor-ns-resize');
    }
  }

  function syncInputsFromState() {
    const unitPersp = document.getElementById('unitPerspective').value;
    document.getElementById('rngPerspective').value = (state.targetScrollNorm * 100).toFixed(1);
    const numPersp = document.getElementById('numPerspective');
    if (unitPersp === 'deg') numPersp.value = (state.targetScrollNorm * MAX_PERSPECTIVE_DEG).toFixed(1);
    else if (unitPersp === 'pct') numPersp.value = (state.targetScrollNorm * 100).toFixed(1);
    else if (unitPersp === 'mm') numPersp.value = (state.targetScrollNorm * 150).toFixed(1);
    else numPersp.value = Math.round(state.targetScrollNorm * 560);

    const unitUnfold = document.getElementById('unitUnfold').value;
    document.getElementById('rngUnfold').value = (state.unfoldRatio * 100).toFixed(1);
    const numUnfold = document.getElementById('numUnfold');
    if (unitUnfold === 'pct') numUnfold.value = Math.round(state.unfoldRatio * 100);
    else if (unitUnfold === 'deg') numUnfold.value = Math.round((1 - state.unfoldRatio) * 90);
    else numUnfold.value = state.unfoldRatio.toFixed(2);

    document.getElementById('rngColCount').value = state.colCount;
    document.getElementById('numColCount').value = state.colCount;

    const unitRatio = document.getElementById('unitRatio').value;
    document.getElementById('rngRatio').value = state.ratio;
    document.getElementById('numRatio').value = unitRatio === 'pct'
      ? Math.round(state.ratio * 100)
      : state.ratio.toFixed(3);

    document.getElementById('rngCycleK').value = state.cycleK;
    document.getElementById('numCycleK').value = state.cycleK;
    document.getElementById('selCyclePattern').value = state.cyclePattern;

    const unitStretchY = document.getElementById('unitStretchY').value;
    document.getElementById('rngStretchY').value = Math.round(state.stretchY * 100);
    document.getElementById('numStretchY').value = unitStretchY === 'mult'
      ? state.stretchY.toFixed(2)
      : Math.round(state.stretchY * 100);

    document.getElementById('txtInput').value = state.text;
    document.getElementById('selFontFamily').value = state.fontFamily;
    document.getElementById('selOrientation').value = state.orientation;

    const unitFont = document.getElementById('unitFontSize').value;
    document.getElementById('numFontSize').value = Number(fromPx(state.fontSizePx, unitFont).toFixed(unitFont === 'px' ? 0 : 2));

    const [minWeight, maxWeight] = getFontWeightRange();
    ['rngFontWeight', 'numFontWeight'].forEach((id) => {
      const el = document.getElementById(id);
      el.min = minWeight;
      el.max = maxWeight;
    });
    document.getElementById('rngFontWeight').value = state.fontWeight;
    document.getElementById('numFontWeight').value = state.fontWeight;

    const unitTrack = document.getElementById('unitTracking').value;
    document.getElementById('rngTracking').value = state.trackingPx;
    document.getElementById('numTracking').value = unitTrack === 'pct'
      ? ((state.trackingPx / Math.max(1, state.fontSizePx)) * 100).toFixed(1)
      : Number(fromPx(state.trackingPx, unitTrack).toFixed(unitTrack === 'px' ? 1 : 2));

    const unitLead = document.getElementById('unitLeading').value;
    document.getElementById('rngLeading').value = state.leadingMult;
    if (unitLead === 'mult') document.getElementById('numLeading').value = state.leadingMult.toFixed(2);
    else if (unitLead === 'pct') document.getElementById('numLeading').value = Math.round(state.leadingMult * 100);
    else document.getElementById('numLeading').value = Number(fromPx(state.leadingMult * state.fontSizePx, unitLead).toFixed(1));

    const unitOx = document.getElementById('unitOffsetX').value;
    document.getElementById('rngOffsetX').value = state.offsetXPx;
    document.getElementById('numOffsetX').value = Number(fromPx(state.offsetXPx, unitOx).toFixed(unitOx === 'px' ? 0 : 2));

    const unitOy = document.getElementById('unitOffsetY').value;
    document.getElementById('rngOffsetY').value = state.offsetYPx;
    document.getElementById('numOffsetY').value = Number(fromPx(state.offsetYPx, unitOy).toFixed(unitOy === 'px' ? 0 : 2));

    document.getElementById('colInk').value = state.inkColor;
    document.getElementById('colPaper').value = state.paperColor;

    const elCanvasW = document.getElementById('numCanvasWidthMm');
    const elCanvasH = document.getElementById('numCanvasHeightMm');
    if (elCanvasW) elCanvasW.value = Number(state.canvasWidthMm.toFixed(1));
    if (elCanvasH) elCanvasH.value = Number(state.canvasHeightMm.toFixed(1));

    const syncMarginField = (numId, unitId, pxVal) => {
      const u = document.getElementById(unitId).value;
      document.getElementById(numId).value = Number(fromPx(pxVal, u).toFixed(u === 'px' ? 0 : 2));
    };
    syncMarginField('numMarginLeft', 'unitMarginLeft', state.marginLeftPx);
    syncMarginField('numMarginRight', 'unitMarginRight', state.marginRightPx);
    syncMarginField('numMarginTop', 'unitMarginTop', state.marginTopPx);
    syncMarginField('numMarginBottom', 'unitMarginBottom', state.marginBottomPx);

    document.getElementById('numTlDuration').value = state.timeline.durationSec;

    updateToggleButtonsUI();
  }

  // Bind Collapsible Sections with Arrow (↘ <-> ↗)
  document.querySelectorAll('.collapsible-header').forEach((header) => {
    header.addEventListener('click', (e) => {
      if (e.target.closest('button, label, input, select')) return;
      const section = header.closest('.collapsible-section');
      if (!section) return;
      const body = section.querySelector('.collapsible-body');
      const arrow = section.querySelector('.collapsible-arrow');
      if (!body) return;

      const isNowHidden = body.classList.toggle('hidden');
      section.classList.toggle('is-open', !isNowHidden);
      if (arrow) {
        arrow.textContent = isNowHidden ? '↘' : '↗';
      }
      requestAnimationFrame(updateLeftExternalScrollbar);
    });
  });

  // External Scrollbar Sync & Drag Interaction for Left Column
  const inspectorScrollEl = document.getElementById('inspectorScroll');
  const leftExtScrollbar = document.getElementById('leftExternalScrollbar');
  const leftExtThumb = document.getElementById('leftExternalScrollbarThumb');

  function updateLeftExternalScrollbar() {
    if (!inspectorScrollEl || !leftExtScrollbar || !leftExtThumb) return;

    const scrollH = inspectorScrollEl.scrollHeight;
    const clientH = inspectorScrollEl.clientHeight;
    const maxScroll = scrollH - clientH;

    leftExtScrollbar.style.top = `${inspectorScrollEl.offsetTop}px`;
    leftExtScrollbar.style.height = `${clientH}px`;

    if (maxScroll <= 1 || clientH <= 0) {
      leftExtScrollbar.classList.add('hidden');
      return;
    }

    leftExtScrollbar.classList.remove('hidden');
    const trackH = Math.max(1, leftExtScrollbar.clientHeight);
    const thumbH = Math.max(20, Math.round((clientH / scrollH) * trackH));
    const maxThumbTop = Math.max(0, trackH - thumbH);
    const thumbTop = Math.round((inspectorScrollEl.scrollTop / maxScroll) * maxThumbTop);

    leftExtThumb.style.height = `${thumbH}px`;
    leftExtThumb.style.transform = `translateY(${thumbTop}px)`;
  }

  if (inspectorScrollEl && leftExtScrollbar && leftExtThumb) {
    inspectorScrollEl.addEventListener('scroll', updateLeftExternalScrollbar, { passive: true });

    let sbDragging = false;
    let sbDragStartY = 0;
    let sbStartScrollTop = 0;

    leftExtThumb.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      sbDragging = true;
      sbDragStartY = e.clientY;
      sbStartScrollTop = inspectorScrollEl.scrollTop;
      leftExtThumb.setPointerCapture(e.pointerId);
    });

    leftExtThumb.addEventListener('pointermove', (e) => {
      if (!sbDragging) return;
      const trackH = leftExtScrollbar.clientHeight;
      const clientH = inspectorScrollEl.clientHeight;
      const scrollH = inspectorScrollEl.scrollHeight;
      const thumbH = leftExtThumb.offsetHeight;
      const maxThumbTop = Math.max(1, trackH - thumbH);
      const maxScroll = Math.max(0, scrollH - clientH);
      const deltaY = e.clientY - sbDragStartY;
      inspectorScrollEl.scrollTop = sbStartScrollTop + (deltaY / maxThumbTop) * maxScroll;
    });

    const endSbDrag = (e) => {
      if (!sbDragging) return;
      sbDragging = false;
      try { leftExtThumb.releasePointerCapture(e.pointerId); } catch (_) {}
    };
    leftExtThumb.addEventListener('pointerup', endSbDrag);
    leftExtThumb.addEventListener('pointercancel', endSbDrag);

    leftExtScrollbar.addEventListener('pointerdown', (e) => {
      if (e.target === leftExtThumb) return;
      const rect = leftExtScrollbar.getBoundingClientRect();
      const trackH = leftExtScrollbar.clientHeight;
      const clientH = inspectorScrollEl.clientHeight;
      const scrollH = inspectorScrollEl.scrollHeight;
      const thumbH = leftExtThumb.offsetHeight;
      const clickY = e.clientY - rect.top - 4 - thumbH * 0.5;
      const maxThumbTop = Math.max(1, trackH - thumbH);
      const ratio = Math.max(0, Math.min(1, clickY / maxThumbTop));
      inspectorScrollEl.scrollTop = ratio * Math.max(0, scrollH - clientH);
    });
  }

  // =========================================================================
  // 11. CONTROL EVENT LISTENERS & INTERACTIVE BINDINGS
  // =========================================================================
  function bindRangeAndNumber(rangeId, numId, onValueChange) {
    const rng = document.getElementById(rangeId);
    const num = document.getElementById(numId);
    if (rng) {
      rng.addEventListener('input', () => {
        const v = parseFloat(rng.value);
        if (!Number.isNaN(v)) onValueChange(v, 'range');
      });
    }
    if (num) {
      num.addEventListener('input', () => {
        const v = parseFloat(num.value);
        if (!Number.isNaN(v)) onValueChange(v, 'number');
      });
      num.addEventListener('change', () => {
        syncInputsFromState();
      });
    }
  }

  // Fold Direction Buttons
  const btnFoldVert = document.getElementById('btnFoldDirVertical');
  const btnFoldHoriz = document.getElementById('btnFoldDirHorizontal');
  if (btnFoldVert) {
    btnFoldVert.addEventListener('click', () => {
      state.foldDirection = 'vertical';
      syncInputsFromState();
      renderFrame();
    });
  }
  if (btnFoldHoriz) {
    btnFoldHoriz.addEventListener('click', () => {
      state.foldDirection = 'horizontal';
      syncInputsFromState();
      renderFrame();
    });
  }

  // Perspective Slider & Numeric Input
  bindRangeAndNumber('rngPerspective', 'numPerspective', (val, src) => {
    let norm = 0;
    if (src === 'range') {
      norm = val / 100;
    } else {
      const unit = document.getElementById('unitPerspective').value;
      if (unit === 'deg') norm = val / MAX_PERSPECTIVE_DEG;
      else if (unit === 'pct') norm = val / 100;
      else if (unit === 'mm') norm = val / 150;
      else norm = val / 560;
    }
    state.targetScrollNorm = Math.max(-1, Math.min(1, norm));
    if (state.lockView) state.currentScrollNorm = state.targetScrollNorm;
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('unitPerspective').addEventListener('change', syncInputsFromState);

  // Accordion Unfold Slider & Numeric Input
  bindRangeAndNumber('rngUnfold', 'numUnfold', (val, src) => {
    let u = 0;
    if (src === 'range') {
      u = val / 100;
    } else {
      const unit = document.getElementById('unitUnfold').value;
      if (unit === 'pct') u = val / 100;
      else if (unit === 'deg') u = 1 - val / 90;
      else u = val;
    }
    state.unfoldRatio = Math.max(0, Math.min(1, u));
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('unitUnfold').addEventListener('change', syncInputsFromState);

  // View & Fold Toggles
  document.getElementById('btnToggleFolds').addEventListener('click', () => {
    state.showFolds = !state.showFolds;
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('btnToggleLock').addEventListener('click', () => {
    state.lockView = !state.lockView;
    syncInputsFromState();
    showToast(state.lockView ? 'View locked' : 'View unlocked');
  });
  document.getElementById('btnToggleFitCanvas').addEventListener('click', () => {
    state.fitCanvas = !state.fitCanvas;
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('btnToggleExportFolds').addEventListener('click', () => {
    state.includeFoldsInExport = !state.includeFoldsInExport;
    syncInputsFromState();
  });

  // Grid Control Presets & Inputs
  document.getElementById('btnRatio1to1').addEventListener('click', () => {
    state.ratio = 1.0;
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('btnRatioGolden').addEventListener('click', () => {
    state.ratio = 1.618;
    syncInputsFromState();
    renderFrame();
  });

  bindRangeAndNumber('rngColCount', 'numColCount', (val) => {
    state.colCount = Math.max(2, Math.min(64, Math.round(val)));
    syncInputsFromState();
    renderFrame();
  });

  bindRangeAndNumber('rngRatio', 'numRatio', (val, src) => {
    const unit = document.getElementById('unitRatio').value;
    const raw = src === 'number' && unit === 'pct' ? val / 100 : val;
    state.ratio = Math.max(1.0, Math.min(3.0, raw));
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('unitRatio').addEventListener('change', syncInputsFromState);

  bindRangeAndNumber('rngCycleK', 'numCycleK', (val) => {
    state.cycleK = Math.max(1, Math.min(24, Math.round(val)));
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('selCyclePattern').addEventListener('change', (e) => {
    state.cyclePattern = e.target.value;
    renderFrame();
  });

  bindRangeAndNumber('rngStretchY', 'numStretchY', (val, src) => {
    const unit = document.getElementById('unitStretchY').value;
    const mult = src === 'number' && unit === 'mult' ? val : val / 100;
    state.stretchY = Math.max(0.2, Math.min(4.0, mult));
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('unitStretchY').addEventListener('change', syncInputsFromState);

  // Typography Controls & Custom Font Upload
  document.getElementById('fontFileInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const fontName = `CustomFont_${Date.now()}`;
      const face = new FontFace(fontName, buf);
      await face.load();
      document.fonts.add(face);
      state.customFontName = fontName;

      let cleanOriginalName = file.name.replace(/\.[^/.]+$/, '');
      if (typeof opentype !== 'undefined') {
        try {
          const otFont = opentype.parse(buf);
          state.customOpenTypeFont = otFont;
          const otFamily = otFont.names && otFont.names.fontFamily && otFont.names.fontFamily.en;
          const otSub = otFont.names && otFont.names.fontSubfamily && otFont.names.fontSubfamily.en;
          if (otFamily) {
            cleanOriginalName = otSub && otSub.toLowerCase() !== 'regular'
              ? `${otFamily} ${otSub}`
              : otFamily;
          }
        } catch (_) {
          state.customOpenTypeFont = null;
        }
      }

      state.originalFontName = cleanOriginalName;
      syncInputsFromState();
      const badge = document.getElementById('fontLoadedBadge');
      if (badge) badge.textContent = cleanOriginalName;
      showToast(`Loaded ${cleanOriginalName}`);
      renderFrame();
    } catch (err) {
      console.error(err);
      showToast('Unable to load font file');
    }
  });

  document.getElementById('txtInput').addEventListener('input', (e) => {
    state.text = e.target.value;
    renderFrame();
  });

  document.getElementById('selFontFamily').addEventListener('change', (e) => {
    state.fontFamily = e.target.value;
    state.customFontName = null;
    state.customOpenTypeFont = null;
    const labelText = e.target.options[e.target.selectedIndex].text;
    state.originalFontName = labelText;
    const badge = document.getElementById('fontLoadedBadge');
    if (badge) badge.textContent = labelText;
    state.fontWeight = clampFontWeight(state.fontWeight);
    syncInputsFromState();
    renderFrame();
    loadActiveFont();
  });

  document.getElementById('selOrientation').addEventListener('change', (e) => {
    state.orientation = e.target.value;
    renderFrame();
  });

  const numFontSizeEl = document.getElementById('numFontSize');
  numFontSizeEl.addEventListener('input', () => {
    const val = parseFloat(numFontSizeEl.value);
    if (!Number.isNaN(val) && val > 0) {
      const unit = document.getElementById('unitFontSize').value;
      state.fontSizePx = Math.max(1, toPx(val, unit));
      renderFrame();
    }
  });
  document.getElementById('unitFontSize').addEventListener('change', syncInputsFromState);

  bindRangeAndNumber('rngFontWeight', 'numFontWeight', (val, src) => {
    // Mentre si digita, ignora i valori ancora incompleti
    if (src === 'number' && val < getFontWeightRange()[0]) return;
    state.fontWeight = clampFontWeight(Math.round(val / 50) * 50);
    syncInputsFromState();
    renderFrame();
  });

  bindRangeAndNumber('rngTracking', 'numTracking', (val, src) => {
    const unit = document.getElementById('unitTracking').value;
    if (src === 'range') {
      state.trackingPx = val;
    } else if (unit === 'pct') {
      state.trackingPx = (val / 100) * state.fontSizePx;
    } else {
      state.trackingPx = toPx(val, unit);
    }
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('unitTracking').addEventListener('change', syncInputsFromState);

  bindRangeAndNumber('rngLeading', 'numLeading', (val, src) => {
    const unit = document.getElementById('unitLeading').value;
    if (src === 'range' || unit === 'mult') {
      state.leadingMult = Math.max(0.2, Math.min(4.0, val));
    } else if (unit === 'pct') {
      state.leadingMult = Math.max(0.2, Math.min(4.0, val / 100));
    } else {
      state.leadingMult = Math.max(0.2, toPx(val, unit) / Math.max(1, state.fontSizePx));
    }
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('unitLeading').addEventListener('change', syncInputsFromState);

  bindRangeAndNumber('rngOffsetX', 'numOffsetX', (val, src) => {
    const unit = document.getElementById('unitOffsetX').value;
    state.offsetXPx = src === 'range' ? val : toPx(val, unit);
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('unitOffsetX').addEventListener('change', syncInputsFromState);

  bindRangeAndNumber('rngOffsetY', 'numOffsetY', (val, src) => {
    const unit = document.getElementById('unitOffsetY').value;
    state.offsetYPx = src === 'range' ? val : toPx(val, unit);
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('unitOffsetY').addEventListener('change', syncInputsFromState);

  document.getElementById('colInk').addEventListener('input', (e) => {
    state.inkColor = e.target.value;
    renderFrame();
  });
  document.getElementById('colPaper').addEventListener('input', (e) => {
    state.paperColor = e.target.value;
    renderFrame();
  });
  document.getElementById('btnSwapColors').addEventListener('click', () => {
    const tmp = state.inkColor;
    state.inkColor = state.paperColor;
    state.paperColor = tmp;
    syncInputsFromState();
    renderFrame();
  });

  // Canvas & Layout Settings
  document.getElementById('btnCanvasSizeAuto').addEventListener('click', () => {
    state.canvasSizeMode = 'auto';
    syncInputsFromState();
    renderFrame();
  });
  document.getElementById('btnCanvasSizeCustom').addEventListener('click', () => {
    state.canvasSizeMode = 'custom';
    syncInputsFromState();
    renderFrame();
  });

  document.getElementById('numCanvasWidthMm').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (!Number.isNaN(v) && v >= 5) {
      state.canvasWidthMm = v;
      renderFrame();
    }
  });
  document.getElementById('numCanvasHeightMm').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (!Number.isNaN(v) && v >= 5) {
      state.canvasHeightMm = v;
      renderFrame();
    }
  });

  document.querySelectorAll('.page-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.canvasWidthMm = parseFloat(btn.getAttribute('data-page-w')) || 210;
      state.canvasHeightMm = parseFloat(btn.getAttribute('data-page-h')) || 297;
      state.canvasSizeMode = 'custom';
      syncInputsFromState();
      renderFrame();
    });
  });

  document.getElementById('btnSwapPageDims').addEventListener('click', () => {
    const tmp = state.canvasWidthMm;
    state.canvasWidthMm = state.canvasHeightMm;
    state.canvasHeightMm = tmp;
    syncInputsFromState();
    renderFrame();
  });

  document.getElementById('btnLinkMargins').addEventListener('click', () => {
    state.linkMargins = !state.linkMargins;
    syncInputsFromState();
  });

  function bindMarginControl(numId, unitId, stateKey) {
    const numEl = document.getElementById(numId);
    const unitEl = document.getElementById(unitId);
    if (numEl) {
      numEl.addEventListener('input', () => {
        const val = parseFloat(numEl.value);
        if (Number.isNaN(val)) return;
        const px = Math.max(0, toPx(val, unitEl.value));
        if (state.linkMargins) {
          state.marginLeftPx = px;
          state.marginRightPx = px;
          state.marginTopPx = px;
          state.marginBottomPx = px;
          syncInputsFromState();
        } else {
          state[stateKey] = px;
        }
        renderFrame();
      });
    }
    if (unitEl) {
      unitEl.addEventListener('change', syncInputsFromState);
    }
  }
  bindMarginControl('numMarginLeft', 'unitMarginLeft', 'marginLeftPx');
  bindMarginControl('numMarginRight', 'unitMarginRight', 'marginRightPx');
  bindMarginControl('numMarginTop', 'unitMarginTop', 'marginTopPx');
  bindMarginControl('numMarginBottom', 'unitMarginBottom', 'marginBottomPx');

  // Export Buttons (PNG · SVG · MP4 · OTF)
  document.getElementById('btnExportPng').addEventListener('click', exportPNG);
  document.getElementById('btnExportSvg').addEventListener('click', exportSVG);
  document.getElementById('btnExportMp4').addEventListener('click', exportMP4);
  document.getElementById('btnExportOtf').addEventListener('click', exportOTF);

  // Reset Button (Top-Left on Canvas Background)
  document.getElementById('btnResetAll').addEventListener('click', (e) => {
    e.stopPropagation();
    state = JSON.parse(JSON.stringify(DEFAULT_STATE));
    const badge = document.getElementById('fontLoadedBadge');
    if (badge) badge.textContent = DEFAULT_STATE.originalFontName;
    syncInputsFromState();
    renderTimelineUI();
    renderFrame();
    showToast('Reset to defaults');
  });

  // =========================================================================
  // 12. ZENITHAL PLAN & STAGE POINTER INTERACTIONS
  // =========================================================================
  document.querySelectorAll('.station-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const st = parseFloat(btn.getAttribute('data-station'));
      if (!Number.isNaN(st)) {
        state.targetScrollNorm = Math.max(-1, Math.min(1, st));
        if (state.lockView) state.currentScrollNorm = state.targetScrollNorm;
        syncInputsFromState();
        renderFrame();
      }
    });
  });

  if (zenithContainer) {
    let zenithDragging = false;
    const updateFromZenithPointer = (e) => {
      const rect = zenithContainer.getBoundingClientRect();
      const norm = state.foldDirection === 'horizontal'
        ? ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1
        : ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const clamped = Math.max(-1, Math.min(1, norm));
      state.targetScrollNorm = clamped;
      state.currentScrollNorm = clamped;
      syncInputsFromState();
      renderFrame();
    };

    zenithContainer.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.station-btn')) return;
      zenithDragging = true;
      zenithContainer.setPointerCapture(e.pointerId);
      updateFromZenithPointer(e);
    });
    zenithContainer.addEventListener('pointermove', (e) => {
      if (!zenithDragging) return;
      updateFromZenithPointer(e);
    });
    const stopZenithDrag = (e) => {
      if (!zenithDragging) return;
      zenithDragging = false;
      try { zenithContainer.releasePointerCapture(e.pointerId); } catch (_) {}
    };
    zenithContainer.addEventListener('pointerup', stopZenithDrag);
    zenithContainer.addEventListener('pointercancel', stopZenithDrag);
  }

  if (canvasViewport) {
    canvasViewport.addEventListener('pointermove', (e) => {
      if (state.lockView || state.timeline.playing) return;
      const rect = canvasViewport.getBoundingClientRect();
      const norm = state.foldDirection === 'horizontal'
        ? ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1
        : ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      state.targetScrollNorm = Math.max(-1, Math.min(1, norm));
      syncInputsFromState();
    });

    canvasViewport.addEventListener('click', (e) => {
      if (e.target.closest('#btnResetAll') || e.target.closest('#toastBanner')) return;
      state.lockView = !state.lockView;
      syncInputsFromState();
      showToast(state.lockView ? 'View locked' : 'View unlocked');
    });
  }

  // =========================================================================
  // 13. TIMELINE TRANSPORT & SCRUBBER INTERACTIONS
  // =========================================================================
  document.getElementById('btnTlPlay').addEventListener('click', () => {
    state.timeline.playing = !state.timeline.playing;
    updateToggleButtonsUI();
  });

  document.getElementById('btnTlStop').addEventListener('click', () => {
    state.timeline.playing = false;
    state.timeline.playheadT = 0;
    if (state.timeline.keyframes.length > 0) {
      const vals = evaluateTimelineAt(0);
      state.targetScrollNorm = vals.perspective;
      state.currentScrollNorm = vals.perspective;
      state.unfoldRatio = vals.unfold;
      syncInputsFromState();
    }
    updateToggleButtonsUI();
    renderTimelineUI();
    renderFrame();
  });

  document.getElementById('btnTlLoop').addEventListener('click', () => {
    state.timeline.loop = !state.timeline.loop;
    updateToggleButtonsUI();
  });

  document.getElementById('btnTlEasing').addEventListener('click', () => {
    state.timeline.easing = state.timeline.easing === 'easeInOut' ? 'linear' : 'easeInOut';
    updateToggleButtonsUI();
  });

  document.getElementById('numTlDuration').addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    state.timeline.durationSec = Math.max(0.5, Math.min(60, Number.isNaN(v) ? 4 : v));
    e.target.value = state.timeline.durationSec;
    if (state.timeline.playheadT > state.timeline.durationSec) {
      state.timeline.playheadT = state.timeline.durationSec;
    }
    renderTimelineUI();
  });

  document.getElementById('btnAddKfBoth').addEventListener('click', () => {
    addKeyframe('perspective', state.timeline.playheadT, state.targetScrollNorm);
    addKeyframe('unfold', state.timeline.playheadT, state.unfoldRatio);
    showToast('Keyframe added');
  });

  document.getElementById('btnDelKf').addEventListener('click', () => {
    const selId = state.timeline.selectedKfId;
    if (selId) {
      state.timeline.keyframes = state.timeline.keyframes.filter((k) => k.id !== selId);
      state.timeline.selectedKfId = null;
      renderTimelineUI();
      showToast('Keyframe deleted');
    }
  });

  document.getElementById('btnClearKf').addEventListener('click', () => {
    state.timeline.keyframes = [];
    state.timeline.selectedKfId = null;
    renderTimelineUI();
    showToast('Timeline cleared');
  });

  const timelineTrackBox = document.getElementById('timelineTrackBox');
  if (timelineTrackBox) {
    let tlScrubbing = false;
    const scrubToClientX = (clientX) => {
      const refLayer = document.getElementById('kfLayerPerspective') || timelineTrackBox;
      const rect = refLayer.getBoundingClientRect();
      const norm = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const dur = Math.max(0.5, state.timeline.durationSec);
      state.timeline.playheadT = norm * dur;
      if (state.timeline.keyframes.length > 0) {
        const vals = evaluateTimelineAt(state.timeline.playheadT);
        state.targetScrollNorm = vals.perspective;
        state.currentScrollNorm = vals.perspective;
        state.unfoldRatio = vals.unfold;
        syncInputsFromState();
      }
      renderTimelineUI();
      renderFrame();
    };

    timelineTrackBox.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.kf-diamond')) return;
      tlScrubbing = true;
      timelineTrackBox.setPointerCapture(e.pointerId);
      scrubToClientX(e.clientX);
    });
    timelineTrackBox.addEventListener('pointermove', (e) => {
      if (!tlScrubbing) return;
      scrubToClientX(e.clientX);
    });
    const stopScrub = (e) => {
      if (!tlScrubbing) return;
      tlScrubbing = false;
      try { timelineTrackBox.releasePointerCapture(e.pointerId); } catch (_) {}
    };
    timelineTrackBox.addEventListener('pointerup', stopScrub);
    timelineTrackBox.addEventListener('pointercancel', stopScrub);
  }

  // =========================================================================
  // 14. CUSTOM TYPOGRAPHIC POINTER (AREAL 20PT MEDIUM + 2PT OUTLINE)
  // =========================================================================
  const customCursor = document.createElement('div');
  customCursor.id = 'customGlyphCursor';
  customCursor.innerHTML = '<span class="cursor-outline">←</span><span class="cursor-fill">←</span>';
  document.body.appendChild(customCursor);

  const cursorOutlineEl = customCursor.querySelector('.cursor-outline');
  const cursorFillEl = customCursor.querySelector('.cursor-fill');

  function setCursorGlyph(glyph, angleDeg) {
    if (cursorOutlineEl.textContent !== glyph) {
      cursorOutlineEl.textContent = glyph;
      cursorFillEl.textContent = glyph;
    }
    customCursor.dataset.angle = String(angleDeg);
  }

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse') {
      customCursor.style.display = 'none';
      return;
    }
    customCursor.style.display = 'block';

    const overStage = e.target.closest('#canvasViewport') || e.target.closest('#zenithContainer');
    let angle = 45;
    if (overStage) {
      const rect = overStage.getBoundingClientRect();
      if (state.foldDirection === 'horizontal') {
        const midY = rect.top + rect.height * 0.5;
        angle = e.clientY >= midY ? -90 : 90;
      } else {
        const midX = rect.left + rect.width * 0.5;
        angle = e.clientX >= midX ? 180 : 0;
      }
    }
    setCursorGlyph('←', angle);
    customCursor.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-20%, -50%) rotate(${angle}deg)`;
  }, { passive: true });

  document.addEventListener('pointerleave', () => {
    customCursor.style.display = 'none';
  });

  // =========================================================================
  // 15. ANIMATION LOOP & INITIALIZATION
  // =========================================================================
  let lastFrameTime = performance.now();

  function animationLoop(now) {
    const dt = Math.min(0.1, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    let needsRender = false;

    if (state.timeline.playing) {
      const dur = Math.max(0.5, state.timeline.durationSec);
      state.timeline.playheadT += dt;
      if (state.timeline.playheadT >= dur) {
        if (state.timeline.loop) {
          state.timeline.playheadT %= dur;
        } else {
          state.timeline.playheadT = dur;
          state.timeline.playing = false;
          updateToggleButtonsUI();
        }
      }

      if (state.timeline.keyframes.length > 0) {
        const vals = evaluateTimelineAt(state.timeline.playheadT);
        state.targetScrollNorm = vals.perspective;
        state.currentScrollNorm = vals.perspective;
        state.unfoldRatio = vals.unfold;
      } else {
        const osc = -Math.cos((state.timeline.playheadT / dur) * Math.PI * 2);
        state.targetScrollNorm = osc;
        state.currentScrollNorm = osc;
      }
      syncInputsFromState();
      renderTimelineUI();
      needsRender = true;
    } else {
      const diff = state.targetScrollNorm - state.currentScrollNorm;
      if (Math.abs(diff) > 1e-4) {
        const lerp = 1 - Math.exp(-16 * dt);
        state.currentScrollNorm += diff * lerp;
        if (Math.abs(state.targetScrollNorm - state.currentScrollNorm) <= 1e-4) {
          state.currentScrollNorm = state.targetScrollNorm;
        }
        needsRender = true;
      }
    }

    if (needsRender) {
      renderFrame();
    }

    requestAnimationFrame(animationLoop);
  }

  function initApp() {
    syncInputsFromState();
    renderTimelineUI();
    updateLeftExternalScrollbar();
    renderFrame();
    loadActiveFont();
    lastFrameTime = performance.now();
    requestAnimationFrame(animationLoop);
  }

  window.addEventListener('resize', () => {
    updateLeftExternalScrollbar();
    renderTimelineTicks();
    renderFrame();
  });

  if (document.readyState === 'complete') {
    initApp();
  } else {
    window.addEventListener('load', initApp);
  }
})();
