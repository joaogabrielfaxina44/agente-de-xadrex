import { BoardUI } from './board-ui.js';

/**
 * Gerencia a "abinha flutuante" (sempre por cima) usando Document Picture-in-Picture API,
 * com fallback automático para janela popup compacta se o navegador não suportar PiP.
 */
export class FloatingAssistantWindow {
  constructor({ onUndo, onFlip, onReset }) {
    this.onUndo = onUndo;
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
        width: 340,
        height: 485,
      });
    } else {
      win = window.open('', 'agente_xadrez_pip', 'popup=yes,width=355,height=505,resizable=yes');
      if (!win) {
        throw new Error('Permita popups no navegador para abrir a abinha flutuante.');
      }
    }

    this.pipWin = win;
    const doc = win.document;
    doc.title = 'Agente de Xadrez — Melhor Lance';

    // Copia folhas de estilo da página principal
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
        // Fallback para stylesheets cross-origin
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
          <strong style="font-size:0.86rem;">♟️ Agente de Xadrez</strong>
          <span class="turn-badge" id="pip-turn">Pronto</span>
        </div>

        <div class="pip-move-card">
          <div>
            <div class="move-san" id="pip-san">--</div>
            <div class="pip-subinfo" id="pip-reason">Aguardando análise...</div>
          </div>
          <div style="text-align:right;">
            <div class="score-badge" id="pip-score">0.00</div>
            <div style="margin-top:4px;"><span class="move-uci" id="pip-uci">-- → --</span></div>
          </div>
        </div>

        <div class="pip-board-box">
          <div class="eval-bar" id="pip-eval-bar">
            <div class="eval-fill-white" id="pip-eval-fill"></div>
          </div>
          <div id="pip-board" style="flex:1;"></div>
        </div>

        <div class="pip-subinfo" id="pip-meta">
          <span id="pip-depth">Prof. --</span>
          <span id="pip-alt"></span>
        </div>

        <div class="pip-actions">
          <button type="button" class="btn btn-sm" id="pip-undo">↩ Desfazer</button>
          <button type="button" class="btn btn-sm" id="pip-flip">⇅ Girar</button>
          <button type="button" class="btn btn-sm btn-danger" id="pip-reset">⟲ Reiniciar</button>
        </div>
      </div>
    `;

    this.els = {
      turn: doc.getElementById('pip-turn'),
      san: doc.getElementById('pip-san'),
      uci: doc.getElementById('pip-uci'),
      score: doc.getElementById('pip-score'),
      reason: doc.getElementById('pip-reason'),
      evalBar: doc.getElementById('pip-eval-bar'),
      evalFill: doc.getElementById('pip-eval-fill'),
      board: doc.getElementById('pip-board'),
      depth: doc.getElementById('pip-depth'),
      alt: doc.getElementById('pip-alt'),
    };

    doc.getElementById('pip-undo').addEventListener('click', () => this.onUndo && this.onUndo());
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
      whitePercent,
      reason,
      depth,
      altText,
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
    this.els.depth.textContent = depth ? `Prof. ${depth}` : 'Stockfish 19';
    this.els.alt.textContent = altText || '';

    this.els.evalBar.classList.toggle('flipped', orientation === 'b');
    this.els.evalFill.style.height = `${whitePercent}%`;
  }
}
