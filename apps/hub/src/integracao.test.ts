// Integração ponta a ponta do MVP: HubUplink REAL (WebSocket global do Node) -> hub REAL (http + gateway + loja) ->
// navegador (HTTP/SSE). Nenhum socket falso: só a fonte do snapshot e o clienteDir são de mentira.
// Relógios reais com esperas por condição (polling com teto), nunca sleeps fixos como prova.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HubUplink } from '../../server/hub/uplink';
import { parseHubConfig } from '../../server/hub/config';
import type { Nivel } from '@habblaud/protocol/hub/protocol';
import type { OfficeSnapshot } from '@habblaud/protocol/types';
import { criarServidorHub } from './http';

const TOKEN = 'token-do-time-bem-longo-123';
const PROIBIDAS = [
  '/home/fulano',
  'fulano',
  'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  'ghp_',
  'fulano@example.com',
  '@example.com',
  '11111111-2222-3333-4444-555555555555', // sessionId
  '.claude-conta2',
  'conta2',
  'main-ABC123', // meta.build
  'ptys',
  'pty-secreto',
  'Bearer',
];

/** Escritório realista e "recheado" de dados sensíveis. `tag` troca o projeto (para distinguir pessoas). */
function escritorio(rev: number, tag = 'erp-secreto'): OfficeSnapshot {
  const raiz = `/home/fulano/projetos/${tag}`;
  const atividade = {
    id: 'a1',
    kind: 'bash',
    icon: '💻',
    text: `Editando ${raiz}/src/a.ts`,
    detail: `curl -H "Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz0123456789" https://x; cat ${raiz}/segredos.txt`,
    tool: 'Bash',
    at: 1700000000000,
  };
  const stats = { toolCalls: 3, tokensIn: 10, tokensOut: 20, subagents: 1 };
  const base = {
    provider: 'claude',
    look: 'f',
    sessionId: '11111111-2222-3333-4444-555555555555',
    account: '.claude-conta2',
    permissionMode: 'default',
    startedAt: 1700000000000,
    lastEventAt: 1700000001000,
    statusSince: 1700000001000,
    stats,
    seed: 42,
    roomId: raiz,
  };
  return {
    rev,
    serverTime: 1700000002000,
    rooms: [{ id: raiz, name: tag, path: raiz, slot: 0, seed: 7, createdAt: 1700000000000 }],
    agents: [
      {
        ...base,
        id: `.claude-conta2:${rev}1`,
        kind: 'main',
        name: 'Marina',
        role: 'Agente principal',
        title: `Corrigir bug do fulano@example.com em ${raiz}`,
        status: 'waiting',
        waitingFor: `aprovar uma permissão em ${raiz}`,
        activity: atividade,
        recent: [atividade],
        tasks: [{ id: 't1', content: 'ligar para fulano@example.com', status: 'pending' }],
        shells: [{ id: 's1', command: 'echo ghp_abcdefghijklmnopqrstuvwxyz0123456789' }],
        model: 'claude-x',
        gitBranch: 'feat/x',
      },
      {
        ...base,
        id: '11111111-2222-3333-4444-555555555555:sub1',
        kind: 'sub',
        parentId: `.claude-conta2:${rev}1`,
        name: 'Bruno',
        role: 'Explore',
        status: 'working',
        recent: [],
        tasks: [],
      },
    ],
    ptys: [{ id: 'pty-secreto', agentId: 'x', cwd: raiz }],
    accounts: [
      {
        id: '.claude-conta2',
        short: 'C2',
        name: 'Conta fulano',
        email: 'fulano@example.com',
        organization: 'Fulano SA',
        color: '#fff',
        configDir: '/home/fulano/.claude-conta2',
        sessions: 1,
        usageStatus: 'disabled',
      },
    ],
    meta: { demo: false, sources: [], startedAt: 1700000000000, version: '1.2.3', build: 'main-ABC123', terminal: true },
  } as unknown as OfficeSnapshot;
}

/** Fonte controlável: faz o papel do `Hub` de apps/server/http/sse.ts (current + subscribe). */
class Fonte {
  atual: OfficeSnapshot;
  private ouvintes = new Set<(s: OfficeSnapshot) => void>();
  lancou = false;
  constructor(inicial: OfficeSnapshot) {
    this.atual = inicial;
  }
  current = () => this.atual;
  subscribe = (cb: (s: OfficeSnapshot) => void) => {
    this.ouvintes.add(cb);
    return () => this.ouvintes.delete(cb);
  };
  definir(s: OfficeSnapshot) {
    this.atual = s;
    try {
      this.ouvintes.forEach((f) => f(s));
    } catch {
      this.lancou = true;
    }
  }
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function ate<T>(cond: () => T | Promise<T>, ms = 8000, rotulo = 'condição'): Promise<NonNullable<T>> {
  const limite = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v as NonNullable<T>;
    if (Date.now() > limite) throw new Error(`timeout esperando ${rotulo}`);
    await esperar(50);
  }
}

let dir: string;
let hub: ReturnType<typeof criarServidorHub>;
let porta: number;
const uplinks: HubUplink[] = [];
const streams: Array<{ fechar(): void }> = [];

const cookie = (visita?: string) => `hub_token=${TOKEN}` + (visita ? `; hub_visita=${encodeURIComponent(visita)}` : '');

function req(path: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Promise<{ status: number; body: string }>((ok, erro) => {
    const r = http.request({ host: '127.0.0.1', port: porta, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => ok({ status: res.statusCode!, body }));
    });
    r.on('error', erro);
    r.end();
  });
}
const lista = async () => JSON.parse((await req('/api/lista', { cookie: cookie() })).body) as Array<{ nome: string; nivel: Nivel; agentes: number }>;
const snapshotDe = async (nome: string) => JSON.parse((await req('/api/snapshot', { cookie: cookie(nome) })).body) as OfficeSnapshot;

function sse(visita: string) {
  let texto = '';
  const r = http.get({ host: '127.0.0.1', port: porta, path: '/api/stream', headers: { cookie: cookie(visita) } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (d) => (texto += d));
  });
  r.on('error', () => {});
  const s = { texto: () => texto, fechar: () => r.destroy() };
  streams.push(s);
  return s;
}
/** Eventos `snapshot` do corpo SSE já parseados. */
const snapshotsSse = (texto: string) =>
  [...texto.matchAll(/event: snapshot\ndata: (.*)\n\n/g)].map((m) => JSON.parse(m[1]!) as OfficeSnapshot);

function iniciarHub(p = 0) {
  const h = criarServidorHub({ token: TOKEN, clienteDir: dir, pingMs: 5000 });
  return new Promise<typeof h>((ok, erro) => {
    h.servidor.once('error', erro);
    h.servidor.listen(p, '127.0.0.1', () => ok(h));
  });
}

function conectar(nome: string, nivel: Nivel, fonte: Fonte, opcoes: { token?: string } = {}) {
  const config = parseHubConfig({
    HABBLAUD_HUB_URL: `ws://127.0.0.1:${porta}`, // sem /coletar de propósito: a normalização é parte do teste
    HABBLAUD_HUB_TOKEN: opcoes.token ?? TOKEN,
    HABBLAUD_HUB_NOME: nome,
    HABBLAUD_HUB_NIVEL: nivel,
  } as NodeJS.ProcessEnv);
  expect(config, 'parseHubConfig deve aceitar a URL sem /coletar').toBeDefined();
  expect(config!.url).toBe(`ws://127.0.0.1:${porta}/coletar`);
  const u = new HubUplink({ config: config!, version: '1.2.3', current: fonte.current, subscribe: fonte.subscribe });
  uplinks.push(u);
  u.start();
  return u;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hub-integracao-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head></head><body><div id="ui"></div></body></html>');
  hub = await iniciarHub();
  porta = (hub.servidor.address() as AddressInfo).port;
});

afterEach(() => {
  streams.splice(0).forEach((s) => s.fechar());
  uplinks.splice(0).forEach((u) => u.stop());
  hub.fechar();
  rmSync(dir, { recursive: true, force: true });
});

describe('integração uplink -> hub -> visitante', () => {
  it('critério 4: o colega aparece na lista e o SSE entrega o escritório FILTRADO, sem vazar nada', async () => {
    const fonte = new Fonte(escritorio(1));
    conectar('ana', 'aberto', fonte);
    const l = await ate(async () => (await lista()).find((p) => p.nome === 'ana'), 8000, 'ana na lista');
    expect(l.nivel).toBe('aberto');
    expect(l.agentes).toBe(1); // a lista conta só agentes principais (o subagente não entra)

    const s = sse('ana');
    await ate(() => s.texto().includes('event: feed'), 3000, 'frame feed');
    const corpo = s.texto();
    // formato exato dos frames
    expect(corpo.startsWith('retry: 2000\n\nevent: snapshot\ndata: ')).toBe(true);
    expect(corpo).toMatch(/\n\nevent: feed\ndata: \[\]\n\n$/);
    for (const proibida of PROIBIDAS) expect(corpo, `vazou "${proibida}"`).not.toContain(proibida);

    const [snap] = snapshotsSse(corpo);
    expect(snap).toBeDefined();
    expect('build' in snap!.meta).toBe(false);
    expect(snap!.ptys).toBeUndefined();
    expect(snap!.agents.length).toBe(2);
    const salas = new Set(snap!.rooms.map((r) => r.id));
    for (const a of snap!.agents) expect(salas.has(a.roomId)).toBe(true);
    // o caminho do diretório pessoal virou "~" e o segredo foi mascarado, mas o conteúdo útil ficou (nível aberto)
    expect(JSON.stringify(snap)).toContain('~');
    expect(JSON.stringify(snap)).toContain('***');
  });

  it('critério 4 em todos os níveis: nenhuma string sensível aparece', async () => {
    for (const nivel of ['discreto', 'status', 'aberto'] as const) {
      const nome = `pessoa-${nivel}`;
      conectar(nome, nivel, new Fonte(escritorio(1)));
      await ate(async () => (await lista()).find((p) => p.nome === nome), 8000, nome);
      const s = sse(nome);
      await ate(() => s.texto().includes('event: feed'), 3000);
      for (const proibida of PROIBIDAS) expect(s.texto(), `${nivel} vazou "${proibida}"`).not.toContain(proibida);
    }
  });

  it('os três níveis ponta a ponta e `fechado` some da lista', async () => {
    const fonte = new Fonte(escritorio(1));
    const u = conectar('ana', 'discreto', fonte);
    await ate(async () => (await lista()).find((p) => p.nome === 'ana'), 8000, 'ana');

    // discreto: sala anônima, nada de texto de atividade nem motivo de espera
    let s = await snapshotDe('ana');
    expect(s.rooms[0]!.name).toBe('Sala 1');
    expect(JSON.stringify(s)).not.toContain('erp-secreto');
    expect(s.agents[0]!.activity).toBeUndefined();
    expect(s.agents[0]!.recent ?? []).toEqual([]);
    expect(s.agents[0]!.waitingFor).toBeUndefined();

    // status: nome do projeto e motivo da espera, sem atividade
    u.setNivel('status');
    s = await ate(async () => {
      const x = await snapshotDe('ana');
      return x.rooms[0]?.name === 'erp-secreto' ? x : undefined;
    }, 8000, 'nível status');
    expect(s.agents[0]!.waitingFor).toBeTruthy();
    expect(s.agents[0]!.activity).toBeUndefined();
    expect((await lista())[0]!.nivel).toBe('status');

    // aberto: atividade e tarefas
    u.setNivel('aberto');
    s = await ate(async () => {
      const x = await snapshotDe('ana');
      return x.agents[0]?.activity ? x : undefined;
    }, 8000, 'nível aberto');
    expect(s.agents[0]!.activity!.text).toContain('~');
    expect(s.agents[0]!.recent.length).toBe(1);
    expect(JSON.stringify(s)).not.toContain('fulano');

    // fechado: a pessoa some da lista e o visitante recebe escritório vazio
    u.setNivel('fechado');
    await ate(async () => (await lista()).length === 0, 5000, 'lista vazia');
    s = await snapshotDe('ana');
    expect(s.rooms).toEqual([]);
    expect(s.agents).toEqual([]);
  });

  it('atualização ao vivo: rev novo chega, rev do SSE é monotônico e o intervalo mínimo de 1 s vale', async () => {
    const fonte = new Fonte(escritorio(1));
    const chegadas: Array<{ rev: number; em: number }> = [];
    hub.gateway.loja.on('pessoa:atualizada', (p) => chegadas.push({ rev: p.rev, em: Date.now() }));
    conectar('ana', 'aberto', fonte);
    await ate(() => chegadas.length >= 1, 8000, 'primeiro snapshot');

    const s = sse('ana');
    await ate(() => snapshotsSse(s.texto()).length >= 1, 3000);

    // rajada: o 2 é engolido pelo 3 (só o mais recente vai), e o envio espera 1 s desde o anterior
    fonte.definir(escritorio(2));
    fonte.definir(escritorio(3, 'outro-projeto'));
    await ate(() => chegadas.length >= 2, 5000, 'rev 3 no hub');
    expect(chegadas.map((c) => c.rev)).toEqual([1, 3]);
    expect(chegadas[1]!.em - chegadas[0]!.em).toBeGreaterThanOrEqual(990);

    await ate(() => snapshotsSse(s.texto()).some((x) => x.rooms[0]?.name === 'outro-projeto'), 3000, 'mudança no SSE');
    const revs = snapshotsSse(s.texto()).map((x) => x.rev);
    expect(revs.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < revs.length; i++) expect(revs[i]!).toBeGreaterThan(revs[i - 1]!);

    // mesmo rev de novo não gera remessa
    const antes = chegadas.length;
    fonte.definir(escritorio(3, 'outro-projeto'));
    await esperar(1500);
    expect(chegadas.length).toBe(antes);
    expect(fonte.lancou).toBe(false);
  });

  it('token errado no hello: a pessoa não aparece e nada lança', async () => {
    const fonte = new Fonte(escritorio(1));
    const u = conectar('ana', 'aberto', fonte, { token: 'token-errado-completamente-outro' });
    fonte.definir(escritorio(2));
    await esperar(2500); // cobre ao menos uma reconexão com o token errado
    expect(await lista()).toEqual([]);
    expect(fonte.lancou).toBe(false);
    expect(() => u.setNivel('status')).not.toThrow();
    expect(() => u.stop()).not.toThrow();
  });

  it('hub cai e volta: o uplink reconecta sozinho e a pessoa reaparece', async () => {
    const fonte = new Fonte(escritorio(1));
    conectar('ana', 'aberto', fonte);
    await ate(async () => (await lista()).length === 1, 8000, 'ana na lista');

    hub.fechar();
    await esperar(300);
    fonte.definir(escritorio(2, 'durante-a-queda')); // o Habblaud segue vivo com o hub fora
    expect(fonte.lancou).toBe(false);

    hub = await iniciarHub(porta);
    expect(await lista()).toEqual([]);
    await ate(async () => (await lista()).length === 1, 15000, 'ana de volta');
    const s = await ate(async () => {
      const x = await snapshotDe('ana');
      return x.rooms[0]?.name === 'durante-a-queda' ? x : undefined;
    }, 5000, 'escritório atual reenviado');
    expect(s.agents.length).toBe(2);
    expect(fonte.lancou).toBe(false);
  }, 30000);

  it('somente leitura: POST/PUT/DELETE = 405; sem token = 401; /api/access = 200 tudo false', async () => {
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      expect((await req('/api/agents/x', { cookie: cookie() }, m)).status, m).toBe(405);
      expect((await req('/', {}, m)).status, `${m} sem token`).toBe(405);
    }
    expect((await req('/api/lista')).status).toBe(401);
    expect((await req('/api/stream')).status).toBe(401);
    expect((await req('/api/stream', { cookie: 'hub_token=errado' })).status).toBe(401);
    const acesso = await req('/api/access');
    expect(acesso.status).toBe(200);
    const j = JSON.parse(acesso.body) as Record<string, unknown>;
    expect(Object.keys(j).length).toBeGreaterThan(0);
    for (const v of Object.values(j)) expect(v).toBe(false);
    expect((await req('/saude')).status).toBe(200);
  });

  it('dois colegas: cada visitante só vê o escritório da pessoa do seu cookie', async () => {
    conectar('ana', 'aberto', new Fonte(escritorio(1, 'projeto-da-ana')));
    conectar('beto', 'aberto', new Fonte(escritorio(1, 'projeto-do-beto')));
    await ate(async () => (await lista()).length === 2, 8000, 'dois na lista');

    const sa = sse('ana');
    const sb = sse('beto');
    await ate(() => sa.texto().includes('event: feed') && sb.texto().includes('event: feed'), 3000);
    const a = sa.texto();
    const b = sb.texto();
    expect(a).toContain('projeto-da-ana');
    expect(a).not.toContain('beto');
    expect(a).not.toContain('projeto-do-beto');
    expect(b).toContain('projeto-do-beto');
    expect(b).not.toContain('ana:');
    expect(b).not.toContain('projeto-da-ana');

    const ida = new Set(snapshotsSse(a)[0]!.agents.map((x) => x.id));
    const idb = new Set(snapshotsSse(b)[0]!.agents.map((x) => x.id));
    for (const id of ida) expect(idb.has(id), `id ${id} em comum`).toBe(false);
    for (const proibida of PROIBIDAS) {
      expect(a).not.toContain(proibida);
      expect(b).not.toContain(proibida);
    }
  });
});
