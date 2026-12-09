import { Chess } from '../vendor/chess.js';
import { BoardUI } from './board-ui.js';
import { StockfishClient, evalToWhitePercent, formatEvalLabel } from './engine.js';
import { BoardVision } from './board-vision.js';
import { FloatingAssistantWindow } from './pip-window.js';
import { PIECE_NAMES_PT, toPortugueseSan } from './pieces.js';

const PRESETS = {
  light: { movetime: 350, depth: 10, label: 'Leve' },
  moderate: { movetime: 1100, depth: 15, label: 'Moderado' },
  strong: { movetime: 2600, depth: 19, label: 'Forte' },
  mate: { movetime: 4500, depth: 22, label: 'Mate Rápido' },
};

const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

function expandPlacement(placement) {
  const rows = placement.split('/');
  if (rows.length !== 8) return null;
  const cells = [];
  for (const row of rows) {
    let count = 0;
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') {
        const n = Number(ch);
        for (let i = 0; i < n; i++) cells.push('');
        count += n;
      } else if ('KQRBNPkqrbnp'.includes(ch)) {
        cells.push(ch);
        count++;
      } else {
        return null;
      }
    }
    if (count !== 8) return null;
  }
  return cells;
}

function isPlausiblePlacement(placement) {
  const cells = expandPlacement(placement);
  if (!cells) return false;
  let wK = 0;
  let bK = 0;
  for (let i = 0; i < 64; i++) {
    const p = cells[i];
    if (p === 'K') wK++;
    if (p === 'k') bK++;
    // Não pode haver peão na 1ª ou 8ª fileira
    if ((i < 8 || i >= 56) && (p === 'P' || p === 'p')) return false;
  }
  return wK === 1 && bK === 1;
}

function inferCastlingRights(cells) {
  let rights = '';
  if (cells[60] === 'K' && cells[63] === 'R') rights += 'K';
  if (cells[60] === 'K' && cells[56] === 'R') rights += 'Q';
  if (cells[4] === 'k' && cells[7] === 'r') rights += 'k';
  if (cells[4] === 'k' && cells[0] === 'r') rights += 'q';
  return rights || '-';
}

function inferTurnFromDiff(prevPlacement, nextPlacement, fallbackTurn) {
  if (!prevPlacement) return fallbackTurn;
  const prev = expandPlacement(prevPlacement);
  const next = expandPlacement(nextPlacement);
  if (!prev || !next) return fallbackTurn;

  let whiteMoved = 0;
  let blackMoved = 0;
  for (let i = 0; i < 64; i++) {
    if (prev[i] === next[i]) continue;
    // Se uma peça branca saiu da casa i (ficou vazia)
    if (prev[i] && prev[i] === prev[i].toUpperCase() && next[i] === '') whiteMoved++;
    // Se uma peça preta saiu da casa i (ficou vazia)
    if (prev[i] && prev[i] === prev[i].toLowerCase() && next[i] === '') blackMoved++;
  }

  if (blackMoved > whiteMoved) return 'w'; // Pretas acabaram de jogar -> vez das Brancas
  if (whiteMoved > blackMoved) return 'b'; // Brancas acabaram de jogar -> vez das Pretas
  return fallbackTurn;
}

class ChessAgentApp {
  constructor() {
    this.chess = new Chess();
    this.playerSide = 'w'; // 'w' | 'b' | 'all'
    this.orientation = 'w';
    this.presetKey = 'moderate';
    this.multiPV = 3;

    this.lastMove = null;
    this.latestAnalysis = null;
    this.lastScanInfo = '';

    this.analyzer = new StockfishClient('engine/stockfish-19-lite-single.js');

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
      visionPill: document.getElementById('vision-status-pill'),
      visionPillText: document.getElementById('vision-status-text'),
      openPipBtn: document.getElementById('btn-open-pip'),

      tabCaptureBtn: document.getElementById('tab-btn-capture'),
      tabBoardBtn: document.getElementById('tab-btn-board'),
      paneCapture: document.getElementById('pane-capture'),
      paneBoard: document.getElementById('pane-board'),

      mainEvalBar: document.getElementById('main-eval-bar'),
      mainEvalFill: document.getElementById('main-eval-fill'),
      mainBoard: document.getElementById('main-board'),

      undoBtn: document.getElementById('btn-undo'),
      flipBtn: document.getElementById('btn-flip'),
      resetBtn: document.getElementById('btn-reset'),
      copyFenBtn: document.getElementById('btn-copy-fen'),
      forceMyTurnBtn: document.getElementById('btn-force-my-turn'),

      startCaptureBtn: document.getElementById('btn-start-capture'),
      stopCaptureBtn: document.getElementById('btn-stop-capture'),
      calibrateBtn: document.getElementById('btn-calibrate'),
      scanNowBtn: document.getElementById('btn-scan-now'),
      autoDetectChk: document.getElementById('chk-auto-detect'),
      intervalSelect: document.getElementById('select-interval'),
      captureCanvas: document.getElementById('capture-canvas'),
      capturePlaceholder: document.getElementById('capture-placeholder'),
      captureStatus: document.getElementById('capture-status'),

      heroTurnBadge: document.getElementById('hero-turn-badge'),
      heroScoreBadge: document.getElementById('hero-score-badge'),
      heroSan: document.getElementById('hero-san'),
      heroUci: document.getElementById('hero-uci'),
      heroReason: document.getElementById('hero-reason'),
      heroTelemetry: document.getElementById('hero-telemetry'),
      pvList: document.getElementById('pv-list'),

      sideSelect: document.getElementById('select-side'),
      presetSelect: document.getElementById('select-preset'),
      multipvSelect: document.getElementById('select-multipv'),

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
      onScanNow: () => this.scanScreenNow(),
      onForceMyTurn: () => this.forceMyTurnAnalysis(),
      onFlip: () => this.flipBoard(),
    });

    this.vision = new BoardVision({
      previewCanvas: this.el.captureCanvas,
      onBoardRecognized: (event) => this._handleRecognizedBoard(event),
      onStatusChange: (msg, isWarn) => this._setCaptureStatus(msg, isWarn),
      onModelStateChange: (state, text) => this._setVisionPill(state, text),
      onCalibrationChange: (rect, step) => {
        this.el.scanNowBtn.disabled = !rect || step !== 0;
      },
      onStreamEnded: () => {
        this._updateCaptureUiState(false);
        this._setCaptureStatus('Captura encerrada.');
      },
    });

    this.analyzer.onReady = () => {
      this._setEnginePill('ready', 'Stockfish 19 pronto');
      this._triggerAnalysisIfNeeded();
    };
    this.analyzer.onError = (err) => {
      this._setEnginePill('error', 'Erro no Stockfish WASM');
      console.error('Erro Stockfish:', err);
    };
    this.analyzer.onUpdate = (snapshot) => {
      this.latestAnalysis = snapshot;
      this._renderRecommendation();
    };
    this.analyzer.onBestMove = (snapshot) => {
      this.latestAnalysis = snapshot;
      this._setEnginePill('ready', 'Stockfish 19 pronto');
      this._renderRecommendation();
    };
  }

  _bootEngine() {
    this._setEnginePill('loading', 'Carregando Stockfish 19...');
    this.analyzer.init().catch((err) => {
      this._setEnginePill('error', 'Falha no Web Worker (use HTTPS/GitHub Pages)');
      console.error(err);
    });
  }

  _bindEvents() {
    this.el.openPipBtn.addEventListener('click', async () => {
      if (this.floatingWin.isOpen()) {
        this.floatingWin.close();
        this.el.openPipBtn.textContent = '🪟 Abrir Janelinha Flutuante';
        return;
      }
      try {
        await this.floatingWin.open(() => {
          this.el.openPipBtn.textContent = '🪟 Abrir Janelinha Flutuante';
        });
        this.el.openPipBtn.textContent = '✖ Fechar Janelinha Flutuante';
        this._renderRecommendation();
      } catch (err) {
        alert(err.message || 'Não foi possível abrir a janelinha flutuante.');
      }
    });

    this.el.tabCaptureBtn.addEventListener('click', () => this._switchTab('capture'));
    this.el.tabBoardBtn.addEventListener('click', () => this._switchTab('board'));

    this.el.undoBtn.addEventListener('click', () => this.undoMove());
    this.el.flipBtn.addEventListener('click', () => this.flipBoard());
    this.el.resetBtn.addEventListener('click', () => this.resetGame());
    this.el.forceMyTurnBtn.addEventListener('click', () => this.forceMyTurnAnalysis());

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
      }
      this.latestAnalysis = null;
      this._refreshAll();
      this._triggerAnalysisIfNeeded();
      if (this.vision.isCapturing() && this.vision.rect) {
        this.vision.scanNow(true);
      }
    });

    this.el.presetSelect.addEventListener('change', (e) => {
      this.presetKey = e.target.value;
      this.latestAnalysis = null;
      this._triggerAnalysisIfNeeded(true);
    });

    this.el.multipvSelect.addEventListener('change', (e) => {
      this.multiPV = Number(e.target.value) || 1;
      this.latestAnalysis = null;
      this._triggerAnalysisIfNeeded(true);
    });

    this.el.intervalSelect.addEventListener('change', (e) => {
      this.vision.setScanInterval(Number(e.target.value) || 1000);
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

    this.el.scanNowBtn.addEventListener('click', () => this.scanScreenNow());

    this.el.autoDetectChk.addEventListener('change', (e) => {
      this.vision.setAutoDetect(e.target.checked);
    });
  }

  scanScreenNow() {
    if (!this.vision.isCapturing() || !this.vision.rect) {
      this._setCaptureStatus('Inicie a captura e marque os 2 cantos primeiro.', true);
      return;
    }
    this.vision.scanNow(true);
  }

  forceMyTurnAnalysis() {
    const desiredTurn = this.playerSide === 'b' ? 'b' : 'w';
    if (this.chess.turn() !== desiredTurn) {
      const parts = this.chess.fen().split(' ');
      parts[1] = desiredTurn;
      parts[3] = '-'; // limpa en passant se trocou turno manualmente
      try {
        this.chess.load(parts.join(' '));
      } catch {
        // se inválido (ex: rei adversário em xeque), mantém atual
      }
    }
    this.latestAnalysis = null;
    this._refreshAll();
    this._triggerAnalysisIfNeeded(true);
  }

  /**
   * Recebe a leitura real das 64 casas da foto tirada pela rede neural local.
   * Tenta casar com 1 lance legal, 2 lances legais (você + bot) ou sincronização direta por FEN.
   */
  _handleRecognizedBoard({ placement, changed, scanCount, timestamp }) {
    const timeStr = timestamp.toLocaleTimeString('pt-BR', { hour12: false });
    this.lastScanInfo = `Foto #${scanCount} (${timeStr})`;

    const currentPlacement = this.chess.fen().split(' ')[0];

    if (!isPlausiblePlacement(placement)) {
      this._setCaptureStatus(`Foto #${scanCount} (${timeStr}): quadro obstruído ou calibragem fora do tabuleiro — aguardando próxima foto.`, true);
      this._renderRecommendation();
      return;
    }

    if (placement === currentPlacement) {
      this._setCaptureStatus(`Foto #${scanCount} (${timeStr}): tabuleiro sincronizado.`);
      // Se ainda não analisamos esta posição e é a vez do usuário, dispara
      if (!this.latestAnalysis && this._shouldAnalyzeCurrentTurn()) {
        this._triggerAnalysisIfNeeded();
      } else {
        this._renderRecommendation();
      }
      return;
    }

    // 1) Verifica se equivale à posição inicial de uma nova partida
    if (placement === START_PLACEMENT) {
      this.chess.reset();
      this.lastMove = null;
      this.latestAnalysis = null;
      this._setCaptureStatus(`Foto #${scanCount} (${timeStr}): nova partida detectada na tela!`);
      this._refreshAll();
      this._triggerAnalysisIfNeeded();
      return;
    }

    // 2) Tenta casar com exatamente 1 lance legal a partir do estado atual
    const onePly = this._findMatchingLegalMove(this.chess, placement);
    if (onePly) {
      const res = this.chess.move(onePly);
      this.lastMove = { from: res.from, to: res.to };
      this.latestAnalysis = null;
      this._setCaptureStatus(`Foto #${scanCount} (${timeStr}): lance lido → ${toPortugueseSan(res.san)} (${res.from} → ${res.to})`);
      this._refreshAll();
      this._triggerAnalysisIfNeeded();
      return;
    }

    // 3) Tenta casar com 2 lances legais seguidos (ex: você jogou e o bot respondeu em < 1s)
    const twoPly = this._findMatchingTwoPly(this.chess, placement);
    if (twoPly) {
      const r1 = this.chess.move(twoPly[0]);
      const r2 = this.chess.move(twoPly[1]);
      this.lastMove = { from: r2.from, to: r2.to };
      this.latestAnalysis = null;
      this._setCaptureStatus(`Foto #${scanCount} (${timeStr}): 2 lances lidos → ${toPortugueseSan(r1.san)}, ${toPortugueseSan(r2.san)}`);
      this._refreshAll();
      this._triggerAnalysisIfNeeded();
      return;
    }

    // 4) Sincronização direta por FEN (ex: entrou no meio da partida ou pulou vários lances)
    const cells = expandPlacement(placement);
    const castling = inferCastlingRights(cells);
    const fallbackTurn = this.playerSide === 'b' ? 'b' : 'w';
    const guessedTurn = inferTurnFromDiff(changed ? currentPlacement : null, placement, fallbackTurn);
    const otherTurn = guessedTurn === 'w' ? 'b' : 'w';

    let loaded = false;
    for (const tryTurn of [guessedTurn, otherTurn]) {
      const candidateFen = `${placement} ${tryTurn} ${castling} - 0 1`;
      try {
        const probe = new Chess(candidateFen);
        this.chess = probe;
        loaded = true;
        break;
      } catch {
        // tenta o turno oposto caso o rei adversário estivesse em xeque
      }
    }

    if (loaded) {
      this.lastMove = null;
      this.latestAnalysis = null;
      this._setCaptureStatus(`Foto #${scanCount} (${timeStr}): posição lida diretamente da tela!`);
      this._refreshAll();
      this._triggerAnalysisIfNeeded();
    } else {
      this._setCaptureStatus(`Foto #${scanCount} (${timeStr}): leitura incerta (verifique os 2 cantos da grade).`, true);
    }
  }

  _findMatchingLegalMove(chess, targetPlacement) {
    const moves = chess.moves({ verbose: true });
    const clone = new Chess(chess.fen());
    for (const m of moves) {
      clone.move(m);
      if (clone.fen().split(' ')[0] === targetPlacement) {
        return m;
      }
      clone.undo();
    }
    return null;
  }

  _findMatchingTwoPly(chess, targetPlacement) {
    const curCells = expandPlacement(chess.fen().split(' ')[0]);
    const tgtCells = expandPlacement(targetPlacement);
    if (!curCells || !tgtCells) return null;

    // Filtra apenas primeiros lances cuja casa de origem mudou na imagem final (muito rápido)
    const files = 'abcdefgh';
    const sqToIdx = (sq) => (8 - Number(sq[1])) * 8 + files.indexOf(sq[0]);

    const firstMoves = chess.moves({ verbose: true }).filter((m) => {
      const idx = sqToIdx(m.from);
      return curCells[idx] !== tgtCells[idx];
    });

    const clone = new Chess(chess.fen());
    for (const m1 of firstMoves) {
      clone.move(m1);
      const secondMoves = clone.moves({ verbose: true });
      for (const m2 of secondMoves) {
        clone.move(m2);
        if (clone.fen().split(' ')[0] === targetPlacement) {
          return [m1, m2];
        }
        clone.undo();
      }
      clone.undo();
    }
    return null;
  }

  _shouldAnalyzeCurrentTurn() {
    if (this.chess.isGameOver()) return false;
    if (this.playerSide === 'all') return true;
    return this.chess.turn() === this.playerSide;
  }

  _triggerAnalysisIfNeeded(force = false) {
    if (this.chess.isGameOver()) {
      this.analyzer.stop();
      this._renderRecommendation();
      return;
    }

    if (!force && !this._shouldAnalyzeCurrentTurn()) {
      this.analyzer.stop();
      this.latestAnalysis = null;
      this._setEnginePill('ready', 'Aguardando sua vez...');
      this._renderRecommendation();
      return;
    }

    const preset = PRESETS[this.presetKey] || PRESETS.moderate;
    this._setEnginePill('thinking', `Analisando (${preset.label} • Top ${this.multiPV})...`);
    this.analyzer.analyze(this.chess.fen(), {
      movetime: preset.movetime,
      depth: preset.depth,
      multiPV: this.multiPV,
    });
  }

  _switchTab(tab) {
    const isCapture = tab === 'capture';
    this.el.tabCaptureBtn.classList.toggle('active', isCapture);
    this.el.tabBoardBtn.classList.toggle('active', !isCapture);
    this.el.paneCapture.classList.toggle('hidden', !isCapture);
    this.el.paneBoard.classList.toggle('hidden', isCapture);
  }

  _updateCaptureUiState(active) {
    this.el.captureCanvas.classList.toggle('hidden', !active);
    this.el.capturePlaceholder.classList.toggle('hidden', active);
    this.el.startCaptureBtn.disabled = active;
    this.el.stopCaptureBtn.disabled = !active;
    this.el.calibrateBtn.disabled = !active;
    this.el.scanNowBtn.disabled = !active || !this.vision.rect;
  }

  _setCaptureStatus(msg, isWarn = false) {
    this.el.captureStatus.textContent = msg;
    this.el.captureStatus.classList.toggle('warn', Boolean(isWarn));
  }

  _setEnginePill(state, text) {
    this.el.enginePill.className = `status-pill ${state}`;
    this.el.enginePillText.textContent = text;
  }

  _setVisionPill(state, text) {
    this.el.visionPill.className = `status-pill ${state}`;
    this.el.visionPillText.textContent = text;
  }

  _applyMove(moveObj) {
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
    this._triggerAnalysisIfNeeded();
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
    this._refreshAll();
    this._triggerAnalysisIfNeeded();
  }

  flipBoard() {
    this.orientation = this.orientation === 'w' ? 'b' : 'w';
    this.boardUI.setOrientation(this.orientation);
    this.vision.setFlipped(this.orientation === 'b');
    this._refreshAll();
    if (this.vision.isCapturing() && this.vision.rect) {
      this.vision.scanNow(true);
    }
  }

  resetGame() {
    this.chess.reset();
    this.lastMove = null;
    this.latestAnalysis = null;
    this.boardUI.clearSelection();
    this._refreshAll();
    this._triggerAnalysisIfNeeded();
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
    this._refreshAll();
    this._triggerAnalysisIfNeeded();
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
        reasons.push(`Mate em ${primaryLine.sideMate} lance${primaryLine.sideMate > 1 ? 's' : ''}!`);
      } else {
        reasons.push(`Defesa contra mate em ${Math.abs(primaryLine.sideMate)}`);
      }
    }

    if (clone.isCheckmate()) {
      reasons.push('Xeque-mate imediato!');
    } else if (clone.inCheck()) {
      reasons.push('Xeque');
    }

    if (played.captured) {
      reasons.push(`Captura ${PIECE_NAMES_PT[played.captured] || 'peça'} em ${played.to}`);
    } else if (played.flags.includes('k')) {
      reasons.push('Roque pequeno');
    } else if (played.flags.includes('q')) {
      reasons.push('Roque grande');
    } else if (played.promotion) {
      reasons.push(`Promove para ${PIECE_NAMES_PT[played.promotion] || 'Dama'}`);
    } else if (reasons.length === 0) {
      reasons.push(`${pieceLabel} de ${played.from} para ${played.to}`);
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
      this.el.movesLog.textContent = 'Posição pronta. Selecione a aba do jogo e marque os 2 cantos do tabuleiro.';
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
    const preset = PRESETS[this.presetKey] || PRESETS.moderate;

    let turnText = turn === 'w' ? 'Vez das Brancas' : 'Vez das Pretas';
    if (isOver) {
      if (this.chess.isCheckmate()) {
        turnText = `Xeque-mate! ${turn === 'w' ? 'Pretas venceram' : 'Brancas venceram'}`;
      } else {
        turnText = 'Empate / Fim de jogo';
      }
    } else if (this.playerSide !== 'all') {
      turnText = isYourTurn ? 'SUA VEZ — Jogue!' : 'Vez do adversário';
    }

    this.el.heroTurnBadge.textContent = turnText;
    this.el.heroTurnBadge.classList.toggle('your-turn', isYourTurn);

    if (isOver) {
      this.boardUI.render(this.chess, this.lastMove, []);
      this.el.heroSan.textContent = 'Fim';
      this.el.heroUci.textContent = '--';
      this.el.heroReason.textContent = turnText;
      this.el.heroTelemetry.textContent = '';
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
        altLines: [],
        telemetryText: '',
        scanInfoText: this.lastScanInfo,
      });
      return;
    }

    const snap = this.latestAnalysis && this.latestAnalysis.fen === this.chess.fen()
      ? this.latestAnalysis
      : null;

    if (!isYourTurn && !snap) {
      this.boardUI.render(this.chess, this.lastMove, []);
      this.el.heroSan.textContent = 'Aguardando';
      this.el.heroUci.textContent = '-- → --';
      this.el.heroReason.textContent = 'Esperando o adversário jogar na tela capturada...';
      this.el.heroTelemetry.textContent = `Modo: ${preset.label} • Top ${this.multiPV}`;
      this.el.heroScoreBadge.textContent = '...';
      this.el.heroScoreBadge.classList.remove('mate');
      this.el.pvList.innerHTML = '';

      this.floatingWin.update({
        chess: this.chess,
        lastMove: this.lastMove,
        arrows: [],
        orientation: this.orientation,
        turnText,
        isYourTurn: false,
        bestSan: 'Aguardando',
        bestUciArrows: '-- → --',
        evalText: '...',
        isMate: false,
        whitePercent: 50,
        reason: 'Vez do adversário...',
        altLines: [],
        telemetryText: `${preset.label} • Top ${this.multiPV}`,
        scanInfoText: this.lastScanInfo,
      });
      return;
    }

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

    const depthStr = primary ? `Prof. ${primary.depth}/${preset.depth}` : `Prof. --/${preset.depth}`;
    const timeStr = snap ? `${(snap.elapsedMs / 1000).toFixed(2)}s` : '';
    const npsStr = primary && primary.nps ? `${Math.round(primary.nps / 1000)}k nós/s` : '';
    const telemetryText = [preset.label, depthStr, timeStr, npsStr].filter(Boolean).join(' • ');

    this.el.heroSan.textContent = desc.san;
    this.el.heroUci.textContent = desc.arrowsText;
    this.el.heroReason.textContent = desc.reason || 'Calculando melhor jogada...';
    this.el.heroTelemetry.textContent = telemetryText;
    this.el.heroScoreBadge.textContent = evalText;
    this.el.heroScoreBadge.classList.toggle('mate', isMate);

    this.el.mainEvalBar.classList.toggle('flipped', this.orientation === 'b');
    this.el.mainEvalFill.style.height = `${whitePct}%`;

    this.el.pvList.innerHTML = '';
    const altLinesForPip = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const mObj = this._uciToMoveObj(line.move);
      const pvText = this._formatPvLineSan(line.pv, 5);
      const firstMove = pvText.split(' ')[0] || line.move;
      const lineEval = formatEvalLabel(line.whiteCp, line.whiteMate);
      const uciArrows = mObj ? `${mObj.from}→${mObj.to}` : line.move;

      if (i > 0) {
        altLinesForPip.push({
          rank: i + 1,
          san: firstMove,
          uciArrows,
          evalText: lineEval,
        });
      }

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'pv-item';
      item.style.width = '100%';
      item.style.textAlign = 'left';
      item.style.cursor = 'pointer';
      const rankColor = i === 0 ? '#10b981' : i === 1 ? '#38bdf8' : '#f59e0b';
      item.innerHTML = `
        <span class="pv-left">
          <span class="pv-rank" style="color:${rankColor};">#${i + 1}</span>
          <span class="pv-move">${firstMove}</span>
          <span class="pv-line">${pvText}</span>
        </span>
        <span class="pv-score">${lineEval}</span>
      `;
      item.addEventListener('click', () => {
        if (mObj) this._applyMove(mObj);
      });
      this.el.pvList.appendChild(item);
    }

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
      altLines: altLinesForPip,
      telemetryText: `${preset.label} • ${depthStr}`,
      scanInfoText: this.lastScanInfo,
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__chessAgent = new ChessAgentApp();
});
