import { DEFAULT_PIECE_TEMPLATES } from './piece-templates.js';

const STORAGE_KEY = 'agente_xadrez_custom_templates_v1';
const PIECE_KEYS = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'];
const BASE_SHIFTS = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];
const EXTRA_SHIFTS = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
  [-2, 0],
  [2, 0],
  [0, -2],
  [0, 2],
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
 * Classificador local (<8ms para 64 casas) com subtração de fundo local, verificação
 * do núcleo central, tolerância de deslocamento até ±2px e matriz completa de scores
 * das 12 peças por casa para casamento probabilístico com lances legais.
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
    let coreFgSum = 0;
    let fgNorm = 0;
    let inkNorm = 0;
    let k = 0;

    for (let py = 2; py <= 17; py++) {
      const y = baseY + Math.max(0, Math.min(19, py + dy));
      const inCoreY = py >= 6 && py <= 13;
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
        if (inCoreY && px >= 6 && px <= 13) {
          coreFgSum += d;
        }
        fgNorm += d * d;
        inkNorm += inkVal * inkVal;
        k++;
      }
    }

    return {
      fg,
      ink,
      fgMean: fgSum / 256,
      coreFgMean: coreFgSum / 64,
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

  _evaluateShifts(rgba, vr, vc, centerPatch, shifts, perPieceBest) {
    for (let s = 0; s < shifts.length; s++) {
      const dx = shifts[s][0];
      const dy = shifts[s][1];
      const patch = dx === 0 && dy === 0 ? centerPatch : this._extractPatch(rgba, vr, vc, dx, dy);
      for (let k = 0; k < PIECE_KEYS.length; k++) {
        const key = PIECE_KEYS[k];
        const tpl = this.templates[key];
        if (!tpl) continue;
        const sc = this._scorePatchAgainstTemplate(patch, tpl);
        if (sc > perPieceBest[key]) {
          perPieceBest[key] = sc;
        }
      }
    }
  }

  /**
   * Classifica todas as 64 casas diretamente de um ImageData 160x160 do tabuleiro recortado.
   * Retorna placement FEN + squareScores[64] indexado na ordem padrão a8..h1 (0..63).
   */
  classifyBoard(imageData160, flipped = false) {
    const rgba = imageData160.data;
    const boardChars = new Array(64);
    const squareScores = new Array(64);
    let totalPieceConf = 0;
    let pieceCount = 0;

    for (let vr = 0; vr < 8; vr++) {
      for (let vc = 0; vc < 8; vc++) {
        const boardR = flipped ? 7 - vr : vr;
        const boardC = flipped ? 7 - vc : vc;
        const boardIdx = boardR * 8 + boardC;

        const centerPatch = this._extractPatch(rgba, vr, vc, 0, 0);

        if (centerPatch.fgMean < 0.16 || centerPatch.coreFgMean < 0.14) {
          boardChars[boardIdx] = '1';
          squareScores[boardIdx] = {
            isEmpty: true,
            bestKey: '1',
            bestScore: 1,
            scores: null,
          };
          continue;
        }

        const perPieceBest = {};
        for (let k = 0; k < PIECE_KEYS.length; k++) {
          perPieceBest[PIECE_KEYS[k]] = -1;
        }

        this._evaluateShifts(rgba, vr, vc, centerPatch, BASE_SHIFTS, perPieceBest);

        let bestKey = '1';
        let bestScore = -Infinity;
        for (let k = 0; k < PIECE_KEYS.length; k++) {
          const key = PIECE_KEYS[k];
          if (perPieceBest[key] > bestScore) {
            bestScore = perPieceBest[key];
            bestKey = key;
          }
        }

        // Se a confiança inicial for abaixo de 0.85, amplia busca para ±2px (corrige pequenos desvios)
        if (bestScore < 0.85) {
          this._evaluateShifts(rgba, vr, vc, centerPatch, EXTRA_SHIFTS, perPieceBest);
          for (let k = 0; k < PIECE_KEYS.length; k++) {
            const key = PIECE_KEYS[k];
            if (perPieceBest[key] > bestScore) {
              bestScore = perPieceBest[key];
              bestKey = key;
            }
          }
        }

        if (bestScore < 0.62) {
          boardChars[boardIdx] = '1';
          squareScores[boardIdx] = {
            isEmpty: true,
            bestKey: '1',
            bestScore: 0.7,
            scores: perPieceBest,
          };
        } else {
          boardChars[boardIdx] = bestKey;
          squareScores[boardIdx] = {
            isEmpty: false,
            bestKey,
            bestScore,
            scores: perPieceBest,
          };
          totalPieceConf += bestScore;
          pieceCount++;
        }
      }
    }

    const rows = [];
    for (let r = 0; r < 8; r++) {
      rows.push(boardChars.slice(r * 8, r * 8 + 8).join(''));
    }

    const placement = rows
      .join('/')
      .replace(/11111111/g, '8')
      .replace(/1111111/g, '7')
      .replace(/111111/g, '6')
      .replace(/11111/g, '5')
      .replace(/1111/g, '4')
      .replace(/111/g, '3')
      .replace(/11/g, '2');

    return {
      placement,
      squareScores,
      pieceCount,
      avgConfidence: pieceCount > 0 ? totalPieceConf / pieceCount : 0,
    };
  }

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
        if (patch.fgMean < 0.16 || patch.coreFgMean < 0.14) {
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
