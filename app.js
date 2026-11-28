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
        fontFamily: 'Inter',
        customFontName: null,
        customFontDataUrl: null,
        customOpenTypeFont: null,
        orientation: 'horizontal',
        fontSizePx: 128,
        fontWeight: 800,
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
      const badgeStation = document.getElementById('badgeStation');
      const badgeCanvasPx = document.getElementById('badgeCanvasPx');
      const badgeCanvasMm = document.getElementById('badgeCanvasMm');
      const badgeZoomScale = document.getElementById('badgeZoomScale');
      const badgeArcInfo = document.getElementById('badgeArcInfo');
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
        }, 2500);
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

      function computeFoldedProjection(layout) {
        const isHorizFolds = state.foldDirection === 'horizontal';
        const isCustomPage = state.canvasSizeMode === 'custom';
        const profile = buildAccordionProfile(layout.foldArcSpan);
        const wallSpan = profile.wallSpan;

        const canvasWidth = isCustomPage
          ? Math.max(12, layout.totalArcWidth)
          : (isHorizFolds ? Math.max(12, layout.crossSpan) : Math.max(12, wallSpan));
        const canvasHeight = isCustomPage
          ? Math.max(12, layout.totalCanvasHeight)
          : (isHorizFolds ? Math.max(12, wallSpan) : Math.max(12, layout.crossSpan));

        if (state.unfoldRatio >= 0.9999) {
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

        const norm = Math.max(-1, Math.min(1, state.currentScrollNorm));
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

      function drawFoldGuidesOnCanvas(targetCtx, projection, outWidth, outHeight, lineWidthPx = 1) {
        if (!state.showFolds) return;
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
      // 9. EXPORT PIPELINE (PNG · SVG · MP4 · OTF)
      // =========================================================================
      function triggerDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }

      function exportPNG() {
        const layout = computeTypographyLayout();
        const projection = computeFoldedProjection(layout);
        const scale = 2;
        const expW = Math.max(1, Math.min(MAX_BUFFER_DIM, Math.round(projection.canvasWidth * scale)));
        const expH = Math.max(1, Math.min(MAX_BUFFER_DIM, Math.round(projection.canvasHeight * scale)));

        const expCanvas = document.createElement('canvas');
        expCanvas.width = expW;
        expCanvas.height = expH;
        const expCtx = expCanvas.getContext('2d', { alpha: false });

        const buf = renderTextBuffer(layout, scale);
        drawProjectedStrips(expCtx, projection, buf, expW, expH);
        if (state.includeFoldsInExport) {
          const prevShow = state.showFolds;
          state.showFolds = true;
          drawFoldGuidesOnCanvas(expCtx, projection, expW, expH, 2);
          state.showFolds = prevShow;
        }

        expCanvas.toBlob((blob) => {
          if (blob) {
            triggerDownload(blob, `type-wand-bild-${Date.now()}.png`);
            showToast('PNG exported');
          }
        }, 'image/png');
      }

      function escapeXml(str) {
        return String(str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function exportSVG() {
        const layout = computeTypographyLayout();
        const projection = computeFoldedProjection(layout);
        const w = Math.round(projection.canvasWidth);
        const h = Math.round(projection.canvasHeight);
        const isHoriz = projection.isHorizFolds;
        const originP = projection.foldOriginP || 0;
        const fontFam = escapeXml(state.customFontName || state.fontFamily);

        let glyphSvg = '';
        for (let i = 0; i < layout.glyphs.length; i++) {
          const g = layout.glyphs[i];
          const gx = (layout.textOriginX + g.x * (isHoriz ? state.stretchY : 1)).toFixed(2);
          const gy = (layout.textOriginY + g.y * (isHoriz ? 1 : state.stretchY)).toFixed(2);
          const rotAttr = g.rotateRad !== 0 ? ` transform="rotate(${(g.rotateRad * 180 / Math.PI).toFixed(1)} ${gx} ${gy})"` : '';
          glyphSvg += `<text x="${gx}" y="${gy}"${rotAttr}>${escapeXml(g.char)}</text>`;
        }

        // Il testo viene ripetuto in ogni striscia: Illustrator non legge <use href="...">
        const textGroup = `<g fill="${escapeXml(state.inkColor)}" font-family="${fontFam}, sans-serif" font-size="${layout.fontSize}" font-weight="${state.fontWeight}">${glyphSvg}</g>`;

        let defs = '<defs>';
        let uses = '';
        for (let i = 0; i < projection.strips.length; i++) {
          const st = projection.strips[i];
          const clipId = `stripClip_${i}`;
          if (!isHoriz) {
            const p0 = originP + st.p0;
            const pw = Math.max(0.1, st.p1 - st.p0);
            const s0 = originP + Math.min(st.s0, st.s1);
            const sw = Math.max(0.1, Math.abs(st.s1 - st.s0));
            const sx = pw / sw;
            const tx = p0 - s0 * sx;
            defs += `<clipPath id="${clipId}"><rect x="${p0.toFixed(2)}" y="0" width="${pw.toFixed(2)}" height="${h}" /></clipPath>`;
            uses += `<g clip-path="url(#${clipId})"><g transform="translate(${tx.toFixed(3)} 0) scale(${sx.toFixed(5)} 1)">${textGroup}</g></g>`;
          } else {
            const p0 = originP + st.p0;
            const ph = Math.max(0.1, st.p1 - st.p0);
            const s0 = originP + Math.min(st.s0, st.s1);
            const sh = Math.max(0.1, Math.abs(st.s1 - st.s0));
            const sy = ph / sh;
            const ty = p0 - s0 * sy;
            defs += `<clipPath id="${clipId}"><rect x="0" y="${p0.toFixed(2)}" width="${w}" height="${ph.toFixed(2)}" /></clipPath>`;
            uses += `<g clip-path="url(#${clipId})"><g transform="translate(0 ${ty.toFixed(3)}) scale(1 ${sy.toFixed(5)})">${textGroup}</g></g>`;
          }
        }
        defs += '</defs>';

        let foldSvg = '';
        if (state.includeFoldsInExport) {
          const foldPs = getVisibleFoldLines(projection);
          const originCross = projection.foldOriginCross || 0;
          const crossSpan = projection.foldCrossSpan || (isHoriz ? w : h);
          for (let i = 0; i < foldPs.length; i++) {
            const pos = (originP + foldPs[i]).toFixed(2);
            if (!isHoriz) {
              foldSvg += `<line x1="${pos}" y1="${originCross.toFixed(2)}" x2="${pos}" y2="${(originCross + crossSpan).toFixed(2)}" stroke="#000000" stroke-width="1" />`;
            } else {
              foldSvg += `<line x1="${originCross.toFixed(2)}" y1="${pos}" x2="${(originCross + crossSpan).toFixed(2)}" y2="${pos}" stroke="#000000" stroke-width="1" />`;
            }
          }
        }

        const svgContent = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  ${defs}
  <rect width="100%" height="100%" fill="${escapeXml(state.paperColor)}" />
  ${uses}
  ${foldSvg}
</svg>`;

        const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
        triggerDownload(blob, `type-wand-bild-${Date.now()}.svg`);
        showToast('SVG exported');
      }

      async function exportMP4() {
        const lbl = document.getElementById('lblExportMp4');
        if (typeof VideoEncoder === 'undefined' || typeof Mp4Muxer === 'undefined') {
          showToast('MP4 encoding not supported in this browser');
          return;
        }

        const prevPlaying = state.timeline.playing;
        const prevT = state.timeline.playheadT;
        const prevNorm = state.currentScrollNorm;
        const prevTarget = state.targetScrollNorm;
        const prevUnfold = state.unfoldRatio;
        state.timeline.playing = false;

        try {
          if (lbl) lbl.textContent = '...';
          const layout = computeTypographyLayout();
          const baseProj = computeFoldedProjection(layout);
          const aspect = baseProj.canvasWidth / Math.max(1, baseProj.canvasHeight);
          let encW = 1280;
          let encH = Math.round(encW / Math.max(0.2, aspect));
          if (encH > 1280) {
            encH = 1280;
            encW = Math.round(encH * aspect);
          }
          encW = Math.max(16, encW - (encW % 2));
          encH = Math.max(16, encH - (encH % 2));

          const muxer = new Mp4Muxer.Muxer({
            target: new Mp4Muxer.ArrayBufferTarget(),
            video: { codec: 'avc', width: encW, height: encH },
            fastStart: 'in-memory'
          });

          const encoder = new VideoEncoder({
            output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
            error: (e) => console.error(e)
          });

          encoder.configure({
            codec: 'avc1.420028',
            width: encW,
            height: encH,
            bitrate: 4_500_000,
            framerate: 30
          });

          const offCanvas = document.createElement('canvas');
          offCanvas.width = encW;
          offCanvas.height = encH;
          const offCtx = offCanvas.getContext('2d', { alpha: false });
          const buf = renderTextBuffer(layout, 1.5);

          const fps = 30;
          const dur = Math.max(0.5, state.timeline.durationSec);
          const totalFrames = Math.max(15, Math.round(dur * fps));

          for (let f = 0; f < totalFrames; f++) {
            const t = (f / totalFrames) * dur;
            if (state.timeline.keyframes.length > 0) {
              const vals = evaluateTimelineAt(t);
              state.currentScrollNorm = vals.perspective;
              state.unfoldRatio = vals.unfold;
            } else {
              state.currentScrollNorm = -Math.cos((t / dur) * Math.PI * 2);
            }

            const proj = computeFoldedProjection(layout);
            drawProjectedStrips(offCtx, proj, buf, encW, encH);
            if (state.includeFoldsInExport) {
              const prevShow = state.showFolds;
              state.showFolds = true;
              drawFoldGuidesOnCanvas(offCtx, proj, encW, encH, 2);
              state.showFolds = prevShow;
            }

            const frame = new VideoFrame(offCanvas, { timestamp: Math.round((f * 1_000_000) / fps) });
            encoder.encode(frame, { keyFrame: f % 30 === 0 });
            frame.close();
          }

          await encoder.flush();
          muxer.finalize();
          const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
          triggerDownload(blob, `type-wand-bild-${Date.now()}.mp4`);
          showToast('MP4 exported');
        } catch (err) {
          console.error(err);
          showToast('MP4 export failed');
        } finally {
          state.timeline.playing = prevPlaying;
          state.timeline.playheadT = prevT;
          state.currentScrollNorm = prevNorm;
          state.targetScrollNorm = prevTarget;
          state.unfoldRatio = prevUnfold;
          if (lbl) lbl.textContent = 'MP4';
          renderFrame();
        }
      }

      function exportOTF() {
        if (typeof opentype === 'undefined') {
          showToast('OpenType library unavailable');
          return;
        }
        try {
          const layout = computeTypographyLayout();
          const projection = computeFoldedProjection(layout);
          const notdefPath = new opentype.Path();
          notdefPath.moveTo(0, 0);
          notdefPath.lineTo(500, 0);
          notdefPath.lineTo(500, 700);
          notdefPath.lineTo(0, 700);
          notdefPath.close();

          const notdefGlyph = new opentype.Glyph({
            name: '.notdef',
            unicode: 0,
            advanceWidth: 600,
            path: notdefPath
          });

          const specimenPath = new opentype.Path();
          const scale = 700 / Math.max(1, projection.canvasHeight);
          const isHoriz = projection.isHorizFolds;
          const originP = projection.foldOriginP || 0;

          for (let i = 0; i < projection.strips.length; i++) {
            const st = projection.strips[i];
            if (!isHoriz) {
              const x0 = (originP + st.p0) * scale;
              const x1 = (originP + st.p1) * scale;
              if (x1 - x0 > 0.5) {
                specimenPath.moveTo(x0, 0);
                specimenPath.lineTo(x1, 0);
                specimenPath.lineTo(x1, 700);
                specimenPath.lineTo(x0, 700);
                specimenPath.close();
              }
            } else {
              const y0 = 700 - (originP + st.p1) * scale;
              const y1 = 700 - (originP + st.p0) * scale;
              if (y1 - y0 > 0.5) {
                specimenPath.moveTo(0, y0);
                specimenPath.lineTo(Math.round(projection.canvasWidth * scale), y0);
                specimenPath.lineTo(Math.round(projection.canvasWidth * scale), y1);
                specimenPath.lineTo(0, y1);
                specimenPath.close();
              }
            }
          }

          const advW = Math.max(400, Math.round(projection.canvasWidth * scale));
          const specimenGlyph = new opentype.Glyph({
            name: 'A',
            unicode: 65,
            advanceWidth: advW,
            path: specimenPath
          });

          const font = new opentype.Font({
            familyName: 'TypeWandBild',
            styleName: 'Lenticular',
            unitsPerEm: 1000,
            ascender: 800,
            descender: -200,
            glyphs: [notdefGlyph, specimenGlyph]
          });

          const arrayBuf = font.toArrayBuffer();
          const blob = new Blob([arrayBuf], { type: 'font/otf' });
          triggerDownload(blob, `type-wand-bild-${Date.now()}.otf`);
          showToast('OTF exported');
        } catch (err) {
          console.error(err);
          showToast('OTF export failed');
        }
      }

      // Costruttore archivio ZIP puro (PKZIP Store) per esportare la cartella con file separati
      function buildZipArchive(entries) {
        const encoder = new TextEncoder();
        const crcTable = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
          let c = i;
          for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
          }
          crcTable[i] = c >>> 0;
        }

        const computeCrc32 = (bytes) => {
          let crc = 0xffffffff;
          for (let i = 0; i < bytes.length; i++) {
            crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
          }
          return (crc ^ 0xffffffff) >>> 0;
        };

        const localChunks = [];
        const centralChunks = [];
        let offset = 0;

        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          const nameBytes = encoder.encode(entry.path);
          const dataBytes = entry.isDir
            ? new Uint8Array(0)
            : (entry.content instanceof Uint8Array ? entry.content : encoder.encode(entry.content));
          const crc = computeCrc32(dataBytes);

          // Local File Header (30 bytes + nome file)
          const localHeader = new Uint8Array(30 + nameBytes.length);
          const lv = new DataView(localHeader.buffer);
          lv.setUint32(0, 0x04034b50, true);
          lv.setUint16(4, 20, true);
          lv.setUint16(6, 0x0800, true);
          lv.setUint16(8, 0, true);
          lv.setUint16(10, 0, true);
          lv.setUint16(12, 0, true);
          lv.setUint32(14, crc, true);
          lv.setUint32(18, dataBytes.length, true);
          lv.setUint32(22, dataBytes.length, true);
          lv.setUint16(26, nameBytes.length, true);
          lv.setUint16(28, 0, true);
          localHeader.set(nameBytes, 30);

          localChunks.push(localHeader, dataBytes);

          // Central Directory Header (46 bytes + nome file)
          const centralHeader = new Uint8Array(46 + nameBytes.length);
          const cv = new DataView(centralHeader.buffer);
          cv.setUint32(0, 0x02014b50, true);
          cv.setUint16(4, 20, true);
          cv.setUint16(6, 20, true);
          cv.setUint16(8, 0x0800, true);
          cv.setUint16(10, 0, true);
          cv.setUint16(12, 0, true);
          cv.setUint16(14, 0, true);
          cv.setUint32(16, crc, true);
          cv.setUint32(20, dataBytes.length, true);
          cv.setUint32(24, dataBytes.length, true);
          cv.setUint16(28, nameBytes.length, true);
          cv.setUint16(30, 0, true);
          cv.setUint16(32, 0, true);
          cv.setUint16(34, 0, true);
          cv.setUint16(36, 0, true);
          cv.setUint32(38, entry.isDir ? 0x10 : 0, true);
          cv.setUint32(42, offset, true);
          centralHeader.set(nameBytes, 46);

          centralChunks.push(centralHeader);
          offset += localHeader.length + dataBytes.length;
        }

        const centralDirOffset = offset;
        let centralDirSize = 0;
        for (let i = 0; i < centralChunks.length; i++) {
          centralDirSize += centralChunks[i].length;
        }

        // End of Central Directory Record (22 bytes)
        const eocd = new Uint8Array(22);
        const ev = new DataView(eocd.buffer);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, entries.length, true);
        ev.setUint16(10, entries.length, true);
        ev.setUint32(12, centralDirSize, true);
        ev.setUint32(16, centralDirOffset, true);
        ev.setUint16(20, 0, true);

        return new Blob([...localChunks, ...centralChunks, eocd], { type: 'application/zip' });
      }

      async function exportProjectZip() {
        try {
          // Legge i file sorgente dal server (richiede http/https, non file://)
          const readAsset = async (path) => {
            const res = await fetch(path, { cache: 'no-cache' });
            if (!res.ok) throw new Error(`Impossibile leggere ${path} (${res.status})`);
            return res.text();
          };
          const [cssContent, jsContent] = await Promise.all([
            readAsset('./style.css'),
            readAsset('./app.js')
          ]);

          // Clona il documento per generare un index.html pulito collegato a style.css e app.js
          const docClone = document.documentElement.cloneNode(true);
          const cloneCursor = docClone.querySelector('#customGlyphCursor');
          if (cloneCursor) cloneCursor.remove();
          const cloneZenith = docClone.querySelector('#zenithSvg');
          if (cloneZenith) cloneZenith.innerHTML = '';
          const cloneTicks = docClone.querySelector('#timelineTicksLayer');
          if (cloneTicks) cloneTicks.innerHTML = '';
          const cloneCanvas = docClone.querySelector('#mainCanvas');
          if (cloneCanvas) {
            cloneCanvas.removeAttribute('width');
            cloneCanvas.removeAttribute('height');
            cloneCanvas.removeAttribute('style');
          }

          // Rimuove eventuali stili o script iniettati a runtime dall'ambiente di anteprima
          docClone.querySelectorAll('head style').forEach((s) => s.remove());
          docClone.querySelectorAll('body script').forEach((s) => {
            if (s.id !== 'appScript') s.remove();
          });

          const htmlContent = '<!DOCTYPE html>\n' + docClone.outerHTML + '\n';
          const publishReadme = [
            '# Type-Wand-Bild — Pacchetto di Pubblicazione',
            '',
            'Struttura della cartella pronta per la pubblicazione online:',
            '',
            '- `index.html` — Struttura HTML principale del sito',
            '- `style.css`  — Foglio di stile completo e regole `@font-face`',
            '- `app.js`     — Motore lenticolare, timeline ed esportazioni',
            '- `fonts/`     — Sotto-cartella per i file font locali (`.woff2`, `.woff`, `.otf`, `.ttf`)',
            '',
            '## Come pubblicare il sito',
            '1. Inserisci eventuali font locali nella cartella `fonts/` (opzionale).',
            '2. Carica l\'intero contenuto della cartella `type-wand-bild/` su qualsiasi hosting statico (Netlify, Vercel, GitHub Pages, Aruba, SiteGround, ecc.) mantenendo `index.html` nella root del sito.'
          ].join('\n');

          const fontsReadme = [
            'CARTELLA FONT LOCALI (./fonts/)',
            '================================',
            '',
            'Inserisci qui i tuoi file font (.woff2, .woff, .otf, .ttf).',
            'Il file style.css e gia configurato per caricare automaticamente:',
            '  - ABCAreal-Regular.woff2 / .woff / .otf / .ttf (peso 400)',
            '  - ABCAreal-Medium.woff2  / .woff / .otf / .ttf (peso 500)',
            '  - ABCAreal-Bold.woff2    / .woff / .otf / .ttf (peso 700)',
            '',
            'Puoi anche caricare qualsiasi altro font direttamente dall\'interfaccia',
            'tramite il pulsante "+ LOAD FONT" nella sezione Typography.'
          ].join('\n');

          const zipBlob = buildZipArchive([
            { path: 'type-wand-bild/', isDir: true },
            { path: 'type-wand-bild/index.html', content: htmlContent },
            { path: 'type-wand-bild/style.css', content: cssContent },
            { path: 'type-wand-bild/app.js', content: jsContent },
            { path: 'type-wand-bild/README.md', content: publishReadme },
            { path: 'type-wand-bild/fonts/', isDir: true },
            { path: 'type-wand-bild/fonts/LEGGIMI.txt', content: fontsReadme }
          ]);

          triggerDownload(zipBlob, 'type-wand-bild.zip');
          showToast('Project ZIP exported');
        } catch (err) {
          console.error(err);
          showToast('ZIP export failed');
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
          const badge = document.getElementById('fontLoadedBadge');
          if (badge) badge.textContent = file.name.replace(/\.[^/.]+$/, '');
          showToast(`Loaded ${file.name}`);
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
        const badge = document.getElementById('fontLoadedBadge');
        if (badge) badge.textContent = e.target.options[e.target.selectedIndex].text;
        renderFrame();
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

      bindRangeAndNumber('rngFontWeight', 'numFontWeight', (val) => {
        state.fontWeight = Math.max(100, Math.min(900, Math.round(val / 100) * 100));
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

      // Export Buttons
      document.getElementById('btnExportPng').addEventListener('click', exportPNG);
      document.getElementById('btnExportSvg').addEventListener('click', exportSVG);
      document.getElementById('btnExportMp4').addEventListener('click', exportMP4);
      document.getElementById('btnExportOtf').addEventListener('click', exportOTF);
      document.getElementById('btnExportZip').addEventListener('click', exportProjectZip);

      // Reset Button (Top-Left on Canvas Background)
      document.getElementById('btnResetAll').addEventListener('click', (e) => {
        e.stopPropagation();
        state = JSON.parse(JSON.stringify(DEFAULT_STATE));
        const badge = document.getElementById('fontLoadedBadge');
        if (badge) badge.textContent = 'Inter';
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
