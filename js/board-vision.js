const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

/**
 * Captura de tela contínua via getDisplayMedia com leitor híbrido:
 * 1) Loop rápido (<3ms/frame) com subtração de fundo local (imune a destaques amarelos/verdes)
 *    que casa mudanças na tela com lances legais de chess.js (1 ou 2 lances seguidos).
 * 2) Rede neural TensorFlow.js local (models/chessbot/) sob demanda para leitura de meio de jogo.
 */
export class BoardVision {
  constructor({
    previewCanvas,
    getChessState,
    onMoveDetected,
    onBoardRecognized,
    onStatusChange,
    onModelStateChange,
    onCalibrationChange,
    onStreamEnded,
  }) {
    this.previewCanvas = previewCanvas;
    this.previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
    this.getChessState = getChessState;
    this.onMoveDetected = onMoveDetected;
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

    // Canvas 128x128 (16x16 px por casa) para detecção rápida de lances
    this.workCanvas = document.createElement('canvas');
    this.workCanvas.width = 128;
    this.workCanvas.height = 128;
    this.workCtx = this.workCanvas.getContext('2d', { willReadFrequently: true });

    // Canvas 256x256 (32x32 px por casa) para leitura neural de meio de jogo
    this.cropCanvas = document.createElement('canvas');
    this.cropCanvas.width = 256;
    this.cropCanvas.height = 256;
    this.cropCtx = this.cropCanvas.getContext('2d', { willReadFrequently: true });

    this.stream = null;
    this.rafId = null;
    this.scanTimer = null;
    this.scanIntervalMs = 800;
    this.autoDetect = true;
    this.flipped = false;

    this.model = null;
    this.modelLoading = false;
    this.scanCount = 0;
    this.baseline = null;
    this.pendingKey = null;
    this.pendingStreak = 0;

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
    if (this.onModelStateChange) this.onModelStateChange('loading', 'Carregando IA visual...');

    try {
      this.model = await window.tf.loadFrozenModel(
        'models/chessbot/tensorflowjs_model.pb',
        'models/chessbot/weights_manifest.json'
      );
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
    if (this.isCapturing() && this.rect) {
      this.syncBaseline();
    }
  }

  setAutoDetect(enabled) {
    this.autoDetect = Boolean(enabled);
    this.pendingKey = null;
    this.pendingStreak = 0;
  }

  setScanInterval(ms) {
    this.scanIntervalMs = Math.max(350, Math.min(3000, Number(ms) || 800));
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

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        cursor: 'never',
        frameRate: { ideal: 10, max: 15 },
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

    this.scanCount = 0;
    this.pendingKey = null;
    this.pendingStreak = 0;
    this._startPreviewLoop();
    this._startScanLoop();

    if (this.rect) {
      this.syncBaseline();
      this._emitStatus(`Captura ativa! Monitorando lances a cada ${(this.scanIntervalMs / 1000).toFixed(1)}s.`);
      if (this.onCalibrationChange) this.onCalibrationChange(this.rect, 0);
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
    this.baseline = null;
    this.pendingKey = null;
    this.pendingStreak = 0;
  }

  startCalibration() {
    this.calibrationStep = 1;
    this.tempCorner1 = null;
    this.baseline = null;
    this.pendingKey = null;
    this.pendingStreak = 0;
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
    this.syncBaseline();
    this._emitStatus('Grade ajustada e ressincronizada.');
  }

  syncBaseline() {
    if (!this.isCapturing() || !this.rect) return false;
    const features = this._extractBoardFeatures();
    if (!features) return false;
    this.baseline = features;
    this.pendingKey = null;
    this.pendingStreak = 0;
    return true;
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
        this._saveRect();
        this.syncBaseline();
        this._emitStatus('Tabuleiro calibrado! Monitorando lances em tempo real.');
        if (this.onCalibrationChange) this.onCalibrationChange(this.rect, 0);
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
      this._tickFastDetect();
    }, this.scanIntervalMs);
  }

  /**
   * Extrai características de todas as 64 casas em ~2ms usando Canvas 128x128
   * e remoção de cor de fundo local (resistente a destaques amarelos/verdes).
   */
  _extractBoardFeatures() {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh || !this.rect) return null;

    const sx = Math.round(this.rect.x1 * vw);
    const sy = Math.round(this.rect.y1 * vh);
    const sw = Math.max(64, Math.round((this.rect.x2 - this.rect.x1) * vw));
    const sh = Math.max(64, Math.round((this.rect.y2 - this.rect.y1) * vh));

    const boardSize = 128;
    const sqSize = 16;
    this.workCtx.drawImage(this.video, sx, sy, sw, sh, 0, 0, boardSize, boardSize);
    const data = this.workCtx.getImageData(0, 0, boardSize, boardSize).data;

    const squares = new Map();

    for (let vr = 0; vr < 8; vr++) {
      for (let vc = 0; vc < 8; vc++) {
        const r = this.flipped ? 7 - vr : vr;
        const c = this.flipped ? 7 - vc : vc;
        const sqName = FILES[c] + RANKS[r];

        const baseX = vc * sqSize;
        const baseY = vr * sqSize;

        // Cantos internos para estimar a cor do fundo da casa (ignora highlight amarelo/verde)
        const cornerOffsets = [
          [2, 2], [2, 13], [13, 2], [13, 13],
          [3, 2], [12, 2], [2, 12], [13, 12],
        ];
        let bgR = 0;
        let bgG = 0;
        let bgB = 0;
        for (const [ox, oy] of cornerOffsets) {
          const idx = ((baseY + oy) * boardSize + (baseX + ox)) * 4;
          bgR += data[idx];
          bgG += data[idx + 1];
          bgB += data[idx + 2];
        }
        bgR /= cornerOffsets.length;
        bgG /= cornerOffsets.length;
        bgB /= cornerOffsets.length;

        const fgVec = new Float32Array(100);
        let energy = 0;
        let k = 0;

        for (let py = 3; py <= 12; py++) {
          for (let px = 3; px <= 12; px++) {
            const idx = ((baseY + py) * boardSize + (baseX + px)) * 4;
            const diffBg =
              (Math.abs(data[idx] - bgR) +
                Math.abs(data[idx + 1] - bgG) +
                Math.abs(data[idx + 2] - bgB)) /
              3;
            fgVec[k++] = diffBg;
            energy += diffBg;
          }
        }

        squares.set(sqName, {
          fgVec,
          energy: energy / 100,
        });
      }
    }

    return squares;
  }

  _tickFastDetect() {
    const chess = this.getChessState ? this.getChessState() : null;
    if (!chess || chess.isGameOver()) return;

    if (!this.baseline) {
      this.syncBaseline();
      return;
    }

    const current = this._extractBoardFeatures();
    if (!current) return;

    this.scanCount++;
    const deltaBySq = new Map();
    let changedCount = 0;

    for (const [sq, curFeat] of current.entries()) {
      const baseFeat = this.baseline.get(sq);
      if (!baseFeat) continue;

      let fgDiff = 0;
      for (let i = 0; i < 100; i++) {
        fgDiff += Math.abs(curFeat.fgVec[i] - baseFeat.fgVec[i]);
      }
      fgDiff /= 100;

      const energyDelta = Math.abs(curFeat.energy - baseFeat.energy);
      const score = fgDiff * 0.75 + energyDelta * 0.5;
      deltaBySq.set(sq, {
        score,
        curEnergy: curFeat.energy,
        baseEnergy: baseFeat.energy,
      });

      if (score > 10.5) {
        changedCount++;
      }
    }

    // Nenhuma mudança relevante
    if (changedCount < 2) {
      this.pendingKey = null;
      this.pendingStreak = 0;
      return;
    }

    // Muitas casas mudaram de uma vez (popup/scroll/nova partida)
    if (changedCount > 10) {
      this.pendingKey = null;
      this.pendingStreak = 0;
      return;
    }

    // 1) Tenta encontrar 1 lance legal que explica as casas alteradas
    const legalMoves = chess.moves({ verbose: true });
    const scored1 = [];

    for (const m of legalMoves) {
      const affected = this._affectedSquares(m);
      let affectedScore = 0;
      let unaffectedPenalty = 0;

      for (const [sq, d] of deltaBySq.entries()) {
        if (affected.has(sq)) {
          affectedScore += d.score;
        } else if (d.score > 9) {
          unaffectedPenalty += (d.score - 9) * 1.4;
        }
      }

      const fromD = deltaBySq.get(m.from);
      const toD = deltaBySq.get(m.to);
      if (!fromD || !toD) continue;

      if (fromD.curEnergy > 14 && fromD.curEnergy > fromD.baseEnergy * 0.72) {
        continue;
      }

      const emptiedBonus = fromD.baseEnergy - fromD.curEnergy;
      const occupiedBonus = Math.min(20, toD.curEnergy) * 0.6;
      const totalScore =
        affectedScore / affected.size +
        emptiedBonus * 0.55 +
        occupiedBonus -
        unaffectedPenalty;

      scored1.push({
        moves: [m],
        key: `${m.from}${m.to}${m.promotion || ''}`,
        totalScore,
      });
    }

    scored1.sort((a, b) => b.totalScore - a.totalScore);
    const best1 = scored1[0];
    const second1 = scored1[1];
    const margin1 = second1 ? best1.totalScore - second1.totalScore : best1?.totalScore || 0;

    if (best1 && best1.totalScore >= 12.5 && margin1 >= 2.0) {
      this._commitOrConfirm(best1.key, best1.moves, current);
      return;
    }

    // 2) Se 3 ou 4 casas mudaram (ex.: você jogou e o bot respondeu dentro de 1s),
    // tenta casar 2 lances legais seguidos!
    if (changedCount >= 3 && changedCount <= 6) {
      const twoMoveMatch = this._findBestTwoPlyVisual(chess, deltaBySq);
      if (twoMoveMatch) {
        this._commitOrConfirm(twoMoveMatch.key, twoMoveMatch.moves, current);
        return;
      }
    }

    this.pendingKey = null;
    this.pendingStreak = 0;
  }

  _findBestTwoPlyVisual(chess, deltaBySq) {
    // Filtra candidatos de 1º lance cuja casa de origem realmente mudou
    const firstCandidates = chess.moves({ verbose: true }).filter((m) => {
      const d = deltaBySq.get(m.from);
      return d && d.score > 8;
    });

    const clone = new ChessCtorFrom(chess);
    let best = null;
    let secondScore = -Infinity;

    for (const m1 of firstCandidates) {
      clone.move(m1);
      const secondMoves = clone.moves({ verbose: true });
      for (const m2 of secondMoves) {
        const d2From = deltaBySq.get(m2.from);
        const d2To = deltaBySq.get(m2.to);
        if (!d2From || !d2To) continue;
        if (d2From.score < 8 || d2To.score < 8) continue;

        const affected = new Set([
          ...this._affectedSquares(m1),
          ...this._affectedSquares(m2),
        ]);

        let affectedScore = 0;
        let unaffectedPenalty = 0;
        for (const [sq, d] of deltaBySq.entries()) {
          if (affected.has(sq)) {
            affectedScore += d.score;
          } else if (d.score > 9.5) {
            unaffectedPenalty += (d.score - 9.5) * 1.6;
          }
        }

        const totalScore = affectedScore / affected.size - unaffectedPenalty;
        if (!best || totalScore > best.totalScore) {
          if (best) secondScore = best.totalScore;
          best = {
            moves: [m1, m2],
            key: `${m1.from}${m1.to}${m1.promotion || ''}-${m2.from}${m2.to}${m2.promotion || ''}`,
            totalScore,
          };
        } else if (totalScore > secondScore) {
          secondScore = totalScore;
        }
      }
      clone.undo();
    }

    if (best && best.totalScore >= 13 && best.totalScore - secondScore >= 2.0) {
      return best;
    }
    return null;
  }

  _commitOrConfirm(key, moves, currentFeatures) {
    // Como a foto já roda a cada ~0.8s, 1ª detecção limpa seguida de confirmação rápida (ou imediata se intervalo >= 800ms)
    if (this.scanIntervalMs >= 750 || this.pendingKey === key) {
      this.baseline = currentFeatures;
      this.pendingKey = null;
      this.pendingStreak = 0;
      if (this.onMoveDetected) {
        this.onMoveDetected(moves, this.scanCount);
      }
      return;
    }

    this.pendingKey = key;
    this.pendingStreak = 1;
  }

  _affectedSquares(move) {
    const set = new Set([move.from, move.to]);
    if (move.flags.includes('k')) {
      const rank = move.color === 'w' ? '1' : '8';
      set.add(`h${rank}`);
      set.add(`f${rank}`);
    } else if (move.flags.includes('q')) {
      const rank = move.color === 'w' ? '1' : '8';
      set.add(`a${rank}`);
      set.add(`d${rank}`);
    }
    if (move.flags.includes('e')) {
      const capturedRank = move.color === 'w' ? '5' : '4';
      set.add(`${move.to[0]}${capturedRank}`);
    }
    return set;
  }

  /**
   * Leitura completa por IA neural (sob demanda para sincronizar partidas já em andamento).
   */
  async scanNeuralNow() {
    if (!this.isCapturing() || !this.rect) {
      throw new Error('Inicie a captura e marque os 2 cantos primeiro.');
    }

    await this.loadModel();

    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) throw new Error('Vídeo ainda não disponível.');

    const sx = Math.round(this.rect.x1 * vw);
    const sy = Math.round(this.rect.y1 * vh);
    const sw = Math.max(64, Math.round((this.rect.x2 - this.rect.x1) * vw));
    const sh = Math.max(64, Math.round((this.rect.y2 - this.rect.y1) * vh));

    this.cropCtx.imageSmoothingEnabled = true;
    this.cropCtx.imageSmoothingQuality = 'high';
    this.cropCtx.drawImage(this.video, sx, sy, sw, sh, 0, 0, 256, 256);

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
    this.syncBaseline();
    if (this.onBoardRecognized) {
      this.onBoardRecognized({
        placement,
        scanCount: ++this.scanCount,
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

    if (this.flipped) {
      basicFen = basicFen.split('').reverse().join('');
    }
    return basicFen;
  }
}

function ChessCtorFrom(chess) {
  const Ctor = chess.constructor;
  return new Ctor(chess.fen());
}
