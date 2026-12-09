import { Chess } from '../vendor/chess.js';
import { BoardUI } from './board-ui.js';
import { StockfishClient, evalToWhitePercent, formatEvalLabel } from './engine.js';
import { BoardVision } from './board-vision.js';
import { FloatingAssistantWindow } from './pip-window.js';
import { PIECE_NAMES_PT, toPortugueseSan } from './pieces.js';

const PRESETS = {
  fast: { movetime: 450, depth: 14, label: 'Rápido' },
  balanced: { movetime: 1000, depth: 17, label: 'Equilibrado' },
  deep: { movetime: 2400, depth: 20, label: 'Máximo / Mate Rápido' },
};

class ChessAgentApp {
  constructor() {
    this.chess = new Chess();
    this.playerSide = 'all'; // 'w' | 'b' | 'all'
    this.orientation = 'w';
    this.presetKey = 'balanced';
    this.multiPV = 3;
    this.sparringEnabled = false;
    this.sparringSkill = 6;

    this.lastMove = null;
    this.latestAnalysis = null;
    this.botThinking = false;

    this.analyzer = new StockfishClient('engine/stockfish-19-lite-single.js');
    this.sparringBot = null;

    this._cacheElements();
    this._initComponents();
    this._bindEvents();
    this._bootEngine();
    this._refreshAll();
  }

  _cacheElements() {
    this.el = {
      enginePill: document.getElementById('engine-status-pill'),
      enginePillText: document.getElementById('engine-status-text'),
      openPipBtn: document.getElementById('btn-open-pip'),

      tabBoardBtn: document.getElementById('tab-btn-board'),
      tabCaptureBtn: document.getElementById('tab-btn-capture'),
      paneBoard: document.getElementById('pane-board'),
      paneCapture: document.getElementById('pane-capture'),

      mainEvalBar: document.getElementById('main-eval-bar'),
      mainEvalFill: document.getElementById('main-eval-fill'),
      mainBoard: document.getElementById('main-board'),

      undoBtn: document.getElementById('btn-undo'),
      flipBtn: document.getElementById('btn-flip'),
      resetBtn: document.getElementById('btn-reset'),
      copyFenBtn: document.getElementById('btn-copy-fen'),

      startCaptureBtn: document.getElementById('btn-start-capture'),
      stopCaptureBtn: document.getElementById('btn-stop-capture'),
      calibrateBtn: document.getElementById('btn-calibrate'),
      syncBaselineBtn: document.getElementById('btn-sync-baseline'),
      autoDetectChk: document.getElementById('chk-auto-detect'),
      captureCanvas: document.getElementById('capture-canvas'),
      capturePlaceholder: document.getElementById('capture-placeholder'),
      captureStatus: document.getElementById('capture-status'),

      heroTurnBadge: document.getElementById('hero-turn-badge'),
      heroScoreBadge: document.getElementById('hero-score-badge'),
      heroSan: document.getElementById('hero-san'),
      heroUci: document.getElementById('hero-uci'),
      heroReason: document.getElementById('hero-reason'),
      pvList: document.getElementById('pv-list'),

      sideSelect: document.getElementById('select-side'),
      presetSelect: document.getElementById('select-preset'),
      multipvSelect: document.getElementById('select-multipv'),

      sparringChk: document.getElementById('chk-sparring'),
      sparringRange: document.getElementById('range-sparring-skill'),
      sparringLabel: document.getElementById('sparring-skill-label'),

      fenInput: document.getElementById('input-fen'),
      loadFenBtn: document.getElementById('btn-load-fen'),
      movesLog: document.getElementById('moves-log'),
    };
  }

  _initComponents() {
    this.boardUI = new BoardUI(this.el.mainBoard, {
      interactive: true,
      onUserMove: (moveObj) => this._applyMove(moveObj),
    });

    this.floatingWin = new FloatingAssistantWindow({
      onUndo: () => this.undoMove(),
      onFlip: () => this.flipBoard(),
      onReset: () => this.resetGame(),
    });

    this.vision = new BoardVision({
      previewCanvas: this.el.captureCanvas,
      onMoveDetected: (detectedMove) => {
        const applied = this._applyMove({
          from: detectedMove.from,
          to: detectedMove.to,
          promotion: detectedMove.promotion,
        });
        if (applied) {
          this._setCaptureStatus(`Lance detectado na tela: ${toPortugueseSan(applied.san)} (${applied.from} → ${applied.to})`);
        }
      },
      onStatusChange: (msg, isWarn) => this._setCaptureStatus(msg, isWarn),
      onCalibrationChange: (rect, step) => {
        this.el.syncBaselineBtn.disabled = !rect || step !== 0;
      },
      onStreamEnded: () => {
        this._updateCaptureUiState(false);
        this._setCaptureStatus('Captura encerrada.');
      },
    });
    this.vision.setStateProvider(() => this.chess);

    this.analyzer.onReady = () => {
      this._setEnginePill('ready', 'Stockfish 19 pronto (0 tokens)');
      this._triggerAnalysis();
    };
    this.analyzer.onError = (err) => {
      this._setEnginePill('error', 'Erro ao iniciar Stockfish WASM');
      console.error('Erro Stockfish:', err);
    };
    this.analyzer.onUpdate = (snapshot) => {
      this.latestAnalysis = snapshot;
      this._renderRecommendation();
    };
    this.analyzer.onBestMove = (snapshot) => {
      this.latestAnalysis = snapshot;
      this._setEnginePill('ready', 'Stockfish 19 pronto (0 tokens)');
      this._renderRecommendation();
    };
  }

  _bootEngine() {
    this._setEnginePill('loading', 'Carregando Stockfish 19 WASM...');
    this.analyzer.init().catch((err) => {
      this._setEnginePill('error', 'Falha no Web Worker (use HTTP/GitHub Pages)');
      console.error(err);
    });
  }

  _bindEvents() {
    this.el.openPipBtn.addEventListener('click', async () => {
      if (this.floatingWin.isOpen()) {
        this.floatingWin.close();
        this.el.openPipBtn.textContent = '🪟 Abrir Abinha Flutuante';
        return;
      }
      try {
        await this.floatingWin.open(() => {
          this.el.openPipBtn.textContent = '🪟 Abrir Abinha Flutuante';
        });
        this.el.openPipBtn.textContent = '✖ Fechar Abinha Flutuante';
        this._renderRecommendation();
      } catch (err) {
        alert(err.message || 'Não foi possível abrir a abinha flutuante.');
      }
    });

    this.el.tabBoardBtn.addEventListener('click', () => this._switchTab('board'));
    this.el.tabCaptureBtn.addEventListener('click', () => this._switchTab('capture'));

    this.el.undoBtn.addEventListener('click', () => this.undoMove());
    this.el.flipBtn.addEventListener('click', () => this.flipBoard());
    this.el.resetBtn.addEventListener('click', () => this.resetGame());

    this.el.copyFenBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(this.chess.fen());
        this.el.copyFenBtn.textContent = '✓ FEN copiado';
        setTimeout(() => {
          this.el.copyFenBtn.textContent = '📋 Copiar FEN';
        }, 1500);
      } catch {
        this.el.fenInput.select();
      }
    });

    this.el.loadFenBtn.addEventListener('click', () => this._loadFenOrPgn());

    this.el.sideSelect.addEventListener('change', (e) => {
      this.playerSide = e.target.value;
      if (this.playerSide === 'w' || this.playerSide === 'b') {
        this.orientation = this.playerSide;
        this.boardUI.setOrientation(this.orientation);
        this.vision.setFlipped(this.orientation === 'b');
        if (this.vision.isCapturing()) this.vision.syncBaseline();
      }
      this._refreshAll();
      this._maybeTriggerSparringBot();
    });

    this.el.presetSelect.addEventListener('change', (e) => {
      this.presetKey = e.target.value;
      this._triggerAnalysis();
    });

    this.el.multipvSelect.addEventListener('change', (e) => {
      this.multiPV = Number(e.target.value) || 3;
      this._triggerAnalysis();
    });

    this.el.sparringChk.addEventListener('change', (e) => {
      this.sparringEnabled = e.target.checked;
      if (this.sparringEnabled) {
        if (this.playerSide === 'all') {
          this.playerSide = this.orientation;
          this.el.sideSelect.value = this.playerSide;
        }
        this._ensureSparringBot();
        this._maybeTriggerSparringBot();
      } else {
        this.botThinking = false;
        if (this.sparringBot) {
          this.sparringBot.stop();
        }
      }
    });

    this.el.sparringRange.addEventListener('input', (e) => {
      this.sparringSkill = Number(e.target.value);
      const approxElo = Math.round(800 + this.sparringSkill * 110);
      this.el.sparringLabel.textContent = `Nível ${this.sparringSkill}/20 (~${approxElo} Elo)`;
      if (this.sparringBot) {
        this.sparringBot.setSkillLevel(this.sparringSkill);
      }
    });

    this.el.startCaptureBtn.addEventListener('click', async () => {
      try {
        await this.vision.startCapture();
        this._updateCaptureUiState(true);
      } catch (err) {
        this._setCaptureStatus(err.message || 'Captura cancelada.', true);
      }
    });

    this.el.stopCaptureBtn.addEventListener('click', () => {
      this.vision.stopCapture();
      this._updateCaptureUiState(false);
      this._setCaptureStatus('Captura parada.');
    });

    this.el.calibrateBtn.addEventListener('click', () => {
      if (this.vision.isCapturing()) {
        this.vision.startCalibration();
      }
    });

    this.el.syncBaselineBtn.addEventListener('click', () => {
      if (this.vision.syncBaseline()) {
        this._setCaptureStatus('Referência visual ressincronizada com a posição atual.');
      }
    });

    this.el.autoDetectChk.addEventListener('change', (e) => {
      this.vision.setAutoDetect(e.target.checked);
    });
  }

  _switchTab(tab) {
    const isBoard = tab === 'board';
    this.el.tabBoardBtn.classList.toggle('active', isBoard);
    this.el.tabCaptureBtn.classList.toggle('active', !isBoard);
    this.el.paneBoard.classList.toggle('hidden', !isBoard);
    this.el.paneCapture.classList.toggle('hidden', isBoard);
  }

  _updateCaptureUiState(active) {
    this.el.captureCanvas.classList.toggle('hidden', !active);
    this.el.capturePlaceholder.classList.toggle('hidden', active);
    this.el.startCaptureBtn.disabled = active;
    this.el.stopCaptureBtn.disabled = !active;
    this.el.calibrateBtn.disabled = !active;
    this.el.syncBaselineBtn.disabled = !active || !this.vision.rect;
  }

  _setCaptureStatus(msg, isWarn = false) {
    this.el.captureStatus.textContent = msg;
    this.el.captureStatus.classList.toggle('warn', Boolean(isWarn));
  }

  _setEnginePill(state, text) {
    this.el.enginePill.className = `status-pill ${state}`;
    this.el.enginePillText.textContent = text;
  }

  _ensureSparringBot() {
    if (this.sparringBot) return this.sparringBot;
    this.sparringBot = new StockfishClient('engine/stockfish-19-lite-single.js');
    this.sparringBot.onReady = () => {
      this.sparringBot.setSkillLevel(this.sparringSkill);
    };
    this.sparringBot.onBestMove = (snap) => {
      this.botThinking = false;
      if (!this.sparringEnabled || !snap.bestMove) return;
      if (snap.fen !== this.chess.fen()) return;
      const moveObj = this._uciToMoveObj(snap.bestMove);
      if (moveObj) {
        this._applyMove(moveObj, { fromBot: true });
      }
    };
    this.sparringBot.init();
    return this.sparringBot;
  }

  _maybeTriggerSparringBot() {
    if (!this.sparringEnabled || this.chess.isGameOver()) return;
    const botColor = this.playerSide === 'w' ? 'b' : this.playerSide === 'b' ? 'w' : null;
    if (!botColor || this.chess.turn() !== botColor || this.botThinking) return;

    this.botThinking = true;
    this._ensureSparringBot();
    this.sparringBot.setSkillLevel(this.sparringSkill);
    setTimeout(() => {
      if (!this.sparringEnabled || this.chess.isGameOver() || this.chess.turn() !== botColor) {
        this.botThinking = false;
        return;
      }
      this.sparringBot.analyze(this.chess.fen(), { movetime: 420, depth: 12, multiPV: 1 });
    }, 280);
  }

  _applyMove(moveObj, { fromBot = false } = {}) {
    let result = null;
    try {
      result = this.chess.move(moveObj);
    } catch {
      return null;
    }
    if (!result) return null;

    this.lastMove = { from: result.from, to: result.to };
    this.latestAnalysis = null;
    this.boardUI.clearSelection();
    this._refreshAll();
    this._triggerAnalysis();

    if (!fromBot) {
      this._maybeTriggerSparringBot();
    }
    return result;
  }

  undoMove() {
    const undone = this.chess.undo();
    if (!undone) return;
    const hist = this.chess.history({ verbose: true });
    const prev = hist[hist.length - 1];
    this.lastMove = prev ? { from: prev.from, to: prev.to } : null;
    this.latestAnalysis = null;
    this.boardUI.clearSelection();
    if (this.vision.isCapturing()) {
      this.vision.syncBaseline();
    }
    this._refreshAll();
    this._triggerAnalysis();
  }

  flipBoard() {
    this.orientation = this.orientation === 'w' ? 'b' : 'w';
    this.boardUI.setOrientation(this.orientation);
    this.vision.setFlipped(this.orientation === 'b');
    if (this.vision.isCapturing()) {
      this.vision.syncBaseline();
    }
    this._refreshAll();
  }

  resetGame() {
    this.chess.reset();
    this.lastMove = null;
    this.latestAnalysis = null;
    this.botThinking = false;
    this.boardUI.clearSelection();
    if (this.vision.isCapturing()) {
      this.vision.syncBaseline();
    }
    this._refreshAll();
    this._triggerAnalysis();
    this._maybeTriggerSparringBot();
  }

  _loadFenOrPgn() {
    const text = (this.el.fenInput.value || '').trim();
    if (!text) return;

    const test = new Chess();
    let loaded = false;
    try {
      test.load(text);
      loaded = true;
    } catch {
      try {
        test.loadPgn(text);
        loaded = true;
      } catch {
        loaded = false;
      }
    }

    if (!loaded) {
      alert('FEN ou PGN inválido.');
      return;
    }

    this.chess = test;
    const hist = this.chess.history({ verbose: true });
    const prev = hist[hist.length - 1];
    this.lastMove = prev ? { from: prev.from, to: prev.to } : null;
    this.latestAnalysis = null;
    this.boardUI.clearSelection();
    if (this.vision.isCapturing()) {
      this.vision.syncBaseline();
    }
    this._refreshAll();
    this._triggerAnalysis();
    this._maybeTriggerSparringBot();
  }

  _triggerAnalysis() {
    if (this.chess.isGameOver()) {
      this.analyzer.stop();
      this._renderRecommendation();
      return;
    }

    const preset = PRESETS[this.presetKey] || PRESETS.balanced;
    this._setEnginePill('thinking', 'Analisando melhor lance...');
    this.analyzer.analyze(this.chess.fen(), {
      movetime: preset.movetime,
      depth: preset.depth,
      multiPV: this.multiPV,
    });
  }

  _uciToMoveObj(uci) {
    if (!uci || uci.length < 4) return null;
    return {
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    };
  }

  _describeMove(uciMove, primaryLine) {
    const moveObj = this._uciToMoveObj(uciMove);
    if (!moveObj) return { san: '--', arrowsText: '-- → --', reason: '' };

    const clone = new Chess(this.chess.fen());
    let played = null;
    try {
      played = clone.move(moveObj);
    } catch {
      return { san: uciMove, arrowsText: `${moveObj.from} → ${moveObj.to}`, reason: '' };
    }

    const sanPt = toPortugueseSan(played.san);
    const pieceLabel = PIECE_NAMES_PT[played.piece] || 'Peça';
    const reasons = [];

    if (primaryLine && primaryLine.sideMate !== null) {
      if (primaryLine.sideMate > 0) {
        reasons.push(`Mate forçado mais rápido em ${primaryLine.sideMate} lance${primaryLine.sideMate > 1 ? 's' : ''}!`);
      } else {
        reasons.push(`Evita mate imediato (mate adversário em ${Math.abs(primaryLine.sideMate)})`);
      }
    }

    if (clone.isCheckmate()) {
      reasons.push('Xeque-mate imediato!');
    } else if (clone.inCheck()) {
      reasons.push('Aplica xeque');
    }

    if (played.captured) {
      reasons.push(`${pieceLabel} captura ${PIECE_NAMES_PT[played.captured] || 'peça'} em ${played.to}`);
    } else if (played.flags.includes('k')) {
      reasons.push('Roque pequeno (segurança do rei)');
    } else if (played.flags.includes('q')) {
      reasons.push('Roque grande (segurança do rei)');
    } else if (played.promotion) {
      reasons.push(`Promove peão para ${PIECE_NAMES_PT[played.promotion] || 'Dama'}`);
    } else if (reasons.length === 0) {
      reasons.push(`Mover ${pieceLabel.toLowerCase()} de ${played.from} para ${played.to}`);
    }

    return {
      san: sanPt,
      arrowsText: `${played.from} → ${played.to}`,
      reason: reasons.join(' • '),
    };
  }

  _formatPvLineSan(pvMoves, maxPlies = 5) {
    const clone = new Chess(this.chess.fen());
    const out = [];
    for (const uci of pvMoves.slice(0, maxPlies)) {
      const m = this._uciToMoveObj(uci);
      if (!m) break;
      try {
        const res = clone.move(m);
        out.push(toPortugueseSan(res.san));
      } catch {
        break;
      }
    }
    return out.join(' ');
  }

  _refreshAll() {
    this.el.fenInput.value = this.chess.fen();
    this._renderMovesLog();
    this._renderRecommendation();
  }

  _renderMovesLog() {
    const history = this.chess.history();
    if (!history.length) {
      this.el.movesLog.textContent = 'Partida na posição inicial. Mova no tabuleiro ou inicie a captura de tela.';
      return;
    }

    const pairs = [];
    for (let i = 0; i < history.length; i += 2) {
      const num = Math.floor(i / 2) + 1;
      const w = toPortugueseSan(history[i]);
      const b = history[i + 1] ? toPortugueseSan(history[i + 1]) : '';
      pairs.push(`${num}. ${w}${b ? ' ' + b : ''}`);
    }
    this.el.movesLog.textContent = pairs.join('   ');
    this.el.movesLog.scrollTop = this.el.movesLog.scrollHeight;
  }

  _renderRecommendation() {
    const turn = this.chess.turn();
    const isOver = this.chess.isGameOver();
    const isYourTurn = !isOver && (this.playerSide === 'all' || this.playerSide === turn);

    let turnText = turn === 'w' ? 'Vez das Brancas' : 'Vez das Pretas';
    if (isOver) {
      if (this.chess.isCheckmate()) {
        turnText = `Xeque-mate! ${turn === 'w' ? 'Pretas venceram' : 'Brancas venceram'}`;
      } else {
        turnText = 'Empate / Fim de jogo';
      }
    } else if (this.playerSide !== 'all') {
      turnText = isYourTurn ? 'SUA VEZ — Jogue agora!' : 'Aguardando adversário...';
    }

    this.el.heroTurnBadge.textContent = turnText;
    this.el.heroTurnBadge.classList.toggle('your-turn', isYourTurn);

    if (isOver) {
      this.boardUI.render(this.chess, this.lastMove, []);
      this.el.heroSan.textContent = 'Fim';
      this.el.heroUci.textContent = '--';
      this.el.heroReason.textContent = turnText;
      this.el.heroScoreBadge.textContent = this.chess.isCheckmate() ? 'MATE' : '½-½';
      this.el.heroScoreBadge.classList.toggle('mate', this.chess.isCheckmate());
      this.el.pvList.innerHTML = '';

      const whitePct = this.chess.isCheckmate() ? (turn === 'w' ? 2 : 98) : 50;
      this.el.mainEvalBar.classList.toggle('flipped', this.orientation === 'b');
      this.el.mainEvalFill.style.height = `${whitePct}%`;

      this.floatingWin.update({
        chess: this.chess,
        lastMove: this.lastMove,
        arrows: [],
        orientation: this.orientation,
        turnText,
        isYourTurn: false,
        bestSan: 'Fim',
        bestUciArrows: '--',
        evalText: this.el.heroScoreBadge.textContent,
        isMate: this.chess.isCheckmate(),
        whitePercent: whitePct,
        reason: turnText,
        depth: null,
        altText: '',
      });
      return;
    }

    const snap = this.latestAnalysis && this.latestAnalysis.fen === this.chess.fen()
      ? this.latestAnalysis
      : null;
    const lines = snap ? snap.lines : [];
    const primary = lines[0] || null;
    const bestMoveUci = (snap && snap.bestMove) || (primary && primary.move) || null;

    const arrows = lines
      .map((line, idx) => {
        const m = this._uciToMoveObj(line.move);
        if (!m) return null;
        return { from: m.from, to: m.to, rank: idx + 1 };
      })
      .filter(Boolean);

    if (arrows.length === 0 && bestMoveUci) {
      const m = this._uciToMoveObj(bestMoveUci);
      if (m) arrows.push({ from: m.from, to: m.to, rank: 1 });
    }

    this.boardUI.render(this.chess, this.lastMove, arrows);

    const desc = this._describeMove(bestMoveUci, primary);
    const evalText = primary ? formatEvalLabel(primary.whiteCp, primary.whiteMate) : '0.00';
    const isMate = Boolean(primary && primary.whiteMate !== null);
    const whitePct = primary ? evalToWhitePercent(primary.whiteCp, primary.whiteMate) : 50;

    this.el.heroSan.textContent = desc.san;
    this.el.heroUci.textContent = desc.arrowsText;
    this.el.heroReason.textContent = desc.reason || 'Calculando melhor continuação...';
    this.el.heroScoreBadge.textContent = evalText;
    this.el.heroScoreBadge.classList.toggle('mate', isMate);

    this.el.mainEvalBar.classList.toggle('flipped', this.orientation === 'b');
    this.el.mainEvalFill.style.height = `${whitePct}%`;

    this.el.pvList.innerHTML = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const mObj = this._uciToMoveObj(line.move);
      const pvText = this._formatPvLineSan(line.pv, 5);
      const firstMove = pvText.split(' ')[0] || line.move;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'pv-item';
      item.style.width = '100%';
      item.style.textAlign = 'left';
      item.style.cursor = 'pointer';
      item.innerHTML = `
        <span class="pv-left">
          <span class="pv-rank">#${i + 1}</span>
          <span class="pv-move">${firstMove}</span>
          <span class="pv-line">${pvText}</span>
        </span>
        <span class="pv-score">${formatEvalLabel(line.whiteCp, line.whiteMate)}</span>
      `;
      item.addEventListener('click', () => {
        if (mObj) this._applyMove(mObj);
      });
      this.el.pvList.appendChild(item);
    }

    const altMoves = lines.slice(1, 3).map((l) => {
      const first = this._formatPvLineSan(l.pv, 1);
      return `${first} (${formatEvalLabel(l.whiteCp, l.whiteMate)})`;
    }).join(' • ');

    this.floatingWin.update({
      chess: this.chess,
      lastMove: this.lastMove,
      arrows,
      orientation: this.orientation,
      turnText,
      isYourTurn,
      bestSan: desc.san,
      bestUciArrows: desc.arrowsText,
      evalText,
      isMate,
      whitePercent: whitePct,
      reason: desc.reason || 'Calculando...',
      depth: primary ? primary.depth : null,
      altText: altMoves,
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__chessAgent = new ChessAgentApp();
});
