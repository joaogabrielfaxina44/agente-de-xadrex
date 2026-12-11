import { PieceRecognizer } from './piece-recognizer.js';

/**
 * Captura de tela contínua via getDisplayMedia + leitura direta das 64 peças em <5ms
 * usando PieceRecognizer (sem TensorFlow, sem lag no F12 e imune a destaques amarelos).
 */
export class BoardVision {
  constructor({
    previewCanvas,
    onFrameClassified,
    onStatusChange,
    onCalibrationChange,
    onStreamEnded,
  }) {
    this.previewCanvas = previewCanvas;
    this.previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
    this.onFrameClassified = onFrameClassified;
    this.onStatusChange = onStatusChange;
    this.onCalibrationChange = onCalibrationChange;
    this.onStreamEnded = onStreamEnded;

    this.recognizer = new PieceRecognizer();

    this.video = document.createElement('video');
    this.video.autoplay = true;
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0.01;pointer-events:none;left:0;top:0;z-index:-1;';
    document.body.appendChild(this.video);

    this.cropCanvas = document.createElement('canvas');
    this.cropCanvas.width = 160;
    this.cropCanvas.height = 160;
    this.cropCtx = this.cropCanvas.getContext('2d', { willReadFrequently: true });

    this.stream = null;
    this.rafId = null;
    this.scanTimer = null;
    this.scanIntervalMs = 600;
    this.autoDetect = true;
    this.flipped = false;
    this.scanCount = 0;

    this.rect = this._loadRect();
    this.calibrationStep = 0; // 0 = pronto, 1 = 1º canto, 2 = 2º canto
    this.tempCorner1 = null;
    this.hoverPoint = null;

    this._bindCanvasEvents();
  }

  _loadRect() {
    try {
      const raw = localStorage.getItem('agente_xadrez_rect_v1');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        typeof parsed.x1 === 'number' &&
        typeof parsed.y1 === 'number' &&
        typeof parsed.x2 === 'number' &&
        typeof parsed.y2 === 'number'
      ) {
        return parsed;
      }
    } catch {
      // ignore
    }
    return null;
  }

  _saveRect() {
    try {
      if (this.rect) {
        localStorage.setItem('agente_xadrez_rect_v1', JSON.stringify(this.rect));
      } else {
        localStorage.removeItem('agente_xadrez_rect_v1');
      }
    } catch {
      // ignore
    }
  }

  isCapturing() {
    return Boolean(this.stream && this.video.readyState >= 2);
  }

  setFlipped(flipped) {
    this.flipped = Boolean(flipped);
    if (this.isCapturing() && this.rect) {
      this.scanNow();
    }
  }

  setAutoDetect(enabled) {
    this.autoDetect = Boolean(enabled);
  }

  setScanInterval(ms) {
    this.scanIntervalMs = Math.max(300, Math.min(2500, Number(ms) || 600));
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this._startScanLoop();
    }
  }

  async startCapture() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('Este navegador não suporta captura de tela (getDisplayMedia).');
    }

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        cursor: 'never',
        frameRate: { ideal: 10, max: 15 },
      },
      audio: false,
    });

    await this.attachMediaStream(stream, null);
  }

  async attachMediaStream(stream, forcedRect = null) {
    this.stopCapture();
    this.stream = stream;

    const [track] = stream.getVideoTracks();
    if (track) {
      track.addEventListener('ended', () => {
        this.stopCapture();
        if (this.onStreamEnded) this.onStreamEnded();
      });
    }

    this.video.srcObject = stream;
    await new Promise((resolve) => {
      this.video.onloadedmetadata = () => {
        this.video.play().then(resolve).catch(resolve);
      };
    });

    if (forcedRect) {
      this.rect = forcedRect;
      this.calibrationStep = 0;
    } else if (this.rect) {
      this.rect = this._autoAlignRect(this.rect);
      this._saveRect();
    }

    this.scanCount = 0;
    this._startPreviewLoop();
    this._startScanLoop();

    if (this.rect) {
      this._emitStatus(`Captura ativa! Lendo todas as 64 casas a cada ${(this.scanIntervalMs / 1000).toFixed(1)}s.`);
      if (this.onCalibrationChange) this.onCalibrationChange(this.rect, 0);
      setTimeout(() => this.scanNow(), 150);
    } else {
      this.startCalibration();
    }
  }

  stopCapture() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
  }

  startCalibration() {
    this.calibrationStep = 1;
    this.tempCorner1 = null;
    this._emitStatus('Clique no canto SUPERIOR ESQUERDO exato do tabuleiro na prévia.');
    if (this.onCalibrationChange) this.onCalibrationChange(this.rect, this.calibrationStep);
  }

  nudgeRect(dxNorm, dyNorm, dwNorm = 0, dhNorm = 0) {
    if (!this.rect) return;
    this.rect = {
      x1: Math.max(0, Math.min(0.92, this.rect.x1 + dxNorm)),
      y1: Math.max(0, Math.min(0.92, this.rect.y1 + dyNorm)),
      x2: Math.max(0.08, Math.min(1, this.rect.x2 + dxNorm + dwNorm)),
      y2: Math.max(0.08, Math.min(1, this.rect.y2 + dyNorm + dhNorm)),
    };
    this._saveRect();
    this._emitStatus('Grade ajustada — relendo tabuleiro...');
    this.scanNow();
  }

  learnPiecesFromCurrentScreen() {
    const imgData = this._captureCropped160();
    if (!imgData) {
      throw new Error('Inicie a captura e marque os 2 cantos primeiro.');
    }
    this.recognizer.learnFromStartpos(imgData, this.flipped);
    this._emitStatus('Peças deste tabuleiro aprendidas e salvas com sucesso!');
    this.scanNow();
  }

  resetPieceTemplates() {
    this.recognizer.resetToDefault();
    this._emitStatus('Templates padrão restaurados.');
    if (this.isCapturing() && this.rect) this.scanNow();
  }

  _emitStatus(text, isWarn = false) {
    if (this.onStatusChange) this.onStatusChange(text, isWarn);
  }

  _bindCanvasEvents() {
    const toNormCoords = (ev) => {
      const bounds = this.previewCanvas.getBoundingClientRect();
      const vw = this.video.videoWidth || 1;
      const vh = this.video.videoHeight || 1;
      const cw = bounds.width || 1;
      const ch = bounds.height || 1;

      const videoAspect = vw / vh;
      const boxAspect = cw / ch;
      let drawW = cw;
      let drawH = ch;
      let offsetX = 0;
      let offsetY = 0;

      if (videoAspect > boxAspect) {
        drawH = cw / videoAspect;
        offsetY = (ch - drawH) / 2;
      } else {
        drawW = ch * videoAspect;
        offsetX = (cw - drawW) / 2;
      }

      const x = (ev.clientX - bounds.left - offsetX) / drawW;
      const y = (ev.clientY - bounds.top - offsetY) / drawH;
      return {
        x: Math.max(0, Math.min(1, x)),
        y: Math.max(0, Math.min(1, y)),
      };
    };

    this.previewCanvas.addEventListener('mousemove', (ev) => {
      if (this.calibrationStep === 2 && this.isCapturing()) {
        this.hoverPoint = toNormCoords(ev);
      }
    });

    this.previewCanvas.addEventListener('click', (ev) => {
      if (!this.isCapturing() || this.calibrationStep === 0) return;

      const pt = toNormCoords(ev);
      if (this.calibrationStep === 1) {
        this.tempCorner1 = pt;
        this.calibrationStep = 2;
        this._emitStatus('Agora clique no canto INFERIOR DIREITO exato do tabuleiro.');
        if (this.onCalibrationChange) this.onCalibrationChange(this.rect, this.calibrationStep);
      } else if (this.calibrationStep === 2 && this.tempCorner1) {
        const x1 = Math.min(this.tempCorner1.x, pt.x);
        const y1 = Math.min(this.tempCorner1.y, pt.y);
        const x2 = Math.max(this.tempCorner1.x, pt.x);
        const y2 = Math.max(this.tempCorner1.y, pt.y);

        if (x2 - x1 < 0.08 || y2 - y1 < 0.08) {
          this._emitStatus('Área muito pequena! Clique novamente no canto superior esquerdo.', true);
          this.calibrationStep = 1;
          this.tempCorner1 = null;
          return;
        }

        this.rect = this._autoAlignRect({ x1, y1, x2, y2 });
        this.calibrationStep = 0;
        this.tempCorner1 = null;
        this.hoverPoint = null;
        this._saveRect();
        this._emitStatus('Tabuleiro calibrado e auto-alinhado às linhas 8x8!');
        if (this.onCalibrationChange) this.onCalibrationChange(this.rect, 0);
        this.scanNow();
      }
    });
  }

  autoAlignNow() {
    if (!this.isCapturing() || !this.rect) return false;
    this.rect = this._autoAlignRect(this.rect);
    this._saveRect();
    this._emitStatus('Grade alinhada automaticamente às bordas das 64 casas!');
    this.scanNow();
    return true;
  }

  /**
   * 1) Remove margens escuras externas (ex.: faixa lateral 1-8 do Chess.com).
   * 2) Encaixa as 7 linhas internas verticais e 7 horizontais exatamente nas divisas
   *    entre casas claras e escuras do tabuleiro 8x8 (precisão de ±1px).
   */
  _autoAlignRect(rect) {
    const trimmed = this._trimDarkMargins(rect);
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return trimmed;

    const tx = Math.round(trimmed.x1 * vw);
    const ty = Math.round(trimmed.y1 * vh);
    const tw = Math.max(64, Math.round((trimmed.x2 - trimmed.x1) * vw));
    const th = Math.max(64, Math.round((trimmed.y2 - trimmed.y1) * vh));

    const pad = Math.min(18, Math.max(8, Math.round(Math.min(tw, th) * 0.035)));
    const wx = Math.max(0, tx - pad);
    const wy = Math.max(0, ty - pad);
    const ww = Math.min(vw - wx, tw + 2 * pad);
    const wh = Math.min(vh - wy, th + 2 * pad);
    if (ww < 64 || wh < 64) return trimmed;

    const tmp = document.createElement('canvas');
    tmp.width = ww;
    tmp.height = wh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(this.video, wx, wy, ww, wh, 0, 0, ww, wh);
    const data = tctx.getImageData(0, 0, ww, wh).data;

    const gx = new Float32Array(ww);
    const gy = new Float32Array(wh);

    for (let x = 1; x < ww - 1; x++) {
      let sum = 0;
      for (let y = 4; y < wh - 4; y += 3) {
        const i1 = (y * ww + (x - 1)) * 4;
        const i2 = (y * ww + (x + 1)) * 4;
        const d =
          Math.abs(data[i2] - data[i1]) +
          Math.abs(data[i2 + 1] - data[i1 + 1]) +
          Math.abs(data[i2 + 2] - data[i1 + 2]);
        sum += d > 120 ? 120 : d;
      }
      gx[x] = sum;
    }

    for (let y = 1; y < wh - 1; y++) {
      let sum = 0;
      for (let x = 4; x < ww - 4; x += 3) {
        const i1 = ((y - 1) * ww + x) * 4;
        const i2 = ((y + 1) * ww + x) * 4;
        const d =
          Math.abs(data[i2] - data[i1]) +
          Math.abs(data[i2 + 1] - data[i1 + 1]) +
          Math.abs(data[i2 + 2] - data[i1 + 2]);
        sum += d > 120 ? 120 : d;
      }
      gy[y] = sum;
    }

    const initX0 = tx - wx;
    const initX1 = initX0 + tw;
    let bestXScore = -1;
    let bestX0 = initX0;
    let bestX1 = initX1;

    const x0Min = Math.max(2, initX0 - pad + 2);
    const x0Max = Math.min(ww - 32, initX0 + pad - 2);
    const x1Min = Math.max(32, initX1 - pad + 2);
    const x1Max = Math.min(ww - 2, initX1 + pad - 2);

    for (let x0 = x0Min; x0 <= x0Max; x0++) {
      for (let x1 = x1Min; x1 <= x1Max; x1++) {
        const span = x1 - x0;
        if (span < tw * 0.9 || span > tw * 1.1) continue;
        let sc = 0;
        for (let k = 1; k <= 7; k++) {
          const pos = Math.round(x0 + (span * k) / 8);
          sc += gx[pos] + 0.4 * gx[pos - 1] + 0.4 * gx[pos + 1];
        }
        if (sc > bestXScore) {
          bestXScore = sc;
          bestX0 = x0;
          bestX1 = x1;
        }
      }
    }

    const initY0 = ty - wy;
    const initY1 = initY0 + th;
    let bestYScore = -1;
    let bestY0 = initY0;
    let bestY1 = initY1;

    const y0Min = Math.max(2, initY0 - pad + 2);
    const y0Max = Math.min(wh - 32, initY0 + pad - 2);
    const y1Min = Math.max(32, initY1 - pad + 2);
    const y1Max = Math.min(wh - 2, initY1 + pad - 2);

    for (let y0 = y0Min; y0 <= y0Max; y0++) {
      for (let y1 = y1Min; y1 <= y1Max; y1++) {
        const span = y1 - y0;
        if (span < th * 0.9 || span > th * 1.1) continue;
        let sc = 0;
        for (let k = 1; k <= 7; k++) {
          const pos = Math.round(y0 + (span * k) / 8);
          sc += gy[pos] + 0.4 * gy[pos - 1] + 0.4 * gy[pos + 1];
        }
        if (sc > bestYScore) {
          bestYScore = sc;
          bestY0 = y0;
          bestY1 = y1;
        }
      }
    }

    return {
      x1: (wx + bestX0) / vw,
      y1: (wy + bestY0) / vh,
      x2: (wx + bestX1) / vw,
      y2: (wy + bestY1) / vh,
    };
  }

  /**
   * Remove automaticamente pequenas bordas escuras (ex.: faixa lateral com números 1-8
   * do Chess.com) caso o clique dos 2 cantos tenha passado um pouco para fora do tabuleiro.
   */
  _trimDarkMargins(rect) {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return rect;

    const sx = Math.round(rect.x1 * vw);
    const sy = Math.round(rect.y1 * vh);
    const sw = Math.max(64, Math.round((rect.x2 - rect.x1) * vw));
    const sh = Math.max(64, Math.round((rect.y2 - rect.y1) * vh));

    const tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(this.video, sx, sy, sw, sh, 0, 0, sw, sh);
    const data = tctx.getImageData(0, 0, sw, sh).data;

    const maxTrimX = Math.floor(sw * 0.08);
    const maxTrimY = Math.floor(sh * 0.08);

    const colMeanLuma = (x) => {
      let sum = 0;
      let cnt = 0;
      // Amostra a faixa central (fileiras 3..6 costumam ter casas vazias e não peças)
      const y0 = Math.floor(sh * 0.28);
      const y1 = Math.floor(sh * 0.72);
      for (let y = y0; y < y1; y += 2) {
        const idx = (y * sw + x) * 4;
        sum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        cnt++;
      }
      return cnt ? sum / cnt : 255;
    };

    const rowMeanLuma = (y) => {
      let sum = 0;
      let cnt = 0;
      const x0 = Math.floor(sw * 0.28);
      const x1 = Math.floor(sw * 0.72);
      for (let x = x0; x < x1; x += 2) {
        const idx = (y * sw + x) * 4;
        sum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        cnt++;
      }
      return cnt ? sum / cnt : 255;
    };

    let left = 0;
    while (left < maxTrimX && colMeanLuma(left) < 75) left++;
    let right = sw - 1;
    while (sw - 1 - right < maxTrimX && colMeanLuma(right) < 75) right--;
    let top = 0;
    while (top < maxTrimY && rowMeanLuma(top) < 75) top++;
    let bottom = sh - 1;
    while (sh - 1 - bottom < maxTrimY && rowMeanLuma(bottom) < 75) bottom--;

    if (right - left < sw * 0.7 || bottom - top < sh * 0.7) {
      return rect;
    }

    return {
      x1: (sx + left) / vw,
      y1: (sy + top) / vh,
      x2: (sx + right + 1) / vw,
      y2: (sy + bottom + 1) / vh,
    };
  }

  _startPreviewLoop() {
    const draw = () => {
      if (!this.isCapturing()) return;
      const vw = this.video.videoWidth;
      const vh = this.video.videoHeight;
      if (vw && vh) {
        if (this.previewCanvas.width !== vw || this.previewCanvas.height !== vh) {
          this.previewCanvas.width = vw;
          this.previewCanvas.height = vh;
        }
        const ctx = this.previewCtx;
        ctx.drawImage(this.video, 0, 0, vw, vh);

        if (this.calibrationStep === 2 && this.tempCorner1 && this.hoverPoint) {
          const rx = Math.min(this.tempCorner1.x, this.hoverPoint.x) * vw;
          const ry = Math.min(this.tempCorner1.y, this.hoverPoint.y) * vh;
          const rw = Math.abs(this.hoverPoint.x - this.tempCorner1.x) * vw;
          const rh = Math.abs(this.hoverPoint.y - this.tempCorner1.y) * vh;
          this._drawGridOverlay(ctx, rx, ry, rw, rh, '#38bdf8');
        } else if (this.rect) {
          const rx = this.rect.x1 * vw;
          const ry = this.rect.y1 * vh;
          const rw = (this.rect.x2 - this.rect.x1) * vw;
          const rh = (this.rect.y2 - this.rect.y1) * vh;
          this._drawGridOverlay(ctx, rx, ry, rw, rh, this.autoDetect ? '#10b981' : '#f59e0b');
        }
      }
      this.rafId = requestAnimationFrame(draw);
    };
    this.rafId = requestAnimationFrame(draw);
  }

  _drawGridOverlay(ctx, rx, ry, rw, rh, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, rw * 0.004);
    ctx.strokeRect(rx, ry, rw, rh);

    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.65;
    for (let i = 1; i < 8; i++) {
      const gx = rx + (rw * i) / 8;
      const gy = ry + (rh * i) / 8;
      ctx.beginPath();
      ctx.moveTo(gx, ry);
      ctx.lineTo(gx, ry + rh);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(rx, gy);
      ctx.lineTo(rx + rw, gy);
      ctx.stroke();
    }
    ctx.restore();
  }

  _startScanLoop() {
    this.scanTimer = setInterval(() => {
      if (!this.isCapturing() || !this.autoDetect || this.calibrationStep !== 0 || !this.rect) return;
      this.scanNow();
    }, this.scanIntervalMs);
  }

  _captureCropped160() {
    if (!this.isCapturing() || !this.rect) return null;
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return null;

    const sx = Math.round(this.rect.x1 * vw);
    const sy = Math.round(this.rect.y1 * vh);
    const sw = Math.max(64, Math.round((this.rect.x2 - this.rect.x1) * vw));
    const sh = Math.max(64, Math.round((this.rect.y2 - this.rect.y1) * vh));

    this.cropCtx.imageSmoothingEnabled = true;
    this.cropCtx.imageSmoothingQuality = 'high';
    this.cropCtx.drawImage(this.video, sx, sy, sw, sh, 0, 0, 160, 160);
    return this.cropCtx.getImageData(0, 0, 160, 160);
  }

  /**
   * Captura um frame agora e classifica todas as 64 casas diretamente (<5ms).
   */
  scanNow() {
    const imgData = this._captureCropped160();
    if (!imgData) return null;

    const t0 = performance.now();
    const result = this.recognizer.classifyBoard(imgData, this.flipped);
    const scanMs = performance.now() - t0;
    this.scanCount++;

    const payload = {
      ...result,
      scanMs,
      scanCount: this.scanCount,
      timestamp: new Date(),
    };

    if (this.onFrameClassified) {
      this.onFrameClassified(payload);
    }
    return payload;
  }
}
