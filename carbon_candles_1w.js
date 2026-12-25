// ============================================================================
// candles_tatico_semanal.js · Motor Tático de Candles Semanais (1W / 1M + 1D)
// Laboratório Isolado — Puro, determinístico, zero look-ahead, zero dependências.
//
// Cobre os 4 casos de uso táticos aprovados:
//   - 2d: Ciclo das 4 Fases (100% puro em preço/volume, sem VJ infiltrado,
//         sem Fase 4 residual falsa em lateralizações rasas, sem Fase 1 falsa
//         em ativos afundados <-18% da MM200) + Força Relativa Mansfield vs ETF do layer.
//   - Estrutura Institucional: Volume Profile (POC + Value Area + Bolsão Livre),
//         aVWAP (Topo 180d, Fundo 180d, Balanço), MM50/MM200/MM10w/MM30w,
//         Golden/Death Cross, Confluências Institucionais e Chandelier Semanal.
//   - Padrões de Candle Semanal (1W) e Mensal (1M) c/ confirmação de volume:
//         Absorção compradora (Martelo/Pavio de defesa, Engolfo de Alta, Piercing, Harami)
//         e Rejeição/Exaustão vendedora (Estrela Cadente, Engolfo de Baixa climático,
//         Barra de Distribuição pesada, Perda de aVWAP Balanço + POC).
//   - 2b (Fora da carteira): COMPRA CONFIRMADA (FASE 2) vs GATILHO TÁTICO EM PISO
//         INSTITUCIONAL (DEFESA PISO 1W · ACUMULAÇÃO) vs AGUARDAR PISO (com preço exato do próximo suporte).
//   - 2a (Em carteira — faixa): ADD TÁTICO (TESTE DE PISO) vs MANTER · APERTAR STOP (FASE 2 FORTE — TENDÊNCIA INTACTA)
//         vs ALERTA TRIM 1W (alerta tático de excesso fora de tendência intacta ou c/ perda do Chandelier 1W).
//   - 2c (Em carteira — saída/alerta): ALERTA ESTRUTURA 3→4 (AVALIAR PESO / TESE)
//         vs REVISAR / SAIR (VETO OU RED FLAG SEC — único sinal vermelho duro).
// ============================================================================
(function (root) {
'use strict';

const LAYER_ETF_MAP = Object.freeze({
  demand: 'QQQ',
  compute: 'SMH',
  memory: 'SMH',
  networking: 'SMH',
  storage: 'SMH',
  software: 'IGV',
  physical: 'GRID',
  financing: 'SPY',
});

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function round(v, d) {
  if (!isNum(v)) return null;
  const f = Math.pow(10, d == null ? 2 : d);
  return Math.round(v * f) / f;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function cleanBar(b) {
  if (!Array.isArray(b) || b.length < 5) return null;
  const dt = String(b[0] || '').slice(0, 10);
  const c = Number(b[4]);
  if (!dt || !Number.isFinite(c) || c <= 0) return null;
  const o = Number.isFinite(Number(b[1])) && Number(b[1]) > 0 ? Number(b[1]) : c;
  const hRaw = Number.isFinite(Number(b[2])) && Number(b[2]) > 0 ? Number(b[2]) : c;
  const lRaw = Number.isFinite(Number(b[3])) && Number(b[3]) > 0 ? Number(b[3]) : c;
  const h = Math.max(hRaw, o, c);
  const l = Math.min(lRaw, o, c);
  const v = Number.isFinite(Number(b[5])) && Number(b[5]) >= 0 ? Number(b[5]) : 0;
  return [dt, o, h, l, c, v];
}

function normalizeBars(rawBars) {
  const out = [];
  if (!Array.isArray(rawBars)) return out;
  for (let i = 0; i < rawBars.length; i++) {
    const cb = cleanBar(rawBars[i]);
    if (cb) out.push(cb);
  }
  out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return out;
}

function isoWeekKey(isoDate) {
  const parts = isoDate.split('-');
  const dt = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2]));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  return dt.getUTCFullYear() + '-W' + (weekNo < 10 ? '0' + weekNo : weekNo);
}

function aggregateTimeframe(dailyBars, tf) {
  const bars = normalizeBars(dailyBars);
  if (!bars.length) return [];
  const mode = String(tf || '1W').toUpperCase();
  if (mode === '1D') return bars.map((b, idx) => ({ dt: b[0], o: b[1], h: b[2], l: b[3], c: b[4], v: b[5], nDays: 1, key: b[0], endIdx: idx }));
  const useMonth = mode === '1M';
  const out = [];
  let curKey = null;
  let acc = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const key = useMonth ? b[0].slice(0, 7) : isoWeekKey(b[0]);
    if (key !== curKey) {
      if (acc) out.push(acc);
      curKey = key;
      acc = { dt: b[0], startDt: b[0], o: b[1], h: b[2], l: b[3], c: b[4], v: b[5], nDays: 1, key, endIdx: i };
    } else {
      acc.dt = b[0];
      if (b[2] > acc.h) acc.h = b[2];
      if (b[3] < acc.l) acc.l = b[3];
      acc.c = b[4];
      acc.v += b[5];
      acc.nDays += 1;
      acc.endIdx = i;
    }
  }
  if (acc) out.push(acc);
  return out;
}

function smaSeries(vals, period) {
  const n = vals.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n < period) return out;
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    if (isNum(vals[i])) { sum += vals[i]; cnt++; }
    if (i >= period && isNum(vals[i - period])) { sum -= vals[i - period]; cnt--; }
    if (i >= period - 1 && cnt === period) out[i] = sum / period;
  }
  return out;
}

function emaSeries(vals, period) {
  const n = vals.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n < period) return out;
  let s = 0;
  for (let i = 0; i < period; i++) s += vals[i];
  let ema = s / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    ema = vals[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function atrFromBars(bars, period, isObj) {
  const n = bars.length;
  const tr = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const h = isObj ? bars[i].h : bars[i][2];
    const l = isObj ? bars[i].l : bars[i][3];
    if (i === 0) {
      tr[i] = h - l;
    } else {
      const pc = isObj ? bars[i - 1].c : bars[i - 1][4];
      tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    }
  }
  const out = new Array(n).fill(null);
  if (!n) return out;
  if (n < period) {
    let s = 0;
    for (let i = 0; i < n; i++) s += tr[i];
    out[n - 1] = s / n;
    return out;
  }
  let s = 0;
  for (let i = 0; i < period; i++) s += tr[i];
  let atr = s / period;
  out[period - 1] = atr;
  for (let i = period; i < n; i++) {
    atr = ((atr * (period - 1)) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

function anchoredVwapAtEnd(bars, anchorIdx) {
  const n = bars.length;
  if (!n || anchorIdx == null || anchorIdx < 0 || anchorIdx >= n) return null;
  let cumPV = 0, cumV = 0, cumP = 0, cnt = 0;
  for (let i = anchorIdx; i < n; i++) {
    const b = bars[i];
    const tp = (b[2] + b[3] + b[4]) / 3;
    const v = b[5] > 0 ? b[5] : 0;
    cumPV += tp * v;
    cumV += v;
    cumP += tp;
    cnt++;
  }
  return cumV > 0 ? (cumPV / cumV) : (cnt > 0 ? cumP / cnt : null);
}

function computeVolumeProfile(barsWindow, nBins) {
  const binsN = nBins || 24;
  if (!barsWindow || barsWindow.length < 10) {
    return { pocPrice: null, valLow: null, vahHigh: null, bolsaoLivreAcima: false, resistenciaVolumeAcima: null, suporteVolumeAbaixo: null };
  }
  let minL = Infinity, maxH = -Infinity;
  for (let i = 0; i < barsWindow.length; i++) {
    if (barsWindow[i][3] < minL) minL = barsWindow[i][3];
    if (barsWindow[i][2] > maxH) maxH = barsWindow[i][2];
  }
  if (!(maxH > minL)) {
    return { pocPrice: null, valLow: null, vahHigh: null, bolsaoLivreAcima: false, resistenciaVolumeAcima: null, suporteVolumeAbaixo: null };
  }
  const step = (maxH - minL) / binsN;
  const vols = new Array(binsN).fill(0);
  let totalVol = 0;
  for (let i = 0; i < barsWindow.length; i++) {
    const b = barsWindow[i];
    const v = b[5] > 0 ? b[5] : 1;
    const bLo = clamp(Math.floor((b[3] - minL) / step), 0, binsN - 1);
    const bHi = clamp(Math.floor((b[2] - minL) / step), 0, binsN - 1);
    const part = v / (bHi - bLo + 1);
    for (let k = bLo; k <= bHi; k++) vols[k] += part;
    totalVol += v;
  }
  let maxV = 0, pocIdx = 0;
  for (let k = 0; k < binsN; k++) {
    if (vols[k] > maxV) { maxV = vols[k]; pocIdx = k; }
  }
  if (!(maxV > 0)) {
    return { pocPrice: null, valLow: null, vahHigh: null, bolsaoLivreAcima: false, resistenciaVolumeAcima: null, suporteVolumeAbaixo: null };
  }
  // Value Area 70% em torno do POC
  let accV = vols[pocIdx], loIdx = pocIdx, hiIdx = pocIdx;
  while (accV < 0.70 * totalVol && (loIdx > 0 || hiIdx < binsN - 1)) {
    const vDown = loIdx > 0 ? vols[loIdx - 1] : -1;
    const vUp = hiIdx < binsN - 1 ? vols[hiIdx + 1] : -1;
    if (vUp >= vDown && hiIdx < binsN - 1) { hiIdx++; accV += vols[hiIdx]; }
    else if (loIdx > 0) { loIdx--; accV += vols[loIdx]; }
    else break;
  }
  const midOf = (k) => minL + (k + 0.5) * step;
  const lastClose = barsWindow[barsWindow.length - 1][4];
  const curBin = clamp(Math.floor((lastClose - minL) / step), 0, binsN - 1);

  let sumAbove = 0, cntAbove = 0;
  for (let k = curBin + 1; k < Math.min(binsN, curBin + 4); k++) {
    sumAbove += vols[k] / maxV;
    cntAbove++;
  }
  const bolsaoLivreAcima = cntAbove >= 2 && (sumAbove / cntAbove) < 0.35;

  // Nó de alto volume (HVN >= 55% do POC) abaixo e acima do preço atual
  let hvnBelow = null, hvnAbove = null;
  for (let k = curBin - 1; k >= 0; k--) {
    if (vols[k] / maxV >= 0.55) { hvnBelow = midOf(k); break; }
  }
  for (let k = curBin + 1; k < binsN; k++) {
    if (vols[k] / maxV >= 0.55) { hvnAbove = midOf(k); break; }
  }

  return {
    pocPrice: midOf(pocIdx),
    valLow: minL + loIdx * step,
    vahHigh: minL + (hiIdx + 1) * step,
    bolsaoLivreAcima,
    suporteVolumeAbaixo: hvnBelow,
    resistenciaVolumeAcima: hvnAbove,
  };
}

function computeMomentumOsc(closes, atrArr) {
  const n = closes.length;
  const lbs = [14, 30, 50, 80];
  const smas = lbs.map((L) => smaSeries(closes, L));
  const out = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const c = closes[i];
    const atr = isNum(atrArr[i]) && atrArr[i] > 0 ? atrArr[i] : c * 0.02;
    let s = 0, cnt = 0;
    for (let j = 0; j < lbs.length; j++) {
      if (isNum(smas[j][i]) && atr > 0) {
        s += (c - smas[j][i]) / atr;
        cnt++;
      }
    }
    if (cnt >= 2) out[i] = clamp((s / cnt) * 18.0, -100, 100);
  }
  return out;
}

function resolveBenchEtf(layer, tk, arquetipo) {
  if (tk === 'P' || arquetipo === 'SOFTWARE_SAAS') return 'IGV';
  return LAYER_ETF_MAP[layer] || 'SPY';
}

function computeWeeklyMansfieldRS(wBars, benchDailyBars, benchWeeklyOverride) {
  let bWeekly = [];
  if (Array.isArray(benchWeeklyOverride) && benchWeeklyOverride.length >= 10 && (!Array.isArray(benchDailyBars) || benchDailyBars.length < 130)) {
    bWeekly = normalizeBars(benchWeeklyOverride).map((b, idx) => ({ dt: b[0], o: b[1], h: b[2], l: b[3], c: b[4], v: b[5], nDays: 5, key: isoWeekKey(b[0]), endIdx: idx }));
  } else if (Array.isArray(benchDailyBars) && benchDailyBars.length) {
    if (Array.isArray(benchDailyBars[0]) && benchDailyBars[0].length === 2) {
      const pairsAsBars = benchDailyBars.map((p) => [p[0], p[1], p[1], p[1], p[1], 0]);
      bWeekly = aggregateTimeframe(pairsAsBars, '1W');
    } else {
      bWeekly = aggregateTimeframe(benchDailyBars, '1W');
    }
  }
  if (!wBars.length || !bWeekly.length) {
    return { rsMansfield: null, rsDelta4wPct: null, rsStatus: 'SEM_BENCH' };
  }
  const bMap = new Map();
  for (let i = 0; i < bWeekly.length; i++) bMap.set(bWeekly[i].key, bWeekly[i].c);

  const ratios = new Array(wBars.length).fill(null);
  let lastB = null;
  for (let i = 0; i < wBars.length; i++) {
    if (bMap.has(wBars[i].key)) lastB = bMap.get(wBars[i].key);
    if (isNum(lastB) && lastB > 0) ratios[i] = wBars[i].c / lastB;
  }
  const period = wBars.length >= 26 ? 26 : Math.max(8, Math.floor(wBars.length * 0.6));
  const smaR = smaSeries(ratios, period);
  const lastIdx = wBars.length - 1;
  const rNow = ratios[lastIdx];
  const mNow = smaR[lastIdx];
  const rsMansfield = (isNum(rNow) && isNum(mNow) && mNow > 0) ? (((rNow / mNow) - 1) * 100) : null;
  const rPrev4 = lastIdx >= 4 ? ratios[lastIdx - 4] : null;
  const rsDelta4wPct = (isNum(rNow) && isNum(rPrev4) && rPrev4 > 0) ? (((rNow / rPrev4) - 1) * 100) : null;

  let rsStatus = 'NEUTRO';
  if (isNum(rsMansfield)) {
    if (rsMansfield >= 3.0 && (!isNum(rsDelta4wPct) || rsDelta4wPct >= -1.0)) rsStatus = 'LIDERANDO';
    else if (rsMansfield <= -3.0 && (!isNum(rsDelta4wPct) || rsDelta4wPct <= 1.0)) rsStatus = 'ATRASADO';
  }
  return {
    rsMansfield: round(rsMansfield, 2),
    rsDelta4wPct: round(rsDelta4wPct, 2),
    rsStatus,
  };
}

// ------------------------------------------------------------------ 2d: Classificador Puro das 4 Fases
function classifyPhasePureAt(bIdx, bars, sma50Arr, sma200Arr, oscArr, wBars, sma10wArr, sma30wArr) {
  const lenB = bIdx + 1;
  if (lenB < 35 || wBars.length < 8) return null;

  const dtCut = bars[bIdx][0];
  let wIdx = wBars.length - 1;
  while (wIdx > 0 && wBars[wIdx].endIdx > bIdx && (wBars[wIdx].startDt || wBars[wIdx].dt) > dtCut) wIdx--;
  const lenW = wIdx + 1;
  if (lenW < 8) return null;

  const cNow = bars[bIdx][4];
  const s50 = sma50Arr[bIdx];
  const s200 = sma200Arr[bIdx];
  const s10w = sma10wArr[wIdx];
  const s30w = sma30wArr[wIdx];
  const has30w = lenW >= 32 && isNum(s30w);
  const maW = has30w ? s30w : s10w;
  const maWPrev = has30w ? sma30wArr[Math.max(0, wIdx - 4)] : sma10wArr[Math.max(0, wIdx - 4)];
  const slopeW = (isNum(maW) && isNum(maWPrev) && maWPrev > 0) ? (maW / maWPrev - 1) : 0;
  const slope10w = (isNum(s10w) && wIdx >= 4 && isNum(sma10wArr[wIdx - 4]) && sma10wArr[wIdx - 4] > 0)
    ? (s10w / sma10wArr[wIdx - 4] - 1)
    : slopeW;

  const s200Prev = (bIdx >= 20 && isNum(sma200Arr[bIdx - 20])) ? sma200Arr[bIdx - 20] : null;
  const slope200 = (isNum(s200) && isNum(s200Prev) && s200Prev > 0) ? (s200 / s200Prev - 1) : 0;
  const oscVal = isNum(oscArr[bIdx]) ? oscArr[bIdx] : 0;

  // FASE 2 (Tendência de Alta Confirmada)
  if (has30w && isNum(s50) && isNum(s200)) {
    if (cNow > s50 && cNow > s200 && cNow > s30w && slopeW >= -0.002) {
      return 2;
    }
  } else if (!isNum(s200) && isNum(s50) && isNum(s10w)) {
    // Histórico curto (50..199 barras): exige Preço > MM50, > MM10w e inclinação positiva
    if (cNow > s50 && cNow > s10w && slope10w > 0.003 && oscVal > 10) {
      return 2;
    }
  }

  // Estrutura de máximas/mínimas de 180d (base e drawdown)
  let hi180 = 0, hi252 = 0, minEarly = Infinity, minLate = Infinity;
  for (let i = Math.max(0, lenB - 180); i < lenB; i++) if (bars[i][2] > hi180) hi180 = bars[i][2];
  for (let i = Math.max(0, lenB - 252); i < lenB; i++) if (bars[i][2] > hi252) hi252 = bars[i][2];
  const splitMid = Math.max(0, lenB - 20);
  for (let i = Math.max(0, lenB - 55); i < splitMid; i++) if (bars[i][3] < minEarly) minEarly = bars[i][3];
  for (let i = splitMid; i < lenB; i++) if (bars[i][3] < minLate) minLate = bars[i][3];

  const dd180 = hi180 > 0 ? (Math.min(minEarly, cNow) / hi180 - 1) : 0;
  const dd252 = hi252 > 0 ? (cNow / hi252 - 1) : 0;

  // FASE 1 (Base / Acumulação):
  // Proíbe estritamente ativos afundados (< -18% da MM200, ex: -46% vs MM200 nunca é Fase 1!)
  // Exige estabilização real perto da MM50 + fundo ascendente ou achatamento semanal após queda >= 15%.
  const nearMm50 = !isNum(s50) || (cNow >= s50 * 0.92 && cNow <= s50 * 1.12);
  const notDeepBelow200 = !isNum(s200) || (cNow >= s200 * 0.82 && cNow <= s200 * 1.06);
  const higherLow = Number.isFinite(minEarly) && Number.isFinite(minLate) && minLate > minEarly * 1.012;
  const flatteningW = slope10w >= -0.006 && (!isNum(s10w) || cNow >= s10w * 0.96);
  const isFase1 = Boolean(
    dd180 <= -0.15 &&
    nearMm50 &&
    notDeepBelow200 &&
    oscVal >= -22 &&
    (higherLow || flatteningW)
  );

  // FASE 4 (Queda / Pressão Vendedora):
  // Sem `return 4` residual cego! Lateralizações rasas (como IRM/SNPS perto da MM200) ficam em Fase 3.
  const below50 = !isNum(s50) || cNow < s50;
  const below10w = !isNum(s10w) || cNow < s10w;
  const deepBreak200 = isNum(s200) && cNow < s200 * 0.92;
  const rollingBreak200 = isNum(s200) && cNow < s200 * 0.97 && slope200 < -0.003 && slopeW < -0.005;
  const shortHistCrash = !isNum(s200) && isNum(maW) && cNow < maW * 0.91 && slope10w < -0.010 && dd252 <= -0.22;

  if (below50 && below10w && oscVal < -10 && !isFase1 && (deepBreak200 || rollingBreak200 || shortHistCrash)) {
    return 4;
  }

  if (isFase1) {
    return 1;
  }

  // FASE 3 (Topo / Distribuição / Consolidação Lateral)
  return 3;
}

// ------------------------------------------------------------------ Padrões de Candle Semanal (1W) & Mensal (1M)
function detectWeeklyCandlePatterns(wBars, wIdx, atr10wArr, avwapEarn, pocPrice) {
  const res = {
    volRatio1W: null,
    compradores: [],
    vendedores: [],
    temComprador: false,
    temVendedor: false,
    perdeuAvwapEPoc: false,
    resumoCandle1W: 'Neutro',
  };
  if (!wBars.length || wIdx < 1 || wIdx >= wBars.length) return res;

  // Avalia a semana `wIdx` (e se for semana parcial <= 2 dias sem padrão claro, verifica também a última semana fechada `wIdx - 1`)
  function evalOneWeek(idx) {
    const cur = wBars[idx];
    const prev = idx >= 1 ? wBars[idx - 1] : null;
    if (!cur || !prev) return { volRatio: null, comp: [], vend: [] };

    // Volume semanal ajustado por dias parciais na semana em formação
    const curVolEff = cur.nDays > 0 && cur.nDays < 4 ? (cur.v * (5.0 / cur.nDays)) : cur.v;
    let sumV = 0, cntV = 0;
    for (let j = Math.max(0, idx - 12); j < idx; j++) {
      if (wBars[j].v > 0 && wBars[j].nDays >= 3) { sumV += wBars[j].v; cntV++; }
    }
    const avgV = cntV > 0 ? sumV / cntV : 0;
    const volRatio = (avgV > 0 && curVolEff > 0) ? (curVolEff / avgV) : (cur.nDays >= 3 ? 1.0 : null);
    const vrOk = (minVr) => isNum(volRatio) && volRatio >= minVr;

    const range = Math.max(1e-6, cur.h - cur.l);
    const body = Math.abs(cur.c - cur.o);
    const lowerWick = Math.min(cur.o, cur.c) - cur.l;
    const upperWick = cur.h - Math.max(cur.o, cur.c);
    const posInRange = (cur.c - cur.l) / range;
    const atrW = isNum(atr10wArr[idx]) && atr10wArr[idx] > 0 ? atr10wArr[idx] : cur.c * 0.05;

    const prevRange = Math.max(1e-6, prev.h - prev.l);
    const prevBody = Math.abs(prev.c - prev.o);
    const prevBear = prev.c < prev.o;
    const prevBull = prev.c > prev.o;
    const curBull = cur.c > cur.o;
    const curBear = cur.c < cur.o;

    // Retorno de 3 semanas anteriores para contexto (queda prévia vs alta prévia)
    const c3Ago = idx >= 3 ? wBars[idx - 3].c : prev.o;
    const ret3w = c3Ago > 0 ? (prev.c / c3Ago - 1) : 0;

    const comp = [];
    const vend = [];

    // --- Padrões Compradores (Absorção em Suporte) ---
    // 1. Martelo / Pavio Inferior Longo de Defesa Semanal
    if (
      lowerWick >= Math.max(1.6 * body, 0.42 * range) &&
      posInRange >= 0.55 &&
      range >= 0.45 * atrW &&
      vrOk(0.90)
    ) {
      comp.push({
        codigo: 'MARTELO_DEFESA_1W',
        nome: 'Martelo / Pavio Inferior de Defesa (1W)',
        volRatio: round(volRatio, 2),
        semana: cur.dt,
      });
    }

    // 2. Engolfo de Alta Semanal c/ Volume
    if (
      prevBear &&
      curBull &&
      cur.c >= prev.o &&
      cur.o <= prev.c * 1.008 &&
      body >= prevBody * 0.95 &&
      range >= 0.65 * atrW &&
      vrOk(1.00)
    ) {
      comp.push({
        codigo: 'ENGOLFO_ALTA_1W',
        nome: 'Engolfo de Alta Semanal c/ Volume',
        volRatio: round(volRatio, 2),
        semana: cur.dt,
      });
    }

    // 3. Piercing Line / Reversão de Fundo c/ Volume
    const prevMid = 0.5 * (prev.o + prev.c);
    if (
      prevBear &&
      prevBody >= 0.35 * atrW &&
      curBull &&
      (cur.l <= prev.l * 1.005 || cur.o <= prev.c * 1.005) &&
      cur.c > prevMid &&
      cur.c < prev.o &&
      vrOk(1.05)
    ) {
      comp.push({
        codigo: 'PIERCING_FUNDO_1W',
        nome: 'Piercing de Fundo Semanal c/ Volume',
        volRatio: round(volRatio, 2),
        semana: cur.dt,
      });
    }

    // 4. Harami de Fundo / Absorção Interna após queda relevante
    if (
      ret3w <= -0.07 &&
      prevBear &&
      prevBody >= 0.45 * atrW &&
      curBull &&
      cur.l >= prev.l * 0.99 &&
      cur.h <= prev.h * 1.01 &&
      posInRange >= 0.60 &&
      vrOk(0.85)
    ) {
      comp.push({
        codigo: 'HARAMI_FUNDO_1W',
        nome: 'Harami de Absorção em Fundo (1W)',
        volRatio: round(volRatio, 2),
        semana: cur.dt,
      });
    }

    // --- Padrões Vendedores (Rejeição em Teto / Exaustão / Clímax) ---
    // 1. Estrela Cadente / Pavio Superior Longo de Rejeição Semanal
    if (
      upperWick >= Math.max(1.6 * body, 0.42 * range) &&
      posInRange <= 0.45 &&
      range >= 0.50 * atrW &&
      vrOk(0.95)
    ) {
      vend.push({
        codigo: 'ESTRELA_CADENTE_1W',
        nome: 'Estrela Cadente / Rejeição Superior (1W)',
        volRatio: round(volRatio, 2),
        semana: cur.dt,
      });
    }

    // 2. Engolfo de Baixa Semanal c/ Volume Climático
    if (
      prevBull &&
      curBear &&
      cur.o >= prev.c * 0.992 &&
      cur.c <= prev.o &&
      body >= prevBody * 0.95 &&
      range >= 0.70 * atrW &&
      vrOk(1.10)
    ) {
      vend.push({
        codigo: 'ENGOLFO_BAIXA_1W',
        nome: 'Engolfo de Baixa Semanal c/ Volume',
        volRatio: round(volRatio, 2),
        semana: cur.dt,
      });
    }

    // 3. Barra Semanal de Distribuição Pesada / Rompimento (queda forte c/ fechamento próximo da mínima)
    const wkRet = prev.c > 0 ? (cur.c / prev.c - 1) : 0;
    if (
      curBear &&
      (
        ((wkRet <= -0.055 || body >= 0.80 * atrW) && posInRange <= 0.32 && vrOk(1.15)) ||
        (wkRet <= -0.090 && posInRange <= 0.25 && vrOk(0.90))
      )
    ) {
      vend.push({
        codigo: 'DISTRIBUICAO_PESADA_1W',
        nome: 'Barra Semanal de Distribuição / Rompimento',
        volRatio: round(volRatio, 2),
        semana: cur.dt,
      });
    }

    // 4. Clímax / Reversão de Topo Semanal (nova máxima de 16s seguida de fechamento negativo c/ volume climático)
    let hi16w = 0;
    for (let j = Math.max(0, idx - 16); j < idx; j++) if (wBars[j].h > hi16w) hi16w = wBars[j].h;
    if (
      curBear &&
      hi16w > 0 &&
      cur.h >= hi16w &&
      range >= 1.10 * atrW &&
      vrOk(1.25)
    ) {
      vend.push({
        codigo: 'CLIMAX_REVERSAO_TOPO_1W',
        nome: 'Clímax / Reversão de Topo c/ Volume (1W)',
        volRatio: round(volRatio, 2),
        semana: cur.dt,
      });
    }

    return { volRatio, comp, vend };
  }

  const curEv = evalOneWeek(wIdx);
  let comp = curEv.comp.slice();
  let vend = curEv.vend.slice();
  let volRatio = curEv.volRatio;

  // Se a última barra semanal tem <= 3 pregões (ex: quarta-feira) e ainda não anulou a semana anterior fechada,
  // preserva padrão confirmado na sexta-feira anterior caso a barra atual respeite a mínima/máxima do sinal.
  if (wBars[wIdx].nDays <= 3 && wIdx >= 2 && comp.length === 0 && vend.length === 0) {
    const prevClosed = evalOneWeek(wIdx - 1);
    const curW = wBars[wIdx], prevW = wBars[wIdx - 1];
    if (prevClosed.comp.length && curW.c >= prevW.l * 1.005 && curW.c >= prevW.c * 0.975) {
      comp = prevClosed.comp;
      if (!isNum(volRatio) && isNum(prevClosed.volRatio)) volRatio = prevClosed.volRatio;
    }
    if (prevClosed.vend.length && curW.c <= prevW.h * 0.995 && curW.c <= prevW.c * 1.025) {
      vend = prevClosed.vend;
      if (!isNum(volRatio) && isNum(prevClosed.volRatio)) volRatio = prevClosed.volRatio;
    }
  }

  // Exclusividade mútua: clímax vendedor em nova máxima de 16s nunca é martelo de suporte
  if (vend.length > 0 && comp.length > 0) {
    if (vend.some((x) => x.codigo === 'CLIMAX_REVERSAO_TOPO_1W' || x.codigo === 'ENGOLFO_BAIXA_1W')) {
      comp = [];
    } else {
      vend = [];
    }
  }

  const temPadraoVendedor1W = vend.length > 0;

  // Perda conjunta de aVWAP Balanço + POC (nunca rotula semana de candle comprador confirmado ex: Martelo 1W como rejeição vendedora!)
  const cNow = wBars[wIdx].c;
  if (comp.length === 0 && isNum(avwapEarn) && isNum(pocPrice) && cNow < avwapEarn && cNow < pocPrice) {
    let wasAboveRecent = false;
    for (let j = Math.max(0, wIdx - 3); j < wIdx; j++) {
      if (wBars[j].c >= avwapEarn || wBars[j].c >= pocPrice) { wasAboveRecent = true; break; }
    }
    if (wasAboveRecent) {
      res.perdeuAvwapEPoc = true;
      vend.push({
        codigo: 'PERDA_AVWAP_BALANCO_POC',
        nome: 'Perda de aVWAP Balanço + POC',
        volRatio: round(volRatio, 2),
        semana: wBars[wIdx].dt,
      });
    }
  }

  res.volRatio1W = round(volRatio, 2);
  res.compradores = comp;
  res.vendedores = vend;
  res.temComprador = comp.length > 0;
  res.temPadraoVendedor1W = temPadraoVendedor1W;
  res.temVendedor = vend.length > 0;
  if (comp.length) res.resumoCandle1W = comp.map((x) => x.nome).join(' + ');
  else if (vend.length) res.resumoCandle1W = vend.map((x) => x.nome).join(' + ');
  return res;
}

function classifyMonthlyCandle(mBars) {
  if (!mBars || !mBars.length) {
    return { codigo: 'SEM_DADO_1M', descricao: 'Sem barra mensal', volRatio1M: null, temComprador: false, temVendedor: false };
  }

  function evalMonthAt(idx) {
    if (idx < 0 || idx >= mBars.length) return null;
    const m = mBars[idx];
    const prev = idx >= 1 ? mBars[idx - 1] : null;
    // Pro-rata volume mensal apenas quando já há >= 10 pregões no mês corrente
    const mVolEff = m.nDays >= 10 ? (m.nDays < 18 ? m.v * (21.0 / m.nDays) : m.v) : null;
    let sumV = 0, cntV = 0;
    for (let j = Math.max(0, idx - 12); j < idx; j++) {
      if (mBars[j].v > 0 && mBars[j].nDays >= 14) { sumV += mBars[j].v; cntV++; }
    }
    const avgV = cntV > 0 ? (sumV / cntV) : 0;
    const volRatio1M = (avgV > 0 && isNum(mVolEff) && mVolEff > 0) ? round(mVolEff / avgV, 2) : (m.nDays >= 14 ? 1.0 : null);

    const range = Math.max(1e-6, m.h - m.l);
    const body = Math.abs(m.c - m.o);
    const lowerW = Math.min(m.o, m.c) - m.l;
    const upperW = m.h - Math.max(m.o, m.c);
    const pos = (m.c - m.l) / range;

    // Padrões mensais de reversão/absorção exigem >= 10 pregões no mês E confirmação de volume (volRatio1M)!
    if (m.nDays >= 10 && isNum(volRatio1M)) {
      if (
        prev && prev.c < prev.o && m.c > m.o &&
        m.c >= prev.o && m.o <= prev.c * 1.01 &&
        body >= Math.abs(prev.c - prev.o) * 0.95 &&
        volRatio1M >= 1.00
      ) {
        return { codigo: 'ENGOLFO_ALTA_1M', descricao: `Engolfo de alta mensal c/ volume (${volRatio1M.toFixed(2)}×)`, volRatio1M, temComprador: true, temVendedor: false };
      }
      if (lowerW >= Math.max(1.5 * body, 0.40 * range) && pos >= 0.55 && volRatio1M >= 0.90) {
        return { codigo: 'DEFESA_COMPRADORA_1M', descricao: `Martelo / defesa compradora mensal c/ volume (${volRatio1M.toFixed(2)}×)`, volRatio1M, temComprador: true, temVendedor: false };
      }
      if (
        prev && prev.c > prev.o && m.c < m.o &&
        m.o >= prev.c * 0.99 && m.c <= prev.o &&
        body >= Math.abs(prev.c - prev.o) * 0.95 &&
        volRatio1M >= 1.05
      ) {
        return { codigo: 'ENGOLFO_BAIXA_1M', descricao: `Engolfo de baixa mensal c/ volume (${volRatio1M.toFixed(2)}×)`, volRatio1M, temComprador: false, temVendedor: true };
      }
      if (upperW >= Math.max(1.6 * body, 0.42 * range) && pos <= 0.45 && volRatio1M >= 0.95) {
        return { codigo: 'REJEICAO_SUPERIOR_1M', descricao: `Estrela cadente / rejeição mensal c/ volume (${volRatio1M.toFixed(2)}×)`, volRatio1M, temComprador: false, temVendedor: true };
      }
    }

    if (m.c > m.o && pos >= 0.65) {
      return { codigo: 'EXPANSAO_ALTA_1M', descricao: 'Candle mensal de força compradora', volRatio1M, temComprador: false, temVendedor: false };
    }
    if (m.c < m.o && pos <= 0.35) {
      return { codigo: 'PRESSAO_VENDA_1M', descricao: 'Candle mensal de pressão vendedora', volRatio1M, temComprador: false, temVendedor: false };
    }
    return { codigo: 'NEUTRO_1M', descricao: 'Candle mensal em equilíbrio', volRatio1M, temComprador: false, temVendedor: false };
  }

  const lastIdx = mBars.length - 1;
  const curM = mBars[lastIdx];
  const curEv = evalMonthAt(lastIdx);

  // Proteção anti-ruído de início de mês (< 10 pregões, ex: dia 5 do mês): herda padrão confirmado no mês anterior fechado se não anulado
  if (curM.nDays < 10 && lastIdx >= 1 && !curEv.temComprador && !curEv.temVendedor) {
    const prevM = mBars[lastIdx - 1];
    const prevEv = evalMonthAt(lastIdx - 1);
    if (prevEv && prevEv.temComprador && curM.c >= prevM.l * 1.005 && curM.c >= prevM.c * 0.965) {
      return prevEv;
    }
    if (prevEv && prevEv.temVendedor && curM.c <= prevM.h * 0.995 && curM.c <= prevM.c * 1.035) {
      return prevEv;
    }
  }
  return curEv;
}

// ------------------------------------------------------------------ Clusterização de Suportes e Tetos Institucionais
function extractInstitutionalLevels(close, levelsRaw, atr10w, swingLo26w, swingHi52w) {
  const valid = levelsRaw.filter((x) => x && isNum(x.val) && x.val > 0);
  valid.sort((a, b) => a.val - b.val);

  // Agrupa níveis dentro de <= 2.0% de distância formando zonas de confluência institucional, respeitando direção (SUP vs RES)
  function buildClusters(items) {
    const cls = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const lastC = cls.length ? cls[cls.length - 1] : null;
      if (lastC && Math.abs(item.val - lastC.precoMedio) / lastC.precoMedio <= 0.020) {
        lastC.itens.push(item);
        let sW = 0, sP = 0;
        for (const it of lastC.itens) { sP += it.val * it.peso; sW += it.peso; }
        lastC.precoMedio = sP / sW;
        lastC.pesoTotal = sW;
      } else {
        cls.push({
          precoMedio: item.val,
          pesoTotal: item.peso,
          itens: [item],
        });
      }
    }
    for (const cl of cls) {
      cl.precoMedio = round(cl.precoMedio, 2);
      cl.nomes = cl.itens.map((x) => x.nome);
      cl.confluente = cl.itens.length >= 2;
      cl.distPct = round(((cl.precoMedio / close) - 1) * 100, 2);
    }
    return cls;
  }

  const clusters = buildClusters(valid);
  const supClusters = buildClusters(valid.filter((x) => x.papel !== 'RES'));
  const resClusters = buildClusters(valid.filter((x) => x.papel !== 'SUP'));

  // Suportes: níveis compatíveis com suporte em ou abaixo de Close * 1.025 (permite reconhecer teste ativo do suporte)
  const supCands = supClusters.filter((c) => c.precoMedio <= close * 1.025);
  // Ordena priorizando proximidade razoável + força de confluência
  supCands.sort((a, b) => {
    const scoreA = a.pesoTotal - Math.abs(close - a.precoMedio) / close * 12;
    const scoreB = b.pesoTotal - Math.abs(close - b.precoMedio) / close * 12;
    return scoreB - scoreA;
  });

  const suportePrimario = supCands.length ? supCands[0] : null;

  // Próximo suporte estritamente abaixo do preço atual (para instrução exata de `AGUARDAR PISO`)
  const supStrictlyBelow = supClusters
    .filter((c) => c.precoMedio <= close * 0.985)
    .sort((a, b) => b.precoMedio - a.precoMedio);

  let proximoSuporteAbaixo = supStrictlyBelow.length ? supStrictlyBelow[0] : null;
  if (!proximoSuporteAbaixo) {
    const fallbackPx = (isNum(swingLo26w) && swingLo26w < close * 0.985)
      ? swingLo26w
      : (close - 2.2 * (isNum(atr10w) && atr10w > 0 ? atr10w : close * 0.05));
    proximoSuporteAbaixo = {
      precoMedio: round(Math.max(0.05, fallbackPx), 2),
      nomes: ['Mínima 26s / Banda 2.2×ATR10s'],
      confluente: false,
      distPct: round(((Math.max(0.05, fallbackPx) / close) - 1) * 100, 2),
    };
  }

  // Tetos / Resistências: níveis compatíveis com teto/resistência em ou acima de Close * 0.975 (nunca usa VAL / Nó Suporte / Chandelier!)
  const resCands = resClusters.filter((c) => c.precoMedio >= close * 0.975);
  resCands.sort((a, b) => {
    const scoreA = a.pesoTotal - Math.abs(a.precoMedio - close) / close * 12;
    const scoreB = b.pesoTotal - Math.abs(b.precoMedio - close) / close * 12;
    return scoreB - scoreA;
  });

  let tetoPrimario = resCands.length ? resCands[0] : null;
  if (!tetoPrimario) {
    const hiRef = (isNum(swingHi52w) && swingHi52w >= close * 0.98) ? swingHi52w : (close + 2.5 * (atr10w || close * 0.05));
    tetoPrimario = {
      precoMedio: round(hiRef, 2),
      nomes: ['Topo 52s / Extensão ATR'],
      confluente: false,
      distPct: round(((hiRef / close) - 1) * 100, 2),
    };
  }

  const emTesteDePiso = Boolean(
    suportePrimario &&
    close >= suportePrimario.precoMedio * 0.965 &&
    close <= suportePrimario.precoMedio * 1.045
  );
  const emTesteDeTeto = Boolean(
    tetoPrimario &&
    close >= tetoPrimario.precoMedio * 0.960 &&
    close <= tetoPrimario.precoMedio * 1.035
  );

  return {
    clusters,
    suportePrimario: suportePrimario || proximoSuporteAbaixo,
    proximoSuporteAbaixo,
    tetoPrimario,
    emTesteDePiso,
    emTesteDeTeto,
  };
}

// ------------------------------------------------------------------ Perfil Técnico Completo (1D + 1W + 1M)
function computeTacticalCandleProfile(dailyBars, benchDailyBars, opts) {
  const o = opts || {};
  const bars = normalizeBars(dailyBars);
  const n = bars.length;
  if (n < 15) {
    return {
      status: 'HISTORICO_INSUFICIENTE',
      nBarrasDiarias: n,
      nBarrasSemanais: 0,
      faseNum: null,
      fase2d: 'SEM_HISTORICO',
      faseDescricao: 'Histórico OHLCV insuficiente (< 15 pregões)',
      semanasNaFase: 0,
      benchEtf: o.benchEtf || 'SPY',
      rsMansfield: null,
      rsDelta4wPct: null,
      rsStatus: 'SEM_HISTORICO',
      suporteInstitucional: null,
      proximoSuporteAbaixo: null,
      tetoInstitucional: null,
      candles1W: { volRatio1W: null, compradores: [], vendedores: [], temComprador: false, temVendedor: false, resumoCandle1W: 'Sem histórico' },
      candle1M: { codigo: 'SEM_DADO_1M', descricao: 'Sem histórico', volRatio1M: null, temComprador: false, temVendedor: false },
    };
  }

  const closes = bars.map((b) => b[4]);
  const sma50Arr = smaSeries(closes, 50);
  const sma200Arr = smaSeries(closes, 200);
  if (n < 200 && isNum(o.precomputedSma200) && o.precomputedSma200 > 0) {
    sma200Arr[n - 1] = o.precomputedSma200;
    if (n >= 21 && isNum(o.precomputedSma200Prev20) && o.precomputedSma200Prev20 > 0) {
      sma200Arr[n - 21] = o.precomputedSma200Prev20;
    }
  }
  if (n < 50 && isNum(o.precomputedSma50) && o.precomputedSma50 > 0) {
    sma50Arr[n - 1] = o.precomputedSma50;
  }
  const ema21Arr = emaSeries(closes, 21);
  const atr20Arr = atrFromBars(bars, 20, false);
  const oscArr = computeMomentumOsc(closes, atr20Arr);

  let wBars = aggregateTimeframe(bars, '1W');
  let mBars = aggregateTimeframe(bars, '1M');
  if (n < 200 && Array.isArray(o.weeklyBars) && o.weeklyBars.length > wBars.length) {
    const wNormRaw = normalizeBars(o.weeklyBars);
    // Consolida eventuais barras da mesma semana ISO para nunca duplicar semana em formação
    const wByKey = [];
    for (let i = 0; i < wNormRaw.length; i++) {
      const wb = wNormRaw[i];
      const wk = isoWeekKey(wb[0]);
      const prev = wByKey.length ? wByKey[wByKey.length - 1] : null;
      if (prev && prev.wk === wk) {
        if (wb[0] > prev.bar[0]) prev.bar[0] = wb[0];
        prev.bar[2] = Math.max(prev.bar[2], wb[2]);
        prev.bar[3] = Math.min(prev.bar[3], wb[3]);
        prev.bar[4] = wb[4];
        prev.bar[5] += wb[5];
      } else {
        wByKey.push({ wk, bar: wb.slice() });
      }
    }
    const wNorm = wByKey.map((x) => x.bar);
    if (wNorm.length > wBars.length) {
      const dTailMap = new Map();
      const dCountMap = new Map();
      const firstDailyWk = n > 0 ? isoWeekKey(bars[0][0]) : '';
      for (let i = 0; i < n; i++) {
        const wk = isoWeekKey(bars[i][0]);
        dTailMap.set(wk, i);
        dCountMap.set(wk, (dCountMap.get(wk) || 0) + 1);
      }
      wBars = wNorm.map((wb, idx) => {
        const wk = isoWeekKey(wb[0]);
        const eIdx = dTailMap.has(wk) ? dTailMap.get(wk) : (idx === wNorm.length - 1 ? n - 1 : 0);
        const nd = (wk > firstDailyWk && dCountMap.has(wk)) ? Math.min(5, dCountMap.get(wk)) : 5;
        return { dt: wb[0], startDt: wb[0], o: wb[1], h: wb[2], l: wb[3], c: wb[4], v: wb[5], nDays: nd, key: wk, endIdx: eIdx };
      });
      mBars = aggregateTimeframe(wNorm, '1M').map((mb) => Object.assign({}, mb, { nDays: mb.nDays * 4 }));
    }
  }
  const wN = wBars.length;
  const wCloses = wBars.map((w) => w.c);
  const sma10wArr = smaSeries(wCloses, 10);
  const sma30wArr = smaSeries(wCloses, 30);
  const atr10wArr = atrFromBars(wBars, 10, true);

  const close = closes[n - 1];
  const lastDate = bars[n - 1][0];
  const sma50 = sma50Arr[n - 1];
  const sma200 = sma200Arr[n - 1];
  const ema21 = ema21Arr[n - 1];
  const atr20 = atr20Arr[n - 1];
  const sma10w = sma10wArr[wN - 1];
  const sma30w = sma30wArr[wN - 1];
  const atr10w = atr10wArr[wN - 1];
  const slope30wPct = (wN >= 34 && isNum(sma30w) && isNum(sma30wArr[wN - 5]) && sma30wArr[wN - 5] > 0)
    ? round(((sma30w / sma30wArr[wN - 5]) - 1) * 100, 2)
    : null;

  // Golden Cross / Death Cross (últimos 45 pregões)
  let crossState = (!isNum(sma50) || !isNum(sma200)) ? 'HIST_CURTO' : (sma50 > sma200 ? 'BULL_ALIGNED' : 'BEAR_ALIGNED');
  if (n >= 205) {
    for (let i = n - 1; i >= Math.max(200, n - 45); i--) {
      const dNow = sma50Arr[i] - sma200Arr[i];
      const dPrev = sma50Arr[i - 1] - sma200Arr[i - 1];
      if (dPrev <= 0 && dNow > 0) { crossState = 'GOLDEN_CROSS'; break; }
      if (dPrev >= 0 && dNow < 0) { crossState = 'DEATH_CROSS'; break; }
    }
  }

  // aVWAPs (Topo 180d, Fundo 180d, Último Balanço)
  const win180 = Math.max(0, n - Math.min(n, 180));
  let hiIdx = win180, loIdx = win180;
  for (let i = win180; i < n; i++) {
    if (bars[i][2] > bars[hiIdx][2]) hiIdx = i;
    if (bars[i][3] < bars[loIdx][3]) loIdx = i;
  }
  let earnIdx = -1;
  if (o.ultResultadoIso) {
    const cut = String(o.ultResultadoIso).slice(0, 10);
    for (let i = 0; i < n; i++) {
      if (bars[i][0] >= cut) { earnIdx = i; break; }
    }
  }
  if (earnIdx < 0 || earnIdx >= n - 1) earnIdx = Math.max(0, n - Math.min(n, 45));

  const avwapTopo = anchoredVwapAtEnd(bars, hiIdx);
  const avwapFundo = anchoredVwapAtEnd(bars, loIdx);
  const avwapBalanco = anchoredVwapAtEnd(bars, earnIdx);

  // Volume Profile (180 pregões)
  const vp = computeVolumeProfile(bars.slice(win180), 24);

  // Chandelier Semanal (12 semanas) & Swing Highs/Lows
  let peak12w = 0, peak52w = 0, low12w = Infinity, low26w = Infinity;
  for (let i = Math.max(0, wN - 12); i < wN; i++) {
    if (wBars[i].h > peak12w) peak12w = wBars[i].h;
    if (wBars[i].l < low12w) low12w = wBars[i].l;
  }
  for (let i = Math.max(0, wN - 26); i < wN; i++) {
    if (wBars[i].l < low26w) low26w = wBars[i].l;
  }
  for (let i = Math.max(0, wN - 52); i < wN; i++) {
    if (wBars[i].h > peak52w) peak52w = wBars[i].h;
  }
  const chandelierSemanal = (isNum(atr10w) && peak12w > 0) ? round(peak12w - 2.8 * atr10w, 2) : null;
  const perdeuChandelierSemanal = Boolean(isNum(chandelierSemanal) && close < chandelierSemanal);

  // 2d: Fase Atual + Semanas na Fase + Histórico Recente de Fase 4 / Quebra (100% puro em preço/volume, imune a feriados e pausas de 1s!)
  const faseNum = classifyPhasePureAt(n - 1, bars, sma50Arr, sma200Arr, oscArr, wBars, sma10wArr, sma30wArr);
  const candles1W = detectWeeklyCandlePatterns(wBars, wN - 1, atr10wArr, avwapBalanco, vp.pocPrice);
  const candle1M = classifyMonthlyCandle(mBars);

  // Quebra estrutural Fase 3 -> 4 (ou perda severa de Chandelier Semanal + MM50 + POC/aVWAP/Death Cross com distribuição)
  const quebraEstrutural3Para4 = Boolean(
    faseNum === 4 ||
    (
      faseNum === 3 &&
      perdeuChandelierSemanal &&
      isNum(sma50) && close < sma50 &&
      isNum(sma10w) && close < sma10w &&
      (candles1W.perdeuAvwapEPoc || candles1W.temVendedor || crossState === 'DEATH_CROSS') &&
      (isNum(vp.pocPrice) ? close < vp.pocPrice : true)
    )
  );

  let semanasNaFase = 0;
  let faseAnterior = null;
  let semanasFase4Janela10w = faseNum === 4 ? 1 : 0;
  let semanasQuebraEstrutural10w = quebraEstrutural3Para4 ? 1 : 0;
  let maxClose6w = close;
  for (let wBack = Math.max(0, wN - 6); wBack < wN; wBack++) {
    if (wBars[wBack].c > maxClose6w) maxClose6w = wBars[wBack].c;
  }
  if (faseNum != null) {
    semanasNaFase = 1;
    let contandoConsecutivas = true;
    for (let wPrev = wN - 2; wPrev >= Math.max(0, wN - 62); wPrev--) {
      const bPrev = wBars[wPrev].endIdx;
      if (bPrev < 35) break;
      const fPrev = classifyPhasePureAt(bPrev, bars, sma50Arr, sma200Arr, oscArr, wBars, sma10wArr, sma30wArr);
      if (fPrev == null) break;
      if (wN - 1 - wPrev < 10) {
        if (fPrev === 4) {
          semanasFase4Janela10w++;
          semanasQuebraEstrutural10w++;
        } else if (fPrev === 3) {
          let pk12Prev = 0;
          for (let j = Math.max(0, wPrev - 11); j <= wPrev; j++) if (wBars[j].h > pk12Prev) pk12Prev = wBars[j].h;
          const atrPrev = atr10wArr[wPrev];
          const chPrev = (isNum(atrPrev) && pk12Prev > 0) ? (pk12Prev - 2.8 * atrPrev) : null;
          const cPrev = bars[bPrev][4];
          if (
            isNum(chPrev) && cPrev < chPrev &&
            isNum(sma50Arr[bPrev]) && cPrev < sma50Arr[bPrev] &&
            isNum(sma10wArr[wPrev]) && wBars[wPrev].c < sma10wArr[wPrev]
          ) {
            semanasQuebraEstrutural10w++;
          }
        }
      }
      if (contandoConsecutivas) {
        if (fPrev === faseNum) semanasNaFase++;
        else { faseAnterior = fPrev; contandoConsecutivas = false; }
      }
      if (!contandoConsecutivas && (wN - 1 - wPrev >= 10)) break;
    }
  }

  // Sub-rotulagem descritiva da Fase 2d
  const FASE_MAP = {
    1: { cod: 'FASE_1_BASE', desc: 'Fase 1 · Base / Acumulação' },
    2: { cod: 'FASE_2_ALTA', desc: 'Fase 2 · Tendência de Alta' },
    3: { cod: 'FASE_3_TOPO_LATERAL', desc: (perdeuChandelierSemanal && candles1W.temVendedor) ? 'Fase 3 · Topo / Distribuição' : 'Fase 3 · Lateral / Transição' },
    4: { cod: 'FASE_4_QUEDA', desc: 'Fase 4 · Queda / Pressão Vendedora' },
  };
  const fInfo = FASE_MAP[faseNum] || { cod: 'HIST_CURTO', desc: 'IPO Recente / Base Curta OHLCV' };

  // Estrutura Institucional de Suporte e Teto (direcional: níveis exclusivos de piso nunca poluem teto e vice-versa)
  const rawLevels = [
    { nome: 'MM200', val: sma200, peso: 3.0, papel: 'AMBOS' },
    { nome: 'MM30w', val: sma30w, peso: 2.8, papel: 'AMBOS' },
    { nome: 'POC Volume 180d', val: vp.pocPrice, peso: 2.8, papel: 'AMBOS' },
    { nome: 'aVWAP Balanço', val: avwapBalanco, peso: 2.5, papel: 'AMBOS' },
    { nome: 'aVWAP Fundo 180d', val: avwapFundo, peso: 2.4, papel: 'SUP' },
    { nome: 'aVWAP Topo 180d', val: avwapTopo, peso: 2.4, papel: 'RES' },
    { nome: 'MM50', val: sma50, peso: 2.0, papel: 'AMBOS' },
    { nome: 'MM10w', val: sma10w, peso: 1.8, papel: 'AMBOS' },
    { nome: 'Value Area Low', val: vp.valLow, peso: 1.7, papel: 'SUP' },
    { nome: 'Value Area High', val: vp.vahHigh, peso: 1.7, papel: 'RES' },
    { nome: 'Nó Volume Suporte', val: vp.suporteVolumeAbaixo, peso: 1.6, papel: 'SUP' },
    { nome: 'Nó Volume Resistência', val: vp.resistenciaVolumeAcima, peso: 1.6, papel: 'RES' },
    { nome: 'Chandelier Semanal', val: !perdeuChandelierSemanal ? chandelierSemanal : null, peso: 1.8, papel: 'SUP' },
    { nome: 'Swing Low 12s', val: Number.isFinite(low12w) ? low12w : null, peso: 1.6, papel: 'SUP' },
    { nome: 'Topo 12s', val: peak12w > 0 ? peak12w : null, peso: 1.6, papel: 'RES' },
  ];
  const inst = extractInstitutionalLevels(close, rawLevels, atr10w, Number.isFinite(low26w) ? low26w : null, peak52w > 0 ? peak52w : null);

  // Mansfield RS contra ETF contextual do layer
  const rs = computeWeeklyMansfieldRS(wBars, benchDailyBars, o.benchWeeklyBars || null);

  return {
    status: 'OK',
    ultimaData: lastDate,
    close: round(close, 2),
    nBarrasDiarias: n,
    nBarrasSemanais: wN,
    faseNum,
    fase2d: fInfo.cod,
    faseDescricao: fInfo.desc,
    semanasNaFase,
    semanasFase4Janela10w,
    semanasQuebraEstrutural10w,
    maxClose6w: round(maxClose6w, 2),
    faseAnterior,
    quebraEstrutural3Para4,
    benchEtf: o.benchEtf || 'SPY',
    rsMansfield: rs.rsMansfield,
    rsDelta4wPct: rs.rsDelta4wPct,
    rsStatus: rs.rsStatus,
    medias: {
      sma50: round(sma50, 2),
      sma200: round(sma200, 2),
      ema21: round(ema21, 2),
      sma10w: round(sma10w, 2),
      sma30w: round(sma30w, 2),
      vsSma50Pct: (isNum(sma50) && sma50 > 0) ? round(((close / sma50) - 1) * 100, 2) : null,
      vsSma200Pct: (isNum(sma200) && sma200 > 0) ? round(((close / sma200) - 1) * 100, 2) : null,
      vsSma30wPct: (isNum(sma30w) && sma30w > 0) ? round(((close / sma30w) - 1) * 100, 2) : null,
      slope30wPct,
      crossState,
    },
    ancorasInstitucionais: {
      pocPrice: round(vp.pocPrice, 2),
      valLow: round(vp.valLow, 2),
      vahHigh: round(vp.vahHigh, 2),
      bolsaoLivreAcima: vp.bolsaoLivreAcima,
      avwapTopo: round(avwapTopo, 2),
      avwapFundo: round(avwapFundo, 2),
      avwapBalanco: round(avwapBalanco, 2),
      chandelierSemanal,
      perdeuChandelierSemanal,
      peak12w: peak12w > 0 ? round(peak12w, 2) : null,
      atr20d: round(atr20, 2),
      atr10w: round(atr10w, 2),
      osciladorAlinhamento: round(oscArr[n - 1], 2),
      drawdown52wPct: peak52w > 0 ? round(((close / peak52w) - 1) * 100, 2) : null,
    },
    suporteInstitucional: inst.suportePrimario,
    proximoSuporteAbaixo: inst.proximoSuporteAbaixo,
    tetoInstitucional: inst.tetoPrimario,
    emTesteDePiso: inst.emTesteDePiso,
    emTesteDeTeto: inst.emTesteDeTeto,
    candles1W,
    candle1M,
  };
}

// ------------------------------------------------------------------ Emissão dos Sinais Táticos 2b, 2a e 2c
function emitirSinaisTaticos(fundEval, tecProfile) {
  const f = fundEval || {};
  const t = tecProfile || {};
  const px = isNum(t.close) ? t.close : f.preco;
  const vPiso = f.valorPiso;
  const vJusto = f.valorJusto;
  const vTeto = f.valorTeto;

  const solv = f.portaoSolvencia || 'APROVADO';
  const quarentenaSec = Boolean(f.quarentenaSec);
  const redFlagsAtivos = f.redFlagsAtivos || [];
  const isPreRec = f.arquetipo === 'PRE_RECEITA_OPCAO';

  const supPx = (t.proximoSuporteAbaixo && isNum(t.proximoSuporteAbaixo.precoMedio))
    ? t.proximoSuporteAbaixo.precoMedio
    : ((t.suporteInstitucional && isNum(t.suporteInstitucional.precoMedio)) ? t.suporteInstitucional.precoMedio : null);
  const supRef = (t.suporteInstitucional && isNum(t.suporteInstitucional.precoMedio)) ? t.suporteInstitucional : t.proximoSuporteAbaixo;
  const tetoRef = t.tetoInstitucional;

  const fmtUsd = (v) => (isNum(v) ? `US$ ${v.toFixed(2)}` : 'n/d');
  const supLabel = supPx != null
    ? `${fmtUsd(supPx)} (${((t.proximoSuporteAbaixo && t.proximoSuporteAbaixo.nomes) || ['suporte']).slice(0, 2).join(' + ')})`
    : 'aguardar base';

  const c1w = t.candles1W || {};
  const c1m = t.candle1M || {};
  const fase = t.fase2d || 'HIST_CURTO';
  const temCandleComp = Boolean(c1w.temComprador);
  const temCandleVend = Boolean(c1w.temVendedor);
  const baseCurta = Boolean(f.baseCurta);
  const crossState = (t.medias && t.medias.crossState) || '';
  const bolsaoLivre = Boolean(t.ancorasInstitucionais && t.ancorasInstitucionais.bolsaoLivreAcima);
  const emPisoConfluente = Boolean(
    t.emTesteDePiso || (supRef && supRef.confluente && isNum(px) && px > 0 && Math.abs(px - supRef.precoMedio) / px <= 0.055)
  );

  // Posição na régua estática trimestral
  const dentroDoJusto = isNum(px) && isNum(vJusto) && vJusto > 0 && px <= vJusto;
  const descontoForte = isNum(px) && isNum(vJusto) && vJusto > 0 && px <= vJusto * (solv === 'ATENCAO' || baseCurta ? 0.85 : 0.96);
  const acimaDoJusto = isNum(px) && isNum(vJusto) && vJusto > 0 && px > vJusto;
  const acimaDoTeto = isNum(px) && isNum(vTeto) && vTeto > 0 && px > vTeto;
  const pertoOuAcimaDoTeto = isNum(px) && isNum(vTeto) && vTeto > 0 && px >= vTeto * 0.95;
  const muitoAcimaDoTeto = isNum(px) && isNum(vTeto) && vTeto > 0 && px >= vTeto * 1.18;

  // -------------------- 2b: Para quem NÃO tem a ação --------------------
  let sinal2b = 'AGUARDAR PISO';
  let detalhe2b = '';

  if (solv === 'VETO_SOLVENCIA') {
    sinal2b = 'VETADO (SOLVÊNCIA ELIMINATÓRIA)';
    detalhe2b = f.motivoSolvencia || 'Reprovado no portão eliminatório de solvência/queima/diluição';
  } else if (quarentenaSec) {
    sinal2b = 'QUARENTENA SEC (BLOQUEIO DE COMPRA)';
    detalhe2b = `Alerta SEC ativo não sanado: ${redFlagsAtivos.map((r) => r.codigo).join(', ')}`;
  } else if (isPreRec) {
    sinal2b = 'OPÇÃO PRÉ-RECEITA (FORA DO NÚCLEO)';
    const cautelaF4 = fase === 'FASE_4_QUEDA' ? ' [cautela: estrutura semanal em Fase 4]' : '';
    detalhe2b = `Pré-receita: avaliar apenas como opcionalidade limitada (Piso caixa ${fmtUsd(vPiso)} · Teto ${fmtUsd(vTeto)})${cautelaF4}`;
  } else if (dentroDoJusto && (solv === 'APROVADO' || descontoForte)) {
    const tagsExtras = [];
    if (crossState === 'GOLDEN_CROSS') tagsExtras.push('Golden Cross');
    if (bolsaoLivre) tagsExtras.push('bolsão livre de volume acima');
    if (c1m.temComprador) tagsExtras.push(`1M: ${c1m.codigo}`);
    const extraTxt = tagsExtras.length ? ` [${tagsExtras.join(' · ')}]` : '';

    if (fase === 'FASE_2_ALTA' && !temCandleVend && !baseCurta) {
      sinal2b = 'COMPRA CONFIRMADA (FASE 2)';
      detalhe2b = `Preço ${fmtUsd(px)} <= Valor Justo ${fmtUsd(vJusto)} em Fase 2 confirmada (${t.semanasNaFase || 1} sem) + RS ${t.rsStatus}${extraTxt}`;
    } else if (fase !== 'FASE_4_QUEDA' && emPisoConfluente && temCandleComp) {
      sinal2b = 'GATILHO TÁTICO EM PISO INSTITUCIONAL';
      detalhe2b = `DEFESA PISO 1W · ACUMULAÇÃO — Desconto (${fmtUsd(px)} vs Justo ${fmtUsd(vJusto)}) + suporte ${fmtUsd(supRef.precoMedio)} (${supRef.nomes.slice(0, 2).join('+')}) + ${c1w.resumoCandle1W}${extraTxt}: acumulação defensiva em suporte com baixo risco de tombo (7%), porém tração historicamente mais lenta que Compra · Fase 2`;
    } else {
      sinal2b = 'AGUARDAR PISO';
      const notaDefesaF4 = (fase === 'FASE_4_QUEDA' && temCandleComp) ? ` [defesa preliminar ${c1w.resumoCandle1W}, aguardar saída da Fase 4]` : '';
      detalhe2b = `Descontada (${fmtUsd(px)} <= Justo ${fmtUsd(vJusto)}), mas ${fase === 'FASE_4_QUEDA' ? 'em Fase 4' : 'sem confirmação semanal'}${notaDefesaF4}; próximo suporte institucional em ${supLabel}`;
    }
  } else {
    sinal2b = 'AGUARDAR PISO';
    const alvoEntrada = isNum(vJusto) && isNum(supPx) ? Math.min(vJusto, supPx) : (supPx || vJusto);
    detalhe2b = `Acima do Valor Justo (${fmtUsd(px)} vs Justo ${fmtUsd(vJusto)} · Teto ${fmtUsd(vTeto)}); aguardar recuo ao suporte institucional ${supLabel} (zona <= ${fmtUsd(alvoEntrada)})`;
  }

  // -------------------- 2c: Proteção Estrutural / Saída (Para quem TEM a ação) --------------------
  let sinal2c = 'SEM QUEBRA ESTRUTURAL';
  let detalhe2c = 'Tese, solvência e estrutura semanal sem rompimento crítico';
  let acionou2c = false;
  let observacaoPisoFase4 = false;

  const pSobreJustoLive = (isNum(px) && isNum(vJusto) && vJusto > 0) ? (px / vJusto) : null;
  const descontoProfundo2c = isNum(pSobreJustoLive) && pSobreJustoLive <= 0.88;
  const semF4Recentes = isNum(t.semanasFase4Janela10w) ? t.semanasFase4Janela10w : (t.semanasNaFase || 1);
  const semQuebraRecentes = isNum(t.semanasQuebraEstrutural10w)
    ? t.semanasQuebraEstrutural10w
    : (isNum(t.semanasFase4Janela10w) ? Math.max(t.semanasFase4Janela10w, t.quebraEstrutural3Para4 ? 1 : 0) : (t.semanasNaFase || 1));
  const veioDeCimaRecente = (isNum(t.maxClose6w) && isNum(vJusto) && vJusto > 0) ? (t.maxClose6w / vJusto > 0.90) : true;
  const inicioRompimento3Para4 = Boolean(t.quebraEstrutural3Para4 && semQuebraRecentes <= 2 && veioDeCimaRecente);

  if (solv === 'VETO_SOLVENCIA' || quarentenaSec) {
    acionou2c = true;
    sinal2c = 'REVISAR / SAIR (VETO OU RED FLAG SEC)';
    detalhe2c = solv === 'VETO_SOLVENCIA'
      ? `Veto fundamental de solvência: ${f.motivoSolvencia}`
      : `Red Flag SEC em quarentena: ${redFlagsAtivos.map((r) => r.codigo).join(', ')}`;
  } else if (t.quebraEstrutural3Para4) {
    // Anti-"Vender no Fundo": ativo APROVADO em solvência e sem quarentena SEC que JÁ caiu para forte desconto (P/Justo <= 0.88x)
    // após várias semanas em Fase 4 (ou em Fase 3 acima do Piso) não deve acionar venda tardia no fundo!
    if (solv === 'APROVADO' && !isPreRec && descontoProfundo2c && !inicioRompimento3Para4) {
      acionou2c = false;
      if (fase === 'FASE_4_QUEDA') {
        observacaoPisoFase4 = true;
        sinal2c = 'OBSERVAÇÃO DE PISO EM FASE 4 (DESCONTO PROFUNDO — NÃO VENDER NO FUNDO)';
        const notaDef = temCandleComp ? ` [${c1w.resumoCandle1W} próximo ao Piso ${fmtUsd(vPiso)}]` : '';
        detalhe2c = `Já descontada (${(pSobreJustoLive * 100).toFixed(0)}% do Valor Justo ${fmtUsd(vJusto)}, Piso ${fmtUsd(vPiso)}) após ${semF4Recentes} sem em Fase 4 com Solvência APROVADO${notaDef} — não vender no fundo; aguardar saída da Fase 4`;
      } else {
        sinal2c = 'SEM QUEBRA ESTRUTURAL';
        detalhe2c = `Em ${t.faseDescricao} já com desconto fundamental (${(pSobreJustoLive * 100).toFixed(0)}% do Valor Justo ${fmtUsd(vJusto)}) e Solvência APROVADO — sem gatilho de venda no fundo`;
      }
    } else {
      acionou2c = true;
      sinal2c = 'ALERTA ESTRUTURA 3→4 (AVALIAR PESO / TESE)';
      const chTxt = t.ancorasInstitucionais && isNum(t.ancorasInstitucionais.chandelierSemanal)
        ? `Chandelier 1W ${fmtUsd(t.ancorasInstitucionais.chandelierSemanal)}`
        : 'MM50/MM200';
      const dcTxt = crossState === 'DEATH_CROSS' ? ' [Death Cross ativo]' : '';
      const ctxVal2c = acimaDoJusto
        ? ` ainda acima do Valor Justo (${fmtUsd(vJusto)})`
        : ` (próximo piso técnico ${supLabel})`;
      detalhe2c = `Perdeu estrutura semanal Fase 3→4 (${t.faseDescricao}, ${t.semanasNaFase || 1} sem; perdeu ${chTxt} e suporte médio${dcTxt})${ctxVal2c} — confrontar com o peso na carteira e a convicção da Tese CL, sem zerar tese saudável automaticamente`;
    }
  }

  // -------------------- 2a: Gestão Tática de Faixa (Para quem TEM a ação) --------------------
  let sinal2a = 'MANTER POSIÇÃO';
  let detalhe2a = '';

  const rejMensal = Boolean(c1m.temVendedor);
  const temPadraoVend1W = Boolean(c1w.temPadraoVendedor1W);
  const perdeuChand = Boolean(t.ancorasInstitucionais && t.ancorasInstitucionais.perdeuChandelierSemanal);
  // Em Fase 1 (Base), exige padrão vendedor real (1W ou 1M acima do teto); NUNCA dispara TRIM TÁTICO em candle 1W comprador!
  const gatilhoVendValidoFase = fase === 'FASE_1_BASE'
    ? (temPadraoVend1W || (pertoOuAcimaDoTeto && rejMensal))
    : (temCandleVend || c1w.perdeuAvwapEPoc || (pertoOuAcimaDoTeto && rejMensal));
  // Abaixo de 0.95x Valor Teto, "Teste de Teto / Rejeição" exige proximidade do topo recente (evita vender fundo de recuo perto do Valor Justo) e padrão real de rejeição
  const peak12wRef = t.ancorasInstitucionais && isNum(t.ancorasInstitucionais.peak12w) ? t.ancorasInstitucionais.peak12w : null;
  const pertoDoTopoRecente = !isNum(peak12wRef) || peak12wRef <= 0 || (isNum(px) && px >= peak12wRef * 0.90);
  const acimaDoJustoRelevante = isNum(px) && isNum(vJusto) && vJusto > 0 && px >= vJusto * 1.04;
  const rejeicaoTetoAbaixoValorTeto = Boolean(
    acimaDoJustoRelevante &&
    t.emTesteDeTeto &&
    pertoDoTopoRecente &&
    (temPadraoVend1W || rejMensal)
  );
  const testeTetoComRejeicao = Boolean(
    !temCandleComp &&
    ((pertoOuAcimaDoTeto && gatilhoVendValidoFase) || rejeicaoTetoAbaixoValorTeto)
  );
  const euforiaExtrema = Boolean(
    !temCandleComp &&
    fase !== 'FASE_1_BASE' &&
    muitoAcimaDoTeto &&
    (temCandleVend || perdeuChand || rejMensal)
  );

  const tendenciaSemanalIntacta = Boolean(
    fase === 'FASE_2_ALTA' &&
    isNum(t.medias && t.medias.slope30wPct) &&
    t.medias.slope30wPct > 0 &&
    isNum(t.rsMansfield) &&
    t.rsMansfield > 0 &&
    !perdeuChand
  );

  if (acionou2c) {
    sinal2a = 'PRIORIZAR PROTEÇÃO 2C';
    detalhe2a = `Gestão de faixa subordinada ao gatilho estrutural 2c: ${sinal2c}`;
  } else if (observacaoPisoFase4) {
    sinal2a = 'MANTER EM OBSERVAÇÃO DE PISO (DESCONTADA EM FASE 4 — NÃO VENDER NO FUNDO / NÃO AUMENTAR ANTES DO PISO)';
    const notaDef = temCandleComp ? ` (${c1w.resumoCandle1W} em formação)` : '';
    detalhe2a = `Preço ${fmtUsd(px)} (${(pSobreJustoLive * 100).toFixed(0)}% do Justo ${fmtUsd(vJusto)}, perto do Piso ${fmtUsd(vPiso)})${notaDef}; manter sem vender no fundo e aguardar confirmação fora da Fase 4 / suporte ${supLabel}`;
  } else if (testeTetoComRejeicao || euforiaExtrema) {
    const tetoTxt = tetoRef ? `${fmtUsd(tetoRef.precoMedio)} (${tetoRef.nomes.slice(0, 2).join('+')})` : fmtUsd(vTeto);
    const gatilhoTxt = temCandleVend
      ? c1w.resumoCandle1W
      : (rejMensal ? c1m.descricao : `Perda Chandelier 1W (${fmtUsd(t.ancorasInstitucionais && t.ancorasInstitucionais.chandelierSemanal)})`);
    if (tendenciaSemanalIntacta) {
      sinal2a = 'MANTER · APERTAR STOP (FASE 2 FORTE — TENDÊNCIA INTACTA)';
      const zonaTetoTxt = acimaDoTeto
        ? `acima do Valor Teto (${fmtUsd(vTeto)})`
        : `em teste de teto (${tetoTxt} · Valor Teto ${fmtUsd(vTeto)})`;
      detalhe2a = `Candle de realização (${gatilhoTxt}) ${zonaTetoTxt}, mas a Fase 2 com MM30s ↑ (+${t.medias.slope30wPct.toFixed(1)}%) e RS > 0 (+${t.rsMansfield.toFixed(1)}%) segue intacta — manter posição apenas com alerta visual de stop no Chandelier 1W (${fmtUsd(t.ancorasInstitucionais && t.ancorasInstitucionais.chandelierSemanal)})`;
    } else {
      if (temCandleVend) {
        sinal2a = 'ALERTA TRIM 1W (TESTE DE TETO / REJEIÇÃO SEMANAL)';
      } else if (rejMensal) {
        sinal2a = 'ALERTA TRIM 1W (TESTE DE TETO / REJEIÇÃO MENSAL)';
      } else {
        sinal2a = 'ALERTA TRIM 1W (ACIMA DO TETO / PERDA CHANDELIER 1W)';
      }
      detalhe2a = `Alerta tático de excesso: Preço ${fmtUsd(px)} vs Valor Teto ${fmtUsd(vTeto)} / resistência ${tetoTxt} com ${gatilhoTxt} — alerta visual para avaliar realização parcial de excesso de peso vs. convicção da tese (nunca venda automática)`;
    }
  } else if (
    dentroDoJusto &&
    (solv === 'APROVADO' || descontoForte) &&
    !quarentenaSec &&
    !isPreRec &&
    fase !== 'FASE_4_QUEDA' &&
    ((emPisoConfluente && temCandleComp) || (solv === 'APROVADO' && fase === 'FASE_2_ALTA' && t.medias && isNum(t.medias.vsSma50Pct) && t.medias.vsSma50Pct <= 4.5))
  ) {
    sinal2a = 'ADD TÁTICO (TESTE DE PISO)';
    detalhe2a = `Preço ${fmtUsd(px)} <= Justo ${fmtUsd(vJusto)} defendendo piso ${supRef ? fmtUsd(supRef.precoMedio) : supLabel}` +
      (temCandleComp ? ` com ${c1w.resumoCandle1W}` : ' em recuo saudável de Fase 2');
  } else if (acimaDoTeto) {
    sinal2a = 'MANTER · APERTAR STOP (ACIMA DO TETO SEM REJEIÇÃO 1W)';
    detalhe2a = `Acima do Valor Teto (${fmtUsd(vTeto)}), mas em ${t.faseDescricao} sem candle semanal vendedor; stop tático no Chandelier 1W ${fmtUsd(t.ancorasInstitucionais && t.ancorasInstitucionais.chandelierSemanal)}`;
  } else if (fase === 'FASE_2_ALTA') {
    sinal2a = 'MANTER (FASE 2 EM CURSO)';
    detalhe2a = `Tendência semanal saudável (${t.semanasNaFase || 1} sem em Fase 2); Chandelier 1W em ${fmtUsd(t.ancorasInstitucionais && t.ancorasInstitucionais.chandelierSemanal)}`;
  } else {
    sinal2a = 'MANTER SOB VIGILÂNCIA';
    detalhe2a = `${t.faseDescricao}; suporte em ${supLabel} e teto técnico em ${tetoRef ? fmtUsd(tetoRef.precoMedio) : 'n/d'}`;
  }

  const sinalConsolidadoCarteira = acionou2c ? sinal2c : sinal2a;

  return {
    sinal2bForaCarteira: sinal2b,
    detalhe2b,
    sinal2aGestaoFaixa: sinal2a,
    detalhe2a,
    sinal2cProtecaoSaida: sinal2c,
    detalhe2c,
    acionouProtecao2c: acionou2c,
    sinalConsolidadoEmCarteira: sinalConsolidadoCarteira,
    proximoSuporteUsd: supPx,
    tetoTecnicoUsd: tetoRef ? tetoRef.precoMedio : null,
  };
}

// ------------------------------------------------------------------ Backtest Histórico Causal Semana-a-Semana (1W)
function simularHistoricoSemanalAtivo(dailyBars, benchDailyBars, reguaHistoricaFn, opts) {
  const bars = normalizeBars(dailyBars);
  const wBars = aggregateTimeframe(bars, '1W');
  const eventos = [];
  if (bars.length < 60 || wBars.length < 15) return { nSemanasAvaliadas: 0, eventos };

  let prevSinalCart = null;
  let prevFase = null;
  let nSem = 0;

  for (let w = 15; w < wBars.length; w++) {
    const endIdx = wBars[w].endIdx;
    if (endIdx < 50) continue;
    const subBars = bars.slice(0, endIdx + 1);
    const dt = subBars[subBars.length - 1][0];
    const subBench = Array.isArray(benchDailyBars) ? benchDailyBars.filter((b) => String(b[0]).slice(0, 10) <= dt) : [];

    const closeRaw = round(subBars[subBars.length - 1][4], 2);
    const regua = typeof reguaHistoricaFn === 'function' ? reguaHistoricaFn(dt, closeRaw) : (reguaHistoricaFn || {});
    const stepOpts = regua && regua.ultResultadoIso
      ? Object.assign({}, opts || {}, { ultResultadoIso: regua.ultResultadoIso })
      : opts;
    const tec = computeTacticalCandleProfile(subBars, subBench, stepOpts);
    const sinais = emitirSinaisTaticos(Object.assign({ preco: tec.close }, regua), tec);
    nSem++;

    const mudouSinal = sinais.sinalConsolidadoEmCarteira !== prevSinalCart;
    const mudouFase = tec.faseNum !== prevFase;
    if (
      mudouSinal ||
      mudouFase ||
      sinais.sinal2aGestaoFaixa.startsWith('ALERTA TRIM') ||
      sinais.sinal2aGestaoFaixa.startsWith('TRIM TÁTICO') ||
      sinais.sinal2aGestaoFaixa.startsWith('MANTER · APERTAR STOP (FASE 2 FORTE') ||
      sinais.sinal2aGestaoFaixa.startsWith('ADD TÁTICO') ||
      sinais.sinal2bForaCarteira.startsWith('GATILHO TÁTICO') ||
      sinais.sinal2bForaCarteira.startsWith('COMPRA CONFIRMADA')
    ) {
      eventos.push({
        semana: wBars[w].key,
        data: dt,
        close: tec.close,
        valorJustoPit: regua.valorJusto || null,
        valorTetoPit: regua.valorTeto || null,
        fase2d: tec.fase2d,
        candle1W: tec.candles1W.resumoCandle1W,
        volRatio1W: tec.candles1W.volRatio1W,
        candle1M: tec.candle1M ? tec.candle1M.codigo : null,
        volRatio1M: tec.candle1M ? tec.candle1M.volRatio1M : null,
        chandelier1W: tec.ancorasInstitucionais.chandelierSemanal,
        sinal2b: sinais.sinal2bForaCarteira,
        sinal2a: sinais.sinal2aGestaoFaixa,
        sinal2c: sinais.sinal2cProtecaoSaida,
        sinalCarteira: sinais.sinalConsolidadoEmCarteira,
      });
    }
    prevSinalCart = sinais.sinalConsolidadoEmCarteira;
    prevFase = tec.faseNum;
  }

  return { nSemanasAvaliadas: nSem, eventos };
}

function applyLiveQuoteToBars(rawBars, quote, todayIso, opts) {
  const bars = normalizeBars(rawBars);
  if (!quote || !isNum(quote.last) || quote.last <= 0) return bars;
  const px = Number(quote.last);
  const dt = String((quote && quote.dt) || todayIso || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const qOpen = isNum(quote.open) && quote.open > 0 ? Number(quote.open) : null;
  const qHigh = isNum(quote.high) && quote.high > 0 ? Number(quote.high) : null;
  const qLow = isNum(quote.low) && quote.low > 0 ? Number(quote.low) : null;
  const qVol = isNum(quote.vol) && quote.vol >= 0 ? Number(quote.vol) : 0;
  if (!bars.length) {
    const o0 = qOpen || px;
    return [[dt, o0, Math.max(o0, px, qHigh || px), Math.min(o0, px, qLow || px), px, qVol]];
  }
  const out = bars.map((b) => b.slice());
  const last = out[out.length - 1];
  const isWeekly = Boolean(opts && String(opts.timeframe || '').toUpperCase() === '1W');
  if (isWeekly) {
    const wkDt = isoWeekKey(dt);
    const wkLast = isoWeekKey(last[0]);
    if (wkDt === wkLast || dt <= last[0]) {
      if (dt > last[0]) last[0] = dt;
      last[2] = Math.max(last[2], px, qHigh || px);
      last[3] = Math.min(last[3], px, qLow || px);
      last[4] = px;
      return out;
    }
    const prevW = isNum(quote.prev) && quote.prev > 0 ? Number(quote.prev) : last[4];
    const oW = qOpen || prevW;
    out.push([dt, oW, Math.max(oW, px, qHigh || px), Math.min(oW, px, qLow || px), px, qVol]);
    return out;
  }
  if (last[0] === dt) {
    last[2] = Math.max(last[2], px, qHigh || px);
    last[3] = Math.min(last[3], px, qLow || px);
    last[4] = px;
  } else if (dt > last[0]) {
    const prev = isNum(quote.prev) && quote.prev > 0 ? Number(quote.prev) : last[4];
    const oD = qOpen || prev;
    out.push([dt, oD, Math.max(oD, px, qHigh || px), Math.min(oD, px, qLow || px), px, qVol]);
  } else {
    last[2] = Math.max(last[2], px, qHigh || px);
    last[3] = Math.min(last[3], px, qLow || px);
    last[4] = px;
  }
  return out;
}

function applyLiveQuoteToWeeklyBars(rawWeeklyBars, quote, todayIso) {
  return applyLiveQuoteToBars(rawWeeklyBars, quote, todayIso, { timeframe: '1W' });
}

function evaluateBatch1W(payload) {
  const p = payload || {};
  const tickers = p.tickers || {};
  const benchMap = p.benchMap || {};
  const fallbackBench = p.fallbackBench || [];
  const out = {};
  for (const tk of Object.keys(tickers)) {
    const it = tickers[tk] || {};
    const fEv = it.fundEval || {};
    const bEtf = it.benchEtf || resolveBenchEtf(fEv.layer, tk, fEv.arquetipo);
    const bBars = benchMap[bEtf] || benchMap.SPY || fallbackBench;
    const tec = computeTacticalCandleProfile(it.bars || [], bBars, Object.assign({ benchEtf: bEtf }, it.opts || {}));
    const sinais = emitirSinaisTaticos(fEv, tec);
    out[tk] = { tecnicoSemanal: tec, sinaisTaticos: sinais };
  }
  return out;
}

const api = {
  LAYER_ETF_MAP,
  resolveBenchEtf,
  isoWeekKey,
  normalizeBars,
  aggregateTimeframe,
  applyLiveQuoteToBars,
  applyLiveQuoteToWeeklyBars,
  computeTacticalCandleProfile,
  emitirSinaisTaticos,
  evaluateBatch1W,
  simularHistoricoSemanalAtivo,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (root) {
  root.CarbonCandles1W = api;
}
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
