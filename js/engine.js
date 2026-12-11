/**
 * Validação estrita de FEN antes de enviar ao Stockfish 19 WASM.
 * Impede overflow de lista de peças (>16 peças por lado), o que derruba o WASM com ExitStatus.
 */
export function isStockfishSafeFen(fen) {
  if (!fen || typeof fen !== 'string') return false;
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) return false;
  const rows = parts[0].split('/');
  if (rows.length !== 8) return false;

  const counts = { K: 0, Q: 0, R: 0, B: 0, N: 0, P: 0, k: 0, q: 0, r: 0, b: 0, n: 0, p: 0 };
  let wTotal = 0;
  let bTotal = 0;

  for (let r = 0; r < 8; r++) {
    let cols = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') {
        cols += Number(ch);
      } else if (ch in counts) {
        if ((r === 0 || r === 7) && (ch === 'P' || ch === 'p')) return false;
        counts[ch]++;
        if (ch === ch.toUpperCase()) wTotal++;
        else bTotal++;
        cols++;
      } else {
        return false;
      }
    }
    if (cols !== 8) return false;
  }

  if (counts.K !== 1 || counts.k !== 1) return false;
  if (wTotal > 16 || bTotal > 16) return false;
  if (counts.P > 8 || counts.p > 8) return false;

  // Orçamento de promoções: peças extras não podem exceder peões ausentes
  const wExtra =
    Math.max(0, counts.Q - 1) +
    Math.max(0, counts.R - 2) +
    Math.max(0, counts.B - 2) +
    Math.max(0, counts.N - 2);
  const bExtra =
    Math.max(0, counts.q - 1) +
    Math.max(0, counts.r - 2) +
    Math.max(0, counts.b - 2) +
    Math.max(0, counts.n - 2);

  if (wExtra > 8 - counts.P || bExtra > 8 - counts.p) return false;
  return true;
}

/**
 * Cliente UCI blindado para Stockfish 19 WASM em Web Worker.
 * - Valida FEN antes de enviar (evita crash ExitStatus/Uncaught k)
 * - Nunca envia ucinewgame/position durante busca ativa (enfileira via state machine)
 * - Auto-recuperação: reinicia o Worker automaticamente se houver erro ou watchdog timeout
 */
export class StockfishClient {
  constructor(workerUrl = 'engine/stockfish-19-lite-single.js') {
    this.workerUrl = workerUrl;
    this.worker = null;
    this.state = 'uninitialized'; // uninitialized | booting | idle | stopping | configuring | searching
    this.searchId = 0;
    this.activeJob = null;
    this.pendingJob = null;
    this.pendingNewGame = false;
    this.currentLines = new Map();
    this.searchStartMs = 0;
    this.lastEmitMs = 0;
    this.watchdogTimer = null;
    this.restartCount = 0;

    this.onReady = null;
    this.onError = null;
    this.onUpdate = null;
    this.onBestMove = null;
    this._readyResolvers = [];
  }

  init() {
    if (this.worker) return this.waitReady();

    this.state = 'booting';
    try {
      this.worker = new Worker(this.workerUrl);
    } catch (err) {
      this.state = 'uninitialized';
      if (this.onError) this.onError(err);
      return Promise.reject(err);
    }

    this.worker.onmessage = (event) => this._handleMessage(String(event.data || ''));
    this.worker.onerror = (err) => {
      console.warn('Stockfish Worker reiniciando após erro:', err?.message || err);
      this._recoverWorker();
    };

    this._send('uci');
    this._send('setoption name Hash value 32');
    this._send('setoption name Move Overhead value 10');
    this._send('isready');

    return this.waitReady();
  }

  _recoverWorker() {
    this._clearWatchdog();
    const jobToRetry = this.pendingJob || this.activeJob;

    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }

    this.state = 'uninitialized';
    this.activeJob = null;
    this.pendingNewGame = false;
    this.currentLines.clear();
    this.restartCount++;

    if (this.restartCount > 5) {
      if (this.onError) this.onError(new Error('Falha repetida ao reiniciar o Stockfish WASM.'));
      return;
    }

    if (jobToRetry) {
      this.pendingJob = jobToRetry;
    }

    setTimeout(() => {
      this.init().catch((err) => {
        if (this.onError) this.onError(err);
      });
    }, 120);
  }

  waitReady() {
    if (this.state !== 'uninitialized' && this.state !== 'booting') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this._readyResolvers.push(resolve);
    });
  }

  _send(cmd) {
    if (this.worker) {
      this.worker.postMessage(cmd);
    }
  }

  _clearWatchdog() {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  _armWatchdog(timeoutMs) {
    this._clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      if (this.state === 'searching' || this.state === 'stopping' || this.state === 'configuring') {
        console.warn('Watchdog acionado no Stockfish — reiniciando Worker...');
        this._recoverWorker();
      }
    }, timeoutMs);
  }

  newGame() {
    this.pendingNewGame = true;
    this.pendingJob = null;
    if (this.state === 'searching') {
      this.state = 'stopping';
      this._send('stop');
      this._armWatchdog(3000);
    } else if (this.state === 'idle') {
      this._flushNewGameIfIdle();
    }
  }

  _flushNewGameIfIdle() {
    if (!this.pendingNewGame || this.state !== 'idle') return;
    this.pendingNewGame = false;
    this.state = 'configuring';
    this._send('ucinewgame');
    this._send('isready');
    this._armWatchdog(4000);
  }

  stop() {
    this.pendingJob = null;
    if (this.state === 'searching') {
      this.state = 'stopping';
      this._send('stop');
      this._armWatchdog(3000);
    } else if (this.state === 'configuring') {
      this.activeJob = null;
    }
  }

  analyze(fen, { movetime = 1100, depth = 15, multiPV = 3 } = {}) {
    if (!isStockfishSafeFen(fen)) {
      console.warn('FEN bloqueado antes do Stockfish (posição ilegal):', fen);
      return 0;
    }

    const reqId = ++this.searchId;
    const parts = fen.split(' ');
    const turn = parts[1] === 'b' ? 'b' : 'w';
    const pvCount = Math.max(1, Math.min(3, Number(multiPV) || 1));

    this.pendingJob = {
      reqId,
      fen,
      turn,
      movetime: Math.max(150, Number(movetime) || 1100),
      depth: Math.max(1, Number(depth) || 15),
      multiPV: pvCount,
    };

    if (this.state === 'uninitialized') {
      this.init();
      return reqId;
    }

    if (this.state === 'idle') {
      this._configureNextJob();
    } else if (this.state === 'searching') {
      this.state = 'stopping';
      this._send('stop');
      this._armWatchdog(3000);
    }
    return reqId;
  }

  _configureNextJob() {
    if (!this.pendingJob) {
      if (this.pendingNewGame) {
        this._flushNewGameIfIdle();
      } else {
        this.state = 'idle';
        this._clearWatchdog();
      }
      return;
    }

    this.activeJob = this.pendingJob;
    this.pendingJob = null;
    this.currentLines.clear();
    this.state = 'configuring';

    if (this.pendingNewGame) {
      this.pendingNewGame = false;
      this._send('ucinewgame');
    }

    this._send(`setoption name MultiPV value ${this.activeJob.multiPV}`);
    this._send('isready');
    this._armWatchdog(4000);
  }

  _startActiveJob() {
    if (!this.activeJob) {
      this.state = 'idle';
      this._clearWatchdog();
      return;
    }

    this.state = 'searching';
    this.searchStartMs = performance.now();
    this.lastEmitMs = 0;
    this._armWatchdog(this.activeJob.movetime + 5000);

    this._send(`position fen ${this.activeJob.fen}`);
    this._send(`go depth ${this.activeJob.depth} movetime ${this.activeJob.movetime}`);
  }

  _handleMessage(line) {
    if (!line) return;

    if (line === 'readyok') {
      this._clearWatchdog();
      this.restartCount = 0;

      if (this.state === 'booting') {
        this.state = 'idle';
        while (this._readyResolvers.length) {
          this._readyResolvers.shift()();
        }
        if (this.onReady) this.onReady();
        if (this.pendingJob) {
          this._configureNextJob();
        } else if (this.pendingNewGame) {
          this._flushNewGameIfIdle();
        }
        return;
      }

      if (this.state === 'configuring') {
        if (this.pendingJob) {
          this._configureNextJob();
        } else if (this.activeJob) {
          this._startActiveJob();
        } else {
          this.state = 'idle';
        }
        return;
      }
      return;
    }

    if (line.startsWith('info ')) {
      if (this.state !== 'searching' || !this.activeJob || this.pendingJob) return;
      const parsed = this._parseInfo(line, this.activeJob.turn);
      if (parsed && parsed.pv && parsed.pv.length > 0 && parsed.multipv <= this.activeJob.multiPV) {
        this.currentLines.set(parsed.multipv, parsed);
        const now = performance.now();
        if (this.onUpdate && now - this.lastEmitMs >= 85) {
          this.lastEmitMs = now;
          this.onUpdate(this._buildSnapshot(false));
        }
      }
      return;
    }

    if (line.startsWith('bestmove ')) {
      this._clearWatchdog();
      const match = line.match(/^bestmove\s+(\S+)/);
      const bestMoveUci = match ? match[1] : null;
      const wasStopping = this.state === 'stopping';
      const finishedJob = this.activeJob;
      this.activeJob = null;

      if (this.pendingJob) {
        this._configureNextJob();
        return;
      }

      if (this.pendingNewGame) {
        this.state = 'idle';
        this._flushNewGameIfIdle();
        return;
      }

      this.state = 'idle';
      if (!wasStopping && finishedJob && this.onBestMove) {
        this.onBestMove(this._buildSnapshot(true, bestMoveUci, finishedJob));
      }
    }
  }

  _parseInfo(line, turn) {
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

    const sideCp = cpMatch ? Number(cpMatch[1]) : null;
    const sideMate = mateMatch ? Number(mateMatch[1]) : null;
    const sign = turn === 'w' ? 1 : -1;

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

  _buildSnapshot(done, bestMoveUci = null, jobOverride = null) {
    const job = jobOverride || this.activeJob;
    const maxPv = job ? job.multiPV : 1;
    const lines = [...this.currentLines.values()]
      .filter((l) => l.multipv <= maxPv)
      .sort((a, b) => a.multipv - b.multipv);

    const primary = lines[0] || null;
    const elapsedMs = this.searchStartMs ? Math.round(performance.now() - this.searchStartMs) : 0;

    return {
      searchId: job ? job.reqId : 0,
      fen: job ? job.fen : '',
      turn: job ? job.turn : 'w',
      requestedMultiPV: maxPv,
      requestedDepth: job ? job.depth : 0,
      elapsedMs,
      done,
      bestMove: bestMoveUci && bestMoveUci !== '(none)' ? bestMoveUci : primary?.move || null,
      lines,
    };
  }
}

export function evalToWhitePercent(whiteCp, whiteMate) {
  if (whiteMate !== null && whiteMate !== undefined) {
    return whiteMate > 0 ? 98 : 2;
  }
  if (whiteCp === null || whiteCp === undefined) return 50;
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
