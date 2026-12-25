// ============================================================================
// motor_multicriterio.js · Motor Fundamentalista Multi-Critério Taylor-Made
// Laboratório Isolado — Puro, determinístico, zero dependências, 0% preço na régua.
//
// Requisitos implementados:
//   1. 33+ Indicadores Fundamentalistas Multi-Critério (5 pilares puros invariantes
//      ao preço + 1 pilar de Valuation vs Preço + Dimensionamento de Risco por Vol 60d).
//   2. Portão Eliminatório de Solvência + 6 Red Flags objetivos da SEC
//      (respeitando estrutura contábil própria de REITs via AFFO/EBITDA/Juros e de
//      Gestoras/Seguradoras via ROE/Lucro recorrente — ZERO "Sem régua"!).
//   3. Régua Estática Trimestral [Valor Piso · Valor Justo · Valor Teto]:
//      - Estritamente 0% dependente da cotação diária (invariância = 0.0e+00).
//      - Trava de estabilidade trimestral (~90 dias) ancorada em (anchor_quarter, anchor_us10y),
//        destravando antecipadamente APENAS nos 2 gatilhos extraordinários aprovados:
//          (1) Novo filing material na SEC (10-Q, 10-K, 20-F, NT 10-Q/K ou 8-K material)
//          (2) Choque no juro longo |ΔUS10Y| >= 0.50 p.p.
//   4. 7 Arquétipos Econômicos + Simetria Obrigatória de Ciclo por Sublayer
//      (anti-SKHY vs MU, sem esmagar Rampa Secular MRVL/CRDO/BE/ANET, e penalizando
//      honestamente o hiper-Capex sobre FCF pós-SBC em META/ORCL).
// ============================================================================
(function (root) {
'use strict';

const PARAMS = Object.freeze({
  US10Y_NEUTRO: 4.0,
  CHOQUE_US10Y_DESTRAVA_PP: 0.50,
  TRAVA_TRIMESTRAL_DIAS: 90,
  G_TERMINAL: 0.030,
  TAX_CORP: 0.21,
  N_TRIS_CICLO_COMPLETO: 14,
  HAIRCUT_BASE_CURTA: 0.06,
});

const MATERIAL_SEC_FORMS = new Set([
  '10-Q', '10-K', '10-Q/A', '10-K/A', '20-F', '20-F/A', '40-F', 'NT 10-Q', 'NT 10-K',
]);
const MATERIAL_8K_ITEMS = ['1.01', '1.02', '1.03', '2.01', '2.02', '2.03', '2.04', '2.06', '3.01', '4.01', '4.02', '5.02'];

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function round(v, d) {
  if (!isNum(v)) return null;
  const f = Math.pow(10, d == null ? 2 : d);
  return Math.round(v * f) / f;
}

function median(arr) {
  const s = (arr || []).filter(isNum).slice().sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

function rampa(x, x0, x1) {
  if (!isNum(x)) return null;
  if (x1 === x0) return x >= x1 ? 1 : 0;
  return clamp((x - x0) / (x1 - x0), 0, 1);
}

function daysBetween(isoA, isoB) {
  const a = Date.parse(String(isoA || '').slice(0, 10) + 'T00:00:00Z');
  const b = Date.parse(String(isoB || '').slice(0, 10) + 'T00:00:00Z');
  if (!isNum(a) || !isNum(b)) return 0;
  return Math.round((b - a) / 86400000);
}

// ------------------------------------------------------------------ 1. Roteador dos 7 Arquétipos Econômicos
function classificarArquetipo(item, ubRaw) {
  const tk = item.tk;
  const layer = item.layer;
  const sub = String(item.sub || '');
  const grupo = String(item.grupo || (ubRaw && ubRaw.grupo) || '');
  const modo = String(item.modo || (ubRaw && ubRaw.modo) || '');
  const semCaixa = Boolean(item.sem_caixa || (ubRaw && ubRaw.sem_caixa));
  const bf = item.balanco_e_fluxos_usd || {};
  const rent = (item.indicadores_33 || {}).rentabilidade || {};
  const cresc = (item.indicadores_33 || {}).crescimento || {};

  // 1. Pré-Receita / Opção Pura (ex: OKLO, SMR)
  if (modo === 'fora' || ((!isNum(bf.receita_ttm) || bf.receita_ttm < 100e6) && (!isNum(bf.ebit_ttm) || bf.ebit_ttm <= 0))) {
    return 'PRE_RECEITA_OPCAO';
  }

  // 2. REITs de Datacenter (ex: DLR, EQIX, IRM)
  if (grupo === 'imovel' || modo === 'caixa') {
    return 'REIT_DATACENTER';
  }

  // 3. Gestoras Alternativas & Seguradoras (ex: BX, APO, ARES, OWL, KKR, BAM, CRBG)
  if (semCaixa || grupo === 'gestor' || grupo === 'seguro') {
    return 'GESTORA_SEGURADORA';
  }

  // 4. Software B2B / SaaS / Dados / IA Plataforma de Software (ex: NOW, SNOW, MDB, DDOG, GTLB, ESTC, DT, PLTR, AI, P)
  if ((layer === 'software' && tk !== 'IBM') || tk === 'P') {
    return 'SOFTWARE_SAAS';
  }

  // 5. Cíclica de Reversão (Memória DRAM/HBM, Storage NAND/HDD, WFE/Teste Semi, Foundry/OSAT comoditizado, Óptica, Servidores, Urânio)
  const memIpSet = new Set(['SNPS', 'RMBS', 'ENTG']);
  const semiMoatFranchise = new Set(['TSM', 'ASML', 'KLAC']);
  if (layer === 'memory' && !memIpSet.has(tk)) return 'CICLICA_REVERSAO';
  if (layer === 'storage' && (grupo === 'ciclo' || modo === 'pico')) return 'CICLICA_REVERSAO';
  if (layer === 'networking' && grupo === 'optica') return 'CICLICA_REVERSAO';
  if (layer === 'compute' && (grupo === 'servidores' || ((grupo === 'fab' || tk === 'INTC') && !semiMoatFranchise.has(tk)))) {
    return 'CICLICA_REVERSAO';
  }
  if (tk === 'CCJ') return 'CICLICA_REVERSAO';

  // Nuvens de GPU Alavancadas (CRWV, IREN, NBIS, APLD) -> Rampa Intensiva de Capital / Neocloud (tratada com depreciação de GPU 5a)
  if (grupo === 'gpu') {
    return 'RAMPA_SECULAR_ESCALA';
  }

  // 6. Rampa Secular de Escala vs 7. Compounder / Plataforma (com peso contínuo de transição anti-degrau!)
  const blend = calcularPesoTransicaoPlataforma(item);
  return blend.wPlatform >= 0.50 ? 'COMPOUNDER_PLATAFORMA' : 'RAMPA_SECULAR_ESCALA';
}

function calcularPesoTransicaoPlataforma(item) {
  const bf = item.balanco_e_fluxos_usd || {};
  const rent = (item.indicadores_33 || {}).rentabilidade || {};
  const cresc = (item.indicadores_33 || {}).crescimento || {};
  const grupo = String(item.grupo || '');

  const gYoy = isNum(cresc.cresc_receita_yoy) ? cresc.cresc_receita_yoy : 0;
  const gNtm = isNum(cresc.cresc_receita_consenso_ntm) ? cresc.cresc_receita_consenso_ntm : gYoy;
  const gMax = Math.max(gNtm, 0.35 * gYoy + 0.65 * gNtm);
  const amortRatio = (isNum(bf.amort_intangiveis_ttm) && isNum(bf.receita_ttm) && bf.receita_ttm > 0)
    ? (bf.amort_intangiveis_ttm / bf.receita_ttm)
    : 0;
  const qHist = (item.historico_trimestral || []).filter((q) => isNum(q.mo));
  const moHistMed = median(qHist.slice(0, Math.max(1, qHist.length - 3)).map((q) => q.mo));
  const moCurr = isNum(rent.margem_operacional) ? rent.margem_operacional : 0.15;

  const isInfraRampGroup = (
    grupo === 'lab' ||
    grupo === 'energia' ||
    grupo === 'cabos' ||
    grupo === 'switch' ||
    grupo === 'projeto'
  ) ? 1.0 : 0.0;

  const sGrowth = rampa(gMax, 0.18, 0.30);
  const sAmort = rampa(amortRatio, 0.020, 0.048);
  const sExpand = (isNum(moCurr) && isNum(moHistMed) && moHistMed < 0.26)
    ? rampa(moCurr - moHistMed, 0.030, 0.080) * rampa(moHistMed, 0.26, 0.16)
    : 0.0;
  const rampSignal = Math.max(isInfraRampGroup, sGrowth, sAmort, sExpand);

  // Maturidade de escala em banda logarítmica ampla (US$ 25 bi .. US$ 140 bi): 100% monotônica em receita, margem e crescimento!
  const recPos = Math.max(1e6, bf.receita_ttm || 1e6);
  const bigScaleFactor = rampa(Math.log(recPos), Math.log(25e9), Math.log(140e9));
  const wRampa = clamp(rampSignal * (1 - bigScaleFactor), 0, 1);
  return { wPlatform: 1 - wRampa, wRampa };
}

function subBucketCiclico(item) {
  const layer = item.layer;
  const grupo = String(item.grupo || '');
  if (layer === 'memory' && grupo === 'fab') return 'MEM_DRAM_HBM';
  if (layer === 'storage') return 'STORAGE_FLASH_HDD';
  if (layer === 'networking') return 'OPTICAL_NET';
  if (grupo === 'servidores') return 'SERVERS_EMS';
  if (item.tk === 'CCJ') return 'COMMODITY_ENERGIA';
  if (grupo === 'teste' || item.tk === 'AMAT' || item.tk === 'LRCX') return 'SEMI_EQUIP_TEST';
  return 'FOUNDRY_OSAT';
}

// ------------------------------------------------------------------ 2. Estatísticas Simétricas de Pares de Ciclo (100% sem preço!)
const PEER_CYCLE_FALLBACKS = Object.freeze({
  MEM_DRAM_HBM: { gmCiclo: 0.42, omCiclo: 0.23, multCiclo4: 13.5 },
  STORAGE_FLASH_HDD: { gmCiclo: 0.35, omCiclo: 0.16, multCiclo4: 12.5 },
  SEMI_EQUIP_TEST: { gmCiclo: 0.48, omCiclo: 0.24, multCiclo4: 16.5 },
  FOUNDRY_OSAT: { gmCiclo: 0.24, omCiclo: 0.13, multCiclo4: 13.5 },
  OPTICAL_NET: { gmCiclo: 0.36, omCiclo: 0.14, multCiclo4: 15.0 },
  SERVERS_EMS: { gmCiclo: 0.15, omCiclo: 0.065, multCiclo4: 11.5 },
  COMMODITY_ENERGIA: { gmCiclo: 0.32, omCiclo: 0.17, multCiclo4: 15.5 },
});

function calcularEstatisticasParesCiclo(porTicker, ubMap, P) {
  const buckets = {};
  for (const tk of Object.keys(porTicker)) {
    const it = porTicker[tk];
    const arq = classificarArquetipo(it, ubMap[tk]);
    if (arq !== 'CICLICA_REVERSAO') continue;
    const b = subBucketCiclico(it);
    buckets[b] = buckets[b] || { gms: [], oms: [], nFull: 0 };
    const qs = (it.historico_trimestral || []).filter((q) => isNum(q.mo) || isNum(q.mb));
    if (qs.length >= P.N_TRIS_CICLO_COMPLETO) {
      const mbs = qs.map((q) => q.mb).filter((v) => isNum(v) && v > -0.4 && v < 0.92);
      const mos = qs.map((q) => q.mo).filter((v) => isNum(v) && v > -0.5 && v < 0.85);
      if (mbs.length >= 10) buckets[b].gms.push(median(mbs));
      if (mos.length >= 10) buckets[b].oms.push(median(mos));
      buckets[b].nFull++;
    }
  }
  const out = {};
  for (const b of Object.keys(PEER_CYCLE_FALLBACKS)) {
    const fb = PEER_CYCLE_FALLBACKS[b];
    const rec = buckets[b] || { gms: [], oms: [], nFull: 0 };
    const gmMed = rec.gms.length ? clamp(0.6 * median(rec.gms) + 0.4 * fb.gmCiclo, 0.12, 0.58) : fb.gmCiclo;
    const omMed = rec.oms.length ? clamp(0.6 * median(rec.oms) + 0.4 * fb.omCiclo, 0.05, 0.32) : fb.omCiclo;
    out[b] = { gmCiclo: gmMed, omCiclo: omMed, multCiclo4: fb.multCiclo4, nParesCicloCompleto: rec.nFull };
  }
  return out;
}

// ------------------------------------------------------------------ 3. Portão Eliminatório de Solvência + 6 Red Flags SEC (0% Preço!)
const ORIGINAL_PERIODIC_Q_OR_K_FORMS = new Set(['10-Q', '10-K', '20-F', '40-F']);
const ORIGINAL_PERIODIC_ANNUAL_FORMS = new Set(['10-K', '20-F', '40-F']);

function detectar6RedFlagsSec(item, fatosTk, revisaoTk, arq, evalDateIso, eventos502Map, syncTk) {
  const bf = item.balanco_e_fluxos_usd || {};
  const endiv = (item.indicadores_33 || {}).endividamento_solvencia || {};
  const redFlags = [];
  const evalCut = String(evalDateIso || '2026-12-23').slice(0, 10);
  // Causalidade Point-in-Time estrita: revisão manual só produz efeito quando `revisada_em <= evalCut`
  const revEmIso = (revisaoTk && revisaoTk.revisada_em) ? String(revisaoTk.revisada_em).slice(0, 10) : '';
  const revAtiva = Boolean(revisaoTk && (!revEmIso || revEmIso <= evalCut));
  const corteRevisado = (revAtiva && revisaoTk.cobre_fatos_ate) ? String(revisaoTk.cobre_fatos_ate).slice(0, 10) : '';
  const forcaQuarentenaRev = Boolean(revAtiva && revisaoTk.quarentena_compra === true);
  const ev502ById = eventos502Map || {};

  // Filtra estritamente fatos <= evalDateIso (zero look-ahead em replay histórico!)
  const fatosValidos = (fatosTk || []).filter((f) => {
    if (!f) return false;
    const dt = String(f.data || '').slice(0, 10);
    return !dt || dt <= evalCut;
  });

  // Coleta entregas periódicas ORIGINAIS (10-Q / 10-K / 20-F / 40-F, excluindo emendas /A de períodos antigos) <= evalDateIso
  const periodicFilings = [];
  for (const f of fatosValidos) {
    const fm = String(f.form || '').trim().toUpperCase();
    const dt = String(f.data || '').slice(0, 10);
    const repDt = f.reportDate ? String(f.reportDate).slice(0, 10) : null;
    if (dt && dt <= evalCut && ORIGINAL_PERIODIC_Q_OR_K_FORMS.has(fm)) {
      periodicFilings.push({ form: fm, dt, reportDate: repDt });
    }
  }
  if (syncTk) {
    const f1Form = String(syncTk.ult_fin_form || '').trim().toUpperCase();
    const f1Dt = String(syncTk.ult_fin_filed || '').slice(0, 10);
    const f1Rep = syncTk.ult_fin_reportDate ? String(syncTk.ult_fin_reportDate).slice(0, 10) : null;
    if (f1Dt && f1Dt <= evalCut && ORIGINAL_PERIODIC_Q_OR_K_FORMS.has(f1Form)) {
      periodicFilings.push({ form: f1Form, dt: f1Dt, reportDate: f1Rep });
    }
    const f2Form = String(syncTk.ult_ev_form || '').trim().toUpperCase();
    const f2Dt = String(syncTk.ult_ev_filed || '').slice(0, 10);
    const f2Rep = (f2Form === f1Form && f2Dt === f1Dt) ? f1Rep : null;
    if (f2Dt && f2Dt <= evalCut && ORIGINAL_PERIODIC_Q_OR_K_FORMS.has(f2Form)) {
      periodicFilings.push({ form: f2Form, dt: f2Dt, reportDate: f2Rep });
    }
  }

  const datas502NaoRotina45d = [];
  const episodiosSaida502 = [];
  const episodiosNotaInfo502 = [];

  function analisarTexto502Fallback(txtLower) {
    const cleanRole = txtLower.replace(
      /\b(?:deputy|assistant|associate|divisional|regional|vice\s+president\s+and\s+deputy)\s+(?:chief\s+financial\s+officer|cfo|chief\s+executive\s+officer|ceo)\b/gi,
      ' [sub_exec] '
    );
    const hasExit = /\b(resign\w*|terminat\w*|step\w*\s+down|would\s+step\s+down|ceas\w+\s+to\s+serve|ceas\w+\s+serving|no\s+longer\s+serve|reliev\w+|separat\w+|depart\w*|dismiss\w*)\b/i.test(txtLower);
    const hasExecOrAcc = /\b(chief\s+executive|ceo|chief\s+financial|principal\s+financial|cfo|chief\s+accounting|principal\s+accounting|cao|auditor)\b/i.test(txtLower);
    if (!hasExit || !hasExecOrAcc) return { nivel: 0, cargo: null };
    let cargo = 'CAO_DEPUTY_CFO';
    let titularCritico = false;
    if (/\b(chief\s+executive|\bceo\b)\b/i.test(cleanRole)) { cargo = 'CEO'; titularCritico = true; }
    else if (/\b(chief\s+financial|principal\s+financial|\bcfo\b)\b/i.test(cleanRole)) { cargo = 'CFO'; titularCritico = true; }
    else if (/\b(independent\s+registered\s+public\s+accounting|\bauditor\b)\b/i.test(cleanRole)) { cargo = 'AUDITOR'; titularCritico = true; }

    const semDesacordo = /\b(not\s+(?:the\s+)?result\s+of\s+any\s+disagreement|did\s+not\s+result\s+from\s+any\s+disagreement|not\s+due\s+to\s+any\s+disagreement|no\s+disagreement|sem\s+desacordo)\b/i.test(txtLower);
    const transConsultiva = /\b(advisory\s+role|non-executive\s+advisor|assist\s+with\s+the\s+transition|transitional\s+role|transi[cç][aã]o\s+ordenada|aviso\s+pr[eé]vio)\b/i.test(txtLower);
    const scrub = txtLower.replace(
      /\b(without\s+cause|other\s+than\s+for\s+cause|not\s+for\s+cause|duly\s+caused|not\s+(?:the\s+)?result\s+of\s+any\s+disagreement|did\s+not\s+result\s+from\s+any\s+disagreement|not\s+due\s+to\s+any\s+disagreement|no\s+disagreement)\b/gi,
      ' '
    );
    const sinalComp = /\b(disagreement|for\s+cause|with\s+cause|lack\s+of\s+candor|special\s+committee|internal\s+investigation|audit\s+committee\s+investigation|accounting\s+irregularit|material\s+weakness|icfr|misconduct)\b/i.test(scrub);
    const hasLongNotice = /\b(transition\s+date|next\s+month|aviso\s+pr[eé]vio\s+de\s+(?:[1-9]\d|[789])\s*d)\b/i.test(txtLower);
    const abruptaLt7d = /\bimmediat/i.test(txtLower) || !hasLongNotice;

    if (titularCritico && (sinalComp || (abruptaLt7d && !transConsultiva && !semDesacordo))) {
      return { nivel: 1, cargo };
    }
    return { nivel: 2, cargo };
  }

  for (const f of fatosValidos) {
    const dt = String(f.data || '').slice(0, 10);
    const form = String(f.form || '').trim().toUpperCase();
    const imp = String(f.impacto || '');
    const blob = `${f.form || ''} ${f.titulo || ''} ${f.resumo || ''}`.toLowerCase();
    const cobertoPorRevisao = Boolean(corteRevisado && dt && dt <= corteRevisado && !forcaQuarentenaRev);

    // RF1: Fraqueza material de controles internos / retirada de parecer de auditor
    if (/material weakness|controles internos|fraqueza material|4\.01|parecer.*retirad|auditor.*resign/i.test(blob)) {
      redFlags.push({
        codigo: 'RF1_CONTROLES_AUDITOR',
        severidade: cobertoPorRevisao ? 'MONITORADO_TETO_EXPOSICAO' : 'QUARENTENA',
        data: dt,
        revisado: cobertoPorRevisao,
        descricao: `Fraqueza material de controles / auditoria (${dt})`,
      });
    }

    // RF2: Investigação DOJ / SEC / Exportação
    if (/doj|subpoena|intima[cç][aã]o|investiga[cç][aã]o.*(?:sec|doj|board|export)|export.*violat/i.test(blob)) {
      redFlags.push({
        codigo: 'RF2_INVESTIGACAO_REGULATORIA',
        severidade: cobertoPorRevisao ? 'MONITORADO_TETO_EXPOSICAO' : 'QUARENTENA',
        data: dt,
        revisado: cobertoPorRevisao,
        descricao: `Investigação regulatória / governança (${dt})`,
      });
    }

    // RF3: Atraso (NT 10-Q / NT 10-K — sanado quando o 10-Q / 10-K subsequente já foi entregue!) ou Reapresentação (Item 4.02)
    const isNt10Q = form === 'NT 10-Q';
    const isNt10K = form === 'NT 10-K';
    const isRestatement402 = /4\.02|restatement|reapresenta[cç][aã]o|non-reliance/i.test(blob);
    if (isNt10Q || isNt10K || isRestatement402) {
      let ntAtrasoSanado = false;
      if ((isNt10Q || isNt10K) && !isRestatement402 && dt) {
        ntAtrasoSanado = periodicFilings.some((pf) => {
          if (pf.dt <= dt) return false;
          const formOk = isNt10K ? ORIGINAL_PERIODIC_ANNUAL_FORMS.has(pf.form) : ORIGINAL_PERIODIC_Q_OR_K_FORMS.has(pf.form);
          if (!formOk) return false;
          if (pf.reportDate) {
            const maxLagDias = isNt10K ? 160 : 135;
            if (daysBetween(pf.reportDate, dt) > maxLagDias) return false;
          }
          return true;
        });
      }
      if (!ntAtrasoSanado) {
        redFlags.push({
          codigo: 'RF3_ATRASO_OU_REAPRESENTACAO',
          severidade: cobertoPorRevisao ? 'MONITORADO_TETO_EXPOSICAO' : 'QUARENTENA',
          data: dt,
          revisado: cobertoPorRevisao,
          descricao: isRestatement402
            ? `Reapresentação ou não-confiabilidade contábil (${form || '8-K'} em ${dt})`
            : `Notificação de atraso na entrega contábil (${form} em ${dt})`,
        });
      }
    }

    // RF4: Mudança de Executivos (8-K Item 5.02 em 2 Níveis: Nível 1 = Quarentena SEC / Bloqueio; Nível 2 = Nota Informativa s/ bloqueio)
    if (/5\.02/.test(blob) || imp === 'GOVERNANCA_EXECUTIVO') {
      const info502 = f.id ? ev502ById[f.id] : null;
      const trecho502 = String((info502 && info502.trecho_502) || '').toLowerCase();
      const isCompFollowUp502e = Boolean(
        info502 &&
        (/^\(e\)\s/.test(trecho502) || /chief executive officer compensation.*resigned on/i.test(trecho502) || /after.*reinstatement as.*chief executive/i.test(trecho502))
      );

      let nivelRf4 = 0;
      let cargo502 = null;
      let avisoDias502 = null;
      let transCons502 = false;
      let semDesacordo502 = false;
      if (!isCompFollowUp502e) {
        if (info502 && typeof info502.nivel_rf4 === 'number') {
          nivelRf4 = info502.nivel_rf4;
          cargo502 = info502.cargo_saida || null;
          avisoDias502 = isNum(info502.aviso_previo_dias) ? info502.aviso_previo_dias : null;
          transCons502 = Boolean(info502.transicao_consultiva);
          semDesacordo502 = Boolean(info502.declaracao_sem_desacordo);
        } else if (info502 && typeof info502.saida_abrupta_ceo_cfo === 'boolean') {
          // Compatibilidade caso cache antigo sem nivel_rf4 seja lido
          if (info502.saida_abrupta_ceo_cfo) {
            const fbInfo = analisarTexto502Fallback(trecho502 || blob);
            nivelRf4 = fbInfo.nivel || 1;
            cargo502 = fbInfo.cargo;
          }
        } else {
          const fb = analisarTexto502Fallback(blob);
          nivelRf4 = fb.nivel;
          cargo502 = fb.cargo;
        }
      }

      const rotinaConselhoOuComp = Boolean(isCompFollowUp502e || (info502 && info502.rotina_conselho_ou_remuneracao));

      if (nivelRf4 === 1) {
        episodiosSaida502.push({ dt, cobertoPorRevisao, cargo: cargo502 || 'CEO/CFO' });
      } else if (nivelRf4 === 2) {
        episodiosNotaInfo502.push({
          dt,
          cargo: cargo502 || 'CAO/Deputy CFO',
          avisoDias: avisoDias502,
          transCons: transCons502,
          semDesacordo: semDesacordo502,
        });
      } else if (!rotinaConselhoOuComp && dt) {
        const idadeDias = daysBetween(dt, evalCut);
        if (idadeDias >= 0 && idadeDias <= 45) {
          datas502NaoRotina45d.push({ dt, form, cobertoPorRevisao });
        }
      }
    }

    // RF5 textual: Financiamento circular / garantias fora do balanço reportadas em filing SEC
    if (/circular\s+financ|financiamento\s+circular|vendor\s+financ|off-balance-sheet\s+guarant|garantia[s]?\s+fora\s+do\s+balan[cç]o/i.test(blob)) {
      redFlags.push({
        codigo: 'RF5_FINANCIAMENTO_CIRCULAR_OFF_BS',
        severidade: cobertoPorRevisao ? 'MONITORADO_TETO_EXPOSICAO' : 'QUARENTENA',
        data: dt,
        revisado: cobertoPorRevisao,
        descricao: `Financiamento circular / garantia off-balance-sheet em filing SEC (${dt})`,
      });
    }

    // RF6 textual: Concentração extrema de backlog cancelável reportada em filing SEC
    if (/cancelable\s+backlog|backlog\s+cancel[aá]vel|concentra[cç][aã]o\s+extrema\s+de\s+backlog|customer\s+backlog\s+cancellation/i.test(blob)) {
      redFlags.push({
        codigo: 'RF6_BACKLOG_CANCELAVEL_FILING',
        severidade: cobertoPorRevisao ? 'MONITORADO_TETO_EXPOSICAO' : 'QUARENTENA',
        data: dt,
        revisado: cobertoPorRevisao,
        descricao: `Risco de concentração / cancelamento de backlog em filing SEC (${dt})`,
      });
    }
  }

  // Consolida episódios 5.02 de saída abrupta CEO/CFO (evita duplicar texto no mesmo episódio de <= 60 dias)
  if (episodiosSaida502.length) {
    episodiosSaida502.sort((a, b) => (a.dt < b.dt ? -1 : a.dt > b.dt ? 1 : 0));
    const gruposEp = [];
    for (const ep of episodiosSaida502) {
      const lastG = gruposEp.length ? gruposEp[gruposEp.length - 1] : null;
      if (lastG && ep.dt && lastG.dtFim && daysBetween(lastG.dtFim, ep.dt) <= 60) {
        lastG.dtFim = ep.dt;
        lastG.todosRevisados = lastG.todosRevisados && ep.cobertoPorRevisao;
      } else {
        gruposEp.push({ dtIni: ep.dt, dtFim: ep.dt, todosRevisados: ep.cobertoPorRevisao });
      }
    }
    for (const gEp of gruposEp) {
      const dtLabel = (gEp.dtFim && gEp.dtFim !== gEp.dtIni) ? `${gEp.dtIni}` : gEp.dtIni;
      redFlags.push({
        codigo: 'RF4_SAIDA_ABRUPTA_CEO_CFO',
        severidade: gEp.todosRevisados ? 'MONITORADO_TETO_EXPOSICAO' : 'QUARENTENA',
        data: gEp.dtFim || gEp.dtIni,
        revisado: gEp.todosRevisados,
        descricao: `Saída abrupta em cargo crítico CEO/CFO verificada em 8-K 5.02 (${dtLabel})`,
      });
    }
  }

  // Consolida Nível 2 de 8-K 5.02 (Apenas Nota Informativa — SEM Quarentena SEC e SEM bloqueio de compra)
  const notasInformativas = [];
  if (episodiosNotaInfo502.length && !episodiosSaida502.length) {
    episodiosNotaInfo502.sort((a, b) => (a.dt < b.dt ? -1 : a.dt > b.dt ? 1 : 0));
    const ultN2 = episodiosNotaInfo502[episodiosNotaInfo502.length - 1];
    const cargoLbl = ultN2.cargo === 'CAO_DEPUTY_CFO' ? 'CAO / Deputy CFO (CFO titular permanece)' : ultN2.cargo;
    const detPartes = [];
    if (isNum(ultN2.avisoDias) && ultN2.avisoDias >= 7) detPartes.push(`aviso prévio ${ultN2.avisoDias}d`);
    if (ultN2.transCons) detPartes.push('transição consultiva');
    if (ultN2.semDesacordo) detPartes.push('declaração explícita de ausência de desacordo');
    const detTxt = detPartes.length ? ` — ${detPartes.join(' + ')}` : ' — transição ordenada s/ desacordo';
    notasInformativas.push({
      codigo: 'RF4_NIVEL2_TRANSICAO_ORDENADA',
      nivel: 2,
      severidade: 'NOTA_INFORMATIVA',
      data: ultN2.dt,
      cargo: ultN2.cargo,
      descricao: `Nota Informativa 8-K 5.02 (${ultN2.dt}): ${cargoLbl}${detTxt} (sem bloqueio)`,
    });
  }

  // Cluster >= 2 eventos 5.02 independentes (descontando 8-K/A de emenda em <= 14 dias) dentro da janela estrita de 45 dias
  datas502NaoRotina45d.sort((a, b) => (a.dt < b.dt ? -1 : a.dt > b.dt ? 1 : 0));
  const eventos502Indep = [];
  for (const ev of datas502NaoRotina45d) {
    const prev = eventos502Indep.length ? eventos502Indep[eventos502Indep.length - 1] : null;
    if (ev.form === '8-K/A' && prev && daysBetween(prev.dt, ev.dt) <= 14) {
      continue;
    }
    eventos502Indep.push(ev);
  }
  if (eventos502Indep.length >= 2 && !redFlags.some((r) => r.codigo.startsWith('RF4'))) {
    const ultEv = eventos502Indep[eventos502Indep.length - 1];
    redFlags.push({
      codigo: 'RF4_CLUSTER_MUDANCA_DIRETORIA',
      severidade: 'MONITORADO_TETO_EXPOSICAO',
      data: ultEv.dt,
      revisado: ultEv.cobertoPorRevisao,
      descricao: `${eventos502Indep.length} arquivamentos 8-K Item 5.02 independentes nos últimos 45 dias`,
    });
  }

  // RF5 contábil: Financiamento circular / adiantamento artificial de clientes acima do lucro bruto / arrendamentos off-BS extremos
  const rec = bf.receita_ttm || 0;
  const arrendOp = bf.arrendamento_operacional || 0;
  const fcfPosSbc = bf.fcf_pos_sbc_ttm;
  const dlEb = endiv.divida_liquida_ebitda;
  const dtBal = String(item.ult_trimestre_iso || '').slice(0, 10);
  const balRevisado = Boolean(corteRevisado && dtBal && dtBal <= corteRevisado && !forcaQuarentenaRev);

  if (bf.ocf_inflado_adiantamento && rec > 0 && (bf.excesso_adiantamento_ocf || 0) > 0.12 * rec) {
    const rawQuarentena = isNum(fcfPosSbc) && fcfPosSbc < 0 && (bf.divida_liquida_completa || 0) > 0;
    redFlags.push({
      codigo: 'RF5_ADIANTAMENTO_ARTIFICIAL_OCF',
      severidade: (rawQuarentena && !balRevisado) ? 'QUARENTENA' : 'MONITORADO_TETO_EXPOSICAO',
      data: dtBal || null,
      revisado: balRevisado,
      descricao: `OCF reportado excede Lucro Bruto em US$ ${((bf.excesso_adiantamento_ocf || 0) / 1e9).toFixed(2)} bi (adiantamento de clientes)`,
    });
  }
  if (arq !== 'REIT_DATACENTER' && rec > 0 && arrendOp > 0.45 * rec && isNum(fcfPosSbc) && fcfPosSbc < 0 && isNum(dlEb) && dlEb > 3.2) {
    redFlags.push({
      codigo: 'RF5_ARRENDAMENTO_ALAVANCADO_QUEIMA',
      severidade: 'MONITORADO_TETO_EXPOSICAO',
      data: dtBal || null,
      revisado: balRevisado,
      descricao: `Arrendamentos operacionais elevados (US$ ${(arrendOp / 1e9).toFixed(1)} bi = ${((arrendOp / rec) * 100).toFixed(0)}% da receita) com FCF negativo`,
    });
  }

  // RF6 contábil: Concentração extrema de backlog / RPO com alavancagem elevada e queima de caixa
  const rpo = bf.rpo_backlog || 0;
  if (arq !== 'REIT_DATACENTER' && rec > 0 && rpo > 2.8 * rec && isNum(fcfPosSbc) && fcfPosSbc < -0.15 * rec && isNum(dlEb) && dlEb > 3.2) {
    redFlags.push({
      codigo: 'RF6_BACKLOG_CONCENTRADO_ALAVANCADO',
      severidade: (dlEb > 6.0 && !balRevisado) ? 'QUARENTENA' : 'MONITORADO_TETO_EXPOSICAO',
      data: dtBal || null,
      revisado: balRevisado,
      descricao: `RPO de ${(rpo / rec).toFixed(1)}× a receita exigindo Capex financiado por dívida (${dlEb.toFixed(1)}× EBITDA) e FCF negativo`,
    });
  }

  // Deduplica por família canônica RF1..RF6 mantendo a maior severidade (e combinando evidências complementares)
  const dedup = new Map();
  for (const rf of redFlags) {
    const fam = String(rf.codigo || '').slice(0, 3);
    const prev = dedup.get(fam);
    if (!prev) {
      dedup.set(fam, Object.assign({}, rf));
    } else if (rf.severidade === 'QUARENTENA' && prev.severidade !== 'QUARENTENA') {
      const descComb = prev.descricao && prev.descricao !== rf.descricao ? `${rf.descricao}; ${prev.descricao}` : rf.descricao;
      dedup.set(fam, Object.assign({}, rf, { descricao: descComb }));
    } else if (rf.descricao && prev.descricao && !prev.descricao.includes(rf.descricao)) {
      prev.descricao = `${prev.descricao}; ${rf.descricao}`;
    }
  }
  const lista = Array.from(dedup.values());
  const quarentenaSec = forcaQuarentenaRev || lista.some((r) => r.severidade === 'QUARENTENA');
  const temTetoExposicao = lista.some((r) => r.severidade === 'QUARENTENA' || r.severidade === 'MONITORADO_TETO_EXPOSICAO');
  return { redFlags: lista, notasInformativas, quarentenaSec, temTetoExposicao };
}


function reconciliarEbitdaOperacional(bf, arq) {
  const ebitdaRaw = bf.ebitda_ttm;
  const ebit = bf.ebit_ttm;
  if (!isNum(ebitdaRaw) || !isNum(ebit) || arq === 'GESTORA_SEGURADORA' || arq === 'REIT_DATACENTER') {
    return ebitdaRaw;
  }
  const rec = Math.max(0, bf.receita_ttm || 0);
  const daMax = Math.max(bf.da_ttm || 0, bf.amort_intangiveis_ttm || 0);
  return Math.min(ebitdaRaw, ebit + daMax + 0.08 * rec);
}

function reconciliarAffoReit(bf) {
  const rec = Math.max(0, bf.receita_ttm || 0);
  const sbc = bf.sbc_ttm || 0;
  const affoRaw = isNum(bf.affo_reit_ttm)
    ? bf.affo_reit_ttm
    : (((bf.ocf_reportado_ttm || 0) * 0.82) - 0.50 * sbc);
  if (isNum(bf.ffo_reit_ttm) && bf.ffo_reit_ttm > 0 && rec > 0) {
    return Math.min(affoRaw, bf.ffo_reit_ttm - 0.069 * rec);
  }
  return affoRaw;
}

function reconciliarMetricasFinanceiras(item, taxCorp) {
  const bf = item.balanco_e_fluxos_usd || {};
  const rent = (item.indicadores_33 || {}).rentabilidade || {};
  const tax = isNum(taxCorp) ? taxCorp : PARAMS.TAX_CORP;
  const isSeguro = String(item.grupo || '') === 'seguro';
  const recFin = Math.max(1e6, bf.receita_ttm || 1e6);
  const sbc = bf.sbc_ttm || 0;
  const pl = bf.patrimonio_liquido;
  const ni = bf.lucro_liquido_ttm;
  const ebit = bf.ebit_ttm;
  const ocfLimpo = bf.ocf_limpo_ttm;
  // Peso contínuo de balanço segurador (Ativo Total / Receita: GPs asset-light 3x-5.5x -> 0.0; Seguradoras/Athene/Global Atlantic 16x-20x -> 1.0)
  const assetToRec = (bf.ativo_total || 0) / recFin;
  const wInsurer = isSeguro ? 1.0 : rampa(assetToRec, 8.5, 13.5);
  const amortRaw = Math.max(0, bf.amort_intangiveis_ttm || 0);
  const amortAfterTax = (1 - wInsurer) * amortRaw * (1 - tax);
  const ebitAfterTax = ((ebit != null ? ebit : 0) + amortRaw) * (1 - tax) - 0.50 * sbc;
  const ocfFeeBounded = Math.min((ocfLimpo != null ? ocfLimpo : -1e12) - sbc, Math.max(0, ebit != null ? ebit : recFin) * 0.90);

  // Teto contábil de atribuição societária: impede que lucro 100% consolidado de parceria pré-minoritários (ex: NI > EBIT e > OCF) infle ROE e Margem Líquida
  const hasPreMinorityInflation = !isSeguro && isNum(ni) && isNum(ebit) && ni > Math.max(1e8, ebit) && ni > 0.50 * recFin;
  const operAttrCeiling = Math.max(0, ebitAfterTax, (1 - wInsurer) * Math.max(0, ocfFeeBounded));
  const niReconciled = isNum(ni)
    ? (hasPreMinorityInflation ? Math.min(ni + amortAfterTax, operAttrCeiling) : (ni + amortAfterTax))
    : null;

  const roeRaw = isNum(rent.roe) ? rent.roe : null;
  let roeEffective = roeRaw;
  if (isNum(pl) && pl > 1e8 && isNum(niReconciled)) {
    const roeCalc = niReconciled / pl;
    if (hasPreMinorityInflation) {
      roeEffective = isNum(roeRaw) ? Math.min(roeRaw, roeCalc) : roeCalc;
    } else if (amortAfterTax > 0) {
      roeEffective = isNum(roeRaw) ? Math.max(roeRaw, roeCalc) : roeCalc;
    }
  }
  const mlRaw = isNum(rent.margem_liquida) ? rent.margem_liquida : null;
  let mlEffective = mlRaw;
  if (bf.receita_ttm > 1e6 && isNum(niReconciled)) {
    const mlCalc = niReconciled / bf.receita_ttm;
    if (hasPreMinorityInflation) {
      mlEffective = isNum(mlRaw) ? Math.min(mlRaw, mlCalc) : mlCalc;
    } else if (amortAfterTax > 0) {
      mlEffective = isNum(mlRaw) ? Math.max(mlRaw, mlCalc) : mlCalc;
    }
  }

  return {
    isSeguro,
    wInsurer,
    amortAfterTax,
    ebitAfterTax: Math.max(0, ebitAfterTax),
    ocfFeeBounded: Math.max(0, ocfFeeBounded),
    hasPreMinorityInflation,
    operAttrCeiling,
    niReconciled,
    roeEffective,
    mlEffective,
  };
}

function avaliarPortaoSolvencia(item, arq) {
  const bf = item.balanco_e_fluxos_usd || {};
  const rent = (item.indicadores_33 || {}).rentabilidade || {};
  const endiv = (item.indicadores_33 || {}).endividamento_solvencia || {};
  const qual = (item.indicadores_33 || {}).qualidade_risco_retorno || {};

  const rec = bf.receita_ttm;
  const ocfLimpo = bf.ocf_limpo_ttm;
  const ebit = bf.ebit_ttm;
  const sbc = bf.sbc_ttm || 0;
  const ebitda = reconciliarEbitdaOperacional(bf, arq);
  const ni = bf.lucro_liquido_ttm;
  const capex = Math.max(bf.capex_ttm || 0, 0.5 * ((bf.capex_runrate_2q || 0) + (bf.capex_ttm || 0)));
  const fcfLimpo = bf.fcf_limpo_ttm;
  const fcfPosSbc = bf.fcf_pos_sbc_ttm;
  const caixa = bf.caixa_estrito || 0;
  const divTotal = bf.divida_total_com_arrendamentos || 0;
  const dl = isNum(bf.divida_liquida_completa) ? bf.divida_liquida_completa : (divTotal - caixa);
  const pl = bf.patrimonio_liquido;
  const dlEb = (isNum(dl) && isNum(ebitda) && ebitda > 0)
    ? (dl / ebitda)
    : ((isNum(ebitda) && ebitda <= 0) ? null : endiv.divida_liquida_ebitda);
  const cobJurosEb = endiv.cobertura_juros_ebitda;
  const cobJuros = endiv.cobertura_juros_ebit;
  const varAcoes = qual.variacao_acoes_diluidas_yoy;

  // 1. REITs de Datacenter: avaliados por AFFO, Dívida Líquida / EBITDA imobiliário e Cobertura de Juros EBITDA
  if (arq === 'REIT_DATACENTER') {
    const affo = reconciliarAffoReit(bf);
    if (!isNum(affo) || affo <= 0) {
      return { status: 'VETO_SOLVENCIA', nota: 20, motivo: 'REIT com AFFO não positivo' };
    }
    if ((isNum(dlEb) && dlEb > 8.5) || (isNum(cobJurosEb) && cobJurosEb < 1.7)) {
      return { status: 'VETO_SOLVENCIA', nota: 25, motivo: `REIT super-alavancado (DL/EBITDA ${round(dlEb, 1)}×, Cob. Juros ${round(cobJurosEb, 1)}×)` };
    }
    if ((isNum(dlEb) && dlEb > 6.5) || (isNum(cobJurosEb) && cobJurosEb < 2.6)) {
      return {
        status: 'ATENCAO',
        nota: 56,
        motivo: `REIT com alavancagem elevada (DL/EBITDA ${round(dlEb, 1)}×, Cob. Juros EBITDA ${round(cobJurosEb, 1)}×; AFFO positivo US$ ${(affo / 1e9).toFixed(2)} bi)`,
      };
    }
    const notaReit = round(clamp(92 - 4.5 * Math.max(0, (dlEb || 5.0) - 4.5), 68, 96), 1);
    return {
      status: 'APROVADO',
      nota: notaReit,
      motivo: `REIT saudável: AFFO US$ ${(affo / 1e9).toFixed(2)} bi, DL/EBITDA ${round(dlEb, 1)}× e Cobertura de Juros ${round(cobJurosEb, 1)}×`,
    };
  }

  // 2. Gestoras Alternativas & Seguradoras: avaliadas por Patrimônio Líquido (ex-NCI), ROE e Lucro Operacional/Recorrente (sem confundir OCF de apólices de seguro ex: Athene/APO com FRE!)
  if (arq === 'GESTORA_SEGURADORA') {
    if (isNum(pl) && pl <= 0) {
      return { status: 'VETO_SOLVENCIA', nota: 15, motivo: 'Instituição financeira com patrimônio líquido negativo' };
    }
    const finRec = reconciliarMetricasFinanceiras(item, PARAMS.TAX_CORP);
    const wIns = finRec.isSeguro ? 0.0 : finRec.wInsurer;
    const ebitClean = isNum(ebit) ? ebit * (1 - PARAMS.TAX_CORP) : -1e12;
    const niForGera = isNum(finRec.niReconciled) ? finRec.niReconciled : -1e12;
    const geraInsurer = Math.max(niForGera, ebitClean - 0.5 * sbc);
    const geraAssetLight = Math.max(niForGera, (ocfLimpo != null ? ocfLimpo : -1e12) - sbc, ebitClean - 0.5 * sbc);
    const geraFin = wIns * geraInsurer + (1 - wIns) * geraAssetLight;
    if (geraFin <= 0) {
      return { status: 'VETO_SOLVENCIA', nota: 25, motivo: 'Gestora/Seguradora com geração recorrente negativa' };
    }
    const roeVal = isNum(finRec.roeEffective) ? finRec.roeEffective : 0.12;
    if ((isNum(finRec.niReconciled) && finRec.niReconciled < 0) || roeVal < 0.07) {
      const notaAt = round(clamp(54 + 60 * Math.max(-0.10, roeVal), 44, 62), 1);
      return { status: 'ATENCAO', nota: notaAt, motivo: `Gestora/Seguradora com ROE GAAP comprimido (${(roeVal * 100).toFixed(1)}%)` };
    }
    const notaFin = round(clamp(75 + 80 * Math.min(0.25, roeVal - 0.08), 70, 96), 1);
    return {
      status: 'APROVADO',
      nota: notaFin,
      motivo: `Balanço financeiro sólido: ROE ${(roeVal * 100).toFixed(1)}% e lucro recorrente US$ ${(((finRec.niReconciled != null ? finRec.niReconciled : geraFin)) / 1e9).toFixed(2)} bi`,
    };
  }

  // 3. Pré-Receita / Opção (OKLO, SMR): Runway de caixa líquido em trimestres
  if (arq === 'PRE_RECEITA_OPCAO') {
    const burnAnual = Math.max(1e6, -(fcfLimpo != null ? fcfLimpo : (ocfLimpo || -50e6)));
    const caixaLiq = caixa - divTotal;
    const runwayTris = (caixaLiq / burnAnual) * 4.0;
    if (caixaLiq <= 0 || runwayTris < 8.0) {
      return {
        status: 'VETO_SOLVENCIA',
        nota: round(clamp(runwayTris * 3.5, 0, 30), 1),
        motivo: `Pré-receita com runway curto (${round(runwayTris, 1)} trimestres de caixa líquido)`,
      };
    }
    return {
      status: 'ATENCAO',
      nota: round(clamp(45 + (runwayTris - 8) * 1.2, 45, 64), 1),
      motivo: `Pré-receita sem geração operacional, mas com caixa líquido amplo (${round(runwayTris, 1)} trimestres de runway)`,
    };
  }

  // 4. Empresas Operacionais (Compounders, Rampa Secular, Cíclicas, Software) — 0% dependente de Preço!
  const sbcRec = (isNum(rec) && rec > 0) ? (sbc / rec) : 0;
  // (a) Veto por diluição destrutiva crônica (ex: AI com SBC > 45% da receita e FCF pós-SBC negativo)
  if (sbcRec >= 0.42 && (!isNum(fcfPosSbc) || fcfPosSbc <= 0)) {
    return {
      status: 'VETO_SOLVENCIA',
      nota: 12,
      motivo: `Diluição destrutiva: SBC consome ${(sbcRec * 100).toFixed(1)}% da receita com FCF pós-SBC negativo`,
    };
  }
  // Veto por emissão/diluição financiando queima real de caixa (FCF limpo < -5% da receita ou OCF <= 0; não veta M&A gerador de caixa ex: CEG)
  if (
    isNum(varAcoes) && varAcoes > 0.10 &&
    dl > 0 &&
    ((isNum(ocfLimpo) && ocfLimpo <= 0) || (isNum(fcfLimpo) && isNum(rec) && rec > 0 && fcfLimpo < -0.05 * rec))
  ) {
    return {
      status: 'VETO_SOLVENCIA',
      nota: 18,
      motivo: `Diluição acionária acelerada (+${(varAcoes * 100).toFixed(1)}% YoY) financiando queima de caixa com dívida líquida`,
    };
  }

  // (b) Queima operacional (OCF limpo <= 0 ou EBIT e EBITDA <= 0) com Dívida Líquida positiva (ex: SMCI, SIMO, IREN, COHR)
  const geracaoCaixaBase = isNum(ocfLimpo) ? ocfLimpo : ebitda;
  const queimaOperacional = (isNum(ocfLimpo) && ocfLimpo <= 0) || ((!isNum(ocfLimpo) || bf.ocf_inflado_adiantamento) && isNum(ebit) && ebit < 0 && (!isNum(ebitda) || ebitda <= 0.05 * (rec || 0)));
  if (queimaOperacional && dl > 0) {
    return {
      status: 'VETO_SOLVENCIA',
      nota: 8,
      motivo: `Queima operacional de caixa (OCF limpo US$ ${((ocfLimpo || 0) / 1e9).toFixed(2)} bi) combinada com dívida líquida de US$ ${(dl / 1e9).toFixed(2)} bi`,
    };
  }
  // FCF fortemente negativo por Capex com OCF próximo de zero e dívida líquida relevante (ex: COHR, NBIS)
  if (dl > 0 && isNum(fcfLimpo) && fcfLimpo < 0 && (!isNum(geracaoCaixaBase) || geracaoCaixaBase < 0.25 * Math.abs(fcfLimpo)) && dl > 1.5 * Math.max(1, ebitda || 0)) {
    return {
      status: 'VETO_SOLVENCIA',
      nota: 14,
      motivo: `Queima livre anual de US$ ${(Math.abs(fcfLimpo) / 1e9).toFixed(2)} bi sem cobertura operacional e com dívida líquida de US$ ${(dl / 1e9).toFixed(2)} bi`,
    };
  }

  // (c) Alavancagem excessiva (DL / EBITDA) ou Hiper-Capex a crédito (ex: CRWV, TLN, APLD, ORCL)
  const isUtilityInfra = String(item.grupo || '') === 'energia' || String(item.layer || '') === 'physical';
  const limVetoDlEb = isUtilityInfra ? 7.2 : 5.8;
  const limAtencaoDlEb = isUtilityInfra ? 4.5 : 3.2;

  if (dl > 0 && isNum(dlEb) && dlEb > limVetoDlEb) {
    return {
      status: 'VETO_SOLVENCIA',
      nota: 15,
      motivo: `Alavancagem crítica: Dívida Líquida c/ arrendamentos de US$ ${(dl / 1e9).toFixed(2)} bi = ${dlEb.toFixed(1)}× EBITDA (limite ${limVetoDlEb}×)`,
    };
  }

  // Hiper-Capex financiado por dívida: Dívida Líquida já elevada (> 3.2x EBITDA) E FCF negativo abrindo > 50% do OCF/EBITDA (ex: ORCL, CRWV)
  if (
    dl > 0 &&
    isNum(dlEb) && dlEb >= 3.2 &&
    isNum(fcfLimpo) && fcfLimpo < 0 &&
    Math.abs(fcfLimpo) >= 0.55 * Math.max(1, ocfLimpo || ebitda || 1)
  ) {
    const anosAteLimite = Math.max(0, (limVetoDlEb * Math.max(0, ebitda || ocfLimpo || 0) - dl)) / Math.abs(fcfLimpo);
    if (anosAteLimite <= 2.2) {
      return {
        status: 'VETO_SOLVENCIA',
        nota: 22,
        motivo: `Hiper-Capex a crédito: FCF negativo de −US$ ${(Math.abs(fcfLimpo) / 1e9).toFixed(1)} bi/ano sobre dívida líquida c/ arrendamentos de US$ ${(dl / 1e9).toFixed(1)} bi (${dlEb.toFixed(1)}× EBITDA; esgota limite em ${anosAteLimite.toFixed(1)}a)`,
      };
    }
  }

  // (d, e, f) Agregação monotônica pelo MÍNIMO de todas as dimensões contínuas (a pior restrição SEMPRE prevalece!)
  let notaBase = 88;
  if (dl <= 0) {
    notaBase += 6 * clamp((-dl) / Math.max(1e8, 0.25 * (rec || 1e9)), 0, 1);
  } else if (isNum(dlEb)) {
    notaBase -= 6 * clamp(dlEb / limAtencaoDlEb, 0, 1);
  } else {
    notaBase -= 4 * clamp(dl / Math.max(1e8, rec || 1e9), 0, 1);
  }
  if (isNum(ocfLimpo) && ocfLimpo > 0 && capex > 0.70 * ocfLimpo) {
    notaBase -= 10 * clamp((capex / ocfLimpo - 0.70) / 0.30, 0, 1);
  }
  if (sbcRec > 0.05) {
    notaBase -= 10 * clamp((sbcRec - 0.05) / 0.15, 0, 1);
  }
  notaBase = clamp(notaBase, 68, 100);

  const candidatos = [{
    status: 'APROVADO',
    nota: notaBase,
    motivo: dl <= 0
      ? `Caixa líquido de US$ ${((-dl) / 1e9).toFixed(2)} bi e geração pós-Capex autofinanciada`
      : `Solvência aprovada: DL/EBITDA ${isNum(dlEb) ? dlEb.toFixed(1) + '×' : 'controlada'} e Cobertura de Juros confortável`,
  }];

  // Restrição contínua 1: FCF limpo negativo (autonomia até o teto prudente de alavancagem)
  if (isNum(fcfLimpo) && fcfLimpo < 0) {
    const capDividaAtencao = limAtencaoDlEb * Math.max(0, ebitda || ocfLimpo || 0);
    const folgaAteLimiteUsd = Math.max(0, capDividaAtencao - dl);
    const autonomiaAnos = folgaAteLimiteUsd / Math.max(1, Math.abs(fcfLimpo));
    if (autonomiaAnos < 1.25) {
      candidatos.push({
        status: 'VETO_SOLVENCIA',
        nota: clamp(12 + 11 * autonomiaAnos, 10, 26),
        motivo: `Queima de FCF (−US$ ${(Math.abs(fcfLimpo) / 1e9).toFixed(2)} bi/ano) esgota capacidade prudente de balanço em ${(autonomiaAnos * 4).toFixed(1)} trimestres`,
      });
    } else if (autonomiaAnos < 4.5) {
      candidatos.push({
        status: 'ATENCAO',
        nota: clamp(42 + 4.8 * autonomiaAnos, 42, 64),
        motivo: `FCF negativo (−US$ ${(Math.abs(fcfLimpo) / 1e9).toFixed(2)} bi/ano; autonomia de ${(autonomiaAnos * 4).toFixed(1)} trimestres até limite de alavancagem)`,
      });
    }
  }

  // Restrição contínua 2: FCF pós-SBC nulo/negativo por SBC elevado
  if (isNum(fcfPosSbc) && fcfPosSbc <= 0 && sbcRec >= 0.14) {
    const notaSbcAt = clamp(62 - 35 * (sbcRec - 0.14), 36, 62);
    candidatos.push({
      status: 'ATENCAO',
      nota: notaSbcAt,
      motivo: `FCF positivo antes de SBC, mas FCF pós-SBC nulo/negativo (SBC = ${(sbcRec * 100).toFixed(1)}% da receita)`,
    });
  }

  // Restrição contínua 3: Alavancagem moderada-alta (limAtencaoDlEb < dlEb <= limVetoDlEb)
  if (dl > 0 && isNum(dlEb) && dlEb > limAtencaoDlEb) {
    const frac = clamp((dlEb - limAtencaoDlEb) / Math.max(0.5, limVetoDlEb - limAtencaoDlEb), 0, 1);
    candidatos.push({
      status: 'ATENCAO',
      nota: clamp(63 - 26 * frac, 35, 63),
      motivo: `Alavancagem moderada-alta: DL/EBITDA de ${dlEb.toFixed(1)}× (acima de ${limAtencaoDlEb}×)`,
    });
  }

  // Restrição contínua 4: Cobertura de juros EBIT apertada (< 3.0x com dívida líquida positiva)
  if (dl > 0 && isNum(cobJuros) && cobJuros < 3.0) {
    const notaJuros = clamp(38 + 8 * Math.max(0, cobJuros), 36, 62);
    candidatos.push({
      status: 'ATENCAO',
      nota: notaJuros,
      motivo: `Cobertura de juros EBIT apertada (${cobJuros.toFixed(1)}×)`,
    });
  }

  // Restrição contínua 5: Prejuízo operacional (EBIT < 0) com dívida líquida positiva e FCF pós-SBC nulo/negativo (mesmo s/ juro explícito ex: passivo conversível)
  if (dl > 0 && isNum(ebit) && ebit < 0 && (!isNum(fcfPosSbc) || fcfPosSbc <= 0)) {
    const dlRatio = clamp(dl / Math.max(1e8, 0.20 * (rec || 1e9)), 0, 2);
    const lossRatio = clamp(Math.abs(ebit) / Math.max(1e8, 0.20 * (rec || 1e9)), 0, 2);
    candidatos.push({
      status: 'ATENCAO',
      nota: clamp(56 - 9 * dlRatio - 7 * lossRatio, 34, 58),
      motivo: `Prejuízo operacional (EBIT −US$ ${(Math.abs(ebit) / 1e9).toFixed(2)} bi) com FCF pós-SBC negativo e dívida líquida de US$ ${(dl / 1e9).toFixed(2)} bi`,
    });
  }

  candidatos.sort((a, b) => a.nota - b.nota);
  const pior = candidatos[0];
  return {
    status: pior.status,
    nota: round(pior.nota, 1),
    motivo: pior.motivo,
  };
}

// ------------------------------------------------------------------ 4. Score Multi-Critério (5 Pilares Puros 0% Preço!)
function calcularScoreQualidadeMultiCriterio(item, arq, solvObj) {
  const bf = item.balanco_e_fluxos_usd || {};
  const rent = (item.indicadores_33 || {}).rentabilidade || {};
  const cresc = (item.indicadores_33 || {}).crescimento || {};
  const endiv = (item.indicadores_33 || {}).endividamento_solvencia || {};
  const efic = (item.indicadores_33 || {}).eficiencia_operacional || {};
  const caixa = (item.indicadores_33 || {}).caixa_fluxo || {};
  const qual = (item.indicadores_33 || {}).qualidade_risco_retorno || {};

  // Pilar 1: Rentabilidade (ROE, ROA, ROIC, Margem Bruta, Operacional, Líquida)
  let pRent = 50;
  if (arq === 'REIT_DATACENTER') {
    const affoClean = reconciliarAffoReit(bf);
    const ebitdaM = (isNum(bf.ebitda_ttm) && isNum(bf.receita_ttm) && bf.receita_ttm > 0) ? bf.ebitda_ttm / bf.receita_ttm : 0.45;
    const affoM = (isNum(affoClean) && isNum(bf.receita_ttm) && bf.receita_ttm > 0) ? affoClean / bf.receita_ttm : 0.25;
    pRent = 100 * (0.50 * rampa(ebitdaM, 0.30, 0.58) + 0.50 * rampa(affoM, 0.15, 0.38));
  } else if (arq === 'GESTORA_SEGURADORA') {
    const finRecQ = reconciliarMetricasFinanceiras(item, PARAMS.TAX_CORP);
    const roeQ = isNum(finRecQ.roeEffective) ? finRecQ.roeEffective : 0.12;
    const mlQ = isNum(finRecQ.mlEffective) ? finRecQ.mlEffective : 0.18;
    pRent = 100 * (0.65 * rampa(roeQ, 0.05, 0.28) + 0.35 * rampa(mlQ, 0.08, 0.35));
  } else {
    const sRoic = isNum(rent.roic) ? rampa(rent.roic, 0.04, 0.30) : 0.4;
    const sGm = isNum(rent.margem_bruta) ? rampa(rent.margem_bruta, 0.20, 0.72) : 0.4;
    const sOm = isNum(rent.margem_operacional) ? rampa(rent.margem_operacional, 0.03, 0.35) : 0.3;
    const sRoe = isNum(rent.roe) ? rampa(rent.roe, 0.05, 0.30) : sRoic;
    pRent = 100 * (0.40 * sRoic + 0.25 * sOm + 0.20 * sGm + 0.15 * sRoe);
  }

  // Pilar 2: Crescimento & Revisão (Receita YoY, Lucro YoY, CAGR 3a, Aceleração, Revisão 90d)
  const gRec = isNum(cresc.cresc_receita_yoy) ? cresc.cresc_receita_yoy : (cresc.cresc_receita_consenso_ntm || 0);
  const gFwd = isNum(cresc.cresc_receita_consenso_ntm) ? cresc.cresc_receita_consenso_ntm : gRec;
  const gCagr = isNum(cresc.cagr_receita) ? cresc.cagr_receita : gRec;
  const rev90 = isNum(cresc.revisao_consenso_90d) ? cresc.revisao_consenso_90d : 0;
  const acel = isNum(cresc.aceleracao_receita) ? cresc.aceleracao_receita : 0;
  const pCresc = 100 * (
    0.30 * rampa(gRec, -0.05, 0.35) +
    0.30 * rampa(gFwd, -0.02, 0.30) +
    0.20 * rampa(gCagr, 0.0, 0.28) +
    0.10 * rampa(acel, -0.10, 0.12) +
    0.10 * rampa(rev90, -0.08, 0.08)
  );

  // Pilar 3: Solvência & Liquidez (nota do portão + liquidez corrente/seca + cobertura de juros)
  let pSolv = solvObj.nota;
  if (!endiv.balanco_nao_classificado && isNum(endiv.liquidez_corrente)) {
    pSolv = 0.80 * pSolv + 20 * rampa(endiv.liquidez_corrente, 0.85, 2.20);
  }

  // Pilar 4: Caixa & Eficiência Operacional (Margem FCF pós-SBC, Capex/Receita, DIO/CCC, Giro de Ativos)
  let pCaixa = 50;
  if (arq === 'REIT_DATACENTER') {
    const affoClean = reconciliarAffoReit(bf);
    const affoM = (isNum(affoClean) && isNum(bf.receita_ttm) && bf.receita_ttm > 0) ? affoClean / bf.receita_ttm : 0.25;
    pCaixa = 100 * rampa(affoM, 0.12, 0.36);
  } else if (arq === 'GESTORA_SEGURADORA') {
    const ocfM = (isNum(bf.ocf_limpo_ttm) && isNum(bf.receita_ttm) && bf.receita_ttm > 0) ? (bf.ocf_limpo_ttm - (bf.sbc_ttm || 0)) / bf.receita_ttm : 0.20;
    pCaixa = 100 * rampa(ocfM, 0.05, 0.32);
  } else {
    const sFcfExSbc = isNum(caixa.margem_fcf_pos_sbc) ? rampa(caixa.margem_fcf_pos_sbc, -0.05, 0.28) : 0.35;
    const sCapex = isNum(efic.capex_receita) ? rampa(efic.capex_receita, 0.45, 0.04) : 0.5;
    const sDio = isNum(efic.dio_dias_estoque) ? rampa(efic.dio_dias_estoque, 160, 35) : 0.65;
    const sGiro = isNum(efic.giro_ativos) ? rampa(efic.giro_ativos, 0.20, 0.90) : 0.5;
    pCaixa = 100 * (0.50 * sFcfExSbc + 0.20 * sCapex + 0.15 * sDio + 0.15 * sGiro);
  }

  // Pilar 5: Alinhamento Acionário & Anti-Diluição (0% Preço: usa variação YoY de ações diluídas, SBC/Receita e retorno de caixa sobre receita/lucro)
  const sbcRec = (isNum(bf.sbc_ttm) && isNum(bf.receita_ttm) && bf.receita_ttm > 0) ? bf.sbc_ttm / bf.receita_ttm : 0.04;
  const varSh = isNum(qual.variacao_acoes_diluidas_yoy) ? qual.variacao_acoes_diluidas_yoy : (sbcRec * 0.35);
  const retCaixaRec = (isNum(bf.receita_ttm) && bf.receita_ttm > 0)
    ? (((bf.dividendos_pagos_ttm || 0) + (bf.buybacks_ttm || 0) - (bf.emissao_acoes_ttm || 0)) / bf.receita_ttm)
    : 0;
  const pAcionario = 100 * (
    0.45 * rampa(varSh, 0.06, -0.02) +
    0.35 * rampa(sbcRec, 0.22, 0.02) +
    0.20 * rampa(retCaixaRec, -0.05, 0.15)
  );

  // Pesos Taylor-Made por Arquétipo
  const W = {
    COMPOUNDER_PLATAFORMA: [0.28, 0.20, 0.20, 0.20, 0.12],
    RAMPA_SECULAR_ESCALA: [0.20, 0.32, 0.20, 0.16, 0.12],
    CICLICA_REVERSAO: [0.22, 0.15, 0.26, 0.25, 0.12],
    SOFTWARE_SAAS: [0.18, 0.26, 0.16, 0.24, 0.16],
    REIT_DATACENTER: [0.24, 0.18, 0.30, 0.18, 0.10],
    GESTORA_SEGURADORA: [0.32, 0.20, 0.22, 0.14, 0.12],
    PRE_RECEITA_OPCAO: [0.10, 0.15, 0.55, 0.10, 0.10],
  }[arq] || [0.25, 0.20, 0.20, 0.20, 0.15];

  const scoreTotal = W[0] * pRent + W[1] * pCresc + W[2] * pSolv + W[3] * pCaixa + W[4] * pAcionario;

  return {
    scoreQualidade: round(clamp(scoreTotal, 0, 100), 1),
    pilares: {
      rentabilidade: round(pRent, 1),
      crescimento: round(pCresc, 1),
      solvencia: round(pSolv, 1),
      caixaEficiencia: round(pCaixa, 1),
      acionario: round(pAcionario, 1),
    },
  };
}

// ------------------------------------------------------------------ 5. Régua Estática Trimestral [Piso · Justo · Teto] (0.0e+00 Preço!)
function dcf10AnosFluxo(opts) {
  const { rec0, g1, gTerm, m1, m10, wacc, reinvestFrac, extraDrainYrs1To4, terminalCapexRetention, fadeDecay } = opts;
  const decayRate = isNum(fadeDecay) ? fadeDecay : 0.745;
  const yr2Keep = 0.88;
  let rec = rec0;
  let pv = 0;
  let fcf10 = 0;
  // Fade em 2 estágios (2 anos visíveis + decaimento exponencial competitivo até o ano 10, calibrado pelo fosso do layer)
  for (let t = 1; t <= 10; t++) {
    const fade = t <= 2 ? (1 - (1 - yr2Keep) * (t - 1)) : Math.pow(decayRate, t - 2) * yr2Keep;
    const gt = gTerm + (g1 - gTerm) * fade;
    rec *= (1 + gt);
    const mt = m1 + (m10 - m1) * Math.min(1, (t - 1) / 7);
    const nopat = rec * mt;
    const growthFade = g1 > gTerm ? clamp((gt - gTerm) / Math.max(0.01, g1 - gTerm), 0, 1) : 0;
    const reinv = nopat > 0 ? (nopat * reinvestFrac * (0.35 + 0.65 * growthFade)) : 0;
    const drain = (t <= 4 && isNum(extraDrainYrs1To4)) ? extraDrainYrs1To4 * (1 - (t - 1) * 0.18) : 0;
    const fcf = nopat - reinv - drain;
    // Fluxos negativos (queima/passivo operacional) não são descontados a WACC maior (evita paradoxo de juro alto inflar valor de queimadora!)
    const disc = fcf >= 0 ? wacc : 0.045;
    pv += fcf / Math.pow(1 + disc, t);
    if (t === 10) {
      const termRet = isNum(terminalCapexRetention) ? terminalCapexRetention : (gTerm / 0.19);
      fcf10 = Math.max(0, nopat * (1 - termRet));
    }
  }
  const tv = (fcf10 * (1 + gTerm)) / (Math.max(0.032, wacc - gTerm) * Math.pow(1 + wacc, 10));
  return pv + tv;
}

function calcularWaccEstruturalLayer(item, qualObj, us10y, P) {
  const rent = (item.indicadores_33 || {}).rentabilidade || {};
  const roicVal = clamp(isNum(rent.roic) ? rent.roic : 0.14, -0.15, 0.65);
  const gmVal = clamp(isNum(rent.margem_bruta) ? rent.margem_bruta : 0.45, 0.05, 0.92);
  const layer = String(item.layer || '');
  const grupo = String(item.grupo || '');

  // Base macro estritamente monotônica em US10Y (ERP institucional realista: ~8.49% em US10Y=5.01%)
  const waccMacro = 0.0800 + 0.48 * (us10y - P.US10Y_NEUTRO) / 100;

  // Modulação disciplinada por fosso competitivo (ROIC + Margem Bruta + Score 5 pilares sem preço: até -55 bps)
  const moatDiscount =
    0.0028 * rampa(roicVal, 0.12, 0.38) +
    0.0020 * rampa(gmVal, 0.35, 0.72) +
    0.0008 * rampa(qualObj.scoreQualidade, 58, 90);
  const lowReturnPenalty = 0.0055 * rampa(0.08 - roicVal, 0.0, 0.14);

  // Particularidade estrutural de cada layer (0% preço: reflete previsibilidade contratual vs risco mercante/hardware/EPC)
  let layerSpread = 0.0;
  if (layer === 'physical' && grupo === 'equip') {
    // Oligopólios industriais de margem bruta elevada (-25 bps) vs empreiteiras EPC / distribuidores de margem baixa (+40 bps)
    layerSpread = -0.0025 * rampa(gmVal, 0.28, 0.42) + 0.0040 * rampa(0.24 - gmVal, 0.0, 0.12);
  }
  else if (layer === 'physical' && grupo === 'energia') layerSpread = +0.0055; // geração mercante / IPPs (CEG, VST, TLN, BE)
  else if (grupo === 'projeto' || grupo === 'ip') layerSpread = -0.0025; // monopólios/duopólios de EDA e IP de silício (CDNS, SNPS, RMBS)
  else if (layer === 'demand' && grupo === 'lab') layerSpread = +0.0085; // labs frontier intensivos em capital
  else if (grupo === 'servidores' || grupo === 'optica') layerSpread = +0.0065; // montagem hardware / componentes ópticos

  const wacc = clamp(waccMacro - moatDiscount + lowReturnPenalty + layerSpread, 0.070, 0.135);
  const roicTerm = clamp(0.16 + 0.09 * rampa(roicVal, 0.12, 0.42) + 0.03 * rampa(gmVal, 0.35, 0.75), 0.15, 0.25);
  const termRet = clamp(P.G_TERMINAL / roicTerm, 0.125, 0.21);
  return { wacc, termRet, roicVal, gmVal };
}

function extrairConsensoPuroSemPreco(ubRaw, item) {
  const tend = (ubRaw && ubRaw.tend) || {};
  const t0 = tend['0y'] || {};
  const t1 = tend['+1y'] || {};
  const fx = isNum(item.cambio_balanco_usd) && item.cambio_balanco_usd > 0 ? item.cambio_balanco_usd : 1.0;
  const isUsd = (item.moeda_balanco_origem || 'USD') === 'USD';
  const recTtm = (item.balanco_e_fluxos_usd || {}).receita_ttm || 0;

  function normRec(val) {
    if (!isNum(val) || val <= 0) return null;
    if (isUsd) return val;
    if (recTtm > 0) {
      return Math.abs(Math.log((val * fx) / recTtm)) <= Math.abs(Math.log(val / recTtm)) ? val * fx : val;
    }
    return val * fx;
  }

  const r0 = normRec(t0.rec);
  const r1 = normRec(t1.rec);
  const recNtm = (isNum(r0) && isNum(r1)) ? (0.45 * r0 + 0.55 * r1) : (r1 || r0);

  let e0 = isNum(t0.eps) ? t0.eps : null;
  let e1 = isNum(t1.eps) ? t1.eps : null;
  // Dupla listagem canadense (ex: CCJ): Yahoo reporta earningsTrend (receita e EPS) na moeda financeira CAD
  if (!isUsd && item.moeda_balanco_origem === 'CAD') {
    if (isNum(e0)) e0 *= fx;
    if (isNum(e1)) e1 *= fx;
  }
  const epsNtm = (isNum(e0) && isNum(e1)) ? (0.45 * e0 + 0.55 * e1) : (e1 || e0);

  let dispRec = 0.12;
  if (isNum(t1.rec_hi) && isNum(t1.rec_lo) && isNum(t1.rec) && t1.rec > 0) {
    dispRec = clamp((t1.rec_hi - t1.rec_lo) / (2.5 * t1.rec), 0.03, 0.50);
  }
  return { recNtm, epsNtm, dispRec, r0, r1, e0, e1 };
}

function calcularReguaIntrinsica(item, ubRaw, arq, qualObj, peerCycleStats, us10y, P) {
  const bf = item.balanco_e_fluxos_usd || {};
  const rent = (item.indicadores_33 || {}).rentabilidade || {};
  const cresc = (item.indicadores_33 || {}).crescimento || {};
  const acoes = item.acoes_diluidas;
  if (!isNum(acoes) || acoes <= 0) {
    return { valorPiso: null, valorJusto: null, valorTeto: null, baseCurta: true, flagsRegua: ['SEM_ACOES'], fnValorPorCresc: null };
  }

  const nTris = item.n_trimestres_historico || 0;
  const nAnos = item.n_anos_historico || 0;
  const baseCurta = Boolean((nTris < 8 && nAnos < 3) || bf.receita_estimada);
  const haircutCurta = baseCurta ? (1 - P.HAIRCUT_BASE_CURTA) : 1.0;
  const flagsRegua = [];
  if (baseCurta) flagsRegua.push('BASE_CURTA');

  const rec = bf.receita_ttm || 0;
  const caixa = bf.caixa_estrito || 0;
  const divTotal = bf.divida_total_com_arrendamentos || 0;
  const dl = isNum(bf.divida_liquida_completa) ? bf.divida_liquida_completa : (divTotal - caixa);
  const sbc = bf.sbc_ttm || 0;
  const cons = extrairConsensoPuroSemPreco(ubRaw, item);
  const qBonus = clamp((qualObj.scoreQualidade - 60) / 250, -0.10, 0.12); // modulação contínua de qualidade ±10..12%
  const waccBase = clamp(0.080 + 0.50 * (us10y - P.US10Y_NEUTRO) / 100, 0.064, 0.125);
  const waccLayerObj = calcularWaccEstruturalLayer(item, qualObj, us10y, P);

  // --- ARQUÉTIPO 1: PRÉ-RECEITA / OPÇÃO ---
  if (arq === 'PRE_RECEITA_OPCAO') {
    const burnAnual = Math.max(20e6, -(bf.fcf_limpo_ttm != null ? bf.fcf_limpo_ttm : (bf.ocf_limpo_ttm || -50e6)));
    const caixaLiq = Math.max(0, caixa - divTotal);
    const tangExtra = Math.max(0, (bf.patrimonio_liquido || 0) - caixaLiq);
    const runwayTris = (caixaLiq / burnAnual) * 4.0;
    const vPiso = Math.max(0.20, (Math.max(0, caixaLiq - 1.0 * burnAnual) + 0.15 * tangExtra) / acoes);
    const vJusto = Math.max(vPiso * 1.05, ((Math.max(0, caixaLiq - 0.5 * burnAnual) + 0.50 * tangExtra) / acoes) * (runwayTris >= 12 ? 1.15 : 0.80));
    const vTeto = Math.max(vJusto * 1.25, ((caixaLiq + 0.85 * tangExtra) / acoes) * 1.35);
    flagsRegua.push('OPCAO_CAIXA_TANGIVEL');
    return {
      valorPiso: round(vPiso, 2),
      valorJusto: round(vJusto, 2),
      valorTeto: round(vTeto, 2),
      baseCurta,
      flagsRegua,
      fnValorPorCresc: null,
      resumoModelo: `Pré-receita: caixa líq. US$ ${(caixaLiq / 1e9).toFixed(2)} bi (${runwayTris.toFixed(1)} tris runway)`,
    };
  }

  // --- ARQUÉTIPO 2: REITs DE DATACENTER (P/AFFO + cobertura de juros + reconciliação de Capex de manutenção) ---
  if (arq === 'REIT_DATACENTER') {
    const affo = Math.max(1e6, reconciliarAffoReit(bf) || 1e6);
    const gReitYoy = isNum(cresc.cresc_receita_yoy) ? cresc.cresc_receita_yoy : 0.08;
    const gReitNtm = isNum(cresc.cresc_receita_consenso_ntm) ? cresc.cresc_receita_consenso_ntm : gReitYoy;
    const gReit = clamp(0.35 * gReitYoy + 0.65 * gReitNtm, 0.02, 0.16);
    const dlEb = (isNum(dl) && isNum(bf.ebitda_ttm) && bf.ebitda_ttm > 0)
      ? (dl / bf.ebitda_ttm)
      : (((item.indicadores_33 || {}).endividamento_solvencia || {}).divida_liquida_ebitda || 5.5);
    const excDebtSh = dlEb > 6.2 && isNum(bf.ebitda_ttm) ? Math.max(0, dl - 6.2 * bf.ebitda_ttm) / acoes : 0;
    const lowLevPrem = 0.0045 * rampa(6.0 - dlEb, 0.0, 1.5);

    const calcReitForG = (gUse, spreadShift) => {
      const affoFwdSh = (affo * (1 + 0.80 * gUse)) / acoes;
      const yReq = clamp(0.041 + 0.48 * (us10y - P.US10Y_NEUTRO) / 100 - 0.25 * (gUse - 0.08) - 0.0035 * (qualObj.scoreQualidade - 60) / 15 - lowLevPrem + spreadShift, 0.032, 0.088);
      return Math.max(1.0, (affoFwdSh / yReq - excDebtSh) * haircutCurta);
    };

    const vPiso = calcReitForG(Math.max(0.01, 0.55 * gReit), +0.013);
    const vJusto = Math.max(vPiso * 1.08, calcReitForG(gReit, 0.0));
    const vTeto = Math.max(vJusto * 1.15, calcReitForG(Math.min(0.22, gReit * 1.25 + 0.02), -0.007));

    return {
      valorPiso: round(vPiso, 2),
      valorJusto: round(vJusto, 2),
      valorTeto: round(vTeto, 2),
      baseCurta,
      flagsRegua,
      fnValorPorCresc: (gTest) => calcReitForG(gTest, 0.0),
      resumoModelo: `REIT P/AFFO (AFFO TTM US$ ${(affo / acoes).toFixed(2)}/ação, g ${(gReit * 100).toFixed(1)}%, DL/EBITDA ${dlEb.toFixed(1)}×)`,
    };
  }

  // --- ARQUÉTIPO 3: GESTORAS ALTERNATIVAS & SEGURADORAS (ROE + Lucro Recorrente ex-SBC) ---
  if (arq === 'GESTORA_SEGURADORA') {
    const isSeguro = String(item.grupo || '') === 'seguro';
    const ke = clamp(0.084 + 0.52 * (us10y - P.US10Y_NEUTRO) / 100, 0.070, 0.125);
    const pl = Math.max(0, bf.patrimonio_liquido || 0);
    const bvps = pl / acoes;
    const roeObs = clamp(rent.roe != null ? rent.roe : 0.15, 0.06, 0.32);

    if (isSeguro) {
      const roeNorm = clamp(0.55 * Math.min(0.22, roeObs) + 0.45 * 0.15, 0.08, 0.21);
      const epsBase = Math.max(0.5, (0.55 * Math.max(0, (bf.lucro_liquido_ttm || 0) / acoes) + 0.45 * Math.max(0, cons.epsNtm || 0)) - 0.60 * (sbc / acoes));
      const calcSeg = (gUse, multShift) => {
        const pbJ = clamp((roeNorm - 0.025) / Math.max(0.035, ke - 0.025), 0.75, 2.35);
        const mJ = clamp((1 / Math.max(0.055, ke - clamp(gUse, 0, 0.05))) + multShift, 6.5, 13.0);
        return Math.max(1.0, (0.45 * (bvps * pbJ) + 0.55 * (epsBase * (1 + 0.5 * gUse) * mJ)) * haircutCurta);
      };
      const gSeg = clamp(cresc.cresc_lpa_consenso_ntm || 0.06, 0.02, 0.12);
      const vPiso = calcSeg(0.02, -1.8);
      const vJusto = Math.max(vPiso * 1.10, calcSeg(gSeg, 0));
      const vTeto = Math.max(vJusto * 1.16, calcSeg(Math.min(0.14, gSeg + 0.03), +1.8));
      return {
        valorPiso: round(vPiso, 2),
        valorJusto: round(vJusto, 2),
        valorTeto: round(vTeto, 2),
        baseCurta,
        flagsRegua,
        fnValorPorCresc: (gTest) => calcSeg(gTest, 0),
        resumoModelo: `Seguradora Excess-ROE (${(roeNorm * 100).toFixed(1)}% vs Ke ${(ke * 100).toFixed(1)}%, BVPS US$ ${bvps.toFixed(2)})`,
      };
    }

    // Gestoras Alternativas (BX, APO, ARES, OWL, KKR, BAM) — peso contínuo wInsurer (Ativo/Receita), amortização M&A e teto contábil pré-minoritários
    const finRec = reconciliarMetricasFinanceiras(item, P.TAX_CORP);
    const wIns = finRec.wInsurer;
    const ebitAfterTax = finRec.ebitAfterTax;
    const ocfFeeBounded = finRec.ocfFeeBounded;
    const niGaapPos = Math.max(0, finRec.niReconciled != null ? finRec.niReconciled : 0);
    const niInsurer = 0.45 * niGaapPos + 0.55 * ebitAfterTax;
    const ebitAnchorLight = finRec.hasPreMinorityInflation ? Math.min(niGaapPos, ebitAfterTax * 0.85) : (ebitAfterTax * 0.85);
    const niAssetLight = 0.50 * Math.max(niGaapPos, ebitAnchorLight) + 0.50 * Math.max(niGaapPos, ocfFeeBounded, ebitAnchorLight);
    const niClean = wIns * niInsurer + (1 - wIns) * niAssetLight;
    const fwdGross = isNum(cons.epsNtm) ? (cons.epsNtm * acoes) : null;
    const fwdFloor = -0.25 * Math.max(pl, Math.max(1e6, rec));
    const fwdClean = isNum(fwdGross) ? Math.max(fwdFloor, fwdGross - 0.38 * sbc) : niClean;
    const wGaap = 0.28 + 0.20 * wIns;
    const lucroRecSh = Math.max(0.20, (wGaap * niClean + (1 - wGaap) * fwdClean) / acoes);
    const roeEffBase = clamp(isNum(finRec.roeEffective) ? finRec.roeEffective : 0.14, -0.08, 0.34);
    const roeOperCap = 0.28 - 0.14 * wIns;
    const roeOper = pl > 1e8 ? clamp(niClean / pl, -0.05, roeOperCap) : roeEffBase;
    const roeInsurer = clamp(0.55 * roeEffBase + 0.45 * roeOper, -0.05, 0.24);
    const roeLight = clamp(finRec.amortAfterTax > 0 ? Math.max(Math.min(roeEffBase, 0.32), roeOper) : Math.min(roeEffBase, 0.32), -0.05, 0.32);
    const roeSigned = wIns * roeInsurer + (1 - wIns) * roeLight;
    const gYoyGest = clamp(cresc.cresc_receita_yoy != null ? cresc.cresc_receita_yoy : 0.12, 0.0, 0.28);
    const gGest = clamp(0.25 * gYoyGest + 0.38 * (cresc.cresc_receita_consenso_ntm || 0.12) + 0.37 * (cresc.cresc_lpa_consenso_ntm || 0.12), 0.05, 0.23);

    const calcGest = (gUse, multShift) => {
      const mBase = (16.8 + 24 * (gUse - 0.10) + 12.5 * clamp(roeSigned - 0.12, -0.18, 0.20)) * (0.086 / ke) + multShift;
      const mClamped = clamp(mBase, 8.0, 26.5);
      return Math.max(1.0, lucroRecSh * (1 + 0.35 * gUse) * mClamped * (1 + 0.5 * qBonus) * haircutCurta);
    };
    const vPiso = calcGest(Math.max(0.02, 0.55 * gGest), -3.2);
    const vJusto = Math.max(vPiso * 1.12, calcGest(gGest, 0.0));
    const vTeto = Math.max(vJusto * 1.18, calcGest(Math.min(0.27, gGest * 1.25 + 0.02), +2.8));

    return {
      valorPiso: round(vPiso, 2),
      valorJusto: round(vJusto, 2),
      valorTeto: round(vTeto, 2),
      baseCurta,
      flagsRegua,
      fnValorPorCresc: (gTest) => {
        const gU = clamp(gTest, -0.25, 1.50);
        const mUnclamped = Math.max(4.0, (16.8 + 24 * (gU - 0.10) + 12.5 * clamp(roeSigned - 0.12, -0.18, 0.20)) * (0.086 / ke));
        return Math.max(0.50, lucroRecSh * Math.pow(1 + 0.45 * gU, 3) * mUnclamped * (1 + 0.5 * qBonus) * haircutCurta);
      },
      resumoModelo: `Gestora FRE/DE Recorrente ex-SBC (US$ ${lucroRecSh.toFixed(2)}/ação, ROE ${(roeSigned * 100).toFixed(1)}%, g ${(gGest * 100).toFixed(1)}%)`,
    };
  }

  // --- ARQUÉTIPO 4: SOFTWARE SaaS (FCF pós-SBC 10 anos sem distorção ZIRP, calibrado por SBC/qualidade) ---
  if (arq === 'SOFTWARE_SAAS') {
    const recBase = Math.max(1e6, rec);
    const sbcRatio = recBase > 0 ? clamp(sbc / recBase, 0, 1.25) : 0.15;
    const gm = clamp(rent.margem_bruta != null ? rent.margem_bruta : 0.72, 0.20, 0.90);
    const mOp = isNum(rent.margem_operacional) ? rent.margem_operacional * (1 - P.TAX_CORP) : -0.15;
    const mFcfExSbc = isNum(bf.fcf_pos_sbc_ttm) ? (bf.fcf_pos_sbc_ttm / recBase) : mOp;
    const m1 = clamp(0.50 * mOp + 0.50 * mFcfExSbc, -0.85, 0.40);
    // Maior SBC/Receita comprime diretamente a margem limpa atingível na maturidade (ex: AI com SBC > 100% -> m10 próxima de zero/negativa)
    const m10Base = clamp(0.38 * gm - 0.55 * Math.max(0, sbcRatio - 0.12), Math.min(0.02, m1), 0.35);
    const gRaw = 0.45 * (cresc.cresc_receita_yoy || 0.15) + 0.55 * (cresc.cresc_receita_consenso_ntm != null ? cresc.cresc_receita_consenso_ntm : (cresc.cresc_receita_yoy || 0.15));
    const gBase = clamp(gRaw * (1 - 0.18 * cons.dispRec), -0.10, 0.34);
    const waccSw = clamp(waccLayerObj.wacc + 0.002 + 0.008 * rampa(sbcRatio, 0.14, 0.38), 0.064, 0.125);

    const calcSw = (gUse, m10Shift, waccShift, maxGClamp) => {
      const ev = dcf10AnosFluxo({
        rec0: recBase,
        g1: clamp(gUse, -0.25, maxGClamp || 0.60),
        gTerm: P.G_TERMINAL,
        m1,
        m10: clamp(m10Base + m10Shift, -0.10, 0.38),
        wacc: waccSw + waccShift,
        reinvestFrac: 0.15,
        extraDrainYrs1To4: 0,
        terminalCapexRetention: waccLayerObj.termRet,
        fadeDecay: 0.765,
      });
      return Math.max(0.25, ((ev - dl) / acoes) * haircutCurta);
    };

    const vPiso = calcSw(Math.max(-0.05, 0.60 * gBase), -0.035, +0.009, 0.60);
    const vJusto = Math.max(vPiso * 1.08, calcSw(gBase, 0.0, 0.0, 0.60));
    const vTeto = Math.max(vJusto * 1.16, calcSw(Math.min(0.40, gBase * 1.20 + 0.025), +0.03, -0.006, 0.60));

    return {
      valorPiso: round(vPiso, 2),
      valorJusto: round(vJusto, 2),
      valorTeto: round(vTeto, 2),
      baseCurta,
      flagsRegua,
      fnValorPorCresc: (gTest) => calcSw(gTest, 0.0, 0.0, 1.60),
      resumoModelo: `Software DCF 10a FCF pós-SBC (m_limpa ${(m1 * 100).toFixed(1)}%→${(m10Base * 100).toFixed(1)}%, SBC ${(sbcRatio * 100).toFixed(1)}%, g ${(gBase * 100).toFixed(1)}%)`,
    };
  }

  // --- ARQUÉTIPO 5: CÍCLICA DE REVERSÃO (Âncora de Capital Físico Produtivo + Pouso Gradual de 3 Anos + Simetria de Ciclo!) ---
  if (arq === 'CICLICA_REVERSAO') {
    const bucket = subBucketCiclico(item);
    const peer = peerCycleStats[bucket] || PEER_CYCLE_FALLBACKS.FOUNDRY_OSAT;
    const qs = (item.historico_trimestral || []).filter((q) => isNum(q.mo) || isNum(q.mb));
    const hasFullCycle = qs.length >= P.N_TRIS_CICLO_COMPLETO;
    const hasOperatingHistory = hasFullCycle || nAnos >= 3;
    if (!hasFullCycle) flagsRegua.push('HERDOU_CICLO_PARES_' + bucket);

    const ownGmMed = median(qs.map((q) => q.mb).filter((v) => isNum(v) && v > -0.3 && v < 0.92));
    const ownOmMed = median(qs.map((q) => q.mo).filter((v) => isNum(v) && v > -0.4 && v < 0.85));
    const gmCurr = clamp(rent.margem_bruta != null ? rent.margem_bruta : peer.gmCiclo, 0.05, 0.90);
    const omCurr = clamp(rent.margem_operacional != null ? rent.margem_operacional : peer.omCiclo, -0.25, 0.82);
    const roicCyc = clamp(isNum(rent.roic) ? rent.roic : 0.12, -0.10, 0.95);

    const sbcDragCyc = 0.50 * Math.max(0, sbc - 0.02 * rec);

    const isPureCommodity = (bucket === 'MEM_DRAM_HBM' || bucket === 'STORAGE_FLASH_HDD' || bucket === 'COMMODITY_ENERGIA');
    const isSemicapOligopoly = (bucket === 'SEMI_EQUIP_TEST');

    // Capital operacional físico instalado: estritamente invariante a dívida (d(icFisico)/d(Debt) === 0)
    // e expansão produtiva ancorada APENAS em demanda/receita futura auditada (d(icMeioCiclo)/d(CapexBurn) === 0, proibindo "fábricas grátis" por queima de Capex!)
    const icFisico = (isNum(bf.capital_investido) && bf.capital_investido > 0)
      ? bf.capital_investido
      : Math.max(0, (bf.patrimonio_liquido || 0) - Math.max(0, caixa), 6.0 * Math.max(0, bf.da_ttm || 0));
    const capexRitmoCyc = Math.max(bf.capex_ttm || 0, 0.5 * ((bf.capex_runrate_2q || 0) + (bf.capex_ttm || 0)));
    const daCyc = Math.max(0, bf.da_ttm || 0);
    const netCapexAnual = Math.max(0, capexRitmoCyc - daCyc);
    const recGrowthFwd = (isNum(cons.recNtm) && cons.recNtm > rec && rec > 0)
      ? clamp((cons.recNtm / rec) - 1, 0, 0.80)
      : 0;
    const maxCapExp = bucket === 'MEM_DRAM_HBM' ? 0.35 : (isPureCommodity ? 0.10 : 0.24);
    const slopeCapExp = bucket === 'MEM_DRAM_HBM' ? 0.55 : (isPureCommodity ? 0.18 : 0.45);
    const capExpFrac = clamp(slopeCapExp * recGrowthFwd, 0, maxCapExp);
    const deltaIc2a = icFisico * capExpFrac;
    const icMeioCiclo = icFisico + deltaIc2a;
    // Se a queima de Net Capex exceder a expansão produtiva lastreada em receita, deduz o sobrecusto defensivo dos fluxos dos anos 1 e 2
    const excessCapexBurnAnual = Math.max(0, netCapexAnual - Math.max(0.30 * icFisico, 0.90 * deltaIc2a));

    // Lucro operacional visível dos anos 1 e 2 (contínuo em todo o domínio real de cons.e0 e cons.e1, inclusive <= 0, sem salto em zero!)
    const nopatTtmClean = Math.max(0, (bf.nopat_ttm || 0) + 0.75 * (bf.amort_intangiveis_ttm || 0) * (1 - P.TAX_CORP) - sbcDragCyc);
    const cycLossFloor = -0.30 * Math.max(icFisico, rec, 1e8);
    const hasExplicitFwd = Boolean(isNum(cons.e0) || isNum(cons.epsNtm));
    let nopatY1Raw = nopatTtmClean;
    if (isNum(cons.e0)) {
      nopatY1Raw = clamp(cons.e0 * acoes - sbcDragCyc, cycLossFloor, 1e13);
    } else if (isNum(cons.epsNtm)) {
      nopatY1Raw = clamp(cons.epsNtm * acoes - sbcDragCyc, cycLossFloor, 1e13);
    } else if (isNum(cons.recNtm) && cons.recNtm > 0) {
      nopatY1Raw = Math.max(nopatTtmClean, cons.recNtm * clamp(omCurr, 0.04, 0.58) * (1 - P.TAX_CORP) - sbcDragCyc);
    }
    const hasExplicitY2 = isNum(cons.e1);
    const nopatY2Raw = hasExplicitY2 ? clamp(cons.e1 * acoes - sbcDragCyc, cycLossFloor, 1e13) : null;
    const nopatVisForward = hasExplicitFwd
      ? Math.max(0, nopatY1Raw, hasExplicitY2 ? nopatY2Raw : 0)
      : Math.max(nopatTtmClean, nopatY1Raw);
    const nopatPeakVis = Math.max(0.50 * nopatTtmClean, nopatVisForward);

    // Separa continuamente (zero degrau booleano!) vale cíclico temporário (ex: memória em 2023) de deterioração crônica (>= 12T sub-WACC)
    const recent12Mos = qs.slice(-12).map((q) => q.mo).filter(isNum);
    const medRecent12Om = recent12Mos.length >= 8 ? median(recent12Mos) : ownOmMed;
    const maxRecent12Om = recent12Mos.length ? Math.max.apply(null, recent12Mos) : 0;
    const histLenFactor = rampa(qs.length, 8, 12);
    const histMedFactor = isNum(medRecent12Om) ? rampa(medRecent12Om, 0.04, 0.08) : 1.0;
    const histStrength = Math.max(
      isNum(ownOmMed) ? rampa(ownOmMed, 0.11, 0.16) : 0,
      rampa(maxRecent12Om, 0.18, 0.26) * (isNum(medRecent12Om) ? rampa(medRecent12Om, 0.05, 0.09) : 0)
    );
    const roicHistProven = histLenFactor * histMedFactor * histStrength * clamp(Math.max(ownOmMed || 0, 0.16) * 0.72, 0.11, 0.155);
    const roicDem = Math.max(roicCyc, roicHistProven, icFisico > 1e7 ? (nopatPeakVis / icFisico) : roicCyc);

    let gmCiclo, omCiclo, recMeioCiclo, multCiclo, nopatMeioCiclo;

    if (isPureCommodity) {
      // 1. Fabs de Memória (DRAM/HBM), Flash/Nearline Storage e Urânio:
      //    Ancora o meio de ciclo de forma simétrica e contínua no maior entre Capital Físico Produtivo × ROIC de ciclo e Receita de capacidade × margem de ciclo.
      const oligopolyUpgrade = rampa(roicDem, 0.22, 0.50);
      const ownOmFloor = isNum(ownOmMed)
        ? (ownOmMed + oligopolyUpgrade * Math.max(0, 0.78 * peer.omCiclo - ownOmMed))
        : ownOmMed;
      const gmBaseComm = hasFullCycle && isNum(ownGmMed)
        ? clamp(0.60 * ownGmMed + 0.40 * peer.gmCiclo, 0.12, 0.55)
        : peer.gmCiclo;
      const omBaseComm = hasFullCycle && isNum(ownOmFloor)
        ? clamp(0.60 * ownOmFloor + 0.40 * peer.omCiclo, 0.05, 0.30)
        : peer.omCiclo;
      gmCiclo = clamp(gmBaseComm + 0.06 * oligopolyUpgrade, 0.12, 0.56);
      omCiclo = clamp(omBaseComm + 0.045 * oligopolyUpgrade, 0.05, 0.32);

      const cogsFisico = isNum(bf.custo_receita_ttm) && bf.custo_receita_ttm > 0 ? bf.custo_receita_ttm : rec * (1 - gmCurr);
      const volScaleFactor = (isNum(cons.recNtm) && cons.recNtm > rec && rec > 0)
        ? clamp(Math.pow(cons.recNtm / rec, 0.30), 1.0, 1.32)
        : 1.0;
      const capScaleFactor = icFisico > 1e8 ? clamp(icMeioCiclo / icFisico, 1.0, 1.45) : 1.0;
      const cogsMeioCiclo = cogsFisico * volScaleFactor;
      const recCapacidadeCiclo = cogsMeioCiclo / Math.max(0.30, 1 - gmCiclo);
      recMeioCiclo = gmCurr > gmCiclo
        ? clamp(recCapacidadeCiclo, 0.30 * rec, 1.45 * rec)
        : clamp(0.35 * rec + 0.65 * recCapacidadeCiclo, 0.75 * rec, 1.95 * rec);

      const roicCicloComm = clamp(0.065 + 0.105 * rampa(roicDem, 0.08, 0.35), 0.065, 0.170);
      const nopatCapitalComm = Math.max(0, icMeioCiclo * roicCicloComm - sbcDragCyc);
      const nopatMargemComm = Math.max(0, recMeioCiclo * omCiclo * (1 - P.TAX_CORP) - sbcDragCyc);
      nopatMeioCiclo = Math.max(nopatCapitalComm, nopatMargemComm);
      multCiclo = clamp(peer.multCiclo4 * (0.080 / waccBase) * (1 + 0.6 * qBonus), 8.5, 16.5);
    } else if (isSemicapOligopoly) {
      // 2. Oligopólios Fabris & Teste de Semicondutores (AMAT, LRCX, TER, ATEYY vs COHU):
      //    Usa hasOperatingHistory (não pune emissores estrangeiros 20-F c/ nAnos >= 3) e infere escala WFE + ROIC estrutural.
      const moatSemicap = rampa(roicDem, 0.12, 0.36) * rampa(gmCurr, 0.42, 0.55);
      const gmHistBase = hasOperatingHistory && isNum(ownGmMed)
        ? clamp(0.75 * ownGmMed + 0.25 * peer.gmCiclo, 0.35, 0.65)
        : Math.min(isNum(ownGmMed) ? ownGmMed : peer.gmCiclo, peer.gmCiclo);
      const omHistBase = hasOperatingHistory && isNum(ownOmMed)
        ? clamp(0.75 * ownOmMed + 0.25 * peer.omCiclo, 0.12, 0.44)
        : Math.min(isNum(ownOmMed) ? ownOmMed : peer.omCiclo, peer.omCiclo);

      gmCiclo = clamp(gmHistBase + 0.55 * moatSemicap * Math.max(0, Math.min(0.08, gmCurr - gmHistBase)), 0.32, 0.66);
      omCiclo = clamp(omHistBase + 0.60 * moatSemicap * Math.max(0, Math.min(0.10, omCurr - omHistBase)), 0.08, 0.45);

      const recScaleWfe = (isNum(cons.recNtm) && cons.recNtm > rec && rec > 0)
        ? (rec + 0.55 * moatSemicap * Math.min(cons.recNtm - rec, 0.55 * rec))
        : rec;
      const gmAnchorOwn = Math.max(gmCiclo, hasOperatingHistory && isNum(ownGmMed) ? ownGmMed : gmCiclo);
      const excessGmSpike = Math.max(0, gmCurr - (gmAnchorOwn + 0.06));
      const spikeDeflator = excessGmSpike > 0 ? clamp(1 - 1.35 * excessGmSpike, 0.55, 1.0) : 1.0;
      recMeioCiclo = recScaleWfe * spikeDeflator;
      nopatMeioCiclo = Math.max(0, recMeioCiclo * omCiclo * (1 - P.TAX_CORP) - sbcDragCyc);

      const multSemicapBase = 15.6 + 7.2 * moatSemicap + 1.5 * rampa(gmCurr, 0.48, 0.62);
      multCiclo = clamp(multSemicapBase * (0.082 / waccLayerObj.wacc) * (1 + 0.45 * qBonus), 11.5, 24.5);
      if (moatSemicap >= 0.45) flagsRegua.push('OLIGOPOLIO_SEMICAP_ROIC');
    } else {
      // 3. Hardware Corporativo / Servidores / Óptica / Foundry-OSAT (DELL, CLS, FN, AMKR, ASX, LITE, CIEN vs INTC, GFS):
      const qualityHw = rampa(roicDem, 0.11, 0.34);
      gmCiclo = hasOperatingHistory && isNum(ownGmMed)
        ? clamp(0.80 * ownGmMed + 0.20 * peer.gmCiclo, 0.09, 0.50)
        : Math.min(isNum(ownGmMed) ? ownGmMed : peer.gmCiclo, peer.gmCiclo);
      const gmExcessHw = Math.max(0, gmCurr - (gmCiclo + 0.05));
      const omFwdImplied = (isNum(cons.recNtm) && cons.recNtm > 0 && nopatPeakVis > 0)
        ? clamp((nopatPeakVis / (1 - P.TAX_CORP)) / cons.recNtm, omCurr, 0.34)
        : omCurr;
      const omTargetHw = 0.60 * Math.max(0, omCurr) + 0.40 * Math.max(0, omFwdImplied);
      const omOwnBase = hasOperatingHistory && isNum(ownOmMed)
        ? clamp(0.75 * ownOmMed + 0.25 * peer.omCiclo + 0.62 * qualityHw * Math.max(0, Math.min(0.11, omTargetHw - ownOmMed)), 0.04, 0.28)
        : Math.min(isNum(ownOmMed) ? ownOmMed : peer.omCiclo, peer.omCiclo);
      omCiclo = omOwnBase;

      const wBubbleHw = rampa(gmExcessHw, 0.030, 0.130);
      const recNtmBlendHw = (hasOperatingHistory && isNum(cons.recNtm) && cons.recNtm > rec)
        ? (0.45 * rec + 0.55 * Math.min(cons.recNtm, 1.75 * rec))
        : rec;
      const recScaleHw = rec + (1 - 0.65 * wBubbleHw) * (recNtmBlendHw - rec);
      const cogsFisicoHw = isNum(bf.custo_receita_ttm) && bf.custo_receita_ttm > 0 ? bf.custo_receita_ttm : rec * (1 - gmCurr);
      const recCapHw = clamp((cogsFisicoHw / Math.max(0.35, 1 - gmCiclo)) * 1.18, 0.40 * rec, recScaleHw);
      recMeioCiclo = (1 - 0.40 * wBubbleHw) * recScaleHw + (0.40 * wBubbleHw) * recCapHw;

      // Piso de retorno sobre capital produtivo instalado somente quando comprovado por roicDem (protege Capex CoWoS em ASX sem inflar INTC/GFS de baixo ROIC!)
      const roicCicloHw = clamp(0.055 + 0.080 * qualityHw, 0.055, 0.135);
      const nopatCapHw = Math.max(0, icMeioCiclo * roicCicloHw - sbcDragCyc);
      const nopatMargemHw = Math.max(0, recMeioCiclo * omCiclo * (1 - P.TAX_CORP) - sbcDragCyc);
      const capWeightHw = rampa(qualityHw, 0.12, 0.42);
      nopatMeioCiclo = Math.max(nopatMargemHw, capWeightHw * nopatCapHw);

      const multHwBase = peer.multCiclo4 + 3.0 * qualityHw - 2.0 * rampa(0.08 - roicDem, 0.0, 0.10);
      multCiclo = clamp(multHwBase * (0.082 / waccBase) * (1 + 0.5 * qBonus), 8.5, 18.5);
    }

    // Pouso gradual explícito de 3 anos (Decomposição exata: Franquia Perpétua de Meio de Ciclo em t=0 + VPL dos desvios cíclicos anos 1..3 líquidos do Net Capex de expansão)
    // Quando não há consenso forward explícito (ex: replay PIT XBRL no vale de 2023) e o TTM está em vale (< meio de ciclo), amortece a persistência do vale para 1 ano (evita descontar 3 anos futuros de prejuízo já absorvido na dívida líquida!)
    const y1Base = (!hasExplicitFwd && nopatY1Raw < nopatMeioCiclo)
      ? (0.45 * nopatY1Raw + 0.55 * nopatMeioCiclo)
      : nopatY1Raw;
    const y2Base = hasExplicitY2
      ? ((1 - 0.22 * cons.dispRec) * nopatY2Raw + 0.22 * cons.dispRec * nopatMeioCiclo)
      : (y1Base >= nopatMeioCiclo ? (0.58 * y1Base + 0.42 * nopatMeioCiclo) : (0.20 * y1Base + 0.80 * nopatMeioCiclo));
    const y3Base = y2Base >= nopatMeioCiclo
      ? (0.38 * y2Base + 0.62 * nopatMeioCiclo)
      : (0.25 * y2Base + 0.75 * nopatMeioCiclo);

    const adjustCycleDev = (yt, cycKeep) => {
      const dev = yt - nopatMeioCiclo;
      if (dev >= 0) return cycKeep * dev;
      // Em vale cíclico (yt < nopatMeioCiclo), Piso absorve maior arrasto (1.45x) e Teto menor arrasto (0.65x), preservando monotonicidade Piso < Justo < Teto
      const troughMult = clamp(2.0 - cycKeep, 0.65, 1.45);
      return troughMult * dev;
    };

    const pvCycleDeviation = (k1, k2, k3) => {
      const d1 = adjustCycleDev(y1Base, k1);
      const d2 = adjustCycleDev(y2Base, k2);
      const d3 = adjustCycleDev(y3Base, k3);
      // Deduz o investimento de expansão produtiva (deltaIc2a) + eventual sobrecusto de queima de Capex não lastreada em receita (d(VJ)/d(Capex) <= 0!)
      const capProd1 = d1 > 0 && isPureCommodity ? Math.min(0.50 * deltaIc2a, 0.55 * d1) : (d1 > 0 ? Math.min(0.35 * deltaIc2a, 0.45 * d1) : 0);
      const capProd2 = d2 > 0 && isPureCommodity ? Math.min(0.50 * deltaIc2a, 0.55 * d2) : (d2 > 0 ? Math.min(0.35 * deltaIc2a, 0.45 * d2) : 0);
      const overBurn = 0.20 * excessCapexBurnAnual;
      const cf1 = d1 - capProd1 - overBurn;
      const cf2 = d2 - capProd2 - overBurn;
      const cf3 = d3;
      const r1 = cf1 >= 0 ? waccBase : 0.045;
      const r2 = cf2 >= 0 ? waccBase : 0.045;
      const r3 = cf3 >= 0 ? waccBase : 0.045;
      return (cf1 / (1 + r1)) + (cf2 / Math.pow(1 + r2, 2)) + (cf3 / Math.pow(1 + r3, 3));
    };

    const pvDevBase = pvCycleDeviation(1.00, 1.00, 1.00);

    const calcCyc = (multFactor, k1, k2, k3) => {
      const ev = nopatMeioCiclo * (multCiclo * multFactor) + pvCycleDeviation(k1, k2, k3);
      return Math.max(0.50, ((ev - dl) / acoes) * haircutCurta);
    };

    // Piso respeita visibilidade decrescente por horizonte (76% ano 1 em curso, 50% ano 2, 25% ano 3)
    const vPiso = calcCyc(0.78, 0.76, 0.50, 0.25);
    const vJusto = Math.max(vPiso * 1.12, calcCyc(1.00, 1.00, 1.00, 1.00));
    const vTeto = Math.max(vJusto * 1.18, calcCyc(1.26, 1.25, 1.35, 1.45));

    return {
      valorPiso: round(vPiso, 2),
      valorJusto: round(vJusto, 2),
      valorTeto: round(vTeto, 2),
      baseCurta,
      flagsRegua,
      fnValorPorCresc: (gTest) => {
        const gAdj = clamp(gTest, -0.25, 1.60);
        const ev = nopatMeioCiclo * multCiclo * Math.pow(1 + gAdj, 5) + pvDevBase;
        return Math.max(0.50, ((ev - dl) / acoes) * haircutCurta);
      },
      resumoModelo: `Cíclica Estrutural (${bucket}: NOPAT ciclo US$ ${(nopatMeioCiclo / 1e9).toFixed(1)} bi, GM ${(gmCiclo * 100).toFixed(0)}%, OM ${(omCiclo * 100).toFixed(0)}%, ${multCiclo.toFixed(1)}× + pouso 3a)`,
    };
  }

  // --- ARQUÉTIPOS 6 & 7: RAMPA SECULAR DE ESCALA & COMPOUNDER / PLATAFORMA (Com Transição Contínua Anti-Degrau!) ---
  const isGpuCloud = String(item.grupo || '') === 'gpu';
  if (isGpuCloud) {
    const rec0Gpu = (isNum(cons.recNtm) && cons.recNtm > rec && rec > 0)
      ? (0.60 * rec + 0.40 * Math.min(cons.recNtm, rec * 1.85))
      : Math.max(1e6, rec);
    const ebitdaLimpo = Math.max(0, Math.min(bf.ocf_limpo_ttm || 0, bf.ebitda_ttm || (0.30 * rec)));
    const maintGpu = Math.max(bf.da_ttm || 0, 0.25 * rec);
    const nopatGpu = (ebitdaLimpo - maintGpu - sbc) * (1 - P.TAX_CORP);
    const evJusto = Math.max(rec0Gpu * 1.6, nopatGpu > 0 ? nopatGpu * 12 : rec0Gpu * 1.8);
    const eqPiso = Math.max(0.25 * acoes, evJusto * 0.75 - dl);
    const eqJusto = Math.max(eqPiso, evJusto - dl);
    const eqTeto = Math.max(eqJusto * 1.2, evJusto * 1.35 - dl);
    flagsRegua.push('NEOCLOUD_DEPRECIACAO_GPU');
    return {
      valorPiso: round(eqPiso / acoes, 2),
      valorJusto: round(eqJusto / acoes, 2),
      valorTeto: round(eqTeto / acoes, 2),
      baseCurta,
      flagsRegua,
      fnValorPorCresc: (gTest) => {
        const gU = clamp(gTest, -0.25, 1.60);
        const evG = evJusto * Math.pow(1 + gU, 5);
        return Math.max(0.25, (evG - dl) / acoes);
      },
      resumoModelo: `Neocloud GPU: EV ativo US$ ${(evJusto / 1e9).toFixed(1)} bi menos Dívida Líq. c/ arrend. US$ ${(dl / 1e9).toFixed(1)} bi`,
    };
  }

  // Curva A: Rampa Secular Limpa (sem dupla contagem entre avanço NTM de rec0 e g1 do ano 1, e imune a distorção MTM não-operacional em EBITDA)
  const rec0Rampa = (isNum(cons.recNtm) && cons.recNtm > rec && rec > 0)
    ? (0.75 * rec + 0.25 * Math.min(cons.recNtm, rec * 1.70))
    : Math.max(1e6, rec);
  const preStepRampa = (rec > 0 && rec0Rampa > rec) ? (rec0Rampa / rec - 1) : 0;
  const daFisica = Math.max(0.025 * rec, (bf.da_ttm || 0) - (bf.amort_intangiveis_ttm || 0));
  const ebitdaOperRampa = (isNum(bf.ebitda_ttm) && isNum(bf.ebit_ttm))
    ? Math.min(bf.ebitda_ttm, bf.ebit_ttm + Math.max(bf.da_ttm || 0, bf.amort_intangiveis_ttm || 0) + 0.04 * Math.max(0, rec))
    : bf.ebitda_ttm;
  const ebitCashOp = isNum(ebitdaOperRampa) ? (ebitdaOperRampa - daFisica) : ((bf.ebit_ttm || 0) + (bf.amort_intangiveis_ttm || 0));
  const ebitRun = Math.max((bf.ebit_ttm || -1e12) + (bf.amort_intangiveis_ttm || 0), ebitCashOp);
  const mCurrNopat = rec > 0 ? clamp((ebitRun * (1 - P.TAX_CORP)) / rec, -0.10, 0.42) : 0.08;
  const mFwdNopat = (isNum(cons.epsNtm) && cons.epsNtm > 0 && isNum(cons.recNtm) && cons.recNtm > 0)
    ? clamp((cons.epsNtm * acoes - 0.50 * sbc) / cons.recNtm, mCurrNopat, 0.42)
    : mCurrNopat;
  const m1Rampa = clamp(0.50 * Math.max(0.02, mCurrNopat) + 0.50 * mFwdNopat, 0.02, 0.40);

  const gm = clamp(rent.margem_bruta != null ? rent.margem_bruta : 0.48, 0.11, 0.88);
  const sbcRatio = rec > 0 ? clamp(sbc / rec, 0, 0.45) : 0.05;
  const m10Alvo = clamp(0.49 * gm * (1 - P.TAX_CORP) - 0.35 * Math.max(0, sbcRatio - 0.08), Math.max(0.04, m1Rampa * 0.96), 0.39);

  // Amortecimento contínuo de escala (sem degraus em $25B/$80B), amortização do avanço NTM e disciplina Reinvestimento ~ 1/ROIC (evita extrapolar roll-ups de M&A de ROIC baixo como crescimento orgânico gratuito!)
  const scaleDampRampa = 1.0 - 0.24 * rampa(Math.log(Math.max(1e6, rec0Rampa)), Math.log(22e9), Math.log(140e9));
  const gHistR = clamp(cresc.cresc_receita_yoy || 0.18, -0.05, 0.56);
  const gConsR = clamp(cresc.cresc_receita_consenso_ntm != null ? cresc.cresc_receita_consenso_ntm : gHistR, -0.05, 0.56);
  const gRawRampa = (0.35 * gHistR + 0.65 * gConsR) * (1 - 0.20 * cons.dispRec) * scaleDampRampa;
  const gBaseRampa = clamp(gRawRampa - 0.25 * preStepRampa, 0.04, 0.33);
  const capexIntensity = rec > 0 ? clamp((bf.capex_ttm || 0) / rec, 0.03, 0.45) : 0.08;
  const roicRampaObs = clamp(isNum(rent.roic) ? rent.roic : 0.20, 0.06, 0.65);
  const amortRampaRatio = rec > 0 ? clamp((bf.amort_intangiveis_ttm || 0) / rec, 0, 0.15) : 0;
  // Quando crescimento veio de M&A (amortização relevante) com ROIC < 22%, exige reinvestimento proporcional a 1/ROIC e decaimento orgânico mais rápido
  const maLowRoicFactor = rampa(amortRampaRatio, 0.012, 0.032) * rampa(0.24 - roicRampaObs, 0.0, 0.12);
  const reinvCapexBase = clamp(0.19 + 0.38 * Math.max(0, capexIntensity - 0.10), 0.17, 0.40);
  const reinvRampa = clamp(reinvCapexBase + 0.14 * maLowRoicFactor, 0.17, 0.42);
  const fadeDecayRampa = 0.748 - 0.055 * maLowRoicFactor;

  const calcRampa = (gUse, m10Shift, waccShift, maxGClamp) => {
    const ev = dcf10AnosFluxo({
      rec0: rec0Rampa,
      g1: clamp(gUse, -0.25, maxGClamp || 0.60),
      gTerm: P.G_TERMINAL,
      m1: m1Rampa,
      m10: clamp(m10Alvo + m10Shift, 0.04, 0.40),
      wacc: waccLayerObj.wacc + 0.0040 + waccShift,
      reinvestFrac: reinvRampa,
      extraDrainYrs1To4: 0,
      terminalCapexRetention: waccLayerObj.termRet,
      fadeDecay: fadeDecayRampa,
    });
    return Math.max(1.0, ((ev - dl) / acoes) * (1 + 0.35 * qBonus) * haircutCurta);
  };

  // Curva B: Compounder / Plataforma — SEM tripla penalização de Capex!
  //   1) `NOPAT` já descontou `D&A` (reposição) e `SBC` contábil;
  //   2) `reinvestNormal` no DCF já desconta o Capex líquido de expansão compatível com `g / ROIC`;
  //   3) `hyperCapexDrainAnual` penaliza APENAS o excesso de Capex/SBC NÃO coberto por `reinvestNormal`
  //      e NÃO comprovado em conversão de FCF pós-SBC (ex: META com Capex+SBC >60% da receita e FCF pós-SBC esmagado, ou ORCL),
  //      sem punir em triplicidade plataformas mistas varejo+cloud (AMZN) nem franquias de alto ROIC e FCF robusto (MSFT, GOOGL).
  const recBase = Math.max(1e6, rec);
  const amortAddComp = 0.75 * (bf.amort_intangiveis_ttm || 0) * (1 - P.TAX_CORP);
  const nopatGaapBase = isNum(bf.nopat_ttm) ? bf.nopat_ttm : (bf.lucro_liquido_ttm || 0);
  // Em plataformas mistas físicas+cloud c/ D&A acelerada acima de 5.5% da receita (ex: AMZN), reconcilia de forma contínua (sem degrau e sem MTM não-operacional de lucro_liquido_ttm!)
  const daValComp = Math.max(0, bf.da_ttm || 0);
  const excessDaUsd = Math.max(0, daValComp - 0.055 * recBase);
  const opCashCeiling = isNum(bf.ocf_limpo_ttm) ? ((bf.ocf_limpo_ttm - 0.50 * sbc) * 0.72) : nopatGaapBase;
  const opNopatReconciled = Math.min(nopatGaapBase + 0.48 * excessDaUsd * (1 - P.TAX_CORP), opCashCeiling);
  const nopatTtm = Math.max(nopatGaapBase, opNopatReconciled) + amortAddComp;
  const nopatFwd = isNum(cons.epsNtm) ? Math.max(-0.15 * recBase, cons.epsNtm * acoes - 0.38 * sbc) : nopatTtm;
  const nopatAnchor = Math.max(0.03 * recBase, 0.45 * nopatTtm + 0.55 * nopatFwd);
  const m1Comp = clamp(nopatAnchor / recBase, 0.05, 0.48);

  const capexRitmo = Math.max(bf.capex_ttm || 0, 0.65 * (bf.capex_runrate_2q || 0) + 0.35 * (bf.capex_ttm || 0));
  const fcfPosSbcRitmo = (bf.ocf_limpo_ttm != null) ? (bf.ocf_limpo_ttm - capexRitmo - sbc) : nopatTtm;
  const roicObs = clamp(rent.roic != null ? rent.roic : 0.20, 0.06, 0.60);
  const capexSobreRec = recBase > 0 ? (capexRitmo / recBase) : 0.08;
  const sbcSobreRec = recBase > 0 ? (sbc / recBase) : 0.03;

  const waccCompBase = waccLayerObj.wacc + 0.003;
  const ocfMarginComp = (recBase > 0 && isNum(bf.ocf_limpo_ttm)) ? (bf.ocf_limpo_ttm / recBase) : 0;
  const roicEffComp = Math.max(roicObs, 0.12 + 0.08 * rampa(ocfMarginComp, 0.14, 0.24));
  const reinvestNormal = clamp(0.19 * (0.22 / clamp(roicEffComp, 0.13, 0.40)), 0.13, 0.31);

  const nopatRawTtm = nopatGaapBase;
  const conversaoFcf = nopatRawTtm > 0 ? clamp(fcfPosSbcRitmo / nopatRawTtm, -1.8, 1.15) : 0.5;
  const fcfModeloNormal = nopatAnchor * (1 - reinvestNormal);
  const excessoNaoCoberto = Math.max(0, fcfModeloNormal - fcfPosSbcRitmo);

  let hyperCapexDrainAnual = 0;
  let termCapexRet = waccLayerObj.termRet;
  const blend = calcularPesoTransicaoPlataforma(item);
  if (excessoNaoCoberto > 0 && nopatRawTtm > 0) {
    // Crédito de ROIC exige comprovação mínima de conversão em FCF pós-SBC (se FCF pós-SBC colapsou a <=0 como em META/ORCL, ROIC pretérito não isenta!)
    const escalaComprovacaoFcf = clamp(conversaoFcf / 0.38, 0.05, 1.0);
    const creditoRoic = clamp((roicObs - waccCompBase) / 0.18, 0.0, 0.65) * escalaComprovacaoFcf;
    // Intensidade estrutural de sobrecarga (Capex + 1.6x SBC sobre receita): 0% para varejo+cloud (AMZN ~33%), plena para corrida defensiva GPUs+SBC (META ~67%, ORCL >140%)
    const intensidadeSobrecarga = rampa(capexSobreRec + 1.6 * sbcSobreRec, 0.36, 0.60);
    hyperCapexDrainAnual = excessoNaoCoberto * (1 - creditoRoic) * (1.05 * intensidadeSobrecarga);
    const sobrecargaPerpetua = rampa(intensidadeSobrecarga, 0.60, 1.00);
    if (sobrecargaPerpetua > 0) {
      termCapexRet = clamp(termCapexRet + 0.12 * sobrecargaPerpetua * (1 - creditoRoic), 0.125, 0.29);
    }
    if (blend.wPlatform >= 0.50 && hyperCapexDrainAnual > 0.15 * nopatRawTtm && intensidadeSobrecarga >= 0.50) {
      flagsRegua.push('PENALIDADE_HIPER_CAPEX_FCF');
    }
  }

  // Lei dos grandes números contínua
  const megaScaleDamp = 1.0 - 0.28 * rampa(Math.log(recBase), Math.log(85e9), Math.log(500e9));
  const gHistC = clamp(cresc.cresc_receita_yoy || 0.10, -0.05, 0.45);
  const gConsC = clamp(cresc.cresc_receita_consenso_ntm != null ? cresc.cresc_receita_consenso_ntm : gHistC, -0.05, 0.45);
  const gBaseComp = clamp((0.35 * gHistC + 0.65 * gConsC) * (1 - 0.16 * cons.dispRec) * megaScaleDamp, 0.03, 0.24);

  const calcComp = (gUse, mShift, waccShift, drainMult, maxGClamp) => {
    const mUse = clamp(m1Comp + mShift, 0.035, 0.50);
    // Convergência suave na maturidade sem piso fantasma de 8% em distribuidores/empreiteiras de margem bruta baixa (GM 13%..22%)
    const mPotencialGm = clamp(0.33 * gm, 0.035, 0.35);
    const m10Comp = clamp(0.68 * mUse + 0.32 * Math.max(mUse * 0.88, mPotencialGm) - 0.25 * Math.max(0, sbcSobreRec - 0.07), 0.035, 0.42);
    const ev = dcf10AnosFluxo({
      rec0: recBase,
      g1: clamp(gUse, -0.25, maxGClamp || 0.55),
      gTerm: P.G_TERMINAL,
      m1: mUse,
      m10: m10Comp,
      wacc: waccCompBase + waccShift,
      reinvestFrac: reinvestNormal,
      extraDrainYrs1To4: hyperCapexDrainAnual * drainMult,
      terminalCapexRetention: termCapexRet,
      fadeDecay: 0.748,
    });
    return Math.max(0.50, ((ev - dl) / acoes) * (1 + 0.35 * qBonus) * haircutCurta);
  };

  const wP = blend.wPlatform;
  const wR = blend.wRampa;
  if (wP > 0.02 && wR > 0.02) {
    flagsRegua.push('TRANSICAO_SUAVE_RAMPA_PLATAFORMA');
  }

  const vPisoR = calcRampa(Math.max(0.02, 0.50 * gBaseRampa), -0.038, +0.011, 0.60);
  const vJustoR = Math.max(vPisoR * 1.12, calcRampa(gBaseRampa, 0.0, 0.0, 0.60));
  const vTetoR = Math.max(vJustoR * 1.18, calcRampa(Math.min(0.40, gBaseRampa * 1.22 + 0.02), +0.025, -0.006, 0.60));

  const vPisoC = calcComp(Math.max(0.02, 0.52 * gBaseComp), -0.042, +0.012, 1.15, 0.55);
  const vJustoC = Math.max(vPisoC * 1.10, calcComp(gBaseComp, 0.0, 0.0, 1.00, 0.55));
  const vTetoC = Math.max(vJustoC * 1.16, calcComp(Math.min(0.30, gBaseComp * 1.20 + 0.02), +0.018, -0.005, 0.75, 0.55));

  const vPiso = wR * vPisoR + wP * vPisoC;
  const vJusto = Math.max(vPiso * 1.10, wR * vJustoR + wP * vJustoC);
  const vTeto = Math.max(vJusto * 1.16, wR * vTetoR + wP * vTetoC);

  const resumoModelo = arq === 'RAMPA_SECULAR_ESCALA'
    ? `Rampa Secular DCF 10a (NOPAT ${(m1Rampa * 100).toFixed(1)}%→${(m10Alvo * 100).toFixed(1)}%, g ${(gBaseRampa * 100).toFixed(1)}%${wP > 0.05 ? `, blend ${(wP * 100).toFixed(0)}% plat.` : ', s/ punir escala'})`
    : `Compounder DCF 10a (NOPAT ${(m1Comp * 100).toFixed(1)}%, conv. FCF pós-SBC ${(conversaoFcf * 100).toFixed(0)}%, g ${(gBaseComp * 100).toFixed(1)}%)`;

  return {
    valorPiso: round(vPiso, 2),
    valorJusto: round(vJusto, 2),
    valorTeto: round(vTeto, 2),
    baseCurta,
    flagsRegua,
    fnValorPorCresc: (gTest) => (wR * calcRampa(gTest, 0.0, 0.0, 1.60) + wP * calcComp(gTest, 0.0, 0.0, 1.00, 1.60)),
    resumoModelo,
  };
}

// ------------------------------------------------------------------ 6. Trava de Estabilidade Trimestral (~90d) + 2 Gatilhos Extraordinários
function extrairUltimoFilingMaterial(tk, item, syncTk, fatosTk, evalDateIso) {
  const evalCut = String(evalDateIso || '2026-12-23').slice(0, 10);
  const syncFiled = (syncTk && syncTk.ult_fin_filed && String(syncTk.ult_fin_filed).slice(0, 10) <= evalCut)
    ? String(syncTk.ult_fin_filed).slice(0, 10)
    : null;
  const baseDate = syncFiled || String(item.ult_trimestre_iso || evalCut).slice(0, 10);
  let best = {
    form: (syncFiled && syncTk && syncTk.ult_fin_form) || '10-Q',
    date: baseDate <= evalCut ? baseDate : evalCut,
    acc: (syncFiled && syncTk && syncTk.ult_fin_acc) || `q_${tk}_${item.ult_trimestre_iso || 'base'}`,
    isMaterial: true,
  };

  for (const f of (fatosTk || [])) {
    if (!f) continue;
    const fm = String(f.form || '').trim().toUpperCase();
    const dt = String(f.data || '').slice(0, 10);
    if (!dt || dt > evalCut) continue;
    const blob = `${f.titulo || ''} ${f.resumo || ''}`;
    let mat = MATERIAL_SEC_FORMS.has(fm);
    if (!mat && (fm === '8-K' || fm === '8-K/A')) {
      mat = MATERIAL_8K_ITEMS.some((code) => blob.includes(code)) || f.impacto === 'AMEACA_TESE' || f.impacto === 'RESULTADO_8K';
    }
    if (!mat && (fm === '6-K' || fm === '6-K/A')) {
      mat = /earnings|financial|results|guidance|quarter|receita|balan[cç]o/i.test(blob);
    }
    if (mat && dt > best.date) {
      best = { form: fm, date: dt, acc: f.id || `${fm}_${dt}`, isMaterial: true };
    }
  }
  return best;
}

function resolverTravaTrimestral90d(tk, item, reguaCalculada, us10yAtual, evalDateIso, ancoraAnterior, syncTk, fatosTk, P) {
  const ultFiling = extrairUltimoFilingMaterial(tk, item, syncTk, fatosTk, evalDateIso);
  const curQuarter = item.ult_trimestre_iso || '2026-09-30';

  if (!ancoraAnterior || !isNum(ancoraAnterior.valorJusto)) {
    return {
      travaAtiva: true,
      destravou: false,
      motivoDestravamento: 'ANCORA_INICIAL_CRIADA',
      diasDesdeAncora: 0,
      ancora: {
        anchor_quarter: curQuarter,
        anchor_date: evalDateIso,
        anchor_filing_acc: ultFiling.acc,
        anchor_filing_date: ultFiling.date,
        anchor_us10y: round(us10yAtual, 4),
        valorPiso: reguaCalculada.valorPiso,
        valorJusto: reguaCalculada.valorJusto,
        valorTeto: reguaCalculada.valorTeto,
      },
    };
  }

  const dias = daysBetween(ancoraAnterior.anchor_date, evalDateIso);
  const deltaUs10y = Math.abs(us10yAtual - ancoraAnterior.anchor_us10y);

  // Gatilho Extraordinário 1: Novo filing material na SEC ou novo trimestre reportado
  const novoTrimestre = Boolean(curQuarter && ancoraAnterior.anchor_quarter && curQuarter > ancoraAnterior.anchor_quarter);
  const novoFilingSec = Boolean(
    ultFiling.isMaterial &&
    ultFiling.acc !== ancoraAnterior.anchor_filing_acc &&
    ultFiling.date > (ancoraAnterior.anchor_filing_date || ancoraAnterior.anchor_date)
  );

  // Gatilho Extraordinário 2: Choque no juro longo |ΔUS10Y| >= 0.50 p.p.
  const choqueJuro = deltaUs10y >= P.CHOQUE_US10Y_DESTRAVA_PP - 1e-9;

  // Expiração natural da janela trimestral (~90 dias)
  const expirou90d = dias >= P.TRAVA_TRIMESTRAL_DIAS;

  if (novoTrimestre || novoFilingSec || choqueJuro || expirou90d) {
    let motivo = 'EXPIRACAO_TRIMESTRAL_90D';
    if (novoTrimestre || novoFilingSec) motivo = 'GATILHO_1_NOVO_FILING_SEC';
    else if (choqueJuro) motivo = 'GATILHO_2_CHOQUE_US10Y_50BPS';

    return {
      travaAtiva: false,
      destravou: true,
      motivoDestravamento: motivo,
      diasDesdeAncora: dias,
      ancora: {
        anchor_quarter: curQuarter,
        anchor_date: evalDateIso,
        anchor_filing_acc: ultFiling.acc,
        anchor_filing_date: ultFiling.date,
        anchor_us10y: round(us10yAtual, 4),
        valorPiso: reguaCalculada.valorPiso,
        valorJusto: reguaCalculada.valorJusto,
        valorTeto: reguaCalculada.valorTeto,
      },
    };
  }

  // Permanece 100% CONGELADA na âncora trimestral!
  return {
    travaAtiva: true,
    destravou: false,
    motivoDestravamento: null,
    diasDesdeAncora: dias,
    ancora: {
      anchor_quarter: ancoraAnterior.anchor_quarter,
      anchor_date: ancoraAnterior.anchor_date,
      anchor_filing_acc: ancoraAnterior.anchor_filing_acc,
      anchor_filing_date: ancoraAnterior.anchor_filing_date,
      anchor_us10y: ancoraAnterior.anchor_us10y,
      valorPiso: ancoraAnterior.valorPiso,
      valorJusto: ancoraAnterior.valorJusto,
      valorTeto: ancoraAnterior.valorTeto,
    },
  };
}

// ------------------------------------------------------------------ 7. Comparação Preço × Régua + DCF Reverso + Risco Vol 60d
function resolverDcfReverso(preco, fnValorPorCresc) {
  if (!isNum(preco) || preco <= 0 || typeof fnValorPorCresc !== 'function') return null;
  const lo = -0.25, hi = 1.50;
  const fLo = fnValorPorCresc(lo);
  const fHi = fnValorPorCresc(hi);
  // Se fHi <= fLo (margem unitária estruturalmente negativa em que crescer destrói valor), não existe taxa de crescimento que justifique múltiplo positivo
  if (!isNum(fLo) || !isNum(fHi) || fHi <= fLo + 1e-6) return null;
  if (preco <= fLo) return round(lo, 4);
  if (preco >= fHi) return round(hi, 4);
  let a = lo, b = hi;
  for (let k = 0; k < 54; k++) {
    const mid = 0.5 * (a + b);
    if (fnValorPorCresc(mid) < preco) a = mid;
    else b = mid;
  }
  return round(0.5 * (a + b), 4);
}

function calcularAssimetriaEst90d(px, vPiso, vJusto, vTeto, vetado) {
  const pSobreTetoRaw = (isNum(px) && isNum(vTeto) && vTeto > 0) ? round(px / vTeto, 3) : null;
  if (vetado || !isNum(px) || px <= 0 || !isNum(vPiso) || !isNum(vJusto) || !isNum(vTeto) || vTeto <= 0) {
    return {
      assimetria90d: null,
      pSobreTeto: pSobreTetoRaw,
      ganhoPotencialPct: null,
      riscoEstruturalPct: null,
    };
  }
  const ganhoUsd = Math.max(0, vTeto - px);
  const riscoMinUsd = Math.max(0.15 * px, 0.25 * Math.max(0.01, vJusto - vPiso));
  const riscoUsd = Math.max(px - vPiso, riscoMinUsd);
  const assimetria90d = riscoUsd > 0 ? round(ganhoUsd / riscoUsd, 2) : 0;
  return {
    assimetria90d,
    pSobreTeto: pSobreTetoRaw,
    ganhoPotencialPct: round((ganhoUsd / px) * 100, 1),
    riscoEstruturalPct: round((riscoUsd / px) * 100, 1),
  };
}

function compararPrecoEDimensionarRisco(item, ancora, reguaCalc, solvObj, rfObj, arq, precoSnapshotBase) {
  const px = item.preco_alinhado;
  const vPiso = ancora.valorPiso;
  const vJusto = ancora.valorJusto;
  const vTeto = ancora.valorTeto;
  const val = (item.indicadores_33 || {}).valuation || {};
  const caixa = (item.indicadores_33 || {}).caixa_fluxo || {};
  const qual = (item.indicadores_33 || {}).qualidade_risco_retorno || {};

  const pSobreJusto = (isNum(px) && isNum(vJusto) && vJusto > 0) ? round(px / vJusto, 4) : null;
  const descontoJustoPct = isNum(pSobreJusto) ? round((1 - pSobreJusto) * 100, 2) : null;

  let zonaRegua = 'SEM_PRECO';
  let posFaixaPct = null;
  if (isNum(px) && isNum(vPiso) && isNum(vJusto) && isNum(vTeto) && vJusto > 0) {
    if (px <= vPiso) {
      zonaRegua = 'ABAIXO_DO_PISO';
      posFaixaPct = round(((px / Math.max(0.01, vPiso)) - 1) * 100, 1);
    } else if (px <= vJusto) {
      zonaRegua = 'DESCONTO_PISO_ATE_JUSTO';
      posFaixaPct = round(((px - vPiso) / Math.max(0.01, vJusto - vPiso)) * 100, 1);
    } else if (px <= vTeto) {
      zonaRegua = 'PRECIFICADA_JUSTO_ATE_TETO';
      posFaixaPct = round(100 + ((px - vJusto) / Math.max(0.01, vTeto - vJusto)) * 100, 1);
    } else {
      zonaRegua = 'ESTICADA_ACIMA_DO_TETO';
      posFaixaPct = round(200 + ((px / Math.max(0.01, vTeto)) - 1) * 100, 1);
    }
  }

  // Alinha curva do DCF Reverso à âncora trimestral congelada caso a trava de 90 dias esteja retendo um valor anterior
  const lockScale = (isNum(vJusto) && isNum(reguaCalc.valorJusto) && reguaCalc.valorJusto > 0)
    ? (vJusto / reguaCalc.valorJusto)
    : 1.0;
  const fnAnchored = typeof reguaCalc.fnValorPorCresc === 'function'
    ? ((gTest) => reguaCalc.fnValorPorCresc(gTest) * lockScale)
    : null;
  const dcfReversoCresc = resolverDcfReverso(px, fnAnchored);
  const dcfGridGs = [-0.20, -0.05, 0.05, 0.15, 0.25, 0.40, 0.70, 1.20];
  const rawPts = typeof fnAnchored === 'function'
    ? dcfGridGs.map((g) => [g, round(fnAnchored(g), 2)]).filter((p) => isNum(p[1]))
    : null;
  const isMonotoneIncreasingPts = Array.isArray(rawPts) && rawPts.length >= 2 &&
    rawPts[rawPts.length - 1][1] > rawPts[0][1] + 1e-6 &&
    rawPts.every((p, idx) => idx === 0 || p[1] >= rawPts[idx - 1][1] - 1e-6);
  const dcfCurvePts = isMonotoneIncreasingPts ? rawPts : null;

  // Pilar 6: Score de Valuation Multi-Critério (reescala P/L, PEG e FCF Yield dinamicamente quando o preço varia!)
  const pxScale = (isNum(px) && px > 0 && isNum(precoSnapshotBase) && precoSnapshotBase > 0) ? (px / precoSnapshotBase) : 1.0;
  const peLive = isNum(val.pl_ajustado) ? (val.pl_ajustado * pxScale) : null;
  const pegLive = isNum(val.peg_ratio) ? (val.peg_ratio * pxScale) : null;
  const fcfYLive = isNum(caixa.fcf_pos_sbc_yield) ? (caixa.fcf_pos_sbc_yield / pxScale) : null;

  const sRegua = isNum(pSobreJusto) ? rampa(pSobreJusto, 1.85, 0.65) : 0.4;
  const sPe = isNum(peLive) ? rampa(peLive, 42, 12) : sRegua;
  const sPeg = isNum(pegLive) ? rampa(pegLive, 2.8, 0.8) : sRegua;
  const sFcfY = isNum(fcfYLive) ? rampa(fcfYLive, -0.01, 0.065) : sRegua;
  const pilarValuation = round(100 * (0.50 * sRegua + 0.20 * sPe + 0.15 * sPeg + 0.15 * sFcfY), 1);

  // Dimensionamento de Risco por Volatilidade 60d + Travas de Solvência / SEC Red Flags
  const vol60 = isNum(qual.volatilidade_60d) ? qual.volatilidade_60d : 0.42;
  // Alvo de contribuição de risco: papel c/ vol 30% -> teto ~8%; vol 60% -> teto ~4%; vol 90% -> teto ~2.7%
  let pesoMaxPct = clamp((0.30 / Math.max(0.18, vol60)) * 8.0, 1.5, 10.0);
  if (solvObj.status === 'VETO_SOLVENCIA' || rfObj.quarentenaSec) {
    pesoMaxPct = 0.0;
  } else {
    if (solvObj.status === 'ATENCAO') pesoMaxPct = Math.min(pesoMaxPct, 3.0);
    if (rfObj.temTetoExposicao) pesoMaxPct = Math.min(pesoMaxPct, 4.0);
    if (arq === 'PRE_RECEITA_OPCAO') pesoMaxPct = Math.min(pesoMaxPct, 1.5);
    if (reguaCalc.baseCurta) pesoMaxPct = Math.min(pesoMaxPct, 4.0);
  }

  const vetadoAssim = solvObj.status === 'VETO_SOLVENCIA' || rfObj.quarentenaSec || arq === 'PRE_RECEITA_OPCAO';
  const assimObj = calcularAssimetriaEst90d(px, vPiso, vJusto, vTeto, vetadoAssim);

  return {
    pSobreJusto,
    descontoJustoPct,
    zonaRegua,
    posFaixaPct,
    assimetria90d: assimObj.assimetria90d,
    pSobreTeto: assimObj.pSobreTeto,
    ganhoPotencialPct: assimObj.ganhoPotencialPct,
    riscoEstruturalPct: assimObj.riscoEstruturalPct,
    dcfReversoCrescImplicito: dcfReversoCresc,
    dcfCurvePts,
    pilarValuation,
    volatilidade60d: round(vol60, 4),
    beta: qual.beta,
    pesoMaxSugeridoPct: round(pesoMaxPct, 2),
  };
}

// ------------------------------------------------------------------ 8. API Principal do Motor Multi-Critério
function avaliarUniversoMultiCriterio(inputs, opts) {
  const o = opts || {};
  const P = Object.assign({}, PARAMS, o.params || {});
  const metricasDoc = inputs.metricasDoc || {};
  const porTicker = metricasDoc.por_ticker || {};
  const universeDoc = inputs.universeDoc || {};
  const fatosDoc = inputs.fatosDoc || {};
  const revisoesDoc = inputs.revisoesDoc || {};
  const syncDoc = inputs.syncDoc || {};
  const ancorasAnteriores = o.ancorasAnteriores || {};

  const us10yRaw = isNum(o.us10yOverride)
    ? o.us10yOverride
    : (isNum(metricasDoc.juro10_referencia) ? metricasDoc.juro10_referencia : (Number(universeDoc.juro10) || 4.5));
  const us10y = clamp(isNum(us10yRaw) ? us10yRaw : 4.5, 0.25, 18.0);
  const evalDateIso = o.evalDateIso || '2026-12-23';

  const ubMap = {};
  for (const g of (universeDoc.layers || [])) {
    for (const p of (g.papeis || [])) ubMap[p.tk] = p;
  }

  const fatosByTk = {};
  for (const f of (fatosDoc.fatos || [])) {
    if (f && f.tk) {
      fatosByTk[f.tk] = fatosByTk[f.tk] || [];
      fatosByTk[f.tk].push(f);
    }
  }
  const revisoesMap = (revisoesDoc && revisoesDoc.por_ticker) || {};
  const syncMap = (syncDoc && syncDoc.por_ticker) || {};
  const eventos502Map = metricasDoc.eventos_sec_502_enriquecidos || {};

  // Passo A: Estatísticas simétricas de ciclo por sublayer (100% sem preço)
  const peerCycleStats = calcularEstatisticasParesCiclo(porTicker, ubMap, P);

  const resultados = {};
  for (const tk of Object.keys(porTicker)) {
    const itemOriginal = porTicker[tk];
    // Se houver choque de preço para teste de invariância, clona apenas o preço externo sem jamais tocar nos fundamentos
    const item = o.priceOverrides && isNum(o.priceOverrides[tk])
      ? Object.assign({}, itemOriginal, { preco_alinhado: o.priceOverrides[tk] })
      : itemOriginal;

    const arq = classificarArquetipo(item, ubMap[tk]);
    const solvObj = avaliarPortaoSolvencia(item, arq);
    const rfObj = detectar6RedFlagsSec(item, fatosByTk[tk], revisoesMap[tk], arq, evalDateIso, eventos502Map, syncMap[tk] || null);
    const qualObj = calcularScoreQualidadeMultiCriterio(item, arq, solvObj);
    const reguaCalc = calcularReguaIntrinsica(item, ubMap[tk], arq, qualObj, peerCycleStats, us10y, P);

    const travaObj = resolverTravaTrimestral90d(
      tk,
      item,
      reguaCalc,
      us10y,
      evalDateIso,
      ancorasAnteriores[tk] || null,
      syncMap[tk] || null,
      fatosByTk[tk] || [],
      P
    );

    const compPreco = compararPrecoEDimensionarRisco(item, travaObj.ancora, reguaCalc, solvObj, rfObj, arq, itemOriginal.preco_alinhado);

    resultados[tk] = {
      tk,
      nome: item.nome,
      layer: item.layer,
      sub: item.sub,
      arquetipo: arq,
      preco: item.preco_alinhado,
      precoData: item.preco_data,
      valorPiso: travaObj.ancora.valorPiso,
      valorJusto: travaObj.ancora.valorJusto,
      valorTeto: travaObj.ancora.valorTeto,
      travaTrimestral: {
        ativa: travaObj.travaAtiva,
        destravou: travaObj.destravou,
        motivoDestravamento: travaObj.motivoDestravamento,
        diasDesdeAncora: travaObj.diasDesdeAncora,
        anchorQuarter: travaObj.ancora.anchor_quarter,
        anchorUs10y: travaObj.ancora.anchor_us10y,
        anchorFilingAcc: travaObj.ancora.anchor_filing_acc,
      },
      ancoraPersistencia: travaObj.ancora,
      portaoSolvencia: solvObj.status,
      notaSolvencia: solvObj.nota,
      motivoSolvencia: solvObj.motivo,
      quarentenaSec: rfObj.quarentenaSec,
      temTetoExposicaoSec: rfObj.temTetoExposicao,
      redFlagsAtivos: rfObj.redFlags,
      notasInformativasSec: rfObj.notasInformativas || [],
      scoreQualidadeFundamental: qualObj.scoreQualidade,
      pilaresQualidade: qualObj.pilares,
      baseCurta: reguaCalc.baseCurta,
      flagsRegua: reguaCalc.flagsRegua,
      resumoModelo: reguaCalc.resumoModelo,
      comparacaoPreco: compPreco,
    };
  }

  return {
    evalDateIso,
    us10y,
    peerCycleStats,
    byTk: resultados,
  };
}

// ------------------------------------------------------------------ 9. Geometria Unificada da Nova Carbon Matrix (Posição = Zona = Cor) & Vereditos
const ARQUETIPO_CURTO = Object.freeze({
  COMPOUNDER_PLATAFORMA: 'CMP',
  RAMPA_SECULAR_ESCALA: 'RMP',
  CICLICA_REVERSAO: 'CIC',
  SOFTWARE_SAAS: 'SaaS',
  REIT_DATACENTER: 'REIT',
  GESTORA_SEGURADORA: 'FIN',
  PRE_RECEITA_OPCAO: 'OPÇ',
});

const ARQUETIPO_LABEL = Object.freeze({
  COMPOUNDER_PLATAFORMA: 'Compounder / Plataforma',
  RAMPA_SECULAR_ESCALA: 'Rampa Secular de Escala',
  CICLICA_REVERSAO: 'Cíclica Simétrica',
  SOFTWARE_SAAS: 'Software B2B / SaaS',
  REIT_DATACENTER: 'REIT de Datacenter (AFFO)',
  GESTORA_SEGURADORA: 'Gestora / Seguradora',
  PRE_RECEITA_OPCAO: 'Pré-Receita / Opção',
});

function computeOperationalVerdictMC(fEv, tec1W, tatico) {
  const f = fEv || {};
  const t = tec1W || {};
  const st = tatico || {};
  const px = isNum(t.close) ? t.close : f.preco;
  const vJusto = f.valorJusto;
  const vTeto = f.valorTeto;
  const s2b = st.sinal2bForaCarteira || 'AGUARDAR PISO';
  const sCart = st.sinalConsolidadoEmCarteira || 'MANTER SOB VIGILÂNCIA';
  const fase = t.fase2d || 'HIST_CURTO';
  const c1w = t.candles1W || {};

  if (f.portaoSolvencia === 'VETO_SOLVENCIA' || s2b.startsWith('VETADO')) {
    return {
      vereditoOp: 'VETADO',
      quad: 'VETO_QUARENTENA',
      subQuad: 'VETO_SOLVENCIA',
      familiaCor: 'vermelho',
      painelLateral: true,
      markerTipo: 'VETO_SOLVENCIA_X',
    };
  }
  if (f.quarentenaSec || s2b.startsWith('QUARENTENA SEC')) {
    return {
      vereditoOp: 'QUARENTENA SEC',
      quad: 'VETO_QUARENTENA',
      subQuad: 'QUARENTENA_SEC',
      familiaCor: 'vermelho',
      painelLateral: true,
      markerTipo: 'QUARENTENA_SEC_X',
    };
  }
  if (f.arquetipo === 'PRE_RECEITA_OPCAO' || s2b.startsWith('OPÇÃO PRÉ-RECEITA')) {
    return {
      vereditoOp: 'OPÇÃO',
      quad: 'VETO_QUARENTENA',
      subQuad: 'OPCAO_PRE_RECEITA',
      familiaCor: 'roxo',
      painelLateral: true,
      markerTipo: 'OPCAO_DIAMANTE_ROXO',
    };
  }
  if (s2b === 'COMPRA CONFIRMADA (FASE 2)') {
    return {
      vereditoOp: 'COMPRA · FASE 2',
      quad: 'NOBRE',
      subQuad: 'COMPRA_FASE2',
      familiaCor: 'verde',
      painelLateral: false,
      markerTipo: 'COMPRA_FASE2_VERDE',
    };
  }
  if (s2b === 'GATILHO TÁTICO EM PISO INSTITUCIONAL') {
    return {
      vereditoOp: 'DEFESA SUPORTE 1W',
      quad: 'NOBRE',
      subQuad: 'GATILHO_PISO_1W',
      familiaCor: 'verde',
      painelLateral: false,
      markerTipo: 'GATILHO_PISO_TEAL',
    };
  }

  // Demais ativos aprovados/atenção sem veto nem quarentena: posição na Régua [Piso · Justo · Teto] × Estrutura 1W (sem jargão "Antecâmara")
  if (isNum(px) && isNum(vJusto) && px <= vJusto) {
    const isF4 = fase === 'FASE_4_QUEDA';
    return {
      vereditoOp: isF4 ? 'BASE EM FORMAÇÃO' : 'EM BASE 1W',
      quad: isF4 ? 'BASE_FORMACAO' : 'EM_BASE',
      subQuad: isF4 ? 'FORMACAO_FASE4' : 'EM_BASE_1W',
      familiaCor: isF4 ? 'areia' : 'azul',
      painelLateral: false,
      markerTipo: isF4 ? 'BASE_FORMACAO_F4' : 'EM_BASE_1W_AZUL',
    };
  }

  if (isNum(px) && isNum(vTeto) && px <= vTeto) {
    const isHealthyUp = Boolean(
      fase === 'FASE_2_ALTA' &&
      !st.acionouProtecao2c &&
      (!c1w.temVendedor || sCart.startsWith('MANTER · APERTAR STOP (FASE 2 FORTE')) &&
      !sCart.startsWith('ALERTA TRIM') &&
      !sCart.startsWith('TRIM TÁTICO')
    );
    const isBreak = Boolean(st.acionouProtecao2c || fase === 'FASE_4_QUEDA');
    return {
      vereditoOp: 'PREÇO CHEIO',
      quad: 'PRECO_CHEIO',
      subQuad: isHealthyUp ? 'PRECIFICADA_ALTA' : 'PRECIFICADA_VIGILANCIA',
      familiaCor: 'neutro',
      painelLateral: false,
      markerTipo: isHealthyUp
        ? 'PRECIFICADA_ALTA_PETROLEO'
        : (isBreak ? 'PRECIFICADA_QUEBRA_SETA_ARDOSIA' : 'PRECIFICADA_VIGILANCIA_ARDOSIA'),
    };
  }

  // Preço > Valor Teto (Euforia)
  const holdsStop = Boolean(!st.acionouProtecao2c && !sCart.startsWith('ALERTA TRIM') && !sCart.startsWith('TRIM TÁTICO'));
  const isBreakEst = Boolean(st.acionouProtecao2c || fase === 'FASE_4_QUEDA');
  return {
    vereditoOp: 'EUFORIA',
    quad: 'EUFORIA',
    subQuad: holdsStop ? 'ESTICADA_APERTAR_STOP' : 'ESTICADA_TRIM_QUEBRA',
    familiaCor: 'ambar',
    painelLateral: false,
    markerTipo: holdsStop
      ? 'ESTICADA_STOP_AMBAR'
      : (isBreakEst ? 'ESTICADA_QUEBRA_SETA_TERRACOTA' : 'ESTICADA_TRIM_TERRACOTA'),
  };
}

function fmtUsdShortMC(v) {
  if (!isNum(v)) return '—';
  if (v >= 100) return '$' + Math.round(v).toLocaleString('en-US');
  if (v >= 20) return '$' + v.toFixed(1).replace('.', ',');
  return '$' + v.toFixed(2).replace('.', ',');
}

function computeFronteiraEGatilhosMC(fEv, tec1W, tatico) {
  const f = fEv || {};
  const t = tec1W || {};
  const st = tatico || {};
  const px = isNum(t.close) ? t.close : f.preco;
  const vPiso = f.valorPiso;
  const vJusto = f.valorJusto;
  const vTeto = f.valorTeto;
  const anc = t.ancorasInstitucionais || {};
  const med = t.medias || {};
  const c1w = t.candles1W || {};
  const s2b = st.sinal2bForaCarteira || '';
  const fase = t.fase2d || 'HIST_CURTO';
  const peak12w = anc.peak12w;
  const atr10w = (isNum(anc.atr10w) && anc.atr10w > 0) ? anc.atr10w : (isNum(px) && px > 0 ? px * 0.05 : 1.0);

  // 1. Níveis estritamente direcionais 100% gráficos 1W: Suporte <= Preço < Resistência (zero vazamento de Piso/Justo/Teto da Régua!)
  const supInstVal = (t.suporteInstitucional && isNum(t.suporteInstitucional.precoMedio)) ? t.suporteInstitucional.precoMedio : null;
  const supBelowVal = (t.proximoSuporteAbaixo && isNum(t.proximoSuporteAbaixo.precoMedio)) ? t.proximoSuporteAbaixo.precoMedio : null;
  const resInstVal = (t.tetoInstitucional && isNum(t.tetoInstitucional.precoMedio)) ? t.tetoInstitucional.precoMedio : null;

  let supUsd = null;
  if (isNum(px) && px > 0) {
    if (isNum(supInstVal) && supInstVal > 0 && supInstVal <= px) {
      supUsd = supInstVal;
    } else if (isNum(supBelowVal) && supBelowVal > 0 && supBelowVal <= px) {
      supUsd = supBelowVal;
    } else {
      const belowCands = [
        anc.valLow, anc.avwapFundo, anc.pocPrice, anc.avwapBalanco,
        med.sma50, med.sma200, med.sma10w, med.sma30w,
        !anc.perdeuChandelierSemanal ? anc.chandelierSemanal : null,
      ].filter(v => isNum(v) && v > 0 && v <= px);
      supUsd = belowCands.length ? Math.max.apply(null, belowCands) : Math.max(0.05, px - 2.0 * atr10w);
    }
  } else if (isNum(st.proximoSuporteUsd)) {
    supUsd = st.proximoSuporteUsd;
  }

  let resUsd = null;
  if (isNum(px) && px > 0) {
    const minResFloor = isNum(supUsd) ? supUsd * 1.015 : px;
    if (isNum(resInstVal) && resInstVal >= px && resInstVal > minResFloor) {
      resUsd = resInstVal;
    } else {
      const aboveCands = [
        peak12w, anc.vahHigh, anc.avwapTopo, anc.pocPrice, anc.avwapBalanco,
        med.sma50, med.sma200, med.sma10w, med.sma30w,
      ].filter(v => isNum(v) && v >= px && v > minResFloor);
      resUsd = aboveCands.length
        ? Math.min.apply(null, aboveCands)
        : Math.max(isNum(peak12w) ? peak12w : 0, px + 2.0 * atr10w, px * 1.025);
    }
  } else if (isNum(st.tetoTecnicoUsd)) {
    resUsd = st.tetoTecnicoUsd;
  }

  const isVeto = f.portaoSolvencia === 'VETO_SOLVENCIA';
  const isQuar = Boolean(f.quarentenaSec);
  const isPreRec = f.arquetipo === 'PRE_RECEITA_OPCAO';
  const isLat = isVeto || isQuar || isPreRec;

  // Fronteira Semanal 1W 100% pura em preço/volume (0.0e+00 dependência da Régua [P · J · T])
  let fronteira1W = 'MEIO';
  let suporteConfirmado1W = false;
  let resistenciaRejeicao1W = false;

  if (isLat) {
    fronteira1W = 'VETO';
  } else if (isNum(px) && px > 0 && isNum(supUsd) && isNum(resUsd)) {
    const distSup = (px - supUsd) / px;
    const distRes = (resUsd - px) / px;
    const boxSpan = Math.max(1e-6, resUsd - supUsd);
    const posInBox = (px - supUsd) / boxSpan;
    const boxWidthPct = boxSpan / px;
    const tolSup = clamp(0.36 * atr10w / px, 0.015, 0.035);
    const tolRes = clamp(0.36 * atr10w / px, 0.015, 0.030);

    let nearSup = (
      (distSup <= tolSup || (Boolean(c1w.temComprador) && distSup <= Math.max(tolSup, 0.038))) &&
      posInBox <= 0.40 &&
      (!isNum(peak12w) || px <= 0.94 * peak12w)
    );
    let nearRes = (
      distRes <= tolRes &&
      posInBox >= 0.64 &&
      boxWidthPct >= 0.025 &&
      (
        (isNum(peak12w) && px >= 0.955 * peak12w) ||
        ((fase === 'FASE_1_BASE' || fase === 'FASE_3_TOPO_LATERAL') && distRes <= 0.020) ||
        (fase === 'FASE_4_QUEDA' && Boolean(c1w.temVendedor) && distRes <= 0.020)
      )
    );
    if (nearSup && nearRes) {
      if (distSup <= distRes) nearRes = false;
      else nearSup = false;
    }
    if (nearSup) {
      fronteira1W = 'SUPORTE';
      suporteConfirmado1W = Boolean(c1w.temComprador);
    } else if (nearRes) {
      fronteira1W = 'RESISTENCIA';
      resistenciaRejeicao1W = Boolean(c1w.temVendedor);
    }
  }

  // 2. Proteção para Posições Ativas na Carteira (Stop Móvel acima do Justo vs. Suporte de Revisão abaixo do Justo)
  const chand = anc.chandelierSemanal;
  const chandLost = Boolean(anc.perdeuChandelierSemanal);
  let protecaoCarteira = { tipo: 'REVISAO_TESE', nivelUsd: null, distPct: null, subRotulo: 'rev. tese', origem: '—' };
  if (isNum(px) && px > 0) {
    if (isNum(vJusto) && px > vJusto) {
      const chAct = (!chandLost && isNum(chand) && chand < px) ? chand : null;
      const supBelow = (isNum(supUsd) && supUsd < px) ? supUsd : null;
      let stopVal = null;
      let src = 'Suporte Institucional 1W';
      if (isNum(chAct) && isNum(supBelow)) {
        if (chAct >= supBelow) { stopVal = chAct; src = 'Chandelier Semanal 1W'; }
        else { stopVal = supBelow; src = 'Suporte Institucional 1W'; }
      } else if (isNum(chAct)) {
        stopVal = chAct; src = 'Chandelier Semanal 1W';
      } else if (isNum(supBelow)) {
        stopVal = supBelow; src = 'Suporte Institucional 1W';
      } else {
        stopVal = round(px * 0.92, 2); src = 'Banda 1W (−8%)';
      }
      protecaoCarteira = {
        tipo: 'STOP_MOVEL',
        nivelUsd: round(stopVal, 2),
        distPct: round(((stopVal / px) - 1) * 100, 1),
        subRotulo: 'stop móvel',
        origem: src,
      };
    } else {
      const guardVal = (isNum(supUsd) && supUsd <= px * 1.015) ? supUsd : (isNum(vPiso) ? vPiso : supUsd);
      const isSupOrigin = isNum(supUsd) && guardVal === supUsd;
      protecaoCarteira = {
        tipo: 'REVISAO_TESE',
        nivelUsd: isNum(guardVal) ? round(guardVal, 2) : null,
        distPct: isNum(guardVal) ? round(((guardVal / px) - 1) * 100, 1) : null,
        subRotulo: 'rev. tese',
        origem: isSupOrigin ? 'Suporte Institucional 1W (revisão de tese)' : 'Piso Fundamental (revisão de tese)',
      };
    }
  }

  // 3. Ponto de Entrada para Watchlist (5 estados cruzando Teto Fundamental Assim >= 1,0x com Estrutura Semanal 1W)
  const haircutSolv = (f.portaoSolvencia === 'ATENCAO' || f.baseCurta) ? 0.96 : 1.0;
  const pMaxAssim1 = (isNum(vPiso) && isNum(vTeto)) ? ((vPiso + vTeto) / 2) : vJusto;
  const tetoEntradaFund = (isNum(vJusto) && isNum(pMaxAssim1))
    ? round(Math.min(vJusto * haircutSolv, pMaxAssim1), 2)
    : null;

  let pontoEntrada = { estado: 'INDEFINIDO', principal: '—', sub: '', precoRef: null, detalhe: '' };
  if (isPreRec) {
    pontoEntrada = {
      estado: 'OPCAO',
      principal: 'Opção',
      sub: 'pré-receita',
      precoRef: vPiso,
      detalhe: 'Pré-receita fora do núcleo fundamental (opcionalidade limitada)',
    };
  } else if (isVeto || isQuar) {
    pontoEntrada = {
      estado: 'BLOQUEADA',
      principal: 'Bloqueada',
      sub: isQuar ? 'quarentena SEC' : 'veto solvência',
      precoRef: null,
      detalhe: f.motivoSolvencia || 'Entrada bloqueada por compliance ou solvência',
    };
  } else if (isNum(px) && isNum(tetoEntradaFund) && tetoEntradaFund > 0) {
    if (px <= tetoEntradaFund) {
      if (fase === 'FASE_2_ALTA' && !c1w.temVendedor && !f.baseCurta) {
        const fMin = (isNum(supUsd) && supUsd < px && supUsd >= px * 0.85) ? supUsd : round(px * 0.96, 2);
        pontoEntrada = {
          estado: 'JANELA_ABERTA',
          principal: `${fmtUsdShortMC(fMin)} – ${fmtUsdShortMC(px)}`,
          sub: 'janela aberta',
          precoRef: round(px, 2),
          detalhe: `Fase 2 confirmada com desconto (janela atrativa até US$ ${tetoEntradaFund.toFixed(1)})`,
        };
      } else if (fase === 'FASE_4_QUEDA') {
        pontoEntrada = {
          estado: 'FORMACAO',
          principal: 'Em formação',
          sub: 'aguardando base',
          precoRef: isNum(supUsd) ? round(supUsd, 2) : null,
          detalhe: `Estrutura semanal ainda em Fase 4 (queda)${isNum(supUsd) ? ' — suporte observado em US$ ' + supUsd.toFixed(1) : ''}`,
        };
      } else {
        const alvoBase = (isNum(supUsd) && supUsd <= px * 1.015) ? supUsd : px;
        pontoEntrada = {
          estado: 'EM_BASE',
          principal: fmtUsdShortMC(alvoBase),
          sub: s2b === 'GATILHO TÁTICO EM PISO INSTITUCIONAL' ? 'defesa suporte 1W' : 'no suporte da base',
          precoRef: round(alvoBase, 2),
          detalhe: `Estabilizada em base com desconto${isNum(resUsd) && resUsd > px ? ' · rompimento acima de US$ ' + resUsd.toFixed(1) : ''}`,
        };
      }
    } else if (isNum(vTeto) && px > vTeto && tetoEntradaFund < px * 0.65) {
      pontoEntrada = {
        estado: 'SEM_JANELA',
        principal: 'Sem janela',
        sub: 'acima do teto',
        precoRef: tetoEntradaFund,
        detalhe: `Em Euforia (> Teto US$ ${vTeto.toFixed(1)}); faixa atrativa só abaixo de US$ ${tetoEntradaFund.toFixed(1)}`,
      };
    } else {
      const recAlvo = (isNum(supUsd) && supUsd <= tetoEntradaFund && supUsd >= tetoEntradaFund * 0.85) ? supUsd : tetoEntradaFund;
      const recPct = round(((recAlvo / px) - 1) * 100, 0);
      pontoEntrada = {
        estado: 'RECUO',
        principal: `≤ ${fmtUsdShortMC(recAlvo)}`,
        sub: `aguardar recuo (${recPct}%)`,
        precoRef: round(recAlvo, 2),
        detalhe: `Exige recuo até US$ ${recAlvo.toFixed(1)} para atingir Assimetria ≥ 1,0×`,
      };
    }
  }

  return {
    fronteira1W,
    suporte1WUsd: isNum(supUsd) ? round(supUsd, 2) : null,
    resistencia1WUsd: isNum(resUsd) ? round(resUsd, 2) : null,
    suporteConfirmado1W,
    resistenciaRejeicao1W,
    tetoEntradaFund,
    protecaoCarteira,
    pontoEntrada,
  };
}

function computeMatrixPointMC(fEv, tec1W, tatico, posInfo) {
  const f = fEv || {};
  const t = tec1W || {};
  const st = tatico || {};
  const op = computeOperationalVerdictMC(f, t, st);
  const px = isNum(t.close) ? t.close : f.preco;
  const vPiso = f.valorPiso;
  const vJusto = f.valorJusto;
  const vTeto = f.valorTeto;
  const comp = f.comparacaoPreco || {};
  const pvJusto = isNum(comp.pSobreJusto) ? comp.pSobreJusto : ((isNum(px) && isNum(vJusto) && vJusto > 0) ? round(px / vJusto, 4) : null);
  const descPct = isNum(comp.descontoJustoPct) ? comp.descontoJustoPct : (isNum(pvJusto) ? round((1 - pvJusto) * 100, 1) : null);

  const fase = t.fase2d || 'HIST_CURTO';
  const c1w = t.candles1W || {};
  const c1m = t.candle1M || {};
  const anc = t.ancorasInstitucionais || {};
  const med = t.medias || {};
  const rs = isNum(t.rsMansfield) ? t.rsMansfield : 0;
  const osc = isNum(anc.osciladorAlinhamento) ? anc.osciladorAlinhamento : 0;
  const qual = isNum(f.scoreQualidadeFundamental) ? f.scoreQualidadeFundamental : 65;

  let x = null;
  let y = 50;

  if (op.painelLateral) {
    // Segregados no Painel Lateral Esquerdo (fora da escala horizontal de preço/valor):
    //   Topo [78..90]: Opção Pré-Receita (◆ roxo)
    //   Meio [54..70]: Quarentena SEC (✕ laranja-avermelhado)
    //   Base [10..46]: Veto Solvência (✕ vermelho, ordenado por notaSolvencia)
    if (op.subQuad === 'OPCAO_PRE_RECEITA') {
      y = clamp(round(82 + clamp(osc, -40, 40) * 0.12, 2), 76, 91);
    } else if (op.subQuad === 'QUARENTENA_SEC') {
      y = clamp(round(62 + clamp(osc, -40, 40) * 0.12, 2), 54, 70);
    } else {
      const nSolv = clamp(isNum(f.notaSolvencia) ? f.notaSolvencia : 15, 0, 40);
      y = clamp(round(10 + (nSolv / 40) * 34 + clamp(osc, -50, 50) * 0.04, 2), 8, 46);
    }
  } else {
    // Eixo X contínuo e estritamente monotônico sobre a Régua Trimestral [Piso · Justo · Teto] (ZERO clamp mentiroso!)
    //   Coluna Esquerda [1.9 .. 31.95]: Preço > Valor Teto (Esticada)
    //   Coluna Central  [32.0 .. 63.95]: Valor Justo < Preço <= Valor Teto (Faixa Justa / Precificada)
    //   Coluna Direita  [64.0 .. 98.5]: Preço <= Valor Justo (Descontada; guia Piso em x = 88.0)
    if (isNum(px) && isNum(vPiso) && isNum(vJusto) && isNum(vTeto) && vJusto > 0 && vTeto > 0) {
      if (px > vTeto) {
        const ex = Math.log(px / vTeto);
        const u = ex / (ex + Math.log(1.85));
        x = clamp(round(32.0 * (1.0 - 0.94 * u), 2), 1.9, 31.95);
      } else if (px > vJusto) {
        const spanJT = Math.max(0.01, vTeto - vJusto);
        const frac = (vTeto - px) / spanJT;
        x = clamp(round(32.0 + 32.0 * frac, 2), 32.0, 63.95);
      } else if (px >= vPiso) {
        const spanPJ = Math.max(0.01, vJusto - vPiso);
        const fracD = (vJusto - px) / spanPJ;
        x = clamp(round(64.0 + 24.0 * fracD, 2), 64.0, 88.0);
      } else {
        const dp = Math.log(vPiso / Math.max(0.01, px));
        const uD = dp / (dp + Math.log(1.50));
        x = clamp(round(88.05 + 10.45 * uD, 2), 88.05, 98.5);
      }
    } else {
      x = 48.0;
    }

    // Eixo Y contínuo [0..100] com separação geométrica 100% exata em Y = 50:
    //   Y >= 50 [51.5 .. 96.0]: Gatilho/Tendência Ativa (Nobre em cima à direita; Precificada ↑ no centro; Esticada ↑ Apertar Stop à esquerda)
    //   Y <  50 [5.0  .. 48.5]: Espera/Vigilância/Proteção (Antecâmara embaixo à direita; Precificada ↓ no centro; Esticada ↓ Trim/3→4 à esquerda)
    if (op.quad === 'NOBRE') {
      if (op.subQuad === 'COMPRA_FASE2') {
        const slopeB = clamp(isNum(med.slope30wPct) ? med.slope30wPct : 1.0, -2, 8) * 1.1;
        const rsB = clamp(rs, -10, 22) * 0.42;
        const cB = (c1w.temComprador ? 3.5 : 0) + (c1m.temComprador ? 1.8 : 0);
        const qB = (qual - 70) * 0.14;
        y = clamp(round(76.0 + slopeB + rsB + cB + qB, 2), 70.5, 96.0);
      } else {
        const supW = (t.suporteInstitucional && isNum(t.suporteInstitucional.pesoTotal)) ? t.suporteInstitucional.pesoTotal : 3.0;
        const volB = clamp((isNum(c1w.volRatio1W) ? c1w.volRatio1W : 1.0) - 0.9, 0, 1.6) * 3.8;
        const confB = clamp(supW - 2.5, 0, 6) * 1.25;
        const rsB = clamp(rs, -14, 14) * 0.24;
        const f1B = fase === 'FASE_1_BASE' ? 2.5 : 0;
        y = clamp(round(56.5 + confB + volB + rsB + f1B, 2), 51.8, 69.2);
      }
    } else if (op.quad === 'EM_BASE' || op.quad === 'BASE_FORMACAO') {
      // Ordena verticalmente dentro da zona descontada [5.5 .. 48.2] por quão perto o ativo está de confirmar suporte!
      const supDist = (t.proximoSuporteAbaixo && isNum(t.proximoSuporteAbaixo.distPct))
        ? Math.abs(t.proximoSuporteAbaixo.distPct)
        : 6.0;
      const proxSupBonus = (1.0 - clamp(supDist / 16.0, 0, 1)) * 6.5;
      const candleMod = (c1w.temComprador ? 4.2 : 0) - (c1w.temVendedor ? 3.5 : 0);
      if (fase === 'FASE_2_ALTA') {
        // Retida na Antecâmara apenas por baseCurta ou Solvência ATENCAO (<15% desc.)
        y = clamp(round(44.5 + clamp(rs, -10, 10) * 0.2, 2), 42.0, 48.2);
      } else if (fase === 'FASE_1_BASE') {
        y = clamp(round(34.0 + proxSupBonus + candleMod * 0.7 + clamp(osc, -30, 30) * 0.10, 2), 29.0, 47.5);
      } else if (fase === 'FASE_3_TOPO_LATERAL' || fase === 'HIST_CURTO') {
        y = clamp(round(25.5 + proxSupBonus + candleMod * 0.7 + clamp(osc, -40, 40) * 0.10, 2), 20.0, 43.5);
      } else {
        // FASE_4_QUEDA em observação de piso (triângulo azul ▼)
        const vs200 = isNum(med.vsSma200Pct) ? med.vsSma200Pct : -20;
        y = clamp(round(13.5 + proxSupBonus * 0.7 + candleMod * 0.8 + clamp(vs200, -45, 0) * 0.15, 2), 5.5, 23.5);
      }
    } else if (op.quad === 'PRECO_CHEIO') {
      if (op.subQuad === 'PRECIFICADA_ALTA') {
        y = clamp(round(68.0 + clamp(rs, -12, 20) * 0.50 + clamp(osc, -30, 60) * 0.15 + (c1w.temComprador ? 3.0 : 0), 2), 52.5, 93.0);
      } else if (st.acionouProtecao2c || fase === 'FASE_4_QUEDA') {
        y = clamp(round(14.5 + clamp(osc, -60, 10) * 0.14 - (c1w.temVendedor ? 2.5 : 0), 2), 5.5, 22.5);
      } else {
        const baseV = fase === 'FASE_1_BASE' ? 35.5 : 32.5;
        y = clamp(round(baseV + clamp(osc, -40, 40) * 0.16 + (c1w.temComprador ? 3.0 : 0) - (c1w.temVendedor ? 4.5 : 0), 2), 23.0, 48.0);
      }
    } else {
      // op.quad === 'ESTICADA' (Coluna Esquerda)
      if (op.subQuad === 'ESTICADA_APERTAR_STOP') {
        const baseE = fase === 'FASE_2_ALTA' ? 76.0 : 59.5;
        y = clamp(round(baseE + clamp(rs, -12, 24) * 0.38 + clamp(osc, -25, 60) * 0.12, 2), 52.0, 94.0);
      } else if (st.acionouProtecao2c || fase === 'FASE_4_QUEDA') {
        y = clamp(round(14.0 + clamp(osc, -60, 10) * 0.13 - (c1w.temVendedor ? 2.5 : 0), 2), 5.5, 24.0);
      } else {
        // TRIM TÁTICO em Fase 3 / Topo
        y = clamp(round(35.0 + clamp(osc, -35, 35) * 0.15 - (c1w.temVendedor ? 3.0 : 0), 2), 25.0, 47.5);
      }
    }
  }

  const tenho = Boolean(posInfo);
  const tenhoPeso = (posInfo && isNum(posInfo.peso)) ? round(posInfo.peso, 1) : null;
  const vPos = (posInfo && posInfo.vereditoPosicao) ? posInfo.vereditoPosicao : null;

  // Coordenadas contínuas e cortes discretos Z para a Matriz X/Y/Z (Assimetria × Qualidade [c/ base negativa Veto/SEC] × Fases)
  const assimObj = calcularAssimetriaEst90d(px, vPiso, vJusto, vTeto, op.painelLateral);
  const assimReguaObj = op.painelLateral ? calcularAssimetriaEst90d(px, vPiso, vJusto, vTeto, false) : assimObj;
  const assimVal = assimObj.assimetria90d;
  const assimReguaVal = assimReguaObj.assimetria90d;
  const pSobreTeto = assimReguaObj.pSobreTeto;
  const temDefesaPiso1W = Boolean(op.subQuad === 'GATILHO_PISO_1W');

  let coordAssim = null;
  if (isNum(px) && isNum(vTeto) && vTeto > 0 && isNum(assimReguaVal)) {
    if (px > vTeto) {
      const ratio = px / vTeto;
      if (ratio <= 3.5) {
        const over1 = Math.log(ratio) / Math.log(3.5);
        coordAssim = clamp(round(17.85 - over1 * 10.35, 2), 7.5, 17.85);
      } else {
        const over2 = Math.min(1, Math.log(ratio / 3.5) / Math.log(120));
        coordAssim = clamp(round(7.5 - over2 * 5.2, 2), 2.3, 7.5);
      }
    } else if (assimReguaVal <= 1.0) {
      coordAssim = clamp(round(18.0 + (assimReguaVal / 1.0) * 24.0, 2), 18.0, 42.0);
    } else if (assimReguaVal <= 2.0) {
      coordAssim = clamp(round(42.0 + ((assimReguaVal - 1.0) / 1.0) * 24.0, 2), 42.0, 66.0);
    } else if (assimReguaVal <= 3.0) {
      coordAssim = clamp(round(66.0 + ((assimReguaVal - 2.0) / 1.0) * 17.0, 2), 66.0, 83.0);
    } else {
      const tail = Math.min(1, (assimReguaVal - 3.0) / 4.2);
      coordAssim = clamp(round(83.0 + tail * 14.5, 2), 83.0, 97.5);
    }
  }

  let coordQual = null;
  if (op.painelLateral) {
    // Compliance / Solvência / Pré-Receita elimina a Qualidade investível -> faixa negativa [-18.0 .. -3.0] na base
    if (op.subQuad === 'OPCAO_PRE_RECEITA') {
      coordQual = clamp(round(-4.5 + clamp(osc, -40, 40) * 0.03, 2), -6.2, -3.0);
    } else if (op.subQuad === 'QUARENTENA_SEC') {
      coordQual = clamp(round(-8.8 + clamp(osc, -40, 40) * 0.04, 2), -10.8, -6.8);
    } else {
      const nSolv = clamp(isNum(f.notaSolvencia) ? f.notaSolvencia : 15, 0, 45);
      coordQual = clamp(round(-17.2 + (nSolv / 45) * 5.6 + clamp(osc, -50, 50) * 0.02, 2), -18.0, -11.2);
    }
  } else {
    coordQual = clamp(round(3.0 + ((qual - 25.0) / 73.0) * 94.0, 2), 3.0, 97.5);
  }

  const rsNorm = clamp(rs, -35, 35) / 35.0;
  let coordFase = null;
  if (fase === 'FASE_4_QUEDA') {
    coordFase = clamp(round(14.5 + rsNorm * 8.5, 2), 5.0, 23.5);
  } else if (fase === 'FASE_2_ALTA') {
    coordFase = clamp(round(86.5 + rsNorm * 8.5, 2), 77.0, 96.0);
  } else if (fase === 'FASE_1_BASE') {
    coordFase = clamp(round((temDefesaPiso1W ? 69.5 : 61.5) + rsNorm * 4.5, 2), 52.0, 73.5);
  } else {
    coordFase = clamp(round((temDefesaPiso1W ? 44.5 : 36.5) + rsNorm * 4.5, 2), 27.0, 48.5);
  }

  const zFaseReal = fase === 'FASE_2_ALTA' ? 'F2' : (fase === 'FASE_1_BASE' ? 'F1' : (fase === 'FASE_4_QUEDA' ? 'F4' : 'F3'));
  const zAssimRegua = (isNum(px) && isNum(vTeto) && px > vTeto)
    ? 'A_TETO'
    : ((isNum(assimReguaVal) && assimReguaVal >= 2.0) ? 'A_FORTE' : ((isNum(assimReguaVal) && assimReguaVal >= 1.0) ? 'A_JUSTA' : 'A_CARA'));
  const zFase = op.painelLateral ? 'VETO' : zFaseReal;
  const zQual = op.painelLateral
    ? 'VETO'
    : (qual >= 75 ? 'Q_ELITE' : (qual >= 60 ? 'Q_SOLIDA' : 'Q_FRACA'));
  const zAssim = op.painelLateral ? 'VETO' : zAssimRegua;

  const fg = computeFronteiraEGatilhosMC(f, t, st);

  return {
    tk: f.tk,
    nome: f.nome,
    layer: f.layer,
    arquetipo: f.arquetipo,
    arquetipoCurto: ARQUETIPO_CURTO[f.arquetipo] || f.arquetipo,
    species: f.arquetipo,
    modelVersion: 'mc',
    painelLateral: op.painelLateral,
    vetoArmadilha: op.subQuad === 'VETO_SOLVENCIA' || op.subQuad === 'QUARENTENA_SEC',
    x,
    y,
    yRaw: round(qual, 1),
    assimetria90d: assimVal,
    assimetriaRegua90d: assimReguaVal,
    pSobreTeto,
    ganhoPotencialPct: assimObj.ganhoPotencialPct,
    riscoEstruturalPct: assimObj.riscoEstruturalPct,
    ganhoPotencialBrutoPct: assimReguaObj.ganhoPotencialPct,
    riscoEstruturalBrutoPct: assimReguaObj.riscoEstruturalPct,
    coordAssim,
    coordQual,
    coordFase,
    zFase,
    zFaseReal,
    zQual,
    zAssim,
    zAssimRegua,
    temDefesaPiso1W,
    fronteira1W: fg.fronteira1W,
    suporte1WUsd: fg.suporte1WUsd,
    resistencia1WUsd: fg.resistencia1WUsd,
    suporteConfirmado1W: fg.suporteConfirmado1W,
    resistenciaRejeicao1W: fg.resistenciaRejeicao1W,
    protecaoCarteira: fg.protecaoCarteira,
    pontoEntrada: fg.pontoEntrada,
    preco: px,
    valorPiso: vPiso,
    valorJusto: vJusto,
    valorTeto: vTeto,
    pvJusto: isNum(pvJusto) ? round(pvJusto, 2) : null,
    descontoPct: descPct,
    descontoBrutoPct: descPct,
    zonaRegua: comp.zonaRegua || null,
    dcfReversoPct: isNum(comp.dcfReversoCrescImplicito) ? round(comp.dcfReversoCrescImplicito * 100, 1) : null,
    scoreQualidade: qual,
    portaoSolvencia: f.portaoSolvencia,
    notaSolvencia: f.notaSolvencia,
    motivoSolvencia: f.motivoSolvencia,
    quarentenaSec: Boolean(f.quarentenaSec),
    fase2d: fase,
    faseDescricao: t.faseDescricao || fase,
    semanasNaFase: t.semanasNaFase || 0,
    candle1W: c1w.resumoCandle1W || 'Neutro',
    volRatio1W: c1w.volRatio1W,
    rsMansfield: t.rsMansfield,
    benchEtf: t.benchEtf || 'SPY',
    proximoSuporteUsd: st.proximoSuporteUsd,
    tetoTecnicoUsd: st.tetoTecnicoUsd,
    sinal2b: st.sinal2bForaCarteira,
    sinalCarteiraRaw: st.sinalConsolidadoEmCarteira,
    veredito: op.vereditoOp,
    vereditoOperacional: op.vereditoOp,
    familiaCor: op.familiaCor,
    markerTipo: op.markerTipo,
    quad: op.quad,
    subQuad: op.subQuad,
    tenho,
    tenhoPeso,
    vereditoPosicao: vPos,
    baseCurta: Boolean(f.baseCurta),
    baseHistNivel: f.baseCurta ? 'CURTA' : 'COMPLETA',
    baseHistRotulo: f.baseCurta ? 'Base curta' : 'Base completa',
    anchorQuarter: f.travaTrimestral ? f.travaTrimestral.anchorQuarter : null,
    anchorUs10y: f.travaTrimestral ? f.travaTrimestral.anchorUs10y : null,
  };
}

function evaluatePositionActionMC(fEv, tec1W, tatico, opts) {
  const o = opts || {};
  if (o.isQuantum) {
    return {
      acao: 'SLEEVE QUANTUM',
      pisoRevisao: null,
      motivo: 'Monitorado exclusivamente pelo peso somado do sleeve (3% a 4%)',
    };
  }
  const f = fEv || {};
  const st = tatico || {};
  const sCart = st.sinalConsolidadoEmCarteira || 'MANTER SOB VIGILÂNCIA';
  const s2b = st.sinal2bForaCarteira || 'AGUARDAR PISO';
  const pesoPct = isNum(o.pesoPct) ? o.pesoPct : (isNum(o.peso) ? o.peso * 100 : 0);
  const pesoMaxPct = isNum(o.pesoMaxPct) ? o.pesoMaxPct : (isNum(o.pesoMax) ? o.pesoMax * 100 : 12);
  const layerCor = o.layerCor || 'v';
  const layerPesoPct = o.layerPesoPct;
  const layerLimAmarelo = o.layerLimAmarelo;
  const pisoRef = isNum(st.proximoSuporteUsd) ? st.proximoSuporteUsd : f.valorPiso;

  // 1. Veto de solvência ou Quarentena SEC ativa (2c prioritário — único sinal vermelho duro)
  if (f.portaoSolvencia === 'VETO_SOLVENCIA' || f.quarentenaSec || sCart.startsWith('REVISAR / SAIR')) {
    return {
      acao: 'REVISAR · RED FLAG',
      pisoRevisao: pisoRef,
      motivo: st.detalhe2c || f.motivoSolvencia || 'Alerta crítico de solvência ou Quarentena SEC',
    };
  }

  // 2. Alerta de perda estrutural Fase 3 -> 4 (2c gráfico — âmbar-escuro/terracota, nunca venda automática)
  if (st.acionouProtecao2c || sCart.startsWith('ALERTA ESTRUTURA 3→4') || sCart.startsWith('REDUZIR RELEVANTE')) {
    return {
      acao: 'ALERTA FASE 3→4',
      pisoRevisao: pisoRef,
      motivo: st.detalhe2c || 'Perdeu estrutura semanal Fase 3→4 — confrontar com peso na carteira e convicção da Tese CL',
    };
  }

  // 3. Alerta tático de excesso (2a fora de tendência intacta / perda Chandelier 1W) OU estouro de limite máximo de peso
  if (sCart.startsWith('ALERTA TRIM') || sCart.startsWith('TRIM TÁTICO')) {
    return {
      acao: 'ALERTA TRIM 1W',
      pisoRevisao: pisoRef,
      motivo: st.detalhe2a || sCart,
    };
  }
  if (pesoPct > pesoMaxPct + 1e-6) {
    return {
      acao: 'ALERTA TRIM 1W',
      pisoRevisao: pisoRef,
      motivo: `Peso ${pesoPct.toFixed(1)}% acima do teto máximo da carteira (${pesoMaxPct.toFixed(1)}%) — alerta visual para avaliar realização parcial de excesso de peso vs. convicção da tese`,
    };
  }

  // 4. Observação de suporte em Fase 4 com desconto profundo (anti-venda no fundo!)
  if (sCart.startsWith('MANTER EM OBSERVAÇÃO DE PISO')) {
    return {
      acao: 'OBS. SUPORTE (F4)',
      pisoRevisao: f.valorPiso,
      motivo: st.detalhe2a || st.detalhe2c || sCart,
    };
  }

  // 5. ADD TÁTICO (respeitando teto da posição e teto do layer!)
  if (sCart.startsWith('ADD TÁTICO') || s2b === 'COMPRA CONFIRMADA (FASE 2)' || s2b === 'GATILHO TÁTICO EM PISO INSTITUCIONAL') {
    if (pesoPct >= pesoMaxPct * 0.90) {
      const isF2 = (tec1W && tec1W.fase2d === 'FASE_2_ALTA');
      return {
        acao: isF2 ? 'MANTER · FASE 2' : 'MANTER · VIGILÂNCIA',
        pisoRevisao: pisoRef,
        motivo: `Gatilho de piso ativo, mas posição já próxima do limite (${pesoPct.toFixed(1)}% / ${pesoMaxPct.toFixed(1)}%)`,
      };
    }
    if (layerCor === 'a' || layerCor === 'r') {
      const lpTxt = isNum(layerPesoPct) ? `${layerPesoPct.toFixed(1)}%` : 'limite';
      const laTxt = isNum(layerLimAmarelo) ? `${layerLimAmarelo}%` : 'amarelo';
      return {
        acao: 'MANTER · LAYER CHEIO',
        pisoRevisao: pisoRef,
        motivo: `Gatilho tático ativo, mas layer já em ${lpTxt} (limite ${laTxt})`,
      };
    }
    return {
      acao: 'ADD TÁTICO',
      pisoRevisao: pisoRef,
      motivo: st.detalhe2a || st.detalhe2b || 'Preço <= Valor Justo com defesa semanal em piso institucional',
    };
  }

  // 6. Acima do Valor Teto mantendo tendência semanal sem candle vendedor -> Apertar Stop
  if (sCart.startsWith('MANTER · APERTAR STOP')) {
    return {
      acao: 'APERTAR STOP',
      pisoRevisao: (tec1W && tec1W.ancorasInstitucionais && tec1W.ancorasInstitucionais.chandelierSemanal) || pisoRef,
      motivo: st.detalhe2a || sCart,
    };
  }

  // 7. Fase 2 saudável na faixa justa
  if (sCart.startsWith('MANTER (FASE 2')) {
    return {
      acao: 'MANTER · FASE 2',
      pisoRevisao: (tec1W && tec1W.ancorasInstitucionais && tec1W.ancorasInstitucionais.chandelierSemanal) || pisoRef,
      motivo: st.detalhe2a || sCart,
    };
  }

  // 8. Vigilância padrão
  return {
    acao: 'MANTER · VIGILÂNCIA',
    pisoRevisao: pisoRef,
    motivo: st.detalhe2a || sCart,
  };
}

function getLayerKingsAnd8Blocks(tk, item33, fEv) {
  const it = item33 || {};
  const bf = it.balanco_e_fluxos_usd || {};
  const ind = it.indicadores_33 || {};
  const val = ind.valuation || {};
  const rent = ind.rentabilidade || {};
  const cresc = ind.crescimento || {};
  const endiv = ind.endividamento_solvencia || {};
  const efic = ind.eficiencia_operacional || {};
  const cx = ind.caixa_fluxo || {};
  const qual = ind.qualidade_risco_retorno || {};
  const f = fEv || {};
  const comp = f.comparacaoPreco || {};

  // Reescala múltiplos dependentes de preço caso a cotação ao vivo tenha mudado em relação ao snapshot base
  const pxNow = isNum(f.preco) ? f.preco : it.preco_alinhado;
  const pxBase = isNum(it.preco_alinhado) && it.preco_alinhado > 0 ? it.preco_alinhado : pxNow;
  const pxScale = (isNum(pxNow) && pxNow > 0 && isNum(pxBase) && pxBase > 0) ? (pxNow / pxBase) : 1.0;
  const acoes = it.acoes_diluidas;
  const mcNow = (isNum(acoes) && acoes > 0 && isNum(pxNow) && pxNow > 0) ? (acoes * pxNow) : it.market_cap_usd;
  const dlNow = isNum(bf.divida_liquida_completa) ? bf.divida_liquida_completa : ((bf.divida_total_com_arrendamentos || 0) - (bf.caixa_estrito || 0));
  const evNow = isNum(mcNow) ? Math.max(mcNow * 0.1, mcNow + (dlNow || 0)) : null;

  const scaleMult = (v) => (isNum(v) ? v * pxScale : null);
  const invScale = (v) => (isNum(v) && pxScale > 0 ? v / pxScale : null);
  const evRatio = (denom, fb) => (isNum(evNow) && isNum(denom) && denom > 0) ? (evNow / denom) : fb;

  const arq = f.arquetipo || 'COMPOUNDER_PLATAFORMA';
  const layer = f.layer || it.layer || '';
  const ebitdaOper = reconciliarEbitdaOperacional(bf, arq);
  const affoOper = arq === 'REIT_DATACENTER' ? reconciliarAffoReit(bf) : bf.affo_reit_ttm;
  const finRecUi = arq === 'GESTORA_SEGURADORA' ? reconciliarMetricasFinanceiras(it, PARAMS.TAX_CORP) : null;
  const roeUi = finRecUi ? finRecUi.roeEffective : rent.roe;
  const mlUi = finRecUi ? finRecUi.mlEffective : rent.margem_liquida;
  const dlEbitdaUi = (isNum(dlNow) && isNum(ebitdaOper) && ebitdaOper > 0)
    ? (dlNow / ebitdaOper)
    : ((isNum(ebitdaOper) && ebitdaOper <= 0) ? null : endiv.divida_liquida_ebitda);

  const dcfRev = isNum(comp.dcfReversoCrescImplicito) ? comp.dcfReversoCrescImplicito : val.dcf_reverso_cresc_implicito;
  const plTtm = scaleMult(val.pl_ttm);
  const plAdj = scaleMult(val.pl_ajustado);
  const peg = scaleMult(val.peg_ratio);
  const pRec = scaleMult(val.p_receita);
  const pVp = scaleMult(val.p_vp);
  const evEbitda = (isNum(ebitdaOper) && ebitdaOper <= 0) ? null : evRatio(ebitdaOper, val.ev_ebitda);
  const evEbit = evRatio(bf.ebit_ttm, val.ev_ebit);
  const evRec = evRatio(bf.receita_ttm, val.ev_receita);
  const fcfY = invScale(cx.fcf_yield);
  const fcfSbcY = invScale(cx.fcf_pos_sbc_yield);
  const dyLive = invScale(qual.dividend_yield);
  const bbYLive = invScale(qual.buyback_yield);
  const shyBruto = invScale(qual.shareholder_yield_bruto);
  const shyLiq = invScale(qual.shareholder_yield_liquido);
  const sbcMc = invScale(qual.sbc_liquido_buybacks_mc);

  // Indicadores-Reis Taylor-Made em 1º plano conforme Layer e Arquétipo Econômico
  let reis = [];
  if (arq === 'REIT_DATACENTER') {
    const affoM = (isNum(affoOper) && isNum(bf.receita_ttm) && bf.receita_ttm > 0) ? (affoOper / bf.receita_ttm) : null;
    const pAffo = (isNum(mcNow) && isNum(affoOper) && affoOper > 0) ? (mcNow / affoOper) : null;
    reis = [
      { k: 'AFFO Real TTM', v: affoOper, fmt: 'usd' },
      { k: 'P / AFFO', v: pAffo, fmt: 'x' },
      { k: 'Margem AFFO', v: affoM, fmt: 'pct' },
      { k: 'Dív. Líq. / EBITDA', v: dlEbitdaUi, fmt: 'x' },
      { k: 'Cob. Juros EBITDA', v: endiv.cobertura_juros_ebitda, fmt: 'x' },
      { k: 'Dividend Yield', v: dyLive, fmt: 'pct' },
    ];
  } else if (arq === 'GESTORA_SEGURADORA') {
    reis = [
      { k: 'ROE (ex-NCI)', v: roeUi, fmt: 'pct' },
      { k: 'Margem Líquida', v: mlUi, fmt: 'pct' },
      { k: 'P / L Ajustado', v: plAdj, fmt: 'x' },
      { k: 'Cresc. LPA NTM', v: cresc.cresc_lpa_consenso_ntm, fmt: 'pct' },
      { k: 'Cresc. Receita YoY', v: cresc.cresc_receita_yoy, fmt: 'pct' },
      { k: 'Shareholder Yield Líq.', v: shyLiq, fmt: 'pct' },
    ];
  } else if (arq === 'SOFTWARE_SAAS') {
    reis = [
      { k: 'Margem FCF pós-SBC', v: cx.margem_fcf_pos_sbc, fmt: 'pct' },
      { k: 'Cresc. Receita NTM', v: cresc.cresc_receita_consenso_ntm, fmt: 'pct' },
      { k: 'SBC líq. Buybacks / MC', v: sbcMc, fmt: 'pct' },
      { k: 'Var. Ações Diluídas YoY', v: qual.variacao_acoes_diluidas_yoy, fmt: 'pct_signed' },
      { k: 'Margem Bruta', v: rent.margem_bruta, fmt: 'pct' },
      { k: 'DCF Reverso (g impl.)', v: dcfRev, fmt: 'pct_signed' },
    ];
  } else if (arq === 'CICLICA_REVERSAO') {
    reis = [
      { k: 'ROIC', v: rent.roic, fmt: 'pct' },
      { k: 'Margem Bruta Atual', v: rent.margem_bruta, fmt: 'pct' },
      { k: 'DIO (Dias de Estoque)', v: efic.dio_dias_estoque, fmt: 'dias' },
      { k: 'Ciclo de Caixa (CCC)', v: efic.ciclo_caixa_ccc_dias, fmt: 'dias' },
      { k: 'Dív. Líq. / EBITDA', v: endiv.divida_liquida_ebitda, fmt: 'x' },
      { k: 'FCF pós-SBC Yield', v: fcfSbcY, fmt: 'pct' },
    ];
  } else if (arq === 'PRE_RECEITA_OPCAO') {
    const burn = Math.max(1e6, -(bf.fcf_limpo_ttm != null ? bf.fcf_limpo_ttm : (bf.ocf_limpo_ttm || -50e6)));
    const cxLiq = (bf.caixa_estrito || 0) - (bf.divida_total_com_arrendamentos || 0);
    const rwTris = (cxLiq / burn) * 4.0;
    reis = [
      { k: 'Caixa Estrito SEC', v: bf.caixa_estrito, fmt: 'usd' },
      { k: 'Runway Caixa Líq.', v: rwTris, fmt: 'tris' },
      { k: 'FCF Limpo TTM', v: bf.fcf_limpo_ttm, fmt: 'usd' },
      { k: 'Var. Ações Diluídas YoY', v: qual.variacao_acoes_diluidas_yoy, fmt: 'pct_signed' },
      { k: 'Volatilidade 60d', v: qual.volatilidade_60d, fmt: 'pct' },
      { k: 'Peso Máx. Sugerido', v: isNum(comp.pesoMaxSugeridoPct) ? comp.pesoMaxSugeridoPct / 100 : 0.015, fmt: 'pct' },
    ];
  } else if (layer === 'demand') {
    reis = [
      { k: 'ROIC', v: rent.roic, fmt: 'pct' },
      { k: 'Capex / Receita', v: efic.capex_receita, fmt: 'pct' },
      { k: 'Margem FCF pós-SBC', v: cx.margem_fcf_pos_sbc, fmt: 'pct' },
      { k: 'Cresc. Receita NTM', v: cresc.cresc_receita_consenso_ntm, fmt: 'pct' },
      { k: 'Dív. Líq. / EBITDA', v: dlEbitdaUi, fmt: 'x' },
      { k: 'DCF Reverso (g impl.)', v: dcfRev, fmt: 'pct_signed' },
    ];
  } else {
    reis = [
      { k: 'ROIC', v: rent.roic, fmt: 'pct' },
      { k: 'Margem Operacional', v: rent.margem_operacional, fmt: 'pct' },
      { k: 'Cresc. Receita YoY', v: cresc.cresc_receita_yoy, fmt: 'pct_signed' },
      { k: 'Cresc. Receita NTM', v: cresc.cresc_receita_consenso_ntm, fmt: 'pct_signed' },
      { k: 'Margem FCF pós-SBC', v: cx.margem_fcf_pos_sbc, fmt: 'pct' },
      { k: 'DCF Reverso (g impl.)', v: dcfRev, fmt: 'pct_signed' },
    ];
  }

  const blocos8 = [
    {
      id: 'valuation',
      titulo: '1. Valuation',
      itens: [
        { k: 'DCF Reverso (Cresc. Implícito)', v: dcfRev, fmt: 'pct_signed' },
        { k: 'P/L Ajustado (NTM / Oper.)', v: plAdj, fmt: 'x' },
        { k: 'P/L GAAP (TTM)', v: plTtm, fmt: 'x' },
        { k: 'PEG Ratio', v: peg, fmt: 'x' },
        { k: 'EV / EBITDA', v: evEbitda, fmt: 'x' },
        { k: 'EV / EBIT', v: evEbit, fmt: 'x' },
        { k: 'EV / Receita', v: evRec, fmt: 'x' },
        { k: 'Preço / Receita (P/S)', v: pRec, fmt: 'x' },
        { k: 'Preço / Valor Patrimonial (P/VP)', v: pVp, fmt: 'x', flag: val.p_vp_suprimido_pl_negativo ? 'PL ≤ 0' : null },
      ],
    },
    {
      id: 'rentabilidade',
      titulo: '2. Rentabilidade',
      itens: [
        { k: 'ROIC (Retorno s/ Capital Investido)', v: rent.roic, fmt: 'pct' },
        { k: 'ROE (Retorno s/ PL ex-NCI)', v: roeUi, fmt: 'pct', flag: rent.roe_suprimido_pl_negativo ? 'PL ≤ 0' : null },
        { k: 'ROA (Retorno s/ Ativos)', v: rent.roa, fmt: 'pct' },
        { k: 'Margem Bruta', v: rent.margem_bruta, fmt: 'pct' },
        { k: 'Margem Operacional (EBIT)', v: rent.margem_operacional, fmt: 'pct' },
        { k: 'Margem Líquida', v: mlUi, fmt: 'pct' },
      ],
    },
    {
      id: 'crescimento',
      titulo: '3. Crescimento',
      itens: [
        { k: 'Cresc. Receita YoY (TTM)', v: cresc.cresc_receita_yoy, fmt: 'pct_signed' },
        { k: 'Cresc. Receita Últ. Trimestre YoY', v: cresc.cresc_receita_ult_tri_yoy, fmt: 'pct_signed' },
        { k: 'CAGR Receita (3a)', v: cresc.cagr_receita, fmt: 'pct_signed' },
        { k: 'Cresc. Receita Consenso NTM', v: cresc.cresc_receita_consenso_ntm, fmt: 'pct_signed' },
        { k: 'Aceleração de Receita', v: cresc.aceleracao_receita, fmt: 'pct_signed' },
        { k: 'Cresc. Lucro YoY', v: cresc.cresc_lucro_yoy, fmt: 'pct_signed' },
        { k: 'CAGR Lucro (3a)', v: cresc.cagr_lucro, fmt: 'pct_signed' },
        { k: 'Cresc. LPA Consenso NTM', v: cresc.cresc_lpa_consenso_ntm, fmt: 'pct_signed' },
        { k: 'Revisão Consenso EPS 90d', v: cresc.revisao_consenso_90d, fmt: 'pct_signed' },
      ],
    },
    {
      id: 'endividamento',
      titulo: '4. Endividamento',
      itens: [
        { k: 'Dívida Líquida c/ Arrend. / EBITDA', v: dlEbitdaUi, fmt: 'x' },
        { k: 'Dívida Total / Patrimônio (D/E)', v: endiv.debt_to_equity, fmt: 'x', flag: endiv.de_suprimido_pl_negativo ? 'PL ≤ 0' : null },
        { k: 'Cobertura de Juros (EBIT)', v: endiv.cobertura_juros_ebit, fmt: 'x' },
        { k: 'Cobertura de Juros (EBITDA)', v: endiv.cobertura_juros_ebitda, fmt: 'x' },
        { k: 'Liquidez Corrente', v: endiv.liquidez_corrente, fmt: 'x', flag: endiv.balanco_nao_classificado ? 'N/A Financ./REIT' : null },
        { k: 'Liquidez Seca', v: endiv.liquidez_seca, fmt: 'x', flag: endiv.balanco_nao_classificado ? 'N/A Financ./REIT' : null },
      ],
    },
    {
      id: 'eficiencia',
      titulo: '5. Eficiência',
      itens: [
        { k: 'Capex / Receita', v: efic.capex_receita, fmt: 'pct' },
        { k: 'Giro de Ativos', v: efic.giro_ativos, fmt: 'x' },
        { k: 'DIO (Dias de Estoque)', v: efic.dio_dias_estoque, fmt: 'dias' },
        { k: 'DSO (Dias de Recebíveis)', v: efic.dso_dias_recebiveis, fmt: 'dias' },
        { k: 'DPO (Dias de Fornecedores)', v: efic.dpo_dias_fornecedores, fmt: 'dias' },
        { k: 'Ciclo de Conversão de Caixa (CCC)', v: efic.ciclo_caixa_ccc_dias, fmt: 'dias' },
      ],
    },
    {
      id: 'caixa',
      titulo: '6. Caixa',
      itens: [
        { k: 'OCF Reportado (12m)', v: cx.ocf_reportado_usd, fmt: 'usd' },
        { k: 'OCF Limpo (s/ Adiant. Artificial)', v: cx.ocf_limpo_usd, fmt: 'usd' },
        { k: 'Free Cash Flow Limpo (FCF)', v: cx.fcf_usd, fmt: 'usd' },
        { k: 'FCF Pós-SBC Real (12m)', v: cx.fcf_pos_sbc_usd, fmt: 'usd' },
        { k: 'Margem FCF Limpo', v: cx.margem_fcf, fmt: 'pct' },
        { k: 'Margem FCF Pós-SBC', v: cx.margem_fcf_pos_sbc, fmt: 'pct' },
        { k: 'FCF Yield', v: fcfY, fmt: 'pct' },
        { k: 'FCF Pós-SBC Yield', v: fcfSbcY, fmt: 'pct' },
      ],
    },
    {
      id: 'qualidade_risco',
      titulo: '7. Qualidade & Risco',
      itens: [
        { k: 'Volatilidade Realizada 60d (anual.)', v: qual.volatilidade_60d, fmt: 'pct' },
        { k: 'Beta vs Mercado', v: qual.beta, fmt: 'num2' },
        { k: 'Retorno Total Acionista 12m (TSR)', v: qual.tsr_12m, fmt: 'pct_signed' },
        { k: 'Variação Ações Diluídas YoY', v: qual.variacao_acoes_diluidas_yoy, fmt: 'pct_signed' },
        { k: 'Diluição / Recompra Líquida Caixa', v: qual.diluicao_liquida_acoes, fmt: 'pct_signed' },
        { k: 'SBC Líquido de Buybacks / Market Cap', v: sbcMc, fmt: 'pct_signed' },
      ],
    },
    {
      id: 'dividendos',
      titulo: '8. Dividendos',
      itens: [
        { k: 'Dividend Yield', v: dyLive, fmt: 'pct' },
        { k: 'Payout Ratio', v: qual.payout, fmt: 'pct' },
        { k: 'CAGR Dividendos', v: qual.cresc_dividendos_cagr, fmt: 'pct_signed' },
        { k: 'Buyback Yield Bruto', v: bbYLive, fmt: 'pct' },
        { k: 'Shareholder Yield Bruto (Div + BB)', v: shyBruto, fmt: 'pct_signed' },
        { k: 'Shareholder Yield Líquido (pós-SBC/Emissão)', v: shyLiq, fmt: 'pct_signed' },
      ],
    },
  ];

  const solvDecomp = {
    receitaTtm: bf.receita_ttm,
    ebitdaTtm: ebitdaOper,
    ebitTtm: bf.ebit_ttm,
    ocfReportadoTtm: bf.ocf_reportado_ttm,
    ocfLimpoTtm: bf.ocf_limpo_ttm,
    ocfInfladoAdiantamento: Boolean(bf.ocf_inflado_adiantamento),
    capexTtm: bf.capex_ttm,
    capexRunrate2q: bf.capex_runrate_2q,
    sbcTtm: bf.sbc_ttm,
    fcfLimpoTtm: bf.fcf_limpo_ttm,
    fcfPosSbcTtm: bf.fcf_pos_sbc_ttm,
    affoReitTtm: affoOper,
    caixaEstrito: bf.caixa_estrito,
    dividaFinanceira: bf.divida_financeira,
    arrendamentoOperacional: bf.arrendamento_operacional,
    dividaTotalComArrendamentos: bf.divida_total_com_arrendamentos,
    dividaLiquidaCompleta: dlNow,
    rpoBacklog: bf.rpo_backlog,
    dividaLiquidaEbitda: dlEbitdaUi,
    coberturaJurosEbit: endiv.cobertura_juros_ebit,
    coberturaJurosEbitda: endiv.cobertura_juros_ebitda,
    variacaoAcoesDiluidasYoy: qual.variacao_acoes_diluidas_yoy,
  };

  return {
    arquetipo: arq,
    arquetipoLabel: ARQUETIPO_LABEL[arq] || arq,
    arquetipoCurto: ARQUETIPO_CURTO[arq] || arq,
    indicadoresReis: reis,
    blocos8,
    solvenciaDecomposicao: solvDecomp,
  };
}

function recomputeFromCompactAnchor(compactEntry, livePrice) {
  const c = Object.assign({}, compactEntry || {});
  const px = isNum(livePrice) && livePrice > 0 ? livePrice : c.preco;
  c.preco = px;
  const vPiso = c.valorPiso, vJusto = c.valorJusto, vTeto = c.valorTeto;
  const pSobreJusto = (isNum(px) && isNum(vJusto) && vJusto > 0) ? round(px / vJusto, 4) : null;
  const descontoJustoPct = isNum(pSobreJusto) ? round((1 - pSobreJusto) * 100, 2) : null;
  let zonaRegua = 'SEM_PRECO', posFaixaPct = null;
  if (isNum(px) && isNum(vPiso) && isNum(vJusto) && isNum(vTeto) && vJusto > 0) {
    if (px <= vPiso) {
      zonaRegua = 'ABAIXO_DO_PISO';
      posFaixaPct = round(((px / Math.max(0.01, vPiso)) - 1) * 100, 1);
    } else if (px <= vJusto) {
      zonaRegua = 'DESCONTO_PISO_ATE_JUSTO';
      posFaixaPct = round(((px - vPiso) / Math.max(0.01, vJusto - vPiso)) * 100, 1);
    } else if (px <= vTeto) {
      zonaRegua = 'PRECIFICADA_JUSTO_ATE_TETO';
      posFaixaPct = round(100 + ((px - vJusto) / Math.max(0.01, vTeto - vJusto)) * 100, 1);
    } else {
      zonaRegua = 'ESTICADA_ACIMA_DO_TETO';
      posFaixaPct = round(200 + ((px / Math.max(0.01, vTeto)) - 1) * 100, 1);
    }
  }

  let dcfRev = (c.comparacaoPreco && c.comparacaoPreco.dcfReversoCrescImplicito) != null
    ? c.comparacaoPreco.dcfReversoCrescImplicito
    : null;
  const pts = (c.comparacaoPreco && c.comparacaoPreco.dcfCurvePts) || c.dcfCurvePts;
  if (Array.isArray(pts) && pts.length >= 2 && isNum(px)) {
    if (px <= pts[0][1]) dcfRev = pts[0][0];
    else if (px >= pts[pts.length - 1][1]) dcfRev = pts[pts.length - 1][0];
    else {
      for (let i = 1; i < pts.length; i++) {
        const [g0, v0] = pts[i - 1], [g1, v1] = pts[i];
        if (px <= v1) {
          const w = v1 > v0 ? (px - v0) / (v1 - v0) : 0;
          dcfRev = round(g0 + w * (g1 - g0), 4);
          break;
        }
      }
    }
  }

  const pxBase = isNum(c.precoBase) && c.precoBase > 0 ? c.precoBase : px;
  const pxScale = (isNum(px) && px > 0 && isNum(pxBase) && pxBase > 0) ? (px / pxBase) : 1.0;
  const peLive = isNum(c.plAjustadoBase) ? c.plAjustadoBase * pxScale : null;
  const pegLive = isNum(c.pegBase) ? c.pegBase * pxScale : null;
  const fcfYLive = isNum(c.fcfYieldBase) ? c.fcfYieldBase / pxScale : null;
  const sRegua = isNum(pSobreJusto) ? rampa(pSobreJusto, 1.85, 0.65) : 0.4;
  const sPe = isNum(peLive) ? rampa(peLive, 42, 12) : sRegua;
  const sPeg = isNum(pegLive) ? rampa(pegLive, 2.8, 0.8) : sRegua;
  const sFcfY = isNum(fcfYLive) ? rampa(fcfYLive, -0.01, 0.065) : sRegua;
  const pilarValuation = round(100 * (0.50 * sRegua + 0.20 * sPe + 0.15 * sPeg + 0.15 * sFcfY), 1);

  const vetadoCompact = c.portaoSolvencia === 'VETO_SOLVENCIA' || Boolean(c.quarentenaSec) || c.arquetipo === 'PRE_RECEITA_OPCAO';
  const assimCompact = calcularAssimetriaEst90d(px, vPiso, vJusto, vTeto, vetadoCompact);

  c.comparacaoPreco = Object.assign({}, c.comparacaoPreco || {}, {
    pSobreJusto,
    descontoJustoPct,
    zonaRegua,
    posFaixaPct,
    assimetria90d: assimCompact.assimetria90d,
    pSobreTeto: assimCompact.pSobreTeto,
    ganhoPotencialPct: assimCompact.ganhoPotencialPct,
    riscoEstruturalPct: assimCompact.riscoEstruturalPct,
    dcfReversoCrescImplicito: dcfRev,
    pilarValuation,
  });
  return c;
}

const api = {
  PARAMS,
  ARQUETIPO_CURTO,
  ARQUETIPO_LABEL,
  classificarArquetipo,
  calcularPesoTransicaoPlataforma,
  subBucketCiclico,
  calcularEstatisticasParesCiclo,
  calcularAssimetriaEst90d,
  avaliarUniversoMultiCriterio,
  computeOperationalVerdictMC,
  computeFronteiraEGatilhosMC,
  computeMatrixPointMC,
  evaluatePositionActionMC,
  getLayerKingsAnd8Blocks,
  recomputeFromCompactAnchor,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (root) {
  root.CarbonMultiCriterio = api;
}
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
