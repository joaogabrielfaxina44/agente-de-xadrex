import { DEFAULT_PIECE_TEMPLATES } from './piece-templates.js';

const STORAGE_KEY = 'agente_xadrez_custom_templates_v1';
const PIECE_KEYS = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'];
const SHIFTS = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

const START_LAYOUT = [
  ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'],
  ['p', 'p', 'p', 'p', 'p', 'p', 'p', 'p'],
  ['1', '1', '1', '1', '1', '1', '1', '1'],
  ['1', '1', '1', '1', '1', '1', '1', '1'],
  ['1', '1', '1', '1', '1', '1', '1', '1'],
  ['1', '1', '1', '1', '1', '1', '1', '1'],
  ['P', 'P', 'P', 'P', 'P', 'P', 'P', 'P'],
  ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'],
];

const CORNER_OFFSETS = [
  [1, 1], [1, 2], [2, 1],
  [18, 1], [17, 1], [18, 2],
  [1, 18], [1, 17], [2, 18],
  [18, 18], [17, 18], [18, 17],
];

function medianOf(arr) {
  const copy = arr.slice().sort((a, b) => a - b);
  return copy[copy.length >> 1];
}

function precomputeTemplates(raw) {
  const out = {};
  for (const key of PIECE_KEYS) {
    const t = raw[key];
    if (!t || !t.fg || !t.ink) continue;
    const fg = new Float32Array(256);
    const ink = new Float32Array(256);
    let fgNorm = 0;
    let inkNorm = 0;
    for (let i = 0; i < 256; i++) {
      fg[i] = t.fg[i] / 100;
      ink[i] = t.ink[i] / 100;
      fgNorm += fg[i] * fg[i];
      inkNorm += ink[i] * ink[i];
    }
    out[key] = {
      fg,
      ink,
      fgNorm: Math.sqrt(fgNorm) || 1,
      inkNorm: Math.sqrt(inkNorm) || 1,
    };
  }
  return out;
}

/**
 * Classificador local ultra-rápido (<5ms para 64 casas) baseado em assinatura
 * dual-channel (fg = silhueta subtraída do fundo local, ink = polaridade branca/preta).
 * Imune à cor da casa e a destaques amarelos/verdes de último lance.
 */
export class PieceRecognizer {
  constructor() {
    this.rawTemplates = this._loadCustomTemplates() || DEFAULT_PIECE_TEMPLATES;
    this.templates = precomputeTemplates(this.rawTemplates);
    this.isCustom = this.rawTemplates !== DEFAULT_PIECE_TEMPLATES;
  }

  _loadCustomTemplates() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      for (const k of PIECE_KEYS) {
        if (!parsed[k] || !Array.isArray(parsed[k].fg) || !Array.isArray(parsed[k].ink)) {
          return null;
        }
      }
      return parsed;
    } catch {
      return null;
    }
  }

  resetToDefault() {
    this.rawTemplates = DEFAULT_PIECE_TEMPLATES;
    this.templates = precomputeTemplates(this.rawTemplates);
    this.isCustom = false;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  /**
   * Extrai características de um quadrado 20x20 dentro da imagem 160x160 do tabuleiro.
   */
  _extractPatch(rgba, vr, vc, dx = 0, dy = 0) {
    const baseX = vc * 20;
    const baseY = vr * 20;

    const rs = [];
    const gs = [];
    const bs = [];
    for (let i = 0; i < CORNER_OFFSETS.length; i++) {
      const ox = CORNER_OFFSETS[i][0];
      const oy = CORNER_OFFSETS[i][1];
      const idx = ((baseY + oy) * 160 + (baseX + ox)) * 4;
      rs.push(rgba[idx]);
      gs.push(rgba[idx + 1]);
      bs.push(rgba[idx + 2]);
    }
    const bgR = medianOf(rs);
    const bgG = medianOf(gs);
    const bgB = medianOf(bs);

    const fg = new Float32Array(256);
    const ink = new Float32Array(256);
    let fgSum = 0;
    let fgNorm = 0;
    let inkNorm = 0;
    let k = 0;

    for (let py = 2; py <= 17; py++) {
      const y = baseY + Math.max(0, Math.min(19, py + dy));
      for (let px = 2; px <= 17; px++) {
        const x = baseX + Math.max(0, Math.min(19, px + dx));
        const idx = (y * 160 + x) * 4;
        const r = rgba[idx];
        const g = rgba[idx + 1];
        const b = rgba[idx + 2];

        let d = (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB)) / 220;
        if (d > 1) d = 1;
        const luma = (0.299 * r + 0.587 * g + 0.114 * b - 128) / 128;
        const inkVal = d * luma;

        fg[k] = d;
        ink[k] = inkVal;
        fgSum += d;
        fgNorm += d * d;
        inkNorm += inkVal * inkVal;
        k++;
      }
    }

    return {
      fg,
      ink,
      fgMean: fgSum / 256,
      fgNorm: Math.sqrt(fgNorm) || 1,
      inkNorm: Math.sqrt(inkNorm) || 1,
    };
  }

  _scorePatchAgainstTemplate(patch, tpl) {
    let dotFg = 0;
    let dotInk = 0;
    const pFg = patch.fg;
    const pInk = patch.ink;
    const tFg = tpl.fg;
    const tInk = tpl.ink;

    for (let i = 0; i < 256; i++) {
      dotFg += pFg[i] * tFg[i];
      dotInk += pInk[i] * tInk[i];
    }

    const cosFg = dotFg / (patch.fgNorm * tpl.fgNorm);
    const cosInk = dotInk / (patch.inkNorm * tpl.inkNorm);
    return 0.55 * cosFg + 0.45 * cosInk;
  }

  /**
   * Classifica todas as 64 casas diretamente de um ImageData 160x160 do tabuleiro recortado.
   * Retorna placement FEN (ex: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR"),
   * matriz 8x8 e pontuação média de confiança.
   */
  classifyBoard(imageData160, flipped = false) {
    const rgba = imageData160.data;
    const grid = [];
    let totalPieceConf = 0;
    let pieceCount = 0;

    for (let vr = 0; vr < 8; vr++) {
      const row = [];
      for (let vc = 0; vc < 8; vc++) {
        const centerPatch = this._extractPatch(rgba, vr, vc, 0, 0);

        // Casa vazia tem fgMean ~0.00-0.05; qualquer peça tem fgMean ~0.25-0.65
        if (centerPatch.fgMean < 0.11) {
          row.push('1');
          continue;
        }

        // Busca com pequena tolerância de deslocamento (±1px em 20x20)
        const patches = [centerPatch];
        for (let s = 1; s < SHIFTS.length; s++) {
          patches.push(this._extractPatch(rgba, vr, vc, SHIFTS[s][0], SHIFTS[s][1]));
        }

        let bestKey = '1';
        let bestScore = -Infinity;

        for (let k = 0; k < PIECE_KEYS.length; k++) {
          const key = PIECE_KEYS[k];
          const tpl = this.templates[key];
          if (!tpl) continue;

          for (let p = 0; p < patches.length; p++) {
            const sc = this._scorePatchAgainstTemplate(patches[p], tpl);
            if (sc > bestScore) {
              bestScore = sc;
              bestKey = key;
            }
          }
        }

        if (bestScore < 0.42) {
          // Ruído ou obstrução momentânea
          row.push('1');
        } else {
          row.push(bestKey);
          totalPieceConf += bestScore;
          pieceCount++;
        }
      }
      grid.push(row);
    }

    let placement = grid
      .map((r) => r.join(''))
      .join('/')
      .replace(/11111111/g, '8')
      .replace(/1111111/g, '7')
      .replace(/111111/g, '6')
      .replace(/11111/g, '5')
      .replace(/1111/g, '4')
      .replace(/111/g, '3')
      .replace(/11/g, '2');

    if (flipped) {
      placement = placement.split('').reverse().join('');
    }

    return {
      placement,
      pieceCount,
      avgConfidence: pieceCount > 0 ? totalPieceConf / pieceCount : 0,
    };
  }

  /**
   * Aprende automaticamente as 12 peças direto da posição inicial de qualquer tema de tabuleiro.
   */
  learnFromStartpos(imageData160, flipped = false) {
    const rgba = imageData160.data;
    const accFg = {};
    const accInk = {};
    const counts = {};

    for (let vr = 0; vr < 8; vr++) {
      for (let vc = 0; vc < 8; vc++) {
        const r = flipped ? 7 - vr : vr;
        const c = flipped ? 7 - vc : vc;
        const lbl = START_LAYOUT[r][c];
        if (lbl === '1') continue;

        const patch = this._extractPatch(rgba, vr, vc, 0, 0);
        if (patch.fgMean < 0.12) {
          throw new Error('Posição inicial incompleta na grade. Alinhe os 2 cantos com o jogo no início.');
        }

        if (!accFg[lbl]) {
          accFg[lbl] = new Float64Array(256);
          accInk[lbl] = new Float64Array(256);
          counts[lbl] = 0;
        }
        for (let i = 0; i < 256; i++) {
          accFg[lbl][i] += patch.fg[i];
          accInk[lbl][i] += patch.ink[i];
        }
        counts[lbl]++;
      }
    }

    const learned = {};
    for (const key of PIECE_KEYS) {
      const n = counts[key] || 1;
      const fgInt = new Array(256);
      const inkInt = new Array(256);
      for (let i = 0; i < 256; i++) {
        fgInt[i] = Math.round((accFg[key][i] / n) * 100);
        inkInt[i] = Math.round((accInk[key][i] / n) * 100);
      }
      learned[key] = { fg: fgInt, ink: inkInt };
    }

    this.rawTemplates = learned;
    this.templates = precomputeTemplates(learned);
    this.isCustom = true;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(learned));
    } catch {
      // ignore
    }
    return true;
  }
}
