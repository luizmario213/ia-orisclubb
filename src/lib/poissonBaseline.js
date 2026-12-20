// Baseline estatístico determinístico por mercado — calculado 100% em código
// a partir dos dados que getFootballData JÁ traz (zero chamada de API extra).
//
// PROPÓSITO: dar uma âncora numérica com princípio estatístico pra cada
// análise, em vez de depender só de thresholds heurísticos e do julgamento
// holístico da IA.
//
// FASE ATUAL: NÃO-BLOQUEANTE. O baseline é (a) injetado no prompt da IA como
// referência de sanidade (Regra 16 do system prompt), (b) salvo em
// dados_reais_snapshot pra calibração futura, e (c) gera alerta informativo
// (Gate 23) quando diverge muito do mínimo do mercado — mas NUNCA mexe em
// aprovado/score.
//
// ─── MODELO v2 (dez/2026) ──────────────────────────────────────────────────
// O v1 fazia λ = (ataque A + defesa B) / 2 com média simples, Poisson
// independente, e escanteios por normal com DP fixo. O v2 muda quatro coisas:
//
// 1. MODELO MULTIPLICATIVO COM MÉDIA DE REFERÊNCIA. Cada time ganha uma força
//    de ataque e de defesa RELATIVA à média (1.0 = time médio), e
//    λ_A = média_mandante × ataque_A × defesa_B. A média de referência é
//    estimada a partir dos próprios jogos recentes dos dois times (proxy da
//    liga), encolhida pra média global — corrige ligas de muito/pouco gol.
//
// 2. MANDO DE CAMPO COMO AJUSTE, NÃO COMO RECORTE. O v1 usava só os jogos em
//    casa do A e fora do B (~5 jogos cada). O v2 usa TODOS os jogos, e cada
//    um é comparado com o esperado pro mando dele (gol em casa vale um pouco
//    menos, gol fora vale um pouco mais). Dobra a amostra útil.
//
// 3. PESO POR RECÊNCIA + ENCOLHIMENTO. Jogos mais antigos pesam menos
//    (meia-vida em dias). E toda força é encolhida pra 1.0 com alguns
//    "pseudo-jogos" de time médio — amostra pequena puxa pro meio em vez de
//    gerar 95% de confiança com 4 jogos.
//
// 4. CORREÇÃO DIXON-COLES. Poisson independente subestima 0-0 e 1-1 e
//    superestima 1-0/0-1. O fator ρ corrige isso — afeta direto Lay Empate,
//    BTTS Não, Under 3.5, +0.5/+1.5 Gols. ρ = -0.08 é valor típico da
//    literatura; deve ser recalibrado com o histórico próprio.
//
// Escanteios passam a usar binomial negativa (discreta, variância cresce com
// a média) em vez de normal com DP fixo.
//
// Pra comparação justa, o v1 também é calculado e salvo em
// `probabilidade_v1` / `prob_1x_v1` / `prob_x2_v1` — o /api/calibracao mede
// os dois nas MESMAS análises.
//
// LIMITAÇÕES QUE CONTINUAM:
// - Não ajusta pela força dos adversários enfrentados (a lista de jogos
//   recentes não traz o id do adversário).
// - Não sabe de lesões, desfalques, motivação, clima.
// - Constantes (RHO, RAZAO_MANDO, MEIA_VIDA, pseudo-jogos, dispersão de
//   escanteios) são valores de literatura, não calibrados com dado próprio.

export const MODELO_VERSAO = 2;

const PARAMS = {
  // Gols por time por jogo na média do futebol profissional (~2.7 gols/jogo).
  GOLS_POR_TIME_GLOBAL: 1.35,
  // Razão típica gols do mandante / gols do visitante.
  RAZAO_MANDO: 1.25,
  // Quantos "jogos médios" pesam a favor da média global ao estimar a
  // média local a partir dos jogos dos dois times.
  PSEUDO_JOGOS_LIGA: 10,
  // Quantos "jogos de time médio" puxam a força de cada time pra 1.0.
  PSEUDO_JOGOS_TIME: 4,
  // Um jogo de 90 dias atrás pesa metade de um jogo de hoje.
  MEIA_VIDA_DIAS: 90,
  RHO_DIXON_COLES: -0.08,
  MAX_GOLS: 10,
  // Escanteios: média global por jogo, pseudo-jogos e fator de dispersão
  // (variância = média × fator). Média 10 → DP ≈ 3.46, igual ao v1 ali.
  ESCANTEIOS_GLOBAL: 10,
  PSEUDO_JOGOS_ESCANTEIOS: 4,
  FATOR_DISPERSAO_ESCANTEIOS: 1.2,
  AMOSTRA_MINIMA: 4,
};

// ─── Distribuições ─────────────────────────────────────────────────────────

function fatorial(n) {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

function poissonPmf(k, lambda) {
  return Math.exp(-lambda) * Math.pow(lambda, k) / fatorial(k);
}

function poissonCdf(k, lambda) {
  let s = 0;
  for (let i = 0; i <= k; i++) s += poissonPmf(i, lambda);
  return s;
}

// CDF da normal padrão — Abramowitz & Stegun (erro < 7.5e-8). Só usada no v1.
function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-(z * z) / 2);
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}

// P(X <= k) pra binomial negativa com média m e variância m × fator.
function binomialNegativaCdf(k, media, fator) {
  if (fator <= 1.0001) return poissonCdf(k, media);
  const r = media / (fator - 1);
  const p = r / (r + media);
  let pmf = Math.pow(p, r);
  let s = pmf;
  for (let i = 0; i < k; i++) {
    pmf = pmf * ((i + r) / (i + 1)) * (1 - p);
    s += pmf;
  }
  return s;
}

// Matriz de probabilidade de placar [golsA][golsB] com correção Dixon-Coles,
// normalizada pra somar 1 (também absorve o corte em MAX_GOLS).
export function matrizPlacar(lambdaA, lambdaB, rho = PARAMS.RHO_DIXON_COLES) {
  const n = PARAMS.MAX_GOLS;
  // ρ negativo só é válido enquanto 1 + λρ >= 0 nos placares 1-0/0-1.
  const rhoMin = -0.95 / Math.max(lambdaA, lambdaB, 1e-9);
  const r = Math.max(rho, rhoMin);
  const tau = (a, b) => {
    if (a === 0 && b === 0) return 1 - lambdaA * lambdaB * r;
    if (a === 0 && b === 1) return 1 + lambdaA * r;
    if (a === 1 && b === 0) return 1 + lambdaB * r;
    if (a === 1 && b === 1) return 1 - r;
    return 1;
  };
  const m = [];
  let total = 0;
  for (let a = 0; a <= n; a++) {
    m[a] = [];
    for (let b = 0; b <= n; b++) {
      const p = poissonPmf(a, lambdaA) * poissonPmf(b, lambdaB) * tau(a, b);
      m[a][b] = p;
      total += p;
    }
  }
  for (let a = 0; a <= n; a++) for (let b = 0; b <= n; b++) m[a][b] /= total;
  return m;
}

function somaMatriz(m, predicado) {
  let s = 0;
  for (let a = 0; a < m.length; a++) {
    for (let b = 0; b < m[a].length; b++) if (predicado(a, b)) s += m[a][b];
  }
  return s;
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function numerico(v) {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
}

function pct(p) {
  return +(Math.max(0, Math.min(1, p)) * 100).toFixed(1);
}

function encolher(observado, n, alvo, pseudo) {
  return (observado * n + alvo * pseudo) / (n + pseudo);
}

function mediasPorMando(mu) {
  const R = PARAMS.RAZAO_MANDO;
  return { casa: mu * 2 * R / (1 + R), fora: mu * 2 / (1 + R) };
}

// Converte a lista crua de jogos recentes (formato de
// _jogos_recentes_brutos: { data, casa, fora, placar: "2-1", eh_casa }) em
// { gf, ga, casa, peso, chave }, com peso por recência.
function prepararJogos(lista, dataRef) {
  if (!Array.isArray(lista)) return [];
  const ref = dataRef ? new Date(dataRef) : new Date();
  const out = [];
  for (const j of lista) {
    const m = /^(\d+)-(\d+)$/.exec(String(j?.placar ?? ''));
    if (!m) continue;
    const h = +m[1], a = +m[2];
    const dias = j.data ? Math.max(0, (ref - new Date(j.data)) / 86400000) : 0;
    if (!Number.isFinite(dias)) continue;
    out.push({
      gf: j.eh_casa ? h : a,
      ga: j.eh_casa ? a : h,
      total: h + a,
      casa: !!j.eh_casa,
      peso: Math.pow(0.5, dias / PARAMS.MEIA_VIDA_DIAS),
      chave: `${j.data}|${j.casa}|${j.fora}`,
    });
  }
  return out;
}

// Média de gols por time por jogo no "ambiente" dos dois times (proxy da
// liga), encolhida pra média global. Jogos repetidos (confronto direto que
// aparece nas duas listas) contam uma vez só.
function estimarMediaLocal(jogosA, jogosB) {
  const vistos = new Map();
  for (const j of [...jogosA, ...jogosB]) vistos.set(j.chave, j.total);
  const n = vistos.size;
  const G = [...vistos.values()].reduce((s, v) => s + v, 0);
  const { GOLS_POR_TIME_GLOBAL: g, PSEUDO_JOGOS_LIGA: k } = PARAMS;
  return (G + 2 * g * k) / (2 * n + 2 * k);
}

// Força de ataque/defesa relativa (1.0 = médio), comparando cada jogo com o
// esperado pro mando dele, ponderado por recência e encolhido pra 1.0.
function estimarForcas(jogos, mu) {
  const { casa: muCasa, fora: muFora } = mediasPorMando(mu);
  let atkObs = 0, atkEsp = 0, defObs = 0, defEsp = 0, pesoTotal = 0;
  for (const j of jogos) {
    const espPro = j.casa ? muCasa : muFora;
    const espContra = j.casa ? muFora : muCasa;
    atkObs += j.peso * j.gf;
    atkEsp += j.peso * espPro;
    defObs += j.peso * j.ga;
    defEsp += j.peso * espContra;
    pesoTotal += j.peso;
  }
  const k = PARAMS.PSEUDO_JOGOS_TIME * mu;
  return {
    ataque: (atkObs + k) / (atkEsp + k),
    defesa: (defObs + k) / (defEsp + k),
    amostra_efetiva: +pesoTotal.toFixed(1),
  };
}

// Fallback quando a lista crua de jogos não veio: usa as médias agregadas da
// forma recente (sem peso por recência nem ajuste de mando por jogo).
function forcasDeAgregado(bloco, mu) {
  const n = bloco?.jogos_considerados ?? 0;
  const gm = numerico(bloco?.media_gols_marcados);
  const gs = numerico(bloco?.media_gols_sofridos);
  if (!n || gm == null || gs == null) return null;
  const k = PARAMS.PSEUDO_JOGOS_TIME;
  return {
    ataque: encolher(gm / mu, n, 1, k),
    defesa: encolher(gs / mu, n, 1, k),
    amostra_efetiva: n,
  };
}

function estimarLambdasV2(dadosReais) {
  const dataRef = dadosReais.data_jogo || null;
  const jogosA = prepararJogos(dadosReais.jogos_recentes_time_a, dataRef);
  const jogosB = prepararJogos(dadosReais.jogos_recentes_time_b, dataRef);
  const neutro = !!dadosReais.modo_copa;
  const min = PARAMS.AMOSTRA_MINIMA;

  let mu, fA, fB, fonte;
  if (jogosA.length >= min && jogosB.length >= min) {
    mu = estimarMediaLocal(jogosA, jogosB);
    fA = estimarForcas(jogosA, mu);
    fB = estimarForcas(jogosB, mu);
    fonte = 'jogos_recentes_ponderados';
  } else {
    mu = PARAMS.GOLS_POR_TIME_GLOBAL;
    fA = forcasDeAgregado(dadosReais.forma_recente_time_a, mu);
    fB = forcasDeAgregado(dadosReais.forma_recente_time_b, mu);
    if (!fA || !fB) return null;
    fonte = 'forma_geral_agregada';
  }

  const { casa: muCasa, fora: muFora } = mediasPorMando(mu);
  return {
    lambdaA: (neutro ? mu : muCasa) * fA.ataque * fB.defesa,
    lambdaB: (neutro ? mu : muFora) * fB.ataque * fA.defesa,
    fonte: neutro ? `${fonte}_campo_neutro` : fonte,
    detalhes: {
      media_gols_por_time_local: +mu.toFixed(2),
      ataque_a: +fA.ataque.toFixed(2), defesa_a: +fA.defesa.toFixed(2),
      ataque_b: +fB.ataque.toFixed(2), defesa_b: +fB.defesa.toFixed(2),
      amostra_efetiva_a: fA.amostra_efetiva, amostra_efetiva_b: fB.amostra_efetiva,
    },
  };
}

// ─── v1 (mantido só pra comparação na calibração) ──────────────────────────

function estimarLambdasV1(dadosReais) {
  const formaA = dadosReais.forma_recente_time_a;
  const formaB = dadosReais.forma_recente_time_b;
  if (!formaA || !formaB) return null;
  const min = PARAMS.AMOSTRA_MINIMA;
  const usaRecorte = !dadosReais.modo_copa &&
    (formaA.como_mandante?.jogos_considerados ?? 0) >= min &&
    (formaB.como_visitante?.jogos_considerados ?? 0) >= min;
  const blocoA = usaRecorte ? formaA.como_mandante : formaA;
  const blocoB = usaRecorte ? formaB.como_visitante : formaB;
  const atkA = numerico(blocoA?.media_gols_marcados);
  const defA = numerico(blocoA?.media_gols_sofridos);
  const atkB = numerico(blocoB?.media_gols_marcados);
  const defB = numerico(blocoB?.media_gols_sofridos);
  if (atkA == null || defA == null || atkB == null || defB == null) return null;
  return { lambdaA: (atkA + defB) / 2, lambdaB: (atkB + defA) / 2 };
}

// ─── 1º tempo ──────────────────────────────────────────────────────────────

// λ total de gols no 1º TEMPO. Preferência: dado real de 1T (placar do
// intervalo), encolhido pra 45% da média local; fallback: 45% do λ do jogo.
function estimarLambda1T(dadosReais, lambdasJogo, mu) {
  const formaA = dadosReais.forma_recente_time_a;
  const formaB = dadosReais.forma_recente_time_b;
  const min = PARAMS.AMOSTRA_MINIMA;
  const ptA = formaA?.primeiro_tempo;
  const ptB = formaB?.primeiro_tempo;
  const nA = ptA?.jogos_considerados ?? 0;
  const nB = ptB?.jogos_considerados ?? 0;

  if (nA >= min && nB >= min) {
    const atkA = numerico(ptA.media_gols_marcados_1t);
    const defA = numerico(ptA.media_gols_sofridos_1t);
    const atkB = numerico(ptB.media_gols_marcados_1t);
    const defB = numerico(ptB.media_gols_sofridos_1t);
    if (atkA != null && defA != null && atkB != null && defB != null) {
      const mu1t = 0.45 * mu;
      const k = PARAMS.PSEUDO_JOGOS_TIME;
      const fa = encolher(atkA / mu1t, nA, 1, k), da = encolher(defA / mu1t, nA, 1, k);
      const fb = encolher(atkB / mu1t, nB, 1, k), db = encolher(defB / mu1t, nB, 1, k);
      return {
        lambdaTotal1T: mu1t * fa * db + mu1t * fb * da,
        fonte: 'primeiro_tempo_geral_encolhido',
      };
    }
  }
  if (lambdasJogo) {
    return {
      lambdaTotal1T: (lambdasJogo.lambdaA + lambdasJogo.lambdaB) * 0.45,
      fonte: 'aproximacao_45pct_do_jogo_inteiro',
    };
  }
  return null;
}

// ─── Escanteios ────────────────────────────────────────────────────────────

function baselineEscanteios(dadosReais) {
  const eA = dadosReais.forma_recente_time_a?.escanteios;
  const eB = dadosReais.forma_recente_time_b?.escanteios;
  const mA = numerico(eA?.media_escanteios);
  const mB = numerico(eB?.media_escanteios);
  if (mA == null || mB == null) return null;
  const { ESCANTEIOS_GLOBAL: g, PSEUDO_JOGOS_ESCANTEIOS: k, FATOR_DISPERSAO_ESCANTEIOS: f } = PARAMS;
  const aA = encolher(mA, eA.jogos_considerados ?? 0, g, k);
  const aB = encolher(mB, eB.jogos_considerados ?? 0, g, k);
  const media = (aA + aB) / 2;
  const prob = 1 - binomialNegativaCdf(8, media, f);

  const mediaV1 = (mA + mB) / 2;
  const probV1 = 1 - normalCdf((8.5 - mediaV1) / 3.5);
  return {
    versao_modelo: MODELO_VERSAO,
    metodo: 'binomial_negativa',
    fonte: 'media_escanteios_forma_recente_encolhida',
    media_combinada: +media.toFixed(2),
    media_bruta: +mediaV1.toFixed(2),
    fator_dispersao: f,
    desvio_padrao_assumido: +Math.sqrt(media * f).toFixed(2),
    probabilidade_estimada: pct(prob),
    probabilidade_v1: pct(probV1),
  };
}

// ─── Mercados ──────────────────────────────────────────────────────────────

// Probabilidade de cada mercado a partir de uma matriz de placar.
function probsDaMatriz(mercado, m) {
  switch (mercado) {
    case '+0.5 Gols': return { p: 1 - m[0][0] };
    case '+1.5 Gols': return { p: somaMatriz(m, (a, b) => a + b >= 2) };
    case 'Under 3.5 Gols': return { p: somaMatriz(m, (a, b) => a + b <= 3) };
    case 'Lay 2x2': return { p: 1 - m[2][2] };
    case 'Lay Empate': return { p: 1 - somaMatriz(m, (a, b) => a === b) };
    case 'BTTS Não': return { p: somaMatriz(m, (a, b) => a === 0 || b === 0) };
    case 'Dupla Chance':
      return {
        p1x: somaMatriz(m, (a, b) => a >= b),
        px2: somaMatriz(m, (a, b) => b >= a),
      };
    default: return null;
  }
}

// API pública. Retorna null sempre que não houver dado suficiente — nunca
// inventa estimativa. Campos lidos pelo resto do sistema (não renomear):
// probabilidade_estimada, prob_1x, prob_x2, fonte, metodo.
export function calcularBaselinePoisson(mercado, dadosReais) {
  try {
    if (!dadosReais?.disponivel) return null;
    if (mercado === '+8.5 Escanteios') return baselineEscanteios(dadosReais);

    const lam = estimarLambdasV2(dadosReais);
    if (!lam) return null;
    const { lambdaA, lambdaB, fonte, detalhes } = lam;
    const v1 = estimarLambdasV1(dadosReais);
    const base = {
      versao_modelo: MODELO_VERSAO,
      metodo: 'poisson_dixon_coles',
      fonte,
      lambda_time_a: +lambdaA.toFixed(2),
      lambda_time_b: +lambdaB.toFixed(2),
      rho: PARAMS.RHO_DIXON_COLES,
      ...detalhes,
    };

    if (mercado === '-2.5 Gols 1T' || mercado === '+0.5 Gols 1T') {
      const lam1t = estimarLambda1T(dadosReais, lam, detalhes.media_gols_por_time_local ?? PARAMS.GOLS_POR_TIME_GLOBAL);
      if (!lam1t) return null;
      const l = lam1t.lambdaTotal1T;
      const p = mercado === '-2.5 Gols 1T' ? poissonCdf(2, l) : 1 - Math.exp(-l);
      let pV1 = null;
      if (v1) {
        const l1 = (v1.lambdaA + v1.lambdaB) * 0.45;
        pV1 = mercado === '-2.5 Gols 1T' ? poissonCdf(2, l1) : 1 - Math.exp(-l1);
      }
      return {
        ...base,
        metodo: 'poisson_total_1t',
        fonte: lam1t.fonte,
        lambda_1t_total: +l.toFixed(2),
        probabilidade_estimada: pct(p),
        probabilidade_v1: pV1 == null ? null : pct(pV1),
      };
    }

    const r = probsDaMatriz(mercado, matrizPlacar(lambdaA, lambdaB));
    if (!r) return null;
    const rV1 = v1 ? probsDaMatriz(mercado, matrizPlacar(v1.lambdaA, v1.lambdaB, 0)) : null;

    if (mercado === 'Dupla Chance') {
      return {
        ...base,
        prob_1x: pct(r.p1x), prob_x2: pct(r.px2),
        prob_1x_v1: rV1 ? pct(rV1.p1x) : null,
        prob_x2_v1: rV1 ? pct(rV1.px2) : null,
      };
    }
    return {
      ...base,
      probabilidade_estimada: pct(r.p),
      probabilidade_v1: rV1 ? pct(rV1.p) : null,
    };
  } catch {
    // Baseline é "nice to have" — qualquer erro aqui não pode derrubar a
    // análise principal. O chamador trata null como "sem baseline".
    return null;
  }
}

export const _interno = { PARAMS, prepararJogos, estimarMediaLocal, estimarForcas, binomialNegativaCdf };
