// Probabilidade final da análise = modelo estatístico + ajuste limitado da IA.
//
// ANTES: a IA dava "score" e "probabilidade_real" livremente, e o baseline
// Poisson era só uma âncora que ela podia ignorar com uma justificativa.
// Modelos de linguagem não são bem calibrados para dar números de
// probabilidade — o mesmo dado pode virar 84 ou 89 dependendo de como o
// texto foi lido.
//
// AGORA (MODO 'modelo'):
// - A probabilidade base vem SEMPRE do modelo (lib/poissonBaseline.js).
// - A IA devolve "ajuste_contexto_pp": quanto o contexto que o modelo NÃO vê
//   (H2H recente, mudança de momento, descanso, copa...) muda essa
//   probabilidade. O ajuste é limitado: até AJUSTE_MAX_NEGATIVO pra baixo e
//   AJUSTE_MAX_POSITIVO pra cima — assimétrico de propósito: é mais seguro
//   deixar a IA apontar risco do que inflar confiança.
// - score = probabilidade final (arredondada), na mesma escala que o
//   /api/calibracao já compara com a taxa de acerto real.
// - aprovado = score >= mínimo do mercado E a IA não vetou. A IA continua
//   podendo reprovar por motivo qualitativo, mas não pode mais aprovar algo
//   que o modelo não sustenta.
// - Os gates determinísticos rodam DEPOIS e continuam podendo reverter.
//
// Sem baseline (dado insuficiente pro modelo), o comportamento antigo é
// mantido: a IA decide, e isso fica registrado em _fonte_probabilidade.
//
// Pra voltar ao comportamento antigo de vez: MODO_PROBABILIDADE = 'ia'.

export const MODO_PROBABILIDADE = 'modelo';
export const AJUSTE_MAX_NEGATIVO = 10;
export const AJUSTE_MAX_POSITIVO = 5;

function limitar(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function aplicarProbabilidadeDoModelo(mercado, baseline, result, min) {
  const scoreIa = result.score;
  const probIa = result.probabilidade_real;
  const ajusteBruto = Number(result.ajuste_contexto_pp);
  const ajustePedido = Number.isFinite(ajusteBruto) ? Math.round(ajusteBruto) : 0;

  result._score_ia_original = scoreIa ?? null;
  result._probabilidade_ia_original = probIa ?? null;

  if (MODO_PROBABILIDADE !== 'modelo' || !baseline) {
    result._fonte_probabilidade = 'ia';
    return result;
  }

  let probModelo = baseline.probabilidade_estimada ?? null;
  let ladoDivergente = false;

  if (mercado === 'Dupla Chance') {
    const p1x = baseline.prob_1x, px2 = baseline.prob_x2;
    if (p1x == null || px2 == null) {
      result._fonte_probabilidade = 'ia';
      return result;
    }
    // O lado é definido pelo modelo: o favorito é quem tem maior chance de
    // não perder. Se a IA escolheu o outro lado, a análise dela foi feita em
    // cima do time errado — reprova em vez de reaproveitar o texto.
    const ladoModelo = p1x >= px2 ? '1X' : 'X2';
    if (result.lado_aprovado && result.lado_aprovado !== ladoModelo) {
      result.alertas = [
        ...(result.alertas || []),
        `[Modelo estatístico] A IA analisou o lado ${result.lado_aprovado}, mas o modelo aponta ${ladoModelo} como favorito (1X ${p1x}% / X2 ${px2}%). Divergência de favorito — sinal reprovado.`,
      ];
      ladoDivergente = true;
    }
    result.lado_aprovado = ladoModelo;
    probModelo = ladoModelo === '1X' ? p1x : px2;
  }

  if (probModelo == null) {
    result._fonte_probabilidade = 'ia';
    return result;
  }

  const ajuste = limitar(ajustePedido, -AJUSTE_MAX_NEGATIVO, AJUSTE_MAX_POSITIVO);
  const probFinal = limitar(probModelo + ajuste, 1, 99);
  const score = Math.round(probFinal);
  const vetoIa = result.aprovado === false;
  const bloqueado = vetoIa || ladoDivergente;

  result.probabilidade_real = +probFinal.toFixed(1);
  result.score = score;
  result.odds_estimada = (100 / probFinal).toFixed(2);
  result.aprovado = !bloqueado && score >= min;
  result.ajuste_contexto_pp = ajuste;
  result._fonte_probabilidade = 'modelo';
  result._probabilidade_modelo = probModelo;

  if (ajuste !== ajustePedido) {
    result.alertas = [
      ...(result.alertas || []),
      `[Modelo estatístico] A IA pediu ajuste de ${ajustePedido > 0 ? '+' : ''}${ajustePedido}pp; limitado a ${ajuste > 0 ? '+' : ''}${ajuste}pp (faixa permitida: -${AJUSTE_MAX_NEGATIVO} a +${AJUSTE_MAX_POSITIVO}).`,
    ];
  }
  if (vetoIa && !ladoDivergente && score >= min) {
    result.alertas = [
      ...(result.alertas || []),
      `[Modelo estatístico] O modelo chegou a ${score}% (mínimo ${min}%), mas a IA reprovou por critério qualitativo — mantido como reprovado.`,
    ];
  }
  return result;
}
