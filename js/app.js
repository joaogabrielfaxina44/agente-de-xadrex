import { Chess } from '../vendor/chess.js';
import { BoardUI } from './board-ui.js';
import { StockfishClient, evalToWhitePercent, formatEvalLabel, isStockfishSafeFen } from './engine.js';
import { BoardVision } from './board-vision.js';
import { FloatingAssistantWindow } from './pip-window.js';
import { PIECE_NAMES_PT, toPortugueseSan } from './pieces.js';

const PRESETS = {
  light: { movetime: 350, depth: 10, label: 'Leve' },
  moderate: { movetime: 1100, depth: 15, label: 'Moderado' },
  strong: { movetime: 2500, depth: 19, label: 'Forte' },
  mate: { movetime: 4500, depth: 23, label: 'Mate Rápido' },
};

const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const FILES = 'abcdefgh';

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

function isValidPlacement(placement) {
  return isStockfishSafeFen(`${placement} w - - 0 1`);
}

function inferCastlingRights(cells) {
  let rights = '';
  if (cells[60] === 'K' && cells[63] === 'R') rights += 'K';
  if (cells[60] === 'K' && cells[56] === 'R') rights += 'Q';
  if (cells[4] === 'k' && cells[7] === 'r') rights += 'k';
  if (cells[4] === 'k' && cells[0] === 'r') rights += 'q';
  return rights || '-';
}

function idxToSquare(idx) {
  const rank = 8 - Math.floor(idx / 8);
  const file = FILES[idx % 8];
  return `${file}${rank}`;
}

/**
 * Infere qual peça se moveu e de quem é o turno quando a leitura direta
 * salta para uma posição nova (ex: meio de jogo).
 */
function inferTurnAndMoveFromDiff(prevPlacement, nextPlacement, fallbackTurn) {
  if (!prevPlacement) return { turn: fallbackTurn, moveLabel: '' };
  const prev = expandPlacement(prevPlacement);
  const next = expandPlacement(nextPlacement);
  if (!prev || !next) return { turn: fallbackTurn, moveLabel: '' };

  const vanishedWhite = [];
  const vanishedBlack = [];
  const appearedWhite = [];
  const appearedBlack = [];

  for (let i = 0; i < 64; i++) {
    if (prev[i] === next[i]) continue;
    if (prev[i]) {
      if (prev[i] === prev[i].toUpperCase()) vanishedWhite.push({ sq: idxToSquare(i), piece: prev[i] });
      else vanishedBlack.push({ sq: idxToSquare(i), piece: prev[i] });
    }
    if (next[i]) {
      if (next[i] === next[i].toUpperCase()) appearedWhite.push({ sq: idxToSquare(i), piece: next[i] });
      else appearedBlack.push({ sq: idxToSquare(i), piece: next[i] });
    }
  }

  // Se uma peça preta saiu de uma casa e apareceu em outra -> Pretas jogaram -> Vez das Brancas
  if (appearedBlack.length > 0 && appearedWhite.length === 0) {
    const fromSq = vanishedBlack[0]?.sq;
    const toSq = appearedBlack[0]?.sq;
    return {
      turn: 'w',
      moveLabel: fromSq && toSq ? `${fromSq} → ${toSq}` : '',
      lastMove: fromSq && toSq ? { from: fromSq, to: toSq } : null,
    };
  }

  // Se uma peça branca saiu de uma casa e apareceu em outra -> Brancas jogaram -> Vez das Pretas
  if (appearedWhite.length > 0 && appearedBlack.length === 0) {
    const fromSq = vanishedWhite[0]?.sq;
    const toSq = appearedWhite[0]?.sq;
    return {
      turn: 'b',
      moveLabel: fromSq && toSq ? `${fromSq} → ${toSq}` : '',
      lastMove: fromSq && toSq ? { from: fromSq, to: toSq } : null,
    };
  }

  return { turn: fallbackTurn, moveLabel: '', lastMove: null };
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
    this.lastDetectedText = '';
    this.pendingDirectPlacement = null;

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
      openPipBtn: document.getElementById('btn-open-pip'),

      tabCaptureBtn: document.getElementById('tab-btn-capture'),
      tabBoardBtn: document.getElementById('tab-btn-board'),
      paneCapture: document.getElementById('pane-capture'),
      paneBoard: document.getElementById('pane-board'),

      mainEvalBar: document.getElementById('main-eval-bar'),
      mainEvalFill: document.getElementById('main-eval-fill'),
      mainBoard: document.getElementById('main-board'),

      flipBtn: document.getElementById('btn-flip'),
      resetBtn: document.getElementById('btn-reset'),
      forceMyTurnBtn: document.getElementById('btn-force-my-turn'),

      startCaptureBtn: document.getElementById('btn-start-capture'),
      stopCaptureBtn: document.getElementById('btn-stop-capture'),
      calibrateBtn: document.getElementById('btn-calibrate'),
      autoAlignBtn: document.getElementById('btn-auto-align'),
      learnPiecesBtn: document.getElementById('btn-learn-pieces'),
      captureResetBtn: document.getElementById('btn-capture-reset'),
      nudgeBtns: document.querySelectorAll('[data-nudge]'),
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
      heroMatePath: document.getElementById('hero-mate-path'),
      heroTelemetry: document.getElementById('hero-telemetry'),
      heroLastDetected: document.getElementById('hero-last-detected'),
      pvList: document.getElementById('pv-list'),

      sideSelect: document.getElementById('select-side'),
      presetSelect: document.getElementById('select-preset'),
      multipvSelect: document.getElementById('select-multipv'),
    };
  }

  _initComponents() {
    this.boardUI = new BoardUI(this.el.mainBoard, {
      interactive: true,
      onUserMove: (moveObj) => this._applyMove(moveObj),
    });

    this.floatingWin = new FloatingAssistantWindow({
      onForceMyTurn: () => this.forceMyTurnAnalysis(),
      onFlip: () => this.flipBoard(),
      onReset: () => this.resetGame(),
    });

    this.vision = new BoardVision({
      previewCanvas: this.el.captureCanvas,
      onFrameClassified: (payload) => this._handleClassifiedFrame(payload),
      onStatusChange: (msg, isWarn) => this._setCaptureStatus(msg, isWarn),
      onCalibrationChange: (rect, step) => {
        const ready = Boolean(rect && step === 0);
        this.el.learnPiecesBtn.disabled = !ready;
        this.el.autoAlignBtn.disabled = !ready;
      },
      onStreamEnded: () => {
        this._updateCaptureUiState(false);
        this._setCaptureStatus('Captura encerrada.');
      },
    });

    this.analyzer.onReady = () => {
      this._setEnginePill('ready', 'Stockfish 19 pronto (0 tokens)');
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
      this._setEnginePill('ready', 'Stockfish 19 pronto (0 tokens)');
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

    this.el.flipBtn.addEventListener('click', () => this.flipBoard());
    this.el.resetBtn.addEventListener('click', () => this.resetGame());
    this.el.captureResetBtn.addEventListener('click', () => this.resetGame());
    this.el.forceMyTurnBtn.addEventListener('click', () => this.forceMyTurnAnalysis());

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
      this.vision.setScanInterval(Number(e.target.value) || 600);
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

    this.el.autoAlignBtn.addEventListener('click', () => {
      if (this.vision.isCapturing() && this.vision.rect) {
        this.vision.autoAlignNow();
      }
    });

    this.el.learnPiecesBtn.addEventListener('click', () => {
      try {
        this.vision.learnPiecesFromCurrentScreen();
      } catch (err) {
        this._setCaptureStatus(err.message, true);
      }
    });

    this.el.nudgeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.vision.rect) return;
        const kind = btn.dataset.nudge;
        const step = 0.0025;
        if (kind === 'left') this.vision.nudgeRect(-step, 0, 0, 0);
        if (kind === 'right') this.vision.nudgeRect(step, 0, 0, 0);
        if (kind === 'up') this.vision.nudgeRect(0, -step, 0, 0);
        if (kind === 'down') this.vision.nudgeRect(0, step, 0, 0);
        if (kind === 'shrink') this.vision.nudgeRect(step, step, -step * 2, -step * 2);
        if (kind === 'grow') this.vision.nudgeRect(-step, -step, step * 2, step * 2);
      });
    });

    this.el.autoDetectChk.addEventListener('change', (e) => {
      this.vision.setAutoDetect(e.target.checked);
    });
  }

  /**
   * Processa a leitura direta das 64 casas vinda do PieceRecognizer (<5ms).
   * Identifica cada peça, de quem é o turno, de onde veio e para onde foi.
   */
  _handleClassifiedFrame({ placement, squareScores, pieceCount, avgConfidence, scanMs, scanCount, timestamp }) {
    const timeStr = timestamp.toLocaleTimeString('pt-BR', { hour12: false });
    const currentPlacement = this.chess.fen().split(' ')[0];

    // Tabuleiro igual ao estado atual
    if (placement === currentPlacement) {
      this.pendingDirectPlacement = null;
      this._setCaptureStatus(
        `Sincronizado (${timeStr} • ${scanMs.toFixed(1)}ms • ${pieceCount} peças • conf. ${Math.round(avgConfidence * 100)}%).`
      );
      if (!this.latestAnalysis && this._shouldAnalyzeCurrentTurn()) {
        this._triggerAnalysisIfNeeded();
      }
      return;
    }

    // 1) Nova partida detectada na tela
    if (placement === START_PLACEMENT) {
      this.pendingDirectPlacement = null;
      this.chess.reset();
      this.analyzer.newGame();
      this.lastMove = null;
      this.latestAnalysis = null;
      this.lastDetectedText = 'Nova partida';
      this._setCaptureStatus(`Nova partida detectada (${timeStr}) — Vez das Brancas.`);
      this._refreshAll();
      this._triggerAnalysisIfNeeded();
      return;
    }

    // 2) Casamento exato com 1 lance legal a partir da posição atual
    const onePly = this._findMatchingLegalMove(this.chess, placement);
    if (onePly) {
      this._commitDetectedMoveList([onePly], scanMs);
      return;
    }

    // 3) Casamento exato com 2 lances legais seguidos (você jogou + bot respondeu rápido)
    const twoPly = this._findMatchingTwoPly(this.chess, placement);
    if (twoPly) {
      this._commitDetectedMoveList(twoPly, scanMs);
      return;
    }

    // 4) Casamento probabilístico de 1 lance legal usando squareScores:
    // Impede que 1 peça borrada ou em destaque amarelo (ex.: Bispo em c3 lido como Peão)
    // quebre a legalidade do jogo ou esconda um xeque!
    if (squareScores) {
      const prob1 = this._findBestLegalMoveByScores(this.chess, squareScores);
      if (prob1) {
        this._commitDetectedMoveList([prob1], scanMs);
        return;
      }

      const prob2 = this._findBestTwoPlyByScores(this.chess, squareScores);
      if (prob2) {
        this._commitDetectedMoveList(prob2, scanMs);
        return;
      }
    }

    // 5) Se não casou com nenhum lance legal, valida estritamente o FEN antes de sincronizar meio de jogo
    if (!isValidPlacement(placement) || avgConfidence < 0.62) {
      this.pendingDirectPlacement = null;
      this._setCaptureStatus(
        `Leitura #${scanCount} (${timeStr} • ${scanMs.toFixed(0)}ms): aguarde ou clique em Auto-Alinhar (peças: ${pieceCount}, conf: ${Math.round(avgConfidence * 100)}%).`,
        true
      );
      return;
    }

    // Confirma em 2 frames iguais para evitar meio de animação
    if (this.pendingDirectPlacement !== placement) {
      this.pendingDirectPlacement = placement;
      return;
    }
    this.pendingDirectPlacement = null;

    const cells = expandPlacement(placement);
    const castling = inferCastlingRights(cells);
    const fallbackTurn = this.playerSide === 'b' ? 'b' : 'w';
    const inferred = inferTurnAndMoveFromDiff(currentPlacement, placement, fallbackTurn);
    const otherTurn = inferred.turn === 'w' ? 'b' : 'w';

    let loaded = false;
    for (const tryTurn of [inferred.turn, otherTurn]) {
      const candidateFen = `${placement} ${tryTurn} ${castling} - 0 1`;
      try {
        this.chess = new Chess(candidateFen);
        loaded = true;
        break;
      } catch {
        // se ilegal (ex: rei adversário já em xeque), tenta o turno oposto
      }
    }

    if (loaded) {
      this.lastMove = inferred.lastMove || null;
      this.latestAnalysis = null;
      this.lastDetectedText = inferred.moveLabel ? `Tela: ${inferred.moveLabel}` : `Posição lida (${pieceCount} peças)`;
      this._setCaptureStatus(
        `Posição sincronizada diretamente da tela (${pieceCount} peças • turno: ${this.chess.turn() === 'w' ? 'Brancas' : 'Pretas'}).`
      );
      this._refreshAll();
      this._triggerAnalysisIfNeeded();
    }
  }

  _commitDetectedMoveList(moves, scanMs) {
    this.pendingDirectPlacement = null;
    const applied = [];
    for (const m of moves) {
      const res = this.chess.move(m);
      if (!res) break;
      this.lastMove = { from: res.from, to: res.to };
      applied.push(res);
    }
    if (!applied.length) return;

    this.latestAnalysis = null;
    if (applied.length === 1) {
      const res = applied[0];
      const piecePt = PIECE_NAMES_PT[res.piece] || 'Peça';
      const who = res.color === 'w' ? 'Brancas' : 'Pretas';
      this.lastDetectedText = `${who}: ${toPortugueseSan(res.san)} (${res.from}→${res.to})`;
      this._setCaptureStatus(
        `${who} jogaram ${piecePt} ${res.from} → ${res.to} (${toPortugueseSan(res.san)}) • ${scanMs.toFixed(1)}ms`
      );
    } else {
      const r1 = applied[0];
      const r2 = applied[1];
      this.lastDetectedText = `${toPortugueseSan(r1.san)}, ${toPortugueseSan(r2.san)} (${r2.from}→${r2.to})`;
      this._setCaptureStatus(
        `2 lances lidos: ${toPortugueseSan(r1.san)} e ${toPortugueseSan(r2.san)} • ${scanMs.toFixed(1)}ms`
      );
    }
    this._refreshAll();
    this._triggerAnalysisIfNeeded();
  }

  _scoreBoardAgainstObservation(curCells, nextCells, squareScores) {
    let changedCount = 0;
    let changedFit = 0;
    let unchangedTotal = 0;
    let unchangedAgree = 0;
    let occMismatch = 0;

    for (let i = 0; i < 64; i++) {
      const expected = nextCells[i];
      const obs = squareScores[i];
      const isChanged = expected !== curCells[i];

      if (isChanged) {
        changedCount++;
        if (expected === '') {
          if (!obs.isEmpty) return -1;
          changedFit += 1.0;
        } else {
          if (obs.isEmpty || !obs.scores) return -1;
          const sc = obs.scores[expected] ?? -1;
          if (sc < 0.50) return -1;
          changedFit += sc;
        }
      } else {
        unchangedTotal++;
        if (expected === '') {
          if (obs.isEmpty) unchangedAgree++;
          else occMismatch++;
        } else {
          if (obs.isEmpty) {
            occMismatch++;
          } else if (obs.bestKey === expected || (obs.scores && obs.scores[expected] >= 0.58)) {
            unchangedAgree++;
          }
        }
      }
    }

    if (changedCount === 0) return -1;
    // Tolera no máximo 1 divergência de ocupação e 2 casas incertas no restante do tabuleiro
    if (occMismatch > 1 || unchangedAgree < unchangedTotal - 2) return -1;

    return changedFit / changedCount + 0.08 * (unchangedAgree / Math.max(1, unchangedTotal)) - 0.15 * occMismatch;
  }

  _findBestLegalMoveByScores(chess, squareScores) {
    const curCells = expandPlacement(chess.fen().split(' ')[0]);
    if (!curCells) return null;

    const moves = chess.moves({ verbose: true });
    const clone = new Chess(chess.fen());
    let bestMove = null;
    let bestScore = -1;
    let secondScore = -1;

    for (const m of moves) {
      // Filtro rápido: casa de origem do lance precisa estar vazia na imagem
      const fromIdx = (8 - Number(m.from[1])) * 8 + FILES.indexOf(m.from[0]);
      if (!squareScores[fromIdx].isEmpty) continue;

      clone.move(m);
      const nextCells = expandPlacement(clone.fen().split(' ')[0]);
      const sc = this._scoreBoardAgainstObservation(curCells, nextCells, squareScores);
      clone.undo();

      if (sc > bestScore) {
        secondScore = bestScore;
        bestScore = sc;
        bestMove = m;
      } else if (sc > secondScore) {
        secondScore = sc;
      }
    }

    if (bestMove && bestScore >= 0.72 && (secondScore < 0 || bestScore - secondScore >= 0.08)) {
      return bestMove;
    }
    return null;
  }

  _findBestTwoPlyByScores(chess, squareScores) {
    const curCells = expandPlacement(chess.fen().split(' ')[0]);
    if (!curCells) return null;

    // Só procura 2 lances se houver 2..4 casas ocupadas que ficaram vazias
    let emptiedCount = 0;
    for (let i = 0; i < 64; i++) {
      if (curCells[i] !== '' && squareScores[i].isEmpty) emptiedCount++;
    }
    if (emptiedCount < 1 || emptiedCount > 4) return null;

    const firstMoves = chess.moves({ verbose: true }).filter((m) => {
      const fromIdx = (8 - Number(m.from[1])) * 8 + FILES.indexOf(m.from[0]);
      return squareScores[fromIdx].isEmpty || squareScores[fromIdx].bestKey !== curCells[fromIdx];
    });

    const clone = new Chess(chess.fen());
    let bestPair = null;
    let bestScore = -1;
    let secondScore = -1;

    for (const m1 of firstMoves) {
      clone.move(m1);
      const secondMoves = clone.moves({ verbose: true });
      for (const m2 of secondMoves) {
        const to2Idx = (8 - Number(m2.to[1])) * 8 + FILES.indexOf(m2.to[0]);
        if (squareScores[to2Idx].isEmpty) continue;

        clone.move(m2);
        const nextCells = expandPlacement(clone.fen().split(' ')[0]);
        const sc = this._scoreBoardAgainstObservation(curCells, nextCells, squareScores);
        clone.undo();

        if (sc > bestScore) {
          secondScore = bestScore;
          bestScore = sc;
          bestPair = [m1, m2];
        } else if (sc > secondScore) {
          secondScore = sc;
        }
      }
      clone.undo();
    }

    if (bestPair && bestScore >= 0.74 && (secondScore < 0 || bestScore - secondScore >= 0.08)) {
      return bestPair;
    }
    return null;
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

    const sqToIdx = (sq) => (8 - Number(sq[1])) * 8 + FILES.indexOf(sq[0]);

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

  forceMyTurnAnalysis() {
    const desiredTurn = this.playerSide === 'b' ? 'b' : 'w';
    if (this.chess.turn() !== desiredTurn) {
      const parts = this.chess.fen().split(' ');
      parts[1] = desiredTurn;
      parts[3] = '-';
      try {
        this.chess.load(parts.join(' '));
      } catch {
        // mantém caso posição ilegal com esse turno
      }
    }
    this.latestAnalysis = null;
    this._refreshAll();
    this._triggerAnalysisIfNeeded(true);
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
    this._setEnginePill('thinking', `Calculando (${preset.label} • Top ${this.multiPV})...`);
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
    const ready = Boolean(active && this.vision.rect);
    this.el.autoAlignBtn.disabled = !ready;
    this.el.learnPiecesBtn.disabled = !ready;
  }

  _setCaptureStatus(msg, isWarn = false) {
    this.el.captureStatus.textContent = msg;
    this.el.captureStatus.classList.toggle('warn', Boolean(isWarn));
  }

  _setEnginePill(state, text) {
    this.el.enginePill.className = `status-pill ${state}`;
    this.el.enginePillText.textContent = text;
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

  flipBoard() {
    this.orientation = this.orientation === 'w' ? 'b' : 'w';
    this.boardUI.setOrientation(this.orientation);
    this.vision.setFlipped(this.orientation === 'b');
    this._refreshAll();
  }

  resetGame() {
    this.chess.reset();
    this.analyzer.newGame();
    this.lastMove = null;
    this.latestAnalysis = null;
    this.lastDetectedText = '';
    this.pendingDirectPlacement = null;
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
        reasons.push(`Xeque-mate mais rápido em ${primaryLine.sideMate} lance${primaryLine.sideMate > 1 ? 's' : ''}!`);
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
      reasons.push(`${pieceLabel} captura ${PIECE_NAMES_PT[played.captured] || 'peça'} em ${played.to}`);
    } else if (played.flags.includes('k')) {
      reasons.push('Roque pequeno');
    } else if (played.flags.includes('q')) {
      reasons.push('Roque grande');
    } else if (played.promotion) {
      reasons.push(`Promove para ${PIECE_NAMES_PT[played.promotion] || 'Dama'}`);
    } else if (reasons.length === 0) {
      reasons.push(`Mover ${pieceLabel.toLowerCase()} de ${played.from} para ${played.to}`);
    }

    return {
      san: sanPt,
      arrowsText: `${played.from} → ${played.to}`,
      reason: reasons.join(' • '),
    };
  }

  _formatPvLineSan(pvMoves, maxPlies = 8) {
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
    this._renderRecommendation();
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
    this.el.heroLastDetected.textContent = this.lastDetectedText
      ? `Último na tela: ${this.lastDetectedText}`
      : '';

    if (isOver) {
      this.boardUI.render(this.chess, this.lastMove, []);
      this.el.heroSan.textContent = 'Fim';
      this.el.heroUci.textContent = '--';
      this.el.heroReason.textContent = turnText;
      this.el.heroMatePath.classList.add('hidden');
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
        matePathText: '',
        whitePercent: whitePct,
        reason: turnText,
        altLines: [],
        telemetryText: '',
        lastDetectedText: this.lastDetectedText,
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
      this.el.heroReason.textContent = 'Esperando o adversário mover na tela...';
      this.el.heroMatePath.classList.add('hidden');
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
        matePathText: '',
        whitePercent: 50,
        reason: 'Vez do adversário...',
        altLines: [],
        telemetryText: `${preset.label} • Top ${this.multiPV}`,
        lastDetectedText: this.lastDetectedText,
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

    // Caminho completo do xeque-mate mais rápido quando detectado
    let matePathText = '';
    if (primary && primary.sideMate !== null && primary.sideMate > 0 && primary.pv && primary.pv.length) {
      const seq = this._formatPvLineSan(primary.pv, Math.min(12, primary.sideMate * 2));
      matePathText = `🏆 Caminho do mate em ${primary.sideMate}: ${seq}`;
      this.el.heroMatePath.textContent = matePathText;
      this.el.heroMatePath.classList.remove('hidden');
    } else {
      this.el.heroMatePath.classList.add('hidden');
    }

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
      const pvText = this._formatPvLineSan(line.pv, 6);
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
      matePathText,
      whitePercent: whitePct,
      reason: desc.reason || 'Calculando...',
      altLines: altLinesForPip,
      telemetryText: `${preset.label} • ${depthStr}`,
      lastDetectedText: this.lastDetectedText,
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__chessAgent = new ChessAgentApp();
});
