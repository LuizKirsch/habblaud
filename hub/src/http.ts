// HTTP do hub: lista de pessoas, visita somente leitura (cliente do Habblaud + SSE), página de download e estáticos.
// Só GET/HEAD: o hub nunca age sobre o Habblaud de ninguém, então qualquer outro método é recusado logo na entrada.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, readFileSync, statSync, type Stats } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import type { OfficeSnapshot } from '../../shared/types';
import { criarGateway } from './gateway';

export interface OpcoesHttp {
  token: string;
  /** Pasta do build do cliente (dist/client). */
  clienteDir: string;
  /** Intervalo do ping do SSE (padrão 15 s, igual ao Habblaud); injetável para teste. */
  pingMs?: number;
  /** Repassado ao gateway (prazo de saída da pessoa da lista). */
  prazoSaidaMs?: number;
}

const VERSAO_HUB = '0.1.0';
const COOKIE_TOKEN = 'hub_token';
const COOKIE_VISITA = 'hub_visita';
const MAX_BUFFERED = 8 * 1024 * 1024;

// O cliente do Habblaud é um bundle ES module do próprio host, sem script inline, worker nem eval: `script-src 'self'`
// basta. `style-src 'unsafe-inline'` é necessário (o index.html e a faixa têm <style>/style inline).
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; " +
  "frame-ancestors 'none'; form-action 'none'";

const SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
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

// Script da lista (servido em /lista.js porque a CSP não aceita script inline). Escreve só com textContent: nome de
// terceiro nunca vira HTML.
const LISTA_JS = `
const ul = document.getElementById('pessoas');
async function atualizar() {
  try {
    const r = await fetch('/api/lista', { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) return;
    const itens = await r.json();
    ul.replaceChildren();
    if (!itens.length) { const li = document.createElement('li'); li.className = 'mut'; li.textContent = 'Ninguém online por enquanto.'; ul.append(li); return; }
    for (const p of itens) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = '/v/' + encodeURIComponent(p.nome);
      a.textContent = p.nome;
      li.append(a, ' · nível ' + p.nivel + ' · ' + p.agentes + ' agente(s) · ' + p.trabalhando + ' trabalhando · ' + p.esperando + ' esperando');
      ul.append(li);
    }
  } catch { /* próxima volta tenta de novo */ }
}
setInterval(atualizar, 3000);
`;

type Gateway = ReturnType<typeof criarGateway>;

export function criarServidorHub(opcoes: OpcoesHttp): { servidor: http.Server; gateway: Gateway; fechar(): void } {
  const gateway = criarGateway({ token: opcoes.token, prazoSaidaMs: opcoes.prazoSaidaMs });
  const loja = gateway.loja;
  const clienteDir = resolve(opcoes.clienteDir);
  const pingMs = opcoes.pingMs ?? 15_000;
  const inicioHub = Date.now();
  const conexoesSse = new Set<ServerResponse>();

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
  const visitado = (req: IncomingMessage) => lerCookies(req)[COOKIE_VISITA];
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
    return st ? { arquivo, st } : undefined;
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
      `<div id="hub-faixa">HUB · visita a ${escaparHtml(nome)} · somente leitura · <a href="/">voltar à lista</a></div>`;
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
    res.on('close', () => {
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
    const linux = [
      `export HABBLAUD_HUB_URL=${aspasBash(url)}`,
      `export HABBLAUD_HUB_TOKEN=${aspasBash(opcoes.token)}`,
      `export HABBLAUD_HUB_NOME='seu-nome'`,
      `export HABBLAUD_HUB_NIVEL='aberto'`,
    ].join('\n');
    const ps = [
      `$env:HABBLAUD_HUB_URL = ${aspasPowerShell(url)}`,
      `$env:HABBLAUD_HUB_TOKEN = ${aspasPowerShell(opcoes.token)}`,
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
<p><b>Atenção:</b> a conexão é <b>sem TLS</b> (<code>ws://</code>): use só na rede local. O token acima é o segredo do time; não o publique.</p>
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
          `<h1>Habblaud Hub</h1><p class="mut">Somente leitura. <a href="/baixar">Como conectar o seu Habblaud</a></p><ul id="pessoas">${itens || '<li class="mut">Ninguém online por enquanto.</li>'}</ul><script src="/lista.js" defer></script>`,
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
