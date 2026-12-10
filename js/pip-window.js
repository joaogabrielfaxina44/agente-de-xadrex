import { BoardUI } from './board-ui.js';

/**
 * Janelinha flutuante minimalista (sempre no topo) via Document Picture-in-Picture API.
 * Mostra o turno, a melhor jogada, o caminho do xeque-mate mais rápido,
 * alternativas (#2/#3) e o mini-tabuleiro com setas.
 */
export class FloatingAssistantWindow {
  constructor({ onForceMyTurn, onFlip, onReset }) {
    this.onForceMyTurn = onForceMyTurn;
    this.onFlip = onFlip;
    this.onReset = onReset;
    this.pipWin = null;
    this.miniBoard = null;
    this.els = null;
    this.lastState = null;
    this.onCloseCallback = null;
  }

  isSupportedNative() {
    return 'documentPictureInPicture' in window && typeof window.documentPictureInPicture.requestWindow === 'function';
  }

  isOpen() {
    return Boolean(this.pipWin && !this.pipWin.closed);
  }

  async open(onCloseCallback = null) {
    this.onCloseCallback = onCloseCallback;
    if (this.isOpen()) {
      this.pipWin.focus();
      return;
    }

    let win = null;
    if (this.isSupportedNative()) {
      win = await window.documentPictureInPicture.requestWindow({
        width: 300,
        height: 465,
      });
    } else {
      win = window.open('', 'agente_xadrez_pip', 'popup=yes,width=315,height=485,resizable=yes');
      if (!win) {
        throw new Error('Permita popups no navegador para abrir a janelinha flutuante.');
      }
    }

    this.pipWin = win;
    const doc = win.document;
    doc.title = 'Melhor Jogada — Agente de Xadrez';

    for (const sheet of document.styleSheets) {
      try {
        if (sheet.href) {
          const link = doc.createElement('link');
          link.rel = 'stylesheet';
          link.href = sheet.href;
          doc.head.appendChild(link);
        } else {
          const cssText = [...sheet.cssRules].map((r) => r.cssText).join('\n');
          const style = doc.createElement('style');
          style.textContent = cssText;
          doc.head.appendChild(style);
        }
      } catch {
        if (sheet.href) {
          const link = doc.createElement('link');
          link.rel = 'stylesheet';
          link.href = sheet.href;
          doc.head.appendChild(link);
        }
      }
    }

    doc.body.className = 'pip-body';
    doc.body.innerHTML = `
      <div class="pip-shell">
        <div class="pip-header">
          <span class="turn-badge" id="pip-turn">Pronto</span>
          <span class="score-badge" id="pip-score">0.00</span>
        </div>

        <div class="pip-move-card">
          <div style="min-width:0;">
            <div class="move-san" id="pip-san">--</div>
            <div class="pip-subinfo" id="pip-reason">Aguardando leitura...</div>
          </div>
          <span class="move-uci" id="pip-uci">-- → --</span>
        </div>

        <div id="pip-mate-path" class="hint-banner warn hidden" style="margin-top:0;padding:6px 8px;font-size:0.74rem;"></div>

        <div id="pip-alts" class="pip-subinfo" style="flex-direction:column; gap:3px;"></div>

        <div class="pip-board-box">
          <div class="eval-bar" id="pip-eval-bar">
            <div class="eval-fill-white" id="pip-eval-fill"></div>
          </div>
          <div id="pip-board" style="flex:1;"></div>
        </div>

        <div class="pip-subinfo">
          <span id="pip-telemetry">Stockfish 19</span>
          <span id="pip-last-detected"></span>
        </div>

        <div class="pip-actions">
          <button type="button" class="btn btn-sm" id="pip-myturn" title="Forçar análise na minha vez">⚡ Analisar</button>
          <button type="button" class="btn btn-sm" id="pip-flip" title="Girar tabuleiro">⇅ Girar</button>
          <button type="button" class="btn btn-sm btn-danger" id="pip-reset" title="Reiniciar partida">⟲ Nova</button>
        </div>
      </div>
    `;

    this.els = {
      turn: doc.getElementById('pip-turn'),
      san: doc.getElementById('pip-san'),
      uci: doc.getElementById('pip-uci'),
      score: doc.getElementById('pip-score'),
      reason: doc.getElementById('pip-reason'),
      matePath: doc.getElementById('pip-mate-path'),
      alts: doc.getElementById('pip-alts'),
      evalBar: doc.getElementById('pip-eval-bar'),
      evalFill: doc.getElementById('pip-eval-fill'),
      board: doc.getElementById('pip-board'),
      telemetry: doc.getElementById('pip-telemetry'),
      lastDetected: doc.getElementById('pip-last-detected'),
    };

    doc.getElementById('pip-myturn').addEventListener('click', () => this.onForceMyTurn && this.onForceMyTurn());
    doc.getElementById('pip-flip').addEventListener('click', () => this.onFlip && this.onFlip());
    doc.getElementById('pip-reset').addEventListener('click', () => this.onReset && this.onReset());

    this.miniBoard = new BoardUI(this.els.board, { interactive: false });

    const handleClosed = () => {
      this.pipWin = null;
      this.miniBoard = null;
      this.els = null;
      if (this.onCloseCallback) this.onCloseCallback();
    };
    win.addEventListener('pagehide', handleClosed, { once: true });
    win.addEventListener('unload', handleClosed, { once: true });

    if (this.lastState) {
      this.update(this.lastState);
    }
  }

  close() {
    if (this.isOpen()) {
      this.pipWin.close();
    }
  }

  update(state) {
    this.lastState = state;
    if (!this.isOpen() || !this.els || !this.miniBoard) return;

    const {
      chess,
      lastMove,
      arrows,
      orientation,
      turnText,
      isYourTurn,
      bestSan,
      bestUciArrows,
      evalText,
      isMate,
      matePathText,
      whitePercent,
      reason,
      altLines,
      telemetryText,
      lastDetectedText,
    } = state;

    this.miniBoard.orientation = orientation;
    this.miniBoard.render(chess, lastMove, arrows);

    this.els.turn.textContent = turnText;
    this.els.turn.classList.toggle('your-turn', Boolean(isYourTurn));

    this.els.san.textContent = bestSan || '--';
    this.els.uci.textContent = bestUciArrows || '-- → --';
    this.els.score.textContent = evalText || '0.00';
    this.els.score.classList.toggle('mate', Boolean(isMate));
    this.els.reason.textContent = reason || '';
    this.els.telemetry.textContent = telemetryText || '';
    this.els.lastDetected.textContent = lastDetectedText || '';

    if (matePathText) {
      this.els.matePath.textContent = matePathText;
      this.els.matePath.classList.remove('hidden');
    } else {
      this.els.matePath.classList.add('hidden');
    }

    if (altLines && altLines.length > 0) {
      this.els.alts.innerHTML = altLines
        .map(
          (l) =>
            `<div style="display:flex;justify-content:space-between;gap:6px;padding:3px 7px;border-radius:6px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.16);">
              <span><strong style="color:${l.rank === 2 ? '#38bdf8' : '#f59e0b'};">#${l.rank}</strong> ${l.san} (${l.uciArrows})</span>
              <strong>${l.evalText}</strong>
            </div>`
        )
        .join('');
    } else {
      this.els.alts.innerHTML = '';
    }

    this.els.evalBar.classList.toggle('flipped', orientation === 'b');
    this.els.evalFill.style.height = `${whitePercent}%`;
  }
}
