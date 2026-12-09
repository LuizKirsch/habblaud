// Testes do gateway com servidor HTTP e clientes `ws` reais em porta efêmera; só o relógio é falso, para a saída
// de 30 s e o intervalo de snapshots não exigirem espera de verdade.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { LIMITES, PROTOCOLO_VERSAO, parseMensagemHub, serializar, type MensagemColetor, type MensagemHub } from '@habblaud/protocol/hub/protocol';
import type { OfficeSnapshot } from '@habblaud/protocol/types';
import { criarGateway } from './gateway';
import type { Relogio } from './store';

const TOKEN = 'token-de-teste-bem-longo';
const snap = { rev: 1, serverTime: 0, rooms: [], agents: [], accounts: [], meta: { demo: false, sources: [], startedAt: 0, version: '1.0.0' } } as unknown as OfficeSnapshot;

class RelogioFalso implements Relogio {
  t = 1_000_000;
  private tarefas = new Set<{ em: number; fn: () => void }>();
  agora = () => this.t;
  agendar(fn: () => void, ms: number) {
    const tarefa = { em: this.t + ms, fn };
    this.tarefas.add(tarefa);
    return () => void this.tarefas.delete(tarefa);
  }
  avancar(ms: number) {
    this.t += ms;
    for (const tarefa of [...this.tarefas]) {
      if (tarefa.em <= this.t) {
        this.tarefas.delete(tarefa);
        tarefa.fn();
      }
    }
  }
}

/** Cliente de teste: guarda as mensagens do hub numa fila e deixa esperar a próxima. */
class Cliente {
  msgs: MensagemHub[] = [];
  fechou: Promise<number>;
  private espera: Array<() => void> = [];
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const r = parseMensagemHub(d.toString());
      if (r.ok) this.msgs.push(r.msg);
      this.espera.splice(0).forEach((f) => f());
    });
    this.fechou = new Promise((res) => ws.on('close', (c) => res(c)));
  }
  enviar(msg: MensagemColetor | object | string) {
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
  async proxima(): Promise<MensagemHub> {
    while (!this.msgs.length) await new Promise<void>((r) => this.espera.push(r));
    return this.msgs.shift()!;
  }
}

let servidor: http.Server;
let porta: number;
let relogio: RelogioFalso;
let gw: ReturnType<typeof criarGateway>;
const abertos: WebSocket[] = [];

async function iniciar(extra: Partial<Parameters<typeof criarGateway>[0]> = {}) {
  relogio = new RelogioFalso();
  gw = criarGateway({ token: TOKEN, relogio, ...extra });
  servidor = http.createServer();
  gw.anexar(servidor);
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  porta = (servidor.address() as AddressInfo).port;
}

async function conectar(): Promise<Cliente> {
  const ws = new WebSocket(`ws://127.0.0.1:${porta}/coletar`);
  abertos.push(ws);
  await new Promise<void>((r, j) => (ws.once('open', () => r()), ws.once('error', j)));
  return new Cliente(ws);
}

const hello = (o: object = {}) => ({ t: 'hello', v: PROTOCOLO_VERSAO, token: TOKEN, nome: 'Ana', nivel: 'aberto', versao: '1.0.0', ...o });

async function entrar(nome = 'Ana', nivel = 'aberto'): Promise<Cliente> {
  const c = await conectar();
  c.enviar(hello({ nome, nivel }));
  expect((await c.proxima()).t).toBe('welcome');
  return c;
}

beforeEach(() => iniciar());
afterEach(async () => {
  abertos.forEach((w) => w.terminate());
  abertos.length = 0;
  gw.fechar();
  await new Promise((r) => servidor.close(r));
});

describe('hello', () => {
  it('aceita e responde welcome com os limites', async () => {
    const c = await conectar();
    c.enviar(hello());
    expect(await c.proxima()).toEqual({
      t: 'welcome', v: PROTOCOLO_VERSAO,
      limites: { bytesMaximos: LIMITES.bytesMaximos, intervaloMinimoMs: LIMITES.intervaloMinimoMs },
    });
  });

  it.each([
    ['token errado', { token: 'outro-token-qualquer' }, 'token'],
    ['versão errada', { v: 99 }, 'versao'],
    ['nome inválido', { nome: '<b>' }, 'nome'],
    ['nível inválido', { nivel: 'tudo' }, 'nivel'],
  ])('%s: erro e fecha', async (_n, campos, codigo) => {
    const c = await conectar();
    c.enviar(hello(campos));
    const e = await c.proxima();
    expect(e).toMatchObject({ t: 'erro', codigo: expect.any(String) });
    expect((e as { codigo: string }).codigo).toBe(codigo);
    await c.fechou;
    expect(gw.loja.total()).toBe(0);
  });

  it('token errado responde token antes de versão e nome (não revela o contrato)', async () => {
    for (const campos of [{ v: 99 }, { nome: '<b>' }, { nivel: 'tudo' }]) {
      const c = await conectar();
      c.enviar(hello({ ...campos, token: 'outro-token-qualquer' }));
      expect(await c.proxima()).toEqual({ t: 'erro', codigo: 'token' });
      await c.fechou;
    }
  });

  it('snapshot antes do hello: erro formato e fecha, sem guardar nada', async () => {
    const c = await conectar();
    c.enviar({ t: 'snapshot', rev: 1, snapshot: snap });
    expect(await c.proxima()).toMatchObject({ t: 'erro', codigo: 'formato' });
    await c.fechou;
    expect(gw.loja.lista()).toEqual([]);
  });

  it('socket que nunca manda hello é derrubado no prazo', async () => {
    const c = await conectar();
    relogio.avancar(5001);
    await c.fechou;
  });

  it('nome duplicado: a segunda conexão substitui (e fecha) a primeira', async () => {
    const a = await entrar('Ana');
    const b = await entrar('Ana');
    expect(await a.fechou).toBe(1000);
    b.enviar({ t: 'snapshot', rev: 1, snapshot: snap });
    expect(await b.proxima()).toEqual({ t: 'ack', rev: 1 });
    // A queda da conexão antiga não pode contar como saída da pessoa.
    relogio.avancar(60_000);
    expect(gw.loja.lista()).toHaveLength(1);
    expect(gw.loja.total()).toBe(1);
  });

  it('pessoas demais: recusa a nova, mas reconexão de quem já existe passa', async () => {
    await gw.fechar();
    await new Promise((r) => servidor.close(r));
    await iniciar({ maxPessoas: 2 });
    await entrar('Ana');
    await entrar('Bia');
    const c = await conectar();
    c.enviar(hello({ nome: 'Caio' }));
    expect(await c.proxima()).toMatchObject({ t: 'erro', detalhe: 'hub_cheio' });
    await c.fechou;
    await entrar('Ana');
  });
});

describe('depois do hello', () => {
  it('snapshot: ack com o rev, guardado e listado', async () => {
    const c = await entrar();
    c.enviar({ t: 'snapshot', rev: 7, snapshot: snap });
    expect(await c.proxima()).toEqual({ t: 'ack', rev: 7 });
    expect(gw.loja.lista()).toMatchObject([{ nome: 'Ana', nivel: 'aberto', agentes: 0 }]);
  });

  it('tamanho excedido: erro tamanho e fecha', async () => {
    const c = await entrar();
    c.enviar('x'.repeat(LIMITES.bytesMaximos + 10));
    expect(await c.proxima()).toMatchObject({ t: 'erro', codigo: 'tamanho' });
    await c.fechou;
  });

  it('frequência: excedente descartado com erro, sem derrubar na primeira', async () => {
    const c = await entrar();
    c.enviar({ t: 'snapshot', rev: 1, snapshot: snap });
    expect(await c.proxima()).toEqual({ t: 'ack', rev: 1 });
    c.enviar({ t: 'snapshot', rev: 2, snapshot: snap });
    expect(await c.proxima()).toMatchObject({ t: 'erro', codigo: 'frequencia' });
    expect(gw.loja.obter('Ana')?.rev).toBe(1);
    // Ainda conectado: depois do intervalo volta a aceitar.
    relogio.avancar(LIMITES.intervaloMinimoMs);
    c.enviar({ t: 'snapshot', rev: 3, snapshot: snap });
    expect(await c.proxima()).toEqual({ t: 'ack', rev: 3 });
  });

  it('frequência: insistir derruba a conexão', async () => {
    const c = await entrar();
    c.enviar({ t: 'snapshot', rev: 1, snapshot: snap });
    for (let i = 2; i < 8; i++) c.enviar({ t: 'snapshot', rev: i, snapshot: snap });
    await c.fechou;
  });

  it('troca de nível: fechado some da lista e voltar reaparece', async () => {
    const c = await entrar();
    c.enviar({ t: 'snapshot', rev: 1, snapshot: snap });
    await c.proxima();
    const eventos: string[] = [];
    gw.loja.on('pessoa:saiu', (n) => eventos.push(`saiu:${n}`));
    gw.loja.on('pessoa:atualizada', (p) => eventos.push(`atualizada:${p.nome}`));
    c.enviar({ t: 'nivel', nivel: 'fechado' });
    c.enviar({ t: 'ping' });
    await c.proxima(); // pong: o `nivel` anterior já foi processado
    expect(gw.loja.lista()).toEqual([]);
    expect(eventos).toEqual(['saiu:Ana']);
    relogio.avancar(LIMITES.intervaloMinimoMs);
    c.enviar({ t: 'nivel', nivel: 'status' });
    c.enviar({ t: 'snapshot', rev: 2, snapshot: snap });
    await c.proxima();
    expect(gw.loja.lista()).toMatchObject([{ nome: 'Ana', nivel: 'status' }]);
  });

  it('ping responde pong; mensagem desconhecida responde erro formato', async () => {
    const c = await entrar();
    c.enviar({ t: 'ping' });
    expect(await c.proxima()).toEqual({ t: 'pong' });
    c.enviar({ t: 'comando', x: 1 });
    expect(await c.proxima()).toMatchObject({ t: 'erro', codigo: 'formato' });
    c.enviar('isto não é json');
    expect(await c.proxima()).toMatchObject({ t: 'erro', codigo: 'formato' });
  });

  it('saída 30 s depois de desconectar (e não antes)', async () => {
    const c = await entrar();
    c.enviar({ t: 'snapshot', rev: 1, snapshot: snap });
    await c.proxima();
    const saiu: string[] = [];
    gw.loja.on('pessoa:saiu', (n) => saiu.push(n));
    c.ws.close();
    await c.fechou;
    await new Promise((r) => setTimeout(r, 20)); // o servidor processa o close
    relogio.avancar(29_000);
    expect(gw.loja.lista()).toHaveLength(1);
    relogio.avancar(1_000);
    expect(gw.loja.lista()).toEqual([]);
    expect(saiu).toEqual(['Ana']);
  });

  it('reconectar dentro dos 30 s cancela a saída', async () => {
    const c = await entrar();
    c.enviar({ t: 'snapshot', rev: 1, snapshot: snap });
    await c.proxima();
    c.ws.close();
    await c.fechou;
    await new Promise((r) => setTimeout(r, 20));
    relogio.avancar(10_000);
    await entrar('Ana');
    relogio.avancar(60_000);
    expect(gw.loja.total()).toBe(1);
  });
});

describe('upgrade', () => {
  it('outro caminho que não /coletar não vira WebSocket', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${porta}/outro`);
    abertos.push(ws);
    await new Promise<void>((r) => ws.once('error', () => r()));
  });

  it('o hub nunca envia nada além de welcome/ack/erro/pong', async () => {
    const c = await entrar();
    c.enviar({ t: 'snapshot', rev: 1, snapshot: snap });
    c.enviar({ t: 'ping' });
    c.enviar({ t: 'x' });
    await new Promise((r) => setTimeout(r, 50));
    const tipos = new Set(c.msgs.map((m) => m.t));
    for (const t of tipos) expect(['welcome', 'ack', 'erro', 'pong']).toContain(t);
  });
});

describe('conexões mudas e Origin', () => {
  const recusada = (ws: WebSocket) => new Promise<boolean>((r) => (ws.once('open', () => r(false)), ws.once('error', () => r(true))));

  it('excedente de mudas por IP é recusado no upgrade e o coletor legítimo ainda entra', async () => {
    await afterEachReiniciar({ maxMudasPorIp: 2, maxMudasTotal: 16 });
    await conectar();
    await conectar();
    const extra = new WebSocket(`ws://127.0.0.1:${porta}/coletar`);
    abertos.push(extra);
    expect(await recusada(extra)).toBe(true);
  });

  it('mudas não consomem vagas: autenticados passam de maxMudasPorIp e o limite se liberta ao autenticar', async () => {
    await afterEachReiniciar({ maxMudasPorIp: 2, maxMudasTotal: 2 });
    await entrar('Ana');
    await entrar('Bia');
    await entrar('Caio');
    const m1 = await conectar();
    await conectar();
    const extra = new WebSocket(`ws://127.0.0.1:${porta}/coletar`);
    abertos.push(extra);
    expect(await recusada(extra)).toBe(true);
    // Uma muda que autentica libera a vaga.
    m1.enviar(hello({ nome: 'Dina' }));
    expect((await m1.proxima()).t).toBe('welcome');
    await entrar('Edu');
    expect(gw.loja.total()).toBe(5);
  });

  it('muda derrubada pelo prazo do hello devolve a vaga', async () => {
    await afterEachReiniciar({ maxMudasPorIp: 1, maxMudasTotal: 1, prazoHelloMs: 1000 });
    const m = await conectar();
    relogio.avancar(1000);
    await m.fechou;
    await entrar('Ana');
  });

  it('maxMudasPorIp 0 desliga o teto por IP e o total continua valendo', async () => {
    await afterEachReiniciar({ maxMudasPorIp: 0, maxMudasTotal: 3 });
    await conectar();
    await conectar();
    await conectar();
    const extra = new WebSocket(`ws://127.0.0.1:${porta}/coletar`);
    abertos.push(extra);
    expect(await recusada(extra)).toBe(true);
  });

  it('upgrade com Origin (navegador) é recusado; sem Origin passa', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${porta}/coletar`, { headers: { Origin: 'http://evil.example' } });
    abertos.push(ws);
    expect(await recusada(ws)).toBe(true);
    await entrar('Ana');
  });
});

// Reinicia o servidor com outras opções (o beforeEach já subiu um com os padrões).
async function afterEachReiniciar(extra: Parameters<typeof iniciar>[0]) {
  abertos.forEach((w) => w.terminate());
  abertos.length = 0;
  gw.fechar();
  await new Promise((r) => servidor.close(r));
  await iniciar(extra);
}

describe('tokens pessoais (HUB_TOKENS)', () => {
  const TOKEN_ANA = 'token-pessoal-da-ana-1234';
  const TOKEN_BIA = 'token-pessoal-da-bia-5678';
  const modoPessoal = () => iniciar({ tokensPorNome: new Map([['Ana', TOKEN_ANA], ['Bia', TOKEN_BIA]]) });

  async function tentar(o: object): Promise<{ msg: MensagemHub; codigo?: number }> {
    const c = await conectar();
    c.enviar(hello(o));
    const msg = await c.proxima();
    if (msg.t === 'welcome') return { msg };
    return { msg, codigo: await c.fechou };
  }

  beforeEach(async () => {
    // Troca o hub do beforeEach geral (modo antigo) por um no modo pessoal.
    gw.fechar();
    await new Promise((r) => servidor.close(r));
    await modoPessoal();
  });

  it('token pessoal certo conecta e publica', async () => {
    expect((await tentar({ nome: 'Ana', token: TOKEN_ANA })).msg.t).toBe('welcome');
    expect(gw.loja.existe('Ana')).toBe(true);
  });

  it('token de outra pessoa com o nome errado é recusado e não substitui a dona do nome', async () => {
    const ana = await conectar();
    ana.enviar(hello({ nome: 'Ana', token: TOKEN_ANA }));
    expect((await ana.proxima()).t).toBe('welcome');
    expect(await tentar({ nome: 'Ana', token: TOKEN_BIA })).toEqual({ msg: { t: 'erro', codigo: 'token' }, codigo: 1008 });
    ana.enviar({ t: 'ping' });
    expect(await ana.proxima()).toEqual({ t: 'pong' });
  });

  it('token de visita não publica no modo pessoal', async () => {
    expect(await tentar({ nome: 'Ana', token: TOKEN })).toEqual({ msg: { t: 'erro', codigo: 'token' }, codigo: 1008 });
  });

  it('versão errada com token errado: token (no modo pessoal também)', async () => {
    expect(await tentar({ nome: 'Ana', token: TOKEN, v: 99 })).toEqual({ msg: { t: 'erro', codigo: 'token' }, codigo: 1008 });
  });

  it('nome fora do mapa: mesma recusa de token errado (sem revelar que o nome não existe)', async () => {
    const fora = await tentar({ nome: 'Carla', token: TOKEN_ANA });
    const errado = await tentar({ nome: 'Ana', token: 'token-errado-qualquer-xx' });
    expect(fora).toEqual(errado);
    expect(fora).toEqual({ msg: { t: 'erro', codigo: 'token' }, codigo: 1008 });
    expect(gw.loja.total()).toBe(0);
  });
});
