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
    const weekly = (Array.isArray(ctx.weeklyBars) && ctx.weeklyBars.length)
      ? normalizeBars(ctx.weeklyBars)
      : aggregateBars(bars, '1W');
    const wN = weekly.length;
    const wCloses = weekly.map(b => b[4]);
    const sma30wArr = rollingSmaSeries(wCloses, 30);
    const sma10wArr = rollingSmaSeries(wCloses, 10);

    function classifyStageAt(bIdx) {
      const lenB = bIdx + 1;
      if (lenB < 50 || wN < 12) return null;
      const dtCut = bars[bIdx][0];
      let wIdx = wN - 1;
      while (wIdx > 0 && weekly[wIdx][0] > dtCut) wIdx--;
      const lenW = wIdx + 1;
      if (lenW < 12) return null;

      const maArr = lenW >= 34 ? sma30wArr : sma10wArr;
      const maNow = maArr[wIdx];
      const maPrev = maArr[Math.max(0, lenW - 5)];
      const slope = isNum(maNow) && isNum(maPrev) && maPrev > 0 ? (maNow / maPrev - 1) : 0;

      const cNow = bars[bIdx][4];
      const s50Now = isNum(ov.sma50[bIdx]) ? ov.sma50[bIdx] : (bIdx === n - 1 ? sma50 : null);
      const s200Now = isNum(ov.sma200[bIdx]) ? ov.sma200[bIdx] : (bIdx === n - 1 ? sma200 : null);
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

      let minEarly = Infinity, minLate = Infinity, hi180 = 0;
      for (let i = Math.max(0, lenB - 180); i < lenB; i++) if (bars[i][2] > hi180) hi180 = bars[i][2];
      const splitMid = Math.max(0, lenB - 18);
      for (let i = Math.max(0, lenB - 45); i < splitMid; i++) if (bars[i][3] < minEarly) minEarly = bars[i][3];
      for (let i = splitMid; i < lenB; i++) if (bars[i][3] < minLate) minLate = bars[i][3];
      const drawdown180 = hi180 > 0 ? (minEarly / hi180 - 1) : 0;
      const formingHigherLow = drawdown180 <= -0.15 && minLate > minEarly * 1.015;

      const oscVal = isNum(ov.osc[bIdx]) ? ov.osc[bIdx] : 0;
      const aboveSma200 = isNum(s200Now) && cNow >= s200Now;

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
      if (!aboveSma200 && ((isNum(s200Now) && cNow < s200Now && oscVal < -10 && !formingHigherLow) || (isNum(maNow) && cNow < maNow && slope < -0.003 && oscVal < -10 && !formingHigherLow))) {
        return 4;
      }
      if (formingHigherLow) {
        return 1;
      }
      if (aboveSma200 || (isNum(maNow) && cNow >= maNow)) {
        return 3;
      }
      return 4;
    }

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
    let etiquetaMomento = 'Neutro · Sem sinal';
    let tomMomento = 'neutro';
    if (n < 50) {
      etiquetaMomento = 'IPO Recente (histórico curto)';
      tomMomento = 'neutro';
    } else if (isEtf && estagio === 'ESTAGIO_4') {
      etiquetaMomento = travaRompida ? 'Pressão Vendedora (Est. 4) · Trava rompida' : 'Pressão Vendedora (Estágio 4)';
      tomMomento = 'vermelho';
    } else if (isEtf && travaRompida) {
      etiquetaMomento = `Perdeu Trava ATR + MM50 (Est. ${estagioNum || 3})`;
      tomMomento = 'alerta';
    } else if (isEtf && abaixoChandelier) {
      etiquetaMomento = 'Alerta Trava ATR · Testando MM50';
      tomMomento = 'amarelo';
    } else if (travaRompida) {
      etiquetaMomento = 'Perdeu Trava ATR · Proteger lucro';
      tomMomento = 'alerta';
    } else if (vrd === 'ESTICADA' && estagio === 'ESTAGIO_3') {
      etiquetaMomento = 'Esticada em Distribuição (Est. 3)';
      tomMomento = 'alerta';
    } else if (vrd === 'COMPRA ASSIMÉTRICA' && (estagio === 'ESTAGIO_1' || estagio === 'ESTAGIO_2')) {
      etiquetaMomento = estagio === 'ESTAGIO_1' ? 'Barata + Formando Base (Est. 1)' : 'Barata + Em Retomada (Est. 2)';
      tomMomento = 'verde';
    } else if (vrd === 'COMPRA ASSIMÉTRICA' && estagio === 'ESTAGIO_3') {
      etiquetaMomento = 'Barata em Correção (Est. 3)';
      tomMomento = 'amarelo';
    } else if (vrd === 'COMPRA ASSIMÉTRICA' && estagio === 'ESTAGIO_4') {
      etiquetaMomento = 'Barata em Queda (aguardar piso)';
      tomMomento = 'amarelo';
    } else if (estagio === 'ESTAGIO_1') {
      etiquetaMomento = virouAzulRecente ? 'Base + Impulso virou azul' : 'Formando Base (Estágio 1)';
      tomMomento = 'azul';
    } else if (estagio === 'ESTAGIO_2') {
      etiquetaMomento = 'Tendência Limpa (Estágio 2)';
      tomMomento = 'verde';
    } else if (estagio === 'ESTAGIO_3') {
      etiquetaMomento = 'Topo / Lateral (Estágio 3)';
      tomMomento = 'amarelo';
    } else if (estagio === 'ESTAGIO_4') {
      etiquetaMomento = 'Pressão Vendedora (Estágio 4)';
      tomMomento = 'vermelho';
    }

    return {
      status: 'OK',
      nBarras: n,
      ultimaData: lastBar[0],
      close: Number(close.toFixed(2)),
      sma50: isNum(sma50) ? Number(sma50.toFixed(2)) : null,
      sma200: isNum(sma200) ? Number(sma200.toFixed(2)) : null,
      ema21: isNum(ema21) ? Number(ema21.toFixed(2)) : null,
      vsSma50Pct,
      vsSma200Pct,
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
      estagio,
      estagioNum,
      semanasEstagio,
      minClose120d,
      etiquetaMomento,
      tomMomento,
      anchors: ov.anchors,
    };
  }

  function evaluateBatch(payload) {
    const tickers = (payload && payload.tickers) || {};
    const soxBars = (payload && payload.soxBars) || [];
    const out = {};
    const keys = Object.keys(tickers);
    for (let i = 0; i < keys.length; i++) {
      const tk = keys[i];
      const item = tickers[tk];
      out[tk] = computeTechnicalProfile(item.bars || [], soxBars, item.ctx || {});
    }
    return out;
  }

  const api = {
    aggregateBars,
    applyLiveQuoteToBars,
    computeVolumeProfile,
    computeSeriesOverlays,
    computeTechnicalProfile,
    evaluateBatch,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CarbonTechnical = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
