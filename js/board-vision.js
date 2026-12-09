/**
 * Captura de tela contínua via getDisplayMedia + reconhecimento neural local (TensorFlow.js)
 * das 64 casas do tabuleiro a cada ~1 segundo.
 * Usa o modelo MIT de Elucidation/ChessboardFenTensorflowJs hospedado localmente em models/chessbot/.
 * 100% local, sem servidor e sem consumo de tokens.
 */
export class BoardVision {
  constructor({
    previewCanvas,
    onBoardRecognized,
    onStatusChange,
    onModelStateChange,
    onCalibrationChange,
    onStreamEnded,
  }) {
    this.previewCanvas = previewCanvas;
    this.previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
    this.onBoardRecognized = onBoardRecognized;
    this.onStatusChange = onStatusChange;
    this.onModelStateChange = onModelStateChange;
    this.onCalibrationChange = onCalibrationChange;
    this.onStreamEnded = onStreamEnded;

    this.video = document.createElement('video');
    this.video.autoplay = true;
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:-9999px;';
    document.body.appendChild(this.video);

    // Canvas 256x256 (8x8 casas de 32x32 px) em tons de cinza para o modelo neural
    this.cropCanvas = document.createElement('canvas');
    this.cropCanvas.width = 256;
    this.cropCanvas.height = 256;
    this.cropCtx = this.cropCanvas.getContext('2d', { willReadFrequently: true });

    this.stream = null;
    this.rafId = null;
    this.scanTimer = null;
    this.scanIntervalMs = 1000;
    this.autoDetect = true;
    this.flipped = false;

    this.model = null;
    this.modelLoading = false;
    this.scanCount = 0;
    this.lastPlacement = null;

    this.rect = this._loadRect();
    this.calibrationStep = 0; // 0 = pronto, 1 = 1º canto, 2 = 2º canto
    this.tempCorner1 = null;
    this.hoverPoint = null;

    this._bindCanvasEvents();
  }

  async loadModel() {
    if (this.model) return this.model;
    if (this.modelLoading) return null;

    if (!window.tf || typeof window.tf.loadFrozenModel !== 'function') {
      throw new Error('TensorFlow.js local (vendor/tf.min.js) não foi carregado.');
    }

    this.modelLoading = true;
    if (this.onModelStateChange) this.onModelStateChange('loading', 'Carregando IA visual (17 MB)...');

    try {
      const modelUrl = 'models/chessbot/tensorflowjs_model.pb';
      const weightsUrl = 'models/chessbot/weights_manifest.json';
      this.model = await window.tf.loadFrozenModel(modelUrl, weightsUrl);
      this.modelLoading = false;
      if (this.onModelStateChange) this.onModelStateChange('ready', 'IA visual pronta');
      return this.model;
    } catch (err) {
      this.modelLoading = false;
      if (this.onModelStateChange) this.onModelStateChange('error', 'Erro na IA visual');
      throw err;
    }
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
    this.lastPlacement = null;
  }

  setAutoDetect(enabled) {
    this.autoDetect = Boolean(enabled);
  }

  setScanInterval(ms) {
    this.scanIntervalMs = Math.max(400, Math.min(3000, Number(ms) || 1000));
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this._startScanLoop();
    }
  }

  async startCapture() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('Este navegador não suporta captura de tela (getDisplayMedia).');
    }

    this.stopCapture();

    // Inicia o carregamento da IA visual em paralelo
    this.loadModel().catch((err) => {
      this._emitStatus(`Erro ao carregar modelo visual: ${err.message}`, true);
    });

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        cursor: 'never',
        frameRate: { ideal: 5, max: 10 },
      },
      audio: false,
    });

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

    this.lastPlacement = null;
    this.scanCount = 0;
    this._startPreviewLoop();
    this._startScanLoop();

    if (this.rect) {
      this._emitStatus('Captura ativa! Tirando foto da tela a cada ' + (this.scanIntervalMs / 1000).toFixed(1) + 's...');
      if (this.onCalibrationChange) this.onCalibrationChange(this.rect, 0);
      setTimeout(() => this.scanNow(true), 350);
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
    this.lastPlacement = null;
  }

  startCalibration() {
    this.calibrationStep = 1;
    this.tempCorner1 = null;
    this.lastPlacement = null;
    this._emitStatus('Clique no canto SUPERIOR ESQUERDO exato do tabuleiro na prévia.');
    if (this.onCalibrationChange) this.onCalibrationChange(this.rect, this.calibrationStep);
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

        this.rect = { x1, y1, x2, y2 };
        this.calibrationStep = 0;
        this.tempCorner1 = null;
        this.hoverPoint = null;
        this.lastPlacement = null;
        this._saveRect();
        this._emitStatus('Tabuleiro calibrado! Lendo a tela a cada ' + (this.scanIntervalMs / 1000).toFixed(1) + 's.');
        if (this.onCalibrationChange) this.onCalibrationChange(this.rect, 0);
        this.scanNow(true);
      }
    });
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
      this.scanNow(false);
    }, this.scanIntervalMs);
  }

  /**
   * Tira uma foto do tabuleiro na tela agora e classifica todas as 64 casas com a rede neural local.
   */
  scanNow(forceEmit = false) {
    if (!this.isCapturing() || !this.rect) return null;
    if (!this.model) {
      if (!this.modelLoading) {
        this.loadModel().catch(() => {});
      }
      return null;
    }

    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return null;

    const sx = Math.round(this.rect.x1 * vw);
    const sy = Math.round(this.rect.y1 * vh);
    const sw = Math.max(64, Math.round((this.rect.x2 - this.rect.x1) * vw));
    const sh = Math.max(64, Math.round((this.rect.y2 - this.rect.y1) * vh));

    this.cropCtx.imageSmoothingEnabled = true;
    this.cropCtx.imageSmoothingQuality = 'high';
    this.cropCtx.drawImage(this.video, sx, sy, sw, sh, 0, 0, 256, 256);

    // Converte o recorte 256x256 para escala de cinza (formato exato esperado pelo modelo)
    const imgData = this.cropCtx.getImageData(0, 0, 256, 256);
    const px = imgData.data;
    for (let i = 0; i < px.length; i += 4) {
      const gray = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      px[i] = gray;
      px[i + 1] = gray;
      px[i + 2] = gray;
    }
    this.cropCtx.putImageData(imgData, 0, 0);

    const tf = window.tf;
    const rawPredictions = tf.tidy(() => {
      const tensor = tf.fromPixels(this.cropCanvas).asType('float32');
      const files = [];
      for (let col = 0; col < 8; col++) {
        files[col] = tensor.slice([0, col * 32, 0], [256, 32, 1]).reshape([8, 1024]);
      }
      const tiles = tf.concat(files);
      const output = this.model.execute({ Input: tiles, KeepProb: tf.scalar(1.0) });
      return Array.from(output.dataSync());
    });

    const placement = this._predictionsToPlacement(rawPredictions);
    this.scanCount++;

    if (forceEmit || placement !== this.lastPlacement) {
      const changed = placement !== this.lastPlacement;
      this.lastPlacement = placement;
      if (this.onBoardRecognized) {
        this.onBoardRecognized({
          placement,
          changed,
          scanCount: this.scanCount,
          timestamp: new Date(),
        });
      }
    } else if (this.onBoardRecognized) {
      this.onBoardRecognized({
        placement,
        changed: false,
        scanCount: this.scanCount,
        timestamp: new Date(),
      });
    }

    return placement;
  }

  _predictionsToPlacement(predictions) {
    const labels = '1KQRBNPkqrbnp';
    const rows = [];
    for (let rank = 0; rank < 8; rank++) {
      let rowStr = '';
      for (let file = 0; file < 8; file++) {
        const cls = predictions[rank + file * 8] || 0;
        rowStr += labels[cls] || '1';
      }
      rows.push(rowStr);
    }

    let basicFen = rows
      .join('/')
      .replace(/11111111/g, '8')
      .replace(/1111111/g, '7')
      .replace(/111111/g, '6')
      .replace(/11111/g, '5')
      .replace(/1111/g, '4')
      .replace(/111/g, '3')
      .replace(/11/g, '2');

    // Se o jogador está com as Pretas embaixo, inverte o tabuleiro 180 graus
    if (this.flipped) {
      basicFen = basicFen.split('').reverse().join('');
    }
    return basicFen;
  }
}
