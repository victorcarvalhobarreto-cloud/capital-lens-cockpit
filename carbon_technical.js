// ============================================================================
// carbon_technical.js · Motor Técnico Institucional do Cockpit Carbon
// Puro, zero dependências. Idêntico em Node.js (desktop/batch) e Browser (PWA).
//
// Indicadores:
//   - Escalas agregadas: 1D (diário), 1W (semanal ISO), 1M (mensal)
//   - Médias móveis MM50, MM200, EMA21 + detecção de Golden Cross / Death Cross
//   - ATR(20) e Trava Assimétrica Chandelier Exit armada por zona de valuation
//   - Triplo Anchored VWAP automático (Topo 180d, Fundo 180d, Último Balanço)
//     + Detector de Confluência Institucional (<= 1,5% de distância)
//   - Volume Profile lateral (24 faixas de preço -> POC e Bolsão Livre)
//   - Multi-Length Momentum Alignment Oscillator [-100, +100]
//   - Mansfield Relative Strength vs ^SOX
//   - Estágios Semanais de Stan Weinstein (1..4) + Etiqueta Valor x Momento
// ============================================================================

(function (root) {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function cleanBar(b) {
    if (!Array.isArray(b)) return null;
    if (b.length === 2) {
      const d2 = String(b[0] || '').slice(0, 10);
      const c2 = Number(b[1]);
      if (!d2 || !Number.isFinite(c2) || c2 <= 0) return null;
      return [d2, c2, c2, c2, c2, 0];
    }
    if (b.length < 5) return null;
    const d = String(b[0] || '').slice(0, 10);
    const c = Number(b[4]);
    if (!d || !Number.isFinite(c) || c <= 0) return null;
    const o = Number.isFinite(Number(b[1])) && Number(b[1]) > 0 ? Number(b[1]) : c;
    const hRaw = Number.isFinite(Number(b[2])) && Number(b[2]) > 0 ? Number(b[2]) : c;
    const lRaw = Number.isFinite(Number(b[3])) && Number(b[3]) > 0 ? Number(b[3]) : c;
    const h = Math.max(hRaw, o, c);
    const l = Math.min(lRaw, o, c);
    const v = Number.isFinite(Number(b[5])) && Number(b[5]) >= 0 ? Number(b[5]) : 0;
    return [d, o, h, l, c, v];
  }

  function normalizeBars(rawBars) {
    const out = [];
    if (!Array.isArray(rawBars)) return out;
    for (let i = 0; i < rawBars.length; i++) {
      const cb = cleanBar(rawBars[i]);
      if (cb) out.push(cb);
    }
    return out;
  }

  function isoWeekKey(isoDate) {
    const parts = isoDate.split('-');
    const y = +parts[0], m = +parts[1] - 1, d = +parts[2];
    const dt = new Date(Date.UTC(y, m, d));
    const dayNum = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
    return dt.getUTCFullYear() + '-W' + (weekNo < 10 ? '0' + weekNo : weekNo);
  }

  function aggregateBars(dailyBars, timeframe) {
    const bars = normalizeBars(dailyBars);
    if (!bars.length) return [];
    const tf = String(timeframe || '1D').toUpperCase();
    if (tf === '1D' || tf === 'D') return bars;
    const useMonth = tf === '1M' || tf === 'M';
    const out = [];
    let curKey = null;
    let acc = null;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const key = useMonth ? b[0].slice(0, 7) : isoWeekKey(b[0]);
      if (key !== curKey) {
        if (acc) out.push(acc);
        curKey = key;
        acc = [b[0], b[1], b[2], b[3], b[4], b[5]];
      } else {
        acc[0] = b[0];
        if (b[2] > acc[2]) acc[2] = b[2];
        if (b[3] < acc[3]) acc[3] = b[3];
        acc[4] = b[4];
        acc[5] += b[5];
      }
    }
    if (acc) out.push(acc);
    return out;
  }

  function applyLiveQuoteToBars(dailyBars, liveQuote, todayIso) {
    const bars = normalizeBars(dailyBars);
    if (!liveQuote || !isNum(liveQuote.last) || liveQuote.last <= 0) return bars;
    const last = Number(liveQuote.last);
    const today = (todayIso || new Date().toISOString().slice(0, 10)).slice(0, 10);
    if (!bars.length) {
      const prev0 = isNum(liveQuote.prev) && liveQuote.prev > 0 ? Number(liveQuote.prev) : last;
      return [[today, prev0, Math.max(prev0, last), Math.min(prev0, last), last, 0]];
    }
    const prevClose = isNum(liveQuote.prev) && liveQuote.prev > 0
      ? Number(liveQuote.prev)
      : bars[bars.length - 1][4];
    const out = bars.slice();
    const lastBar = out[out.length - 1];
    if (lastBar[0] === today) {
      out[out.length - 1] = [
        today,
        lastBar[1],
        Math.max(lastBar[2], last),
        Math.min(lastBar[3], last),
        last,
        lastBar[5],
      ];
    } else if (today > lastBar[0]) {
      out.push([
        today,
        prevClose,
        Math.max(prevClose, last),
        Math.min(prevClose, last),
        last,
        0,
      ]);
    }
    return out;
  }

  function rollingSmaSeries(values, period) {
    const n = values.length;
    const out = new Array(n).fill(null);
    if (period <= 0 || n < period) return out;
    let sum = 0;
    let validCount = 0;
    for (let i = 0; i < n; i++) {
      const v = values[i];
      if (isNum(v)) {
        sum += v;
        validCount++;
      }
      if (i >= period) {
        const old = values[i - period];
        if (isNum(old)) {
          sum -= old;
          validCount--;
        }
      }
      if (i >= period - 1 && validCount === period) {
        out[i] = sum / period;
      }
    }
    return out;
  }

  function emaSeries(values, period) {
    const n = values.length;
    const out = new Array(n).fill(null);
    if (n < period || period <= 0) return out;
    let sum = 0;
    for (let i = 0; i < period; i++) sum += values[i];
    let ema = sum / period;
    out[period - 1] = ema;
    const k = 2 / (period + 1);
    for (let i = period; i < n; i++) {
      ema = values[i] * k + ema * (1 - k);
      out[i] = ema;
    }
    return out;
  }

  function atrSeries(bars, period) {
    const n = bars.length;
    const tr = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const h = bars[i][2], l = bars[i][3];
      if (i === 0) {
        tr[i] = h - l;
      } else {
        const pc = bars[i - 1][4];
        tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      }
    }
    const out = new Array(n).fill(null);
    if (n < period) {
      if (n >= 2) {
        let s = 0;
        for (let i = 0; i < n; i++) s += tr[i];
        out[n - 1] = s / n;
      }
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

  function anchoredVwapSeries(bars, anchorIdx) {
    const n = bars.length;
    const out = new Array(n).fill(null);
    if (!n || anchorIdx == null || anchorIdx < 0 || anchorIdx >= n) return out;
    let cumPV = 0;
    let cumV = 0;
    let cumP = 0;
    let count = 0;
    for (let i = anchorIdx; i < n; i++) {
      const b = bars[i];
      const tp = (b[2] + b[3] + b[4]) / 3;
      const v = b[5] > 0 ? b[5] : 0;
      cumPV += tp * v;
      cumV += v;
      cumP += tp;
      count++;
      out[i] = cumV > 0 ? (cumPV / cumV) : (cumP / count);
    }
    return out;
  }

  function computeVolumeProfile(barsWindow, nBins) {
    const binsN = nBins || 24;
    if (!barsWindow || barsWindow.length < 5) {
      return { bins: [], pocPrice: null, bolsaoLivreAcima: false };
    }
    let minL = Infinity, maxH = -Infinity;
    for (let i = 0; i < barsWindow.length; i++) {
      if (barsWindow[i][3] < minL) minL = barsWindow[i][3];
      if (barsWindow[i][2] > maxH) maxH = barsWindow[i][2];
    }
    if (!(maxH > minL)) return { bins: [], pocPrice: null, bolsaoLivreAcima: false };
    const step = (maxH - minL) / binsN;
    const vols = new Array(binsN).fill(0);
    for (let i = 0; i < barsWindow.length; i++) {
      const b = barsWindow[i];
      const v = b[5] > 0 ? b[5] : 1;
      const bLo = Math.max(0, Math.min(binsN - 1, Math.floor((b[3] - minL) / step)));
      const bHi = Math.max(0, Math.min(binsN - 1, Math.floor((b[2] - minL) / step)));
      const span = bHi - bLo + 1;
      const part = v / span;
      for (let k = bLo; k <= bHi; k++) vols[k] += part;
    }
    let maxV = 0, pocIdx = 0;
    for (let k = 0; k < binsN; k++) {
      if (vols[k] > maxV) {
        maxV = vols[k];
        pocIdx = k;
      }
    }
    if (!(maxV > 0)) return { bins: [], pocPrice: null, bolsaoLivreAcima: false };
    const bins = [];
    for (let k = 0; k < binsN; k++) {
      const lo = minL + k * step;
      const hi = lo + step;
      bins.push({
        lo: Number(lo.toFixed(4)),
        hi: Number(hi.toFixed(4)),
        mid: Number(((lo + hi) * 0.5).toFixed(4)),
        rel: Number((vols[k] / maxV).toFixed(4)),
      });
    }
    const lastClose = barsWindow[barsWindow.length - 1][4];
    const curBin = Math.max(0, Math.min(binsN - 1, Math.floor((lastClose - minL) / step)));
    let sumAbove = 0, cntAbove = 0;
    for (let k = curBin + 1; k < Math.min(binsN, curBin + 4); k++) {
      sumAbove += bins[k].rel;
      cntAbove++;
    }
    const bolsaoLivreAcima = cntAbove >= 2 && (sumAbove / cntAbove) < 0.35;
    return {
      bins,
      pocPrice: bins[pocIdx].mid,
      bolsaoLivreAcima,
    };
  }

  function computeOscillatorSeries(bars, atrArr) {
    const n = bars.length;
    const closes = bars.map(b => b[4]);
    const lookbacks = [14, 30, 50, 80];
    const smas = lookbacks.map(L => rollingSmaSeries(closes, L));
    const out = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const c = closes[i];
      const atr = isNum(atrArr[i]) && atrArr[i] > 0 ? atrArr[i] : c * 0.02;
      let s = 0, cnt = 0;
      for (let j = 0; j < lookbacks.length; j++) {
        const m = smas[j][i];
        if (isNum(m) && atr > 0) {
          s += (c - m) / atr;
          cnt++;
        }
      }
      if (cnt >= 2) {
        const val = (s / cnt) * 18.0;
        out[i] = Math.max(-100, Math.min(100, Number(val.toFixed(2))));
      }
    }
    return out;
  }

  function computeMansfieldRS(bars, soxBars) {
    const n = bars.length;
    const empty = { rsSeries: new Array(n).fill(null), rsAtual: null, rsDelta20dPct: null };
    if (!n || !Array.isArray(soxBars) || !soxBars.length) return empty;
    const soxMap = new Map();
    for (let i = 0; i < soxBars.length; i++) {
      const sb = cleanBar(soxBars[i]);
      if (sb) soxMap.set(sb[0], sb[4]);
    }
    const ratios = new Array(n).fill(null);
    let lastSox = null;
    for (let i = 0; i < n; i++) {
      const dt = bars[i][0];
      if (soxMap.has(dt)) lastSox = soxMap.get(dt);
      if (isNum(lastSox) && lastSox > 0) {
        ratios[i] = bars[i][4] / lastSox;
      }
    }
    const smaRatio = rollingSmaSeries(ratios, 50);
    const rsSeries = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      if (isNum(ratios[i]) && isNum(smaRatio[i]) && smaRatio[i] > 0) {
        rsSeries[i] = Number((((ratios[i] / smaRatio[i]) - 1) * 100).toFixed(2));
      }
    }
    let rsDelta20dPct = null;
    if (n >= 21 && isNum(ratios[n - 1]) && isNum(ratios[n - 21]) && ratios[n - 21] > 0) {
      rsDelta20dPct = Number((((ratios[n - 1] / ratios[n - 21]) - 1) * 100).toFixed(2));
    }
    return { rsSeries, rsAtual: rsSeries[n - 1], rsDelta20dPct };
  }

  function computeSeriesOverlays(bars, soxBars, ultResultadoIso) {
    const n = bars.length;
    if (!n) return null;
    const closes = bars.map(b => b[4]);
    const sma50 = rollingSmaSeries(closes, 50);
    const sma200 = rollingSmaSeries(closes, 200);
    const ema21 = emaSeries(closes, 21);
    const atr = atrSeries(bars, 20);
    const winStart = Math.max(0, n - Math.min(n, 180));
    let hiIdx = winStart, loIdx = winStart;
    for (let i = winStart; i < n; i++) {
      if (bars[i][2] > bars[hiIdx][2]) hiIdx = i;
      if (bars[i][3] < bars[loIdx][3]) loIdx = i;
    }
    let earnIdx = -1;
    if (ultResultadoIso) {
      const cut = String(ultResultadoIso).slice(0, 10);
      for (let i = 0; i < n; i++) {
        if (bars[i][0] >= cut) { earnIdx = i; break; }
      }
    }
    if (earnIdx < 0) earnIdx = Math.max(0, n - Math.min(n, 45));

    const avwapHigh = anchoredVwapSeries(bars, hiIdx);
    const avwapLow = anchoredVwapSeries(bars, loIdx);
    const avwapEarn = anchoredVwapSeries(bars, earnIdx);

    const chandelier = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      if (!isNum(atr[i])) continue;
      let pk = 0;
      for (let j = Math.max(0, i - 59); j <= i; j++) {
        if (bars[j][2] > pk) pk = bars[j][2];
      }
      chandelier[i] = pk - 3.0 * atr[i];
    }

    const osc = computeOscillatorSeries(bars, atr);
    const rs = computeMansfieldRS(bars, soxBars);
    const volProf = computeVolumeProfile(bars.slice(winStart), 24);
    return {
      sma50, sma200, ema21, atr,
      avwapHigh, avwapLow, avwapEarn,
      chandelier, osc,
      rsSeries: rs.rsSeries, rsAtual: rs.rsAtual, rsDelta20dPct: rs.rsDelta20dPct,
      volProf,
      anchors: {
        highDate: bars[hiIdx][0], highPrice: bars[hiIdx][2],
        lowDate: bars[loIdx][0], lowPrice: bars[loIdx][3],
        earnDate: bars[earnIdx][0],
      },
    };
  }

  function computeTechnicalProfile(dailyBars, soxDailyBars, fundamentalCtx) {
    const bars = normalizeBars(dailyBars);
    const ctx = fundamentalCtx || {};
    const n = bars.length;
    if (!n) {
      return {
        status: 'SEM_HISTORICO',
        nBarras: 0,
        estagio: 'SEM_DADO',
        estagioNum: null,
        semanasEstagio: null,
        minClose120d: null,
        etiquetaMomento: 'Sem histórico OHLCV',
        tomMomento: 'neutro',
      };
    }

    const ov = computeSeriesOverlays(bars, soxDailyBars, ctx.ultResultadoIso);
    const lastBar = bars[n - 1];
    const close = lastBar[4];
    const sma50 = isNum(ov.sma50[n - 1]) ? ov.sma50[n - 1] : (isNum(ctx.precomputedSma50) ? ctx.precomputedSma50 : null);
    const sma200 = isNum(ov.sma200[n - 1]) ? ov.sma200[n - 1] : (isNum(ctx.precomputedSma200) ? ctx.precomputedSma200 : null);
    const ema21 = ov.ema21[n - 1];
    const atr20 = ov.atr[n - 1];
    const atrPct = isNum(atr20) && close > 0 ? Number(((atr20 / close) * 100).toFixed(2)) : null;

    const vsSma50Pct = isNum(sma50) && sma50 > 0 ? Number((((close / sma50) - 1) * 100).toFixed(2)) : null;
    const vsSma200Pct = isNum(sma200) && sma200 > 0 ? Number((((close / sma200) - 1) * 100).toFixed(2)) : null;

    // Golden Cross / Death Cross detection
    let crossState = (!isNum(sma50) || !isNum(sma200))
      ? (ctx.crossState || 'HIST_CURTO')
      : (sma50 > sma200 ? 'BULL_ALIGNED' : 'BEAR_ALIGNED');
    let crossEvento = ctx.crossEvento || null;
    if (n >= 205) {
      const scanFrom = Math.max(200, n - 45);
      for (let i = n - 1; i >= scanFrom; i--) {
        const dNow = ov.sma50[i] - ov.sma200[i];
        const dPrev = ov.sma50[i - 1] - ov.sma200[i - 1];
        if (dPrev <= 0 && dNow > 0) {
          crossState = 'GOLDEN_CROSS';
          crossEvento = { tipo: 'Golden Cross', data: bars[i][0], preco: Number(bars[i][4].toFixed(2)) };
          break;
        }
        if (dPrev >= 0 && dNow < 0) {
          crossState = 'DEATH_CROSS';
          crossEvento = { tipo: 'Death Cross', data: bars[i][0], preco: Number(bars[i][4].toFixed(2)) };
          break;
        }
      }
    }

    // 60d and 52w peaks & Chandelier Stop
    let peak60 = 0, peak52w = 0;
    for (let i = Math.max(0, n - 60); i < n; i++) if (bars[i][2] > peak60) peak60 = bars[i][2];
    for (let i = Math.max(0, n - 252); i < n; i++) if (bars[i][2] > peak52w) peak52w = bars[i][2];
    const chandelierStop = isNum(atr20) && peak60 > 0 ? Number((peak60 - 3.0 * atr20).toFixed(2)) : null;

    const vj = ctx.valorJusto;
    const isEtf = Boolean(ctx.isEtf);
    // Arma Chandelier por euforia fundamental nos papéis ou permanentemente nos ETFs de entorno
    const travaArmada = Boolean(isEtf ? isNum(chandelierStop) : (isNum(vj) && vj > 0 && peak60 >= vj * 1.22));
    const travaRompida = Boolean(
      travaArmada &&
      isNum(chandelierStop) &&
      close < chandelierStop &&
      (!isNum(sma50) || close < sma50) &&
      (isEtf || (ctx.veredito !== 'COMPRA ASSIMÉTRICA' && (!isNum(vj) || close >= vj * 0.90)))
    );
    const abaixoChandelier = Boolean(isEtf && isNum(chandelierStop) && close < chandelierStop && !travaRompida);

    // Volume ratio vs 20d avg
    let volRatio20 = null;
    if (n >= 21) {
      let sv = 0, cv = 0;
      for (let i = n - 21; i < n - 1; i++) {
        if (bars[i][5] > 0) { sv += bars[i][5]; cv++; }
      }
      const avgV = cv > 0 ? sv / cv : 0;
      if (avgV > 0 && lastBar[5] > 0) volRatio20 = Number((lastBar[5] / avgV).toFixed(2));
    }

    const avwapTopo = ov.avwapHigh[n - 1];
    const avwapFundo = ov.avwapLow[n - 1];
    const avwapBalanco = ov.avwapEarn[n - 1];

    // Institutional Confluence Detector (<= 1.5% gap & within 15% of current price)
    const pairs = [
      ['MM200', sma200, 'aVWAP Topo', avwapTopo],
      ['MM200', sma200, 'aVWAP Balanço', avwapBalanco],
      ['MM200', sma200, 'aVWAP Fundo', avwapFundo],
      ['MM50', sma50, 'aVWAP Topo', avwapTopo],
      ['MM50', sma50, 'aVWAP Fundo', avwapFundo],
    ];
    let confluencia = null;
    let bestDiff = 0.0151;
    for (let k = 0; k < pairs.length; k++) {
      const [nA, vA, nB, vB] = pairs[k];
      if (!isNum(vA) || !isNum(vB) || vA <= 0 || vB <= 0) continue;
      const mid = 0.5 * (vA + vB);
      const diffPct = Math.abs(vA - vB) / mid;
      if (diffPct <= 0.015 && Math.abs(close - mid) / close <= 0.15 && diffPct < bestDiff) {
        bestDiff = diffPct;
        const papel = close <= mid ? 'RESISTENCIA_CONFLUENTE' : 'SUPORTE_CONFLUENTE';
        confluencia = {
          precoMedio: Number(mid.toFixed(2)),
          linhaA: nA, valA: Number(vA.toFixed(2)),
          linhaB: nB, valB: Number(vB.toFixed(2)),
          diffPct: Number((diffPct * 100).toFixed(2)),
          papel,
          frase: `${nA} (US$ ${vA.toFixed(1)}) + ${nB} (US$ ${vB.toFixed(1)}) convergem em US$ ${mid.toFixed(1)} (${papel === 'RESISTENCIA_CONFLUENTE' ? 'teto institucional' : 'piso institucional'})`,
        };
      }
    }

    const lastOsc = ov.osc[n - 1];
    let virouAzulRecente = false;
    if (isNum(lastOsc) && lastOsc > 0) {
      for (let i = Math.max(1, n - 8); i < n; i++) {
        if (isNum(ov.osc[i]) && isNum(ov.osc[i - 1]) && ov.osc[i - 1] < 0 && ov.osc[i] >= 0) {
          virouAzulRecente = true;
          break;
        }
      }
    }

    // Mínima de fechamento em 120 pregões (direito de passagem da Antecâmara para o Estágio 2)
    let minClose120 = Infinity;
    for (let i = Math.max(0, n - 120); i < n; i++) {
      if (isNum(bars[i][4]) && bars[i][4] > 0 && bars[i][4] < minClose120) minClose120 = bars[i][4];
    }
    if (n < 120 && isNum(ctx.minClose120d) && ctx.minClose120d > 0 && ctx.minClose120d < minClose120) {
      minClose120 = ctx.minClose120d;
    }
    const minClose120d = Number.isFinite(minClose120) ? Number(minClose120.toFixed(4)) : null;

    // Weekly Stan Weinstein Stage (1..4) — usa weeklyBars se fornecido (ex.: Mobile compacto)
    // Ponto 1: removido o atalho de 1 dia pela EMA21 no Estágio 1 (52% falha histórica) + contador de semanas no estágio.
    const isV2 = ctx.modelVersion === 'v2';
    const weekly = (Array.isArray(ctx.weeklyBars) && ctx.weeklyBars.length)
      ? normalizeBars(ctx.weeklyBars)
      : aggregateBars(bars, '1W');
    const wN = weekly.length;
    const wCloses = weekly.map(b => b[4]);
    const sma30wArr = rollingSmaSeries(wCloses, 30);
    const sma10wArr = rollingSmaSeries(wCloses, 10);
    const pre200Prev20 = isNum(ctx.precomputedSma200Prev20) ? ctx.precomputedSma200Prev20 : null;

    function resolveS200At(bIdx) {
      if (isNum(ov.sma200[bIdx])) return ov.sma200[bIdx];
      if (bIdx === n - 1) return sma200;
      if (n < 200 && isNum(sma200)) {
        const back = (n - 1) - bIdx;
        if (back <= 25 && isNum(pre200Prev20)) {
          const t = Math.min(1, Math.max(0, back / 20));
          return sma200 + t * (pre200Prev20 - sma200);
        }
        if (back <= 20) return sma200;
      }
      return null;
    }

    function resolveS200Prev20At(bIdx) {
      if (bIdx >= 20 && isNum(ov.sma200[bIdx - 20])) return ov.sma200[bIdx - 20];
      if (bIdx === n - 1 && isNum(pre200Prev20)) return pre200Prev20;
      return null;
    }

    function classifyStageAt(bIdx) {
      const lenB = bIdx + 1;
      if (lenB < 50 || wN < 12) return null;
      const dtCut = bars[bIdx][0];
      let wIdx = wN - 1;
      while (wIdx > 0 && weekly[wIdx][0] > dtCut) wIdx--;
      const lenW = wIdx + 1;
      if (lenW < 12) return null;

      const has30w = lenW >= 34 && isNum(sma30wArr[wIdx]);
      const maArr = lenW >= 34 ? sma30wArr : sma10wArr;
      const maNow = maArr[wIdx];
      const maPrev = maArr[Math.max(0, lenW - 5)];
      const slope = isNum(maNow) && isNum(maPrev) && maPrev > 0 ? (maNow / maPrev - 1) : 0;

      const cNow = bars[bIdx][4];
      const s50Now = isNum(ov.sma50[bIdx]) ? ov.sma50[bIdx] : (bIdx === n - 1 ? sma50 : null);
      const s200Now = resolveS200At(bIdx);

      let minEarly = Infinity, minLate = Infinity, hi180 = 0;
      for (let i = Math.max(0, lenB - 180); i < lenB; i++) if (bars[i][2] > hi180) hi180 = bars[i][2];
      const splitMid = Math.max(0, lenB - 18);
      for (let i = Math.max(0, lenB - 45); i < splitMid; i++) if (bars[i][3] < minEarly) minEarly = bars[i][3];
      for (let i = splitMid; i < lenB; i++) if (bars[i][3] < minLate) minLate = bars[i][3];
      const drawdown180 = hi180 > 0 ? (minEarly / hi180 - 1) : 0;
      const oscVal = isNum(ov.osc[bIdx]) ? ov.osc[bIdx] : 0;
      const aboveSma200 = isNum(s200Now) && cNow >= s200Now;

      if (isV2) {
        // V2 Clássico: reproduz fielmente o classificador pré-reforma (55a5eaa)
        const atrNow = ov.atr[bIdx];
        let tArm = travaArmada, tRomp = travaRompida;
        if (bIdx !== n - 1) {
          let pk60 = 0;
          for (let i = Math.max(0, lenB - 60); i < lenB; i++) if (bars[i][2] > pk60) pk60 = bars[i][2];
          const cStop = isNum(atrNow) && pk60 > 0 ? (pk60 - 3.0 * atrNow) : null;
          tArm = Boolean(isEtf ? isNum(cStop) : (isNum(vj) && vj > 0 && pk60 >= vj * 1.22));
          tRomp = Boolean(
            tArm && isNum(cStop) && cNow < cStop &&
            (!isNum(s50Now) || cNow < s50Now) &&
            (isEtf || (ctx.veredito !== 'COMPRA ASSIMÉTRICA' && (!isNum(vj) || cNow >= vj * 0.90)))
          );
        }
        const formingHigherLowV2 = drawdown180 <= -0.15 && minLate > minEarly * 1.015;
        if (isEtf) {
          if ((tRomp || (isNum(s50Now) && cNow < s50Now)) && (!isNum(s200Now) || cNow >= s200Now * 0.985)) {
            return 3;
          }
        } else if (tRomp || (tArm && isNum(s50Now) && cNow < s50Now && (!isNum(s200Now) || cNow >= s200Now * 0.92))) {
          return 3;
        }
        if (isNum(maNow) && cNow > maNow && slope >= -0.002 && (!isNum(s50Now) || cNow >= s50Now * 0.97) && (!isNum(s200Now) || cNow >= s200Now * 0.99)) {
          return 2;
        }
        if (!aboveSma200 && ((isNum(s200Now) && cNow < s200Now && oscVal < -10 && !formingHigherLowV2) || (isNum(maNow) && cNow < maNow && slope < -0.003 && oscVal < -10 && !formingHigherLowV2))) {
          return 4;
        }
        if (formingHigherLowV2) {
          return 1;
        }
        if (aboveSma200 || (isNum(maNow) && cNow >= maNow)) {
          return 3;
        }
        return 4;
      }

      // V3 Calibrado (pós-Fable 5.2): 100% puro em preço/volume (zero vj / zero veredito / zero look-ahead)
      // Estágio 2 exige MM50, MM200 e MM30s válidas com Preço > MM50, Preço > MM200, Preço > MM30s e inclinação semanal >= -0,2%
      if (has30w && isNum(s50Now) && isNum(s200Now) && cNow > s50Now && cNow > s200Now && cNow > maNow && slope >= -0.002) {
        return 2;
      }

      // Estágio 1 endurecido: exige estabilização real perto da MM50 e proíbe ativos afundados (< -20% da MM200) ou já esticados acima das médias
      const formingHigherLowV3 = Boolean(
        drawdown180 <= -0.15 &&
        minLate > minEarly * 1.015 &&
        oscVal >= -20 &&
        (!isNum(s50Now) || (cNow >= s50Now * 0.92 && cNow <= s50Now * 1.12)) &&
        (!isNum(s200Now) || (cNow >= s200Now * 0.80 && cNow <= s200Now * 1.05))
      );

      // Estágio 4 exige evidência real de queda (abaixo da MM50 + impulso negativo + rompimento < 0,92×MM200 ou MM200+MM30s em declínio)
      const s200Prev = resolveS200Prev20At(bIdx);
      const hasSlope200 = isNum(s200Now) && isNum(s200Prev) && s200Prev > 0;
      const slope200 = hasSlope200 ? (s200Now / s200Prev - 1) : 0;
      const belowSma50 = !isNum(s50Now) || cNow < s50Now;
      const deepBelow200 = isNum(s200Now) && cNow < s200Now * 0.92;
      const falling200Break = isNum(s200Now) && cNow < s200Now * 0.96 && hasSlope200 && slope200 < -0.003 && slope < -0.005;
      const shortHistBreak = !isNum(s200Now) && isNum(maNow) && cNow < maNow * 0.92 && slope < -0.005;
      if (belowSma50 && oscVal < -10 && !formingHigherLowV3 && (deepBelow200 || falling200Break || shortHistBreak)) {
        return 4;
      }

      if (formingHigherLowV3) {
        return 1;
      }

      // Sem return 4 residual cego: lateralização / transição fica em Estágio 3
      return 3;
    }

    const has30wLast = wN >= 34 && isNum(sma30wArr[wN - 1]);
    const sma30wLast = has30wLast ? sma30wArr[wN - 1] : null;
    const sma30wPrev = has30wLast ? sma30wArr[Math.max(0, wN - 5)] : null;
    const slopeLast = (has30wLast && isNum(sma30wPrev) && sma30wPrev > 0) ? (sma30wLast / sma30wPrev - 1) : null;
    const slopeSemanalPct = isNum(slopeLast) ? Number((slopeLast * 100).toFixed(2)) : null;
    const vsSma30wPct = (isNum(sma30wLast) && sma30wLast > 0) ? Number((((close / sma30wLast) - 1) * 100).toFixed(2)) : null;
    const margemPiorMediaPct = (isNum(vsSma50Pct) && isNum(vsSma200Pct))
      ? Number(Math.min(vsSma50Pct, vsSma200Pct).toFixed(2))
      : (isNum(vsSma50Pct) ? vsSma50Pct : null);
    const portaTec = {
      mm50: Boolean(isNum(sma50) && close > sma50),
      mm200: Boolean(isNum(sma200) && close > sma200),
      inclSemanal: Boolean(has30wLast && isNum(sma30wLast) && close > sma30wLast && isNum(slopeLast) && slopeLast >= -0.002),
    };

    let estagio = 'IPO_RECENTE';
    let estagioNum = classifyStageAt(n - 1);
    let semanasEstagio = null;
    if (estagioNum != null) {
      estagio = 'ESTAGIO_' + estagioNum;
      semanasEstagio = 1;
      let hitStart = false;
      for (let step = 1; step <= 52; step++) {
        const bPrev = (n - 1) - step * 5;
        if (bPrev < 49) { hitStart = true; break; }
        const stPrev = classifyStageAt(bPrev);
        if (stPrev === null) { hitStart = true; break; }
        if (stPrev === estagioNum) semanasEstagio++;
        else break;
      }
      if (hitStart && n < 200 && ctx.estagioBase === estagio && isNum(ctx.semanasEstagioBase)) {
        semanasEstagio = Math.max(semanasEstagio, ctx.semanasEstagioBase);
      }
    }

    // Combined Value + Timing Portuguese Badge
    const vrd = ctx.veredito || '';
    let etiquetaMomento = 'Neutro';
    let tomMomento = 'neutro';
    if (n < 50) {
      etiquetaMomento = 'IPO Recente';
      tomMomento = 'neutro';
    } else if (isEtf && estagio === 'ESTAGIO_4') {
      etiquetaMomento = travaRompida ? 'Est. 4 · Trava rompida' : 'Est. 4 · Queda';
      tomMomento = 'vermelho';
    } else if (isEtf && travaRompida) {
      etiquetaMomento = `Est. ${estagioNum || 3} · Perdeu Trava`;
      tomMomento = 'alerta';
    } else if (isEtf && abaixoChandelier) {
      etiquetaMomento = 'Alerta Trava · MM50';
      tomMomento = 'amarelo';
    } else if (travaRompida) {
      etiquetaMomento = 'Perdeu Trava ATR';
      tomMomento = 'alerta';
    } else if (vrd === 'ESTICADA' && estagio === 'ESTAGIO_3') {
      etiquetaMomento = 'Est. 3 · Distribuição';
      tomMomento = 'alerta';
    } else if (estagio === 'ESTAGIO_2') {
      etiquetaMomento = 'Est. 2 · Tendência';
      tomMomento = 'verde';
    } else if (estagio === 'ESTAGIO_1') {
      etiquetaMomento = virouAzulRecente ? 'Est. 1 · Base + Impulso' : 'Est. 1 · Base';
      tomMomento = 'azul';
    } else if (estagio === 'ESTAGIO_3') {
      etiquetaMomento = 'Est. 3 · Lateral';
      tomMomento = 'amarelo';
    } else if (estagio === 'ESTAGIO_4') {
      etiquetaMomento = 'Est. 4 · Queda';
      tomMomento = 'vermelho';
    }

    return {
      status: 'OK',
      modelVersion: isV2 ? 'v2' : 'v3',
      nBarras: n,
      ultimaData: lastBar[0],
      close: Number(close.toFixed(2)),
      ultimoClose: Number(close.toFixed(4)),
      sma50: isNum(sma50) ? Number(sma50.toFixed(2)) : null,
      sma200: isNum(sma200) ? Number(sma200.toFixed(2)) : null,
      sma30w: isNum(sma30wLast) ? Number(sma30wLast.toFixed(2)) : null,
      temMm30w: Boolean(has30wLast),
      ema21: isNum(ema21) ? Number(ema21.toFixed(2)) : null,
      vsSma50Pct,
      vsSma200Pct,
      vsSma30wPct,
      slopeSemanalPct,
      margemPiorMediaPct,
      semMm200: !isNum(sma200),
      portaTec,
      crossState,
      crossEvento,
      atr20: isNum(atr20) ? Number(atr20.toFixed(2)) : null,
      atrPct,
      chandelierStop,
      travaArmada,
      travaRompida,
      abaixoChandelier,
      volRatio20,
      avwapTopo: isNum(avwapTopo) ? Number(avwapTopo.toFixed(2)) : null,
      avwapFundo: isNum(avwapFundo) ? Number(avwapFundo.toFixed(2)) : null,
      avwapBalanco: isNum(avwapBalanco) ? Number(avwapBalanco.toFixed(2)) : null,
      confluencia,
      pocPrice: ov.volProf.pocPrice ? Number(ov.volProf.pocPrice.toFixed(2)) : null,
      bolsaoLivreAcima: ov.volProf.bolsaoLivreAcima,
      oscAlinhamento: isNum(lastOsc) ? lastOsc : null,
      virouAzulRecente,
      rsAtual: ov.rsAtual,
      rsDelta20dPct: ov.rsDelta20dPct,
      benchLabel: isV2 ? 'SOX' : (ctx.benchLabel || 'SOX'),
      estagio,
      estagioNum,
      semanasEstagio,
      minClose120d,
      etiquetaMomento,
      tomMomento,
      anchors: ov.anchors,
    };
  }

  const LAYER_BENCH_ETF_V3 = {
    demand: 'QQQ',
    compute: 'SMH',
    memory: 'SMH',
    networking: 'SMH',
    storage: 'SMH',
    software: 'IGV',
    physical: 'GRID',
    financing: 'SPY',
  };

  function resolveBenchLabel(tk, ev, modelVersion) {
    if (modelVersion === 'v2') return 'SOX';
    const e = ev || {};
    if (e.isEtf) return tk === 'SPY' ? 'RSP' : 'SPY';
    if (tk === 'MPWR') return 'SMH';
    if (tk === 'P' || e.species === 'HIGH_SBC_SOFTWARE') return 'IGV';
    if (e.species === 'DATACENTER_REIT' || e.layer === 'financing') return 'SPY';
    return LAYER_BENCH_ETF_V3[e.layer] || 'SOX';
  }

  function evaluateBatch(payload) {
    const tickers = (payload && payload.tickers) || {};
    const soxBars = (payload && payload.soxBars) || [];
    const benchMap = (payload && payload.benchMap) || {};
    const modelVer = (payload && payload.modelVersion) || null;
    const out = {};
    const keys = Object.keys(tickers);
    for (let i = 0; i < keys.length; i++) {
      const tk = keys[i];
      const item = tickers[tk];
      const ctxIn = Object.assign({}, item.ctx || {});
      if (modelVer && !ctxIn.modelVersion) ctxIn.modelVersion = modelVer;
      const isV2 = ctxIn.modelVersion === 'v2';
      const bTk = isV2 ? 'SOX' : (item.benchTk || ctxIn.benchLabel || null);
      const bBars = isV2
        ? soxBars
        : ((item.benchBars && item.benchBars.length)
          ? item.benchBars
          : (bTk && benchMap[bTk] && benchMap[bTk].length ? benchMap[bTk] : soxBars));
      out[tk] = computeTechnicalProfile(item.bars || [], bBars, ctxIn);
    }
    return out;
  }

  const api = {
    aggregateBars,
    applyLiveQuoteToBars,
    computeVolumeProfile,
    computeSeriesOverlays,
    computeTechnicalProfile,
    resolveBenchLabel,
    evaluateBatch,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CarbonTechnical = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
