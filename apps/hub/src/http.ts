// HTTP do hub: lista de pessoas, visita somente leitura (cliente do Habblaud + SSE), página de download e estáticos.
// Só GET/HEAD: o hub nunca age sobre o Habblaud de ninguém, então qualquer outro método é recusado logo na entrada.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, readFileSync, realpathSync, statSync, type Stats } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import type { OfficeSnapshot } from '@habblaud/protocol/types';
import { criarGateway } from './gateway';

export interface OpcoesHttp {
  token: string;
  /** Pasta do build do cliente (dist/client). */
  clienteDir: string;
  /** Intervalo do ping do SSE (padrão 15 s, igual ao Habblaud); injetável para teste. */
  pingMs?: number;
  /** Repassado ao gateway (prazo de saída da pessoa da lista). */
  prazoSaidaMs?: number;
  /** Repassado ao gateway sem interpretação (token por pessoa; contrato com o dono do gateway). */
  tokensPorNome?: ReadonlyMap<string, string>;
  /** Teto de conexões SSE simultâneas no hub todo (padrão 64); excedente recebe 503. */
  maxSse?: number;
  /**
   * Teto de conexões SSE simultâneas por IP (padrão 32; 0 = sem teto por IP). Atrás de portproxy/NAT todo o time chega
   * com o mesmo IP, então este teto vale para o time inteiro: o que segura abuso é o teto total.
   */
  maxSsePorIp?: number;
  /** Repassado ao gateway: conexões sem hello por IP (0 = sem teto por IP). */
  maxMudasPorIp?: number;
  /**
   * Teto de sockets abertos no servidor, SSE e WebSocket juntos (padrão 1024). É só a última barreira: a defesa contra
   * sockets mudos é o prazo do primeiro byte, porque um teto baixo sozinho deixa poucos sockets ociosos tirarem o hub do ar.
   */
  maxConexoes?: number;
  /** Prazo para o socket novo mandar a requisição (padrão 5 s); injetável para teste. */
  prazoPrimeiroByteMs?: number;
}

const VERSAO_HUB = '0.1.0';
const COOKIE_TOKEN = 'hub_token';
const COOKIE_VISITA = 'hub_visita';
const MAX_BUFFERED = 8 * 1024 * 1024;
const PORTA_PADRAO = 4747;
const CHAVE_PORTA = 'hub_porta_meu_ambiente';

// O cliente do Habblaud é um bundle ES module do próprio host, sem script inline, worker nem eval: `script-src 'self'`
// basta. `frame-ancestors 'self'`: só o próprio hub embute a visita (modal da lista). `style-src 'unsafe-inline'` é necessário (o index.html e a faixa têm <style>/style inline).
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; " +
  "frame-ancestors 'self'; form-action 'none'";

const SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN', // o modal da lista abre a visita num iframe do próprio hub
  'Content-Security-Policy': CSP,
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
};

export function escaparHtml(texto: string): string {
  return texto.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Aspas simples para bash: o token vai num bloco copiável, então não pode quebrar o comando. */
const aspasBash = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
const aspasPowerShell = (v: string) => `'${v.replace(/'/g, `''`)}'`;

function igualTempoConstante(a: string, b: string): boolean {
  // Hash dos dois lados: tamanhos iguais e sem revelar o comprimento do token.
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

function lerCookies(req: IncomingMessage): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const par of (req.headers.cookie ?? '').split(';')) {
    const i = par.indexOf('=');
    if (i < 1) continue;
    const valor = par.slice(i + 1).trim();
    try {
      saida[par.slice(0, i).trim()] = decodeURIComponent(valor);
    } catch {
      /* cookie malformado é ignorado */
    }
  }
  return saida;
}

function json(res: ServerResponse, status: number, corpo: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEGURANCA, ...extra });
  res.end(JSON.stringify(corpo));
}

function html(res: ServerResponse, status: number, corpo: string, req?: IncomingMessage): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(corpo),
    'Cache-Control': 'no-store',
    ...SEGURANCA,
  });
  res.end(req?.method === 'HEAD' ? undefined : corpo);
}

function redirecionar(res: ServerResponse, para: string, cookies: string[] = []): void {
  res.writeHead(302, { Location: para, 'Cache-Control': 'no-store', ...SEGURANCA, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
  res.end();
}

const PAGINA_BASE = (titulo: string, corpo: string, extraHead = '') =>
  `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${escaparHtml(titulo)}</title><style>body{font:16px system-ui,sans-serif;background:#12151d;color:#e6e9f2;margin:0;padding:24px;max-width:760px}` +
  `a{color:#8ab4ff}pre{background:#0b0d13;padding:12px;border-radius:6px;overflow-x:auto;user-select:all}li{margin:6px 0}.mut{color:#8b98b3}</style>${extraHead}</head><body>${corpo}</body></html>`;

// Lista em cartões (um "prédio" por pessoa, janelas acesas = agentes) e o modal da visita.
const ESTILO_LISTA =
  `<style>body{max-width:1200px;margin:0 auto}.topo{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;border-bottom:1px solid #263049;padding-bottom:12px}` +
  `h1{margin:0 0 4px;font-size:24px}.meu input{width:5em;background:#0b0d13;color:#e6e9f2;border:1px solid #263049;border-radius:6px;padding:4px}` +
  `#pessoas{list-style:none;padding:0;margin:20px 0;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}` +
  `.predio-btn{width:100%;text-align:left;cursor:pointer;background:linear-gradient(#1a2033,#141927);color:inherit;font:inherit;border:1px solid #263049;border-radius:12px 12px 4px 4px;padding:14px;transition:transform .12s,border-color .12s,box-shadow .12s}` +
  `.predio-btn:hover,.predio-btn:focus-visible{transform:translateY(-3px);border-color:#8ab4ff;box-shadow:0 10px 24px rgba(0,0,0,.35);outline:none}` +
  `.predio.ativo .predio-btn{border-top:3px solid #4ade80}.predio.espera .predio-btn{border-top:3px solid #fbbf24}` +
  `.predio-topo{display:flex;justify-content:space-between;align-items:center;gap:8px}.predio-nome{font-weight:600;font-size:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}` +
  `.chip{font-size:11px;color:#8b98b3;border:1px solid #263049;border-radius:99px;padding:1px 8px}` +
  `.janelas{display:grid;grid-template-columns:repeat(6,1fr);gap:5px;margin:14px 0;min-height:16px}.j{height:14px;border-radius:2px;background:#232b40}.j.trab{background:#4ade80;box-shadow:0 0 6px #4ade8088}.j.esp{background:#fbbf24;box-shadow:0 0 6px #fbbf2488}` +
  `.stats{display:flex;gap:10px;flex-wrap:wrap;font-size:13px;color:#8b98b3}.stats .trab{color:#4ade80}.stats .esp{color:#fbbf24}.vazio{grid-column:1/-1}` +
  `#visita{width:min(1400px,94vw);height:min(900px,90vh);padding:0;border:1px solid #263049;border-radius:12px;background:#12151d;color:#e6e9f2;overflow:hidden}` +
  `#visita[open]{display:flex;flex-direction:column}#visita::backdrop{background:rgba(5,7,12,.7);backdrop-filter:blur(3px)}` +
  `.visita-barra{display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:1px solid #263049;background:#1a2033}.visita-barra #visita-cheia{margin-left:auto}` +
  `#visita-fechar{background:none;border:0;color:#e6e9f2;font-size:18px;cursor:pointer;padding:2px 8px;border-radius:6px}#visita-fechar:hover{background:#263049}` +
  `#visita-frame{flex:1;width:100%;border:0;background:#12151d}</style>`;

// Script da lista (servido em /lista.js porque a CSP não aceita script inline). Escreve só com textContent: nome de
// terceiro nunca vira HTML.
const LISTA_JS = `
const ul = document.getElementById('pessoas');
const dlg = document.getElementById('visita');
const frame = document.getElementById('visita-frame');
const titulo = document.getElementById('visita-nome');
const cheia = document.getElementById('visita-cheia');
const el = (tag, cls, texto) => { const e = document.createElement(tag); if (cls) e.className = cls; if (texto !== undefined) e.textContent = texto; return e; };
// Clique no prédio: o andar da pessoa num modal (iframe do próprio hub), sem trocar de tela.
function abrir(nome) {
  const url = '/v/' + encodeURIComponent(nome);
  titulo.textContent = nome;
  cheia.href = url;
  frame.src = url;
  dlg.showModal();
}
dlg.addEventListener('close', () => { frame.src = 'about:blank'; });
document.getElementById('visita-fechar').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (ev) => { if (ev.target === dlg) dlg.close(); });
function cartao(p) {
  const li = el('li', 'predio' + (p.esperando ? ' espera' : p.trabalhando ? ' ativo' : ''));
  const b = el('button', 'predio-btn');
  b.type = 'button';
  b.addEventListener('click', () => abrir(p.nome));
  const topo = el('div', 'predio-topo');
  topo.append(el('span', 'predio-nome', p.nome), el('span', 'chip', p.nivel));
  const janelas = el('div', 'janelas');
  for (let i = 0; i < Math.min(p.agentes, 12); i++) janelas.append(el('i', i < p.esperando ? 'j esp' : i < p.esperando + p.trabalhando ? 'j trab' : 'j'));
  const stats = el('div', 'stats');
  stats.append(el('span', '', p.agentes + ' agente(s)'), el('span', 'trab', p.trabalhando + ' trabalhando'), el('span', 'esp', p.esperando + ' esperando'));
  b.append(topo, janelas, stats);
  li.append(b);
  return li;
}
async function atualizar() {
  try {
    const r = await fetch('/api/lista', { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) return;
    const itens = await r.json();
    ul.replaceChildren(...(itens.length ? itens.map(cartao) : [el('li', 'mut vazio', 'Ninguém online por enquanto.')]));
  } catch { /* próxima volta tenta de novo */ }
}
atualizar();
setInterval(atualizar, 3000);

// "Meu ambiente": o navegador roda na mesma máquina do Habblaud do visitante, então 127.0.0.1:<porta> é o dele.
// A porta só vira link depois de validada como inteiro 1-65535 (nunca texto cru no href).
const campo = document.getElementById('porta');
const meu = document.getElementById('meu-ambiente');
const portaValida = (v) => /^\\d{1,5}$/.test(String(v)) && Number(v) >= 1 && Number(v) <= 65535 ? Number(v) : null;
function lerPorta() { try { return portaValida(localStorage.getItem('${CHAVE_PORTA}')) ?? ${PORTA_PADRAO}; } catch { return ${PORTA_PADRAO}; } }
function aplicarPorta() { meu.href = 'http://127.0.0.1:' + lerPorta() + '/'; }
if (campo && meu) {
  campo.value = String(lerPorta());
  aplicarPorta();
  campo.addEventListener('input', () => {
    const p = portaValida(campo.value.trim());
    campo.setCustomValidity(p ? '' : 'Porta de 1 a 65535');
    if (!p) return;
    try { localStorage.setItem('${CHAVE_PORTA}', String(p)); } catch { /* sem armazenamento: vale só nesta página */ }
    meu.href = 'http://127.0.0.1:' + p + '/';
  });
}
`;

// Script da faixa de visita (/faixa.js): só ajusta o href do link "Meu ambiente" com a porta guardada na lista.
const FAIXA_JS = `
(() => {
// Dentro do modal da lista o próprio modal já diz quem é e tem o fechar: a faixa só ocuparia espaço.
if (window.top !== window) { document.getElementById('hub-faixa')?.remove(); return; }
const a = document.getElementById('hub-meu');
if (a) {
  let p = ${PORTA_PADRAO};
  try { const v = localStorage.getItem('${CHAVE_PORTA}'); if (/^\\d{1,5}$/.test(v || '') && Number(v) >= 1 && Number(v) <= 65535) p = Number(v); } catch { /* usa a padrão */ }
  a.href = 'http://127.0.0.1:' + p + '/';
}
})();
`;

type Gateway = ReturnType<typeof criarGateway>;

export function criarServidorHub(opcoes: OpcoesHttp): { servidor: http.Server; gateway: Gateway; fechar(): void } {
  const gateway = criarGateway({
    token: opcoes.token,
    prazoSaidaMs: opcoes.prazoSaidaMs,
    tokensPorNome: opcoes.tokensPorNome,
    maxMudasPorIp: opcoes.maxMudasPorIp,
  });
  const loja = gateway.loja;
  const clienteDir = resolve(opcoes.clienteDir);
  const pingMs = opcoes.pingMs ?? 15_000;
  const inicioHub = Date.now();
  const conexoesSse = new Set<ServerResponse>();
  const maxSse = opcoes.maxSse ?? 64;
  const maxSsePorIp = opcoes.maxSsePorIp ?? 32;
  const ssePorIp = new Map<string, number>();

  // ----- snapshot entregue ao navegador -----
  function snapshotVazio(rev: number): OfficeSnapshot {
    return {
      rev,
      serverTime: Date.now(),
      rooms: [],
      agents: [],
      accounts: [],
      meta: { demo: false, sources: [], startedAt: inicioHub, version: VERSAO_HUB },
    } as OfficeSnapshot;
  }

  function snapshotDe(nome: string | undefined, rev: number): OfficeSnapshot {
    const p = nome ? loja.obter(nome) : undefined;
    if (!p?.snapshot) return snapshotVazio(rev);
    const meta = { ...p.snapshot.meta } as Record<string, unknown>;
    // `build` do Habblaud da pessoa diverge do bundle deste hub: o cliente recarregaria a página em loop.
    // Os demais são recursos de ação (terminal, mundo, atualização) que o hub não oferece.
    for (const k of ['build', 'terminal', 'messages', 'pty', 'world', 'updates']) delete meta[k];
    return { ...p.snapshot, rev, serverTime: Date.now(), ptys: undefined, meta } as OfficeSnapshot;
  }

  // ----- autenticação -----
  const tokenValido = (t: unknown) => typeof t === 'string' && t.length > 0 && igualTempoConstante(t, opcoes.token);
  const autenticado = (req: IncomingMessage) => tokenValido(lerCookies(req)[COOKIE_TOKEN]);
  const visitadoCookie = (req: IncomingMessage) => lerCookies(req)[COOKIE_VISITA];
  /** Pessoa pedida: `?p=` explícito vence o cookie, que é global e some entre abas (cada aba pode fixar a sua). */
  const visitado = (req: IncomingMessage) => {
    const p = new URL(req.url ?? '/', 'http://hub.local').searchParams.get('p');
    return p !== null && p.length <= 100 ? p : visitadoCookie(req);
  };
  const cookieToken = () => `${COOKIE_TOKEN}=${encodeURIComponent(opcoes.token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`;

  // ----- estáticos -----
  const indexPath = join(clienteDir, 'index.html');
  const stat = (p: string): Stats | undefined => {
    try {
      const st = statSync(p);
      return st.isFile() ? st : undefined;
    } catch {
      return undefined;
    }
  };

  function enviarArquivo(req: IncomingMessage, res: ServerResponse, arquivo: string, st: Stats, cache: string): void {
    res.writeHead(200, {
      'Content-Type': MIME[extname(arquivo).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': cache,
      'Last-Modified': new Date(st.mtimeMs).toUTCString(),
      ...SEGURANCA,
    });
    if (req.method === 'HEAD') return void res.end();
    createReadStream(arquivo)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  /** Devolve o arquivo se existir dentro da pasta do cliente; `undefined` se não. Lança em caminho malicioso. */
  function resolverArquivo(rel: string): { arquivo: string; st: Stats } | undefined {
    // Byte nulo e barra invertida nunca fazem parte de um caminho legítimo do build (e a invertida vale como
    // separador no Windows): recusar de cara é mais simples que raciocinar sobre cada sistema.
    if (rel.includes('\0') || rel.includes('\\')) throw new Error('caminho');
    const arquivo = resolve(clienteDir, `.${rel}`);
    if (arquivo === clienteDir || !arquivo.startsWith(clienteDir + sep)) return undefined;
    const st = stat(arquivo);
    if (!st) return undefined;
    // statSync segue links simbólicos: o destino real também precisa estar dentro da pasta (também real) do cliente.
    try {
      if (!realpathSync(arquivo).startsWith(realpathSync(clienteDir) + sep)) return undefined;
    } catch {
      return undefined;
    }
    return { arquivo, st };
  }

  function paginaCliente(req: IncomingMessage, res: ServerResponse, nome: string): void {
    let bruto: string;
    try {
      bruto = readFileSync(indexPath, 'utf8');
    } catch {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...SEGURANCA });
      return void res.end('Cliente do Habblaud não encontrado (HUB_CLIENT_DIR).');
    }
    // Faixa fixa e baixa (24 px) sobre o topo: o cliente ocupa a tela toda com canvas `fixed` e calcula o tamanho pela
    // janela, então empurrá-lo com CSS o distorceria; sobrepor uma faixa fina é o que não quebra o layout.
    const faixa =
      `<style>#hub-faixa{position:fixed;top:0;left:0;right:0;height:24px;line-height:24px;z-index:2147483647;` +
      `background:#1d2a4a;color:#e6e9f2;font:12px system-ui,sans-serif;text-align:center;opacity:.95}#hub-faixa a{color:#8ab4ff}</style>` +
      `<div id="hub-faixa">HUB · visita a ${escaparHtml(nome)} · somente leitura · <a href="/">voltar à lista</a> · <a id="hub-meu" href="http://127.0.0.1:${PORTA_PADRAO}/">Meu ambiente</a></div><script src="/faixa.js" defer></script>`;
    const corpo = /<body[^>]*>/i.test(bruto) ? bruto.replace(/<body[^>]*>/i, (m) => m + faixa) : faixa + bruto;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(corpo),
      'Cache-Control': 'no-cache',
      ...SEGURANCA,
    });
    res.end(req.method === 'HEAD' ? undefined : corpo);
  }

  // ----- SSE -----
  function abrirStream(req: IncomingMessage, res: ServerResponse): void {
    const ip = req.socket.remoteAddress ?? '?';
    if (conexoesSse.size >= maxSse || (maxSsePorIp > 0 && (ssePorIp.get(ip) ?? 0) >= maxSsePorIp)) {
      return json(res, 503, { error: 'limite de conexões atingido' }, { 'Retry-After': '5' });
    }
    const nome = visitado(req);
    // Contador por conexão: o cliente descarta `rev` menor com o mesmo `startedAt`; o `rev` da pessoa pode voltar
    // atrás (reinício dela) ou não existir (snapshot vazio), então este é quem garante a monotonia.
    let rev = 0;
    const frame = (evento: string, dado: unknown) => `event: ${evento}\ndata: ${JSON.stringify(dado)}\n\n`;
    const escrever = (texto: string) => {
      if (res.writableLength > MAX_BUFFERED) return void res.destroy();
      res.write(texto);
    };
    const enviarSnapshot = () => escrever(frame('snapshot', snapshotDe(nome, ++rev)));

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...SEGURANCA,
    });
    res.write('retry: 2000\n\n');
    enviarSnapshot();
    res.write(frame('feed', []));

    const cancelar = [
      loja.on('pessoa:atualizada', (p) => p.nome === nome && enviarSnapshot()),
      // Pessoa saiu/fechou: snapshot vazio coerente, a conexão continua (a pessoa pode voltar).
      loja.on('pessoa:saiu', (n) => n === nome && enviarSnapshot()),
    ];
    const ping = setInterval(() => escrever(': ping\n\n'), pingMs);
    conexoesSse.add(res);
    ssePorIp.set(ip, (ssePorIp.get(ip) ?? 0) + 1);
    res.on('close', () => {
      const n = (ssePorIp.get(ip) ?? 1) - 1;
      if (n > 0) ssePorIp.set(ip, n);
      else ssePorIp.delete(ip);
      clearInterval(ping);
      cancelar.forEach((c) => c());
      conexoesSse.delete(res);
    });
  }

  // ----- /api/* -----
  function api(req: IncomingMessage, res: ServerResponse, caminho: string): void {
    const seg = caminho.split('/').filter(Boolean).slice(1); // sem "api"
    const nome = visitado(req);
    if (seg[0] === 'stream' && seg.length === 1) return abrirStream(req, res);
    if (seg[0] === 'snapshot' && seg.length === 1) return json(res, 200, snapshotDe(nome, loja.obter(nome ?? '')?.rev ?? 0));
    if (seg[0] === 'lista' && seg.length === 1) return json(res, 200, loja.lista());
    if (seg[0] === 'health' && seg.length === 1) return json(res, 200, { ok: true });
    if (seg[0] === 'dictation' && seg.length === 1) return json(res, 200, { available: false });
    if (seg[0] === 'updates' && seg.length === 1) return json(res, 200, { version: VERSAO_HUB, state: 'off', available: false });
    if (seg[0] === 'stats') return json(res, 404, { error: 'estatísticas indisponíveis' });
    if (seg[0] === 'agents' && seg.length === 2) {
      let id: string;
      try {
        id = decodeURIComponent(seg[1]!);
      } catch {
        return json(res, 400, { error: 'id inválido' });
      }
      const agente = snapshotDe(nome, 0).agents.find((a) => a.id === id);
      if (!agente) return json(res, 404, { error: 'agente não encontrado' });
      return json(res, 200, { agent: agente, history: Array.isArray(agente.recent) ? agente.recent : [] });
    }
    return json(res, 404, { error: 'rota desconhecida' });
  }

  // ----- /baixar -----
  function paginaBaixar(req: IncomingMessage, res: ServerResponse): void {
    const hostBruto = req.headers.host ?? '';
    // O Host vem do pedido: só aceita forma de host:porta, senão cairia texto arbitrário no bloco copiável.
    const host = /^[\w.\-[\]:]{1,100}$/.test(hostBruto) ? hostBruto : 'IP-DO-HUB:4800';
    const url = `ws://${host}`;
    // No modo por pessoa o token de visita não publica: cada um usa o pessoal que recebeu do dono. Nunca imprimir
    // tokens pessoais aqui (a página é vista por qualquer visitante).
    const porPessoa = opcoes.tokensPorNome !== undefined;
    const tokenComando = porPessoa ? '<seu-token-pessoal>' : opcoes.token;
    const avisoToken = porPessoa
      ? 'Troque <code>&lt;seu-token-pessoal&gt;</code> pelo seu <b>token pessoal</b>, que o dono do hub enviou só para você, e use em <code>HABBLAUD_HUB_NOME</code> o nome ligado a ele. O token do link do navegador só serve para visitar, não publica. Não compartilhe o seu token pessoal com ninguém, nem no chat do time.'
      : 'O token acima é o segredo do time; não o publique.';
    const linux = [
      `export HABBLAUD_HUB_URL=${aspasBash(url)}`,
      `export HABBLAUD_HUB_TOKEN=${aspasBash(tokenComando)}`,
      `export HABBLAUD_HUB_NOME='seu-nome'`,
      `export HABBLAUD_HUB_NIVEL='aberto'`,
    ].join('\n');
    const ps = [
      `$env:HABBLAUD_HUB_URL = ${aspasPowerShell(url)}`,
      `$env:HABBLAUD_HUB_TOKEN = ${aspasPowerShell(tokenComando)}`,
      `$env:HABBLAUD_HUB_NOME = 'seu-nome'`,
      `$env:HABBLAUD_HUB_NIVEL = 'aberto'`,
    ].join('\n');
    html(
      res,
      200,
      PAGINA_BASE(
        'Habblaud Hub · conectar',
        `<h1>Conectar o seu Habblaud ao hub</h1>
<p>Defina as variáveis abaixo <b>antes de iniciar o Habblaud</b> (troque <code>seu-nome</code> por um nome de 3 a 20 letras, números, espaço, _ ou -).</p>
<h2>Linux / WSL</h2><pre>${escaparHtml(linux)}</pre>
<h2>PowerShell</h2><pre>${escaparHtml(ps)}</pre>
<p><b>Atenção:</b> a conexão é <b>sem TLS</b> (<code>ws://</code>): use só na rede local. ${avisoToken}</p>
<p>O seu Habblaud pessoal continua em <code>localhost:4747</code>; o hub só recebe uma cópia filtrada do que o nível escolhido permite.</p>
<p><a href="/">Voltar à lista</a></p>`,
      ),
      req,
    );
  }

  // ----- roteador -----
  function tratar(req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json(res, 405, { error: 'hub somente leitura' }, { Allow: 'GET' });
    }
    const url = new URL(req.url ?? '/', 'http://hub.local');
    const caminho = url.pathname;
    const ehApi = caminho === '/api' || caminho.startsWith('/api/');

    if (caminho === '/saude') return json(res, 200, { ok: true });
    // O navegador busca o manifest sem cookies.
    if (caminho === '/manifest.webmanifest') {
      const m = stat(join(clienteDir, 'manifest.webmanifest'));
      return m ? enviarArquivo(req, res, join(clienteDir, 'manifest.webmanifest'), m, 'no-cache') : json(res, 404, { error: 'não encontrado' });
    }
    // Nunca 401 aqui: o cliente faria location.assign('/login'), que o hub não tem.
    if (caminho === '/api/access') {
      return json(res, 200, { remote: false, local: false, permissions: false, messages: false, terminal: false, spawn: false });
    }

    // Consumido pelo servidor do Habblaud de cada pessoa (menu "Time"): Bearer em vez de cookie, só nome e nº de agentes.
    if (caminho === '/api/colegas') {
      const t = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      const ok = tokenValido(t) || (t.length > 0 && [...(opcoes.tokensPorNome?.values() ?? [])].some((p) => igualTempoConstante(t, p)));
      if (!ok) return json(res, 401, { error: 'token ausente ou inválido' });
      return json(res, 200, loja.lista().map((p) => ({ nome: p.nome, agentes: p.agentes })));
    }

    // ?token= válido vira cookie e some da URL (não fica no histórico nem em Referer).
    const tokenUrl = url.searchParams.get('token');
    if (!ehApi && tokenUrl !== null && tokenValido(tokenUrl)) {
      url.searchParams.delete('token');
      return redirecionar(res, url.pathname + url.search, [cookieToken()]);
    }
    if (!autenticado(req)) {
      if (ehApi) return json(res, 401, { error: 'token ausente ou inválido' });
      return html(res, 401, PAGINA_BASE('Acesso negado', '<h1>Acesso negado</h1><p>Abra o endereço do hub com <code>?token=...</code> (peça o token ao responsável).</p>'), req);
    }

    if (ehApi) return api(req, res, caminho);
    if (caminho === '/lista.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...SEGURANCA });
      return void res.end(LISTA_JS);
    }
    if (caminho === '/faixa.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...SEGURANCA });
      return void res.end(FAIXA_JS);
    }
    if (caminho === '/baixar') return paginaBaixar(req, res);
    if (caminho === '/') {
      const itens = loja
        .lista()
        .map(
          (p) =>
            `<li><a href="/v/${encodeURIComponent(p.nome)}">${escaparHtml(p.nome)}</a> · nível ${escaparHtml(p.nivel)} · ${p.agentes} agente(s) · ${p.trabalhando} trabalhando · ${p.esperando} esperando</li>`,
        )
        .join('');
      return html(
        res,
        200,
        PAGINA_BASE(
          'Habblaud Hub',
          `<header class="topo"><div><h1>Habblaud Hub</h1><p class="mut">O prédio do time · somente leitura · <a href="/baixar">Como conectar o seu Habblaud</a></p></div>` +
            `<p class="meu"><a id="meu-ambiente" href="http://127.0.0.1:${PORTA_PADRAO}/">Meu ambiente</a> <label class="mut">porta <input id="porta" type="number" min="1" max="65535" value="${PORTA_PADRAO}"></label></p></header>` +
            `<ul id="pessoas">${itens || '<li class="mut">Ninguém online por enquanto.</li>'}</ul>` +
            `<dialog id="visita"><div class="visita-barra"><strong id="visita-nome"></strong><span class="mut">somente leitura</span>` +
            `<a id="visita-cheia" target="_top">tela cheia</a><button id="visita-fechar" type="button" aria-label="Fechar">✕</button></div>` +
            `<iframe id="visita-frame" title="Andar do colega"></iframe></dialog><script src="/lista.js" defer></script>`,
          ESTILO_LISTA,
        ),
        req,
      );
    }
    if (caminho.startsWith('/v/')) {
      let nome: string;
      try {
        nome = decodeURIComponent(caminho.slice(3));
      } catch {
        return redirecionar(res, '/');
      }
      if (!loja.obter(nome)) return redirecionar(res, '/');
      res.setHeader('Set-Cookie', `${COOKIE_VISITA}=${encodeURIComponent(nome)}; HttpOnly; SameSite=Lax; Path=/`);
      return paginaCliente(req, res, nome);
    }

    // Estáticos do cliente.
    let rel: string;
    try {
      rel = decodeURIComponent(caminho);
    } catch {
      return json(res, 400, { error: 'caminho inválido' });
    }
    let achado: ReturnType<typeof resolverArquivo>;
    try {
      achado = resolverArquivo(rel);
    } catch {
      return json(res, 400, { error: 'caminho inválido' });
    }
    if (achado) return enviarArquivo(req, res, achado.arquivo, achado.st, rel.startsWith('/bundle/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    if (rel.startsWith('/assets/') || rel.startsWith('/bundle/')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...SEGURANCA });
      return void res.end('Não encontrado');
    }
    // Rota de página desconhecida: com visita em curso volta ao cliente; sem ela, à lista.
    const v = visitado(req);
    if (v && loja.obter(v)) return paginaCliente(req, res, v);
    return redirecionar(res, '/');
  }

  const servidor = http.createServer((req, res) => {
    try {
      tratar(req, res);
    } catch {
      // Defeito inesperado nunca derruba o hub nem vaza detalhe.
      if (!res.headersSent) json(res, 500, { error: 'erro interno' });
      else res.destroy();
    }
  });
  // Slowloris: cabeçalhos lentos e sockets em excesso são cortados cedo (o SSE e o WebSocket já estão em resposta/upgrade,
  // então `requestTimeout` não os afeta).
  servidor.headersTimeout = 10_000;
  servidor.requestTimeout = 30_000;
  servidor.maxConnections = opcoes.maxConexoes ?? 1024;
  // `headersTimeout` só conta depois do primeiro byte: um socket que conecta e fica mudo viveria para sempre. Prazo de
  // ociosidade desde a conexão até a requisição chegar (cabeçalhos completos ou upgrade); daí em diante quem cuida é o
  // keepAliveTimeout do Node, o ping do SSE e o prazo de hello do gateway.
  const prazoPrimeiroByteMs = opcoes.prazoPrimeiroByteMs ?? 5000;
  function derrubarMudo(this: Socket): void {
    this.destroy();
  }
  const desarmar = (req: IncomingMessage) => {
    req.socket.setTimeout(0);
    req.socket.removeListener('timeout', derrubarMudo);
  };
  servidor.on('connection', (s: Socket) => s.setTimeout(prazoPrimeiroByteMs, derrubarMudo));
  servidor.on('request', desarmar);
  servidor.on('upgrade', desarmar);
  gateway.anexar(servidor);

  return {
    servidor,
    gateway,
    fechar() {
      for (const c of conexoesSse) c.destroy();
      gateway.fechar();
      servidor.close();
      servidor.closeAllConnections();
    },
  };
}
