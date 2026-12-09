/**
 * Cliente UCI assíncrono para rodar Stockfish 19 WASM em Web Worker.
 * 100% local no navegador, sem APIs externas e sem consumo de tokens.
 */
export class StockfishClient {
  constructor(workerUrl = 'engine/stockfish-19-lite-single.js') {
    this.workerUrl = workerUrl;
    this.worker = null;
    this.ready = false;
    this.searchId = 0;
    this.activeSearchId = 0;
    this.pendingAnalyze = null;
    this.currentLines = new Map();
    this.currentFen = '';
    this.currentTurn = 'w';
    this.onReady = null;
    this.onError = null;
    this.onUpdate = null;
    this.onBestMove = null;
    this._readyResolvers = [];
  }

  init() {
    if (this.worker) return this.waitReady();

    try {
      this.worker = new Worker(this.workerUrl);
    } catch (err) {
      if (this.onError) this.onError(err);
      return Promise.reject(err);
    }

    this.worker.onmessage = (event) => this._handleMessage(String(event.data || ''));
    this.worker.onerror = (err) => {
      if (this.onError) this.onError(err);
    };

    this._send('uci');
    this._send('setoption name Hash value 32');
    this._send('isready');

    return this.waitReady();
  }

  waitReady() {
    if (this.ready) return Promise.resolve();
    return new Promise((resolve) => {
      this._readyResolvers.push(resolve);
    });
  }

  _send(cmd) {
    if (this.worker) {
      this.worker.postMessage(cmd);
    }
  }

  setSkillLevel(level) {
    const clamped = Math.max(0, Math.min(20, Number(level) || 20));
    this._send(`setoption name Skill Level value ${clamped}`);
  }

  stop() {
    this.pendingAnalyze = null;
    this.activeSearchId = 0;
    if (this.worker) {
      this._send('stop');
    }
  }

  terminate() {
    this.stop();
    if (this.worker) {
      this._send('quit');
      this.worker.terminate();
      this.worker = null;
    }
    this.ready = false;
  }

  analyze(fen, { movetime = 1000, depth = 0, multiPV = 3 } = {}) {
    const reqId = ++this.searchId;
    const parts = fen.split(' ');
    const turn = parts[1] === 'b' ? 'b' : 'w';

    this.pendingAnalyze = { reqId, fen, turn, movetime, depth, multiPV };

    if (!this.ready) {
      this.init().then(() => {
        if (this.pendingAnalyze && this.pendingAnalyze.reqId === reqId) {
          this._startPendingSearch();
        }
      });
      return reqId;
    }

    // Se já há busca em andamento, envia stop e aguarda bestmove anterior antes de iniciar a nova
    if (this.activeSearchId !== 0) {
      this._send('stop');
    } else {
      this._startPendingSearch();
    }

    return reqId;
  }

  _startPendingSearch() {
    if (!this.pendingAnalyze) return;
    const { reqId, fen, turn, movetime, depth, multiPV } = this.pendingAnalyze;
    this.pendingAnalyze = null;
    this.activeSearchId = reqId;
    this.currentFen = fen;
    this.currentTurn = turn;
    this.currentLines.clear();

    const pvCount = Math.max(1, Math.min(3, Number(multiPV) || 1));
    this._send(`setoption name MultiPV value ${pvCount}`);
    this._send(`position fen ${fen}`);

    if (depth && depth > 0 && movetime && movetime > 0) {
      this._send(`go depth ${depth} movetime ${movetime}`);
    } else if (depth && depth > 0) {
      this._send(`go depth ${depth}`);
    } else {
      this._send(`go movetime ${movetime || 1000}`);
    }
  }

  _handleMessage(line) {
    if (!line) return;

    if (line === 'readyok') {
      this.ready = true;
      while (this._readyResolvers.length) {
        const res = this._readyResolvers.shift();
        res();
      }
      if (this.onReady) this.onReady();
      return;
    }

    if (line.startsWith('info ')) {
      if (this.activeSearchId === 0 || this.pendingAnalyze) return;
      const parsed = this._parseInfo(line);
      if (parsed && parsed.pv && parsed.pv.length > 0) {
        this.currentLines.set(parsed.multipv, parsed);
        if (this.onUpdate) {
          this.onUpdate(this._buildSnapshot(false));
        }
      }
      return;
    }

    if (line.startsWith('bestmove ')) {
      const match = line.match(/^bestmove\s+(\S+)/);
      const bestMoveUci = match ? match[1] : null;
      const wasCancelledForNext = Boolean(this.pendingAnalyze);
      const completedId = this.activeSearchId;
      this.activeSearchId = 0;

      if (wasCancelledForNext) {
        this._startPendingSearch();
        return;
      }

      if (completedId !== 0 && this.onBestMove) {
        const snapshot = this._buildSnapshot(true, bestMoveUci);
        this.onBestMove(snapshot);
      }
    }
  }

  _parseInfo(line) {
    // Ignora upperbound/lowerbound parciais se já tivermos uma linha exata na mesma profundidade,
    // mas aceita linhas com pv válido
    if (!line.includes(' pv ')) return null;

    const depthMatch = line.match(/\bdepth\s+(\d+)/);
    const multipvMatch = line.match(/\bmultipv\s+(\d+)/);
    const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
    const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
    const npsMatch = line.match(/\bnps\s+(\d+)/);
    const pvMatch = line.match(/\bpv\s+(.+)$/);

    if (!pvMatch) return null;

    const depth = depthMatch ? Number(depthMatch[1]) : 0;
    const multipv = multipvMatch ? Number(multipvMatch[1]) : 1;
    const pv = pvMatch[1].trim().split(/\s+/);
    const nps = npsMatch ? Number(npsMatch[1]) : 0;

    // Score vem na perspectiva de quem joga agora (this.currentTurn)
    const sideCp = cpMatch ? Number(cpMatch[1]) : null;
    const sideMate = mateMatch ? Number(mateMatch[1]) : null;
    const sign = this.currentTurn === 'w' ? 1 : -1;

    return {
      multipv,
      depth,
      nps,
      sideCp,
      sideMate,
      whiteCp: sideCp !== null ? sideCp * sign : null,
      whiteMate: sideMate !== null ? sideMate * sign : null,
      move: pv[0],
      pv,
    };
  }

  _buildSnapshot(done, bestMoveUci = null) {
    const lines = [...this.currentLines.values()].sort((a, b) => a.multipv - b.multipv);
    const primary = lines[0] || null;
    return {
      searchId: this.activeSearchId,
      fen: this.currentFen,
      turn: this.currentTurn,
      done,
      bestMove: bestMoveUci && bestMoveUci !== '(none)' ? bestMoveUci : primary?.move || null,
      lines,
    };
  }
}

/**
 * Converte avaliação de Stockfish para porcentagem da barra (0..100% Brancas)
 */
export function evalToWhitePercent(whiteCp, whiteMate) {
  if (whiteMate !== null && whiteMate !== undefined) {
    return whiteMate > 0 ? 98 : 2;
  }
  if (whiteCp === null || whiteCp === undefined) return 50;
  // Curva sigmoide suave usada em interfaces modernas de xadrez
  const pawns = whiteCp / 100;
  const pct = 50 + 50 * (2 / (1 + Math.exp(-0.38 * pawns)) - 1);
  return Math.max(3, Math.min(97, pct));
}

export function formatEvalLabel(whiteCp, whiteMate) {
  if (whiteMate !== null && whiteMate !== undefined) {
    if (whiteMate === 0) return 'Mate';
    return `${whiteMate > 0 ? '+' : '-'}M${Math.abs(whiteMate)}`;
  }
  if (whiteCp === null || whiteCp === undefined) return '0.00';
  const pawns = whiteCp / 100;
  return `${pawns >= 0 ? '+' : ''}${pawns.toFixed(2)}`;
}
