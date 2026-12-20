#!/usr/bin/env node
// Backtest do modelo estatístico (lib/poissonBaseline.js) em temporadas
// passadas — roda no seu computador, não no Vercel.
//
// CUSTO: 1 requisição da API-Football por liga+temporada (o endpoint
// /fixtures?league=X&season=Y devolve a temporada inteira, com placar final
// e do intervalo). O resultado fica salvo em scripts/.backtest-cache/, então
// rodar de novo — ou testar outros parâmetros — não gasta nada.
//
// USO:
//   FOOTBALL_API_KEY=suachave node scripts/backtest.mjs --ligas 39,71 --temporadas 2023
//   node scripts/backtest.mjs --ligas 39,71 --temporadas 2023 --grid   (testa parâmetros)
//
// Opções:
//   --ligas        ids de liga da API-Football, separados por vírgula
//                  (39 Premier League, 140 La Liga, 135 Serie A, 78 Bundesliga,
//                   61 Ligue 1, 71 Brasileirão A, 72 Brasileirão B)
//   --temporadas   anos de início da temporada, separados por vírgula
//   --max-req      teto de requisições nesta execução (padrão 10)
//   --grid         compara combinações de ρ (Dixon-Coles) e meia-vida
//
// O QUE ELE MEDE: pra cada jogo em que os dois times já têm 8+ jogos na
// temporada, monta os mesmos dados que a análise real recebe (últimos 10
// jogos de cada um, só com o que se sabia ANTES do jogo), calcula a
// probabilidade de cada mercado pelo modelo v2 e pelo v1, e confere com o
// placar real.
//
// LIMITES: só usa jogos da própria liga (sem copas), não simula a IA nem os
// gates, e não cobre escanteios (exigiria 1 requisição por jogo).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { calcularBaselinePoisson, _interno } from '../src/lib/poissonBaseline.js';
import { avaliarResultadoMercado } from '../src/lib/resultadoMercado.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(DIR, '.backtest-cache');
const MERCADOS = {
  'Lay 2x2': 82, 'Dupla Chance': 86, '+1.5 Gols': 83, '+0.5 Gols': 88,
  '-2.5 Gols 1T': 86, 'Lay Empate': 84, 'Under 3.5 Gols': 85, 'BTTS Não': 88,
  '+0.5 Gols 1T': 85,
};
const AMOSTRA_MINIMA = 8;

// ─── argumentos ────────────────────────────────────────────────────────────
function arg(nome, padrao = null) {
  const i = process.argv.indexOf(`--${nome}`);
  if (i === -1) return padrao;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const ligas = String(arg('ligas', '')).split(',').map(Number).filter(Boolean);
const temporadas = String(arg('temporadas', '')).split(',').map(Number).filter(Boolean);
const maxReq = Number(arg('max-req', 10));
const fazerGrid = !!arg('grid', false);
const pastaFixtures = arg('fixtures-dir', null); // usado nos testes, sem API

if (!pastaFixtures && (!ligas.length || !temporadas.length)) {
  console.log('Uso: FOOTBALL_API_KEY=... node scripts/backtest.mjs --ligas 39,71 --temporadas 2023 [--grid]');
  process.exit(1);
}

// ─── dados ─────────────────────────────────────────────────────────────────
let requisicoes = 0;
async function carregarTemporada(liga, temporada) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const arquivo = path.join(CACHE_DIR, `${liga}-${temporada}.json`);
  if (fs.existsSync(arquivo)) return JSON.parse(fs.readFileSync(arquivo, 'utf8'));

  const key = process.env.FOOTBALL_API_KEY;
  if (!key) throw new Error('Defina FOOTBALL_API_KEY (só é preciso na primeira vez de cada liga/temporada).');
  if (requisicoes >= maxReq) throw new Error(`Teto de ${maxReq} requisições atingido (use --max-req).`);
  requisicoes++;
  const res = await fetch(`https://v3.football.api-sports.io/fixtures?league=${liga}&season=${temporada}`, {
    headers: { 'x-apisports-key': key },
  });
  const restante = res.headers.get('x-ratelimit-requests-remaining');
  const corpo = await res.json();
  if (!res.ok || (corpo.errors && Object.keys(corpo.errors).length)) {
    throw new Error(`API: ${res.status} ${JSON.stringify(corpo.errors || {})}`);
  }
  const jogos = corpo.response || [];
  fs.writeFileSync(arquivo, JSON.stringify(jogos));
  console.log(`  baixado ${liga}/${temporada}: ${jogos.length} jogos (requisições restantes hoje: ${restante ?? '?'})`);
  return jogos;
}

// ─── reconstrução dos dados pré-jogo ───────────────────────────────────────
function agregar(jogos) {
  if (!jogos.length) return null;
  let gm = 0, gs = 0, gm1 = 0, gs1 = 0, n1 = 0;
  for (const j of jogos) {
    gm += j.gf; gs += j.ga;
    if (j.gf1 != null) { gm1 += j.gf1; gs1 += j.ga1; n1++; }
  }
  const n = jogos.length;
  return {
    jogos_considerados: n,
    media_gols_marcados: +(gm / n).toFixed(2),
    media_gols_sofridos: +(gs / n).toFixed(2),
    primeiro_tempo: n1 ? {
      jogos_considerados: n1,
      media_gols_marcados_1t: +(gm1 / n1).toFixed(2),
      media_gols_sofridos_1t: +(gs1 / n1).toFixed(2),
    } : null,
  };
}

function forma(historico) {
  const ult = historico.slice(-10);
  return {
    ...agregar(ult),
    como_mandante: agregar(ult.filter(j => j.casa)),
    como_visitante: agregar(ult.filter(j => !j.casa)),
  };
}

function listaBruta(historico) {
  return historico.slice(-10).reverse().map(j => ({
    data: j.data, casa: j.nomeCasa, fora: j.nomeFora,
    placar: j.casa ? `${j.gf}-${j.ga}` : `${j.ga}-${j.gf}`,
    eh_casa: j.casa,
  }));
}

// Gera { dados, real } pra cada jogo com amostra suficiente.
function montarCasos(fixtures) {
  const encerrados = fixtures
    .filter(f => f.fixture?.status?.short === 'FT' && f.goals?.home != null)
    .sort((a, b) => new Date(a.fixture.date) - new Date(b.fixture.date));
  const historico = new Map();
  const casos = [];
  for (const f of encerrados) {
    const idA = f.teams.home.id, idB = f.teams.away.id;
    const hA = historico.get(idA) || [], hB = historico.get(idB) || [];
    if (hA.length >= AMOSTRA_MINIMA && hB.length >= AMOSTRA_MINIMA) {
      casos.push({
        dados: {
          disponivel: true, modo_copa: false, data_jogo: f.fixture.date,
          jogos_recentes_time_a: listaBruta(hA), jogos_recentes_time_b: listaBruta(hB),
          forma_recente_time_a: forma(hA), forma_recente_time_b: forma(hB),
        },
        real: {
          golsA: f.goals.home, golsB: f.goals.away,
          golsA1T: f.score?.halftime?.home ?? null, golsB1T: f.score?.halftime?.away ?? null,
        },
      });
    }
    const base = { data: f.fixture.date, nomeCasa: f.teams.home.name, nomeFora: f.teams.away.name };
    const ht = f.score?.halftime || {};
    hA.push({ ...base, casa: true, gf: f.goals.home, ga: f.goals.away, gf1: ht.home ?? null, ga1: ht.away ?? null });
    hB.push({ ...base, casa: false, gf: f.goals.away, ga: f.goals.home, gf1: ht.away ?? null, ga1: ht.home ?? null });
    historico.set(idA, hA); historico.set(idB, hB);
  }
  return casos;
}

// ─── avaliação ─────────────────────────────────────────────────────────────
function previsoes(mercado, b) {
  if (!b) return null;
  if (mercado === 'Dupla Chance') {
    if (b.prob_1x == null) return null;
    const lado = b.prob_1x >= b.prob_x2 ? '1X' : 'X2';
    const ladoV1 = b.prob_1x_v1 == null ? null : (b.prob_1x_v1 >= b.prob_x2_v1 ? '1X' : 'X2');
    return {
      v2: { p: Math.max(b.prob_1x, b.prob_x2), lado },
      v1: ladoV1 ? { p: Math.max(b.prob_1x_v1, b.prob_x2_v1), lado: ladoV1 } : null,
    };
  }
  return {
    v2: { p: b.probabilidade_estimada },
    v1: b.probabilidade_v1 == null ? null : { p: b.probabilidade_v1 },
  };
}

function novoAcumulador() {
  return { n: 0, brier: 0, logloss: 0, sinais: 0, greensSinais: 0, faixas: {} };
}

function acumular(acc, p, green, min) {
  const prob = Math.min(Math.max(p / 100, 0.001), 0.999);
  const y = green ? 1 : 0;
  acc.n++;
  acc.brier += (prob - y) ** 2;
  acc.logloss += -(y * Math.log(prob) + (1 - y) * Math.log(1 - prob));
  const faixa = Math.min(95, Math.floor(p / 5) * 5);
  const fx = acc.faixas[faixa] || (acc.faixas[faixa] = { n: 0, greens: 0, somaP: 0 });
  fx.n++; fx.greens += y; fx.somaP += p;
  if (p >= min) { acc.sinais++; acc.greensSinais += y; }
}

function avaliar(casos) {
  const res = {};
  for (const [mercado, min] of Object.entries(MERCADOS)) {
    const r = { v1: novoAcumulador(), v2: novoAcumulador() };
    for (const { dados, real } of casos) {
      const pv = previsoes(mercado, calcularBaselinePoisson(mercado, dados));
      if (!pv) continue;
      for (const versao of ['v1', 'v2']) {
        const prev = pv[versao];
        if (!prev) continue;
        const out = avaliarResultadoMercado(mercado, { ...real, ladoAprovado: prev.lado });
        if (out == null) continue;
        acumular(r[versao], prev.p, out === 'green', min);
      }
    }
    res[mercado] = r;
  }
  return res;
}

const f4 = x => x.toFixed(4);
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');

function imprimir(res) {
  console.log('\nMercado          | Brier v1 | Brier v2 | Melhor | Sinais v2 (≥ mín) | Acerto v2 | Sinais v1 | Acerto v1');
  console.log('-'.repeat(104));
  for (const [m, { v1, v2 }] of Object.entries(res)) {
    if (!v2.n) continue;
    const b1 = v1.n ? v1.brier / v1.n : null, b2 = v2.brier / v2.n;
    const melhor = b1 == null ? '—' : (b2 < b1 ? 'v2' : 'v1');
    console.log(
      `${m.padEnd(16)} | ${b1 == null ? '   —  ' : f4(b1)} | ${f4(b2)} | ${melhor.padEnd(6)} | ` +
      `${String(v2.sinais).padStart(17)} | ${pct(v2.greensSinais, v2.sinais).padStart(9)} | ` +
      `${String(v1.sinais).padStart(9)} | ${pct(v1.greensSinais, v1.sinais).padStart(9)}`
    );
  }
  console.log('\nCalibração do v2 (previsto x real, faixas com 30+ jogos):');
  for (const [m, { v2 }] of Object.entries(res)) {
    const linhas = Object.entries(v2.faixas)
      .filter(([, f]) => f.n >= 30)
      .map(([k, f]) => `${k}-${+k + 4}%: prev ${(f.somaP / f.n).toFixed(0)} / real ${((f.greens / f.n) * 100).toFixed(0)} (n=${f.n})`);
    if (linhas.length) console.log(`  ${m}: ${linhas.join(' · ')}`);
  }
}

function brierGeral(res) {
  let s = 0, n = 0;
  for (const { v2 } of Object.values(res)) { s += v2.brier; n += v2.n; }
  return n ? s / n : null;
}

// ─── main ──────────────────────────────────────────────────────────────────
async function main() {
  let fixtures = [];
  if (pastaFixtures) {
    for (const arq of fs.readdirSync(pastaFixtures).filter(a => a.endsWith('.json'))) {
      fixtures.push(JSON.parse(fs.readFileSync(path.join(pastaFixtures, arq), 'utf8')));
    }
  } else {
    for (const liga of ligas) for (const t of temporadas) {
      try { fixtures.push(await carregarTemporada(liga, t)); }
      catch (e) { console.error(`  ${liga}/${t}: ${e.message}`); }
    }
  }
  const casos = fixtures.flatMap(montarCasos);
  console.log(`\n${casos.length} jogos avaliados (${requisicoes} requisição(ões) gasta(s) nesta execução).`);
  if (!casos.length) return;

  const res = avaliar(casos);
  imprimir(res);

  if (fazerGrid) {
    const P = _interno.PARAMS;
    const orig = { rho: P.RHO_DIXON_COLES, mv: P.MEIA_VIDA_DIAS, pj: P.PSEUDO_JOGOS_TIME };
    const grid = [];
    for (const rho of [0, -0.04, -0.08, -0.12]) for (const mv of [45, 90, 180, 100000]) for (const pj of [2, 4, 8]) {
      P.RHO_DIXON_COLES = rho; P.MEIA_VIDA_DIAS = mv; P.PSEUDO_JOGOS_TIME = pj;
      grid.push({ rho, mv, pj, brier: brierGeral(avaliar(casos)) });
    }
    Object.assign(P, { RHO_DIXON_COLES: orig.rho, MEIA_VIDA_DIAS: orig.mv, PSEUDO_JOGOS_TIME: orig.pj });
    grid.sort((a, b) => a.brier - b.brier);
    console.log('\nMelhores parâmetros (Brier médio de todos os mercados, menor = melhor):');
    for (const g of grid.slice(0, 8)) {
      const atual = g.rho === orig.rho && g.mv === orig.mv && g.pj === orig.pj ? '  ← atual' : '';
      console.log(`  ρ=${String(g.rho).padEnd(5)} meia-vida=${String(g.mv === 100000 ? 'sem' : g.mv + 'd').padEnd(5)} pseudo-jogos=${g.pj}  Brier ${f4(g.brier)}${atual}`);
    }
  }
}

main().catch(e => { console.error(e); process.exit(1); });
