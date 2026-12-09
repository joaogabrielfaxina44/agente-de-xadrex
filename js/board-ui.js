import { PIECE_SVGS } from './pieces.js';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

/**
 * Renderiza um tabuleiro interativo (ou somente leitura para o mini-tabuleiro PiP)
 * com camada de setas SVG para indicar o melhor lance.
 */
export class BoardUI {
  constructor(container, { interactive = true, onUserMove = null } = {}) {
    this.container = container;
    this.interactive = interactive;
    this.onUserMove = onUserMove;
    this.orientation = 'w';
    this.selectedSquare = null;
    this.legalTargets = new Map();
    this.lastMove = null;
    this.arrows = [];
    this.chess = null;
    this.pendingPromotion = null;
    this._lastGridKey = '';
    this._buildDom();
  }

  _buildDom() {
    this.container.innerHTML = '';
    this.container.classList.add('chessboard-wrap');

    this.gridEl = document.createElement('div');
    this.gridEl.className = 'chessboard-grid';

    this.svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svgEl.setAttribute('viewBox', '0 0 800 800');
    this.svgEl.classList.add('board-arrows-svg');

    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.innerHTML = `
      <marker id="arrow-best-${this._uid()}" markerWidth="4" markerHeight="4" refX="2.7" refY="2" orient="auto">
        <path d="M0,0.4 L3.4,2 L0,3.6 Z" fill="#10b981" />
      </marker>
      <marker id="arrow-alt-${this._uid()}" markerWidth="4" markerHeight="4" refX="2.7" refY="2" orient="auto">
        <path d="M0,0.4 L3.4,2 L0,3.6 Z" fill="#38bdf8" />
      </marker>
      <marker id="arrow-alt2-${this._uid()}" markerWidth="4" markerHeight="4" refX="2.7" refY="2" orient="auto">
        <path d="M0,0.4 L3.4,2 L0,3.6 Z" fill="#f59e0b" />
      </marker>
    `;
    this.svgEl.appendChild(defs);

    this.arrowsLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.svgEl.appendChild(this.arrowsLayer);

    this.promoModal = document.createElement('div');
    this.promoModal.className = 'promo-overlay hidden';

    this.container.appendChild(this.gridEl);
    this.container.appendChild(this.svgEl);
    this.container.appendChild(this.promoModal);
  }

  _uid() {
    if (!this.__uid) {
      this.__uid = Math.random().toString(36).slice(2, 8);
    }
    return this.__uid;
  }

  setOrientation(color) {
    this.orientation = color === 'b' ? 'b' : 'w';
    if (this.chess) {
      this.render(this.chess, this.lastMove, this.arrows);
    }
  }

  clearSelection() {
    this.selectedSquare = null;
    this.legalTargets.clear();
  }

  render(chess, lastMove = null, arrows = []) {
    this.chess = chess;
    this.lastMove = lastMove;
    this.arrows = arrows;

    const fenPlacement = chess.fen().split(' ')[0];
    const inCheck = chess.inCheck();
    const turn = chess.turn();
    const lastMoveKey = lastMove ? `${lastMove.from}-${lastMove.to}` : '';
    const gridKey = `${fenPlacement}|${this.orientation}|${this.selectedSquare || ''}|${lastMoveKey}|${inCheck ? turn : ''}`;

    // Evita reconstruir os 64 quadrados do DOM quando apenas as setas da análise mudam
    if (gridKey === this._lastGridKey) {
      this._renderArrows();
      return;
    }

    this._lastGridKey = gridKey;
    this.pendingPromotion = null;
    this.promoModal.classList.add('hidden');

    const board = chess.board();

    const rowIndices = this.orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
    const colIndices = this.orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];

    this.gridEl.innerHTML = '';

    for (let vr = 0; vr < 8; vr++) {
      for (let vc = 0; vc < 8; vc++) {
        const r = rowIndices[vr];
        const c = colIndices[vc];
        const sq = FILES[c] + RANKS[r];
        const isLight = (r + c) % 2 === 0;
        const piece = board[r][c];

        const cell = document.createElement('div');
        cell.className = `square ${isLight ? 'light' : 'dark'}`;
        cell.dataset.square = sq;

        if (this.lastMove && (this.lastMove.from === sq || this.lastMove.to === sq)) {
          cell.classList.add('last-move');
        }
        if (this.selectedSquare === sq) {
          cell.classList.add('selected');
        }
        if (inCheck && piece && piece.type === 'k' && piece.color === turn) {
          cell.classList.add('in-check');
        }

        if (this.legalTargets.has(sq)) {
          const hint = document.createElement('span');
          hint.className = piece ? 'move-hint capture' : 'move-hint';
          cell.appendChild(hint);
        }

        if (vc === 0) {
          const rankLabel = document.createElement('span');
          rankLabel.className = 'coord-rank';
          rankLabel.textContent = RANKS[r];
          cell.appendChild(rankLabel);
        }
        if (vr === 7) {
          const fileLabel = document.createElement('span');
          fileLabel.className = 'coord-file';
          fileLabel.textContent = FILES[c];
          cell.appendChild(fileLabel);
        }

        if (piece) {
          const pieceKey = piece.color + piece.type.toUpperCase();
          const pieceWrap = document.createElement('div');
          pieceWrap.className = 'piece';
          pieceWrap.innerHTML = PIECE_SVGS[pieceKey] || '';
          cell.appendChild(pieceWrap);
        }

        if (this.interactive) {
          cell.addEventListener('click', () => this._handleSquareClick(sq));
        }

        this.gridEl.appendChild(cell);
      }
    }

    this._renderArrows();
  }

  setArrows(arrows) {
    this.arrows = arrows || [];
    this._renderArrows();
  }

  _squareCenter(sq) {
    const fileIdx = FILES.indexOf(sq[0]);
    const rankIdx = RANKS.indexOf(sq[1]);
    if (fileIdx < 0 || rankIdx < 0) return null;

    const vc = this.orientation === 'w' ? fileIdx : 7 - fileIdx;
    const vr = this.orientation === 'w' ? rankIdx : 7 - rankIdx;

    return {
      x: vc * 100 + 50,
      y: vr * 100 + 50,
    };
  }

  _renderArrows() {
    this.arrowsLayer.innerHTML = '';
    if (!this.arrows || !this.arrows.length) return;

    // Desenha secundárias primeiro para a seta principal ficar por cima
    const ordered = [...this.arrows].reverse();
    for (const arrow of ordered) {
      const fromPt = this._squareCenter(arrow.from);
      const toPt = this._squareCenter(arrow.to);
      if (!fromPt || !toPt) continue;

      const dx = toPt.x - fromPt.x;
      const dy = toPt.y - fromPt.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;

      const ux = dx / len;
      const uy = dy / len;
      const startX = fromPt.x + ux * 16;
      const startY = fromPt.y + uy * 16;
      const endX = toPt.x - ux * 18;
      const endY = toPt.y - uy * 18;

      const rank = arrow.rank || 1;
      const color = rank === 1 ? '#10b981' : rank === 2 ? '#38bdf8' : '#f59e0b';
      const markerId = rank === 1
        ? `arrow-best-${this._uid()}`
        : rank === 2
          ? `arrow-alt-${this._uid()}`
          : `arrow-alt2-${this._uid()}`;

      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', startX.toFixed(1));
      line.setAttribute('y1', startY.toFixed(1));
      line.setAttribute('x2', endX.toFixed(1));
      line.setAttribute('y2', endY.toFixed(1));
      line.setAttribute('stroke', color);
      line.setAttribute('stroke-width', rank === 1 ? '18' : '11');
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('stroke-opacity', rank === 1 ? '0.9' : '0.48');
      line.setAttribute('marker-end', `url(#${markerId})`);
      if (rank === 1) {
        line.classList.add('arrow-primary');
      }
      this.arrowsLayer.appendChild(line);
    }
  }

  _handleSquareClick(sq) {
    if (!this.chess || !this.onUserMove) return;

    if (this.selectedSquare && this.legalTargets.has(sq)) {
      const movesToSq = this.legalTargets.get(sq);
      if (movesToSq.length > 1 && movesToSq.some((m) => m.promotion)) {
        this._openPromotionModal(this.selectedSquare, sq, this.chess.turn());
        return;
      }
      const chosen = movesToSq[0];
      this.clearSelection();
      this.onUserMove({ from: chosen.from, to: chosen.to, promotion: chosen.promotion });
      return;
    }

    const piece = this.chess.get(sq);
    if (piece && piece.color === this.chess.turn()) {
      if (this.selectedSquare === sq) {
        this.clearSelection();
      } else {
        this.selectedSquare = sq;
        this.legalTargets.clear();
        const moves = this.chess.moves({ square: sq, verbose: true });
        for (const m of moves) {
          if (!this.legalTargets.has(m.to)) {
            this.legalTargets.set(m.to, []);
          }
          this.legalTargets.get(m.to).push(m);
        }
      }
      this.render(this.chess, this.lastMove, this.arrows);
      return;
    }

    if (this.selectedSquare) {
      this.clearSelection();
      this.render(this.chess, this.lastMove, this.arrows);
    }
  }

  _openPromotionModal(from, to, color) {
    const pieces = ['q', 'r', 'b', 'n'];
    this.promoModal.innerHTML = '<div class="promo-card"><p>Promover para:</p><div class="promo-choices"></div></div>';
    const choicesEl = this.promoModal.querySelector('.promo-choices');

    for (const p of pieces) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'promo-btn';
      btn.innerHTML = PIECE_SVGS[color + p.toUpperCase()];
      btn.addEventListener('click', () => {
        this.promoModal.classList.add('hidden');
        this.clearSelection();
        this.onUserMove({ from, to, promotion: p });
      });
      choicesEl.appendChild(btn);
    }

    this.promoModal.classList.remove('hidden');
  }
}
