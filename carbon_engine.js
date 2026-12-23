// ============================================================================
// carbon_engine.js · Motor Empírico e Probabilístico do Cockpit Carbon
// Puro, zero dependências. Idêntico em Node.js (backtest/desktop) e Browser (PWA).
//
// Cinco Espécies Econômicas:
//   1. COMPOUNDER            (plataformas, chips/equip. com fosso, energia/elétrica, switching, gestoras)
//   2. CYCLICAL              (memória fab/teste, armazenamento disco/flash, óptica, servidores/OSAT)
//   3. HIGH_SBC_SOFTWARE     (software SaaS/IA com remuneração relevante em ações -> Rule of 40 limpa)
//   4. DATACENTER_REIT       (DLR, EQIX, IRM -> P/AFFO e spread de yield sobre US10Y)
//   5. FRONTIER_OPTIONALITY  (nuvens GPU alavancadas, laboratórios de fronteira, pré-receita -> Merton/Liquidez)
//
// Saídas principais por papel:
//   P15, P50, P85 (distribuição 12m visando cobertura de 70% [P15, P85]),
//   zona_compra, teto_realizar, assimetria, score_sobrevivencia, trava_armadilha,
//   veredito_watchlist, veredito_posicao, e explicabilidade completa passo a passo.
// ============================================================================

(function (root) {
  'use strict';

  const DAY_MS = 86400000;
  const YEAR_MS = 365.25 * DAY_MS;

  const DEFAULT_PARAMS = {
    juroNeutro: 4.0,
    // Elasticidade de yield (1/M) a variações de (US10Y - 4.0%) / 100
    beta: {
      COMPOUNDER: 0.50,
      FINANCIAL_COMPOUNDER: 0.55,
      CYCLICAL: 0.35,
      HIGH_SBC_SOFTWARE: 0.16, // usado em exp(-beta * (juro - 4.0)) para EV/Forward Sales
      DATACENTER_REIT: 0.65,
      FRONTIER_OPTIONALITY: 0.12 // usado em exp(-beta * (juro - 4.0)) para EV/Sales de ativos
    },
    // Desensibilização histórica ZIRP em Software (EV/Sales passado ajustado para 4.0%, unificado com beta 0.16)
    softwareHistRateSens: 0.16,
    // Multiplicadores de quantis centrados [P15, P85] sobre sigma combinado em log-retorno
    // (calibrados em walk-forward 2018-2025 e mantidos centrados sem viés de sobrevivência)
    q15: {
      COMPOUNDER: -1.381,
      CYCLICAL: -1.48,
      HIGH_SBC_SOFTWARE: -1.39,
      DATACENTER_REIT: -1.555,
      FRONTIER_OPTIONALITY: -1.388
    },
    q85: {
      COMPOUNDER: 1.164,
      CYCLICAL: 1.521,
      HIGH_SBC_SOFTWARE: 1.206,
      DATACENTER_REIT: 1.084,
      FRONTIER_OPTIONALITY: 1.296
    },
    sigmaFloorE: {
      COMPOUNDER: 0.13,
      CYCLICAL: 0.23,
      HIGH_SBC_SOFTWARE: 0.17,
      DATACENTER_REIT: 0.10,
      FRONTIER_OPTIONALITY: 0.34
    },
    sigmaFloorM: {
      COMPOUNDER: 0.16,
      CYCLICAL: 0.22,
      HIGH_SBC_SOFTWARE: 0.23,
      DATACENTER_REIT: 0.13,
      FRONTIER_OPTIONALITY: 0.30
    },
    corrEM: 0.25,
    // Velocidade anual de convergência (Ornstein-Uhlenbeck) rumo a valorJusto em 12 meses
    lambda12m: {
      COMPOUNDER: 0.32,
      CYCLICAL: 0.38,
      HIGH_SBC_SOFTWARE: 0.32,
      DATACENTER_REIT: 0.35,
      FRONTIER_OPTIONALITY: 0.28
    },
    asymmetryBase: 1.50,
    asymmetryPeak: 1.85,
    peakPctThreshold: 0.85,
    maxBuySharePerLayer: 0.25,
    // Parâmetros Ponto 1 (Antecâmara -> Porta Estágio 2 & Aviso de Margem 5a):
    passRightWindowBars: 120,     // medido (372 portas): 100% dos pisos até Estágio 2 cabem em <= 120 pregões (fechamento)
    passRightEntryPvMax: 0.85,    // desconto exigido na Antecâmara / base
    passRightDoorPvMax: 1.00,     // teto de P/VJ ao cruzar a porta do Estágio 2 com direito de passagem
    peakMarginPct5yMin: 90,       // percentil 5 anos da margem operacional
    peakMarginOpMin: 0.15,        // parâmetro de julgamento (a rever): margem operacional atual mínima (15%)
    peakMarginDelta5yMin: 0.08    // parâmetro de julgamento (a rever): expansão mínima (+8 pp) sobre a mediana de 5 anos
  };

  const LAYER_NORM = {
    memoria: 'memory',
    demanda: 'demand',
    memory: 'memory',
    demand: 'demand',
    physical: 'physical',
    networking: 'networking',
    storage: 'storage',
    compute: 'compute',
    software: 'software',
    financing: 'financing'
  };

  // Múltiplos neutros de pares a US10Y = 4.0% (base EV/NOPAT ou P/L limpo)
  const PEER_MULT_COMPOUNDER = {
    plat: 24.5,
    chips: 23.0,
    projeto: 24.5,
    fab: 21.5,
    switch: 22.0,
    ip: 22.0,
    cabos: 19.5,
    equip: 20.0,
    energia: 18.5,
    teste: 19.5,
    sistemas: 16.5,
    grande: 16.5,
    gestor: 17.5,
    seguro: 12.0
  };

  const PEER_MULT_CYCLICAL = {
    fab: 14.5,      // memória fab (MU/SKHY) ou compute fab/equip (AMAT/LRCX/AMKR/ASX/INTC)
    teste: 16.0,    // TER/COHU/ATEYY
    ciclo: 13.0,    // STX/WDC/SNDK/SIMO
    optica: 16.5,   // COHR/LITE/GFS/FN/CIEN
    servidores: 11.5 // SMCI/DELL/CLS
  };

  const FALLBACK_OP_MARGIN_CYCLICAL = {
    memory_fab: 0.26,
    memory_teste: 0.20,
    storage_ciclo: 0.19,
    networking_optica: 0.15,
    compute_servidores: 0.075,
    compute_fab_equip: 0.25,
    compute_fab_osat: 0.13
  };

  const COMPOUNDER_EXEMPT_COMPUTE_FAB = new Set(['TSM', 'ASML', 'KLAC']);
  const COMPOUNDER_MEM_IP = new Set(['SNPS', 'RMBS', 'ENTG']);

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function median(arr) {
    if (!arr || !arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
  }

  function trimmedMedian(arr) {
    if (!arr || !arr.length) return null;
    if (arr.length < 8) return median(arr);
    const s = arr.slice().sort((a, b) => a - b);
    const cut = Math.max(1, Math.floor(s.length * 0.10));
    return median(s.slice(cut, s.length - cut));
  }

  function quantile(arr, q) {
    if (!arr || !arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    if (s.length === 1) return s[0];
    const pos = clamp(q, 0, 1) * (s.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    if (lo === hi) return s[lo];
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  }

  function iqrLogSpread(arr) {
    if (!arr || arr.length < 4) return null;
    const pos = arr.filter((v) => v > 0).map((v) => Math.log(v));
    if (pos.length < 4) return null;
    const q75 = quantile(pos, 0.75);
    const q25 = quantile(pos, 0.25);
    // Para distribuição normal, IQR = 1.349 * sigma
    return (q75 - q25) / 1.349;
  }

  function parseDateMs(s) {
    if (!s) return null;
    const t = Date.parse(String(s).slice(0, 10) + 'T00:00:00Z');
    return Number.isFinite(t) ? t : null;
  }

  function minusDaysIso(isoStr, days) {
    const ms = parseDateMs(isoStr);
    if (ms == null) return isoStr;
    return new Date(ms - days * DAY_MS).toISOString().slice(0, 10);
  }

  // Normal CDF aproximada (Abramowitz & Stegun) para fórmula de Black-Scholes-Merton
  function normCdf(x) {
    if (x >= 8) return 1.0;
    if (x <= -8) return 0.0;
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x) / Math.SQRT2;
    const t = 1.0 / (1.0 + 0.3275911 * ax);
    const y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
    return 0.5 * (1.0 + sign * y);
  }

  function normLayer(lid) {
    return LAYER_NORM[lid] || lid || 'other';
  }

  // ---------- 1. Roteador das 5 Espécies Econômicas ----------
  function classifySpecies(p, rawLayerId, modelVersion) {
    const lid = normLayer(rawLayerId || p.layer);
    const grupo = p.grupo || '';
    const modo = p.modo || '';
    const tk = p.tk || '';
    const isV2 = modelVersion === 'v2';

    // Espécie 4: Datacenter REITs
    if (grupo === 'imovel' || modo === 'caixa') {
      return 'DATACENTER_REIT';
    }

    // Espécie 5: Pré-receita, Nuvens GPU alavancadas, Labs de Fronteira, Pré-lucro puro
    if (
      modo === 'fora' ||
      grupo === 'gpu' ||
      grupo === 'lab' ||
      grupo === 'semlucro' ||
      modo === 'receita'
    ) {
      return 'FRONTIER_OPTIONALITY';
    }

    // Espécie 3: Software com alto SBC
    if (lid === 'software' && grupo === 'soft') {
      return 'HIGH_SBC_SOFTWARE';
    }

    // Espécie 2: Cíclicos
    if (lid === 'memory') {
      if (COMPOUNDER_MEM_IP.has(tk)) return 'COMPOUNDER';
      if (grupo === 'fab' || grupo === 'teste') return 'CYCLICAL';
    }
    if (lid === 'storage') {
      if (grupo === 'ciclo' || modo === 'pico') return 'CYCLICAL';
      if (tk === 'P') return 'HIGH_SBC_SOFTWARE'; // Everpure tem perfil SaaS/SBC relevante
      return 'COMPOUNDER';
    }
    if (lid === 'networking' && grupo === 'optica') {
      return 'CYCLICAL';
    }
    if (lid === 'compute' && (grupo === 'fab' || grupo === 'servidores' || (!isV2 && tk === 'INTC'))) {
      if (COMPOUNDER_EXEMPT_COMPUTE_FAB.has(tk)) return 'COMPOUNDER';
      return 'CYCLICAL';
    }

    // Se lucro esperado futuro é negativo e não caiu acima
    const t1 = (p.tend || {})['+1y'];
    if (t1 && isNum(t1.eps) && t1.eps <= 0 && !p.sem_caixa) {
      if (lid === 'software') return 'HIGH_SBC_SOFTWARE';
      return 'FRONTIER_OPTIONALITY';
    }

    return 'COMPOUNDER';
  }

  // ---------- 2. Extração Limpa com Correção Cambial e Calendário ----------
  function sumLast4Quarters(arr, fx) {
    if (!Array.isArray(arr) || !arr.length || fx == null) return null;
    const valid = arr.filter((x) => Array.isArray(x) && x.length >= 2 && isNum(x[1]) && parseDateMs(x[0]) != null);
    if (!valid.length) return null;
    const last4 = valid.slice(-4);
    if (last4.length === 4) {
      const span = (parseDateMs(last4[3][0]) - parseDateMs(last4[0][0])) / DAY_MS;
      if (span >= 245 && span <= 295) {
        return { v: last4.reduce((a, b) => a + b[1], 0) * fx, est: false, n: 4 };
      }
    }
    const lastMs = parseDateMs(valid[valid.length - 1][0]);
    const recent = valid.filter((x) => (lastMs - parseDateMs(x[0])) / DAY_MS <= 310);
    if (recent.length >= 3) {
      return { v: (recent.reduce((a, b) => a + b[1], 0) / recent.length) * 4 * fx, est: true, n: recent.length };
    }
    if (valid.length >= 2) {
      const last2 = valid.slice(-2);
      const span2 = (parseDateMs(last2[1][0]) - parseDateMs(last2[0][0])) / DAY_MS;
      if (span2 >= 60 && span2 <= 120) {
        return { v: (last2[0][1] + last2[1][1]) * 2 * fx, est: true, n: 2 };
      }
    }
    return { v: valid[valid.length - 1][1] * 4 * fx, est: true, n: 1 };
  }

  function lastPoint(arr, fx) {
    if (!Array.isArray(arr) || !arr.length || fx == null) return null;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (Array.isArray(arr[i]) && isNum(arr[i][1])) return arr[i][1] * fx;
    }
    return null;
  }

  function scaleTrendRec(val, isUsdBal, fx, rec12USD) {
    if (!isNum(val) || val <= 0) return null;
    if (isUsdBal) return val;
    if (fx == null) return null;
    // Nos arquivos Yahoo/Piloto, tend.*.rec para empresas moeda != USD (TWD, KRW, EUR, JPY, CAD)
    // vem na moeda de relatório. Checagem puramente por escala fundamental (invariante ao preço):
    if (rec12USD && rec12USD > 0) {
      const ratioRaw = Math.abs(Math.log(val / rec12USD));
      const ratioFx = Math.abs(Math.log((val * fx) / rec12USD));
      return ratioFx <= ratioRaw ? val * fx : val;
    }
    return val * fx;
  }

  function extractCleanMetrics(p, hojeMs, op) {
    op = op || {};
    const preco = isNum(p.preco) && p.preco > 0 ? p.preco : null;
    const acoesM = (isNum(p.acoes_adr) && p.acoes_adr > 0)
      ? p.acoes_adr
      : ((isNum(p.valor_mercado) && p.valor_mercado > 0 && preco)
        ? (p.valor_mercado / preco)
        : (isNum(p.acoes) && p.acoes > 0 ? p.acoes : null));
    const mc = preco && acoesM ? preco * acoesM : (isNum(p.valor_mercado) ? p.valor_mercado : null);

    const isUsdBal = !p.moeda_balanco || p.moeda_balanco === (p.moeda || 'USD');
    const fx = isUsdBal ? 1.0 : (isNum(p.cambio_balanco) && p.cambio_balanco > 0 ? p.cambio_balanco : null);

    const S = p.series || {};
    const caixaUSD = (!p.sem_caixa && isNum(p.caixa) && fx != null) ? p.caixa * fx : null;
    const dividaUSD = (!p.sem_caixa && isNum(p.divida) && fx != null) ? p.divida * fx : null;
    const netDebtUSD = (caixaUSD != null && dividaUSD != null) ? (dividaUSD - caixaUSD) : null;
    const netCashUSD = netDebtUSD != null ? -netDebtUSD : 0;

    const qRev = sumLast4Quarters(S.quarterlyTotalRevenue, fx);
    const prefer12m = (qObj, scalarVal, minFallbackQ) => {
      if (qObj && !qObj.est && qObj.n === 4) return qObj.v;
      if (isNum(scalarVal) && fx != null) return scalarVal * fx;
      if (qObj && qObj.n >= minFallbackQ) return qObj.v;
      return null;
    };
    let rec12USD = prefer12m(qRev, p.rec_12m, 2);

    const qGp = sumLast4Quarters(S.quarterlyGrossProfit, fx);
    const qOp = sumLast4Quarters(S.quarterlyOperatingIncome, fx);
    const qNi = sumLast4Quarters(S.quarterlyNetIncome, fx);
    const qOcf = sumLast4Quarters(S.quarterlyOperatingCashFlow, fx);
    const qFcl = sumLast4Quarters(S.quarterlyFreeCashFlow, fx);
    const qCapex = sumLast4Quarters(S.quarterlyCapitalExpenditure, fx);
    const qSbc = sumLast4Quarters(S.quarterlyStockBasedCompensation, fx);

    const ocf12USD = prefer12m(qOcf, p.ocf_12m, 3);
    const fcl12USD = prefer12m(qFcl, p.fcl_12m, 3);
    const capex12USD = (qCapex && (!qCapex.est || qCapex.n >= 3)) ? Math.abs(qCapex.v) : ((ocf12USD != null && fcl12USD != null) ? Math.max(0, ocf12USD - fcl12USD) : null);
    const sbc12USD = isNum(p.sbc_12m) && fx != null ? p.sbc_12m * fx : (qSbc && (!qSbc.est || qSbc.n >= 3) ? qSbc.v : null);
    let ebit12USD = null;
    if (qOp && !qOp.est && qOp.n === 4) ebit12USD = qOp.v;
    else if (isNum(p.margem_oper) && rec12USD != null) ebit12USD = p.margem_oper * rec12USD;
    else if (qOp && qOp.n >= 3) ebit12USD = qOp.v;
    const ni12USD = (qNi && (!qNi.est || qNi.n >= 3)) ? qNi.v : (isNum(p.lpa_real_12m && p.lpa_real_12m.lpa) && acoesM ? p.lpa_real_12m.lpa * acoesM : null);

    // Aceleração recente (point-in-time SEC): YoY do último trimestre de receita e run-rate EBIT dos 2 últimos trimestres
    let g_q_yoy = null;
    const validRevQ = Array.isArray(S.quarterlyTotalRevenue)
      ? S.quarterlyTotalRevenue.filter((x) => Array.isArray(x) && isNum(x[1]) && parseDateMs(x[0]) != null)
      : [];
    if (validRevQ.length >= 2) {
      const lastQ = validRevQ[validRevQ.length - 1];
      const lastMs = parseDateMs(lastQ[0]);
      for (let i = validRevQ.length - 2; i >= 0; i--) {
        const diffDays = (lastMs - parseDateMs(validRevQ[i][0])) / DAY_MS;
        if (diffDays >= 320 && diffDays <= 410 && validRevQ[i][1] > 0 && lastQ[1] > 0) {
          g_q_yoy = clamp(lastQ[1] / validRevQ[i][1] - 1, -0.35, 1.20);
          break;
        }
      }
    }

    let recRunRateUSD = null;
    if (validRevQ.length >= 2 && fx != null) {
      const revA = validRevQ[validRevQ.length - 2];
      const revB = validRevQ[validRevQ.length - 1];
      const spanRev = (parseDateMs(revB[0]) - parseDateMs(revA[0])) / DAY_MS;
      if (spanRev >= 70 && spanRev <= 120 && revA[1] > 0 && revB[1] > 0) {
        recRunRateUSD = 0.5 * (revA[1] + revB[1]) * 4.0 * fx;
      }
    }

    let nopatRecentPerShare = null;
    const validOpQ = Array.isArray(S.quarterlyOperatingIncome)
      ? S.quarterlyOperatingIncome.filter((x) => Array.isArray(x) && isNum(x[1]) && parseDateMs(x[0]) != null)
      : [];
    if (validOpQ.length >= 2 && fx != null && acoesM > 0) {
      const opA = validOpQ[validOpQ.length - 2];
      const opB = validOpQ[validOpQ.length - 1];
      const span = (parseDateMs(opB[0]) - parseDateMs(opA[0])) / DAY_MS;
      if (span >= 70 && span <= 120 && opA[1] > 0 && opB[1] > 0) {
        nopatRecentPerShare = (0.5 * (opA[1] + opB[1]) * 4.0 * 0.79 * fx) / acoesM;
      }
    }

    const rpoUSD = lastPoint(S.quarterlyRPO, fx);
    const invUSD = lastPoint(S.quarterlyInventory, fx);

    let bookPerShareUSD = null;
    const lastEq = lastPoint(S.annualStockholdersEquity, fx);
    if (isNum(lastEq) && acoesM && acoesM > 0) {
      bookPerShareUSD = lastEq / acoesM;
    } else if (isUsdBal && isNum(p.patrimonio_acao)) {
      bookPerShareUSD = p.patrimonio_acao;
    }

    const tend = p.tend || {};
    const t0Raw = tend['0y'] || {};
    const t1Raw = tend['+1y'] || {};
    const t0 = Object.assign({}, t0Raw);
    const t1 = Object.assign({}, t1Raw);
    const hasConsensus = Boolean((t1 && isNum(t1.n) && t1.n > 0) || op.isForesightB);
    const nAnalysts = (t1 && isNum(t1.n) && t1.n > 0) ? t1.n : ((t0 && isNum(t0.n) && t0.n > 0) ? t0.n : 0);

    // Normalização de calendário antes do fallback de receita (usa tau0 real do ano fiscal corrente)
    const fim0Ms = parseDateMs(t0.fim);
    const tau0 = fim0Ms != null ? clamp((fim0Ms - hojeMs) / YEAR_MS, 0, 1.5) : 0.5;
    const w0 = clamp(tau0, 0, 1);
    const w1 = 1 - w0;

    // Fallback de rec12USD para papéis só-Yahoo sem série de receita trimestral (ex: TSM, ASML, DLR, SKHY, ANT)
    const t0RecUSD = scaleTrendRec(t0.rec, isUsdBal, fx, rec12USD);
    const t1RecUSD = scaleTrendRec(t1.rec, isUsdBal, fx, rec12USD);
    const t1RecLoUSD = scaleTrendRec(t1.rec_lo, isUsdBal, fx, rec12USD);
    const t1RecHiUSD = scaleTrendRec(t1.rec_hi, isUsdBal, fx, rec12USD);
    let recEst = false;
    if (rec12USD == null && t0RecUSD != null) {
      const revg0 = isNum(t0.revg) ? clamp(t0.revg, -0.45, 4.0) : (isNum(p.cresc_receita_aa) ? clamp(p.cresc_receita_aa, -0.45, 4.0) : 0.15);
      rec12USD = t0RecUSD / Math.pow(1 + revg0, clamp(tau0, 0.0, 1.0));
      recEst = true;
    }

    // Margem bruta e operacional atual + trava de coerência contábil EBIT <= 0.85 * Receita (ex: SKHY fim de ano fiscal)
    let grossMargin = isNum(p.margem_bruta) ? p.margem_bruta : (qGp && rec12USD > 0 ? qGp.v / rec12USD : null);
    let opMargin = isNum(p.margem_oper) ? p.margem_oper : (ebit12USD != null && rec12USD > 0 ? ebit12USD / rec12USD : null);
    if (ebit12USD != null && rec12USD != null && ebit12USD > 0.85 * rec12USD) {
      const omRef = (isNum(p.margem_oper) && p.margem_oper > 0.05) ? clamp(p.margem_oper, 0.15, 0.70) : 0.45;
      rec12USD = ebit12USD / omRef;
      opMargin = ebit12USD / rec12USD;
    } else if (ebit12USD == null && isNum(p.margem_oper) && rec12USD != null) {
      ebit12USD = p.margem_oper * rec12USD;
    }
    if (opMargin == null && grossMargin != null) {
      opMargin = Math.max(-0.5, grossMargin - 0.18);
    }

    // Correção automática para dupla listagem canadense cujo consenso EPS no Yahoo vem em moeda do balanço (ex: CCJ CAD)
    let lpaReal12Raw = (p.lpa_real_12m && isNum(p.lpa_real_12m.lpa)) ? p.lpa_real_12m.lpa : (isNum(p.lucro_12m) ? p.lucro_12m : null);
    const epsInBalCurrency = Boolean(
      !isUsdBal &&
      fx != null &&
      Math.abs(fx - 1.0) > 0.12 &&
      isNum(p.lucro_12m) && p.lucro_12m > 0 &&
      p.lpa_real_12m && isNum(p.lpa_real_12m.lpa) && p.lpa_real_12m.lpa > 0 &&
      (Math.abs((p.lpa_real_12m.lpa * fx) / p.lucro_12m - 1) + 0.10 < Math.abs(p.lpa_real_12m.lpa / p.lucro_12m - 1)) &&
      isNum(t0.eps) && t0RecUSD > 0 && acoesM > 0 &&
      ((t0.eps * acoesM) / t0RecUSD) > Math.max(0.12, (opMargin || 0.20) * 1.20)
    );
    if (epsInBalCurrency) {
      for (const k of ['eps', 'lo', 'hi', 'eps90']) {
        if (isNum(t0[k])) t0[k] = t0[k] * fx;
        if (isNum(t1[k])) t1[k] = t1[k] * fx;
      }
      if (isNum(lpaReal12Raw)) lpaReal12Raw = lpaReal12Raw * fx;
    }

    let eps_ntm = null;
    if (isNum(t0.eps) && isNum(t1.eps)) {
      eps_ntm = w0 * t0.eps + w1 * t1.eps;
    } else if (isNum(t1.eps)) {
      eps_ntm = t1.eps;
    } else if (isNum(t0.eps)) {
      eps_ntm = t0.eps;
    }

    let rec_ntm = null;
    if (t0RecUSD != null && t1RecUSD != null) {
      rec_ntm = w0 * t0RecUSD + w1 * t1RecUSD;
    } else if (t1RecUSD != null) {
      rec_ntm = t1RecUSD;
    } else if (t0RecUSD != null) {
      rec_ntm = t0RecUSD;
    } else if (rec12USD != null) {
      const gFallback = isNum(p.cresc_receita_aa) ? clamp(p.cresc_receita_aa, -0.30, 0.60) : 0.08;
      rec_ntm = rec12USD * (1 + gFallback);
    }

    // Fallback de EPS para papéis como ATEYY onde Yahoo trouxe t1.rec mas não t1.eps
    if (eps_ntm == null && isNum(p.lucro_12m) && p.lucro_12m > 0) {
      const scaleUp = (rec12USD > 0 && rec_ntm > 0) ? clamp(rec_ntm / rec12USD, 0.7, 1.6) : 1.1;
      eps_ntm = p.lucro_12m * scaleUp;
    } else if (eps_ntm == null && rec_ntm > 0 && opMargin != null && acoesM > 0) {
      eps_ntm = (rec_ntm * opMargin * 0.79) / acoesM;
    }

    // Crescimento de receita e lucro realizados e previstos
    const g_rev_hist = isNum(p.cresc_receita_aa)
      ? clamp(p.cresc_receita_aa, -0.40, 2.50)
      : ((rec12USD > 0 && S.quarterlyTotalRevenue && S.quarterlyTotalRevenue.length >= 5 && S.quarterlyTotalRevenue[0][1] > 0)
        ? clamp(S.quarterlyTotalRevenue[S.quarterlyTotalRevenue.length - 1][1] / S.quarterlyTotalRevenue[0][1] - 1, -0.40, 2.50)
        : 0.06);

    let g_rev_cons = null;
    if (t0RecUSD > 0 && t1RecUSD > 0) {
      g_rev_cons = clamp(t1RecUSD / t0RecUSD - 1, -0.35, 2.50);
    } else if (isNum(t1.revg)) {
      g_rev_cons = clamp(t1.revg, -0.35, 2.50);
    } else {
      g_rev_cons = g_rev_hist;
    }

    let g_eps_cons = null;
    if (isNum(t0.eps) && t0.eps > 0 && isNum(t1.eps) && t1.eps > 0) {
      g_eps_cons = clamp(t1.eps / t0.eps - 1, -0.40, 1.20);
    } else if (isNum(t1.epsg)) {
      g_eps_cons = clamp(t1.epsg, -0.40, 1.20);
    } else {
      g_eps_cons = g_rev_cons;
    }

    // Revisão de 90 dias (consenso) e dispersão entre analistas
    const rev90 = (isNum(t1.eps90) && t1.eps90 > 0 && isNum(t1.eps) && t1.eps > 0)
      ? clamp(t1.eps / t1.eps90 - 1, -0.35, 0.35)
      : null;

    let dispEps = null;
    if (isNum(t1.hi) && isNum(t1.lo) && isNum(t1.eps) && Math.abs(t1.eps) > 0.05 && hasConsensus) {
      dispEps = clamp((t1.hi - t1.lo) / (2.5 * Math.abs(t1.eps)), 0.03, 0.65);
    }
    let dispRec = null;
    if (t1RecHiUSD > 0 && t1RecLoUSD > 0 && t1RecUSD > 0 && hasConsensus) {
      dispRec = clamp((t1RecHiUSD - t1RecLoUSD) / (2.5 * t1RecUSD), 0.02, 0.55);
    }

    // Base contábil limpa para Variant A (sem consenso futuro): NOPAT_12m = EBIT_12m * 0.79
    const nopat12PerShare = (ebit12USD != null && ebit12USD > 0 && acoesM > 0) ? (ebit12USD * 0.79) / acoesM : null;
    const lpaReal12 = lpaReal12Raw;

    // Geração operacional e FCF limpo de SBC
    const fcfExSbc12USD = fcl12USD != null ? fcl12USD - (sbc12USD || 0) : null;
    const rpoRatio = (rpoUSD != null && rec12USD > 0) ? rpoUSD / rec12USD : 0;
    const invToRec = (invUSD != null && rec12USD > 0) ? invUSD / rec12USD : null;
    const sbcRatio = (sbc12USD != null && rec12USD > 0) ? sbc12USD / rec12USD : 0;
    const evUSD = mc != null ? (p.sem_caixa ? mc : mc + (dividaUSD || 0) - (caixaUSD || 0)) : null;
    const currentEvSales = (evUSD > 0 && rec12USD > 0) ? evUSD / rec12USD : null;

    // Detecção de ganho não-operacional no lucro contábil (ex: GOOGL/AMZN/GEV)
    const hasNonOpGain = Boolean(
      !p.sem_caixa && ni12USD != null && ebit12USD != null && ebit12USD > 0 && ni12USD > ebit12USD * 1.05
    );
    if (hasNonOpGain && g_eps_cons != null && g_eps_cons < 0 && g_rev_cons != null && g_rev_cons > 0.08) {
      g_eps_cons = clamp(g_rev_cons * 0.75, 0.04, 0.35);
    }

    // Alerta de estoque em ciclo (último tri vs média anterior)
    let invRisingFast = false;
    const qInv = S.quarterlyInventory;
    if (Array.isArray(qInv) && qInv.length >= 4 && qRev) {
      const invNow = qInv[qInv.length - 1][1];
      const invPrev = qInv[0][1];
      if (invPrev > 0 && invNow / invPrev - 1 > Math.max(0.25, g_rev_hist + 0.15)) {
        invRisingFast = true;
      }
    }

    return {
      preco, acoesM, mc, isUsdBal, fx,
      caixaUSD, dividaUSD, netDebtUSD, netCashUSD,
      rec12USD, recRunRateUSD, recEst, ocf12USD, fcl12USD, capex12USD, sbc12USD, ebit12USD, ni12USD, nopat12PerShare, nopatRecentPerShare, lpaReal12,
      rpoUSD, rpoRatio, invUSD, invToRec, invRisingFast,
      bookPerShareUSD, grossMargin, opMargin,
      hasConsensus, nAnalysts, eps_ntm, rec_ntm, t0, t1,
      g_rev_hist, g_q_yoy, g_rev_cons, g_eps_cons,
      rev90, dispEps, dispRec,
      fcfExSbc12USD, sbcRatio, evUSD, currentEvSales,
      hasNonOpGain
    };
  }

  // ---------- 3. Âncoras Históricas Anti-Vazamento ----------
  function getHistoricalAnchors(tk, species, historyByTicker, cutoffDate, yieldByDate, betaVal) {
    const raw = (historyByTicker && historyByTicker[tk]) || [];
    if (!raw.length) return { nLag: 0, nAll: 0 };
    const cut = cutoffDate || '9999-12-31';
    const lagCut = minusDaysIso(cut, 360);

    const histAll = raw.filter((o) => o && o.d <= cut);
    const histLag = raw.filter((o) => o && o.d <= lagCut);

    const multSamples = [];
    const evSalesDesens = [];
    const evSalesRawAll = [];
    const moSamples = [];

    for (const o of histAll) {
      if (isNum(o.ev_rec) && o.ev_rec > 0) evSalesRawAll.push(o.ev_rec);
    }

    for (const o of histLag) {
      const j = (yieldByDate && isNum(yieldByDate[o.d])) ? yieldByDate[o.d] : 3.2;
      if (isNum(o.mo)) moSamples.push(o.mo);

      if (species === 'HIGH_SBC_SOFTWARE' || species === 'FRONTIER_OPTIONALITY') {
        if (isNum(o.ev_rec) && o.ev_rec > 0) {
          const evDes = o.ev_rec * Math.exp(-DEFAULT_PARAMS.softwareHistRateSens * (DEFAULT_PARAMS.juroNeutro - j));
          evSalesDesens.push(clamp(evDes, 1.5, 32.0));
        }
      } else {
        if (species === 'CYCLICAL' && isNum(o.ev_rec) && o.ev_rec > 0) {
          evSalesDesens.push(clamp(o.ev_rec, 0.3, 25.0));
        }
        let mObs = null;
        if (isNum(o.ev_rec) && o.ev_rec > 0 && isNum(o.mo) && o.mo > 0.03) {
          mObs = (o.ev_rec / o.mo) / 0.79;
        } else if (isNum(o.pl) && o.pl > 2 && o.pl < 85) {
          mObs = o.pl;
        }
        if (mObs != null && Number.isFinite(mObs)) {
          mObs = clamp(mObs, 6.0, 55.0);
          const y4 = 1.0 / mObs - betaVal * (j - DEFAULT_PARAMS.juroNeutro) / 100.0;
          const m4 = clamp(1.0 / clamp(y4, 0.018, 0.20), 6.0, 32.0);
          multSamples.push(m4);
        }
      }
    }

    return {
      nLag: histLag.length,
      nAll: histAll.length,
      multHist4: trimmedMedian(multSamples),
      multHistSpread: iqrLogSpread(multSamples),
      evSalesHist4: trimmedMedian(evSalesDesens),
      evSalesSpread: iqrLogSpread(evSalesDesens),
      moHistMed: median(moSamples),
      moHistSpread: iqrLogSpread(moSamples.map((x) => Math.max(0.03, x + 0.02))),
      evSalesRawAll
    };
  }

  function empiricalPct(arr, val) {
    if (!arr || arr.length < 4 || !isNum(val) || val <= 0) return null;
    let cnt = 0;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] <= val) cnt++;
    }
    return cnt / arr.length;
  }

  // ---------- 4. Avaliadores por Espécie ----------
  function evalCompounder(p, m, h, subStats, juro10, params, isForesightB) {
    const isFin = Boolean(p.sem_caixa || p.grupo === 'gestor' || p.grupo === 'seguro');
    const beta = isFin ? params.beta.FINANCIAL_COMPOUNDER : params.beta.COMPOUNDER;
    const j0 = params.juroNeutro;

    // 1. Base de Lucro Limpo Forward 12m (E_fwd)
    let eBase = null;
    let gUsed = 0.06;
    let baseNote = '';

    if (m.hasConsensus && isNum(m.eps_ntm) && m.eps_ntm > 0) {
      eBase = m.eps_ntm;
      baseNote = isForesightB ? 'lucro realizado fwd' : 'consenso NTM';

      // Corte de ganho não-operacional se o NTM estiver inflado muito acima do NOPAT
      if (!isFin && m.hasNonOpGain && m.ebit12USD > 0 && m.acoesM > 0) {
        const nopatTrend = (m.ebit12USD * 0.81 / m.acoesM) * (1 + clamp(m.g_rev_cons, -0.20, 0.50));
        if (eBase > nopatTrend * 1.15) {
          eBase = nopatTrend * 1.15 + 0.50 * (eBase - nopatTrend * 1.15);
          baseNote += ' + corte não-op';
        }
      }

      // Desconto de SBC onde estimativa NÃO desconta SBC (em Financiamento aplica se SBC > 5% da receita, ex: OWL)
      if (!p.lucro_com_sbc && m.sbc12USD > 0 && m.acoesM > 0 && (!isFin || m.sbcRatio > 0.05)) {
        const sbcTaxAdj = 0.70 * (m.sbc12USD / m.acoesM);
        const cap = Math.min((isFin ? 0.35 : 0.25) * eBase, sbcTaxAdj);
        eBase = Math.max(0.01, eBase - cap);
        baseNote += ' − SBC';
      }

      // Decaimento exponencial do crescimento para 12m à frente + trava de escala
      let phi = 0.52;
      if (m.rpoRatio > 1.0) phi += 0.10;
      else if (m.rpoRatio > 0.40) phi += 0.05;

      const rawG = clamp(m.g_eps_cons, -0.25, 0.65);
      const layerId = normLayer(p.layer);
      let dampedG = rawG;
      if (m.rec12USD > 150e9 && layerId !== 'demand' && rawG > 0.25) {
        dampedG = 0.25 + 0.55 * (rawG - 0.25);
      }
      gUsed = 0.04 + phi * (dampedG - 0.04);
    } else if (m.nopat12PerShare != null && m.nopat12PerShare > 0) {
      // Variant A (SEC pura sem consenso): mistura 55% run-rate EBIT recente + 45% NOPAT 12m para reduzir defasagem
      eBase = m.nopatRecentPerShare != null
        ? (0.55 * m.nopatRecentPerShare + 0.45 * m.nopat12PerShare)
        : m.nopat12PerShare;
      const gRawSec = m.g_q_yoy != null ? (0.60 * m.g_q_yoy + 0.40 * m.g_rev_hist) : m.g_rev_hist;
      gUsed = 0.04 + 0.55 * (clamp(gRawSec, -0.25, 0.65) - 0.04);
      baseNote = 'NOPAT SEC + aceleração';
    } else if (m.lpaReal12 != null && m.lpaReal12 > 0) {
      eBase = m.lpaReal12;
      const gRawSec = m.g_q_yoy != null ? (0.60 * m.g_q_yoy + 0.40 * m.g_rev_hist) : m.g_rev_hist;
      gUsed = 0.04 + 0.45 * (clamp(gRawSec, -0.25, 0.45) - 0.04);
      baseNote = 'LPA 12m + reversão';
    } else {
      return null;
    }

    // Drift moderado de revisão 90d (sem duplicar no carry do cone)
    const driftFactor = m.rev90 != null ? (1 + 0.15 * m.rev90) : 1.0;

    // Amortecedor de margem de pico estritamente fundamental (100% invariante ao preço)
    let marginHaircut = 1.0;
    const recScale = m.rec_ntm || m.rec12USD || 0;
    if (!isFin && h.moHistMed != null && h.nLag >= 4 && m.opMargin != null && m.opMargin > h.moHistMed + 0.08) {
      marginHaircut = clamp(1 - 0.22 * ((m.opMargin - (h.moHistMed + 0.08)) / Math.max(0.10, m.opMargin)), 0.82, 1.0);
    }

    // eps_ntm já projeta os próximos 12 meses; não aplica (1+g)^0.5 em cima do NTM
    const stepYears = m.hasConsensus ? 0.0 : 1.0;
    const eFwd12 = Math.max(0.01, eBase * Math.pow(1 + clamp(gUsed, -0.25, 0.42), stepYears) * driftFactor * marginHaircut);

    // 2. Múltiplo Empírico a 4.0% (Blend Bayesiano 70% histórico defasado / 30% par setorial)
    const peerDefault = PEER_MULT_COMPOUNDER[p.grupo] || 19.5;
    const peerM4 = subStats.peerMult4 || peerDefault;
    let m0 = peerM4;
    if (h.multHist4 != null && h.nLag > 0) {
      const wHist = 0.70 * (h.nLag / (h.nLag + 4));
      m0 = wHist * h.multHist4 + (1 - wHist) * peerM4;
    }

    // Ajuste por qualidade / RPO modulado dentro de +-15% + Teto de Escala Física (evita múltiplos de hiperescala em rec > $80B)
    const gAdj = 1 + clamp((gUsed - 0.12) * 0.45, -0.12, 0.18);
    let m0Adj = clamp(m0 * gAdj, 8.0, 32.0);
    if (recScale > 80e9 && normLayer(p.layer) !== 'software') {
      const scaleFloor = p.grupo === 'plat' ? 21.5 : 15.5;
      const scaleCap = clamp(25.5 - 3.2 * Math.log2(recScale / 80e9), scaleFloor, 25.5);
      m0Adj = Math.min(m0Adj, scaleCap);
    }

    // Penalidade de múltiplo e queima não financiada para quem queima FCF > 10% da receita já alavancado (ex: ORCL)
    const isLevCashBurn = Boolean(
      !isFin && m.netDebtUSD > 1.5 * Math.max(1, m.ocf12USD || 0) &&
      m.fcfExSbc12USD != null && m.rec12USD > 0 && m.fcfExSbc12USD < -0.10 * m.rec12USD
    );

    // Ajuste ÚNICO pela taxa de juro de 10 anos
    const yTarget = Math.max(0.028, 1.0 / m0Adj + beta * (juro10 - j0) / 100.0);
    const mTarget = (1.0 / yTarget) * (isLevCashBurn ? 0.80 : 1.0);

    // 3. Balanço: caixa líquido menos caixa operacional mínimo (2% da receita), excesso de dívida acima de 2.5x geração
    let bsPerShare = 0;
    if (!isFin && m.acoesM > 0 && m.caixaUSD != null && m.dividaUSD != null) {
      const minCash = m.rec12USD > 0 ? 0.02 * m.rec12USD : 0;
      const netCash = m.caixaUSD - m.dividaUSD;
      if (netCash >= 0) {
        const excessCash = Math.max(0, netCash - Math.min(netCash, minCash));
        bsPerShare = excessCash / m.acoesM;
      } else {
        const netDebt = -netCash;
        const gera = Math.max(m.ocf12USD || 0, eFwd12 * m.acoesM);
        const cap = 2.5 * Math.max(0, gera);
        const excessDebt = Math.max(0, netDebt - cap);
        bsPerShare = -excessDebt / m.acoesM;
      }
      if (isLevCashBurn) {
        bsPerShare += (1.5 * m.fcfExSbc12USD) / m.acoesM; // deduz VPL de 1,5 ano da queima não financiada
      }
    }

    const valorJusto = Math.max(0.50, eFwd12 * mTarget + bsPerShare);

    // Incerteza fundamental e de múltiplo em quadratura (herda dispersão dos pares se histórico/cobertura forem curtos)
    const pr = (subStats && subStats.peerRisk) || null;
    const dispEpsEff = m.nAnalysts < 8 ? Math.max(m.dispEps || 0, (pr && pr.dispEpsMed) || 0) : (m.dispEps || 0);
    const moSpreadEff = h.nLag < 4 ? Math.max(h.moHistSpread || 0, (pr && pr.moSpreadMed) || 0) : (h.moHistSpread || 0);
    const multSpreadEff = h.nLag < 4 ? Math.max(h.multHistSpread || 0, (pr && pr.multSpreadMed) || 0) : (h.multHistSpread || 0);
    const rawSigmaEComp = Math.max(params.sigmaFloorE.COMPOUNDER, dispEpsEff, moSpreadEff * 0.8);
    const sigmaE = params.modelVersion === 'v2' ? rawSigmaEComp : Math.min(0.65, rawSigmaEComp);
    const levBonus = (!isFin && m.netDebtUSD > 0 && m.ocf12USD > 0) ? clamp((m.netDebtUSD / m.ocf12USD) * 0.03, 0, 0.12) : 0;
    const histBuf = h.nLag === 0 ? 0.03 : 0;
    const sigmaM = Math.min(0.35, Math.max(params.sigmaFloorM.COMPOUNDER, multSpreadEff * 0.85) + histBuf + levBonus);

    return {
      valorJusto, gSust: gUsed, sigmaE, sigmaM,
      mult4pct: m0Adj, multTarget: mTarget,
      bsPerShare, eFwd12,
      fwdMetricName: 'LPA Fwd Limpo', fwdMetricVal: eFwd12,
      explain: `${baseNote} = US$ ${eFwd12.toFixed(2)} × ${mTarget.toFixed(1)}× (M₀ ${m0Adj.toFixed(1)}× @ 4%) + balanço US$ ${bsPerShare.toFixed(2)}`
    };
  }

  function evalCyclical(p, m, h, subStats, juro10, params, isForesightB) {
    const lid = normLayer(p.layer);
    const beta = params.beta.CYCLICAL;
    const j0 = params.juroNeutro;

    if (!m.rec12USD || !m.acoesM || m.acoesM <= 0) return null;

    // 1. Margem operacional de meio de ciclo histórica (com fallback calibrado por sublayer)
    let fbKey = 'compute_fab_equip';
    if (lid === 'memory' && p.grupo === 'fab') fbKey = 'memory_fab';
    else if (lid === 'memory') fbKey = 'memory_teste';
    else if (lid === 'storage') fbKey = 'storage_ciclo';
    else if (lid === 'networking') fbKey = 'networking_optica';
    else if (p.grupo === 'servidores') fbKey = 'compute_servidores';
    else if (p.tk === 'AMKR' || p.tk === 'ASX' || p.tk === 'INTC') fbKey = 'compute_fab_osat';

    const mFallback = FALLBACK_OP_MARGIN_CYCLICAL[fbKey] || 0.18;
    const mHist = (h.moHistMed != null && h.nLag >= 4)
      ? (0.75 * clamp(h.moHistMed, 0.04, 0.50) + 0.25 * mFallback)
      : mFallback;

    // Receita e margem correntes/forward com âncora simétrica (evita viés de calendário fiscal vs fallback Yahoo)
    const isV2 = params.modelVersion === 'v2';
    const recFwdRaw = m.rec_ntm || m.rec12USD * (1 + clamp(m.g_rev_hist, -0.25, 0.40));
    const isMemFab = (lid === 'memory' && p.grupo === 'fab') || (!isV2 && p.tk === 'SNDK');
    const recAnchor = (m.recRunRateUSD && m.recRunRateUSD > m.rec12USD)
      ? Math.min(recFwdRaw, 0.50 * m.rec12USD + 0.50 * m.recRunRateUSD)
      : m.rec12USD;
    // Em explosões cíclicas de receita, amortecer o excesso para base sustentável de meio de ciclo
    let recNorm = recFwdRaw;
    if (isMemFab && recFwdRaw > recAnchor * 1.30) {
      recNorm = recAnchor * 1.30 + 0.30 * (recFwdRaw - recAnchor * 1.30);
    } else if (recFwdRaw > recAnchor * 1.45) {
      recNorm = recAnchor * 1.45 + 0.45 * (recFwdRaw - recAnchor * 1.45);
    }

    let mCurr = m.opMargin != null ? m.opMargin : mHist;
    if (m.hasConsensus && isNum(m.eps_ntm) && recFwdRaw > 0) {
      const mConsImplied = clamp((m.eps_ntm * m.acoesM) / (recFwdRaw * 0.79), -0.30, 0.78);
      mCurr = m.opMargin != null ? (0.40 * m.opMargin + 0.60 * mConsImplied) : mConsImplied;
    }

    // Modulação por ciclo: pico vs vale
    let mNorm;
    let peakFcfCreditPerShare = 0;
    const isPeak = mCurr > mHist + 0.03;

    if (isPeak) {
      // No pico, retém apenas 32%–42% do excesso acima da margem média histórica (menos se estoque sobe rápido)
      let retExc = 0.35;
      if (m.rev90 != null && m.rev90 > 0.04) retExc += 0.07;
      if (m.invRisingFast) retExc -= 0.08;
      mNorm = mHist + retExc * (mCurr - mHist);
      if (isMemFab) mNorm = Math.min(0.34, mNorm);

      if (isV2) {
        if (m.fcl12USD != null && m.fcl12USD > 0) {
          const fclAdj = Math.max(0, m.fcl12USD - (m.sbc12USD || 0));
          peakFcfCreditPerShare = 0.85 * (fclAdj / m.acoesM);
        } else if (m.eps_ntm > 0 && isPeak) {
          peakFcfCreditPerShare = 0.45 * Math.max(0, m.eps_ntm - (recNorm * mNorm * 0.79) / m.acoesM);
        }
      } else {
        // V3: Soma apenas o EXCESSO de geração livre de pico acima do lucro normalizado de meio de ciclo
        const eMidRef = Math.max(0.01, (recNorm * Math.max(0.03, mNorm) * 0.79) / m.acoesM);
        if (m.fcl12USD != null && m.fcl12USD > 0) {
          const fclAdjPerShare = Math.max(0, m.fcl12USD - (m.sbc12USD || 0)) / m.acoesM;
          peakFcfCreditPerShare = 0.65 * Math.max(0, fclAdjPerShare - eMidRef);
        } else if (m.eps_ntm > 0 && isPeak) {
          peakFcfCreditPerShare = 0.45 * Math.max(0, m.eps_ntm - eMidRef);
        }
      }
    } else {
      // No vale ou prejuízo cíclico, ancora 60% rumo à margem normal de meio de ciclo
      mNorm = 0.60 * mHist + 0.40 * Math.max(-0.05, mCurr);
    }

    const eMidCycle = Math.max(0.01, (recNorm * Math.max(0.03, mNorm) * 0.79) / m.acoesM);

    const peerM4 = PEER_MULT_CYCLICAL[p.grupo] || 14.5;
    let m0 = peerM4;
    if (h.multHist4 != null && h.nLag >= 4) {
      const wHist = 0.60 * (h.nLag / (h.nLag + 4));
      m0 = clamp(wHist * h.multHist4 + (1 - wHist) * peerM4, 8.0, 26.0);
    }

    const yTarget = Math.max(0.035, 1.0 / m0 + beta * (juro10 - j0) / 100.0);
    const mTarget = 1.0 / yTarget;

    let bsPerShare = 0;
    if (m.caixaUSD != null && m.dividaUSD != null) {
      const minCash = 0.02 * m.rec12USD;
      const netCash = m.caixaUSD - m.dividaUSD;
      if (netCash >= 0) {
        bsPerShare = Math.max(0, netCash - Math.min(netCash, minCash)) / m.acoesM;
      } else {
        const gera = Math.max(m.ocf12USD || 0, eMidCycle * m.acoesM);
        const excDebt = Math.max(0, (-netCash) - 2.0 * Math.max(0, gera));
        bsPerShare = -excDebt / m.acoesM;
      }
    }
    if (m.ocf12USD != null && m.ocf12USD < 0) {
      bsPerShare -= Math.abs(m.fcl12USD || m.ocf12USD) / m.acoesM; // deduz 1 ano da queima operacional (ex: SMCI)
    }

    const valorJusto = Math.max(0.50, eMidCycle * mTarget + peakFcfCreditPerShare + bsPerShare);

    // No pico cíclico, a dispersão para baixo (P15) incorpora o risco de reversão à margem mediana;
    // se histórico ou cobertura forem curtos, herda a dispersão mediana dos pares sólidos do mesmo ramo
    const pr = (subStats && subStats.peerRisk) || null;
    const dispEpsEff = m.nAnalysts < 8 ? Math.max(m.dispEps || 0, (pr && pr.dispEpsMed) || 0) : (m.dispEps || 0);
    const cycleRisk = isPeak ? clamp((mCurr - mHist) * 0.65, 0.05, 0.30) : 0.12;
    const rawSigmaECyc = Math.max(params.sigmaFloorE.CYCLICAL, dispEpsEff, cycleRisk);
    const sigmaE = isV2 ? rawSigmaECyc : Math.min(0.65, rawSigmaECyc);
    const evSpreadEff = h.nLag < 4 ? Math.max(h.evSalesSpread || 0, (pr && pr.evSalesSpreadMed) || 0) : h.evSalesSpread;
    const multSpreadEff = h.nLag < 4 ? Math.max(h.multHistSpread || 0, (pr && pr.multSpreadMed) || 0) : (h.multHistSpread || 0);
    const rawCycSpreadM = (evSpreadEff != null && evSpreadEff > 0 ? evSpreadEff * 0.65 : multSpreadEff * 0.40) + (h.nLag === 0 ? 0.03 : 0);
    const sigmaM = clamp(rawCycSpreadM, params.sigmaFloorM.CYCLICAL, 0.30);

    return {
      valorJusto, gSust: clamp(m.g_rev_cons != null ? m.g_rev_cons : m.g_rev_hist, -0.15, 0.25), sigmaE, sigmaM,
      mult4pct: m0, multTarget: mTarget,
      fwdMetricName: 'Lucro Normalizado', fwdMetricVal: eMidCycle,
      mHist, mCurr, mNorm, peakFcfCreditPerShare, bsPerShare, recNorm, eMidCycle,
      explain: `Ciclo m_norm ${(mNorm * 100).toFixed(1)}% (hist ${(mHist * 100).toFixed(1)}% vs atual ${(mCurr * 100).toFixed(1)}%) -> US$ ${eMidCycle.toFixed(2)} × ${mTarget.toFixed(1)}× + FCF pico US$ ${peakFcfCreditPerShare.toFixed(2)} + balanço US$ ${bsPerShare.toFixed(2)}`
    };
  }

  function evalSoftware(p, m, h, subStats, juro10, params) {
    if (!m.rec_ntm && !m.rec12USD) return null;
    if (!m.acoesM || m.acoesM <= 0) return null;

    const recFwd = m.rec_ntm || m.rec12USD * (1 + clamp(m.g_rev_hist, -0.20, 0.55));
    const gRevFwd = clamp(m.g_rev_cons != null ? m.g_rev_cons : m.g_rev_hist, -0.15, 0.65);

    // Rule of 40 limpa de SBC: crescimento de receita + (FCF - SBC)/Receita
    let fcfExSbcMargin = 0.08;
    if (m.fcfExSbc12USD != null && m.rec12USD > 0) {
      fcfExSbcMargin = clamp(m.fcfExSbc12USD / m.rec12USD, -0.35, 0.45);
    } else if (m.opMargin != null) {
      fcfExSbcMargin = clamp(m.opMargin - (m.sbcRatio || 0.12), -0.30, 0.40);
    }

    const r40Clean = gRevFwd + fcfExSbcMargin; // ex: 0.25 + 0.10 = 0.35 (35%)
    const gmBonus = m.grossMargin != null ? clamp((m.grossMargin - 0.72) * 8.0, -1.5, 2.0) : 0;
    const isV2 = params.modelVersion === 'v2';

    // Curva cross-sectional EV/Forward Sales a US10Y = 4.0% ancorada na Rule of 40 Limpa
    let curveEvS4, m0, wHist = 0, evSalesHist4Eff = null;
    if (isV2) {
      const softCap26V2 = (x) => x <= 26.0 ? Math.max(2.2, x) : 26.0 + 0.25 * (x - 26.0);
      curveEvS4 = softCap26V2(1.75 + Math.max(0, r40Clean) * 18.5 + Math.max(0, r40Clean - 0.35) * 12.5 + gmBonus);
      m0 = curveEvS4;
      evSalesHist4Eff = h.evSalesHist4 != null ? h.evSalesHist4 : null;
      if (h.evSalesHist4 != null && h.nLag >= 4) {
        wHist = 0.55 * (h.nLag / (h.nLag + 4));
        m0 = softCap26V2(wHist * h.evSalesHist4 + (1 - wHist) * curveEvS4);
      }
    } else {
      const softCap26 = (x) => x <= 0.8 ? (0.4 + 0.5 * x) : (x <= 26.0 ? x : 26.0 + 0.25 * (x - 26.0));
      const rawCurve = r40Clean >= 0
        ? (1.75 + r40Clean * 18.5 + Math.max(0, r40Clean - 0.35) * 12.5 + gmBonus)
        : (1.75 + gmBonus + r40Clean * 6.0);
      curveEvS4 = softCap26(rawCurve);
      m0 = curveEvS4;
      if (h.evSalesHist4 != null && h.nLag >= 4) {
        evSalesHist4Eff = Math.min(h.evSalesHist4, curveEvS4 * 1.35);
        wHist = 0.30 * (h.nLag / (h.nLag + 4)); // máx 30% histórico limitado contra bolha ZIRP, 70%+ curva Rule of 40 limpa
        m0 = softCap26(wHist * evSalesHist4Eff + (1 - wHist) * curveEvS4);
      }
    }

    // Ajuste moderado de revisão 90d sobre o múltiplo justo de crescimento
    const revAdj = m.rev90 != null ? (1 + 0.20 * m.rev90) : 1.0;

    // Ajuste ÚNICO para juro10 atual
    const evSTarget = m0 * revAdj * Math.exp(-params.beta.HIGH_SBC_SOFTWARE * (juro10 - params.juroNeutro));

    const netCash = m.netCashUSD || 0;
    const equityVal = Math.max(m.acoesM * 0.50, recFwd * evSTarget + netCash);
    const valorJusto = equityVal / m.acoesM;

    const pr = (subStats && subStats.peerRisk) || null;
    const dispRecEff = m.nAnalysts < 8 ? Math.max(m.dispRec || 0, (pr && pr.dispRecMed) || 0) : (m.dispRec || 0);
    const dispEpsEff = m.nAnalysts < 8 ? Math.max(m.dispEps || 0, (pr && pr.dispEpsMed) || 0) : (m.dispEps || 0);
    const evSpreadEff = h.nLag < 4 ? Math.max(h.evSalesSpread || 0, (pr && pr.evSalesSpreadMed) || 0) : (h.evSalesSpread || 0);
    const rawSigmaESw = Math.max(params.sigmaFloorE.HIGH_SBC_SOFTWARE, dispRecEff, dispEpsEff ? dispEpsEff * 0.5 : 0);
    const sigmaE = isV2 ? rawSigmaESw : Math.min(0.65, rawSigmaESw);
    const sigmaM = Math.min(0.35, Math.max(params.sigmaFloorM.HIGH_SBC_SOFTWARE, evSpreadEff * 0.85) + (h.nLag === 0 ? 0.03 : 0));

    return {
      valorJusto, gSust: gRevFwd, sigmaE, sigmaM,
      mult4pct: m0, multTarget: evSTarget,
      r40Clean, fcfExSbcMargin, recFwd, netCash, gmBonus, revAdj, wHist,
      evSalesHist4: evSalesHist4Eff,
      fwdMetricName: 'EV/Rec Fwd', fwdMetricVal: evSTarget,
      explain: `Rule of 40 limpa ${(r40Clean * 100).toFixed(1)}% (g ${(gRevFwd * 100).toFixed(0)}% + FCF ex-SBC ${(fcfExSbcMargin * 100).toFixed(0)}%) -> EV/S ${evSTarget.toFixed(1)}× (M₀ ${m0.toFixed(1)}× @ 4%)`
    };
  }

  function evalReit(p, m, h, subStats, juro10, params) {
    if (!m.ocf12USD || m.ocf12USD <= 0 || !m.acoesM || m.acoesM <= 0) return null;

    // Quando dado vem do Yahoo sem 4o trimestre completo (ex: DLR), garante piso realista por margem bruta
    let ocfEff = m.ocf12USD;
    const recRefReit = m.rec12USD || (m.rec_ntm ? m.rec_ntm * 0.88 : 0);
    if (p.fonte_resultado === 'Yahoo' && recRefReit > 0 && ocfEff < 0.30 * recRefReit && (m.grossMargin || 0) > 0.50) {
      ocfEff = Math.max(ocfEff, 0.35 * recRefReit);
    }

    // AFFO proxy: OCF - manutenção (~15% do OCF) - 50% do SBC
    const affo12USD = Math.max(1, ocfEff * 0.85 - 0.50 * (m.sbc12USD || 0));
    const gRev = clamp(m.g_rev_cons != null ? m.g_rev_cons : m.g_rev_hist, -0.05, 0.25);
    const drift = m.rev90 != null ? (1 + 0.15 * m.rev90) : 1.0;
    const affoFwdPerShare = (affo12USD / m.acoesM) * (1 + 0.85 * gRev) * drift;

    // Spread histórico AFFO Yield sobre US10Y a 4.0% (~4.2% yield => ~23.8x P/AFFO)
    // Dívida já é servida dentro do OCF (juros pagos antes do OCF), então não subtrai dívida normal.
    const m0 = 23.8 + clamp((gRev - 0.08) * 35.0, -3.0, 5.0);

    const yTarget = Math.max(0.032, 1.0 / m0 + params.beta.DATACENTER_REIT * (juro10 - params.juroNeutro) / 100.0);
    const mTarget = 1.0 / yTarget;

    // Só penaliza dívida em REIT acima de 7.5x OCF anual
    let excDebtPerShare = 0;
    const dlOcf = (m.netDebtUSD != null && m.ocf12USD > 0) ? m.netDebtUSD / m.ocf12USD : 0;
    if (dlOcf > 7.5) {
      excDebtPerShare = (m.netDebtUSD - 7.5 * m.ocf12USD) / m.acoesM;
    }

    const valorJusto = Math.max(1.0, affoFwdPerShare * mTarget - excDebtPerShare);
    const pr = (subStats && subStats.peerRisk) || null;
    const dispRecEff = m.nAnalysts < 8 ? Math.max(m.dispRec || 0, (pr && pr.dispRecMed) || 0) : (m.dispRec || 0);
    const multSpreadEff = h.nLag < 4 ? Math.max(h.multHistSpread || 0, (pr && pr.multSpreadMed) || 0) : (h.multHistSpread || 0);
    const rawSigmaEReit = Math.max(params.sigmaFloorE.DATACENTER_REIT, dispRecEff * 1.1);
    const sigmaE = params.modelVersion === 'v2' ? rawSigmaEReit : Math.min(0.65, rawSigmaEReit);
    const sigmaM = Math.min(0.26, Math.max(params.sigmaFloorM.DATACENTER_REIT, dlOcf > 6 ? 0.16 : 0.13, multSpreadEff * 0.70) + (h.nLag === 0 ? 0.02 : 0));

    return {
      valorJusto, gSust: gRev, sigmaE, sigmaM,
      mult4pct: m0, multTarget: mTarget, dlOcf,
      affoFwdPerShare, excDebtPerShare,
      fwdMetricName: 'AFFO/ação Fwd', fwdMetricVal: affoFwdPerShare,
      explain: `AFFO/ação US$ ${affoFwdPerShare.toFixed(2)} × ${mTarget.toFixed(1)}× P/AFFO (DL/OCF ${dlOcf.toFixed(1)}× vs limite 7,5×)`
    };
  }

  function evalFrontier(p, m, h, subStats, juro10, params) {
    if (!m.acoesM || m.acoesM <= 0) return null;
    const cash = m.caixaUSD || 0;
    const debt = m.dividaUSD || 0;
    const cashPerShare = Math.max(0.05, cash / m.acoesM);
    const burnAnnual = (m.fcl12USD != null && m.fcl12USD < 0) ? -m.fcl12USD : 0;
    const runwayQ = burnAnnual > 0 ? (cash / burnAnnual) * 4.0 : 40.0;

    // Score de Sobrevivência (0..100)
    let surv = 80;
    if (burnAnnual > 0) {
      if (runwayQ < 4) surv -= 45;
      else if (runwayQ < 8) surv -= 25;
      else if (runwayQ < 12) surv -= 10;
    }
    const netDebt = debt - cash;
    const gera = Math.max(m.ocf12USD || 0, (m.rec_ntm || m.rec12USD || 0) * 0.15);
    if (netDebt > 0 && gera > 0) {
      const lev = netDebt / gera;
      if (lev > 5) surv -= 35;
      else if (lev > 3) surv -= 20;
    } else if (netDebt > 0 && gera <= 0) {
      surv -= 35;
    }
    const isV2 = params.modelVersion === 'v2';
    const recFwd = m.rec_ntm || m.rec12USD || 0;
    const isPreRev = (p.modo === 'fora' || recFwd < 80e6);
    if (m.rpoUSD > 0 && debt > 0 && m.rpoUSD > debt * 2) surv += 10;
    if (!isV2 && !isPreRev && m.sbcRatio != null) {
      if (m.sbcRatio > 0.80) surv -= 45;
      else if (m.sbcRatio > 0.45) surv -= 25;
      else if (m.sbcRatio > 0.25) surv -= 10;
    }
    surv = clamp(Math.round(surv), 5, 98);

    // Caso A: Pré-receita (OKLO, SMR, etc.) -> Liquidez tangível + opção de plataforma
    if (isPreRev) {
      const optFloor = Math.max(cashPerShare * 1.35, m.bookPerShareUSD > 0 ? m.bookPerShareUSD * 1.5 : cashPerShare * 1.5);
      const valorJusto = Math.max(0.50, optFloor);
      return {
        valorJusto, gSust: 0.05, sigmaE: 0.42, sigmaM: 0.35,
        isPreRev: true, recFwd, cash, cashPerShare,
        survivalScore: surv, runwayQuarters: runwayQ,
        fwdMetricName: 'Runway Caixa', fwdMetricVal: runwayQ,
        explain: `Pré-receita / opção: caixa US$ ${cashPerShare.toFixed(2)}/ação, runway ${runwayQ >= 36 ? '>36' : runwayQ.toFixed(1)} tris, score crédito ${surv}/100`
      };
    }

    // Caso B: Nuvem GPU alavancada ou Frontier Lab via Modelo de Opção de Merton
    const gRev = clamp(m.g_rev_cons != null ? m.g_rev_cons : m.g_rev_hist, -0.15, 2.00);
    const gm = m.grossMargin != null ? m.grossMargin : 0.45;
    const rpoBonus = m.rpoRatio > 2.0 ? 1.4 : (m.rpoRatio > 0.5 ? 0.6 : 0);

    // Múltiplo de valor operacional dos ativos: separa nuvens de GPU (intensivas em capital, depreciação 4-5 anos) dos Labs
    const isGpuCloud = p.grupo === 'gpu';
    const evsAsset4 = isGpuCloud
      ? clamp(1.5 + clamp(gRev, 0, 1.2) * 1.1 + 0.25 * Math.min(3.0, m.rpoRatio), 1.4, 3.4)
      : clamp(1.8 + clamp(gRev, 0, 1.2) * 3.8 + clamp(gm - 0.30, -0.20, 0.50) * 4.0 + rpoBonus, 1.5, 11.0);
    const evsAsset = evsAsset4 * Math.exp(-params.beta.FRONTIER_OPTIONALITY * (juro10 - params.juroNeutro));

    const va = recFwd * evsAsset + cash;
    const dFace = Math.max(0, debt + 0.5 * Math.min(burnAnnual, debt + cash));
    let equityVal;
    let mertonD2 = 3.0;

    if (dFace <= 1e5) {
      equityVal = Math.max(va * 0.90, cash);
    } else {
      const T = 2.5;
      const sigmaV = 0.50;
      const rRate = juro10 / 100.0;
      const sqrtT = Math.sqrt(T);
      const d1 = (Math.log(Math.max(1e6, va) / dFace) + (rRate + 0.5 * sigmaV * sigmaV) * T) / (sigmaV * sqrtT);
      const d2 = d1 - sigmaV * sqrtT;
      mertonD2 = d2;
      equityVal = Math.max(0.15 * m.acoesM, va * normCdf(d1) - dFace * Math.exp(-rRate * T) * normCdf(d2));
    }

    const valorJusto = Math.max(0.50, equityVal / m.acoesM);
    const rawSigmaEFr = Math.max(params.sigmaFloorE.FRONTIER_OPTIONALITY, m.dispRec || 0);
    const sigmaE = isV2 ? rawSigmaEFr : Math.min(0.65, rawSigmaEFr);
    const sigmaM = Math.max(params.sigmaFloorM.FRONTIER_OPTIONALITY, debt > cash ? 0.38 : 0.30);

    return {
      valorJusto, gSust: clamp(gRev, -0.15, 0.35), sigmaE, sigmaM,
      isPreRev: false, recFwd, cash, cashPerShare, evsAsset, dFace, rRate: juro10 / 100.0,
      multTarget: evsAsset, survivalScore: surv, runwayQuarters: runwayQ, mertonD2,
      fwdMetricName: 'Score Sobrevivência', fwdMetricVal: surv,
      explain: `Merton (T=2,5a, EV/S ativo ${evsAsset.toFixed(1)}×): ativos US$ ${(va / 1e9).toFixed(1)}B vs dívida US$ ${(dFace / 1e9).toFixed(1)}B | sobrev. ${surv}/100`
    };
  }

  function fmtSignPct(v, dec) {
    const d = dec != null ? dec : 1;
    const p = v * 100;
    return `${p > 0 ? '+' : ''}${p.toFixed(d)}%`;
  }

  // ---------- 4B. Expectativa Implícita Reversa ("O que o preço de hoje exige") ----------
  function computeImpliedExpectation(species, p, m, core, preco, juro10, params) {
    const pvJusto = preco / Math.max(0.01, core.valorJusto);
    let tom = 'extremo';
    if (pvJusto <= 0.85) tom = 'desconto';
    else if (pvJusto <= 1.15) tom = 'neutro';
    else if (pvJusto <= 1.45) tom = 'exigente';

    if (species === 'COMPOUNDER') {
      const bs = core.bsPerShare || 0;
      const baseOp = Math.max(0.01, core.eFwd12 * core.multTarget);
      const opPrice = Math.max(0.02 * preco, preco - bs);
      const ratioOp = opPrice / baseOp;
      const gMod = core.gSust != null ? core.gSust : 0.08;
      const gImpl3y = (1 + gMod) * Math.pow(ratioOp, 1 / 3) - 1;
      const deltaEpsPct = ratioOp - 1;
      const plImpl = opPrice / Math.max(0.01, core.eFwd12);
      let resumoCurto;
      if (ratioOp < 0.96) resumoCurto = `Embute LPA ${fmtSignPct(gImpl3y)}/ano (mod ${fmtSignPct(gMod)})`;
      else if (ratioOp > 1.04) resumoCurto = `Exige LPA ${fmtSignPct(gImpl3y)}/ano (mod ${fmtSignPct(gMod)})`;
      else resumoCurto = `Alinhado a LPA ${fmtSignPct(gMod)}/ano`;
      const verb = ratioOp < 0.98 ? 'precifica' : 'exige';
      const dir = gImpl3y >= 0 ? 'crescendo' : 'encolhendo';
      const fraseCompleta = `A US$ ${preco.toFixed(2)} (${plImpl.toFixed(1)}× LPA limpo vs ${core.multTarget.toFixed(1)}× justo), o preço ${verb} lucro ${dir} ${fmtSignPct(gImpl3y)} a.a. por 3 anos (equivalente a ${fmtSignPct(deltaEpsPct)} sobre o LPA NTM limpo), contra ${fmtSignPct(gMod)} a.a. sustentado no modelo.`;
      return {
        metrica: 'Cresc. LPA 3a implícito',
        valorImplicito: gImpl3y,
        valorModelo: gMod,
        tom,
        resumoCurto,
        fraseCompleta
      };
    }

    if (species === 'CYCLICAL') {
      const ded = (core.peakFcfCreditPerShare || 0) + (core.bsPerShare || 0);
      const baseOp = Math.max(0.01, core.eMidCycle * core.multTarget);
      const opPrice = Math.max(0.02 * preco, preco - ded);
      const mImpl = core.mNorm * (opPrice / baseOp);
      const resumoCurto = `Margem ciclo impl. ${(mImpl * 100).toFixed(1)}% (hist ${(core.mHist * 100).toFixed(0)}% · atual ${(core.mCurr * 100).toFixed(0)}%)`;
      const fraseCompleta = `A US$ ${preco.toFixed(2)}, o mercado precifica margem operacional sustentável de ${(mImpl * 100).toFixed(1)}% no meio do ciclo — contra mediana histórica de ${(core.mHist * 100).toFixed(1)}%, margem corrente/consenso de ${(core.mCurr * 100).toFixed(1)}% e ${(core.mNorm * 100).toFixed(1)}% normalizada pelo modelo.`;
      return {
        metrica: 'Margem Op. de ciclo implícita',
        valorImplicito: mImpl,
        valorModelo: core.mNorm,
        tom,
        resumoCurto,
        fraseCompleta
      };
    }

    if (species === 'HIGH_SBC_SOFTWARE') {
      const isV2 = params.modelVersion === 'v2';
      const evMkt = Math.max(0.05 * core.recFwd, preco * m.acoesM - (core.netCash || 0));
      const evSImpl = evMkt / core.recFwd;
      const rateFactor = (core.revAdj || 1) * Math.exp(-params.beta.HIGH_SBC_SOFTWARE * (juro10 - params.juroNeutro));
      const invSoftCap26 = isV2
        ? ((y) => y <= 26.0 ? y : 26.0 + (y - 26.0) / 0.25)
        : ((y) => y <= 0.8 ? ((y - 0.4) / 0.5) : (y <= 26.0 ? y : 26.0 + (y - 26.0) / 0.25));
      const m0Impl = invSoftCap26(evSImpl / Math.max(0.1, rateFactor));
      const wH = core.wHist || 0;
      const curveCapNeeded = (wH > 0 && core.evSalesHist4 != null)
        ? (m0Impl - wH * core.evSalesHist4) / Math.max(0.20, 1 - wH)
        : m0Impl;
      const curveNeeded = invSoftCap26(curveCapNeeded);
      const rhs = curveNeeded - 1.75 - (core.gmBonus || 0);
      const r40Raw = isV2
        ? (rhs <= 6.475 ? (rhs / 18.5) : (0.35 + (rhs - 6.475) / 31.0))
        : (rhs < 0 ? (rhs / 6.0) : (rhs <= 6.475 ? (rhs / 18.5) : (0.35 + (rhs - 6.475) / 31.0)));
      const r40Impl = clamp(r40Raw, -0.50, 2.50);
      const r40Txt = (!isV2 && r40Impl <= 0) ? '≤ 0% (estagnação)' : `${(r40Impl * 100).toFixed(0)}%`;
      const r40FullTxt = (!isV2 && r40Impl <= 0) ? '≤ 0% (precificando estagnação)' : `${(r40Impl * 100).toFixed(1)}%`;
      const resumoCurto = `Exige Rule40 limpa ${r40Txt} (atual ${(core.r40Clean * 100).toFixed(0)}% · EV/S ${evSImpl.toFixed(1)}×)`;
      const fraseCompleta = `A US$ ${preco.toFixed(2)} (EV/Receita Fwd de ${evSImpl.toFixed(1)}× vs ${core.multTarget.toFixed(1)}× justo), o preço exige Regra dos 40 limpa pós-SBC ${isV2 ? 'de ' + r40FullTxt : r40FullTxt}, contra ${(core.r40Clean * 100).toFixed(1)}% atuais (crescimento ${fmtSignPct(core.gSust, 0)} + margem FCF pós-SBC ${fmtSignPct(core.fcfExSbcMargin, 0)}).`;
      return {
        metrica: 'Rule of 40 limpa exigida',
        valorImplicito: r40Impl,
        valorModelo: core.r40Clean,
        evSImpl,
        tom,
        resumoCurto,
        fraseCompleta
      };
    }

    if (species === 'DATACENTER_REIT') {
      const opPrice = Math.max(0.50, preco + (core.excDebtPerShare || 0));
      const baseOp = Math.max(0.50, core.affoFwdPerShare * core.multTarget);
      const ratioOp = opPrice / baseOp;
      const gMod = core.gSust != null ? core.gSust : 0.08;
      const gImpl3y = (1 + gMod) * Math.pow(ratioOp, 1 / 3) - 1;
      const affoYieldImpl = (core.affoFwdPerShare / opPrice) * 100;
      const spreadPb = Math.round((affoYieldImpl - juro10) * 100);
      const resumoCurto = `AFFO Yield ${affoYieldImpl.toFixed(1)}% (exige AFFO ${fmtSignPct(gImpl3y)}/ano)`;
      const fraseCompleta = `A US$ ${preco.toFixed(2)}, paga AFFO Yield implícito de ${affoYieldImpl.toFixed(2)}% (spread de ${spreadPb >= 0 ? '+' : ''}${spreadPb} pb vs US10Y ${juro10.toFixed(2)}%), exigindo AFFO/ação crescer ${fmtSignPct(gImpl3y)} a.a. por 3 anos contra ${fmtSignPct(gMod)} a.a. projetado.`;
      return {
        metrica: 'Cresc. AFFO 3a exigido',
        valorImplicito: gImpl3y,
        valorModelo: gMod,
        tom,
        resumoCurto,
        fraseCompleta
      };
    }

    // FRONTIER_OPTIONALITY
    if (core.isPreRev) {
      const cxMult = preco / Math.max(0.05, core.cashPerShare);
      const cxMod = core.valorJusto / Math.max(0.05, core.cashPerShare);
      const rwTxt = core.runwayQuarters >= 36 ? '>36' : core.runwayQuarters.toFixed(0);
      const rwDec = core.runwayQuarters >= 36 ? '>36' : core.runwayQuarters.toFixed(1);
      return {
        metrica: 'Múltiplo sobre caixa',
        valorImplicito: cxMult,
        valorModelo: cxMod,
        tom,
        resumoCurto: `Opção a ${cxMult.toFixed(1)}× caixa/ação (justo ${cxMod.toFixed(1)}× · runway ${rwTxt} tris)`,
        fraseCompleta: `A US$ ${preco.toFixed(2)}, negocia a ${cxMult.toFixed(1)}× o caixa bruto por ação (US$ ${core.cashPerShare.toFixed(2)}/ação, justo ${cxMod.toFixed(1)}×) — precificada como opção comercial pura com runway de ${rwDec} trimestres e score ${core.survivalScore}/100.`
      };
    }

    const eqPriceAtRatio = (ratio) => {
      const va = ratio * core.recFwd * core.evsAsset + core.cash;
      if (core.dFace <= 1e5) {
        return Math.max(va * 0.90, core.cash) / m.acoesM;
      }
      const T = 2.5, sigmaV = 0.50, rRate = core.rRate, sqrtT = Math.sqrt(T);
      const d1 = (Math.log(Math.max(1e6, va) / core.dFace) + (rRate + 0.5 * sigmaV * sigmaV) * T) / (sigmaV * sqrtT);
      const d2 = d1 - sigmaV * sqrtT;
      return Math.max(0.15 * m.acoesM, va * normCdf(d1) - core.dFace * Math.exp(-rRate * T) * normCdf(d2)) / m.acoesM;
    };

    let lo = 0.02, hi = 15.0;
    for (let it = 0; it < 32; it++) {
      const mid = 0.5 * (lo + hi);
      if (eqPriceAtRatio(mid) < preco) lo = mid;
      else hi = mid;
    }
    const recImplRatio = 0.5 * (lo + hi);
    const recImplBi = (recImplRatio * core.recFwd) / 1e9;
    const recModBi = core.recFwd / 1e9;
    return {
      metrica: 'Receita NTM implícita',
      valorImplicito: recImplRatio,
      valorModelo: 1.0,
      tom,
      resumoCurto: `Precifica receita de ${recImplRatio.toFixed(2)}× o consenso NTM`,
      fraseCompleta: `A US$ ${preco.toFixed(2)}, o modelo de opção de Merton indica que o mercado precifica receita NTM equivalente a US$ ${recImplBi.toFixed(1)} bi (${recImplRatio.toFixed(2)}× o consenso atual de US$ ${recModBi.toFixed(1)} bi), com score de sobrevivência ${core.survivalScore}/100.`
    };
  }

  // ---------- 5. Motor Universal (Avalia o Universo em 3 Passagens) ----------
  function evaluateUniverse(opts) {
    const layers = opts.layers || []; // [{ layerId, papeis: [...] }]
    const modelVersion = (opts && opts.modelVersion === 'v2') ? 'v2' : 'v3';
    const isV2 = modelVersion === 'v2';
    const juro10 = isNum(opts.juro10) ? opts.juro10 : 4.5;
    const cutoffDate = opts.cutoffDate || new Date(isNum(opts.hojeMs) ? opts.hojeMs : Date.now()).toISOString().slice(0, 10);
    const hojeMs = isNum(opts.hojeMs) ? opts.hojeMs : (opts.cutoffDate ? Date.parse(opts.cutoffDate + 'T16:00:00Z') : Date.now());
    const historyByTicker = opts.historyByTicker || {};
    const yieldByDate = opts.yieldByDate || {};
    const params = Object.assign({}, DEFAULT_PARAMS, opts.params || {}, { modelVersion });
    const isForesightB = Boolean(opts.isForesightB);
    const useEmpiricalBands = opts.useEmpiricalBands !== false; // default true; walk-forward pode passar q15/q85 por chamada

    // Passagem 1: Extrair métricas limpas, classificar espécie e agregar estatísticas por sublayer e por grupo-espécie
    const items = [];
    const subAgg = {};   // key: layerId::sub -> { evSalesPcts: [] }
    const peerAgg = {};  // key: layerId::species::grupo -> [histMults]
    const subRiskAgg = {}; // key: subKey::species -> dispersão e spreads dos pares sólidos (independente de preço)
    const spRiskAgg = {};  // key: species -> fallback de dispersão e spreads

    const pushRisk = (bucket, m, h) => {
      if (m.nAnalysts >= 8 && isNum(m.dispEps) && m.dispEps > 0) bucket.dispEps.push(m.dispEps);
      if (m.nAnalysts >= 8 && isNum(m.dispRec) && m.dispRec > 0) bucket.dispRec.push(m.dispRec);
      if (h.nLag >= 4) {
        if (isNum(h.moHistSpread) && h.moHistSpread > 0) bucket.moSpread.push(h.moHistSpread);
        if (isNum(h.multHistSpread) && h.multHistSpread > 0) bucket.multSpread.push(h.multHistSpread);
        if (isNum(h.evSalesSpread) && h.evSalesSpread > 0) bucket.evSalesSpread.push(h.evSalesSpread);
      }
    };
    const mkBucket = () => ({ dispEps: [], dispRec: [], moSpread: [], multSpread: [], evSalesSpread: [] });

    for (const grp of layers) {
      const layerId = normLayer(grp.layerId);
      for (const p0 of (grp.papeis || [])) {
        const p = Object.assign({ layer: layerId }, p0);
        const species = classifySpecies(p, layerId, modelVersion);
        const m = extractCleanMetrics(p, hojeMs, { isForesightB });
        const betaVal = params.beta[species] || params.beta.COMPOUNDER;
        const h = getHistoricalAnchors(p.tk, species, historyByTicker, cutoffDate, yieldByDate, betaVal);
        const evSalesPct = empiricalPct(h.evSalesRawAll, m.currentEvSales);

        const subKey = layerId + '::' + (p.sub || p.grupo || 'default');
        const peerKey = layerId + '::' + species + '::' + (p.grupo || 'default');
        const riskKey = subKey + '::' + species;
        if (!subAgg[subKey]) subAgg[subKey] = { evSalesPcts: [] };
        if (!peerAgg[peerKey]) peerAgg[peerKey] = { histMults: [], grupo: p.grupo };
        if (!subRiskAgg[riskKey]) subRiskAgg[riskKey] = mkBucket();
        if (!spRiskAgg[species]) spRiskAgg[species] = mkBucket();
        if (evSalesPct != null) subAgg[subKey].evSalesPcts.push(evSalesPct);
        if (h.multHist4 != null) peerAgg[peerKey].histMults.push(h.multHist4);
        pushRisk(subRiskAgg[riskKey], m, h);
        pushRisk(spRiskAgg[species], m, h);

        items.push({ p, layerId, species, m, h, evSalesPct, subKey, peerKey, riskKey });
      }
    }

    const summarizeRisk = (b) => b ? ({
      dispEpsMed: b.dispEps.length ? median(b.dispEps) : null,
      dispRecMed: b.dispRec.length ? median(b.dispRec) : null,
      moSpreadMed: b.moSpread.length ? median(b.moSpread) : null,
      multSpreadMed: b.multSpread.length ? median(b.multSpread) : null,
      evSalesSpreadMed: b.evSalesSpread.length ? median(b.evSalesSpread) : null
    }) : {};

    const subStatsMap = {};
    for (const k of Object.keys(subAgg)) {
      subStatsMap[k] = { evSalesPct: median(subAgg[k].evSalesPcts) };
    }
    const spRiskMap = {};
    for (const sp of Object.keys(spRiskAgg)) spRiskMap[sp] = summarizeRisk(spRiskAgg[sp]);
    const subRiskMap = {};
    for (const rk of Object.keys(subRiskAgg)) {
      const sp = rk.split('::')[2];
      const sr = summarizeRisk(subRiskAgg[rk]);
      const fb = spRiskMap[sp] || {};
      subRiskMap[rk] = {
        dispEpsMed: sr.dispEpsMed != null ? sr.dispEpsMed : fb.dispEpsMed,
        dispRecMed: sr.dispRecMed != null ? sr.dispRecMed : fb.dispRecMed,
        moSpreadMed: sr.moSpreadMed != null ? sr.moSpreadMed : fb.moSpreadMed,
        multSpreadMed: sr.multSpreadMed != null ? sr.multSpreadMed : fb.multSpreadMed,
        evSalesSpreadMed: sr.evSalesSpreadMed != null ? sr.evSalesSpreadMed : fb.evSalesSpreadMed
      };
    }
    const peerMultMap = {};
    for (const k of Object.keys(peerAgg)) {
      const hm = peerAgg[k].histMults;
      if (hm.length >= 3) {
        const gDef = PEER_MULT_COMPOUNDER[peerAgg[k].grupo] || 19.5;
        peerMultMap[k] = 0.50 * median(hm) + 0.50 * gDef;
      }
    }

    // Passagem 2: Calcular P50, sigma combinado, P15, P85 e vereditos preliminares
    const evaluated = [];
    for (const it of items) {
      const { p, layerId, species, m, h, evSalesPct, subKey, peerKey, riskKey } = it;
      const subStats = {
        evSalesPct: (subStatsMap[subKey] || {}).evSalesPct ?? null,
        peerMult4: peerMultMap[peerKey] ?? null,
        peerRisk: subRiskMap[riskKey] || spRiskMap[species] || null
      };

      if (m.preco == null) {
        evaluated.push({
          tk: p.tk, nome: p.nome, layer: layerId, sub: p.sub, grupo: p.grupo,
          species, status: 'SEM_PRECO', preco: null
        });
        continue;
      }

      let core = null;
      if (species === 'DATACENTER_REIT') core = evalReit(p, m, h, subStats, juro10, params);
      else if (species === 'FRONTIER_OPTIONALITY') core = evalFrontier(p, m, h, subStats, juro10, params);
      else if (species === 'HIGH_SBC_SOFTWARE') core = evalSoftware(p, m, h, subStats, juro10, params);
      else if (species === 'CYCLICAL') core = evalCyclical(p, m, h, subStats, juro10, params, isForesightB);
      else core = evalCompounder(p, m, h, subStats, juro10, params, isForesightB);

      if (!core || !isNum(core.valorJusto) || core.valorJusto <= 0) {
        evaluated.push({
          tk: p.tk, nome: p.nome, layer: layerId, sub: p.sub, grupo: p.grupo,
          species, status: 'DADO_INSUFICIENTE', preco: m.preco
        });
        continue;
      }

      const sE = core.sigmaE;
      const sM = core.sigmaM;
      const sComb = Math.sqrt(sE * sE + sM * sM + 2 * params.corrEM * sE * sM);

      const q15Map = (opts.q15Override && opts.q15Override[species]) != null ? opts.q15Override[species] : params.q15[species];
      const q85Map = (opts.q85Override && opts.q85Override[species]) != null ? opts.q85Override[species] : params.q85[species];

      const preco = m.preco;
      const valorJusto = core.valorJusto;
      const pvJusto = preco / valorJusto;
      const upsideValorJusto = valorJusto / preco - 1;

      // Cone probabilístico de preço esperado em 12 meses (Ornstein-Uhlenbeck + carry fundamental sem duplicar rev90)
      const lambda12 = (params.lambda12m && params.lambda12m[species]) || 0.32;
      let carryRate;
      if (species === 'DATACENTER_REIT') {
        const gRevReit = clamp(m.g_rev_cons != null ? m.g_rev_cons : m.g_rev_hist, -0.05, 0.25);
        carryRate = clamp(0.04 + 0.60 * gRevReit, 0.02, 0.12);
      } else {
        const gSust = core.gSust != null ? core.gSust : clamp(m.g_rev_cons != null ? m.g_rev_cons : m.g_rev_hist, -0.15, 0.35);
        carryRate = clamp(0.04 + 0.45 * clamp(gSust, -0.15, 0.35), -0.04, 0.18);
      }
      const logP50_12m = Math.log(preco) + lambda12 * Math.log(valorJusto / preco) + Math.log(Math.max(0.50, 1 + carryRate));
      const p50 = Math.max(0.10, Math.exp(logP50_12m));
      const p15 = Math.max(0.05, p50 * Math.exp(q15Map * sComb));
      const p85 = Math.max(p50 * 1.05, p50 * Math.exp(q85Map * sComb));

      const pv50 = preco / p50;
      const upsideP50 = p50 / preco - 1;
      const upsideP85 = p85 / preco - 1;
      const downsideP15 = preco / p15 - 1;
      const lossToP15 = 1 - p15 / preco;

      // Índice de Assimetria = potencial até P85 / risco até P15 (piso estrutural evita picos irreais >15x perto do P15)
      const structuralFloor = Math.max(0.12 * preco, 0.35 * Math.max(0, p50 - p15));
      const denom = Math.max(structuralFloor, preco - p15);
      const assimetriaCalc = (p85 - preco) / denom;

      // Zonas operacionais ancoradas em valorJusto e teto combinado
      const zonaCompra = valorJusto * (species === 'DATACENTER_REIT' ? 0.90 : 0.86);
      const tetoRealizar = Math.max(valorJusto * 1.22, p50 + 0.45 * (p85 - p50));

      // Travas Anti-Armadilha refinadas (limites setoriais e geração normalizada no ciclo)
      let trapMotivo = null;
      const netDebt = m.netDebtUSD || 0;
      const cycGera = (species === 'CYCLICAL' && core.fwdMetricVal && m.acoesM) ? core.fwdMetricVal * m.acoesM : 0;
      const expEarn = (m.hasConsensus && isNum(m.eps_ntm) && m.eps_ntm > 0 && m.acoesM > 0) ? m.eps_ntm * m.acoesM : 0;
      const geraOp = Math.max(0, m.ocf12USD || 0, (m.ebit12USD || 0) * 0.79, cycGera, expEarn);
      const fcfNetSbc = m.fcfExSbc12USD != null ? m.fcfExSbc12USD : m.fcl12USD;
      const maxLev = species === 'DATACENTER_REIT' ? 9.5 : (p.grupo === 'energia' ? 4.5 : (species === 'CYCLICAL' ? 3.0 : 2.2));

      if (!p.sem_caixa && species === 'DATACENTER_REIT') {
        if (m.ocf12USD > 0 && netDebt / m.ocf12USD > maxLev && m.g_rev_cons < 0.05) {
          trapMotivo = 'alavancagem REIT > 9,5× OCF';
        }
      } else if (!p.sem_caixa && netDebt > 0) {
        const ocfReal = m.ocf12USD;
        const dlGera = geraOp > 0 ? netDebt / geraOp : 99;
        const deepBurn = (m.fcl12USD != null && m.rec12USD > 0) ? (m.fcl12USD < -0.15 * m.rec12USD) : false;
        if (dlGera > maxLev && fcfNetSbc != null && fcfNetSbc < -0.02 * (m.rec12USD || 1)) {
          if (species !== 'CYCLICAL' || p.grupo === 'gpu' || deepBurn) {
            trapMotivo = `dívida ${dlGera.toFixed(1)}× geração + queima caixa`;
          }
        }
        // Cláusula A: Queima pesada de Capex financiada por dívida (ex: ORCL: DL > 1.5x OCF + queima FCF > 12% da receita)
        if (!trapMotivo && netDebt > 1.5 * Math.max(1, ocfReal || 0) && fcfNetSbc != null && m.rec12USD > 0 && fcfNetSbc < -0.12 * m.rec12USD) {
          const dlOcfStr = (ocfReal != null && ocfReal > 0) ? `${(netDebt / ocfReal).toFixed(1)}× OCF` : 'alta';
          trapMotivo = `dívida ${dlOcfStr} + queima FCF ${Math.round((fcfNetSbc / m.rec12USD) * 100)}% da rec.`;
        }
        // Cláusula B: Queima operacional direta com dívida líquida (ex: SMCI)
        if (!trapMotivo && ocfReal != null && m.rec12USD > 0 && ocfReal < -0.04 * m.rec12USD && m.fcl12USD != null && m.fcl12USD < -0.04 * m.rec12USD) {
          trapMotivo = 'queima operacional de caixa + dívida líquida';
        }
      }

      if (!trapMotivo && m.rev90 != null && m.rev90 < -0.10 && (m.g_eps_cons < -0.10 || (m.fcl12USD != null && m.fcl12USD < 0))) {
        trapMotivo = `revisão -${Math.abs(m.rev90 * 100).toFixed(0)}% com deterioração`;
      }
      if (!trapMotivo && fcfNetSbc != null && fcfNetSbc < 0 && m.g_rev_cons < 0.10 && m.sbcRatio > 0.20) {
        trapMotivo = 'queima crônica + diluição SBC > 20%';
      }
      if (!trapMotivo && core.survivalScore != null && core.survivalScore < 35) {
        trapMotivo = `score sobrevivência ${core.survivalScore}/100`;
      }

      // Bloqueio por alavancagem elevada sob juro alto (US10Y >= 4,50%) em não-REIT (ex: CEG/VST)
      const highRateLevBlock = Boolean(
        !p.sem_caixa &&
        species !== 'DATACENTER_REIT' &&
        juro10 >= 4.50 &&
        netDebt > 0 &&
        (
          (fcfNetSbc != null && fcfNetSbc <= 0 && netDebt > 3.0 * Math.max(1, m.ocf12USD || 0)) ||
          (fcfNetSbc != null && fcfNetSbc > 0 && netDebt > 5.0 * fcfNetSbc)
        )
      );

      // Veredito preliminar de Watchlist
      const subEvPct = subStats.evSalesPct != null ? subStats.evSalesPct : evSalesPct;
      const isPeakSublayer = Boolean(subEvPct != null && subEvPct >= params.peakPctThreshold);
      const reqAsym = isPeakSublayer ? params.asymmetryPeak : params.asymmetryBase;
      const reqPvMax = isPeakSublayer ? 0.82 : 0.88;

      let veredito = 'NEUTRA';
      let prelimBuyScore = 0;
      let levBlocked = isV2 ? false : Boolean(highRateLevBlock && !trapMotivo);

      if (trapMotivo) {
        veredito = 'ARMADILHA / EVITAR';
      } else if (species === 'FRONTIER_OPTIONALITY' && (p.modo === 'fora' || (m.rec_ntm || m.rec12USD || 0) < 80e6)) {
        veredito = 'ESPECULATIVA / OPÇÃO';
      } else if (pvJusto >= 1.28 || preco >= tetoRealizar || assimetriaCalc < 0.60) {
        veredito = 'ESTICADA';
      } else if (
        species !== 'FRONTIER_OPTIONALITY' &&
        (isV2 ? (m.rev90 == null || m.rev90 >= (isPeakSublayer ? 0.0 : -0.03)) : (m.rev90 != null && m.rev90 >= (isPeakSublayer ? 0.0 : -0.03))) &&
        pvJusto <= reqPvMax &&
        assimetriaCalc >= reqAsym
      ) {
        if (isV2) {
          if (highRateLevBlock) {
            levBlocked = true;
          } else {
            veredito = 'COMPRA ASSIMÉTRICA';
            prelimBuyScore = assimetriaCalc * (1 + 2 * Math.max(0, m.rev90 || 0)) * (1 / Math.max(0.5, pvJusto));
          }
        } else if (!levBlocked) {
          veredito = 'COMPRA ASSIMÉTRICA';
          prelimBuyScore = assimetriaCalc * (1 + 2 * Math.max(0, m.rev90)) * (1 / Math.max(0.5, pvJusto));
        }
      } else if (
        species === 'FRONTIER_OPTIONALITY' &&
        pvJusto <= 0.72 &&
        assimetriaCalc >= 1.90 &&
        (core.survivalScore || 0) >= 60 &&
        (isV2 || (!levBlocked && m.rev90 != null && m.rev90 >= 0))
      ) {
        veredito = 'COMPRA ASSIMÉTRICA';
        prelimBuyScore = assimetriaCalc * 0.85;
      }

      // Em V3, armadilha financeira invalida o ranking de desconto/assimetria (não exibe ~8x como oportunidade)
      const vjVetadoArmadilha = Boolean(!isV2 && trapMotivo);
      const assimetria = vjVetadoArmadilha ? null : assimetriaCalc;
      const assimetriaBruta = assimetriaCalc;

      const explainFinal = levBlocked
        ? `${core.explain} [alavancagem elevada p/ US10Y >= 4,5%: dívida > 5× FCF ou FCF negativo]`
        : core.explain;

      const hi52Dist = (isNum(p.hi52) && p.hi52 > 0) ? (preco / p.hi52 - 1) : null;
      const lo52Dist = (isNum(p.lo52) && p.lo52 > 0) ? (preco / p.lo52 - 1) : null;
      const implied = computeImpliedExpectation(species, p, m, core, preco, juro10, params);

      const nTri = h.nLag || 0;
      const nAn = m.nAnalysts || 0;
      const recEstFlag = Boolean(m.recEst);
      const herdouVol = Boolean(nTri < 4 || nAn < 8);
      // Série de 5 anos de margem operacional (100% invariante ao preço) para aviso "lucro de pico" e selo de base curta
      const rawHistTk = (historyByTicker && historyByTicker[p.tk]) || [];
      const cut5yIso = minusDaysIso(cutoffDate || '9999-12-31', 1835);
      const rows5yMo = rawHistTk.filter((o) => o && isNum(o.mo) && o.d >= cut5yIso && o.d <= (cutoffDate || '9999-12-31'));
      const curMo = isNum(m.opMargin) ? m.opMargin : null;
      const temMargem5a = rows5yMo.length >= 6 && curMo != null;
      let medMo5a = null, pctMo5a = null, deltaMo5a = null, lucroDePico = false;
      if (temMargem5a) {
        const mos = rows5yMo.map((o) => o.mo).concat([curMo]);
        medMo5a = median(mos);
        pctMo5a = Math.round((mos.filter((x) => x <= curMo).length / mos.length) * 100);
        deltaMo5a = curMo - medMo5a;
        lucroDePico = Boolean(
          pctMo5a >= params.peakMarginPct5yMin &&
          curMo >= params.peakMarginOpMin &&
          deltaMo5a >= params.peakMarginDelta5yMin
        );
      }
      const margem5a = {
        tem: temMargem5a,
        nPontos5a: rows5yMo.length,
        atual: curMo != null ? Number(curMo.toFixed(4)) : null,
        mediana5a: medMo5a != null ? Number(medMo5a.toFixed(4)) : null,
        percentil5a: pctMo5a,
        delta5a: deltaMo5a != null ? Number(deltaMo5a.toFixed(4)) : null,
        lucroDePico
      };

      const bhMotivos = [];
      if (nTri === 0) bhMotivos.push('0 trimestres no painel histórico');
      else if (nTri < 4) bhMotivos.push(`histórico curto no painel (${nTri} tris)`);
      if (!temMargem5a) bhMotivos.push('sem 5 anos de histórico de margem operacional');
      if (nAn < 8) bhMotivos.push(nAn > 0 ? `cobertura rasa (${nAn} analistas)` : 'sem cobertura estruturada de analistas');
      if (recEstFlag) bhMotivos.push('receita 12m estimada pelo consenso (sem série trimestral no Yahoo)');
      const bhNivel = nTri === 0 ? 'CURTA' : ((nTri < 4 || !temMargem5a || nAn < 6 || recEstFlag) ? 'PARCIAL' : 'COMPLETA');
      const bhRotulo = bhNivel === 'CURTA' ? 'Base curta' : (bhNivel === 'PARCIAL' ? 'Base parcial' : 'Base completa');
      const bhImpactos = [];
      if (nTri < 4) bhImpactos.push('O Valor Justo usa a referência do ramo no lugar do múltiplo histórico próprio.');
      if (!temMargem5a) bhImpactos.push('Sem série de 5 anos de margem operacional para testar alerta de lucro de pico.');
      if (herdouVol) bhImpactos.push('Para não subestimar risco nem inflar a Assimetria, o cone P15–P85 herda a volatilidade mediana dos pares.');
      if (recEstFlag) bhImpactos.push('Sem série trimestral completa, o valor justo fica mais sensível ao próximo balanço.');
      const baseHistorica = {
        nivel: bhNivel,
        rotulo: bhRotulo,
        nTrimestresPainel: nTri,
        nAnalistas: nAn,
        receitaEstimada: recEstFlag,
        herdouVolatilidade: herdouVol,
        semMargem5a: !temMargem5a,
        motivos: bhMotivos,
        impacto: bhImpactos.length ? bhImpactos.join(' ') : 'Série completa no painel histórico e cobertura ampla de analistas.'
      };

      evaluated.push({
        tk: p.tk,
        nome: p.nome,
        layer: layerId,
        sub: p.sub,
        grupo: p.grupo,
        species,
        modelVersion,
        status: 'OK',
        preco,
        valorJusto,
        pvJusto,
        upsideValorJusto,
        p15,
        p50,
        p85,
        zonaCompra,
        tetoRealizar,
        pv50,
        upsideP50,
        upsideP85,
        lossToP15,
        assimetria,
        assimetriaBruta,
        vjVetadoArmadilha,
        sigmaE: sE,
        sigmaM: sM,
        sigmaComb: sComb,
        rev90: m.rev90,
        evSalesPct,
        subEvPct,
        isPeakSublayer,
        trapMotivo,
        levBlocked,
        veredito,
        prelimBuyScore,
        survivalScore: core.survivalScore != null ? core.survivalScore : null,
        mult4pct: core.mult4pct || null,
        multTarget: core.multTarget || null,
        fwdMetricName: core.fwdMetricName,
        fwdMetricVal: core.fwdMetricVal,
        explain: explainFinal,
        implied,
        hi52Dist,
        lo52Dist,
        g_rev_cons: m.g_rev_cons,
        g_eps_cons: m.g_eps_cons,
        sbcRatio: m.sbcRatio,
        rpoRatio: m.rpoRatio,
        netDebtUSD: m.netDebtUSD,
        fcfExSbc12USD: m.fcfExSbc12USD,
        margem5a,
        baseHistorica
      });
    }

    // Passagem 3: Gate Anti-Manada (V2) vs Marcação informativa sem censura (V3)
    const byLayer = {};
    for (const ev of evaluated) {
      if (ev.status !== 'OK') continue;
      if (!byLayer[ev.layer]) byLayer[ev.layer] = [];
      byLayer[ev.layer].push(ev);
    }

    for (const lid of Object.keys(byLayer)) {
      const list = byLayer[lid];
      if (list.length < 6) continue;
      const maxBuys = Math.max(2, Math.ceil(params.maxBuySharePerLayer * list.length));
      const buys = list.filter((x) => x.veredito === 'COMPRA ASSIMÉTRICA')
        .sort((a, b) => b.prelimBuyScore - a.prelimBuyScore);
      if (buys.length > maxBuys) {
        for (let i = maxBuys; i < buys.length; i++) {
          if (isV2) {
            buys[i].veredito = 'NEUTRA';
            buys[i].herdCapped = true;
            buys[i].explain += ' [gate anti-manada: margem insuficiente frente aos top do layer]';
          } else {
            buys[i].layerConcentrado = true;
          }
        }
      }
    }

    return {
      modelVersion,
      juro10,
      cutoffDate,
      items: evaluated
    };
  }

  function structuralReviewFloor(ev) {
    if (!ev || !isNum(ev.valorJusto) || ev.valorJusto <= 0) return (ev && isNum(ev.p15)) ? ev.p15 : null;
    if (ev.modelVersion === 'v2') return isNum(ev.p15) ? Number(ev.p15.toFixed(2)) : null;
    const mult = (ev.species === 'CYCLICAL' || ev.species === 'FRONTIER_OPTIONALITY') ? 0.65 : 0.72;
    return Number((ev.valorJusto * mult).toFixed(2));
  }

  function buildPortaEst2Checklist(ev, tecInfo) {
    const tec = tecInfo || (ev && ev.tecnico) || {};
    const pt = tec.portaTec || null;
    const l1Ok = Boolean(pt ? pt.mm50 : (isNum(tec.vsSma50Pct) && tec.vsSma50Pct > 0));
    const l2Ok = Boolean(pt ? pt.mm200 : (isNum(tec.vsSma200Pct) && tec.vsSma200Pct > 0));
    const l3Ok = Boolean(
      pt
        ? pt.inclSemanal
        : (tec.temMm30w && isNum(tec.slopeSemanalPct) && tec.slopeSemanalPct >= -0.20 && isNum(tec.vsSma30wPct) && tec.vsSma30wPct > 0)
    );
    const rev90 = (ev && isNum(ev.rev90)) ? ev.rev90 : null;
    const l4Ok = Boolean(rev90 != null && rev90 >= 0);

    const fmtPct = (v, d) => `${v > 0 ? '+' : ''}${v.toFixed(d)}%`;
    const l1Val = isNum(tec.vsSma50Pct) ? fmtPct(tec.vsSma50Pct, 1) : 's/ MM50';
    const l2Val = isNum(tec.vsSma200Pct) ? fmtPct(tec.vsSma200Pct, 1) : 'Base curta (s/ MM200)';
    const l3Val = !tec.temMm30w
      ? 's/ MM30s'
      : (isNum(tec.slopeSemanalPct)
        ? (fmtPct(tec.slopeSemanalPct, 2) + (isNum(tec.vsSma30wPct) && tec.vsSma30wPct <= 0 ? ' (abx MM30s)' : ''))
        : '—');
    const l4Val = rev90 != null ? fmtPct(rev90 * 100, 1) : 'sem 90d (null)';

    const luzes = [
      { id: 'mm50', rotulo: '> MM50', ok: l1Ok, valor: l1Val },
      { id: 'mm200', rotulo: '> MM200', ok: l2Ok, valor: l2Val },
      { id: 'incl', rotulo: 'Inclinação Semanal', ok: l3Ok, valor: l3Val },
      { id: 'rev90', rotulo: 'ΔEPS 90d ≥ 0', ok: l4Ok, valor: l4Val },
    ];
    const faltam = luzes.filter(l => !l.ok).map(l => l.rotulo);
    return {
      luzes,
      acesas: luzes.length - faltam.length,
      total: 4,
      pronta: faltam.length === 0,
      faltam,
    };
  }

  function computeOperationalVerdict(ev, tecInfo, opts) {
    if (!ev || ev.status !== 'OK') return { vereditoOp: '—', familiaCor: 'neutro' };
    const opt = opts || {};
    const isV2 = opt.modelVersion === 'v2' || (!opt.modelVersion && ev.modelVersion === 'v2');
    if (isV2) {
      if (ev.veredito === 'ESPECULATIVA / OPÇÃO') return { vereditoOp: 'ESPECULATIVA / OPÇÃO', familiaCor: 'roxo' };
      if (ev.trapMotivo || ev.veredito === 'ARMADILHA / EVITAR') return { vereditoOp: 'ARMADILHA / EVITAR', familiaCor: 'vermelho' };
      if (opt.quarentenaCompra || ev.quarentenaCompra || ev.veredito === 'AGUARDAR (ALERTA SEC)') return { vereditoOp: 'AGUARDAR (ALERTA SEC)', familiaCor: 'ambar' };
      if (ev.veredito === 'ESTICADA') return { vereditoOp: 'ESTICADA', familiaCor: 'ambar' };
      if (ev.veredito === 'COMPRA ASSIMÉTRICA') return { vereditoOp: 'COMPRA ASSIMÉTRICA', familiaCor: 'verde' };
      return { vereditoOp: 'NEUTRA', familiaCor: 'neutro' };
    }

    const tec = tecInfo || ev.tecnico || {};
    const est = tec.estagio || null;
    if (ev.veredito === 'ESPECULATIVA / OPÇÃO') return { vereditoOp: 'OPÇÃO', familiaCor: 'roxo' };
    if (ev.trapMotivo || ev.veredito === 'ARMADILHA / EVITAR') return { vereditoOp: 'EVITAR', familiaCor: 'vermelho' };
    if (opt.quarentenaCompra || ev.quarentenaCompra || ev.veredito === 'AGUARDAR (ALERTA SEC)') return { vereditoOp: 'PAUSA SEC', familiaCor: 'azul' };
    if (ev.veredito === 'ESTICADA') return { vereditoOp: 'ESTICADA', familiaCor: 'ambar' };

    const rev90 = isNum(ev.rev90) ? ev.rev90 : null;
    const revOk = Boolean(rev90 != null && rev90 >= 0);
    const pv = isNum(ev.pvJusto) ? ev.pvJusto : 99.0;
    const vj = isNum(ev.valorJusto) ? ev.valorJusto : 0.0;
    const minC120 = isNum(tec.minClose120d) ? tec.minClose120d : ev.preco;
    const minPv120 = (vj > 0 && isNum(minC120) && minC120 > 0) ? (minC120 / vj) : pv;
    const teveDesconto120d = Boolean(pv <= DEFAULT_PARAMS.passRightEntryPvMax || minPv120 <= DEFAULT_PARAMS.passRightEntryPvMax);
    const asym = isNum(ev.assimetria) ? ev.assimetria : 0;
    // Exige MM200 válida para COMPRA · EST. 2, mas permite ativos de base curta sem MM200 (ex. SKHY) na ANTECÂMARA
    const hasMm200 = Boolean(isNum(tec.sma200) || (tec.sma200 === undefined && tec.nBarras === undefined));

    if (!ev.levBlocked && revOk && asym >= DEFAULT_PARAMS.asymmetryBase) {
      if (est === 'ESTAGIO_2' && hasMm200 && (ev.veredito === 'COMPRA ASSIMÉTRICA' || (teveDesconto120d && pv < DEFAULT_PARAMS.passRightDoorPvMax))) {
        return { vereditoOp: 'COMPRA · EST. 2', familiaCor: 'verde' };
      }
      if (ev.veredito === 'COMPRA ASSIMÉTRICA' || pv <= DEFAULT_PARAMS.passRightEntryPvMax) {
        return { vereditoOp: 'ANTECÂMARA', familiaCor: 'azul' };
      }
    }
    return { vereditoOp: 'NEUTRA', familiaCor: 'neutro' };
  }

  // ---------- 6. Veredito para Posição em Carteira ----------
  function evaluatePositionAction(ev, pos) {
    if (!ev || ev.status !== 'OK') return { acao: 'MANTER', motivo: 'Sem avaliação fundamental completa' };
    pos = pos || {};
    const isV2 = pos.modelVersion === 'v2' || (!pos.modelVersion && ev.modelVersion === 'v2');
    const peso = isNum(pos.peso) ? pos.peso : 0;
    const pesoAmarelo = isNum(pos.pesoAmarelo) ? pos.pesoAmarelo : 0.10;
    const pesoMax = isNum(pos.pesoMax) ? pos.pesoMax : 0.20;
    const pisoEst = isV2 ? ev.p15 : structuralReviewFloor(ev);
    if (pos.secAlertMotivo) {
      return {
        acao: 'REVISAR TESE',
        pisoRevisao: pisoEst,
        zonaCompra: ev.zonaCompra,
        valorJusto: ev.valorJusto,
        p50_12m: ev.p50,
        tetoRealizar: ev.tetoRealizar,
        motivo: pos.secAlertMotivo
      };
    }
    const revCollapse = ev.rev90 != null && ev.rev90 < -0.10;
    const hasDeterioration = isV2
      ? Boolean(
          ev.trapMotivo ||
          revCollapse ||
          (ev.rev90 != null && ev.rev90 < -0.02) ||
          pos.estagio === 'ESTAGIO_4' ||
          ev.pvJusto > 0.95
        )
      : Boolean(ev.rev90 != null && ev.rev90 < -0.02);

    if (ev.trapMotivo || revCollapse || (isNum(pisoEst) && ev.preco < pisoEst && hasDeterioration)) {
      return {
        acao: 'REVISAR TESE',
        pisoRevisao: pisoEst,
        zonaCompra: ev.zonaCompra,
        valorJusto: ev.valorJusto,
        p50_12m: ev.p50,
        tetoRealizar: ev.tetoRealizar,
        motivo: ev.trapMotivo || (revCollapse ? `revisão 90d de ${(ev.rev90 * 100).toFixed(1)}%` : (isV2 ? 'preço abaixo do P15 com sinal de deterioração' : `abaixo do piso estrutural (US$ ${pisoEst}) com deterioração`))
      };
    }

    if (ev.preco >= ev.tetoRealizar || peso > pesoMax) {
      return {
        acao: 'REALIZAR PARCIAL',
        pisoRevisao: pisoEst,
        zonaCompra: ev.zonaCompra,
        valorJusto: ev.valorJusto,
        p50_12m: ev.p50,
        tetoRealizar: ev.tetoRealizar,
        motivo: peso > pesoMax ? 'peso acima do limite de risco' : 'preço na zona de euforia (teto)'
      };
    }

    if (pos.travaRompida && peso >= pesoAmarelo) {
      return {
        acao: 'PROTEGER LUCRO (PARCIAL)',
        pisoRevisao: pisoEst,
        zonaCompra: ev.zonaCompra,
        valorJusto: ev.valorJusto,
        p50_12m: ev.p50,
        tetoRealizar: ev.tetoRealizar,
        motivo: `rompeu Trava Chandelier 3×ATR + MM50 com peso ${(peso * 100).toFixed(1).replace('.', ',')}% (acima de ${(pesoAmarelo * 100).toFixed(0)}%)`
      };
    }

    const minC120 = isNum(pos.minClose120d)
      ? pos.minClose120d
      : (ev.tecnico && isNum(ev.tecnico.minClose120d) ? ev.tecnico.minClose120d : ev.preco);
    const minPv120 = (isNum(ev.valorJusto) && ev.valorJusto > 0 && isNum(minC120) && minC120 > 0)
      ? (minC120 / ev.valorJusto)
      : ev.pvJusto;
    const teveDesconto120d = pos.teveDesconto120d != null
      ? Boolean(pos.teveDesconto120d)
      : Boolean(ev.pvJusto <= DEFAULT_PARAMS.passRightEntryPvMax || minPv120 <= DEFAULT_PARAMS.passRightEntryPvMax);
    const revOk = isNum(ev.rev90) && ev.rev90 >= 0;
    const asymVal = isNum(ev.assimetria) ? ev.assimetria : 0;
    const canBuyOrPass = isV2
      ? Boolean(
          ev.veredito === 'COMPRA ASSIMÉTRICA' ||
          (pos.estagio === 'ESTAGIO_2' && teveDesconto120d && ev.pvJusto < DEFAULT_PARAMS.passRightDoorPvMax && asymVal >= DEFAULT_PARAMS.asymmetryBase && revOk && !ev.trapMotivo && ev.veredito !== 'ESTICADA')
        )
      : Boolean(
          !ev.levBlocked &&
          !pos.quarentenaCompra &&
          !ev.trapMotivo &&
          ev.veredito !== 'ESTICADA' &&
          ev.veredito !== 'AGUARDAR (ALERTA SEC)' &&
          (
            ev.veredito === 'COMPRA ASSIMÉTRICA' ||
            (pos.estagio === 'ESTAGIO_2' && teveDesconto120d && ev.pvJusto < DEFAULT_PARAMS.passRightDoorPvMax && asymVal >= DEFAULT_PARAMS.asymmetryBase && revOk)
          )
        );

    if (canBuyOrPass && peso < pesoMax * 0.90) {
      if (pos.layerCor === 'a' || pos.layerCor === 'r') {
        const lPesoTxt = isNum(pos.layerPesoPct) ? pos.layerPesoPct.toFixed(1).replace('.', ',') + '%' : 'limite';
        const lAmTxt = isNum(pos.layerLimAmarelo) ? pos.layerLimAmarelo.toFixed(0) + '%' : 'amarelo';
        return {
          acao: 'MANTER · LAYER CHEIO',
          pisoRevisao: pisoEst,
          zonaCompra: ev.zonaCompra,
          valorJusto: ev.valorJusto,
          p50_12m: ev.p50,
          tetoRealizar: ev.tetoRealizar,
          motivo: `papel descontado (P/VJ ${ev.pvJusto.toFixed(2)}×), mas layer já em ${lPesoTxt} (amarelo ${lAmTxt})`
        };
      }
      if (pos.estagio === 'ESTAGIO_2' && revOk) {
        return {
          acao: 'ACUMULAR',
          pisoRevisao: pisoEst,
          zonaCompra: ev.zonaCompra,
          valorJusto: ev.valorJusto,
          p50_12m: ev.p50,
          tetoRealizar: ev.tetoRealizar,
          motivo: `piso confirmado em Estágio 2 (assimetria ${asymVal.toFixed(2)}×, P/VJ ${ev.pvJusto.toFixed(2)}×)`
        };
      }
      if (revOk) {
        const estTxt = pos.estagio ? pos.estagio.replace('ESTAGIO_', 'Est. ') : 'sem Est. 2';
        return {
          acao: 'AGUARDAR PISO',
          pisoRevisao: pisoEst,
          zonaCompra: ev.zonaCompra,
          valorJusto: ev.valorJusto,
          p50_12m: ev.p50,
          tetoRealizar: ev.tetoRealizar,
          motivo: `na Antecâmara (${estTxt}): descontado (P/VJ ${ev.pvJusto.toFixed(2)}×, assimetria ${asymVal.toFixed(2)}×), aguardando Estágio 2`
        };
      }
    }

    return {
      acao: 'MANTER',
      pisoRevisao: pisoEst,
      zonaCompra: ev.zonaCompra,
      valorJusto: ev.valorJusto,
      p50_12m: ev.p50,
      tetoRealizar: ev.tetoRealizar,
      motivo: 'assimetria equilibrada dentro da faixa justa'
    };
  }

  function computeQuadrantePoint(ev, posInfo, tecInfo, opts) {
    const opt = opts || {};
    const isV2 = opt.modelVersion === 'v2' || (!opt.modelVersion && ev && ev.modelVersion === 'v2');
    const tec = tecInfo || ev.tecnico || (posInfo && posInfo.tecnico) || {};
    const est = tec.estagio || null;
    const semEst = isNum(tec.semanasEstagio) ? Math.round(tec.semanasEstagio) : null;
    const rev90 = isNum(ev.rev90) ? ev.rev90 : null;
    const pv = isNum(ev.pvJusto) ? ev.pvJusto : 99.0;
    const vj = isNum(ev.valorJusto) ? ev.valorJusto : 0.0;
    const minC120 = isNum(tec.minClose120d) ? tec.minClose120d : ev.preco;
    const minPv120 = (vj > 0 && isNum(minC120) && minC120 > 0) ? (minC120 / vj) : pv;
    const teveDesconto120d = Boolean(pv <= DEFAULT_PARAMS.passRightEntryPvMax || minPv120 <= DEFAULT_PARAMS.passRightEntryPvMax);

    const m5 = ev.margem5a || {};
    const bh = ev.baseHistorica || {};
    const semMargem5a = Boolean(!m5.tem || bh.semMargem5a);

    if (isV2) {
      // V2 Clássico: Matriz espacial em 3 zonas superiores (Contrarian | Antecâmara | Nobre) × Assimetria
      const asymRawV2 = Number(((isNum(ev.assimetria) ? ev.assimetria : (isNum(ev.assimetriaBruta) ? ev.assimetriaBruta : 0))).toFixed(2));
      const asymV2 = clamp(asymRawV2, 0, 12.0);
      const hasTrapOrSecV2 = Boolean(ev.trapMotivo || ev.veredito === 'ARMADILHA / EVITAR' || ev.veredito === 'AGUARDAR (ALERTA SEC)');
      const revOkV2 = Boolean(rev90 != null && rev90 >= 0);

      const isNobreV2 = Boolean(
        !hasTrapOrSecV2 &&
        ev.veredito !== 'ESTICADA' &&
        asymV2 >= DEFAULT_PARAMS.asymmetryBase &&
        revOkV2 &&
        est === 'ESTAGIO_2' &&
        (ev.veredito === 'COMPRA ASSIMÉTRICA' || (teveDesconto120d && pv < DEFAULT_PARAMS.passRightDoorPvMax))
      );
      const isAntecamaraV2 = Boolean(
        !isNobreV2 &&
        !hasTrapOrSecV2 &&
        ev.veredito !== 'ESTICADA' &&
        asymV2 >= DEFAULT_PARAMS.asymmetryBase &&
        revOkV2 &&
        (ev.veredito === 'COMPRA ASSIMÉTRICA' || pv <= DEFAULT_PARAMS.passRightEntryPvMax)
      );

      let quadV2 = 'QUALIDADE_PRECIFICADA';
      if (Boolean(ev.trapMotivo) || ev.veredito === 'ARMADILHA / EVITAR' || asymV2 < 1.0 || (asymV2 < DEFAULT_PARAMS.asymmetryBase && rev90 != null && rev90 < 0)) quadV2 = 'CAUTELA_OU_ARMADILHA';
      else if (isNobreV2) quadV2 = 'NOBRE';
      else if (isAntecamaraV2) quadV2 = 'ANTECAMARA';
      else if (asymV2 >= DEFAULT_PARAMS.asymmetryBase) quadV2 = 'CONTRARIAN';

      let score = 0.0;
      if (quadV2 === 'NOBRE') {
        score = 56.0 + clamp((rev90 || 0) * 180.0, 0.0, 26.0) + clamp((1.0 - pv) * 40.0, 0.0, 14.0);
        score = clamp(score, 54.0, 96.0);
      } else if (quadV2 === 'ANTECAMARA') {
        const baseSt = est === 'ESTAGIO_1' ? 30.0 : (est === 'ESTAGIO_3' ? 22.0 : 8.0);
        score = baseSt + clamp((rev90 || 0) * 70.0, 0.0, 14.0);
        score = clamp(score, 4.0, 46.0);
      } else if (asymV2 >= DEFAULT_PARAMS.asymmetryBase) {
        if (quadV2 === 'CAUTELA_OU_ARMADILHA') {
          score = clamp(-55.0 + clamp((rev90 || 0) * 80.0, -35.0, 20.0), -95.0, -30.0);
        } else {
          score = clamp(-22.0 + clamp((rev90 || 0) * 120.0, -45.0, 16.0) - clamp((pv - 0.90) * 30.0, -6.0, 20.0), -88.0, -4.0);
        }
      } else {
        if (quadV2 === 'CAUTELA_OU_ARMADILHA') {
          score = clamp(-35.0 + clamp((rev90 || 0) * 150.0, -55.0, 25.0), -95.0, -5.0);
        } else {
          score = clamp(15.0 + clamp((rev90 || 0) * 200.0, 0.0, 75.0), 8.0, 92.0);
        }
      }
      score = Number(score.toFixed(1));
      const opV2 = computeOperationalVerdict(ev, tec, { quarentenaCompra: Boolean(ev.quarentenaCompra), modelVersion: 'v2' });

      return {
        tk: ev.tk,
        nome: ev.nome,
        layer: ev.layer,
        species: ev.species,
        modelVersion: 'v2',
        x: score,
        y: asymV2,
        yRaw: asymRawV2,
        descontoPct: Number(clamp((1.0 - pv) * 100.0, -80.0, 65.0).toFixed(1)),
        pvJusto: isNum(ev.pvJusto) ? Number(ev.pvJusto.toFixed(2)) : 0,
        rev90Pct: rev90 != null ? Number((rev90 * 100.0).toFixed(1)) : null,
        veredito: ev.veredito,
        vereditoOperacional: opV2.vereditoOp,
        familiaCor: opV2.familiaCor,
        vereditoPosicao: posInfo ? posInfo.vereditoPosicao : null,
        tenho: !!posInfo,
        tenhoPeso: posInfo && isNum(posInfo.peso) ? Number(posInfo.peso.toFixed(1)) : null,
        trapMotivo: ev.trapMotivo || null,
        vetoArmadilha: false,
        estagio: est,
        semanasEstagio: semEst,
        minPv120d: Number(minPv120.toFixed(2)),
        teveDesconto120d,
        lucroDePico: Boolean(m5.lucroDePico),
        margemOpPct: m5.atual != null ? Number((m5.atual * 100.0).toFixed(1)) : null,
        margemMed5aPct: m5.mediana5a != null ? Number((m5.mediana5a * 100.0).toFixed(1)) : null,
        semMargem5a,
        baseHistNivel: bh.nivel || 'COMPLETA',
        baseHistRotulo: bh.rotulo || 'Base completa',
        quad: quadV2
      };
    }

    // V3 Calibrado (pós-Fable 5.2):
    //   X = Desconto vs. VJ (%) para ativos sem armadilha; faixa lateral "Veto / Armadilha" (x = -92) para EVITAR
    //   Y = min(Preço/MM50 - 1, Preço/MM200 - 1) em % (com fallback documentado se sem MM200)
    //   Cor/forma 100% atreladas a vereditoOperacional
    const opV = computeOperationalVerdict(ev, tec, { quarentenaCompra: Boolean(ev.quarentenaCompra), modelVersion: 'v3' });
    const vOp = opV.vereditoOp;
    const isVeto = Boolean(vOp === 'EVITAR');
    const asymRaw = isVeto || !isNum(ev.assimetria) ? null : Number(ev.assimetria.toFixed(2));
    const revOk = Boolean(rev90 != null && rev90 >= 0);

    const rawDesc = Number(((1.0 - pv) * 100.0).toFixed(1));
    const xCont = isVeto ? -92.0 : Number(clamp(rawDesc, -80.0, 65.0).toFixed(1));
    const xClamped = Boolean(!isVeto && (rawDesc < -80.0 || rawDesc > 65.0));

    const vs50 = isNum(tec.vsSma50Pct) ? tec.vsSma50Pct : null;
    const vs200 = isNum(tec.vsSma200Pct) ? tec.vsSma200Pct : null;
    let rawMargemY = 0.0;
    let yFallback = null;
    if (vs50 != null && vs200 != null) {
      rawMargemY = Math.min(vs50, vs200);
    } else if (vs50 != null) {
      rawMargemY = vs50;
      yFallback = 'MM50 (base curta s/ MM200)';
    } else {
      rawMargemY = 0.0;
      yFallback = 'IPO recente (s/ MM50 e MM200)';
    }
    const yCont = Number(clamp(rawMargemY, -55.0, 45.0).toFixed(2));

    let quad = 'QUALIDADE_PRECIFICADA';
    if (vOp === 'COMPRA · EST. 2') quad = 'NOBRE';
    else if (vOp === 'ANTECÂMARA') quad = 'ANTECAMARA';
    else if (isVeto) quad = 'CAUTELA_OU_ARMADILHA';
    else if (vOp === 'ESTICADA') quad = 'ESTICADA';
    else if (pv <= 1.0 && !revOk) quad = 'CONTRARIAN';

    let markerTipo = 'NEUTRA_VAZADO';
    if (vOp === 'COMPRA · EST. 2') markerTipo = 'COMPRA_EST2_VERDE';
    else if (vOp === 'ANTECÂMARA' && est === 'ESTAGIO_4') markerTipo = 'ANTECAMARA_QUEDA_AMBAR';
    else if (vOp === 'ANTECÂMARA') markerTipo = 'ANTECAMARA_BASE_AZUL';
    else if (vOp === 'PAUSA SEC') markerTipo = 'PAUSA_SEC_AZUL';
    else if (isVeto) markerTipo = 'VETO_X';

    return {
      tk: ev.tk,
      nome: ev.nome,
      layer: ev.layer,
      species: ev.species,
      modelVersion: 'v3',
      x: xCont,
      y: yCont,
      yRaw: asymRaw,
      margemPiorMediaPct: Number(rawMargemY.toFixed(2)),
      vsSma50Pct: vs50,
      vsSma200Pct: vs200,
      yFallback,
      descontoPct: isVeto ? null : xCont,
      descontoBrutoPct: isVeto ? null : rawDesc,
      xClamped,
      vetoArmadilha: isVeto,
      markerTipo,
      pvJusto: isNum(ev.pvJusto) ? Number(ev.pvJusto.toFixed(2)) : 0,
      rev90Pct: rev90 != null ? Number((rev90 * 100.0).toFixed(1)) : null,
      veredito: ev.veredito,
      vereditoOperacional: vOp,
      familiaCor: opV.familiaCor,
      vereditoPosicao: posInfo ? posInfo.vereditoPosicao : null,
      tenho: !!posInfo,
      tenhoPeso: posInfo && isNum(posInfo.peso) ? Number(posInfo.peso.toFixed(1)) : null,
      trapMotivo: ev.trapMotivo || null,
      estagio: est,
      semanasEstagio: semEst,
      minPv120d: Number(minPv120.toFixed(2)),
      teveDesconto120d,
      lucroDePico: Boolean(m5.lucroDePico),
      margemOpPct: m5.atual != null ? Number((m5.atual * 100.0).toFixed(1)) : null,
      margemMed5aPct: m5.mediana5a != null ? Number((m5.mediana5a * 100.0).toFixed(1)) : null,
      semMargem5a,
      baseHistNivel: bh.nivel || 'COMPLETA',
      baseHistRotulo: bh.rotulo || 'Base completa',
      quad
    };
  }

  const CarbonEngine = {
    DEFAULT_PARAMS,
    classifySpecies,
    extractCleanMetrics,
    evaluateUniverse,
    structuralReviewFloor,
    buildPortaEst2Checklist,
    computeOperationalVerdict,
    evaluatePositionAction,
    computeQuadrantePoint,
    normLayer,
    normCdf,
    median,
    quantile
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CarbonEngine;
  }
  root.CarbonEngine = CarbonEngine;
})(typeof globalThis !== 'undefined' ? globalThis : this);
