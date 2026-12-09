// Testes do HTTP do hub: gateway real + `ws` em porta efêmera; o cliente do Habblaud é um index.html temporário.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { PROTOCOLO_VERSAO } from '@habblaud/protocol/hub/protocol';
import { criarServidorHub, escaparHtml } from './http';

const TOKEN = 'token-de-teste-bem-longo';
const COOKIE = `hub_token=${TOKEN}`;
const agente = {
  id: 'ana:1', kind: 'main', roomId: 'sala-1', name: 'a', look: 'f', role: 'r', sessionId: 'sessao-1', account: 'conta-1',
  status: 'working', recent: [{ id: 'a1', kind: 'think', icon: 'i', text: 'x', at: 1 }], tasks: [], startedAt: 0, lastEventAt: 0, statusSince: 0, seed: 1,
  stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
};
const snap = (rev: number, agentes: unknown[] = [agente]) => ({
  rev,
  serverTime: 0,
  rooms: [{ id: 'sala-1', name: 'p', path: 'p', seed: 1, slot: 0, createdAt: 0 }],
  agents: agentes,
  accounts: [],
  meta: { demo: false, sources: [], startedAt: 5, version: '1.2.3', build: 'main-OUTRO', terminal: true },
});

let dir: string;
let hub: ReturnType<typeof criarServidorHub>;
let base: string;
let porta: number;
let ws: WebSocket;

function raw(path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((ok, erro) => {
    const req = http.request({ host: '127.0.0.1', port: porta, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => ok({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', erro);
    req.end();
  });
}

/** Abre o SSE e junta o que chegar até `ate` bytes/condição. */
function sse(headers: Record<string, string>): { ler(cond: (t: string) => boolean): Promise<string>; fechar(): void; status: Promise<number> } {
  let texto = '';
  const esperas: Array<() => void> = [];
  let req!: http.ClientRequest;
  const status = new Promise<number>((ok) => {
    req = http.get({ host: '127.0.0.1', port: porta, path: '/api/stream', headers }, (res) => {
      ok(res.statusCode!);
      res.setEncoding('utf8');
      res.on('data', (d) => {
        texto += d;
        esperas.splice(0).forEach((f) => f());
      });
    });
  });
  return {
    status,
    async ler(cond) {
      const limite = Date.now() + 3000;
      while (!cond(texto)) {
        if (Date.now() > limite) throw new Error('timeout SSE: ' + texto);
        await new Promise<void>((r) => {
          esperas.push(r);
          setTimeout(r, 100);
        });
      }
      return texto;
    },
    fechar: () => req.destroy(),
  };
}

const enviarWs = (msg: object) => ws.send(JSON.stringify(msg));
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hub-http-'));
  mkdirSync(join(dir, 'bundle'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head></head><body class="x"><div id="ui"></div></body></html>');
  writeFileSync(join(dir, 'bundle', 'main-abc.js'), 'console.log(1)');
  writeFileSync(join(dir, 'assets', 'a.txt'), 'ok');
  writeFileSync(join(dirname2(dir), 'hub-http-segredo.txt'), 'segredo');
  hub = criarServidorHub({ token: TOKEN, clienteDir: dir, pingMs: 200 });
  await new Promise<void>((r) => hub.servidor.listen(0, '127.0.0.1', r));
  porta = (hub.servidor.address() as AddressInfo).port;
  base = `http://127.0.0.1:${porta}`;

  ws = new WebSocket(`ws://127.0.0.1:${porta}/coletar`);
  await new Promise((r) => ws.on('open', r));
  enviarWs({ t: 'hello', v: PROTOCOLO_VERSAO, token: TOKEN, nome: 'Ana Silva', nivel: 'aberto', versao: '1' });
  await esperar(100);
  enviarWs({ t: 'snapshot', rev: 1, snapshot: snap(1) });
  await esperar(150);
});

afterAll(() => {
  ws.terminate();
  hub.fechar();
  rmSync(dir, { recursive: true, force: true });
  rmSync(join(dirname2(dir), 'hub-http-segredo.txt'), { force: true });
});

function dirname2(p: string): string {
  return p.slice(0, p.lastIndexOf('/'));
}

describe('autenticação', () => {
  it('sem token: 401 em página (HTML) e em /api (JSON)', async () => {
    const p = await fetch(`${base}/`);
    expect(p.status).toBe(401);
    expect(p.headers.get('content-type')).toContain('text/html');
    const a = await fetch(`${base}/api/snapshot`);
    expect(a.status).toBe(401);
    expect(await a.json()).toHaveProperty('error');
  });

  it('token errado na URL e cookie errado: 401', async () => {
    expect((await fetch(`${base}/?token=errado`, { redirect: 'manual' })).status).toBe(401);
    expect((await fetch(`${base}/`, { headers: { cookie: 'hub_token=errado' } })).status).toBe(401);
  });

  it('?token= válido vira cookie HttpOnly e redireciona sem o token', async () => {
    const r = await fetch(`${base}/v/Ana%20Silva?token=${TOKEN}&a=1`, { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/v/Ana%20Silva?a=1');
    const c = r.headers.get('set-cookie')!;
    expect(c).toContain(`hub_token=${TOKEN}`);
    expect(c).toContain('HttpOnly');
    expect(c).toContain('SameSite=Lax');
  });

  it('cookie válido abre a lista; /saude e manifest sem token; /api/access nunca 401', async () => {
    const r = await fetch(`${base}/`, { headers: { cookie: COOKIE } });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(await (await fetch(`${base}/saude`)).json()).toEqual({ ok: true });
    expect([200, 404]).toContain((await fetch(`${base}/manifest.webmanifest`)).status);
    const ac = await fetch(`${base}/api/access`);
    expect(ac.status).toBe(200);
    expect(await ac.json()).toEqual({ remote: false, local: false, permissions: false, messages: false, terminal: false, spawn: false });
  });
});

describe('métodos', () => {
  it('não-GET: 405 JSON com Allow: GET, mesmo em /api e sem token', async () => {
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const r = await raw('/api/messages', {}, m);
      expect(r.status).toBe(405);
      expect(r.headers.allow).toBe('GET');
      expect(JSON.parse(r.body)).toHaveProperty('error');
    }
  });

  it('/api desconhecida: JSON 404, nunca HTML nem 401', async () => {
    const r = await fetch(`${base}/api/pty/1/stream`, { headers: { cookie: COOKIE } });
    expect(r.status).toBe(404);
    expect(r.headers.get('content-type')).toContain('application/json');
  });
});

describe('lista e visita', () => {
  it('lista mostra a pessoa com link codificado', async () => {
    const t = await (await fetch(`${base}/`, { headers: { cookie: COOKIE } })).text();
    expect(t).toContain('href="/v/Ana%20Silva"');
    expect(t).toContain('Ana Silva');
    const j = (await (await fetch(`${base}/api/lista`, { headers: { cookie: COOKIE } })).json()) as any[];
    expect(j[0]).toMatchObject({ nome: 'Ana Silva', nivel: 'aberto', agentes: 1 });
  });

  it('escapa HTML de nome de terceiro', () => {
    expect(escaparHtml('Ana & <b>x</b> "\'')).toBe('Ana &amp; &lt;b&gt;x&lt;/b&gt; &quot;&#39;');
  });

  it('/v/<pessoa>: cookie hub_visita e index com faixa; inexistente redireciona', async () => {
    const r = await fetch(`${base}/v/Ana%20Silva`, { headers: { cookie: COOKIE } });
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toMatch(/hub_visita=Ana%20Silva; HttpOnly; SameSite=Lax; Path=\//);
    const t = await r.text();
    expect(t).toContain('HUB · visita a Ana Silva · somente leitura');
    expect(t).toContain('<div id="ui">');
    expect(Number(r.headers.get('content-length'))).toBe(Buffer.byteLength(t));
    const n = await fetch(`${base}/v/%3Cscript%3E`, { headers: { cookie: COOKIE }, redirect: 'manual' });
    expect(n.status).toBe(302);
    expect(n.headers.get('location')).toBe('/');
  });
});

describe('SSE e snapshot', () => {
  it('formato exato, sem meta.build, rev monotônico, ping e snapshot vazio quando a pessoa sai', async () => {
    const s = sse({ cookie: `${COOKIE}; hub_visita=Ana%20Silva` });
    expect(await s.status).toBe(200);
    const t = await s.ler((x) => x.includes('event: feed'));
    expect(t.startsWith('retry: 2000\n\nevent: snapshot\ndata: {')).toBe(true);
    expect(t).toContain('\n\nevent: feed\ndata: []\n\n');
    const primeiro = JSON.parse(t.split('event: snapshot\ndata: ')[1]!.split('\n')[0]!);
    expect(primeiro.agents).toHaveLength(1);
    expect(primeiro.meta.build).toBeUndefined();
    expect(primeiro.meta.terminal).toBeUndefined();
    expect(primeiro.meta.startedAt).toBe(5);

    await s.ler((x) => x.includes(': ping\n\n'));

    await esperar(1100); // respeita o intervalo mínimo do gateway
    enviarWs({ t: 'snapshot', rev: 2, snapshot: snap(2, []) });
    const t2 = await s.ler((x) => x.split('event: snapshot').length === 3);
    const segundo = JSON.parse(t2.split('event: snapshot\ndata: ')[2]!.split('\n')[0]!);
    expect(segundo.rev).toBeGreaterThan(primeiro.rev);

    enviarWs({ t: 'nivel', nivel: 'fechado' });
    const t3 = await s.ler((x) => x.split('event: snapshot').length === 4);
    const vazio = JSON.parse(t3.split('event: snapshot\ndata: ')[3]!.split('\n')[0]!);
    expect(vazio).toMatchObject({ rooms: [], agents: [], accounts: [] });
    expect(vazio.rev).toBeGreaterThan(segundo.rev);
    s.fechar();

    // volta ao estado original para os testes seguintes
    enviarWs({ t: 'nivel', nivel: 'aberto' });
    await esperar(1100);
    enviarWs({ t: 'snapshot', rev: 3, snapshot: snap(3) });
    await esperar(150);
  });

  it('/api/snapshot e /api/agents/:id', async () => {
    const h = { cookie: `${COOKIE}; hub_visita=Ana%20Silva` };
    const s = (await (await fetch(`${base}/api/snapshot`, { headers: h })).json()) as { agents: unknown[] };
    expect(s.agents).toHaveLength(1);
    const a = await fetch(`${base}/api/agents/${encodeURIComponent('ana:1')}`, { headers: h });
    expect(a.status).toBe(200);
    expect(await a.json()).toMatchObject({ agent: { id: 'ana:1' }, history: [{ text: 'x' }] });
    const n = await fetch(`${base}/api/agents/nao-existe`, { headers: h });
    expect(n.status).toBe(404);
    expect(await n.json()).toEqual({ error: 'agente não encontrado' });
  });
});

describe('estáticos', () => {
  const h = { cookie: COOKIE };
  it('cache imutável em /bundle e no-cache nos demais; 404 em inexistentes', async () => {
    const b = await fetch(`${base}/bundle/main-abc.js`, { headers: h });
    expect(b.headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${base}/assets/a.txt`, { headers: h })).headers.get('cache-control')).toBe('no-cache');
    expect((await fetch(`${base}/assets/nada.png`, { headers: h })).status).toBe(404);
    expect((await fetch(`${base}/bundle/nada.js`, { headers: h })).status).toBe(404);
  });

  it('sem path traversal (.., %2e%2e, barra invertida, byte nulo)', async () => {
    for (const p of ['/assets/../../hub-http-segredo.txt', '/%2e%2e/hub-http-segredo.txt', '/assets/%2e%2e/%2e%2e/hub-http-segredo.txt', '/..%5chub-http-segredo.txt', '/assets/a.txt%00.png', '/%2e%2e%2fhub-http-segredo.txt']) {
      const r = await raw(p, h);
      expect(r.body).not.toContain('segredo');
      expect([302, 400, 404]).toContain(r.status);
    }
  });

  it('rota de página desconhecida sem visita volta à lista', async () => {
    const r = await fetch(`${base}/qualquer`, { headers: h, redirect: 'manual' });
    expect(r.status).toBe(302);
  });
});

describe('/baixar', () => {
  it('exige token e traz as variáveis preenchidas', async () => {
    expect((await fetch(`${base}/baixar`)).status).toBe(401);
    const t = await (await fetch(`${base}/baixar`, { headers: { cookie: COOKIE } })).text();
    expect(t).toContain(`HABBLAUD_HUB_URL=&#39;ws://127.0.0.1:${porta}&#39;`);
    expect(t).toContain('HABBLAUD_HUB_NIVEL');
    expect(t).toContain('sem TLS');
    expect(t).toContain('localhost:4747');
  });
});

describe('/baixar no modo por pessoa (HUB_TOKENS)', () => {
  it('manda usar o token pessoal com marcador e nunca imprime tokens', async () => {
    const pessoal = 'token-pessoal-da-ana-1234';
    const hub2 = criarServidorHub({ token: TOKEN, clienteDir: dir, tokensPorNome: new Map([['Ana', pessoal]]) });
    await new Promise<void>((r) => hub2.servidor.listen(0, '127.0.0.1', r));
    const p2 = (hub2.servidor.address() as AddressInfo).port;
    try {
      const t = await (await fetch(`http://127.0.0.1:${p2}/baixar`, { headers: { cookie: COOKIE } })).text();
      expect(t).toContain('HABBLAUD_HUB_TOKEN=&#39;&lt;seu-token-pessoal&gt;&#39;');
      expect(t).toContain('$env:HABBLAUD_HUB_TOKEN = &#39;&lt;seu-token-pessoal&gt;&#39;');
      expect(t).toContain('token pessoal');
      expect(t).not.toContain('segredo do time');
      expect(t).not.toContain(TOKEN);
      expect(t).not.toContain(pessoal);
    } finally {
      hub2.fechar();
    }
  });

  it('sem o mapa mantém o texto atual (token do time no comando)', async () => {
    const t = await (await fetch(`${base}/baixar`, { headers: { cookie: COOKIE } })).text();
    expect(t).toContain(`HABBLAUD_HUB_TOKEN=&#39;${TOKEN}&#39;`);
    expect(t).toContain('segredo do time');
    expect(t).not.toContain('seu-token-pessoal');
  });
});

describe('sockets mudos (slowloris)', () => {
  it('mudos acima do teto antigo (256) são derrubados no prazo e o hub volta a atender coletor e visita', async () => {
    // Teto global baixo de propósito: prova que o prazo do primeiro byte libera as vagas, não o teto.
    const hub2 = criarServidorHub({ token: TOKEN, clienteDir: dir, maxConexoes: 64, prazoPrimeiroByteMs: 300 });
    await new Promise<void>((r) => hub2.servidor.listen(0, '127.0.0.1', r));
    const p2 = (hub2.servidor.address() as AddressInfo).port;
    const mudos: net.Socket[] = [];
    try {
      const fechados = await Promise.all(
        Array.from({ length: 300 }, () => {
          const s = net.connect(p2, '127.0.0.1');
          s.on('error', () => {});
          mudos.push(s);
          return new Promise<number>((ok) => s.on('close', () => ok(Date.now())));
        }),
      );
      expect(fechados).toHaveLength(300);
      expect(mudos.every((s) => s.destroyed)).toBe(true);

      const saude = await fetch(`http://127.0.0.1:${p2}/saude`);
      expect(saude.status).toBe(200);
      const coletor = new WebSocket(`ws://127.0.0.1:${p2}/coletar`);
      const msg = new Promise<string>((ok) => coletor.once('message', (d) => ok(d.toString())));
      await new Promise((r) => coletor.once('open', r));
      coletor.send(JSON.stringify({ t: 'hello', v: PROTOCOLO_VERSAO, token: TOKEN, nome: 'Bia', nivel: 'aberto', versao: '1' }));
      expect(JSON.parse(await msg).t).toBe('welcome');
      // Depois do upgrade o prazo do primeiro byte não vale mais: o coletor ocioso continua conectado.
      await esperar(500);
      expect(coletor.readyState).toBe(WebSocket.OPEN);
      coletor.terminate();
    } finally {
      mudos.forEach((s) => s.destroy());
      hub2.fechar();
    }
  });

  it('SSE ocioso além do prazo do primeiro byte continua aberto (o prazo é só até a requisição)', async () => {
    const hub2 = criarServidorHub({ token: TOKEN, clienteDir: dir, prazoPrimeiroByteMs: 200, pingMs: 60_000 });
    await new Promise<void>((r) => hub2.servidor.listen(0, '127.0.0.1', r));
    const p2 = (hub2.servidor.address() as AddressInfo).port;
    try {
      let fechou = false;
      const req = await new Promise<http.ClientRequest>((ok) => {
        const r = http.get({ host: '127.0.0.1', port: p2, path: '/api/stream', headers: { cookie: COOKIE }, agent: false }, (res) => {
          res.resume();
          res.on('close', () => (fechou = true));
          ok(r);
        });
      });
      await esperar(500);
      expect(fechou).toBe(false);
      req.destroy();
    } finally {
      hub2.fechar();
    }
  });
});

describe('Meu ambiente', () => {
  const h = { cookie: COOKIE };
  it('lista e faixa trazem o link e scripts da mesma origem (sem inline)', async () => {
    const lista = await (await fetch(`${base}/`, { headers: h })).text();
    expect(lista).toContain('id="meu-ambiente" href="http://127.0.0.1:4747/"');
    expect(lista).toContain('id="porta"');
    const v = await (await fetch(`${base}/v/Ana%20Silva`, { headers: h })).text();
    expect(v).toContain('id="hub-meu" href="http://127.0.0.1:4747/"');
    expect(v).toContain('<script src="/faixa.js" defer></script>');
    const js = await fetch(`${base}/faixa.js`, { headers: h });
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('javascript');
    const t = await js.text();
    expect(t).toContain('localStorage');
    expect(t).toContain('65535');
    expect((await fetch(`${base}/faixa.js`)).status).toBe(401);
    expect(await (await fetch(`${base}/lista.js`, { headers: h })).text()).toContain('65535');
  });
});

describe('estáticos e links simbólicos', () => {
  it('link para fora do clienteDir não é servido; link interno continua', async () => {
    symlinkSync(join(dirname2(dir), 'hub-http-segredo.txt'), join(dir, 'assets', 'fora.txt'));
    symlinkSync(join(dir, 'assets', 'a.txt'), join(dir, 'assets', 'dentro.txt'));
    const h = { cookie: COOKIE };
    const fora = await raw('/assets/fora.txt', h);
    expect(fora.body).not.toContain('segredo');
    expect(fora.status).toBe(404);
    expect(await (await fetch(`${base}/assets/dentro.txt`, { headers: h })).text()).toBe('ok');
  });
});

describe('pessoa por parâmetro e limites de SSE', () => {
  it('?p= vence o cookie em /api/snapshot', async () => {
    const r = await fetch(`${base}/api/snapshot?p=Ana%20Silva`, { headers: { cookie: `${COOKIE}; hub_visita=Outra` } });
    expect(((await r.json()) as { agents: unknown[] }).agents).toHaveLength(1);
    const c = await fetch(`${base}/api/snapshot`, { headers: { cookie: `${COOKIE}; hub_visita=Outra` } });
    expect(((await c.json()) as { agents: unknown[] }).agents).toHaveLength(0);
  });

  it('SSE acima do teto por IP recebe 503 e a vaga volta ao fechar', async () => {
    const hub2 = criarServidorHub({ token: TOKEN, clienteDir: dir, maxSsePorIp: 2, maxSse: 10 });
    await new Promise<void>((r) => hub2.servidor.listen(0, '127.0.0.1', r));
    const p2 = (hub2.servidor.address() as AddressInfo).port;
    const abrir = () =>
      new Promise<{ status: number; req: http.ClientRequest }>((ok) => {
        const req = http.get({ host: '127.0.0.1', port: p2, path: '/api/stream', headers: { cookie: COOKIE }, agent: false }, (res) => {
          ok({ status: res.statusCode!, req });
          res.resume();
        });
      });
    try {
      const a = await abrir();
      const b = await abrir();
      const c = await abrir();
      expect([a.status, b.status, c.status]).toEqual([200, 200, 503]);
      a.req.destroy();
      await esperar(150);
      const d = await abrir();
      expect(d.status).toBe(200);
      b.req.destroy();
      d.req.destroy();
    } finally {
      hub2.fechar();
    }
  });
});

describe('/api/colegas', () => {
  const PESSOAL = 'token-pessoal-da-ana-bem-longo';
  const get = (auth?: string) => fetch(`${base}/api/colegas`, { headers: auth ? { authorization: auth } : {} });

  it('401 sem token, com token errado e só com cookie', async () => {
    for (const r of [await get(), await get('Bearer errado'), await fetch(`${base}/api/colegas`, { headers: { cookie: COOKIE } })]) {
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ error: 'token ausente ou inválido' });
    }
  });

  it('200 com token do time: formato exato, cabeçalhos de segurança e sem CORS', async () => {
    const r = await get(`Bearer ${TOKEN}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect([...r.headers.keys()].some((k) => k.startsWith('access-control-'))).toBe(false);
    expect(await r.json()).toEqual([{ nome: 'Ana Silva', agentes: 1 }]);
  });

  it('modo por pessoa: token pessoal vale, errado não', async () => {
    const hub2 = criarServidorHub({ token: TOKEN, clienteDir: dir, tokensPorNome: new Map([['Ana Silva', PESSOAL]]) });
    await new Promise<void>((r) => hub2.servidor.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(hub2.servidor.address() as AddressInfo).port}/api/colegas`;
    try {
      expect((await fetch(url, { headers: { authorization: `Bearer ${PESSOAL}` } })).status).toBe(200);
      expect((await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
      expect((await fetch(url, { headers: { authorization: 'Bearer outro' } })).status).toBe(401);
    } finally {
      hub2.fechar();
    }
  });

  it('pessoa fechada não aparece; rotas antigas intactas', async () => {
    enviarWs({ t: 'nivel', nivel: 'fechado' });
    await esperar(150);
    expect(await (await get(`Bearer ${TOKEN}`)).json()).toEqual([]);
    enviarWs({ t: 'nivel', nivel: 'aberto' });
    await esperar(1100);
    enviarWs({ t: 'snapshot', rev: 9, snapshot: snap(9) });
    await esperar(150);
    const l = await fetch(`${base}/api/lista`, { headers: { cookie: COOKIE } });
    expect(l.status).toBe(200);
    expect(((await l.json()) as unknown[])[0]).toMatchObject({ nome: 'Ana Silva', nivel: 'aberto', agentes: 1 });
    expect((await fetch(`${base}/api/lista`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(401);
  });
});
