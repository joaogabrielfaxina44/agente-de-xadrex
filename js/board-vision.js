const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

/**
 * Gerencia captura de tela/aba via getDisplayMedia, calibração 8x8 e
 * detecção automática de lances legais comparando deltas visuais nas 64 casas.
 * Roda 100% no cliente (Canvas 2D), sem servidores nem tokens.
 */
export class BoardVision {
  constructor({
    previewCanvas,
    onMoveDetected,
    onStatusChange,
    onCalibrationChange,
    onStreamEnded,
  }) {
    this.previewCanvas = previewCanvas;
    this.previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
    this.onMoveDetected = onMoveDetected;
    this.onStatusChange = onStatusChange;
    this.onCalibrationChange = onCalibrationChange;
    this.onStreamEnded = onStreamEnded;

    this.video = document.createElement('video');
    this.video.autoplay = true;
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:-9999px;';
    document.body.appendChild(this.video);

    this.workCanvas = document.createElement('canvas');
    this.workCtx = this.workCanvas.getContext('2d', { willReadFrequently: true });

    this.stream = null;
    this.rafId = null;
    this.detectTimer = null;
    this.autoDetect = true;
    this.flipped = false;

    // Coordenadas normalizadas (0..1) do tabuleiro no vídeo
    this.rect = this._loadRect();
    this.calibrationStep = 0; // 0 = pronto/ocioso, 1 = aguardando 1º canto, 2 = aguardando 2º canto
    this.tempCorner1 = null;
    this.hoverPoint = null;

    this.baseline = null;
    this.pendingMoveCandidate = null;
    this.pendingMoveStreak = 0;
    this.getChessState = null;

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
      // ignore storage errors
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

  setStateProvider(fn) {
    this.getChessState = fn;
  }

  setFlipped(flipped) {
    this.flipped = Boolean(flipped);
  }

  setAutoDetect(enabled) {
    this.autoDetect = Boolean(enabled);
    this.pendingMoveCandidate = null;
    this.pendingMoveStreak = 0;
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

    this._startPreviewLoop();
    this._startDetectionLoop();

    if (this.rect) {
      this.syncBaseline();
      this._emitStatus('Captura ativa! Grade carregada — monitorando lances.');
    } else {
      this.startCalibration();
    }
  }

  stopCapture() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.detectTimer) {
      clearInterval(this.detectTimer);
      this.detectTimer = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
    this.baseline = null;
    this.pendingMoveCandidate = null;
    this.pendingMoveStreak = 0;
  }

  startCalibration() {
    this.calibrationStep = 1;
    this.tempCorner1 = null;
    this.baseline = null;
    this.pendingMoveCandidate = null;
    this.pendingMoveStreak = 0;
    this._emitStatus('Clique no canto SUPERIOR ESQUERDO do tabuleiro na prévia.');
    if (this.onCalibrationChange) this.onCalibrationChange(this.rect, this.calibrationStep);
  }

  clearCalibration() {
    this.rect = null;
    this._saveRect();
    this.baseline = null;
    if (this.isCapturing()) {
      this.startCalibration();
    }
  }

  nudgeRect(dxNorm, dyNorm, dwNorm = 0) {
    if (!this.rect) return;
    this.rect = {
      x1: Math.max(0, Math.min(0.95, this.rect.x1 + dxNorm)),
      y1: Math.max(0, Math.min(0.95, this.rect.y1 + dyNorm)),
      x2: Math.max(0.05, Math.min(1, this.rect.x2 + dxNorm + dwNorm)),
      y2: Math.max(0.05, Math.min(1, this.rect.y2 + dyNorm + dwNorm)),
    };
    this._saveRect();
    this.syncBaseline();
  }

  syncBaseline() {
    if (!this.isCapturing() || !this.rect) return false;
    const features = this._extractBoardFeatures();
    if (!features) return false;
    this.baseline = features;
    this.pendingMoveCandidate = null;
    this.pendingMoveStreak = 0;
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

      // object-fit: contain math para mapear clique do canvas exatamente no vídeo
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
      if (!this.isCapturing()) return;
      if (this.calibrationStep === 0) return;

      const pt = toNormCoords(ev);
      if (this.calibrationStep === 1) {
        this.tempCorner1 = pt;
        this.calibrationStep = 2;
        this._emitStatus('Agora clique no canto INFERIOR DIREITO do tabuleiro.');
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
        this._emitStatus('Tabuleiro calibrado! Monitorando lances automaticamente.');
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

        // Desenha retângulo em andamento na calibração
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
    ctx.globalAlpha = 0.6;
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

  _startDetectionLoop() {
    this.detectTimer = setInterval(() => {
      if (!this.isCapturing() || !this.autoDetect || this.calibrationStep !== 0) return;
      if (!this.rect || !this.baseline || !this.getChessState) return;
      this._tickDetect();
    }, 240);
  }

  /**
   * Extrai características de todas as 64 casas com remoção de cor de fundo local,
   * tornando a leitura resistente a destaques amarelos/verdes de último lance.
   */
  _extractBoardFeatures() {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh || !this.rect) return null;

    const sx = Math.round(this.rect.x1 * vw);
    const sy = Math.round(this.rect.y1 * vh);
    const sw = Math.max(64, Math.round((this.rect.x2 - this.rect.x1) * vw));
    const sh = Math.max(64, Math.round((this.rect.y2 - this.rect.y1) * vh));

    // Normaliza todo o tabuleiro para 128x128 (cada casa = 16x16 px)
    const boardSize = 128;
    const sqSize = 16;
    if (this.workCanvas.width !== boardSize || this.workCanvas.height !== boardSize) {
      this.workCanvas.width = boardSize;
      this.workCanvas.height = boardSize;
    }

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

        // Estima cor de fundo usando os 4 cantos internos da casa (evita bordas externas e peça central)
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

        // Amostra região central 10x10 (px 3..12) subtraindo fundo local
        const fgVec = new Float32Array(100);
        const lumaPatch = new Float32Array(100);
        let energy = 0;
        let k = 0;

        for (let py = 3; py <= 12; py++) {
          for (let px = 3; px <= 12; px++) {
            const idx = ((baseY + py) * boardSize + (baseX + px)) * 4;
            const rr = data[idx];
            const gg = data[idx + 1];
            const bb = data[idx + 2];

            const diffBg = (Math.abs(rr - bgR) + Math.abs(gg - bgG) + Math.abs(bb - bgB)) / 3;
            fgVec[k] = diffBg;
            lumaPatch[k] = 0.299 * rr + 0.587 * gg + 0.114 * bb;
            energy += diffBg;
            k++;
          }
        }

        squares.set(sqName, {
          fgVec,
          lumaPatch,
          energy: energy / 100,
        });
      }
    }

    return squares;
  }

  _tickDetect() {
    const chess = this.getChessState();
    if (!chess || chess.isGameOver()) return;

    const current = this._extractBoardFeatures();
    if (!current) return;

    const legalMoves = chess.moves({ verbose: true });
    if (!legalMoves.length) return;

    // Calcula diferença visual por casa entre baseline e frame atual
    const deltaBySq = new Map();
    let significantlyChangedCount = 0;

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
        fgDiff,
        curEnergy: curFeat.energy,
        baseEnergy: baseFeat.energy,
      });

      if (score > 11) {
        significantlyChangedCount++;
      }
    }

    // Se nada mudou ou muitas casas estão cobertas (tooltip/popup), ignora
    if (significantlyChangedCount < 2 || significantlyChangedCount > 8) {
      this.pendingMoveCandidate = null;
      this.pendingMoveStreak = 0;
      return;
    }

    // Avalia cada lance legal para descobrir qual explica melhor as casas alteradas
    const scoredMoves = [];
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

      const fromDelta = deltaBySq.get(m.from);
      const toDelta = deltaBySq.get(m.to);
      if (!fromDelta || !toDelta) continue;

      // Casa de origem deve ter ficado vazia (energia atual bem menor que energia anterior)
      const emptiedBonus = fromDelta.baseEnergy - fromDelta.curEnergy;
      // Casa de destino deve conter peça (energia atual razoável)
      const occupiedBonus = Math.min(20, toDelta.curEnergy) * 0.6;

      // Penaliza se a casa de origem ainda parece cheia ou se o destino ficou totalmente vazio
      if (fromDelta.curEnergy > 14 && fromDelta.curEnergy > fromDelta.baseEnergy * 0.7) {
        continue;
      }

      const totalScore =
        affectedScore / affected.size +
        emptiedBonus * 0.55 +
        occupiedBonus -
        unaffectedPenalty;

      scoredMoves.push({
        move: m,
        key: `${m.from}${m.to}${m.promotion || ''}`,
        totalScore,
      });
    }

    if (!scoredMoves.length) {
      this.pendingMoveCandidate = null;
      this.pendingMoveStreak = 0;
      return;
    }

    scoredMoves.sort((a, b) => b.totalScore - a.totalScore);
    const best = scoredMoves[0];
    const second = scoredMoves[1];

    // Threshold mínimo e margem de confiança sobre o 2º candidato
    const margin = second ? best.totalScore - second.totalScore : best.totalScore;
    if (best.totalScore < 13 || margin < 2.2) {
      this.pendingMoveCandidate = null;
      this.pendingMoveStreak = 0;
      return;
    }

    // Exige confirmação em 2 leituras consecutivas (~240ms) para evitar ler durante animação
    if (this.pendingMoveCandidate === best.key) {
      this.pendingMoveStreak++;
    } else {
      this.pendingMoveCandidate = best.key;
      this.pendingMoveStreak = 1;
    }

    if (this.pendingMoveStreak >= 2) {
      this.baseline = current;
      this.pendingMoveCandidate = null;
      this.pendingMoveStreak = 0;
      if (this.onMoveDetected) {
        this.onMoveDetected(best.move);
      }
    }
  }

  _affectedSquares(move) {
    const set = new Set([move.from, move.to]);
    // Roque
    if (move.flags.includes('k')) {
      const rank = move.color === 'w' ? '1' : '8';
      set.add(`h${rank}`);
      set.add(`f${rank}`);
    } else if (move.flags.includes('q')) {
      const rank = move.color === 'w' ? '1' : '8';
      set.add(`a${rank}`);
      set.add(`d${rank}`);
    }
    // En passant
    if (move.flags.includes('e')) {
      const capturedRank = move.color === 'w' ? '5' : '4';
      set.add(`${move.to[0]}${capturedRank}`);
    }
    return set;
  }
}
