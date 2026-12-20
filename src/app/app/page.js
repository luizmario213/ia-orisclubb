'use client';
export const dynamic = 'force-dynamic';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { authFetch, getStoredUser, clearSession } from '@/lib/clientSession';
import { C, FONT_DISPLAY, FONT_BODY, FONT_MONO, LOGO_SRC } from '@/lib/theme';

const MKTS = [
  { id:'lay2x2',     label:'Lay 2x2',        min:82 },
  { id:'duplachance',label:'Dupla Chance',   min:86 },
  { id:'mais15',     label:'+1.5 Gols',      min:83 },
  { id:'mais05',     label:'+0.5 Gols',      min:88 },
  { id:'menos25',    label:'-2.5 Gols 1T',   min:86 },
  { id:'layempate',  label:'Lay Empate',     min:84 },
  { id:'under35',    label:'Under 3.5 Gols', min:85 },
  { id:'bttsnao',    label:'BTTS Não',       min:88 },
  { id:'mais05_1t',  label:'+0.5 Gols 1T',   min:85 },
  { id:'escanteios', label:'+8.5 Escanteios',min:85 },
];

// Sidebar agrupada (redesign do playbook): rótulo de seção em mono +
// itens com texto — substitui o rail de ícones minúsculos.
const NAV_GROUPS = [
  { label: '/ Operação', items: [
    { id:'analises',    label:'Análises',     icon:'M22 12h-4l-3 9L9 3l-3 9H2' },
    { id:'jogosdodia',  label:'Jogos do dia', icon:'M8 2v4 M16 2v4 M3 10h18 M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z' },
    // Em teste (beta): varredura da grade. Aba EXTRA — remover esta linha
    // desliga a feature inteira do menu se a calibração não se sustentar.
    { id:'scanner',     label:'Scanner',      beta:true, icon:'M12 2a10 10 0 1 0 10 10 M12 6a6 6 0 1 0 6 6 M12 12l6.5-6.5' },
  ]},
  { label: '/ Auditoria', items: [
    { id:'historico',   label:'Histórico',    icon:'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7z' },
    { id:'auditoria',   label:'Auditoria',    icon:'M9 11l3 3L22 4 M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11' },
    { id:'desempenho',  label:'Desempenho',   icon:'M23 6 13.5 15.5 8.5 10.5 1 18 M17 6 23 6 23 12' },
  ]},
];

function fmt(v) { return v?.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}) ?? '—'; }

// ── Elemento de assinatura: o anel de confiança ──
// Reaparece na marca (login/cadastro) e aqui no veredito — um fio visual que
// conecta a identidade ao dado em si, em vez de ser só decoração.
function ScoreRing({ score, color, size = 108 }) {
  const r = 42, cx = 52, cy = 52;
  const circ = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, score ?? 0)) / 100;
  const dash = circ * pct;
  return (
    <svg width={size} height={size} viewBox="0 0 104 104">
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={C.border} strokeWidth="6"/>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round"
        strokeDasharray={`${dash} ${circ}`} transform={`rotate(-90 ${cx} ${cy})`}
        style={{transition:'stroke-dasharray .7s cubic-bezier(.4,0,.2,1)', filter:`drop-shadow(0 0 7px ${color}90)`}}/>
      <text x={cx} y={cy - 3} textAnchor="middle" fill={color} fontWeight="800" fontSize="22"
        style={{fontFamily:FONT_MONO}}>{score ?? '—'}</text>
      <text x={cx} y={cy + 14} textAnchor="middle" fill={C.muted2} fontWeight="700" fontSize="9"
        style={{fontFamily:FONT_MONO, letterSpacing:'1px'}}>/100</text>
    </svg>
  );
}

// Painel de estatísticas da grade do dia — sem IA, só dado (forma recente,
// últimos resultados, H2H, escanteios quando disponível).
function StatsPanel({ dados }) {
  function formatarData(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleDateString('pt-BR', { day:'2-digit', month:'2-digit' });
    } catch { return ''; }
  }

  function resultadoJogo(j) {
    const partes = (j.placar || '?-?').split('-').map(Number);
    const [gh, ga] = partes;
    const golsPro = j.eh_casa ? gh : ga;
    const golsContra = j.eh_casa ? ga : gh;
    if (golsPro > golsContra) return { letra:'V', cor:C.green };
    if (golsPro < golsContra) return { letra:'D', cor:C.red };
    return { letra:'E', cor:C.muted };
  }

  // Bloco compacto de V-E-D + médias, reaproveitado pra geral/casa/fora.
  function ResumoForma({ titulo, forma }) {
    if (!forma) return (
      <div style={{fontSize:'10.5px',color:C.muted2,marginBottom:'4px'}}>{titulo}: sem dado</div>
    );
    return (
      <div style={{marginBottom:'6px'}}>
        <div style={{fontSize:'9.5px',fontWeight:700,color:C.muted2,letterSpacing:'.5px',textTransform:'uppercase',marginBottom:'2px'}}>{titulo}</div>
        <div style={{fontSize:'11.5px',color:C.text,fontFamily:FONT_MONO}}>
          {forma.vitorias}V {forma.empates}E {forma.derrotas}D
          <span style={{color:C.muted2}}> ({forma.jogos_considerados}j)</span>
          <span style={{color:C.muted}}> · {forma.media_gols_marcados}/{forma.media_gols_sofridos} gols</span>
        </div>
        {forma.primeiro_tempo && (
          <div style={{fontSize:'10.5px',color:C.orangeGlow,fontFamily:FONT_MONO,marginTop:'2px'}}>
            1T: {forma.primeiro_tempo.media_gols_marcados_1t}/{forma.primeiro_tempo.media_gols_sofridos_1t} gols
            <span style={{color:C.muted2}}> · {forma.primeiro_tempo.pct_jogos_1t_total_baixo}% até 2 gols no 1T</span>
          </div>
        )}
      </div>
    );
  }

  function ListaJogos({ jogos }) {
    if (!jogos || jogos.length === 0) return (
      <div style={{fontSize:'10.5px',color:C.muted2,marginTop:'4px'}}>Sem jogos recentes disponíveis.</div>
    );
    return (
      <div style={{marginTop:'8px'}}>
        <div style={{fontSize:'9.5px',fontWeight:700,color:C.muted2,letterSpacing:'.5px',textTransform:'uppercase',marginBottom:'4px'}}>Últimos jogos</div>
        <div style={{display:'flex',flexDirection:'column',gap:'3px'}}>
          {jogos.map((j, i) => {
            const { letra, cor } = resultadoJogo(j);
            const adversario = j.eh_casa ? j.fora : j.casa;
            return (
              <div key={i} style={{display:'flex',alignItems:'center',gap:'6px',fontSize:'10.5px'}}>
                <span style={{width:'15px',height:'15px',flexShrink:0,display:'inline-flex',alignItems:'center',justifyContent:'center',borderRadius:'3px',background:`${cor}22`,color:cor,fontWeight:800,fontSize:'8.5px',fontFamily:FONT_MONO}}>{letra}</span>
                <span style={{color:C.muted2,fontFamily:FONT_MONO,flexShrink:0}}>{formatarData(j.data)}</span>
                <span style={{color:C.muted,flexShrink:0}}>{j.eh_casa ? 'casa' : 'fora'}</span>
                <span style={{color:C.text,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',flex:1}}>{adversario}</span>
                <span style={{color:C.text,fontWeight:700,fontFamily:FONT_MONO,flexShrink:0}}>{j.placar}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  function ColunaTime({ nome, forma, jogos }) {
    return (
      <div style={{flex:1,minWidth:0}}>
        <div style={{fontSize:'13px',fontWeight:700,color:C.text,marginBottom:'8px',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{nome}</div>
        {forma ? (
          <>
            <ResumoForma titulo="Geral" forma={forma}/>
            <ResumoForma titulo="Em casa" forma={forma.como_mandante}/>
            <ResumoForma titulo="Fora" forma={forma.como_visitante}/>
            {forma.escanteios && (
              <div style={{fontSize:'11px',color:C.orangeGlow,marginBottom:'6px',fontFamily:FONT_MONO}}>
                ⛳ {forma.escanteios.media_escanteios} escanteios/jogo ({forma.escanteios.jogos_considerados}j)
              </div>
            )}
            <ListaJogos jogos={jogos}/>
          </>
        ) : (
          <div style={{fontSize:'11px',color:C.muted2}}>Sem dado disponível</div>
        )}
      </div>
    );
  }

  return (
    <div style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'16px'}}>
      <div style={{display:'flex',gap:'20px',marginBottom:'16px',flexWrap:'wrap'}}>
        <ColunaTime nome={dados.time_a} forma={dados.forma_recente_time_a} jogos={dados.jogos_recentes_time_a}/>
        <div style={{width:'1px',background:C.border,flexShrink:0}}/>
        <ColunaTime nome={dados.time_b} forma={dados.forma_recente_time_b} jogos={dados.jogos_recentes_time_b}/>
      </div>

      {dados.modo_copa && (
        <div style={{fontSize:'10.5px',color:C.muted2,marginBottom:'10px',background:C.bg4,padding:'6px 9px',borderRadius:'2px'}}>
          🏆 Competição de copa/mata-mata — H2H raro e mando de campo menos relevante são esperados aqui.
        </div>
      )}

      {dados.escanteios_h2h && (
        <div style={{fontSize:'11px',color:C.orangeGlow,marginBottom:'10px',fontFamily:FONT_MONO}}>
          ⛳ H2H: média de {dados.escanteios_h2h.media_escanteios} escanteios/jogo ({dados.escanteios_h2h.jogos_considerados} jogos)
        </div>
      )}

      {dados.confrontos_diretos ? (
        <div>
          <div style={{fontSize:'10px',fontWeight:700,color:C.muted2,letterSpacing:'1px',textTransform:'uppercase',marginBottom:'7px'}}>Confrontos diretos ({dados.confrontos_diretos.length})</div>
          <div style={{display:'flex',flexDirection:'column',gap:'5px'}}>
            {dados.confrontos_diretos.map((h, i) => (
              <div key={i} style={{display:'flex',alignItems:'center',gap:'8px',fontSize:'11px',color:C.muted,flexWrap:'wrap'}}>
                <span style={{color:C.muted2,fontFamily:FONT_MONO,flexShrink:0,width:'42px'}}>{formatarData(h.data)}</span>
                <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',flex:1,minWidth:'80px'}}>{h.casa} x {h.fora}</span>
                <span style={{fontFamily:FONT_MONO,fontWeight:700,color:C.text,flexShrink:0}}>{h.placar}</span>
                {h.placar_1t && <span style={{fontSize:'9.5px',color:C.muted2,fontFamily:FONT_MONO,flexShrink:0}}>(1T {h.placar_1t})</span>}
                {h.mesmo_mando_atual && <span style={{fontSize:'9px',color:C.orangeGlow,flexShrink:0,border:`1px solid ${C.orangeBorder}`,borderRadius:'4px',padding:'1px 4px'}}>mesmo mando</span>}
                {h.dias_atras != null && h.dias_atras > 730 && <span style={{fontSize:'9px',color:C.muted2,flexShrink:0}}>+2 anos</span>}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div style={{fontSize:'11px',color:C.muted2}}>Sem confrontos diretos recentes disponíveis.</div>
      )}
    </div>
  );
}

export default function App() {
  const router = useRouter();
  const [tab, setTab] = useState('analises');
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);

  // Análises state
  const [jogo, setJogo] = useState('');
  const [mkt, setMkt] = useState('Lay 2x2');
  const [stake, setStake] = useState('');
  const [odd, setOdd] = useState('');
  const [decisao, setDecisao] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [result, setResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState(null);

  // Histórico state
  const [signals, setSignals] = useState([]);
  const [loadingSignals, setLoadingSignals] = useState(false);
  const [detalheAberto, setDetalheAberto] = useState(null);
  const [analisesHistorico, setAnalisesHistorico] = useState([]);
  const [loadingAnalises, setLoadingAnalises] = useState(false);
  const [analisesError, setAnalisesError] = useState(null);
  const [marcandoId, setMarcandoId] = useState(null);
  const [filtroAuditoria, setFiltroAuditoria] = useState('todas'); // todas | aprovadas | reprovadas | sem_resultado
  const [updatingId, setUpdatingId] = useState(null);

  // Jogos do dia state
  const [jogosDoDia, setJogosDoDia] = useState([]);
  const [loadingJogos, setLoadingJogos] = useState(false);
  const [jogosError, setJogosError] = useState(null);
  const [dataJogos, setDataJogos] = useState(null);

  // Preview de estatísticas por jogo (botão "Ver estatísticas" na grade do
  // dia) — cache em memória por confronto, pra não rebuscar ao reabrir.
  const [statsAberto, setStatsAberto] = useState(null);
  const [statsCache, setStatsCache] = useState({});
  const [statsLoading, setStatsLoading] = useState(null);
  const [statsErro, setStatsErro] = useState({});

  // Saúde do sistema (substitui o "IA Online" estático por uma checagem real)
  const [health, setHealth] = useState(null);

  // ── SCANNER DE GRADE (beta) ──
  // Triagem barata via /api/scanner/triagem; a análise completa reusa o
  // /api/analyze existente, chamado daqui um jogo por vez (o frontend É o
  // orquestrador — sem cron novo, sem fila no backend, e cada análise cai
  // em analises_historico com origem 'scanner' pra calibração separada).
  // Custo de manter a aba aberta durante a varredura: aceitável pra
  // ferramenta interna; se um dia virar feature de assinante, isso migra
  // pra fila de verdade no backend.
  const [scanTriagem, setScanTriagem] = useState(null);
  const [scanTriagemLoading, setScanTriagemLoading] = useState(false);
  const [scanErro, setScanErro] = useState(null);
  const [scanRodando, setScanRodando] = useState(false);
  const [scanIdx, setScanIdx] = useState(0);
  const [scanResultados, setScanResultados] = useState([]);
  const [scanDetalhe, setScanDetalhe] = useState(null);
  const [scanRegistrando, setScanRegistrando] = useState(null);
  const [scanRegistrados, setScanRegistrados] = useState({});
  const [scanDispensados, setScanDispensados] = useState({});
  const [scanVerDescartes, setScanVerDescartes] = useState(false);
  // Sub-aba interna do scanner: aptos | aprovados | rejeitados
  const [scanSub, setScanSub] = useState('aptos');
  const [scanVerReprovados, setScanVerReprovados] = useState(false);
  // Data varrida pelo scanner. null = hoje (o backend resolve o fuso). Sai
  // do mesmo controle de navegação usado na aba Jogos do Dia, pra varrer a
  // grade de amanhã de manhã ou reprocessar um dia anterior.
  const [scanData, setScanData] = useState(null);
  // Identificação do confronto atual da aba Análises. Só existe quando o
  // jogo chegou pela grade do dia (que traz os ids). Digitação manual
  // zera esse estado: aí o backend volta a resolver por nome, que é o
  // único caminho possível quando não há id nenhum.
  const [jogoIdent, setJogoIdent] = useState(null);
  // Ref (não state) de propósito: o loop assíncrono lê o valor ATUAL na
  // hora de decidir se continua — state capturado na closure não serviria.
  const scanCancelRef = useRef(false);

  async function carregarTriagem(refresh = false, dataAlvo = undefined) {
    setScanTriagemLoading(true); setScanErro(null);
    if (refresh) { setScanResultados([]); setScanRegistrados({}); setScanDispensados({}); }
    try {
      // dataAlvo === undefined mantém a data atual da tela; null volta pra
      // hoje. Sem parâmetro de data, o backend assume hoje sozinho.
      const alvo = dataAlvo === undefined ? scanData : dataAlvo;
      const qs = new URLSearchParams();
      if (alvo) qs.set('data', alvo);
      if (refresh) qs.set('refresh', '1');
      const sufixo = qs.toString() ? `?${qs}` : '';
      const { res, sessionExpired } = await authFetch(`/api/scanner/triagem${sufixo}`);
      if (sessionExpired) { goToLoginExpired(); return; }
      const data = await res.json();
      if (!res.ok) { setScanErro(data?.error || 'Falha na triagem da grade.'); return; }
      setScanTriagem(data);
      // Ecoa a data que o backend efetivamente varreu — é ela que vira base
      // da navegação, não o palpite do cliente.
      setScanData(data?.data || null);
    } catch { setScanErro('Erro de conexão na triagem.'); }
    finally { setScanTriagemLoading(false); }
  }

  async function rodarScanner() {
    const chaveDe = a => a.chave || `${a.fixtureId}::${a.mercado}`;
    const aptos = (scanTriagem?.aptos || []).filter(a => !scanDispensados[chaveDe(a)]);
    if (!aptos.length || scanRodando) return;
    scanCancelRef.current = false;
    setScanRodando(true); setScanResultados([]); setScanIdx(0); setScanErro(null); setScanSub('aptos');
    // Sequencial DE PROPÓSITO: cada /api/analyze já dispara 7-9 chamadas de
    // API-Football por dentro (serializadas pelo semáforo do fetchUtil) +
    // 1 chamada de IA. Paralelizar aqui só empilharia timeout em cima do
    // rate limit — a espera é o comportamento correto, não uma limitação.
    for (let i = 0; i < aptos.length; i++) {
      if (scanCancelRef.current) break;
      const item = aptos[i];
      setScanIdx(i);
      try {
        const { res, sessionExpired } = await authFetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // identificacao: ids numéricos que a triagem já trouxe da
          // API-Football. Com eles o backend analisa EXATAMENTE esta
          // partida, sem procurar time por nome (que quebra com acento,
          // hífen e nome composto) e sem resolver "próximo confronto entre
          // A e B", que pode ser outro jogo.
          body: JSON.stringify({
            jogo: `${item.timeA} vs ${item.timeB}`,
            mercado: item.mercado,
            origem: 'scanner',
            identificacao: {
              fixtureId: item.fixtureId ?? null,
              timeAId: item.timeAId ?? null,
              timeBId: item.timeBId ?? null,
              ligaId: item.ligaId ?? null,
              season: item.season ?? null,
            },
          }),
        });
        if (sessionExpired) { setScanRodando(false); goToLoginExpired(); return; }
        const data = await res.json();
        setScanResultados(prev => [...prev, { item, result: res.ok ? data : null, erro: !res.ok }]);
      } catch {
        setScanResultados(prev => [...prev, { item, result: null, erro: true }]);
      }
    }
    setScanIdx(aptos.length);
    setScanRodando(false);
    // Terminou a varredura: o que interessa agora é o resultado, não a fila.
    setScanSub('aprovados');
  }

  function pararScanner() { scanCancelRef.current = true; }

  // Navegação de data do scanner — mesma janela e mesmos limites da aba
  // Jogos do Dia (7 dias pra trás, 2 pra frente), pra não existirem duas
  // regras diferentes de "até onde dá pra ir" dentro do mesmo app.
  function scannerIrParaDia(dias) {
    if (scanRodando || scanTriagemLoading) return;
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const base = scanData || hoje;
    const destino = deslocarData(base, dias);
    if (dias > 0 && destino > deslocarData(hoje, 2)) return;
    if (dias < 0 && destino < deslocarData(hoje, -7)) return;
    setScanTriagem(null); setScanResultados([]); setScanRegistrados({}); setScanDispensados({});
    setScanSub('aptos'); setScanData(destino);
    carregarTriagem(false, destino);
  }

  function scannerIrParaHoje() {
    if (scanRodando || scanTriagemLoading) return;
    setScanTriagem(null); setScanResultados([]); setScanRegistrados({}); setScanDispensados({});
    setScanSub('aptos'); setScanData(null);
    carregarTriagem(false, null);
  }

  function scannerLimiteFuturo() {
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    return (scanData || hoje) >= deslocarData(hoje, 2);
  }

  function scannerLimitePassado() {
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    return (scanData || hoje) <= deslocarData(hoje, -7);
  }

  // "Aprovar" do ranking = registrar como sinal 'pegar', mesmo mapeamento do
  // saveSignal da aba Análises. Odd vem da estimativa da análise como ponto
  // de partida — o trader ajusta a real na corretora; stake fica em aberto.
  async function registrarSinalScanner(entry) {
    const r = entry.result;
    if (!r || scanRegistrando) return;
    const k = entry.item.chave || `${entry.item.fixtureId}::${entry.item.mercado}`;
    setScanRegistrando(k);
    try {
      const body = {
        evento: r.evento || entry.item.evento,
        competicao: r.competicao,
        mercado: entry.item.mercado,
        score: r.score,
        min_score: r._minScore ?? null,
        criterios_ok: r.criterios_atendidos || [],
        criterios_no: r.criterios_nao_atendidos || [],
        alertas: r.alertas || [],
        insight: r.insight,
        resumo: r.resumo,
        decisao: 'pegar',
        odd: parseFloat(r.odds_estimada) || null,
        stake: null,
      };
      const { res, sessionExpired } = await authFetch('/api/signals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (sessionExpired) { goToLoginExpired(); return; }
      if (res.ok) setScanRegistrados(prev => ({ ...prev, [k]: true }));
      else setScanErro('Falha ao registrar o sinal — tente de novo.');
    } catch { setScanErro('Erro de conexão ao registrar o sinal.'); }
    finally { setScanRegistrando(null); }
  }

  useEffect(() => {
    if (!authReady) return;
    (async () => {
      try {
        const { res } = await authFetch('/api/health');
        if (res?.ok) setHealth(await res.json());
      } catch {}
    })();
  }, [authReady]);

  useEffect(() => {
    // Antes isso checava um token de localStorage (síncrono, mas mentiroso
    // — não provava que a sessão era válida, só que existia alguma coisa
    // salva). Agora o token vive só em cookie httpOnly, invisível pro JS,
    // então a única forma real de saber se a sessão é válida é perguntar
    // pro servidor. /api/auth/me já faz exatamente isso (usa getSession,
    // que lê o cookie) e authFetch já cuida do retry com refresh se o
    // access_token tiver expirado.
    (async () => {
      const { res, sessionExpired } = await authFetch('/api/auth/me');
      if (sessionExpired || !res?.ok) { router.push('/login'); return; }
      const data = await res.json();
      setUser(data.user || getStoredUser());
      setAuthReady(true);
    })();
  }, [router]);

  useEffect(() => {
    if (authReady && tab === 'historico') loadSignals();
    if (authReady && tab === 'desempenho') { loadSignals(); loadAnalisesHistorico(); }
    if (authReady && tab === 'auditoria') loadAnalisesHistorico();
    if (authReady && tab === 'jogosdodia' && jogosDoDia.length === 0 && !jogosError) loadJogosDoDia();
    if (authReady && tab === 'scanner' && !scanTriagem && !scanErro && !scanTriagemLoading) carregarTriagem();
  }, [tab, authReady]);

  function goToLoginExpired() {
    clearSession();
    router.push('/login?msg=sessao-expirada');
  }

  const loadSignals = useCallback(async () => {
    setLoadingSignals(true);
    try {
      const { res, sessionExpired } = await authFetch('/api/signals');
      if (sessionExpired) { goToLoginExpired(); return; }
      const data = await res.json();
      if (data.signals) setSignals(data.signals);
    } catch {} finally { setLoadingSignals(false); }
  }, []);

  // Carrega o universo COMPLETO de análises reais já feitas (aprovadas e
  // reprovadas, pegas ou não) — é o dado que falta pra calibrar o sistema
  // sem viés de "só medi o que escolhi apostar".
  const loadAnalisesHistorico = useCallback(async () => {
    setLoadingAnalises(true); setAnalisesError(null);
    try {
      const { res, sessionExpired } = await authFetch('/api/analises-historico');
      if (sessionExpired) { goToLoginExpired(); return; }
      const data = await res.json();
      if (!res.ok) { setAnalisesError(data?.error || 'Não foi possível carregar a auditoria.'); return; }
      setAnalisesHistorico(data.analises || []);
    } catch { setAnalisesError('Erro de conexão ao buscar a auditoria.'); }
    finally { setLoadingAnalises(false); }
  }, []);

  // Marca o resultado real de uma análise mesmo que o usuário não tenha
  // apostado nela — é assim que sinal REJEITADO entra na conta também.
  async function marcarResultadoAnalise(id, resultado) {
    setMarcandoId(id);
    try {
      const { sessionExpired } = await authFetch('/api/analises-historico', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, resultado }),
      });
      if (sessionExpired) { goToLoginExpired(); return; }
      await loadAnalisesHistorico();
    } catch {} finally { setMarcandoId(null); }
  }

  // dataAlvo opcional, formato YYYY-MM-DD. Sem isso, o backend assume HOJE
  // (fuso America/Sao_Paulo) — é assim que o botão "Hoje" funciona, sem
  // precisar a gente calcular a data de hoje duas vezes (cliente e servidor).
  const loadJogosDoDia = useCallback(async (dataAlvo) => {
    setLoadingJogos(true); setJogosError(null);
    try {
      const qs = dataAlvo ? `?data=${dataAlvo}` : '';
      const { res, sessionExpired } = await authFetch(`/api/jogos-do-dia${qs}`);
      if (sessionExpired) { goToLoginExpired(); return; }
      const data = await res.json();
      if (!res.ok) { setJogosError(data?.error || 'Não foi possível carregar os jogos do dia.'); return; }
      setJogosDoDia(data.jogos || []);
      setDataJogos(data.data || null);
    } catch { setJogosError('Erro de conexão ao buscar os jogos do dia.'); }
    finally { setLoadingJogos(false); }
  }, []);

  // Desloca uma data YYYY-MM-DD em N dias (positivo = futuro, negativo =
  // passado). Math em UTC puro pra não sofrer de virada de dia por fuso
  // horário do navegador — a string YYYY-MM-DD já é a "verdade", não precisa
  // reinterpretar em horário local.
  function deslocarData(dataISO, dias) {
    const [y, m, d] = dataISO.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + dias);
    return dt.toISOString().slice(0, 10);
  }

  function irParaDia(dias) {
    // Base: a data que já está na tela (dataJogos) — se ainda não carregou
    // nenhuma vez, usa hoje em America/Sao_Paulo como ponto de partida, igual
    // ao default do backend.
    const base = dataJogos || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const destino = deslocarData(base, dias);
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    // Reforço dos limites aqui dentro (não só no `disabled` dos botões) —
    // assim nenhuma chamada de navegação fora da janela permitida acontece
    // mesmo que o botão seja acionado fora do estado esperado.
    if (dias > 0) {
      const maxData = deslocarData(hoje, 2);
      if (destino > maxData) return;
    } else if (dias < 0) {
      const minData = deslocarData(hoje, -7);
      if (destino < minData) return;
    }
    loadJogosDoDia(destino);
  }

  function irParaHoje() {
    loadJogosDoDia();
  }

  // Trava a navegação em até 2 dias no futuro a partir de HOJE (não a partir
  // do dia que está na tela) — sem isso, ficar clicando ▶ repetido foge cada
  // vez mais de "hoje" sem limite, gastando chamada de API-Football pra
  // datas cada vez mais distantes que ninguém costuma analisar de verdade.
  function limiteFuturoAtingido() {
    if (!dataJogos) return false;
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const maxData = deslocarData(hoje, 2);
    return dataJogos >= maxData;
  }

  // Mesma lógica pro passado — 7 dias antes de hoje.
  function limitePassadoAtingido() {
    if (!dataJogos) return false;
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const minData = deslocarData(hoje, -7);
    return dataJogos <= minData;
  }

  // Clique num jogo da grade já leva pra Análises com o confronto preenchido.
  // Recebe o objeto do jogo (não só os nomes) pra levar junto os ids da
  // API-Football — assim a análise disparada dali identifica a partida
  // exata em vez de procurar os times por nome.
  function analisarJogoDaGrade(j) {
    setJogo(`${j.timeA} vs ${j.timeB}`);
    setJogoIdent({
      fixtureId: j.id ?? null,
      timeAId: j.timeAId ?? null,
      timeBId: j.timeBId ?? null,
      ligaId: j.ligaId ?? null,
      season: j.season ?? null,
    });
    setResult(null); setDecisao(null); setSaved(false);
    setTab('analises');
  }

  // Abre/fecha o painel de estatísticas de um jogo da grade do dia. Não
  // chama IA — é só dado real (forma recente, H2H, escanteios), com cache
  // local pra não rebuscar se o usuário fechar e abrir de novo.
  async function toggleStats(j) {
    const key = `${j.timeA}|${j.timeB}`;
    if (statsAberto === key) { setStatsAberto(null); return; }
    setStatsAberto(key);
    if (statsCache[key] || statsLoading === key) return;
    setStatsLoading(key);
    setStatsErro(prev => ({ ...prev, [key]: null }));
    try {
      const jogoStr = `${j.timeA} vs ${j.timeB}`;
      const { res, sessionExpired } = await authFetch(`/api/team-stats?jogo=${encodeURIComponent(jogoStr)}`);
      if (sessionExpired) { goToLoginExpired(); return; }
      const data = await res.json();
      if (!res.ok) { setStatsErro(prev => ({ ...prev, [key]: data?.error || 'Não foi possível carregar estatísticas.' })); return; }
      setStatsCache(prev => ({ ...prev, [key]: data }));
    } catch {
      setStatsErro(prev => ({ ...prev, [key]: 'Erro de conexão ao buscar estatísticas.' }));
    } finally {
      setStatsLoading(null);
    }
  }

  async function analyze() {
    if (!jogo.trim()) return;
    setAnalyzing(true); setResult(null); setDecisao(null); setSaved(false); setSaveError(null);
    try {
      const { res, sessionExpired } = await authFetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jogo, mercado: mkt, identificacao: jogoIdent || undefined }),
      });
      if (sessionExpired) { goToLoginExpired(); return; }
      const data = await res.json();
      if (!res.ok) { setResult({ _error: true, _msg: data?.error || null }); return; }
      setResult(data);
    } catch { setResult({ _error: true }); }
    finally { setAnalyzing(false); }
  }

  async function saveSignal() {
    if (!result || !decisao) return;
    setSaving(true);
    try {
      const body = {
        evento: result.evento || jogo,
        competicao: result.competicao,
        mercado: mkt,
        score: result.score,
        min_score: result._minScore ?? mktInfo.min,
        criterios_ok: result.criterios_atendidos || [],
        criterios_no: result.criterios_nao_atendidos || [],
        alertas: result.alertas || [],
        insight: result.insight,
        resumo: result.resumo,
        decisao,
        odd: decisao === 'pegar' ? parseFloat(odd) || null : null,
        stake: decisao === 'pegar' ? parseFloat(stake) || null : null,
      };
      const { res, sessionExpired } = await authFetch('/api/signals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (sessionExpired) { goToLoginExpired(); return; }
      if (res.ok) {
        setSaved(true);
        setSaveError(null);
        setTimeout(() => {
          setJogo(''); setJogoIdent(null); setResult(null); setDecisao(null);
          setOdd(''); setStake(''); setSaved(false);
          // Vai pro Histórico — é justamente pra acompanhar o desempenho que
          // o sinal foi salvo; ficar na aba Análises com o formulário limpo
          // não mostrava nada do que acabou de ser salvo.
          setTab('historico');
        }, 1200);
      } else {
        // Antes essa falha era engolida em silêncio — o botão só voltava ao
        // normal sem explicar nada, e você ficava sem saber se salvou ou
        // não. Agora mostra o erro real (ex: restrição no banco rejeitando
        // um mercado novo) em vez de fingir que nada aconteceu.
        const data = await res.json().catch(() => ({}));
        setSaveError(data?.error || 'Não foi possível salvar o sinal. Tente novamente.');
      }
    } catch {
      setSaveError('Erro de conexão ao salvar o sinal. Tente novamente.');
    } finally { setSaving(false); }
  }

  async function updateResult(id, resultado) {
    setUpdatingId(id);
    try {
      const { sessionExpired } = await authFetch('/api/signals', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, resultado }),
      });
      if (sessionExpired) { goToLoginExpired(); return; }
      await loadSignals();
    } catch {} finally { setUpdatingId(null); }
  }

  function logout() {
    clearSession();
    router.push('/login');
  }

  // ── COMPUTED STATS ──
  const pegados = signals.filter(s => s.decisao === 'pegar');
  const encerrados = pegados.filter(s => s.resultado);
  const greens = encerrados.filter(s => s.resultado === 'green');
  const reds = encerrados.filter(s => s.resultado === 'red');
  const lucroTotal = encerrados.reduce((acc, s) => acc + (s.lucro_real || 0), 0);
  const stakeTotal = encerrados.reduce((acc, s) => acc + (s.stake || 0), 0);
  const roi = stakeTotal > 0 ? (lucroTotal / stakeTotal) * 100 : 0;
  const winRate = encerrados.length > 0 ? (greens.length / encerrados.length) * 100 : 0;

  // ── Calibração por faixa de score ──
  // Junta TODO sinal com resultado conhecido — os que foram apostados
  // (`signals`) e os que só foram analisados e marcados manualmente na
  // Auditoria (`analises_historico`), mesmo sem ter sido apostado. Sem essa
  // junção, a calibração fica cega pro que foi rejeitado.
  // A faixa usa MARGEM (score - score mínimo do mercado), não o score bruto
  // — assim um score 90 num mercado de mínimo 88 (margem 2, sinal raspando)
  // entra na mesma faixa que um score 84 num mercado de mínimo 82 (margem
  // 2 também), porque o que importa é "quão acima do mínimo", não o número
  // absoluto, que varia de mercado pra mercado.
  const FAIXAS_MARGEM = [
    { label: '0-2 (raspando o mínimo)', min: 0, max: 2 },
    { label: '3-5', min: 3, max: 5 },
    { label: '6-9', min: 6, max: 9 },
    { label: '10+', min: 10, max: Infinity },
  ];
  const todosComResultado = [
    ...encerrados.map(s => ({ score: s.score, min_score: s.min_score, resultado: s.resultado })),
    ...analisesHistorico.filter(a => a.resultado != null).map(a => ({ score: a.score, min_score: a.min_score, resultado: a.resultado })),
  ].filter(s => s.score != null && s.min_score != null);
  const calibracaoPorFaixa = FAIXAS_MARGEM.map(faixa => {
    const doGrupo = todosComResultado.filter(s => {
      const margem = s.score - s.min_score;
      return margem >= faixa.min && margem <= faixa.max;
    });
    const greensGrupo = doGrupo.filter(s => s.resultado === 'green').length;
    return {
      ...faixa,
      total: doGrupo.length,
      greens: greensGrupo,
      winRate: doGrupo.length > 0 ? (greensGrupo / doGrupo.length) * 100 : null,
    };
  });
  const amostraCalibracaoTotal = todosComResultado.length;

  // A API devolve os sinais do mais novo pro mais antigo (pra exibir o
  // Histórico assim). Pra curva de lucro e drawdown fazerem sentido como
  // "evolução no tempo", precisam estar do mais ANTIGO pro mais novo —
  // inverter aqui, sem alterar a ordem usada no Histórico.
  const encerradosCron = [...encerrados].reverse();
  const lucroAcum = encerradosCron.reduce((acc, s, i) => {
    const prev = acc[i - 1] || 0;
    return [...acc, prev + (s.lucro_real || 0)];
  }, []);

  // Desempenho por mercado: a prova real de qual mercado está rendendo de
  // verdade com SEU dinheiro, em vez de só confiar no que a IA promete na
  // hora da análise. Ordenado por nº de sinais — mercado com 2 sinais não
  // prova nada ainda, mercado com 20 já mostra um padrão real.
  // Agrupa sinais encerrados por um campo (mercado ou competição) e calcula
  // win rate / ROI / lucro — mesma lógica servindo as duas quebras abaixo.
  function agruparDesempenho(lista, campo) {
    const grupos = {};
    for (const s of lista) {
      const chave = s[campo] || 'Não informado';
      if (!grupos[chave]) grupos[chave] = { chave, sinais: [], greens: 0, reds: 0, lucroTotal: 0, stakeTotal: 0 };
      const g = grupos[chave];
      g.sinais.push(s);
      if (s.resultado === 'green') g.greens++;
      else if (s.resultado === 'red') g.reds++;
      g.lucroTotal += s.lucro_real || 0;
      g.stakeTotal += s.stake || 0;
    }
    return Object.values(grupos)
      .map(g => ({
        chave: g.chave,
        nSinais: g.sinais.length,
        winRate: g.sinais.length ? (g.greens / g.sinais.length) * 100 : 0,
        roi: g.stakeTotal > 0 ? (g.lucroTotal / g.stakeTotal) * 100 : 0,
        lucroTotal: g.lucroTotal,
        greens: g.greens,
        reds: g.reds,
      }))
      .sort((a, b) => b.nSinais - a.nSinais);
  }

  const desempenhoPorMercado = agruparDesempenho(encerrados, 'mercado');
  const desempenhoPorLiga = agruparDesempenho(encerrados, 'competicao');

  // Drawdown máximo: a maior queda entre um pico e o fundo seguinte na curva
  // de lucro acumulado — a métrica que importa de verdade pra saber se a
  // banca aguenta uma fase ruim, não só o lucro total no fim. Calculado
  // sobre "encerrados" diretamente (não sobre "lucroAcum", que é indexado
  // por "signals" incluindo os "passar" — misturar os dois desalinha índice).
  const { drawdownMax, sequenciaRedsMax } = (() => {
    let acumulado = 0, pico = 0, drawdown = 0, sequencia = 0, sequenciaMax = 0;
    for (const s of encerradosCron) {
      acumulado += s.lucro_real || 0;
      if (acumulado > pico) pico = acumulado;
      const queda = pico - acumulado;
      if (queda > drawdown) drawdown = queda;
      if (s.resultado === 'red') { sequencia++; if (sequencia > sequenciaMax) sequenciaMax = sequencia; }
      else sequencia = 0;
    }
    return { drawdownMax: drawdown, sequenciaRedsMax: sequenciaMax };
  })();

  const mktInfo = MKTS.find(m => m.label === mkt) || MKTS[0];
  const lucPotencial = odd && stake ? ((parseFloat(stake) * parseFloat(odd)) - parseFloat(stake)) : null;

  // Sugestão de tamanho de entrada conforme a margem do score acima do
  // mínimo — não é um valor em R$ (não sabemos sua banca), é uma indicação
  // relativa: scores bem acima do mínimo justificam entrada mais forte,
  // scores raspando o mínimo pedem mais cautela mesmo "aprovados".
  const margemScore = result && !result._error ? (result.score - (result._minScore ?? mktInfo.min)) : null;
  const sizing = margemScore == null ? null
    : margemScore >= 15 ? { label: 'Entrada reforçada', desc: `Score ${margemScore} pontos acima do mínimo — sinal forte, considere uma entrada até 50% maior que sua entrada padrão.`, color: C.orange }
    : margemScore >= 5  ? { label: 'Entrada padrão', desc: `Score ${margemScore} pontos acima do mínimo — dentro da faixa normal, mantenha sua entrada padrão.`, color: C.orangeGlow }
    : { label: 'Entrada cautelosa', desc: `Score só ${margemScore} pontos acima do mínimo — margem estreita, considere uma entrada menor que a padrão.`, color: C.red };

  if (!authReady) return (
    <div style={{minHeight:'100vh',background:C.bg,display:'flex',alignItems:'center',justifyContent:'center'}}>
      <div style={{color:C.muted,fontSize:'13px',fontFamily:FONT_BODY}}>Carregando...</div>
    </div>
  );

  return (
    <div style={{minHeight:'100vh',background:C.bg,fontFamily:FONT_BODY,color:C.text}}>

      {/* TOPBAR */}
      <div style={{height:'56px',background:'rgba(10,10,10,.97)',borderBottom:`1px solid ${C.border}`,display:'flex',alignItems:'center',padding:'0 20px',gap:'14px',position:'sticky',top:0,zIndex:100,backdropFilter:'blur(20px)'}}>
        <img src={LOGO_SRC} alt="Oris Club" style={{height:'26px',width:'auto',display:'block',flexShrink:0}}/>

        <div style={{flex:1}}/>

        {(() => {
          const footballOk = health?.football?.ok;
          const anthropicOk = health?.anthropic?.ok;
          const tudoOk = footballOk && anthropicOk;
          const cor = health === null ? C.muted2 : tudoOk ? C.orange : C.red;
          const corTexto = health === null ? C.muted : tudoOk ? C.orangeGlow : C.red;
          const label = health === null ? 'Verificando...' : tudoOk ? 'Sistemas OK' : 'Verificar APIs';
          const titulo = health
            ? `API-Football: ${footballOk ? 'OK' : (health.football?.motivo || 'falha')}${health.football?.requestsUsadas != null ? ` (${health.football.requestsUsadas}/${health.football.requestsLimite} hoje)` : ''} · Anthropic: ${anthropicOk ? 'configurada' : 'não configurada'}`
            : 'Checando status das APIs...';
          return (
            <div title={titulo} style={{display:'flex',alignItems:'center',gap:'5px',background: tudoOk || health===null ? C.orangeDim : C.redDim,border:`1px solid ${tudoOk || health===null ? C.orangeBorder : 'rgba(255,77,77,.3)'}`,borderRadius:'2px',padding:'5px 11px',cursor:'help'}}>
              <div style={{width:'6px',height:'6px',borderRadius:'50%',background:cor,animation: health===null ? 'none' : 'pulseOrange 2s infinite'}}/>
              <span style={{fontSize:'10px',fontWeight:700,color:corTexto,letterSpacing:'.5px',textTransform:'uppercase'}}>{label}</span>
            </div>
          );
        })()}

        <div style={{display:'flex',alignItems:'center',gap:'8px',background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'5px 11px'}}>
          <div style={{width:'26px',height:'26px',borderRadius:'50%',background:C.orange,display:'flex',alignItems:'center',justifyContent:'center',fontSize:'11px',fontWeight:800,color:'#0A0A0A'}}>
            {user?.email?.[0]?.toUpperCase() || 'U'}
          </div>
          <span style={{fontSize:'12px',fontWeight:600,maxWidth:'120px',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{user?.email?.split('@')[0] || 'Usuário'}</span>
          <button onClick={logout} style={{background:'none',border:'none',color:C.muted,cursor:'pointer',padding:'2px',display:'flex',alignItems:'center'}} title="Sair">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          </button>
        </div>
      </div>

      <div className="app-shell" style={{display:'flex'}}>

        {/* NAV RAIL */}
        <nav className="nav-rail" style={{display:'flex',flexDirection:'column',width:'176px',background:C.bg,borderRight:`1px solid ${C.border}`,padding:'18px 10px',gap:'2px',position:'sticky',top:'56px',height:'calc(100vh - 56px)',flexShrink:0,boxSizing:'border-box'}}>
          {NAV_GROUPS.map(g => (
            <div key={g.label} style={{display:'contents'}}>
              <div className="nav-sec" style={{fontFamily:FONT_MONO,fontSize:'9px',fontWeight:500,color:C.muted2,letterSpacing:'2px',textTransform:'uppercase',padding:'0 10px',margin:'10px 0 8px'}}>{g.label}</div>
              {g.items.map(t => (
                <button key={t.id} onClick={() => setTab(t.id)} style={{
                  display:'flex',flexDirection:'row',alignItems:'center',gap:'10px',
                  padding:'9px 10px',margin:0,width:'100%',boxSizing:'border-box',
                  background: tab===t.id ? C.orangeDim : 'transparent',
                  border:'none',
                  borderLeft: tab===t.id ? `2px solid ${C.orange}` : '2px solid transparent',
                  borderRadius:0,textAlign:'left',
                  color: tab===t.id ? C.orange : C.muted,
                  fontSize:'13px',fontWeight: tab===t.id ? 600 : 500,
                  cursor:'pointer',fontFamily:'inherit',transition:'all .16s',
                }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{flexShrink:0}}>
                    <path d={t.icon}/>
                  </svg>
                  {t.label}
                  {t.beta && <span style={{fontFamily:FONT_MONO,fontSize:'9px',letterSpacing:'1px',marginLeft:'auto'}}>BETA</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>

        {/* MAIN */}
        <main style={{flex:1,minWidth:0,maxWidth:'880px',margin:'0 auto',padding:'28px 22px',width:'100%'}}>

          {/* ════ ANÁLISES ════ */}
          {tab === 'analises' && (
            <div>
              <div style={{fontFamily:FONT_MONO,fontSize:'10px',fontWeight:500,color:C.orange,letterSpacing:'2.5px',textTransform:'uppercase',marginBottom:'6px'}}>Painel de Análise</div>
              <div style={{fontSize:'23px',fontWeight:900,letterSpacing:'-.01em',textTransform:'uppercase',marginBottom:'4px',fontFamily:FONT_DISPLAY}}>Análise de Sinais</div>
              <div style={{fontSize:'13px',color:C.muted,marginBottom:'20px'}}>Selecione o mercado, informe o jogo e deixe a IA analisar</div>

              {/* COMMAND BAR */}
              <div style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'20px',position:'relative',overflow:'hidden'}}>
                <div style={{position:'absolute',top:0,left:0,right:0,height:'2px',background:`linear-gradient(90deg,${C.orange},${C.orangeGlow})`}}/>

                <div style={{fontSize:'10px',fontWeight:700,color:C.muted2,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:'11px'}}>Mercado</div>
                <div style={{display:'flex',flexWrap:'wrap',gap:'8px',marginBottom:'18px'}}>
                  {MKTS.map(m => (
                    <button key={m.id} onClick={() => setMkt(m.label)} style={{
                      padding:'9px 14px',borderRadius:'2px',
                      border:`1px solid ${mkt===m.label ? C.orange : C.border}`,
                      background: mkt===m.label ? C.orangeDim : C.bg4,
                      color: mkt===m.label ? C.orangeGlow : C.muted,
                      fontSize:'12px',fontWeight: mkt===m.label ? 700 : 500,
                      cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap',transition:'all .16s',
                    }}>
                      {m.label} <span style={{opacity:.65,fontFamily:FONT_MONO,fontSize:'10px',marginLeft:'4px'}}>min {m.min}</span>
                    </button>
                  ))}
                </div>

                <div style={{height:'1px',background:C.border,margin:'0 0 18px'}}/>

                <label style={{display:'block',fontSize:'10px',fontWeight:700,color:C.muted2,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:'8px'}}>Jogo / Evento</label>
                <textarea value={jogo} onChange={e=>{ setJogo(e.target.value); setJogoIdent(null); }}
                  placeholder={"Ex: Arsenal vs Chelsea\nEx: River Plate (Uruguai) vs Nacional"}
                  rows={3} style={{width:'100%',background:C.bg4,border:`1px solid ${C.border}`,color:C.text,borderRadius:'2px',padding:'10px 12px',fontSize:'13px',fontFamily:'inherit',resize:'none',outline:'none',boxSizing:'border-box',lineHeight:'1.6'}}/>
                <div style={{fontSize:'10px',color:C.muted2,marginTop:'8px',marginBottom:'18px',display:'flex',alignItems:'center',gap:'5px'}}>
                  <div style={{width:'5px',height:'5px',borderRadius:'50%',background:C.orange}}/>
                  API-Football + IA Anthropic
                </div>

                <button onClick={analyze} disabled={analyzing || !jogo.trim()} style={{
                  width:'100%',
                  background: analyzing || !jogo.trim() ? C.muted3 : C.orange,
                  color: analyzing || !jogo.trim() ? C.muted : '#0A0A0A',
                  border:'none',borderRadius:'2px',padding:'13px',
                  fontSize:'14px',fontWeight:700,cursor: !jogo.trim() ? 'not-allowed' : 'pointer',
                  fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:'8px',
                  transition:'all .18s',
                }}>
                  {analyzing ? (
                    <>
                      <div style={{width:'14px',height:'14px',border:`2px solid rgba(0,0,0,.2)`,borderTopColor:'#0A0A0A',borderRadius:'50%',animation:'spin .7s linear infinite'}}/>
                      Analisando...
                    </>
                  ) : (
                    <>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                      Analisar Sinal
                    </>
                  )}
                </button>
              </div>

              {/* RESULT PANEL */}
              <div style={{marginTop:'16px'}}>
                {!result && !analyzing && (
                  <div style={{background:C.bg3,border:`1px dashed ${C.border}`,borderRadius:'2px',padding:'40px 24px',textAlign:'center',display:'flex',flexDirection:'column',alignItems:'center',gap:'14px'}}>
                    <div style={{width:'52px',height:'52px',borderRadius:'50%',background:C.orangeDim,border:`1px solid ${C.orangeBorder}`,display:'flex',alignItems:'center',justifyContent:'center'}}>
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={C.orange} strokeWidth="1.5"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    </div>
                    <div style={{fontSize:'15px',fontWeight:700,letterSpacing:'-.2px',fontFamily:FONT_DISPLAY}}>Pronto para analisar</div>
                    <div style={{fontSize:'13px',color:C.muted,maxWidth:'280px',lineHeight:1.7}}>Selecione o mercado, informe o jogo e clique em Analisar.</div>
                  </div>
                )}

                {analyzing && (
                  <div style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'32px',display:'flex',flexDirection:'column',alignItems:'center',gap:'16px'}}>
                    <div style={{width:'46px',height:'46px',border:`3px solid ${C.orangeDim}`,borderTopColor:C.orange,borderRadius:'50%',animation:'spin .8s linear infinite'}}/>
                    <div style={{fontSize:'14px',color:C.orangeGlow,fontWeight:600}}>IA analisando...</div>
                    <div style={{display:'flex',flexDirection:'column',gap:'8px',width:'100%',maxWidth:'240px'}}>
                      {['Conectando à API-Football...','Buscando dados dos times...','Analisando critérios...','Calculando score final...'].map((step,i) => (
                        <div key={i} style={{display:'flex',alignItems:'center',gap:'8px',fontSize:'12px',color:C.muted}}>
                          <div style={{width:'5px',height:'5px',borderRadius:'50%',background:C.orange,animation:`pulseOrange ${1+i*.3}s infinite`}}/>
                          {step}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {result && !analyzing && result._error && (
                  <div style={{background:C.redDim,border:`1px solid rgba(255,77,77,.35)`,borderRadius:'2px',padding:'14px 16px',display:'flex',alignItems:'flex-start',gap:'10px'}}>
                    <span style={{fontSize:'18px',lineHeight:1}}>⚠️</span>
                    <div>
                      <div style={{fontSize:'13px',fontWeight:800,color:C.red,letterSpacing:'.3px'}}>FALHA NA ANÁLISE</div>
                      <div style={{fontSize:'12px',color:C.muted,marginTop:'3px',lineHeight:1.5}}>
                        {result._msg || 'Não foi possível completar a análise (erro de conexão). Tente novamente.'}
                      </div>
                    </div>
                  </div>
                )}

                {result && !analyzing && !result._error && (
                  <div style={{display:'flex',flexDirection:'column',gap:'14px'}}>

                    {result._demo && (
                      <div style={{background:C.redDim,border:`1px solid rgba(255,77,77,.35)`,borderRadius:'2px',padding:'14px 16px',display:'flex',alignItems:'flex-start',gap:'10px'}}>
                        <span style={{fontSize:'18px',lineHeight:1}}>⚠️</span>
                        <div>
                          <div style={{fontSize:'13px',fontWeight:800,color:C.red,letterSpacing:'.3px'}}>ANÁLISE EM MODO DEMONSTRAÇÃO</div>
                          <div style={{fontSize:'12px',color:C.muted,marginTop:'3px',lineHeight:1.5}}>
                            Este resultado é simulado e não usa IA real nem dados de jogos ao vivo. Não use para decisões de aposta.
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Veredito — anel de confiança */}
                    {(() => {
                      const verdictColor = result.aprovado ? C.orange : C.red;
                      return (
                        <div className="verdict-card" style={{
                          background: result.aprovado ? C.orangeDim : C.redDim,
                          border:`1px solid ${result.aprovado ? 'rgba(0,208,132,.25)' : 'rgba(255,77,77,.25)'}`,
                          borderRadius:'2px',padding:'22px',position:'relative',overflow:'hidden',
                          display:'flex',alignItems:'center',gap:'22px',
                        }}>
                          <div style={{position:'absolute',top:0,left:0,right:0,height:'2px',background:verdictColor}}/>
                          <ScoreRing score={result.score} color={verdictColor}/>
                          <div style={{flex:1,minWidth:0}}>
                            <div style={{fontSize:'10px',fontWeight:700,color:C.muted2,letterSpacing:'2px',textTransform:'uppercase',marginBottom:'6px'}}>Veredito da IA · min {result._minScore}</div>
                            <div style={{fontSize:'20px',fontWeight:800,color:verdictColor,letterSpacing:'-.4px',marginBottom:'5px',fontFamily:FONT_DISPLAY}}>
                              {result.aprovado ? '✓ APROVADO' : '✗ REPROVADO'}
                            </div>
                            <div style={{fontSize:'14px',color:C.text,fontWeight:600,marginBottom:'2px'}}>{result.evento || jogo}</div>
                            <div style={{fontSize:'12px',color:C.muted}}>{result.competicao}</div>
                            <div style={{fontSize:'12px',color:C.muted,marginTop:'8px',lineHeight:1.6}}>{result.insight}</div>
                            {result._fonte_probabilidade === 'modelo' && (
                              <div style={{marginTop:'8px',fontSize:'11px',color:C.muted,fontFamily:FONT_MONO,lineHeight:1.6}}>
                                Modelo {result._probabilidade_modelo}% {result.ajuste_contexto_pp >= 0 ? '+' : '−'} ajuste IA {Math.abs(result.ajuste_contexto_pp)}pp = {result.probabilidade_real}%
                                {result.ajuste_contexto_pp !== 0 && result.justificativa_ajuste && (
                                  <span style={{color:C.muted2}}> · {result.justificativa_ajuste}</span>
                                )}
                              </div>
                            )}
                            {result._oddsReais && (
                              <div style={{marginTop:'8px',fontSize:'11px',color:C.orangeGlow,fontFamily:FONT_MONO}}>
                                {result._oddsReais.odd_media != null && `Odd real do mercado (${result._oddsReais.valor}): ${result._oddsReais.odd_media}`}
                                {result._oddsReais.odd_1x_time_a != null && `Odd real — 1X: ${result._oddsReais.odd_1x_time_a} · X2: ${result._oddsReais.odd_x2_time_b}`}
                                <span style={{color:C.muted2}}> (média de {result._oddsReais.casas_consultadas} casas)</span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Critérios — duas colunas com linha fina divisória */}
                    <div className="criteria-split" style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',display:'flex',overflow:'hidden'}}>
                      <div style={{flex:1,padding:'15px',minWidth:0}}>
                        <div style={{fontSize:'10px',fontWeight:700,color:C.green,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:'10px'}}>✓ Atendidos</div>
                        {(result.criterios_atendidos || []).length === 0
                          ? <div style={{fontSize:'12px',color:C.muted2}}>Nenhum</div>
                          : (result.criterios_atendidos || []).map((c,i) => (
                              <div key={i} style={{fontSize:'12px',color:C.muted,padding:'3px 0 3px 9px',borderLeft:`2px solid rgba(0,208,132,.35)`,marginBottom:'4px',lineHeight:1.5}}>{c}</div>
                            ))
                        }
                      </div>
                      <div style={{width:'1px',background:C.border,flexShrink:0}}/>
                      <div style={{flex:1,padding:'15px',minWidth:0}}>
                        <div style={{fontSize:'10px',fontWeight:700,color:C.red,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:'10px'}}>✗ Não atendidos</div>
                        {(result.criterios_nao_atendidos || []).length === 0
                          ? <div style={{fontSize:'12px',color:C.muted2}}>Nenhum ✓</div>
                          : (result.criterios_nao_atendidos || []).map((c,i) => (
                              <div key={i} style={{fontSize:'12px',color:C.muted,padding:'3px 0 3px 9px',borderLeft:`2px solid rgba(255,77,77,.35)`,marginBottom:'4px',lineHeight:1.5}}>{c}</div>
                            ))
                        }
                      </div>
                    </div>

                    {/* Alertas — existiam nos dados desde sempre (result.alertas, usado
                        na hora de salvar o sinal), mas nunca eram exibidos NESSA tela —
                        só apareciam depois, na tela de histórico. Isso incluía todo alerta
                        de "[Enforcement automático]" gerado pelos Gates 0-22, ou seja: toda
                        vez que um gate reprovava um sinal, o motivo ficava invisível pro
                        trader no momento exato da decisão de pegar ou passar. */}
                    {!!(result.alertas || []).length && (
                      <div style={{background:C.orangeDim,border:`1px solid ${C.orangeBorder}`,borderRadius:'2px',padding:'14px 16px',position:'relative',overflow:'hidden'}}>
                        <div style={{position:'absolute',top:0,left:0,right:0,height:'1.5px',background:`linear-gradient(90deg,${C.orange},${C.orangeGlow})`}}/>
                        <div style={{fontSize:'10px',fontWeight:700,color:C.orange,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:'8px'}}>⚠ Alertas da IA</div>
                        <ul style={{margin:0,paddingLeft:'18px',color:C.text,fontSize:'13px',lineHeight:1.75}}>
                          {result.alertas.map((a, i) => <li key={i} style={{marginBottom: i < result.alertas.length - 1 ? '6px' : 0}}>{a}</li>)}
                        </ul>
                      </div>
                    )}

                    {/* Resumo */}
                    <div style={{background:C.orangeDim,border:`1px solid ${C.orangeBorder}`,borderRadius:'2px',padding:'14px 16px',position:'relative',overflow:'hidden'}}>
                      <div style={{position:'absolute',top:0,left:0,right:0,height:'1.5px',background:`linear-gradient(90deg,${C.orange},${C.orangeGlow})`}}/>
                      <div style={{fontSize:'10px',fontWeight:700,color:C.orange,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:'6px'}}>Recomendação Operacional</div>
                      <div style={{fontSize:'13px',color:C.text,lineHeight:1.75}}>{result.resumo}</div>
                    </div>

                    {/* Decision */}
                    {!saved && (
                      <div style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'18px'}}>
                        <div style={{fontSize:'13px',fontWeight:700,marginBottom:'13px'}}>Decisão</div>
                        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'9px',marginBottom:'14px'}}>
                          <button onClick={()=>setDecisao('pegar')} style={{
                            padding:'12px',borderRadius:'2px',border:`2px solid ${decisao==='pegar' ? C.green : C.border}`,
                            background: decisao==='pegar' ? C.greenDim : C.bg4,
                            color: decisao==='pegar' ? C.green : C.muted,
                            fontSize:'13px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',transition:'all .18s',
                          }}>✓ Vou pegar</button>
                          <button onClick={()=>setDecisao('passar')} style={{
                            padding:'12px',borderRadius:'2px',border:`2px solid ${decisao==='passar' ? C.red : C.border}`,
                            background: decisao==='passar' ? C.redDim : C.bg4,
                            color: decisao==='passar' ? C.red : C.muted,
                            fontSize:'13px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',transition:'all .18s',
                          }}>✗ Passar</button>
                        </div>

                        {decisao === 'pegar' && (
                          <>
                          {sizing && (
                            <div style={{background:`${sizing.color}14`,border:`1px solid ${sizing.color}40`,borderRadius:'2px',padding:'10px 13px',marginBottom:'12px',display:'flex',alignItems:'flex-start',gap:'8px'}}>
                              <span style={{fontSize:'10px',fontWeight:800,color:sizing.color,letterSpacing:'1px',textTransform:'uppercase',whiteSpace:'nowrap'}}>{sizing.label}</span>
                              <span style={{fontSize:'11px',color:C.muted,lineHeight:1.5}}>{sizing.desc}</span>
                            </div>
                          )}
                          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'10px',marginBottom:'14px'}}>
                            <div>
                              <label style={{display:'block',fontSize:'10px',fontWeight:700,color:C.muted2,letterSpacing:'1.2px',textTransform:'uppercase',marginBottom:'6px'}}>Stake (R$)</label>
                              <input type="number" value={stake} onChange={e=>setStake(e.target.value)}
                                placeholder="Ex: 20" min="0.01" step="0.01"
                                style={{width:'100%',background:C.bg4,border:`1px solid ${C.border}`,color:C.text,borderRadius:'2px',padding:'10px 12px',fontSize:'14px',fontFamily:'inherit',outline:'none',boxSizing:'border-box'}}/>
                            </div>
                            <div>
                              <label style={{display:'block',fontSize:'10px',fontWeight:700,color:C.muted2,letterSpacing:'1.2px',textTransform:'uppercase',marginBottom:'6px'}}>Odd na Exchange</label>
                              <input type="number" value={odd} onChange={e=>setOdd(e.target.value)}
                                placeholder="Ex: 1.85" min="1.01" step="0.01"
                                style={{width:'100%',background:C.bg4,border:`1px solid ${C.border}`,color:C.text,borderRadius:'2px',padding:'10px 12px',fontSize:'14px',fontFamily:'inherit',outline:'none',boxSizing:'border-box'}}/>
                            </div>
                            {lucPotencial !== null && stake && odd && (
                              <div style={{gridColumn:'1/-1',background:C.greenDim,border:'1px solid rgba(0,208,132,.2)',borderRadius:'2px',padding:'11px 14px',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                                <span style={{fontSize:'12px',color:C.muted}}>Lucro potencial:</span>
                                <span style={{fontSize:'17px',fontWeight:800,color:C.green,fontFamily:FONT_MONO}}>+R${fmt(lucPotencial)}</span>
                              </div>
                            )}
                          </div>
                          </>
                        )}

                        {decisao && (
                          <button onClick={saveSignal} disabled={saving || (decisao==='pegar' && (!stake || !odd))} style={{
                            width:'100%',background:saving ? C.muted3 : C.orange,
                            color:saving ? C.muted : '#0A0A0A',
                            border:'none',borderRadius:'2px',padding:'12px',
                            fontSize:'13px',fontWeight:700,cursor:saving?'not-allowed':'pointer',
                            fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:'7px',
                          }}>
                            {saving ? 'Salvando...' : 'Salvar no histórico →'}
                          </button>
                        )}
                        {saveError && (
                          <div style={{marginTop:'10px',background:C.redDim,border:'1px solid rgba(255,77,77,.3)',borderRadius:'2px',padding:'10px 13px',fontSize:'12px',color:C.red,lineHeight:1.5}}>
                            ⚠️ {saveError}
                          </div>
                        )}
                      </div>
                    )}

                    {saved && (
                      <div style={{background:C.greenDim,border:'1px solid rgba(0,208,132,.3)',borderRadius:'2px',padding:'14px',textAlign:'center',fontSize:'14px',fontWeight:700,color:C.green}}>
                        ✓ Sinal salvo no histórico!
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ════ JOGOS DO DIA ════ */}
          {tab === 'jogosdodia' && (
            <div>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:'20px',flexWrap:'wrap',gap:'10px'}}>
                <div>
                  <div style={{fontSize:'23px',fontWeight:900,letterSpacing:'-.01em',textTransform:'uppercase',marginBottom:'4px',fontFamily:FONT_DISPLAY}}>Jogos do Dia</div>
                  <div style={{fontSize:'13px',color:C.muted}}>
                    {dataJogos ? new Date(dataJogos + 'T12:00:00').toLocaleDateString('pt-BR', { weekday:'long', day:'2-digit', month:'long' }) : 'Grade completa, atualiza sozinha a cada dia'}
                    {jogosDoDia.length > 0 && ` · ${jogosDoDia.length} jogos`}
                  </div>
                </div>
                <div style={{display:'flex',alignItems:'center',gap:'8px'}}>
                  <button onClick={() => irParaDia(-1)} disabled={loadingJogos || limitePassadoAtingido()} title={limitePassadoAtingido() ? 'Limite de 7 dias no passado' : 'Dia anterior'}
                    style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',width:'34px',height:'34px',display:'flex',alignItems:'center',justifyContent:'center',color:C.muted,cursor:(loadingJogos||limitePassadoAtingido())?'default':'pointer',opacity:(loadingJogos||limitePassadoAtingido()) ? .5 : 1}}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="15 18 9 12 15 6"/></svg>
                  </button>
                  <button onClick={irParaHoje} disabled={loadingJogos} style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'8px 14px',fontSize:'12px',color:C.muted,cursor:loadingJogos?'default':'pointer',fontFamily:'inherit',opacity:loadingJogos ? .5 : 1}}>
                    Hoje
                  </button>
                  <button onClick={() => irParaDia(1)} disabled={loadingJogos || limiteFuturoAtingido()} title={limiteFuturoAtingido() ? 'Limite de 2 dias no futuro' : 'Dia seguinte'}
                    style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',width:'34px',height:'34px',display:'flex',alignItems:'center',justifyContent:'center',color:C.muted,cursor:(loadingJogos||limiteFuturoAtingido())?'default':'pointer',opacity:(loadingJogos||limiteFuturoAtingido()) ? .5 : 1}}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"/></svg>
                  </button>
                  <button onClick={() => loadJogosDoDia(dataJogos || undefined)} disabled={loadingJogos} title="Recarregar este dia"
                    style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'8px 14px',fontSize:'12px',color:C.muted,cursor:loadingJogos?'default':'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:'6px',opacity:loadingJogos ? .5 : 1}}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-.49-8.18"/></svg>
                    Atualizar
                  </button>
                </div>
              </div>

              {loadingJogos ? (
                <div style={{display:'flex',flexDirection:'column',alignItems:'center',gap:'14px',padding:'48px'}}>
                  <div style={{width:'40px',height:'40px',border:`3px solid ${C.orangeDim}`,borderTopColor:C.orange,borderRadius:'50%',animation:'spin .8s linear infinite'}}/>
                  <div style={{fontSize:'13px',color:C.muted}}>Buscando a grade do dia...</div>
                </div>
              ) : jogosError ? (
                <div style={{background:C.redDim,border:`1px solid rgba(255,77,77,.35)`,borderRadius:'2px',padding:'14px 16px',display:'flex',alignItems:'flex-start',gap:'10px'}}>
                  <span style={{fontSize:'18px',lineHeight:1}}>⚠️</span>
                  <div>
                    <div style={{fontSize:'13px',fontWeight:800,color:C.red,letterSpacing:'.3px'}}>FALHA AO CARREGAR</div>
                    <div style={{fontSize:'12px',color:C.muted,marginTop:'3px',lineHeight:1.5}}>{jogosError}</div>
                  </div>
                </div>
              ) : jogosDoDia.length === 0 ? (
                <div style={{background:C.bg3,border:`1px dashed ${C.border}`,borderRadius:'2px',padding:'48px 24px',textAlign:'center',display:'flex',flexDirection:'column',alignItems:'center',gap:'14px'}}>
                  <div style={{width:'52px',height:'52px',borderRadius:'50%',background:C.orangeDim,border:`1px solid ${C.orangeBorder}`,display:'flex',alignItems:'center',justifyContent:'center'}}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={C.orange} strokeWidth="1.5"><path d="M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg>
                  </div>
                  <div style={{fontSize:'15px',fontWeight:700,fontFamily:FONT_DISPLAY}}>Nenhum jogo encontrado pra hoje</div>
                  <div style={{fontSize:'13px',color:C.muted,maxWidth:'280px',lineHeight:1.7}}>Pode ser dia de pausa nas principais ligas, ou a API ainda não publicou a grade.</div>
                </div>
              ) : (
                (() => {
                  // Agrupa por liga mantendo a ordem que já veio do backend
                  // (ligas prioritárias primeiro, resto em ordem alfabética).
                  const grupos = [];
                  for (const j of jogosDoDia) {
                    const ultimo = grupos[grupos.length - 1];
                    if (ultimo && ultimo.liga === j.liga) ultimo.jogos.push(j);
                    else grupos.push({ liga: j.liga, pais: j.pais, jogos: [j] });
                  }
                  return (
                    <div style={{display:'flex',flexDirection:'column',gap:'18px'}}>
                      {grupos.map((g, gi) => (
                        <div key={gi}>
                          <div style={{display:'flex',alignItems:'center',gap:'8px',marginBottom:'8px',paddingLeft:'2px'}}>
                            <div style={{fontSize:'12px',fontWeight:700,color:C.text}}>{g.liga}</div>
                            {g.pais && <div style={{fontSize:'10px',color:C.muted2}}>{g.pais}</div>}
                          </div>
                          <div style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',overflow:'hidden'}}>
                            {g.jogos.map((j, ji) => {
                              const aoVivo = ['1H','2H','HT','ET','P','LIVE'].includes(j.status);
                              const finalizado = ['FT','AET','PEN'].includes(j.status);
                              const horaFormatada = j.hora
                                ? new Date(j.hora).toLocaleTimeString('pt-BR', { hour:'2-digit', minute:'2-digit' })
                                : '--:--';
                              const statsKey = `${j.timeA}|${j.timeB}`;
                              const statsVisiveis = statsAberto === statsKey;
                              return (
                                <div key={j.id || ji} style={{
                                  borderBottom: ji < g.jogos.length - 1 ? `1px solid ${C.border}` : 'none',
                                }}>
                                  <div style={{display:'flex',alignItems:'center',gap:'8px',padding:'12px 14px'}}>
                                    <button onClick={() => analisarJogoDaGrade(j)} style={{
                                      flex:1,minWidth:0,display:'flex',alignItems:'center',gap:'12px',
                                      background:'none',border:'none',padding:0,
                                      cursor:'pointer',fontFamily:'inherit',textAlign:'left',
                                    }}>
                                      <div style={{width:'52px',flexShrink:0,fontSize:'12px',fontFamily:FONT_MONO,color: aoVivo ? C.green : C.muted2,fontWeight: aoVivo ? 700 : 500}}>
                                        {aoVivo ? `${j.minuto ?? ''}'` : finalizado ? 'FIM' : horaFormatada}
                                      </div>
                                      <div style={{flex:1,minWidth:0,display:'flex',alignItems:'center',justifyContent:'space-between',gap:'8px'}}>
                                        <span style={{fontSize:'13px',color:C.text,fontWeight:500,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
                                          {j.timeA} <span style={{color:C.muted2}}>x</span> {j.timeB}
                                        </span>
                                        {(aoVivo || finalizado) && (
                                          <span style={{fontSize:'13px',fontFamily:FONT_MONO,fontWeight:700,color: aoVivo ? C.green : C.muted,flexShrink:0}}>
                                            {j.golsA ?? 0}-{j.golsB ?? 0}
                                          </span>
                                        )}
                                      </div>
                                    </button>
                                    {/* Botão separado do clique de analisar — abre o preview de
                                        estatísticas (forma recente, H2H, escanteios) sem IA. */}
                                    <button onClick={() => toggleStats(j)} title="Ver estatísticas" style={{
                                      flexShrink:0,display:'flex',alignItems:'center',justifyContent:'center',
                                      width:'28px',height:'28px',borderRadius:'2px',
                                      background: statsVisiveis ? C.orangeDim : C.bg4,
                                      border:`1px solid ${statsVisiveis ? C.orangeBorder : C.border}`,
                                      cursor:'pointer',
                                    }}>
                                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={statsVisiveis ? C.orange : C.muted} strokeWidth="2">
                                        <path d="M18 20V10M12 20V4M6 20v-6"/>
                                      </svg>
                                    </button>
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={C.muted2} strokeWidth="2" style={{flexShrink:0}} onClick={() => analisarJogoDaGrade(j)}><polyline points="9 18 15 12 9 6"/></svg>
                                  </div>

                                  {statsVisiveis && (
                                    <div style={{padding:'4px 14px 16px',background:C.bg2}}>
                                      {statsLoading === statsKey ? (
                                        <div style={{display:'flex',alignItems:'center',gap:'10px',padding:'14px 4px',fontSize:'12px',color:C.muted}}>
                                          <div style={{width:'16px',height:'16px',border:`2px solid ${C.orangeDim}`,borderTopColor:C.orange,borderRadius:'50%',animation:'spin .7s linear infinite'}}/>
                                          Buscando estatísticas...
                                        </div>
                                      ) : statsErro[statsKey] ? (
                                        <div style={{fontSize:'12px',color:C.red,padding:'10px 4px'}}>⚠️ {statsErro[statsKey]}</div>
                                      ) : statsCache[statsKey] ? (
                                        <StatsPanel dados={statsCache[statsKey]} />
                                      ) : null}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })()
              )}
            </div>
          )}

          {/* ════ HISTÓRICO ════ */}
          {tab === 'historico' && (
            <div>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:'20px',flexWrap:'wrap',gap:'10px'}}>
                <div>
                  <div style={{fontSize:'23px',fontWeight:900,letterSpacing:'-.01em',textTransform:'uppercase',marginBottom:'4px',fontFamily:FONT_DISPLAY}}>Histórico</div>
                  <div style={{fontSize:'13px',color:C.muted}}>Sinais que você decidiu pegar · Marque o resultado</div>
                </div>
                <button onClick={loadSignals} style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'8px 14px',fontSize:'12px',color:C.muted,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:'6px'}}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-.49-8.18"/></svg>
                  Atualizar
                </button>
              </div>

              {loadingSignals ? (
                <div style={{textAlign:'center',padding:'48px',color:C.muted,fontSize:'13px'}}>Carregando...</div>
              ) : pegados.length === 0 ? (
                <div style={{background:C.bg3,border:`1px dashed ${C.border}`,borderRadius:'2px',padding:'56px 32px',textAlign:'center',display:'flex',flexDirection:'column',alignItems:'center',gap:'14px'}}>
                  <div style={{width:'56px',height:'56px',borderRadius:'50%',background:C.orangeDim,border:`1px solid ${C.orangeBorder}`,display:'flex',alignItems:'center',justifyContent:'center'}}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={C.orange} strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                  </div>
                  <div style={{fontSize:'15px',fontWeight:700,fontFamily:FONT_DISPLAY}}>Nenhum sinal ainda</div>
                  <div style={{fontSize:'13px',color:C.muted,maxWidth:'280px',lineHeight:1.7}}>Analise um jogo e selecione "Vou pegar" para ele aparecer aqui.</div>
                  <button onClick={()=>setTab('analises')} style={{background:C.orange,color:'#0A0A0A',border:'none',borderRadius:0,boxShadow:'4px 4px 0 #000',textTransform:'uppercase',letterSpacing:'.04em',padding:'10px 22px',fontSize:'13px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',marginTop:'4px'}}>
                    Ir para Análises →
                  </button>
                </div>
              ) : (
                <div style={{display:'flex',flexDirection:'column',gap:'10px'}}>
                  {pegados.map(s => {
                    const isGreen = s.resultado === 'green';
                    const isRed = s.resultado === 'red';
                    const borderColor = isGreen ? C.green : isRed ? C.red : C.border;
                    const scoreColor = s.score >= (s.min_score ?? 82) ? C.orange : C.red;
                    const lucBruto = s.stake && s.odd ? (s.stake * s.odd) - s.stake : null;
                    return (
                      <div key={s.id} style={{background:C.bg3,border:`1px solid ${borderColor}`,borderRadius:'2px',overflow:'hidden',transition:'border .18s'}}>
                        {s.resultado && <div style={{height:'2px',background: isGreen ? C.green : C.red}}/>}
                        <div style={{padding:'14px 16px'}}>
                          <div style={{display:'flex',alignItems:'flex-start',gap:'12px',flexWrap:'wrap'}}>
                            <div style={{width:'52px',height:'52px',borderRadius:'2px',background:C.bg4,border:`1px solid ${C.border}`,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                              <div style={{fontSize:'18px',fontWeight:800,color:scoreColor,lineHeight:1,fontFamily:FONT_MONO}}>{s.score}</div>
                              <div style={{fontSize:'9px',color:C.muted2,fontWeight:700,marginTop:'1px',fontFamily:FONT_MONO}}>/100</div>
                            </div>
                            <div style={{flex:1,minWidth:0}}>
                              <div style={{display:'flex',alignItems:'center',gap:'8px',flexWrap:'wrap',marginBottom:'4px'}}>
                                <span style={{fontSize:'14px',fontWeight:700,color:C.text}}>{s.evento}</span>
                                <span style={{background:C.orangeDim,color:C.orangeGlow,border:`1px solid ${C.orangeBorder}`,borderRadius:'2px',padding:'2px 9px',fontSize:'10px',fontWeight:700}}>{s.mercado}</span>
                                {s.competicao && <span style={{background:C.bg4,color:C.muted,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'2px 9px',fontSize:'10px',fontWeight:700}}>{s.competicao}</span>}
                              </div>
                              <div style={{display:'flex',alignItems:'center',gap:'12px',fontSize:'12px',color:C.muted,flexWrap:'wrap'}}>
                                <span>Odd: <strong style={{color:C.text}}>{s.odd || '—'}</strong></span>
                                <span>Stake: <strong style={{color:C.text}}>R${fmt(s.stake)}</strong></span>
                                {lucBruto !== null && <span>Lucro pot.: <strong style={{color:C.green}}>+R${fmt(lucBruto)}</strong></span>}
                                <span style={{color:C.muted2}}>{new Date(s.analisado_em).toLocaleDateString('pt-BR')}</span>
                                <button onClick={() => setDetalheAberto(detalheAberto === s.id ? null : s.id)}
                                  style={{background:'none',border:'none',color:C.orange,fontSize:'12px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',padding:0}}>
                                  {detalheAberto === s.id ? 'Ocultar detalhes ▲' : 'Ver detalhes ▼'}
                                </button>
                              </div>
                            </div>
                            <div style={{flexShrink:0,textAlign:'right'}}>
                              {s.resultado ? (
                                <div style={{display:'flex',flexDirection:'column',gap:'4px',alignItems:'flex-end'}}>
                                  <div style={{background: isGreen ? C.greenDim : C.redDim,border:`1px solid ${isGreen ? 'rgba(0,208,132,.3)' : 'rgba(255,77,77,.3)'}`,borderRadius:'2px',padding:'4px 13px',fontSize:'11px',fontWeight:800,color: isGreen ? C.green : C.red,letterSpacing:'.5px'}}>
                                    {isGreen ? '✓ GREEN' : '✗ RED'}
                                  </div>
                                  {s.lucro_real !== null && (
                                    <div style={{fontSize:'16px',fontWeight:800,color: s.lucro_real >= 0 ? C.green : C.red,fontFamily:FONT_MONO}}>
                                      {s.lucro_real >= 0 ? '+' : ''}R${fmt(Math.abs(s.lucro_real))}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <div style={{display:'flex',gap:'7px'}}>
                                  <button onClick={()=>updateResult(s.id,'green')} disabled={updatingId===s.id} style={{background:C.greenDim,border:'1px solid rgba(0,208,132,.3)',borderRadius:'2px',padding:'7px 13px',color:C.green,fontSize:'12px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',transition:'all .18s'}}>
                                    {updatingId===s.id ? '...' : '✓ Green'}
                                  </button>
                                  <button onClick={()=>updateResult(s.id,'red')} disabled={updatingId===s.id} style={{background:C.redDim,border:'1px solid rgba(255,77,77,.25)',borderRadius:'2px',padding:'7px 13px',color:C.red,fontSize:'12px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',transition:'all .18s'}}>
                                    {updatingId===s.id ? '...' : '✗ Red'}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                        {detalheAberto === s.id && (
                          <div style={{padding:'0 16px 16px',borderTop:`1px solid ${C.border}`,marginTop:'2px'}}>
                            <div style={{display:'flex',flexDirection:'column',gap:'10px',paddingTop:'14px',fontSize:'12px'}}>
                              <div>
                                <div style={{color:C.muted2,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>SCORE MÍNIMO DO MERCADO</div>
                                <div style={{color:C.text}}>{s.min_score ?? '— (sinal salvo antes dessa info existir)'}</div>
                              </div>
                              {!!(s.criterios_ok || []).length && (
                                <div>
                                  <div style={{color:C.green,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>CRITÉRIOS ATENDIDOS</div>
                                  <ul style={{margin:0,paddingLeft:'18px',color:C.text,lineHeight:1.6}}>
                                    {s.criterios_ok.map((c, i) => <li key={i}>{c}</li>)}
                                  </ul>
                                </div>
                              )}
                              {!!(s.criterios_no || []).length && (
                                <div>
                                  <div style={{color:C.red,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>CRITÉRIOS NÃO ATENDIDOS</div>
                                  <ul style={{margin:0,paddingLeft:'18px',color:C.text,lineHeight:1.6}}>
                                    {s.criterios_no.map((c, i) => <li key={i}>{c}</li>)}
                                  </ul>
                                </div>
                              )}
                              {!!(s.alertas || []).length ? (
                                <div>
                                  <div style={{color:C.orangeGlow,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>⚠ ALERTAS DA IA</div>
                                  <ul style={{margin:0,paddingLeft:'18px',color:C.text,lineHeight:1.6}}>
                                    {s.alertas.map((a, i) => <li key={i}>{a}</li>)}
                                  </ul>
                                </div>
                              ) : (
                                <div style={{color:C.muted2,fontSize:'11px',fontStyle:'italic'}}>
                                  Sem alertas registrados {s.min_score == null ? '(sinal salvo antes desse campo existir — não dá pra saber se a IA alertou algo nessa análise)' : 'nessa análise.'}
                                </div>
                              )}
                              {s.insight && (
                                <div>
                                  <div style={{color:C.muted2,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>INSIGHT</div>
                                  <div style={{color:C.text,lineHeight:1.5}}>{s.insight}</div>
                                </div>
                              )}
                              {s.resumo && (
                                <div>
                                  <div style={{color:C.muted2,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>RESUMO OPERACIONAL</div>
                                  <div style={{color:C.text,lineHeight:1.5}}>{s.resumo}</div>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ════ AUDITORIA ════ */}
          {/* Universo COMPLETO de análises reais (aprovadas e reprovadas,
              pegas ou não) — é onde dá pra marcar o resultado real de um
              sinal REJEITADO, pra calibrar o sistema sem o viés de só medir
              o que foi escolhido pra apostar. */}
          {tab === 'auditoria' && (
            <div>
              <div style={{fontSize:'23px',fontWeight:900,letterSpacing:'-.01em',textTransform:'uppercase',marginBottom:'4px',fontFamily:FONT_DISPLAY}}>Auditoria</div>
              <div style={{fontSize:'13px',color:C.muted,marginBottom:'20px'}}>
                Todo sinal já analisado, aprovado ou reprovado — marque o resultado real quando souber, mesmo sem ter apostado.
              </div>

              <div style={{display:'flex',gap:'8px',marginBottom:'18px',flexWrap:'wrap'}}>
                {[
                  {id:'todas',label:'Todas'},
                  {id:'aprovadas',label:'Aprovadas'},
                  {id:'reprovadas',label:'Reprovadas'},
                  {id:'sem_resultado',label:'Sem resultado marcado'},
                ].map(f => (
                  <button key={f.id} onClick={() => setFiltroAuditoria(f.id)} style={{
                    background: filtroAuditoria === f.id ? C.orangeDim : C.bg3,
                    border: `1px solid ${filtroAuditoria === f.id ? C.orangeBorder : C.border}`,
                    color: filtroAuditoria === f.id ? C.orangeGlow : C.muted,
                    borderRadius:'2px',padding:'6px 14px',fontSize:'12px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',
                  }}>{f.label}</button>
                ))}
              </div>

              {loadingAnalises ? (
                <div style={{textAlign:'center',padding:'48px',color:C.muted,fontSize:'13px'}}>Carregando...</div>
              ) : analisesError ? (
                <div style={{background:C.redDim,border:'1px solid rgba(255,77,77,.3)',borderRadius:'2px',padding:'16px',color:C.red,fontSize:'13px'}}>{analisesError}</div>
              ) : (() => {
                const filtradas = analisesHistorico.filter(a => {
                  if (filtroAuditoria === 'aprovadas') return a.aprovado;
                  if (filtroAuditoria === 'reprovadas') return !a.aprovado;
                  if (filtroAuditoria === 'sem_resultado') return !a.resultado;
                  return true;
                });
                return filtradas.length === 0 ? (
                  <div style={{background:C.bg3,border:`1px dashed ${C.border}`,borderRadius:'2px',padding:'48px 32px',textAlign:'center',color:C.muted,fontSize:'13px'}}>
                    Nenhuma análise nesse filtro ainda.
                  </div>
                ) : (
                  <div style={{display:'flex',flexDirection:'column',gap:'10px'}}>
                    {filtradas.map(a => {
                      const corBorda = a.resultado === 'green' ? C.green : a.resultado === 'red' ? C.red : C.border;
                      return (
                        <div key={a.id} style={{background:C.bg3,border:`1px solid ${corBorda}`,borderRadius:'2px',padding:'14px 16px'}}>
                          <div style={{display:'flex',alignItems:'flex-start',gap:'12px',flexWrap:'wrap',justifyContent:'space-between'}}>
                            <div style={{flex:1,minWidth:0}}>
                              <div style={{display:'flex',alignItems:'center',gap:'8px',flexWrap:'wrap',marginBottom:'4px'}}>
                                <span style={{fontSize:'14px',fontWeight:700,color:C.text}}>{a.evento}</span>
                                <span style={{background:C.orangeDim,color:C.orangeGlow,border:`1px solid ${C.orangeBorder}`,borderRadius:'2px',padding:'2px 9px',fontSize:'10px',fontWeight:700}}>{a.mercado}</span>
                                {a.competicao && <span style={{background:C.bg4,color:C.muted,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'2px 9px',fontSize:'10px',fontWeight:700}}>{a.competicao}</span>}
                                <span style={{background: a.aprovado ? C.orangeDim : C.redDim,color: a.aprovado ? C.orange : C.red,border:`1px solid ${a.aprovado ? C.orangeBorder : 'rgba(255,77,77,.3)'}`,borderRadius:'2px',padding:'2px 9px',fontSize:'10px',fontWeight:700}}>
                                  {a.aprovado ? 'APROVADO' : 'REPROVADO'}
                                </span>
                              </div>
                              <div style={{fontSize:'12px',color:C.muted}}>
                                Score {a.score}/100 (mín. {a.min_score}) · {new Date(a.analisado_em).toLocaleDateString('pt-BR')}
                                {!!(a.alertas || []).length && <span style={{color:C.orangeGlow}}> · {a.alertas.length} alerta(s)</span>}
                                {' · '}
                                <button onClick={() => setDetalheAberto(detalheAberto === a.id ? null : a.id)}
                                  style={{background:'none',border:'none',color:C.orange,fontSize:'12px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',padding:0}}>
                                  {detalheAberto === a.id ? 'Ocultar detalhes ▲' : 'Ver detalhes ▼'}
                                </button>
                              </div>
                            </div>
                            <div style={{display:'flex',gap:'7px',flexShrink:0}}>
                              {a.resultado ? (
                                <div style={{background: a.resultado === 'green' ? C.greenDim : C.redDim,border:`1px solid ${a.resultado === 'green' ? 'rgba(0,208,132,.3)' : 'rgba(255,77,77,.3)'}`,borderRadius:'2px',padding:'4px 13px',fontSize:'11px',fontWeight:800,color: a.resultado === 'green' ? C.green : C.red,letterSpacing:'.5px'}}>
                                  {a.resultado === 'green' ? '✓ GREEN' : '✗ RED'}
                                </div>
                              ) : (
                                <>
                                  <button onClick={() => marcarResultadoAnalise(a.id, 'green')} disabled={marcandoId === a.id} style={{background:C.greenDim,border:'1px solid rgba(0,208,132,.3)',borderRadius:'2px',padding:'7px 13px',color:C.green,fontSize:'12px',fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
                                    {marcandoId === a.id ? '...' : '✓ Green'}
                                  </button>
                                  <button onClick={() => marcarResultadoAnalise(a.id, 'red')} disabled={marcandoId === a.id} style={{background:C.redDim,border:'1px solid rgba(255,77,77,.25)',borderRadius:'2px',padding:'7px 13px',color:C.red,fontSize:'12px',fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
                                    {marcandoId === a.id ? '...' : '✗ Red'}
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                          {detalheAberto === a.id && (
                            <div style={{padding:'14px 0 0',borderTop:`1px solid ${C.border}`,marginTop:'12px',display:'flex',flexDirection:'column',gap:'10px',fontSize:'12px'}}>
                              {!!(a.criterios_ok || []).length && (
                                <div>
                                  <div style={{color:C.green,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>CRITÉRIOS ATENDIDOS</div>
                                  <ul style={{margin:0,paddingLeft:'18px',color:C.text,lineHeight:1.6}}>
                                    {a.criterios_ok.map((c, i) => <li key={i}>{c}</li>)}
                                  </ul>
                                </div>
                              )}
                              {!!(a.criterios_no || []).length && (
                                <div>
                                  <div style={{color:C.red,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>CRITÉRIOS NÃO ATENDIDOS</div>
                                  <ul style={{margin:0,paddingLeft:'18px',color:C.text,lineHeight:1.6}}>
                                    {a.criterios_no.map((c, i) => <li key={i}>{c}</li>)}
                                  </ul>
                                </div>
                              )}
                              {!!(a.alertas || []).length ? (
                                <div>
                                  <div style={{color:C.orangeGlow,fontWeight:700,fontSize:'10px',letterSpacing:'1px',marginBottom:'5px'}}>⚠ ALERTAS</div>
                                  <ul style={{margin:0,paddingLeft:'18px',color:C.text,lineHeight:1.6}}>
                                    {a.alertas.map((al, i) => <li key={i}>{al}</li>)}
                                  </ul>
                                </div>
                              ) : (
                                <div style={{color:C.muted2,fontSize:'11px',fontStyle:'italic'}}>Sem alertas registrados.</div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          )}

          {/* ════ DESEMPENHO ════ */}
          {tab === 'desempenho' && (
            <div>
              <div style={{fontSize:'23px',fontWeight:900,letterSpacing:'-.01em',textTransform:'uppercase',marginBottom:'4px',fontFamily:FONT_DISPLAY}}>Desempenho</div>
              <div style={{fontSize:'13px',color:C.muted,marginBottom:'24px'}}>ROI e resultados dos sinais que você pegou</div>

              {encerrados.length === 0 ? (
                <div style={{background:C.bg3,border:`1px dashed ${C.border}`,borderRadius:'2px',padding:'56px 32px',textAlign:'center',display:'flex',flexDirection:'column',alignItems:'center',gap:'14px'}}>
                  <div style={{width:'56px',height:'56px',borderRadius:'50%',background:C.orangeDim,border:`1px solid ${C.orangeBorder}`,display:'flex',alignItems:'center',justifyContent:'center'}}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={C.orange} strokeWidth="1.5"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>
                  </div>
                  <div style={{fontSize:'15px',fontWeight:700,fontFamily:FONT_DISPLAY}}>Nenhum resultado ainda</div>
                  <div style={{fontSize:'13px',color:C.muted,maxWidth:'300px',lineHeight:1.7}}>Marque seus sinais como Green ou Red no Histórico para ver seu desempenho real.</div>
                  <button onClick={()=>setTab('historico')} style={{background:C.orange,color:'#0A0A0A',border:'none',borderRadius:0,boxShadow:'4px 4px 0 #000',textTransform:'uppercase',letterSpacing:'.04em',padding:'10px 22px',fontSize:'13px',fontWeight:700,cursor:'pointer',fontFamily:'inherit',marginTop:'4px'}}>
                    Ir para Histórico →
                  </button>
                </div>
              ) : (
                <>
                  <div className="kpi-grid" style={{display:'grid',gridTemplateColumns:'repeat(6,1fr)',gap:'12px',marginBottom:'20px'}}>
                    {[
                      {label:'ROI',value:`${roi >= 0 ? '+' : ''}${roi.toFixed(1)}%`,color: roi >= 0 ? C.green : C.red,sub:'sobre stake total'},
                      {label:'Lucro Total',value:`${lucroTotal >= 0 ? '+' : ''}R$${fmt(Math.abs(lucroTotal))}`,color: lucroTotal >= 0 ? C.green : C.red,sub:`${encerrados.length} sinais`},
                      {label:'Win Rate',value:`${winRate.toFixed(0)}%`,color: winRate >= 50 ? C.green : C.red,sub:`${greens.length}G / ${reds.length}R`},
                      {label:'Sinais Pegados',value:pegados.length,color:C.text,sub:`${encerrados.length} encerrados`},
                      {label:'Drawdown Máx.',value:`R$${fmt(drawdownMax)}`,color: drawdownMax > 0 ? C.red : C.muted,sub:'maior queda do pico'},
                      {label:'Sequência Negativa',value:sequenciaRedsMax,color: sequenciaRedsMax >= 3 ? C.red : C.text,sub:'reds seguidos, máx.'},
                    ].map((k,i) => (
                      <div key={i} style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'16px'}}>
                        <div style={{fontSize:'10px',fontWeight:700,color:C.muted2,letterSpacing:'1.2px',textTransform:'uppercase',marginBottom:'8px'}}>{k.label}</div>
                        <div style={{fontSize:'21px',fontWeight:800,color:k.color,letterSpacing:'-.4px',lineHeight:1.1,marginBottom:'4px',fontFamily:FONT_MONO}}>{k.value}</div>
                        <div style={{fontSize:'11px',color:C.muted}}>{k.sub}</div>
                      </div>
                    ))}
                  </div>

                  {/* Calibração por faixa de score — junta apostado + auditoria
                      manual, pra mostrar se score realmente correlaciona com
                      taxa de acerto real ou se é só decoração. */}
                  <div style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',overflow:'hidden',marginBottom:'16px'}}>
                    <div style={{padding:'13px 16px',borderBottom:`1px solid ${C.border}`}}>
                      <div style={{fontSize:'13px',fontWeight:700,marginBottom:'2px'}}>Calibração por Faixa de Score</div>
                      <div style={{fontSize:'11px',color:C.muted}}>
                        Score acima do mínimo do mercado vs. taxa de acerto real · amostra total: {amostraCalibracaoTotal}
                        {amostraCalibracaoTotal < 50 && ' (ainda pequena pra confiar no número — é tendência, não conclusão)'}
                      </div>
                    </div>
                    <div style={{overflowX:'auto'}}>
                      <table style={{width:'100%',borderCollapse:'collapse',minWidth:'480px'}}>
                        <thead>
                          <tr style={{background:C.bg4}}>
                            {['Margem sobre o mínimo','Sinais','Win Rate'].map(h => (
                              <th key={h} style={{padding:'9px 14px',fontSize:'9.5px',fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase',color:C.muted2,textAlign:'left',whiteSpace:'nowrap'}}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {calibracaoPorFaixa.map((f) => (
                            <tr key={f.label} style={{borderBottom:`1px solid ${C.border}`}}>
                              <td style={{padding:'11px 14px',fontSize:'12.5px',color:C.text,fontWeight:600,whiteSpace:'nowrap'}}>{f.label}</td>
                              <td style={{padding:'11px 14px',fontSize:'12px',color:C.muted}}>{f.total} <span style={{color:C.muted2}}>({f.greens}G/{f.total - f.greens}R)</span></td>
                              <td style={{padding:'11px 14px',fontSize:'13px',fontWeight:700,color: f.winRate == null ? C.muted2 : f.winRate >= 70 ? C.green : f.winRate >= 50 ? C.text : C.red}}>
                                {f.winRate == null ? '— sem amostra' : `${f.winRate.toFixed(0)}%`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {encerrados.length > 1 && (
                    <div style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'18px',marginBottom:'16px',position:'relative',overflow:'hidden'}}>
                      <div style={{position:'absolute',top:0,left:0,right:0,height:'1.5px',background: lucroTotal>=0 ? C.green : C.red}}/>
                      <div style={{fontSize:'13px',fontWeight:700,marginBottom:'4px'}}>Curva de Lucro Acumulado</div>
                      <div style={{fontSize:'11px',color:C.muted,marginBottom:'16px'}}>Evolução sinal a sinal, do mais antigo pro mais recente</div>
                      <svg viewBox={`0 0 600 140`} style={{width:'100%',height:'140px'}} preserveAspectRatio="none">
                        <defs>
                          <linearGradient id="cg" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={lucroTotal>=0?C.green:C.red} stopOpacity=".25"/>
                            <stop offset="100%" stopColor={lucroTotal>=0?C.green:C.red} stopOpacity="0"/>
                          </linearGradient>
                        </defs>
                        {(() => {
                          const pts = lucroAcum;
                          const n = pts.length;
                          const mn = Math.min(0,...pts);
                          const mx = Math.max(0,...pts);
                          const range = mx - mn || 1;
                          const W=600, H=120, pad=10;
                          const px = i => pad + (i/(n-1||1))*(W-pad*2);
                          const py = v => pad + (1-(v-mn)/range)*(H-pad*2);
                          const zero = py(0);
                          const pathD = pts.map((v,i) => `${i===0?'M':'L'}${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
                          const fillD = `${pathD} L${px(n-1)},${zero} L${px(0)},${zero} Z`;
                          const col = lucroTotal >= 0 ? C.green : C.red;
                          return (
                            <>
                              <line x1={pad} y1={zero} x2={W-pad} y2={zero} stroke="rgba(255,255,255,.06)" strokeWidth="1" strokeDasharray="4,4"/>
                              <path d={fillD} fill="url(#cg)"/>
                              <path d={pathD} fill="none" stroke={col} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
                              {pts.map((v,i) => (
                                <circle key={i} cx={px(i)} cy={py(v)} r={i===n-1?4.5:3} fill={col} stroke={C.bg3} strokeWidth="2"/>
                              ))}
                            </>
                          );
                        })()}
                      </svg>
                    </div>
                  )}

                  {/* Desempenho por mercado/liga — a prova real, com dado seu, de
                      o que de fato performa, em vez de só a promessa da IA no
                      momento da análise. */}
                  {[
                    { titulo: 'Desempenho por Mercado', dados: desempenhoPorMercado },
                    { titulo: 'Desempenho por Liga/Competição', dados: desempenhoPorLiga },
                  ].map(({ titulo, dados }) => dados.length > 0 && (
                    <div key={titulo} style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',overflow:'hidden',marginBottom:'16px'}}>
                      <div style={{padding:'13px 16px',borderBottom:`1px solid ${C.border}`,fontSize:'13px',fontWeight:700}}>{titulo}</div>
                      <div style={{overflowX:'auto'}}>
                        <table style={{width:'100%',borderCollapse:'collapse',minWidth:'480px'}}>
                          <thead>
                            <tr style={{background:C.bg4}}>
                              {[titulo.includes('Liga') ? 'Liga/Competição' : 'Mercado','Sinais','Win Rate','ROI','Lucro Total'].map(h => (
                                <th key={h} style={{padding:'9px 14px',fontSize:'9.5px',fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase',color:C.muted2,textAlign:'left',whiteSpace:'nowrap'}}>{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {dados.map((m) => (
                              <tr key={m.chave} style={{borderBottom:`1px solid ${C.border}`}}>
                                <td style={{padding:'11px 14px',fontSize:'12.5px',color:C.text,fontWeight:600,whiteSpace:'nowrap'}}>{m.chave}</td>
                                <td style={{padding:'11px 14px',fontSize:'12px',color:C.muted}}>
                                  {m.nSinais} <span style={{color:C.muted2}}>({m.greens}G/{m.reds}R)</span>
                                  {m.nSinais < 10 && <span style={{color:C.orangeGlow,marginLeft:'6px',fontSize:'10px'}}>amostra pequena</span>}
                                </td>
                                <td style={{padding:'11px 14px',fontSize:'13px',fontWeight:700,color: m.winRate >= 50 ? C.green : C.red,fontFamily:FONT_MONO}}>{m.winRate.toFixed(0)}%</td>
                                <td style={{padding:'11px 14px',fontSize:'12px',fontWeight:600,color: m.roi >= 0 ? C.green : C.red,fontFamily:FONT_MONO}}>{m.roi>=0?'+':''}{m.roi.toFixed(1)}%</td>
                                <td style={{padding:'11px 14px',fontSize:'13px',fontWeight:700,color: m.lucroTotal>=0 ? C.green : C.red,fontFamily:FONT_MONO}}>{m.lucroTotal>=0?'+':''}R${fmt(Math.abs(m.lucroTotal))}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}

                  <div style={{background:C.bg3,border:`1px solid ${C.border}`,borderRadius:'2px',overflow:'hidden'}}>
                    <div style={{padding:'13px 16px',borderBottom:`1px solid ${C.border}`,fontSize:'13px',fontWeight:700}}>Detalhamento por sinal</div>
                    <div style={{overflowX:'auto'}}>
                      <table style={{width:'100%',borderCollapse:'collapse',minWidth:'480px'}}>
                        <thead>
                          <tr style={{background:C.bg4}}>
                            {['Evento','Mercado','Score','Odd','Stake','Lucro','ROI','Resultado'].map(h => (
                              <th key={h} style={{padding:'9px 14px',fontSize:'9.5px',fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase',color:C.muted2,textAlign:'left',whiteSpace:'nowrap'}}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {encerrados.map((s,i) => {
                            const sRoi = s.stake ? ((s.lucro_real / s.stake) * 100) : 0;
                            const isG = s.resultado === 'green';
                            return (
                              <tr key={s.id} style={{borderBottom:`1px solid ${C.border}`}}>
                                <td style={{padding:'11px 14px',fontSize:'12.5px',color:C.text,fontWeight:600,whiteSpace:'nowrap'}}>{s.evento}</td>
                                <td style={{padding:'11px 14px'}}><span style={{background:C.orangeDim,color:C.orangeGlow,borderRadius:'2px',padding:'2px 8px',fontSize:'10px',fontWeight:700}}>{s.mercado}</span></td>
                                <td style={{padding:'11px 14px',fontSize:'15px',fontWeight:800,color:isG?C.green:C.red,fontFamily:FONT_MONO}}>{s.score}</td>
                                <td style={{padding:'11px 14px',fontSize:'12px',color:C.muted}}>{s.odd}</td>
                                <td style={{padding:'11px 14px',fontSize:'12px',color:C.muted}}>R${fmt(s.stake)}</td>
                                <td style={{padding:'11px 14px',fontSize:'13px',fontWeight:700,color: s.lucro_real>=0 ? C.green : C.red,fontFamily:FONT_MONO}}>{s.lucro_real>=0?'+':''}R${fmt(Math.abs(s.lucro_real))}</td>
                                <td style={{padding:'11px 14px',fontSize:'12px',fontWeight:600,color: sRoi>=0 ? C.green : C.red,fontFamily:FONT_MONO}}>{sRoi>=0?'+':''}{sRoi.toFixed(1)}%</td>
                                <td style={{padding:'11px 14px'}}>
                                  <span style={{background: isG?C.greenDim:C.redDim,color:isG?C.green:C.red,border:`1px solid ${isG?'rgba(0,208,132,.3)':'rgba(255,77,77,.3)'}`,borderRadius:'2px',padding:'3px 10px',fontSize:'10px',fontWeight:800}}>
                                    {isG ? '✓ GREEN' : '✗ RED'}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
          {/* ════ SCANNER DE GRADE (BETA) ════ */}
          {tab === 'scanner' && (() => {
            // Chave única = fixture + mercado. O mesmo jogo pode aparecer
            // em vários mercados desde a triagem v2, então usar só o
            // fixtureId faria um "Dispensar" derrubar todos os mercados
            // daquele jogo de uma vez.
            const kOf = x => x.chave || `${x.fixtureId}::${x.mercado}`;
            const aptosAtivos = (scanTriagem?.aptos || []).filter(a => !scanDispensados[kOf(a)]);
            const aprovados = scanResultados
              .filter(r => !r.erro && r.result?.aprovado && !scanDispensados[kOf(r.item)])
              .sort((a, b) => ((b.result.score - (b.result._minScore ?? 0)) - (a.result.score - (a.result._minScore ?? 0))));
            const reprovados = scanResultados.filter(r => r.erro || !r.result?.aprovado);
            const totalLoop = aptosAtivos.length;
            const emAndamento = scanRodando && totalLoop > 0;
            const itemAtual = emAndamento ? aptosAtivos[Math.min(scanIdx, totalLoop - 1)] : null;
            const descartes = scanTriagem?.descartes || [];
            // A triagem v4 trunca o DETALHAMENTO em 400 itens (sem corte por
            // margem a sobra passa de 10 mil pares), mas manda a contagem
            // cheia em descartesOmitidos. Somar os dois é o único jeito de a
            // aba não mentir sobre o tamanho do que ficou de fora.
            const descartesTotal = descartes.length + (scanTriagem?.descartesOmitidos || 0);
            const resumoDesc = Object.entries(scanTriagem?.resumoDescartes || {})
              .sort((a,b) => b[1] - a[1]);
            const SUBTABS = [
              { id:'aptos',      label:'Aptos',      count: aptosAtivos.length },
              { id:'aprovados',  label:'Aprovados',  count: aprovados.length },
              { id:'rejeitados', label:'Rejeitados', count: reprovados.length + descartesTotal },
            ];
            return (
            <div className="fade-up">
              <div style={{fontFamily:FONT_MONO,fontSize:'10px',fontWeight:500,color:C.orange,letterSpacing:'2.5px',textTransform:'uppercase',marginBottom:'6px'}}>Scanner de grade · beta</div>
              <div style={{fontSize:'23px',fontWeight:900,letterSpacing:'-.01em',textTransform:'uppercase',marginBottom:'4px',fontFamily:FONT_DISPLAY}}>Varredura do dia</div>
              <div style={{fontSize:'13px',color:C.muted,marginBottom:'18px',maxWidth:'620px',lineHeight:1.6}}>Todos os mercados com parâmetro no sistema são precificados na triagem. Cada aprovação aguarda revisão — nada publica sozinho.</div>

              {scanErro && <div className="fade-up" style={{background:C.redDim,border:`1px solid ${C.red}`,borderRadius:'2px',padding:'10px 14px',fontSize:'12px',color:C.red,marginBottom:'14px'}}>{scanErro}</div>}

              <div style={{display:'flex',gap:'8px',alignItems:'center',marginBottom:'14px',flexWrap:'wrap'}}>
                <button className="press" onClick={()=>scannerIrParaDia(-1)} disabled={scannerLimitePassado()||scanTriagemLoading||scanRodando} title="Dia anterior" style={{background:'transparent',color:C.text,border:`1px solid ${C.border}`,borderRadius:0,padding:'8px 12px',fontSize:'12px',cursor:'pointer',fontFamily:'inherit',opacity:(scannerLimitePassado()||scanTriagemLoading||scanRodando)?.35:1}}>◀</button>
                <div style={{fontFamily:FONT_MONO,fontSize:'12px',color:C.text,letterSpacing:'.06em',minWidth:'104px',textAlign:'center'}}>
                  {scanTriagem?.data || scanData || '—'}
                </div>
                <button className="press" onClick={()=>scannerIrParaDia(1)} disabled={scannerLimiteFuturo()||scanTriagemLoading||scanRodando} title="Próximo dia" style={{background:'transparent',color:C.text,border:`1px solid ${C.border}`,borderRadius:0,padding:'8px 12px',fontSize:'12px',cursor:'pointer',fontFamily:'inherit',opacity:(scannerLimiteFuturo()||scanTriagemLoading||scanRodando)?.35:1}}>▶</button>
                <button className="press" onClick={scannerIrParaHoje} disabled={!scanData||scanTriagemLoading||scanRodando} style={{background:'transparent',color:C.muted,border:`1px solid ${C.border}`,borderRadius:0,padding:'8px 14px',fontSize:'11px',cursor:'pointer',fontFamily:FONT_MONO,letterSpacing:'.08em',textTransform:'uppercase',opacity:(!scanData||scanTriagemLoading||scanRodando)?.35:1}}>Hoje</button>
              </div>

              <div style={{display:'flex',gap:'10px',marginBottom:'18px',flexWrap:'wrap'}}>
                <button className="press" onClick={()=>carregarTriagem(true)} disabled={scanTriagemLoading||scanRodando} style={{background:'transparent',color:C.text,border:`1px solid ${C.border}`,borderRadius:0,padding:'11px 20px',fontSize:'12px',fontWeight:600,cursor:(scanTriagemLoading||scanRodando)?'default':'pointer',fontFamily:'inherit',opacity:(scanTriagemLoading||scanRodando)?.5:1}}>
                  {scanTriagemLoading ? 'Rodando triagem…' : 'Refazer triagem'}
                </button>
                {!scanRodando ? (
                  <button className="press" onClick={rodarScanner} disabled={!aptosAtivos.length||scanTriagemLoading} style={{background:C.orange,color:'#0A0A0A',border:'none',borderRadius:0,boxShadow:'4px 4px 0 #000',textTransform:'uppercase',letterSpacing:'.04em',padding:'11px 22px',fontSize:'12px',fontWeight:800,cursor:aptosAtivos.length?'pointer':'default',fontFamily:FONT_DISPLAY,opacity:aptosAtivos.length?1:.5}}>
                    Analisar {aptosAtivos.length || ''} aptos
                  </button>
                ) : (
                  <button className="press" onClick={pararScanner} style={{background:C.redDim,color:C.red,border:`1px solid ${C.red}`,borderRadius:0,padding:'11px 22px',fontSize:'12px',fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
                    Parar após o jogo atual
                  </button>
                )}
              </div>

              {scanTriagem?.truncouOdds && (
                <div style={{background:C.redDim,border:`1px solid ${C.red}`,padding:'10px 14px',fontSize:'12px',color:C.red,marginBottom:'14px',lineHeight:1.5}}>
                  A leitura de odds foi interrompida antes do fim nesta varredura. Jogos marcados como &ldquo;sem odd&rdquo; podem ter odd publicada — refaça a triagem antes de concluir qualquer coisa sobre eles.
                </div>
              )}

              {scanTriagem && (
                <div className="kpi-grid" style={{display:'grid',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:'1px',background:C.border,border:`1px solid ${C.border}`,marginBottom:'18px'}}>
                  {[
                    ['Grade', scanTriagem.totalGrade, C.text],
                    // Antes era "Candidatos" = totalCandidatos. Sem corte por
                    // margem esse número vira a fila inteira (jogos × mercados)
                    // e passa de 4 mil numa grade completa — informação que não
                    // ajuda ninguém num KPI. O que importa aqui é quantos vão
                    // de fato ser analisados; a fila cheia foi pro diagnóstico.
                    ['Na fila', aptosAtivos.length, C.text],
                    ['Analisados', `${Math.min(scanResultados.length, totalLoop)}/${totalLoop}`, C.text],
                    ['Aprovados', aprovados.length, aprovados.length ? C.orange : C.muted],
                  ].map(([label, valor, cor]) => (
                    <div key={label} style={{background:C.bg2,padding:'14px 16px'}}>
                      <div style={{fontFamily:FONT_MONO,fontSize:'9px',color:C.muted2,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:'6px'}}>{label}</div>
                      <div style={{fontSize:'22px',fontWeight:900,color:cor,fontFamily:FONT_DISPLAY}}>{valor}</div>
                    </div>
                  ))}
                </div>
              )}

              {emAndamento && (
                <div style={{background:C.bg2,border:`1px solid ${C.border}`,padding:'14px 16px',marginBottom:'18px'}}>
                  <div style={{display:'flex',justifyContent:'space-between',gap:'10px',fontSize:'12px',color:C.muted,marginBottom:'8px',flexWrap:'wrap'}}>
                    <span>Analisando {Math.min(scanIdx + 1, totalLoop)} de {totalLoop} — {itemAtual ? `${itemAtual.evento} (${itemAtual.mercado})` : ''}</span>
                    <span style={{fontFamily:FONT_MONO}}>~{Math.max(1, Math.round((totalLoop - scanIdx) * 10 / 60))} min</span>
                  </div>
                  <div style={{height:'4px',background:C.bg4,overflow:'hidden'}}>
                    <div style={{height:'100%',width:`${Math.round((Math.min(scanResultados.length,totalLoop)/Math.max(totalLoop,1))*100)}%`,background:C.orange,transition:'width .45s cubic-bezier(.4,0,.2,1)'}}/>
                  </div>
                </div>
              )}

              {/* Abas internas: aptos · aprovados · rejeitados */}
              <div style={{display:'flex',gap:'2px',borderBottom:`1px solid ${C.border}`,marginBottom:'16px'}}>
                {SUBTABS.map(st => (
                  <button key={st.id} className="press" onClick={()=>setScanSub(st.id)} style={{
                    background:'transparent',border:'none',borderBottom:`2px solid ${scanSub===st.id?C.orange:'transparent'}`,
                    color: scanSub===st.id?C.text:C.muted,padding:'10px 16px',cursor:'pointer',fontFamily:'inherit',
                    fontSize:'13px',fontWeight:scanSub===st.id?600:500,transition:'color .16s,border-color .16s',marginBottom:'-1px',
                  }}>
                    {st.label} <span style={{fontFamily:FONT_MONO,fontSize:'11px',color:scanSub===st.id?C.orange:C.muted2}}>{st.count}</span>
                  </button>
                ))}
              </div>

              {/* ── APTOS ── */}
              {scanSub === 'aptos' && (
                aptosAtivos.length === 0 ? (
                  <div style={{fontSize:'12px',color:C.muted,background:C.bg2,padding:'16px'}}>Nenhum jogo apto na triagem de hoje.</div>
                ) : (
                  <div className="card-grid" style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(232px,1fr))',gap:'10px'}}>
                    {aptosAtivos.map((a,i) => (
                      <div key={kOf(a)} className="tile fade-up" style={{'--d':`${Math.min(i,14)*28}ms`,background:C.bg2,border:`1px solid ${C.border}`,padding:'13px 14px',display:'flex',flexDirection:'column',gap:'7px'}}>
                        <div style={{display:'flex',justifyContent:'space-between',gap:'8px',alignItems:'flex-start'}}>
                          <span style={{fontFamily:FONT_MONO,fontSize:'9px',color:C.muted2,letterSpacing:'1.2px',textTransform:'uppercase',minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{a.liga}</span>
                          {a.semOdds
                            ? <span style={{fontFamily:FONT_MONO,fontSize:'10px',color:C.muted2,whiteSpace:'nowrap'}} title="Sem odd publicada — a odd não barra jogo, só ordena a fila">s/ odd</span>
                            : <span style={{fontFamily:FONT_MONO,fontSize:'10px',color:a.margem>=0?C.orange:C.muted,whiteSpace:'nowrap'}} title={a.valorEntrada||''}>{a.margem>=0?'+':''}{a.margem}pp</span>}
                        </div>
                        <div style={{fontSize:'13px',fontWeight:600,color:C.text,lineHeight:1.35}}>{a.timeA}<span style={{color:C.muted2}}> vs </span>{a.timeB}</div>
                        {a.ligaCalibrada === false && (
                          <div style={{fontFamily:FONT_MONO,fontSize:'9px',color:C.muted2,letterSpacing:'.1em',textTransform:'uppercase'}} title="Liga sem histórico de calibração no sistema — limiares dos Gates nunca foram validados nesta competição">liga não calibrada</div>
                        )}
                        <div style={{marginTop:'auto',display:'flex',justifyContent:'space-between',alignItems:'center',gap:'8px',paddingTop:'6px',borderTop:`1px solid ${C.border}`}}>
                          <span style={{fontSize:'11px',color:C.orange,fontWeight:600}}>{a.mercado}</span>
                          <button className="press" onClick={()=>setScanDispensados(prev=>({...prev,[kOf(a)]:true}))} title="Remover da fila" style={{background:'none',border:'none',color:C.muted2,cursor:'pointer',fontSize:'14px',lineHeight:1,padding:'2px 4px',fontFamily:'inherit'}}>×</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              )}

              {/* ── APROVADOS ── */}
              {scanSub === 'aprovados' && (
                aprovados.length === 0 ? (
                  <div style={{fontSize:'12px',color:C.muted,background:C.bg2,padding:'16px',lineHeight:1.6}}>
                    {scanResultados.length === 0
                      ? 'Rode a varredura para ver as aprovações aqui.'
                      : 'Nenhuma aprovação nesta varredura. Isso é o sistema funcionando — grade fraca não vira oportunidade na marra.'}
                  </div>
                ) : (
                  <div className="card-grid" style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(300px,1fr))',gap:'12px'}}>
                    {aprovados.map((entry,i) => {
                      const r = entry.result;
                      const k = kOf(entry.item);
                      const folga = r.score - (r._minScore ?? 0);
                      const alertas = r.alertas || [];
                      const temAlerta = alertas.length > 0;
                      return (
                        <div key={k} className="tile fade-up" style={{'--d':`${Math.min(i,14)*32}ms`,display:'flex',background:C.bg2,border:`1px solid ${temAlerta?C.orangeBorder:C.border}`}}>
                          {/* Hachura da marca: laranja = limpo, cinza = com alerta */}
                          <div style={{width:'6px',flexShrink:0,backgroundImage:`repeating-linear-gradient(45deg, ${temAlerta?C.muted2:C.orange} 0 3px, transparent 3px 7px)`}}/>
                          <div style={{flex:1,minWidth:0,padding:'14px 15px'}}>
                            <div style={{display:'flex',justifyContent:'space-between',gap:'8px',alignItems:'center',marginBottom:'7px'}}>
                              <span style={{fontFamily:FONT_MONO,fontSize:'9px',color:C.muted2,letterSpacing:'1.2px',textTransform:'uppercase',minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{r.competicao || entry.item.liga}</span>
                              <span style={{fontFamily:FONT_MONO,fontSize:'12px',color:C.orange,border:`1px solid ${C.orangeBorder}`,padding:'1px 8px',whiteSpace:'nowrap'}}>{r.score}</span>
                            </div>
                            <div style={{fontSize:'14px',fontWeight:700,fontFamily:FONT_DISPLAY,color:C.text,lineHeight:1.3,marginBottom:'6px'}}>{r.evento || entry.item.evento}</div>
                            <div style={{fontSize:'12px',color:C.muted,marginBottom:'4px'}}>
                              {entry.item.mercado} · odd est. {r.odds_estimada || '—'} · <span style={{fontFamily:FONT_MONO,fontSize:'11px'}}>+{folga}</span> sobre o mínimo
                            </div>
                            {folga <= 2 && <div style={{fontFamily:FONT_MONO,fontSize:'10px',color:C.orange,letterSpacing:'.5px',marginBottom:'4px'}}>NO LIMITE</div>}
                            {temAlerta && <div style={{fontSize:'11px',color:C.orange,marginBottom:'4px'}}>{alertas.length} alerta(s) — veja os detalhes antes de registrar</div>}
                            {scanDetalhe === k && (
                              <div className="fade-up" style={{marginTop:'9px',borderTop:`1px solid ${C.border}`,paddingTop:'9px',fontSize:'12px',color:C.text,lineHeight:1.6}}>
                                <div style={{marginBottom:'6px'}}>{r.insight}</div>
                                <div style={{color:C.muted}}>{r.resumo}</div>
                                {alertas.map((a,ix)=>(<div key={ix} style={{fontSize:'11px',color:C.orange,marginTop:'5px'}}>• {a}</div>))}
                              </div>
                            )}
                            <div style={{display:'flex',gap:'6px',flexWrap:'wrap',marginTop:'11px'}}>
                              <button className="press" onClick={()=>setScanDetalhe(scanDetalhe===k?null:k)} style={{background:'transparent',color:C.text,border:`1px solid ${C.border}`,borderRadius:0,padding:'7px 13px',fontSize:'12px',fontWeight:500,cursor:'pointer',fontFamily:'inherit'}}>
                                {scanDetalhe===k?'Fechar':'Detalhes'}
                              </button>
                              {scanRegistrados[k] ? (
                                <span style={{fontFamily:FONT_MONO,color:C.orange,fontSize:'11px',alignSelf:'center',letterSpacing:'.5px'}}>REGISTRADO</span>
                              ) : (
                                <button className="press" onClick={()=>registrarSinalScanner(entry)} disabled={scanRegistrando===k} style={{background:C.text,color:'#0A0A0A',border:'none',borderRadius:0,padding:'7px 13px',fontSize:'11px',fontWeight:800,textTransform:'uppercase',letterSpacing:'.04em',cursor:'pointer',fontFamily:FONT_DISPLAY,opacity:scanRegistrando===k?.5:1}}>
                                  {scanRegistrando===k?'…':'Registrar'}
                                </button>
                              )}
                              <button className="press" onClick={()=>setScanDispensados(prev=>({...prev,[k]:true}))} style={{background:'none',color:C.muted,border:`1px solid ${C.border}`,borderRadius:0,padding:'7px 13px',fontSize:'12px',cursor:'pointer',fontFamily:'inherit'}}>
                                Dispensar
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}

              {/* ── REJEITADOS ── */}
              {scanSub === 'rejeitados' && (
                <div className="fade-up">
                  {reprovados.length > 0 && (
                    <div style={{marginBottom:'22px'}}>
                      <div style={{fontFamily:FONT_MONO,fontSize:'10px',color:C.muted2,letterSpacing:'2px',textTransform:'uppercase',marginBottom:'8px'}}>// Reprovados na análise completa ({reprovados.length}) — já na Auditoria</div>
                      {reprovados.map((entry,i)=>(
                        <div key={kOf(entry.item)+i} className="row" style={{display:'flex',justifyContent:'space-between',gap:'10px',fontSize:'12px',color:C.muted,padding:'9px 6px',borderBottom:`1px solid ${C.border}`}}>
                          <span style={{minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{entry.item.evento} <span style={{color:C.muted2}}>· {entry.item.mercado}</span></span>
                          <span style={{fontFamily:FONT_MONO,fontSize:'11px',whiteSpace:'nowrap'}}>{entry.erro ? 'erro' : `${entry.result?.score ?? '—'} < ${entry.result?._minScore ?? '—'}`}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {resumoDesc.length > 0 && (
                    <div style={{background:C.bg2,border:`1px solid ${C.border}`,padding:'13px 15px',marginBottom:'16px'}}>
                      <div style={{fontFamily:FONT_MONO,fontSize:'10px',color:C.orange,letterSpacing:'2px',textTransform:'uppercase',marginBottom:'10px'}}>// Onde a grade morreu — contagem por motivo</div>
                      {resumoDesc.map(([motivo, qtd]) => (
                        <div key={motivo} style={{display:'flex',justifyContent:'space-between',gap:'12px',fontSize:'12px',padding:'6px 0',borderBottom:`1px solid ${C.border}`}}>
                          <span style={{color:C.text,minWidth:0}}>{motivo}</span>
                          <span style={{fontFamily:FONT_MONO,fontSize:'12px',color:C.muted,whiteSpace:'nowrap'}}>{qtd}</span>
                        </div>
                      ))}
                      <div style={{fontSize:'11px',color:C.muted2,marginTop:'9px',lineHeight:1.5}}>
                        Contagem completa. &ldquo;Corte de cota&rdquo; não é reprovação — é jogo que ficou fora do teto de análises, não jogo ruim.
                      </div>
                    </div>
                  )}
                  {descartes.length > 0 && (
                    <div>
                      <div style={{fontFamily:FONT_MONO,fontSize:'10px',color:C.muted2,letterSpacing:'2px',textTransform:'uppercase',marginBottom:'8px'}}>// Descartados na triagem ({descartesTotal}) — cada um com motivo{scanTriagem?.descartesOmitidos ? ` · detalhe limitado aos ${descartes.length} primeiros` : ''}</div>
                      {(scanVerDescartes ? descartes : descartes.slice(0,40)).map((d,i)=>(
                        <div key={i} className="row" style={{display:'flex',justifyContent:'space-between',gap:'10px',fontSize:'12px',padding:'9px 6px',borderBottom:`1px solid ${C.border}`}}>
                          <span style={{color:C.text,minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{d.evento} <span style={{color:C.muted2}}>· {d.liga}</span></span>
                          <span style={{color:C.muted2,textAlign:'right',fontSize:'11px'}}>{d.motivo}</span>
                        </div>
                      ))}
                      {descartes.length > 40 && (
                        <button className="press" onClick={()=>setScanVerDescartes(v=>!v)} style={{background:'none',border:'none',color:C.orange,fontSize:'12px',cursor:'pointer',fontFamily:'inherit',padding:'10px 6px'}}>
                          {scanVerDescartes ? 'Mostrar menos' : `Ver os ${descartes.length} detalhados`}
                        </button>
                      )}
                    </div>
                  )}
                  {reprovados.length === 0 && descartes.length === 0 && (
                    <div style={{fontSize:'12px',color:C.muted,background:C.bg2,padding:'16px'}}>Nada rejeitado ainda.</div>
                  )}
                </div>
              )}
            </div>
            );
          })()}

        </main>
      </div>

      <style>{`
        @keyframes spin{to{transform:rotate(360deg)}}
        /* Movimento sóbrio (playbook cap. 05: calma, nunca ansiedade ou
           urgência): entradas curtas, hover discreto, nada de bounce,
           glow pulsante ou parallax. Tudo <= 260ms. */
        @keyframes fadeUp{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
        .fade-up{animation:fadeUp .26s cubic-bezier(.4,0,.2,1) both;animation-delay:var(--d,0ms)}
        .tile{transition:border-color .16s ease, transform .16s ease}
        .tile:hover{border-color:rgba(255,94,4,.34)!important;transform:translateY(-1px)}
        .row{transition:background .14s ease}
        .row:hover{background:${C.bg2}}
        .press{transition:opacity .14s ease, transform .1s ease}
        .press:active{transform:scale(.985)}
        /* Acessibilidade e preferência do sistema: sem movimento se o
           usuário pediu para reduzir. */
        @media(prefers-reduced-motion:reduce){
          .fade-up{animation:none}
          .tile:hover{transform:none}
          .press:active{transform:none}
        }
        @keyframes pulseOrange{0%,100%{box-shadow:0 0 0 0 rgba(255,94,4,.4)}60%{box-shadow:0 0 0 6px rgba(255,94,4,0)}}
        input:focus,textarea:focus{border-color:${C.orangeBorder}!important;box-shadow:0 0 0 3px ${C.orangeDim}}
        button:hover{opacity:.88}
        @media(max-width:900px){
          .kpi-grid{grid-template-columns:repeat(3,1fr)!important}
        }
        @media(max-width:760px){
          .app-shell{flex-direction:column!important}
          .nav-rail{
            flex-direction:row!important;width:100%!important;height:auto!important;
            position:sticky!important;top:56px!important;border-right:none!important;
            border-bottom:1px solid ${C.border};padding:8px 10px!important;
            overflow-x:auto;justify-content:flex-start;
          }
          .nav-rail button{width:auto!important;border-left:none!important;padding:8px 12px!important;margin:0 2px!important;white-space:nowrap}
          .nav-sec{display:none!important}
          .verdict-card{flex-direction:column;text-align:center}
          .criteria-split{flex-direction:column}
          .criteria-split > div:nth-child(2){width:100%!important;height:1px!important}
          .kpi-grid{grid-template-columns:repeat(2,1fr)!important}
          .card-grid{grid-template-columns:1fr!important}
        }
      `}</style>
    </div>
  );
}
