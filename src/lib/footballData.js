import { fetchComRetry } from './fetchUtil';
import { getCached, setCached } from './cache';

// Log estruturado: facilita achar no Vercel exatamente em qual etapa e
// confronto algo falhou, em vez de só um texto solto sem contexto.
export function logErro(etapa, contexto, erro) {
  console.error(JSON.stringify({
    ts: new Date().toISOString(),
    etapa,
    ...contexto,
    erro: erro?.message || String(erro),
  }));
}

// DIAGNÓSTICO TEMPORÁRIO (auditoria jul/2026): extrai os headers de limite
// que a API-Football manda em TODA resposta — inclusive nas que deram 429,
// que é justamente onde esses números mais importam. Nomes de header não
// diferenciam maiúscula/minúscula (Headers.get já trata isso).
function headersLimiteApi(res) {
  return {
    limite_dia: res.headers?.get('x-ratelimit-requests-limit') ?? null,
    restante_dia: res.headers?.get('x-ratelimit-requests-remaining') ?? null,
    limite_minuto: res.headers?.get('x-ratelimit-limit') ?? null,
    restante_minuto: res.headers?.get('x-ratelimit-remaining') ?? null,
  };
}

// ── Cache de respostas da API-Football ─────────────────────────────────
// O plano atual tem 100 requisições/dia. Analisar o MESMO jogo em outro
// mercado repetia todas as buscas (forma recente, H2H, estatística da
// temporada...). Aqui toda resposta boa fica guardada no Supabase
// (analise_cache) pela URL, com validade de acordo com o quanto aquele dado
// muda. Resposta com erro ou status != 200 nunca é guardada.
const HORA = 60 * 60 * 1000;
const TTL_POR_ENDPOINT = [
  [/\/teams\?search=/, 7 * 24 * HORA],          // id de time não muda
  [/\/leagues\?team=/, 3 * 24 * HORA],          // liga atual do time
  [/\/fixtures\/statistics\?/, 30 * 24 * HORA], // jogo encerrado não muda
  [/\/fixtures\/headtohead\?.*last=/, 12 * HORA],
  [/\/fixtures\/headtohead\?.*next=/, 3 * HORA],
  [/\/fixtures\?team=.*last=/, 12 * HORA],      // forma recente
  [/\/fixtures\?team=.*next=/, 3 * HORA],
  [/\/teams\/statistics\?/, 12 * HORA],
  [/\/standings\?/, 12 * HORA],
  [/\/fixtures\?id=/, 1 * HORA],
];

function ttlDe(url) {
  for (const [re, ttl] of TTL_POR_ENDPOINT) if (re.test(url)) return ttl;
  return 0;
}

async function fetchApiFootball(url, opts = {}) {
  const ttl = ttlDe(url);
  const chave = `apifootball::${url.replace('https://v3.football.api-sports.io', '')}`;
  if (ttl > 0) {
    const cacheado = await getCached(chave, ttl);
    if (cacheado) {
      return new Response(JSON.stringify(cacheado), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-cache': 'hit' },
      });
    }
  }
  const res = await fetchComRetry(url, opts);
  if (!res.ok || ttl === 0) return res;
  // Lê o corpo uma vez e devolve uma Response nova com o mesmo conteúdo —
  // quem chamou continua usando res.ok/res.json()/res.headers normalmente.
  const corpo = await res.json().catch(() => null);
  const temErro = corpo?.errors && Object.keys(corpo.errors).length > 0;
  if (corpo && !temErro) await setCached(chave, corpo);
  // Só os headers de cota são copiados: content-encoding/content-length
  // da resposta original não valem mais pro corpo já decodificado.
  const headers = { 'content-type': 'application/json' };
  for (const h of ['x-ratelimit-requests-limit', 'x-ratelimit-requests-remaining', 'x-ratelimit-limit', 'x-ratelimit-remaining']) {
    const v = res.headers.get(h);
    if (v != null) headers[h] = v;
  }
  return new Response(JSON.stringify(corpo), { status: res.status, headers });
}

function parseTimes(jogo) {
  // Defesa extra: mesmo que o handler já valide tipo antes de chamar aqui,
  // não custa blindar a função em si contra input não-string.
  if (typeof jogo !== 'string') return { timeA: null, timeB: null, paisA: null, paisB: null };
  // Aceita "vs", "vs." (com ponto) e "x" como separador — "vs." sem o ponto
  // opcional no regex fazia o split falhar silenciosamente, tratando o jogo
  // inteiro como um único nome de time e o segundo como ausente.
  const partes = jogo.split(/\s+vs\.?\s+|\s+x\s+/i);

  // Times com o mesmo nome existem em países diferentes (River Plate, Nacional,
  // Independiente, Always Ready, etc. se repetem na América do Sul). Se o
  // usuário escrever "River Plate (Uruguai) vs Nacional", extrai o país entre
  // parênteses pra desambiguar a busca, em vez de confiar só no nome.
  function extrair(parte) {
    if (!parte) return { nome: null, pais: null };
    const m = parte.trim().replace(/[.,]+$/, '').match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    if (m) return { nome: m[1].trim(), pais: m[2].trim() };
    return { nome: parte.trim().replace(/[.,]+$/, ''), pais: null };
  }

  const a = extrair(partes[0]);
  const b = extrair(partes[1]);
  return { timeA: a.nome || null, timeB: b.nome || null, paisA: a.pais, paisB: b.pais };
}

// A API devolve o país em inglês ("Uruguay"), mas o usuário escreve em
// português ("Uruguai") — sem isso, a dica de país nunca bateria com nada.
const PAISES_PT_EN = {
  uruguai: 'uruguay', paraguai: 'paraguay', brasil: 'brazil', equador: 'ecuador',
  mexico: 'mexico', espanha: 'spain', inglaterra: 'england', italia: 'italy',
  alemanha: 'germany', franca: 'france', holanda: 'netherlands', belgica: 'belgium',
  suica: 'switzerland', russia: 'russia', turquia: 'turkey', grecia: 'greece',
  japao: 'japan', coreia: 'south korea', marrocos: 'morocco', egito: 'egypt',
};

function normalizarPais(p) {
  if (!p) return null;
  const limpo = p.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return PAISES_PT_EN[limpo] || limpo;
}

// Retorna { id, exato } em vez de só o id. "exato" indica se achamos um nome
// IGUAL (ou igual + país confirmado) ao texto que o usuário digitou. Quando
// "exato" é false, o código caiu pro primeiro resultado de busca por
// relevância da API — pode ser o time certo, mas pode ser um homônimo de
// outro país/divisão. Isso importa porque, se o time for o errado, TODOS os
// dados da análise (forma, H2H, odds) ficam errados de forma silenciosa e
// confiante — sem esse flag, nada no sistema detecta isso.
async function buscarIdTime(nome, headers, paisHint = null) {
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/teams?search=${encodeURIComponent(nome)}`,
      { headers }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const candidatos = data?.response || [];
    if (candidatos.length === 0) return null;

    // A API retorna por ordem de relevância interna, que nem sempre é a
    // seleção/clube certo (ex: pode vir um clube com nome parecido antes da
    // seleção nacional). Prioriza nome exatamente igual (case-insensitive);
    // se não houver, cai pro primeiro resultado como antes.
    const alvo = nome.trim().toLowerCase();
    const exatos = candidatos.filter(c => c.team?.name?.trim().toLowerCase() === alvo);

    // Nomes de clube se repetem entre países (River Plate, Nacional,
    // Independiente...). Se o usuário deu uma dica de país explícita e ela
    // bate com um dos candidatos de nome exato, usa esse — não o primeiro
    // que a API achar.
    if (paisHint && exatos.length > 1) {
      const paisNorm = normalizarPais(paisHint);
      const comPais = exatos.find(c => normalizarPais(c.team?.country) === paisNorm);
      if (comPais) return { id: comPais.team.id, exato: true };
    }

    if (exatos.length > 0) return { id: exatos[0].team.id, exato: true };
    return candidatos[0]?.team?.id ? { id: candidatos[0].team.id, exato: false } : null;
  } catch (e) {
    logErro('buscarIdTime', { nome, paisHint }, e);
    return null;
  }
}

async function buscarProximoJogo(teamId, headers) {
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/fixtures?team=${teamId}&next=1`,
      { headers }
    );
    if (res.ok) {
      const data = await res.json();
      const proximo = data?.response?.[0];
      if (proximo) return proximo;
    }
    // Sem próximo jogo agendado (time fora de temporada, eliminado, etc.) —
    // usa o último jogo já disputado pra ainda ter liga/temporada válidas
    // pra puxar estatísticas, em vez de desistir e deixar tudo nulo.
    const resUltimo = await fetchApiFootball(
      `https://v3.football.api-sports.io/fixtures?team=${teamId}&last=1`,
      { headers }
    );
    if (!resUltimo.ok) return null;
    const dataUltimo = await resUltimo.json();
    return dataUltimo?.response?.[0] || null;
  } catch (e) {
    logErro('buscarProximoJogo', { teamId }, e);
    return null;
  }
}

// OTIMIZAÇÃO (auditoria jul/2026 — rate limit): nome->id de time é
// praticamente permanente (clube não muda de ID). Reanalisar o mesmo
// confronto em mercados diferentes — comum no fluxo real (testar Dupla
// Chance, depois +0.5 Gols, no mesmo jogo) — hoje repete essa busca do
// zero toda vez. TTL de 24h: folgado o bastante pra cobrir qualquer sessão
// de testes/uso do dia, sem risco de ficar desatualizado (ID de time não
// muda de um dia pro outro).
const TTL_ID_TIME_MS = 24 * 60 * 60 * 1000;
async function buscarIdTimeCache(nome, headers, paisHint) {
  const chave = `idtime::${nome.trim().toLowerCase()}::${(paisHint || '').toLowerCase()}`;
  const cacheado = await getCached(chave, TTL_ID_TIME_MS);
  if (cacheado) return cacheado;
  const resultado = await buscarIdTime(nome, headers, paisHint);
  if (resultado) await setCached(chave, resultado);
  return resultado;
}

// Liga/temporada do "próximo jogo" muda pouco dentro do mesmo dia (só troca
// quando o time joga) — TTL mais curto que o de ID (3h) por segurança, mas
// ainda corta a chamada em qualquer reanálise próxima no tempo.
const TTL_PROXIMO_JOGO_MS = 3 * 60 * 60 * 1000;
async function buscarProximoJogoCache(teamId, headers) {
  const chave = `proximojogo::${teamId}`;
  const cacheado = await getCached(chave, TTL_PROXIMO_JOGO_MS);
  if (cacheado) return cacheado;
  const resultado = await buscarProximoJogo(teamId, headers);
  if (resultado) await setCached(chave, resultado);
  return resultado;
}

async function buscarHeadToHead(idA, idB, headers) {
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/fixtures/headtohead?h2h=${idA}-${idB}&last=10`,
      { headers }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data?.response || null;
  } catch (e) {
    logErro('buscarHeadToHead', { idA, idB }, e);
    return null;
  }
}

// Escanteios vivem num endpoint SEPARADO do de gols (/fixtures/statistics,
// por partida individual) — não tem como pegar "forma recente de escanteios"
// sem buscar jogo a jogo. Mais caro (1 chamada extra por partida), mas é o
// único jeito de ter dado real em vez de estimativa — usado só quando
// explicitamente pedido (mercado de escanteios, ou o preview de estatísticas).
export async function buscarEscanteiosJogo(fixtureId, headers) {
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/fixtures/statistics?fixture=${fixtureId}`,
      { headers }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const blocos = data?.response || [];
    let total = 0, achou = false;
    for (const b of blocos) {
      const stat = (b.statistics || []).find(s => s.type === 'Corner Kicks');
      if (stat && stat.value != null) { total += Number(stat.value) || 0; achou = true; }
    }
    return achou ? total : null;
  } catch (e) {
    logErro('buscarEscanteiosJogo', { fixtureId }, e);
    return null;
  }
}

// Busca escanteios de uma lista de partidas (cada uma com .fixture.id) em
// paralelo e devolve a média de escanteios TOTAIS (dos dois lados somados)
// por jogo, ignorando partidas sem esse dado disponível.
async function mediaEscanteios(fixtures, headers) {
  // Só jogos encerrados nos 90 minutos: em jogos com prorrogação (AET/PEN),
  // o endpoint de estatísticas soma os escanteios dos 120 minutos sem como
  // separar o tempo regulamentar — incluir esses jogos inflaria a média de
  // um dado que existe pra prever um mercado que liquida nos 90.
  const ids = fixtures
    .filter(f => f.fixture?.status?.short === 'FT' || f.fixture?.status?.short == null)
    .map(f => f.fixture?.id)
    .filter(Boolean);
  if (ids.length === 0) return null;
  const valores = await Promise.all(ids.map(id => buscarEscanteiosJogo(id, headers)));
  const validos = valores.filter(v => v != null);
  if (validos.length === 0) return null;
  return {
    jogos_considerados: validos.length,
    media_escanteios: +(validos.reduce((a, b) => a + b, 0) / validos.length).toFixed(2),
  };
}

// Acha o jogo EXATO entre os dois times que está por vir (não o próximo
// jogo de qualquer um deles isolado — esse precisa ser especificamente A x
// B), pra poder buscar a odd real DESSE confronto e identificar a
// competição exata em que ele está sendo disputado (não a próxima
// competição genérica de cada time isolado, que pode ser outra).
// Busca a posição na tabela de cada time — só usado no mercado "Dupla
// Chance", e só quando os dois times estão na MESMA liga+temporada (é o
// caso comum de liga doméstica; se divergem — ex: times de confederações
// diferentes — comparar posição em tabelas diferentes não diz nada útil,
// então nem tenta). Reforça (ou contradiz) o critério de "favorito claro"
// que hoje só olha média de gols — um time pode ter médias parecidas com
// o adversário mas estar 10 posições acima na tabela por eficiência
// (menos gols sofridos em jogos decisivos, não só volume). Retorna null
// em qualquer cenário sem tabela tradicional disponível (grupo de copa
// recém-começado, liga sem esse endpoint no plano da API) — nunca inventa
// posição a partir de outro dado.
async function buscarClassificacao(leagueId, season, idA, idB, headers) {
  if (!leagueId || !season) return null;
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/standings?league=${leagueId}&season=${season}`,
      { headers }
    );
    if (!res.ok) return null;
    const data = await res.json();
    // A API aninha em league.standings[0] pro caso comum (liga com tabela
    // única); ligas com grupos (ex: fase de grupos) trazem standings[1..N],
    // uma por grupo — não tenta adivinhar qual grupo é o certo nesse caso,
    // simplesmente não acha o time em standings[0] e retorna null.
    const tabela = data?.response?.[0]?.league?.standings?.[0] || [];
    if (tabela.length === 0) return null;
    const entradaA = tabela.find(t => t.team?.id === idA);
    const entradaB = tabela.find(t => t.team?.id === idB);
    if (!entradaA || !entradaB) return null;
    return {
      total_times_liga: tabela.length,
      time_a: { posicao: entradaA.rank, pontos: entradaA.points, saldo_gols: entradaA.goalsDiff },
      time_b: { posicao: entradaB.rank, pontos: entradaB.points, saldo_gols: entradaB.goalsDiff },
    };
  } catch (e) {
    logErro('buscarClassificacao', { leagueId, season }, e);
    return null;
  }
}

// Busca a partida EXATA por id. Usado quando o chamador já sabe qual é o
// confronto (scanner de grade e grade do dia já carregam o fixture.id vindo
// da API-Football). Substitui buscarFixtureFuturo nesses casos: aquele
// resolve "próximo confronto entre A e B", que pode ser um jogo DIFERENTE
// do que foi selecionado — bug real quando os dois times se enfrentam mais
// de uma vez na temporada, ou quando o H2H aponta pra outra competição.
async function buscarFixturePorId(fixtureId, headers) {
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/fixtures?id=${fixtureId}`,
      { headers }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const f = data?.response?.[0];
    if (!f) return null;
    return {
      id: f.fixture?.id || fixtureId,
      data: f.fixture?.date || null,
      ligaNome: f.league?.name || null,
      round: f.league?.round || null,
      // Nomes na grafia OFICIAL da API-Football. Quando existem, valem mais
      // que o texto digitado/montado pelo chamador: é a mesma string que a
      // base usa internamente, sem divergência de acento, hífen ou nome
      // composto.
      timeANome: f.teams?.home?.name || null,
      timeBNome: f.teams?.away?.name || null,
    };
  } catch (e) {
    logErro('buscarFixturePorId', { fixtureId }, e);
    return null;
  }
}

async function buscarFixtureFuturo(idA, idB, headers) {
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/fixtures/headtohead?h2h=${idA}-${idB}&next=1`,
      { headers }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const f = data?.response?.[0];
    if (!f) return null;
    return {
      id: f.fixture?.id || null,
      data: f.fixture?.date || null,
      ligaNome: f.league?.name || null,
      round: f.league?.round || null,
    };
  } catch (e) {
    logErro('buscarFixtureFuturo', { idA, idB }, e);
    return null;
  }
}

// Liga/copa têm estrutura estatística DIFERENTE: em liga doméstica os
// mesmos dois times se enfrentam todo ano (H2H rico) e mando de campo é
// estável; em copa/mata-mata (Copa do Mundo, Libertadores, Champions,
// Copa do Brasil) o confronto entre exatamente esses dois times pode ser
// raro ou inédito, e em torneios internacionais o jogo às vezes nem tem
// mando de campo real (sede neutra). H2H ausente numa copa não é "falta
// de dado" — é o normal estrutural. Detecta isso por palavras do "round"
// (fase de grupos, oitavas, etc. só existem em copa) e pelo nome da liga.
export function ehCompeticaoDeCopa(round, ligaNome) {
  const texto = `${round || ''} ${ligaNome || ''}`.toLowerCase();
  const padraoCopa = /group stage|grupo|round of|oitavas|quartas|quarter|semi|final|knockout|playoff|preliminary|qualif|copa|cup|champions|libertadores|sudamericana|mundial|world cup/i;
  const padraoLiga = /regular season|apertura|clausura/i;
  if (padraoLiga.test(texto) && !padraoCopa.test(texto)) return false;
  return padraoCopa.test(texto);
}

// Busca de odds (/odds) removida em dez/2026 pra economizar cota da
// API-Football (plano de 100 req/dia): a odd não influenciava score nem
// aprovação, só aparecia na tela. odds_mercado_real e odds_1x2_devigada
// seguem no retorno como null, e os Gates 7/8 (informativos) não disparam.

// Placar dos 90 MINUTOS de um fixture, independente de prorrogação.
// Em jogos decididos na prorrogação/pênaltis (status AET/PEN), o campo
// "goals" da API-Football inclui os gols do tempo extra — mas toda a
// estatística deste sistema existe pra prever mercados que liquidam nos 90
// minutos, então médias, H2H e forma precisam ser calculados sobre
// "score.fulltime" (placar ao fim do tempo normal) nesses jogos. Pra FT
// comum, goals e score.fulltime são idênticos e goals é mais confiável
// (sempre presente), então segue sendo a fonte padrão.
function golsRegulamentares(f) {
  const status = f?.fixture?.status?.short;
  if (status === 'AET' || status === 'PEN') {
    return { home: f?.score?.fulltime?.home ?? null, away: f?.score?.fulltime?.away ?? null };
  }
  return { home: f?.goals?.home ?? null, away: f?.goals?.away ?? null };
}

// Agrega uma lista de jogos (já filtrada) na perspectiva de um time
// específico — usado pra forma geral, só em casa, só fora, e últimos 5.
function agregarJogos(jogos, teamId) {
  let vitorias = 0, empates = 0, derrotas = 0;
  let golsMarcados = 0, golsSofridos = 0;
  let semSofrer = 0, semMarcar = 0, validos = 0;
  // 1º tempo: a API já manda o placar do intervalo em "score.halftime" de
  // cada jogo — só nunca tínhamos extraído. Sem isso, mercados como "-2.5
  // Gols 1T" não tinham nenhum dado real de 1º tempo pra se basear.
  let golsMarcados1T = 0, golsSofridos1T = 0, validos1T = 0, jogos1TBaixo = 0, jogos1TSemGols = 0;

  for (const f of jogos) {
    const homeId = f.teams?.home?.id, awayId = f.teams?.away?.id;
    // Se nenhum dos dois lados bate com o time que estamos agregando, o
    // registro está malformado/incompleto — pular em vez de assumir "fora"
    // por padrão e atribuir um placar que pode nem ser desse time.
    if (homeId !== teamId && awayId !== teamId) continue;
    const ehCasa = homeId === teamId;
    const placar90 = golsRegulamentares(f);
    const golsPro = ehCasa ? placar90.home : placar90.away;
    const golsContra = ehCasa ? placar90.away : placar90.home;
    if (golsPro == null || golsContra == null) continue;
    validos++;
    golsMarcados += golsPro;
    golsSofridos += golsContra;
    if (golsContra === 0) semSofrer++;
    if (golsPro === 0) semMarcar++;
    if (golsPro > golsContra) vitorias++;
    else if (golsPro === golsContra) empates++;
    else derrotas++;

    const ht = f.score?.halftime;
    const golsPro1T = ehCasa ? ht?.home : ht?.away;
    const golsContra1T = ehCasa ? ht?.away : ht?.home;
    if (golsPro1T != null && golsContra1T != null) {
      validos1T++;
      golsMarcados1T += golsPro1T;
      golsSofridos1T += golsContra1T;
      if (golsPro1T + golsContra1T <= 2) jogos1TBaixo++;
      if (golsPro1T + golsContra1T === 0) jogos1TSemGols++;
    }
  }
  if (validos === 0) return null;

  return {
    jogos_considerados: validos,
    vitorias, empates, derrotas,
    media_gols_marcados: +(golsMarcados / validos).toFixed(2),
    media_gols_sofridos: +(golsSofridos / validos).toFixed(2),
    jogos_sem_sofrer_gol: semSofrer,
    jogos_sem_marcar_gol: semMarcar,
    // Específico pro mercado de gols no 1º tempo — null se a API não trouxe
    // o placar do intervalo pra nenhum desses jogos (raro, mas acontece em
    // ligas menores).
    primeiro_tempo: validos1T === 0 ? null : {
      jogos_considerados: validos1T,
      media_gols_marcados_1t: +(golsMarcados1T / validos1T).toFixed(2),
      media_gols_sofridos_1t: +(golsSofridos1T / validos1T).toFixed(2),
      // % dos jogos desse time em que o total de gols no 1T (dos dois lados)
      // foi <= 2 — é literalmente a pergunta que o mercado "-2.5 Gols 1T" faz.
      pct_jogos_1t_total_baixo: +((jogos1TBaixo / validos1T) * 100).toFixed(0),
      // % dos jogos em que o 1T terminou 0x0 — o inverso é exatamente a
      // pergunta do mercado "+0.5 Gols 1T" (pelo menos 1 gol no intervalo).
      pct_jogos_1t_sem_gols: +((jogos1TSemGols / validos1T) * 100).toFixed(0),
    },
  };
}

// Estatísticas via /teams/statistics ficam PRESAS à liga+temporada do
// próximo jogo. Em torneios recém-iniciados (ex: fase de grupos de Copa do
// Mundo), isso reduz a amostra a 1-2 jogos mesmo que o time tenha dezenas de
// partidas recentes em eliminatórias/amistosos. Esta função busca os últimos
// jogos do time SEM esse travamento de competição, pra servir de base mais
// robusta quando a amostra "presa" à competição atual for pequena.
async function buscarFormaRecente(teamId, headers, qtd = 10, incluirEscanteios = false, debugTag = null, debugSink = null) {
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/fixtures?team=${teamId}&last=${qtd}`,
      { headers }
    );
    if (!res.ok) {
      if (debugSink && debugTag) debugSink[debugTag] = { ok: false, status: res.status, headersLimite: headersLimiteApi(res) };
      return null;
    }
    const data = await res.json();
    // DIAGNÓSTICO TEMPORÁRIO (remover depois de identificar a causa raiz):
    // grava no debugSink (que getFootballData anexa ao retorno final como
    // "_debug_raw") em vez de só console.error — assim o corpo cru da
    // resposta viaja até o dados_reais_snapshot salvo no Supabase, canal
    // que já provou ser confiável pra extrair esse tipo de informação.
    if (debugSink && debugTag) {
      debugSink[debugTag] = {
        ok: true,
        status: res.status,
        headersLimite: headersLimiteApi(res),
        temErrors: !!(data?.errors && Object.keys(data.errors).length > 0),
        errors: data?.errors || null,
        qtdResultados: Array.isArray(data?.response) ? data.response.length : `nao-array:${typeof data?.response}`,
        results: data?.results,
        paging: data?.paging,
        amostraCrua: JSON.stringify(data).slice(0, 500),
      };
    }
    if (data?.errors && Object.keys(data.errors).length > 0) {
      logErro('buscarFormaRecente_erro_no_corpo', { teamId, errors: data.errors }, new Error('API devolveu 200 com erro no corpo'));
      return null;
    }
    const jogos = (data?.response || [])
      // CORREÇÃO (auditoria jul/2026): o filtro anterior só aceitava 'FT' —
      // jogos de copa decididos na prorrogação/pênaltis (AET/PEN) sumiam
      // COMPLETAMENTE da forma recente, encolhendo a amostra de times em
      // mata-mata e enviesando a forma pra só jogos de liga. Agora entram,
      // e agregarJogos usa o placar dos 90 minutos (golsRegulamentares)
      // pra não inflar médias com gols de prorrogação.
      .filter(f => ['FT', 'AET', 'PEN'].includes(f.fixture?.status?.short))
      // Mais recente primeiro — garante que "últimos 5" sejam de fato os 5
      // mais recentes, independente da ordem que a API devolveu.
      .sort((a, b) => new Date(b.fixture?.date) - new Date(a.fixture?.date));
    if (jogos.length === 0) return null;

    const mandante = jogos.filter(f => f.teams?.home?.id === teamId);
    const visitante = jogos.filter(f => f.teams?.away?.id === teamId);

    return {
      // Geral: todos os jogos buscados, casa+fora misturados.
      ...agregarJogos(jogos, teamId),
      // Só em casa / só fora — efeito de mando de campo é real e relevante.
      como_mandante: agregarJogos(mandante, teamId),
      como_visitante: agregarJogos(visitante, teamId),
      // Últimos 5 (subconjunto dos mesmos jogos, já ordenados do mais
      // recente) — serve pra detectar mudança de momento vs. os últimos 10.
      ultimos_5: agregarJogos(jogos.slice(0, 5), teamId),
      // Escanteio só é buscado (1 chamada extra por partida) quando
      // explicitamente pedido — caro pra valer a pena quando ninguém vai usar.
      escanteios: incluirEscanteios ? await mediaEscanteios(jogos, headers) : null,
      // Lista crua dos últimos jogos (placar, data, mando) — fica disponível
      // pra quem quiser (preview de estatísticas), mas o analyze/route.js
      // remove esse campo antes de montar o prompt da IA, pra não inflar o
      // tamanho da chamada em toda análise só por causa de um recurso que
      // só a grade do dia usa.
      _jogos_recentes_brutos: jogos.slice(0, 10).map(f => {
        const placar90 = golsRegulamentares(f);
        return {
          data: f.fixture?.date,
          casa: f.teams?.home?.name,
          fora: f.teams?.away?.name,
          placar: `${placar90.home ?? '?'}-${placar90.away ?? '?'}`,
          eh_casa: f.teams?.home?.id === teamId,
        };
      }),
    };
  } catch (e) {
    logErro('buscarFormaRecente', { teamId }, e);
    return null;
  }
}

// /teams/statistics também devolve gols agrupados por faixa de minuto
// ("0-15", "16-30", "31-45", etc.) — uma visão de TEMPORADA INTEIRA de quando
// os gols desse time costumam sair, com amostra bem maior que os ~10 jogos
// usados pra calcular "primeiro_tempo" em forma_recente (que é derivado
// jogo a jogo do placar do intervalo). Usa os totais (não o "percentage" que
// a API já manda como string formatada) pra não depender de parsing de texto.
function pctGolsAteOIntervalo(porMinuto) {
  if (!porMinuto) return null;
  const faixas1T = ['0-15', '16-30', '31-45'];
  // Faixas de prorrogação ("91-105", "106-120") ficam FORA do total: o
  // denominador deve ser só os gols do tempo regulamentar, senão times com
  // jogos de mata-mata têm o pct de 1T deflacionado por gols que não
  // existem no universo dos mercados (que liquidam nos 90 minutos).
  const faixasProrrogacao = ['91-105', '106-120'];
  let total1T = 0, totalGeral = 0;
  for (const faixa of Object.keys(porMinuto)) {
    if (faixasProrrogacao.includes(faixa)) continue;
    const t = porMinuto[faixa]?.total;
    if (t == null) continue;
    totalGeral += t;
    if (faixas1T.includes(faixa)) total1T += t;
  }
  if (totalGeral === 0) return null;
  return +((total1T / totalGeral) * 100).toFixed(0);
}

async function buscarEstatisticasTime(teamId, leagueId, season, headers, debugTag = null, debugSink = null) {
  if (!leagueId || !season) return null;
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/teams/statistics?team=${teamId}&league=${leagueId}&season=${season}`,
      { headers }
    );
    if (!res.ok) {
      if (debugSink && debugTag) debugSink[debugTag] = { ok: false, status: res.status, leagueId, season, headersLimite: headersLimiteApi(res) };
      return null;
    }
    const data = await res.json();
    // DIAGNÓSTICO TEMPORÁRIO (remover depois de identificar a causa raiz).
    if (debugSink && debugTag) {
      debugSink[debugTag] = {
        ok: true,
        status: res.status,
        leagueId,
        season,
        headersLimite: headersLimiteApi(res),
        temErrors: !!(data?.errors && Object.keys(data.errors).length > 0),
        errors: data?.errors || null,
        temResponse: data?.response != null,
        results: data?.results,
        amostraCrua: JSON.stringify(data).slice(0, 500),
      };
    }
    if (data?.errors && Object.keys(data.errors).length > 0) {
      logErro('buscarEstatisticasTime_erro_no_corpo', { teamId, leagueId, season, errors: data.errors }, new Error('API devolveu 200 com erro no corpo'));
      return null;
    }
    const s = data?.response;
    if (!s || !s.fixtures) return null;
    return {
      jogos_disputados: s.fixtures?.played?.total ?? null,
      vitorias: s.fixtures?.wins?.total ?? null,
      empates: s.fixtures?.draws?.total ?? null,
      derrotas: s.fixtures?.loses?.total ?? null,
      media_gols_marcados: s.goals?.for?.average?.total ?? null,
      media_gols_sofridos: s.goals?.against?.average?.total ?? null,
      jogos_sem_sofrer_gol: s.clean_sheet?.total ?? null,
      jogos_sem_marcar_gol: s.failed_to_score?.total ?? null,
      // % dos gols da TEMPORADA (marcados/sofridos) que saíram até os 45min
      // — sinal de "começa rápido"/"começa devagar" com amostra de temporada
      // inteira, não só os últimos 10 jogos. Null se a API não trouxer esse
      // detalhamento pra essa liga/temporada (cobertura varia por competição).
      pct_gols_marcados_1t_temporada: pctGolsAteOIntervalo(s.goals?.for?.minute),
      pct_gols_sofridos_1t_temporada: pctGolsAteOIntervalo(s.goals?.against?.minute),
      // A própria resposta de /teams/statistics já vem com o recorte casa/fora
      // pra esses campos — não custa nenhuma chamada extra, só não estávamos
      // lendo. É uma segunda fonte de mando de campo (presa à temporada
      // atual), complementar ao "como_mandante/como_visitante" calculado a
      // partir dos jogos individuais em "forma_recente_time_a/b".
      como_mandante: s.fixtures?.played?.home != null ? {
        jogos_disputados: s.fixtures?.played?.home ?? null,
        vitorias: s.fixtures?.wins?.home ?? null,
        empates: s.fixtures?.draws?.home ?? null,
        derrotas: s.fixtures?.loses?.home ?? null,
        media_gols_marcados: s.goals?.for?.average?.home ?? null,
        media_gols_sofridos: s.goals?.against?.average?.home ?? null,
        jogos_sem_sofrer_gol: s.clean_sheet?.home ?? null,
        jogos_sem_marcar_gol: s.failed_to_score?.home ?? null,
      } : null,
      como_visitante: s.fixtures?.played?.away != null ? {
        jogos_disputados: s.fixtures?.played?.away ?? null,
        vitorias: s.fixtures?.wins?.away ?? null,
        empates: s.fixtures?.draws?.away ?? null,
        derrotas: s.fixtures?.loses?.away ?? null,
        media_gols_marcados: s.goals?.for?.average?.away ?? null,
        media_gols_sofridos: s.goals?.against?.average?.away ?? null,
        jogos_sem_sofrer_gol: s.clean_sheet?.away ?? null,
        jogos_sem_marcar_gol: s.failed_to_score?.away ?? null,
      } : null,
    };
  } catch (e) {
    logErro('buscarEstatisticasTime', { teamId, leagueId, season }, e);
    return null;
  }
}

// Amostra mínima pra considerar a estatística de temporada utilizável.
// Abaixo disso, um "total_de_jogos: 1" técnico é estatisticamente igual a
// não ter dado nenhum — não dá pra tirar média confiável de 1-2 jogos.
const AMOSTRA_MINIMA_ESTATISTICA_TEMPORADA = 3;

// BUG (auditoria jul/2026): leagueId/season pra estatística de temporada
// vêm do "próximo jogo" do time (buscarProximoJogo). Isso quebra sempre que
// o próprio próximo jogo É a estreia do time numa competição nova — copa
// continental (Champions/Europa/Conference League, fases preliminares) ou
// qualquer torneio recém-começado pro time. Nesses casos leagueIdA/B aponta
// pra uma competição em que o time jogou 0-1 partida na temporada, e
// /teams/statistics não tem amostra nenhuma pra devolver — retorna null (ou
// um objeto tecnicamente não-nulo mas com jogos_disputados baixíssimo),
// mesmo o time tendo uma temporada inteira de jogos reais na liga doméstica.
// Descobre a liga doméstica de pontos corridos do time (type "League", não
// "Cup" nem confederação) via /leagues?team=X&current=true. Times normalmente
// têm só uma liga doméstica ativa — pega a primeira do tipo "League" que a
// API retornar. Se não achar nenhuma (raro — seleção nacional, time sem liga
// doméstica ativa no momento), retorna null e o chamador mantém o que já tinha.
async function buscarLigaDomestica(teamId, headers) {
  try {
    const res = await fetchApiFootball(
      `https://v3.football.api-sports.io/leagues?team=${teamId}&current=true`,
      { headers }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const ligas = data?.response || [];
    const domestica = ligas.find(l => l.league?.type === 'League');
    if (!domestica) return null;
    const seasonAtual = domestica.seasons?.find(s => s.current) || domestica.seasons?.[domestica.seasons.length - 1];
    if (!seasonAtual) return null;
    return { leagueId: domestica.league.id, season: seasonAtual.year };
  } catch (e) {
    logErro('buscarLigaDomestica', { teamId }, e);
    return null;
  }
}

// Wrapper: tenta a estatística na liga do próximo jogo primeiro (comportamento
// original, zero custo extra no caso comum). Só dispara a chamada extra de
// fallback quando a amostra vier nula ou pequena demais pra ser confiável —
// aí sim busca a liga doméstica e tenta de novo nela. Se a liga doméstica for
// a MESMA que já tentou (time cuja próxima partida é na própria liga
// doméstica — caso comum, sem custo extra de fato nenhuma vez que já falhou
// por outro motivo que não "liga errada"), não repete a chamada à toa.
async function buscarEstatisticasComFallback(teamId, leagueId, season, headers, debugTag = null, debugSink = null) {
  const stats = await buscarEstatisticasTime(teamId, leagueId, season, headers, debugTag, debugSink);
  if (stats && (stats.jogos_disputados ?? 0) >= AMOSTRA_MINIMA_ESTATISTICA_TEMPORADA) {
    return stats;
  }

  const ligaDomestica = await buscarLigaDomestica(teamId, headers);
  if (!ligaDomestica) return stats;
  if (ligaDomestica.leagueId === leagueId && ligaDomestica.season === season) return stats;

  const statsDomestica = await buscarEstatisticasTime(
    teamId, ligaDomestica.leagueId, ligaDomestica.season, headers,
    debugTag ? `${debugTag}_fallback` : null, debugSink
  );
  // Só substitui se o fallback realmente trouxe amostra melhor — nunca troca
  // um dado (mesmo pequeno) por um null do fallback.
  if (statsDomestica && (statsDomestica.jogos_disputados ?? 0) >= (stats?.jogos_disputados ?? 0)) {
    return statsDomestica;
  }
  return stats;
}

// Monta um pacote de dados reais sobre o confronto. Retorna sempre um objeto
// explícito indicando o que foi possível obter, para o prompt nunca tratar
// dado ausente como dado real.
//
// opts.mercado: usado pela análise da IA (define critério de odds e, se
//   igual a "+8.5 Escanteios", ativa busca de escanteio automaticamente).
// opts.incluirEscanteios: força a busca de escanteio independente do
//   mercado — usado pelo preview de estatísticas na grade do dia, que quer
//   mostrar escanteio sempre, sem precisar fingir um mercado específico.
// Fixture congestion: dias desde o último jogo e quantos jogos o time
// disputou nos últimos 7/14 dias, contados a partir da data do PRÓXIMO
// jogo (não de "agora") — pra medir o desgaste real que o time vai levar
// pra entrada em campo, não desgaste até o momento em que a análise foi
// rodada. Se a data do próximo jogo ainda não foi resolvida (raro — H2H
// futuro não encontrado), cai pra "agora" como aproximação, com a mesma
// lista de jogos recentes já buscada (zero custo de API extra).
// Deliberadamente NÃO é um gate — calendário apertado nem sempre piora o
// desempenho (times grandes rotacionam elenco pra preservar titulares;
// times pequenos às vezes não têm profundidade de elenco pra rotacionar e
// SENTEM mais o desgaste). Direção do efeito depende de contexto que só a
// IA consegue julgar — por isso vira dado informativo + instrução no
// prompt (Regra 15), não reprovação automática.
function calcularDescanso(jogosRecentesBrutos, dataProximoJogo) {
  if (!jogosRecentesBrutos?.length) return null;
  const dataRef = dataProximoJogo ? new Date(dataProximoJogo) : new Date();
  const ordenados = [...jogosRecentesBrutos]
    .filter(j => j.data)
    .sort((a, b) => new Date(b.data) - new Date(a.data));
  if (ordenados.length === 0) return null;

  const diasDesde = j => (dataRef - new Date(j.data)) / 86400000;
  const diasDesdeUltimoJogo = Math.round(diasDesde(ordenados[0]));
  // Só conta jogos ANTES da data de referência (dias >= 0) — evita contar
  // o próprio jogo futuro caso ele já apareça na lista por algum motivo.
  const jogosUltimos7Dias = ordenados.filter(j => diasDesde(j) >= 0 && diasDesde(j) <= 7).length;
  const jogosUltimos14Dias = ordenados.filter(j => diasDesde(j) >= 0 && diasDesde(j) <= 14).length;

  return {
    dias_desde_ultimo_jogo: diasDesdeUltimoJogo,
    jogos_ultimos_7_dias: jogosUltimos7Dias,
    jogos_ultimos_14_dias: jogosUltimos14Dias,
  };
}

// opts.identificacao — caminho IDENTIFICADO (preferido).
//
// Quando o chamador já tem os identificadores numéricos da API-Football
// (scanner de grade e grade do dia carregam fixture.id, teams.home.id e
// teams.away.id direto da resposta de /fixtures), passar
// { fixtureId, timeAId, timeBId, ligaId, season } aqui faz a resolução por
// NOME ser pulada por inteiro.
//
// Por que isso importa: a busca por nome (teams?search=) falha ou acerta o
// time errado com acento, hífen, nome composto e homônimo entre países —
// e, pior, buscarFixtureFuturo depois resolvia "próximo confronto entre A e
// B", que pode ser outra partida. O caminho por ID elimina as duas classes
// de erro e ainda economiza chamadas.
//
// O caminho por NOME continua existindo, intocado, para a aba Análises,
// onde o confronto é digitado à mão e não existe id nenhum.
export async function getFootballData(jogo, opts = {}) {
  const { mercado = null, incluirEscanteios = null, identificacao = null } = opts;
  const key = process.env.FOOTBALL_API_KEY;
  if (!key) {
    return { disponivel: false, motivo: 'FOOTBALL_API_KEY não configurada.' };
  }
  const headers = { 'x-apisports-key': key };

  const idsFornecidos =
    Number.isFinite(Number(identificacao?.timeAId)) &&
    Number.isFinite(Number(identificacao?.timeBId));

  // Nomes seguem sendo extraídos do texto só para mensagem de erro e
  // exibição — nunca para identificar o time quando há id.
  const { timeA, timeB, paisA, paisB } = parseTimes(jogo);

  let matchA, matchB;
  if (idsFornecidos) {
    // Id vindo da própria API-Football é identificação exata por definição:
    // não houve palpite de nome, então match_exato não pode ser falso e o
    // Gate 0 (reprova quando os DOIS times vieram de match aproximado)
    // nunca dispara à toa nesse caminho.
    matchA = { id: Number(identificacao.timeAId), exato: true };
    matchB = { id: Number(identificacao.timeBId), exato: true };
  } else {
    if (!timeA || !timeB) {
      return { disponivel: false, motivo: 'Não foi possível identificar os dois times no texto informado (use "Time A vs Time B").' };
    }
    [matchA, matchB] = await Promise.all([
      buscarIdTimeCache(timeA, headers, paisA),
      buscarIdTimeCache(timeB, headers, paisB),
    ]);
    if (!matchA || !matchB) {
      const faltando = !matchA ? timeA : timeB;
      return { disponivel: false, motivo: `Time "${faltando}" não encontrado na base da API-Football.` };
    }
  }
  const idA = matchA.id, idB = matchB.id;

  // Cada time tem sua própria liga/temporada — times de confederações ou
  // campeonatos diferentes (comum em amistosos de seleções) não podem
  // compartilhar o mesmo contexto de liga, ou a busca de estatísticas do
  // outro time simplesmente não acha nada.
  //
  // Com ligaId/season vindos da própria partida, essa dedução é
  // desnecessária E menos correta: buscarProximoJogo pode devolver a
  // competição do PRÓXIMO jogo do time (uma copa, por exemplo) em vez da
  // competição do jogo que está sendo analisado. Quando o chamador informa
  // a liga da partida, ela vale para os dois times e ainda economiza duas
  // chamadas por análise. Sem essa informação, o comportamento antigo
  // continua igual.
  const ligaDaPartida = Number.isFinite(Number(identificacao?.ligaId))
    ? Number(identificacao.ligaId) : null;
  const seasonDaPartida = Number.isFinite(Number(identificacao?.season))
    ? Number(identificacao.season) : null;

  let proximoJogoA = null, proximoJogoB = null;
  let leagueIdA, seasonA, leagueIdB, seasonB;
  if (ligaDaPartida && seasonDaPartida) {
    leagueIdA = leagueIdB = ligaDaPartida;
    seasonA = seasonB = seasonDaPartida;
  } else {
    [proximoJogoA, proximoJogoB] = await Promise.all([
      buscarProximoJogoCache(idA, headers),
      buscarProximoJogoCache(idB, headers),
    ]);
    leagueIdA = proximoJogoA?.league?.id || null;
    seasonA = proximoJogoA?.league?.season || null;
    leagueIdB = proximoJogoB?.league?.id || null;
    seasonB = proximoJogoB?.league?.season || null;
  }

  // Escanteio é caro (1 chamada extra por partida) — só busca quando o
  // mercado selecionado de fato precisa desse dado, OU quando explicitamente
  // pedido via incluirEscanteios (preview de estatísticas).
  const precisaEscanteios = incluirEscanteios ?? (mercado === '+8.5 Escanteios');

  // Classificação faz sentido pros mercados que usam "favorito claro"/
  // "diferença de qualidade" como critério (Dupla Chance e, desde a adição
  // do Gate 15/16, também Lay Empate), e só quando os dois times estão
  // comprovadamente na mesma liga+temporada (senão a comparação de posição
  // não significa nada).
  const precisaClassificacao = (mercado === 'Dupla Chance' || mercado === 'Lay Empate') &&
    leagueIdA && leagueIdA === leagueIdB && seasonA === seasonB;

  // DIAGNÓSTICO TEMPORÁRIO (remover depois de identificar a causa raiz do
  // dado sumindo em silêncio): coleta o corpo cru das respostas de
  // estatística/forma recente aqui e anexa no retorno final como
  // "_debug_raw" — viaja até o dados_reais_snapshot no Supabase, canal já
  // confirmado confiável, em vez de depender do Vercel Logs.
  const _debugRaw = {};

  const [h2h, statsA, statsB, formaA, formaB, fixtureFuturo, classificacao] = await Promise.all([
    buscarHeadToHead(idA, idB, headers),
    buscarEstatisticasComFallback(idA, leagueIdA, seasonA, headers, 'estatisticas_a', _debugRaw),
    buscarEstatisticasComFallback(idB, leagueIdB, seasonB, headers, 'estatisticas_b', _debugRaw),
    buscarFormaRecente(idA, headers, 10, precisaEscanteios, 'forma_a', _debugRaw),
    buscarFormaRecente(idB, headers, 10, precisaEscanteios, 'forma_b', _debugRaw),
    Number.isFinite(Number(identificacao?.fixtureId))
      ? buscarFixturePorId(Number(identificacao.fixtureId), headers)
      : buscarFixtureFuturo(idA, idB, headers),
    precisaClassificacao ? buscarClassificacao(leagueIdA, seasonA, idA, idB, headers) : Promise.resolve(null),
  ]);

  // Escanteios do H2H — média dos confrontos diretos específicos entre
  // esses dois times, separada da forma recente geral de cada um.
  const escanteiosH2H = precisaEscanteios && h2h?.length
    ? await mediaEscanteios(h2h, headers)
    : null;

  const oddsReais = null;
  const oddsMatchWinner = null;

  // Prioriza a competição do confronto EXATO (achado via H2H) pra decidir
  // se é modo copa; se não achou esse confronto específico (ex: chaveamento
  // ainda não definido), usa o próximo jogo do time A como aproximação.
  const modoCopa = fixtureFuturo
    ? ehCompeticaoDeCopa(fixtureFuturo.round, fixtureFuturo.ligaNome)
    : ehCompeticaoDeCopa(proximoJogoA?.league?.round, proximoJogoA?.league?.name);

  const h2hResumido = (h2h || [])
    .slice(0, 10)
    .sort((a, b) => new Date(b.fixture?.date) - new Date(a.fixture?.date))
    .map(f => {
      // Placar dos 90 minutos — mesmo racional de golsRegulamentares: um
      // mata-mata que terminou 1-1 no tempo normal e 2-1 na prorrogação
      // precisa aparecer como "1-1" aqui, porque tanto a IA quanto os
      // Gates 13/18-22 leem esse placar pra prever mercados que liquidam
      // nos 90 minutos.
      const placar90 = golsRegulamentares(f);
      return {
        data: f.fixture?.date,
        // Calculado aqui no servidor, não deixado pra IA inferir da data —
        // tirar a IA de fazer aritmética de datas evita erro bobo e deixa a
        // instrução de "pesar o mais recente" objetiva e verificável.
        dias_atras: f.fixture?.date ? Math.round((Date.now() - new Date(f.fixture.date).getTime()) / 86400000) : null,
        casa: f.teams?.home?.name,
        fora: f.teams?.away?.name,
        placar: `${placar90.home ?? '?'}-${placar90.away ?? '?'}`,
        placar_1t: f.score?.halftime?.home != null
          ? `${f.score.halftime.home}-${f.score.halftime.away}`
          : null,
        // Indica se nesse confronto passado o mando de campo foi o mesmo do
        // jogo analisado agora (time A em casa) — confronto direto com o mesmo
        // mando vale mais como sinal do que um com os lados invertidos.
        mesmo_mando_atual: f.teams?.home?.id === idA,
      };
    });

  // A lista crua de jogos recentes é útil pro preview de estatísticas, mas
  // não precisa ir pro prompt da IA (ela já recebe os números agregados em
  // "forma_recente_time_a/b") — extrai pro nível superior e tira do objeto
  // que vira "DADOS" no prompt.
  const jogosRecentesA = formaA?._jogos_recentes_brutos || null;
  const jogosRecentesB = formaB?._jogos_recentes_brutos || null;
  if (formaA) delete formaA._jogos_recentes_brutos;
  if (formaB) delete formaB._jogos_recentes_brutos;

  // Anexado DEPOIS de tirar _jogos_recentes_brutos do que vai pro prompt,
  // mas calculado a partir da mesma lista (jogosRecentesA/B) — zero
  // chamada de API extra. Fica dentro de forma_recente_time_a/b (via
  // formaA.descanso) porque é semanticamente parte da forma recente do
  // time, não um bloco novo separado que a IA precisaria aprender a olhar.
  if (formaA) formaA.descanso = calcularDescanso(jogosRecentesA, fixtureFuturo?.data);
  if (formaB) formaB.descanso = calcularDescanso(jogosRecentesB, fixtureFuturo?.data);

  return {
    disponivel: true,
    // Prioriza a grafia oficial da API-Football quando o confronto foi
    // identificado por id; cai no texto do chamador só no caminho por nome.
    time_a: fixtureFuturo?.timeANome || timeA,
    time_b: fixtureFuturo?.timeBNome || timeB,
    // Confiança da identificação dos times: false quando o nome digitado
    // não bateu exatamente com nenhum time da base e o código caiu pro
    // primeiro resultado de busca por relevância — risco real de estar
    // analisando o time errado (homônimo de outro país/divisão), com toda
    // a análise saindo "confiante" em cima de dado da entidade errada.
    match_exato_a: matchA.exato,
    match_exato_b: matchB.exato,
    // IDs resolvidos dos dois times na base da API-Football — usado pelo
    // Gate 6 (correlação de exposição, em analyze/route.js) pra comparar
    // se dois sinais aprovados no mesmo dia são do MESMO confronto por ID,
    // não por texto (nome digitado pode variar: "Flamengo" vs "Flamengo RJ"
    // apontam pro mesmo id_time_a e não podem escapar da checagem por
    // divergência de grafia).
    id_time_a: idA,
    id_time_b: idB,
    // Id e data do confronto exato (Time A x Time B) — usado pro cron de
    // resolução automática de resultado conseguir, dias depois, buscar o
    // placar final desse jogo específico e fechar o loop de calibração sem
    // depender de alguém marcar manualmente.
    fixture_id: fixtureFuturo?.id || null,
    data_jogo: fixtureFuturo?.data || null,
    // No caminho identificado (por id) não existe "próximo jogo" resolvido —
    // a liga da partida é a que veio junto com a própria fixture, e é ela
    // que descreve o contexto correto dos dois times neste confronto.
    liga_time_a: proximoJogoA?.league?.name || fixtureFuturo?.ligaNome || null,
    liga_time_b: proximoJogoB?.league?.name || fixtureFuturo?.ligaNome || null,
    // Posição/pontos/saldo na tabela — null salvo quando mercado é "Dupla
    // Chance" ou "Lay Empate" E os dois times estão comprovadamente na
    // mesma liga+temporada (ver buscarClassificacao/precisaClassificacao).
    // Reforça o critério de "favorito claro"/"diferença de qualidade" com
    // um dado que médias de gols sozinhas não capturam: eficiência em jogos
    // decisivos, não só volume.
    classificacao,
    // De-vig via Match Winner — null salvo pra Dupla Chance/Lay Empate com
    // odds cotadas nos 3 resultados (ver Gate 8 em analyze/route.js).
    odds_1x2_devigada: oddsMatchWinner,
    temporada_time_a: seasonA,
    temporada_time_b: seasonB,
    // true = competição de copa/mata-mata (Copa do Mundo, Libertadores,
    // Champions, Copa do Brasil etc.) — nessas, H2H raro/ausente e amostra
    // pequena NA competição atual são NORMAIS, não falha de dado. Ver
    // regra correspondente no prompt.
    modo_copa: modoCopa,
    confrontos_diretos: h2hResumido.length ? h2hResumido : null,
    confrontos_diretos_indisponivel: h2hResumido.length === 0,
    // Estatísticas presas à competição/temporada do próximo jogo — útil
    // quando o time já tem amostra grande NESSA competição específica.
    estatisticas_time_a: statsA,
    estatisticas_time_b: statsB,
    estatisticas_indisponiveis: !statsA && !statsB,
    // Forma recente — últimos jogos do time em QUALQUER competição. Use como
    // base principal quando "estatisticas_time_a/b" tiver amostra pequena
    // (ex: torneio recém-iniciado), pois reflete o nível atual do time com
    // muito mais jogos de apoio.
    forma_recente_time_a: formaA,
    forma_recente_time_b: formaB,
    forma_recente_indisponivel: !formaA && !formaB,
    // Odd real de mercado (se o plano da API-Football cobrir /odds e o
    // mercado tiver mapeamento — ver ODDS_MAPA). Quando ausente, é só falta
    // de cobertura/dados, não falha — a IA segue estimando como antes.
    odds_mercado_real: oddsReais,
    // Média de escanteios nos confrontos diretos específicos (só calculado
    // quando incluirEscanteios/mercado de escanteios — null nos demais casos).
    escanteios_h2h: escanteiosH2H,
    // Lista crua de jogos recentes — só pro preview de estatísticas, fora do
    // que normalmente vira prompt (analyze/route.js ignora esses 2 campos).
    jogos_recentes_time_a: jogosRecentesA,
    jogos_recentes_time_b: jogosRecentesB,
    // DIAGNÓSTICO TEMPORÁRIO — remover este campo depois de resolver a
    // causa raiz. Não é usado pelo prompt da IA nem pelos Gates.
    _debug_raw: _debugRaw,
  };
}
