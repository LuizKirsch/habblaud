// O envio ao hub (apps/server/hub/uplink.ts) com um WebSocket falso e relógio falso do vitest: hello, snapshot filtrado,
// no máximo 1 por segundo, só com rev novo, reconexão com espera crescente, hub fora do ar e o nível `fechado`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMensagemColetor, serializar } from '@habblaud/protocol/hub/protocol';
import type { OfficeSnapshot } from '@habblaud/protocol/types';
import { setQuiet } from '../log';
import { parseHubConfig } from './config';
import { HubUplink, type HubSocket } from './uplink';

setQuiet(true);

const CONFIG = { url: 'ws://192.168.0.10:4800', token: 'token-secreto-123456', nome: 'Ana', nivel: 'aberto' as const };
const WELCOME = serializar({ t: 'welcome', v: 1, limites: { bytesMaximos: 262144, intervaloMinimoMs: 1000 } });

class FakeSocket implements HubSocket {
  static todos: FakeSocket[] = [];
  readyState = 0;
  onopen: HubSocket['onopen'] = null;
  onmessage: HubSocket['onmessage'] = null;
  onclose: HubSocket['onclose'] = null;
  onerror: HubSocket['onerror'] = null;
  enviadas: Array<Record<string, any>> = [];
  constructor(public url: string) {
    FakeSocket.todos.push(this);
  }
  send(data: string): void {
    this.enviadas.push(JSON.parse(data));
  }
  close(): void {
    this.readyState = 3;
  }
  abrir(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  receber(texto: string): void {
    this.onmessage?.({ data: texto });
  }
  cair(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
  get snapshots() {
    return this.enviadas.filter((m) => m.t === 'snapshot');
  }
}

const snap = (rev: number): OfficeSnapshot => ({ rev, serverTime: 0, rooms: [], agents: [], accounts: [], meta: {} }) as unknown as OfficeSnapshot;
const marcar = (s: OfficeSnapshot) => ({ ...s, rooms: [], agents: [], accounts: [], filtrado: true }) as unknown as OfficeSnapshot;

function montar(extra: { config?: Partial<typeof CONFIG>; filtro?: (s: OfficeSnapshot, o: { nivel: string; pessoa: string }) => OfficeSnapshot; falhaFactory?: boolean } = {}) {
  let atual = snap(1);
  const cbs = new Set<(s: OfficeSnapshot) => void>();
  const filtro = vi.fn(extra.filtro ?? ((s: OfficeSnapshot) => marcar(s)));
  const uplink = new HubUplink({
    config: { ...CONFIG, ...extra.config },
    version: '1.2.3',
    current: () => atual,
    subscribe: (cb) => {
      cbs.add(cb);
      return () => void cbs.delete(cb);
    },
    socket: (url) => {
      if (extra.falhaFactory) throw new Error('boom');
      return new FakeSocket(url);
    },
    filtro: filtro as never,
  });
  const mudar = (rev: number) => {
    atual = snap(rev);
    cbs.forEach((cb) => cb(atual));
  };
  return { uplink, mudar, filtro };
}
const ultimo = () => FakeSocket.todos.at(-1)!;
const conectado = () => {
  ultimo().abrir();
  ultimo().receber(WELCOME);
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.todos = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('parseHubConfig', () => {
  const ok = { HABBLAUD_HUB_URL: 'ws://h:4800', HABBLAUD_HUB_TOKEN: 'abc', HABBLAUD_HUB_NOME: 'Ana' };
  it('desligado sem URL', () => {
    expect(parseHubConfig({})).toBeUndefined();
    expect(parseHubConfig({ HABBLAUD_HUB_TOKEN: 'x', HABBLAUD_HUB_NOME: 'Ana' })).toBeUndefined();
  });
  it('nível padrão discreto; valores válidos passam', () => {
    expect(parseHubConfig(ok)).toEqual({ url: 'ws://h:4800/coletar', token: 'abc', nome: 'Ana', nivel: 'discreto' });
    expect(parseHubConfig({ ...ok, HABBLAUD_HUB_NIVEL: 'aberto' })?.nivel).toBe('aberto');
  });
  it('aceita o endereço como o hub o mostra e acrescenta o caminho do coletor', () => {
    const url = (v: string) => parseHubConfig({ ...ok, HABBLAUD_HUB_URL: v })?.url;
    expect(url('http://192.168.0.10:4800')).toBe('ws://192.168.0.10:4800/coletar');
    expect(url('https://hub.exemplo.com')).toBe('wss://hub.exemplo.com/coletar');
    expect(url('ws://h:4800/')).toBe('ws://h:4800/coletar');
    expect(url('ws://h:4800/coletar')).toBe('ws://h:4800/coletar');
    // caminho explícito do operador não é sobrescrito (hub atrás de um proxy com prefixo)
    expect(url('wss://h/prefixo/coletar')).toBe('wss://h/prefixo/coletar');
  });
  it('valores inválidos desligam sem lançar', () => {
    expect(parseHubConfig({ ...ok, HABBLAUD_HUB_NIVEL: 'total' })).toBeUndefined();
    expect(parseHubConfig({ ...ok, HABBLAUD_HUB_URL: 'ftp://h' })).toBeUndefined();
    expect(parseHubConfig({ ...ok, HABBLAUD_HUB_URL: 'ws://u:senha@h:4800' })).toBeUndefined();
    expect(parseHubConfig({ ...ok, HABBLAUD_HUB_URL: 'ws://h:4800/?token=x' })).toBeUndefined();
    expect(parseHubConfig({ ...ok, HABBLAUD_HUB_URL: 'lixo' })).toBeUndefined();
    expect(parseHubConfig({ ...ok, HABBLAUD_HUB_TOKEN: '' })).toBeUndefined();
    expect(parseHubConfig({ ...ok, HABBLAUD_HUB_NOME: '<b>' })).toBeUndefined();
  });
});

describe('HubUplink', () => {
  it('hello correto ao abrir; nada de snapshot antes do welcome', () => {
    const { uplink } = montar();
    uplink.start();
    ultimo().abrir();
    expect(ultimo().enviadas).toEqual([{ t: 'hello', v: 1, token: CONFIG.token, nome: 'Ana', nivel: 'aberto', versao: '1.2.3' }]);
    expect(parseMensagemColetor(JSON.stringify(ultimo().enviadas[0])).ok).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(ultimo().snapshots).toHaveLength(0);
    uplink.stop();
  });

  it('com o welcome manda o snapshot já filtrado (nível e pessoa passados ao filtro)', () => {
    const { uplink, filtro } = montar();
    uplink.start();
    conectado();
    vi.advanceTimersByTime(0);
    expect(ultimo().snapshots).toEqual([{ t: 'snapshot', rev: 1, snapshot: expect.objectContaining({ filtrado: true }) }]);
    expect(filtro).toHaveBeenCalledWith(expect.objectContaining({ rev: 1 }), { nivel: 'aberto', pessoa: 'Ana' });
    uplink.stop();
  });

  it('throttle de 1/s e só envia quando o rev muda', () => {
    const { uplink, mudar } = montar();
    uplink.start();
    conectado();
    vi.advanceTimersByTime(0);
    expect(ultimo().snapshots).toHaveLength(1);
    // mesmo rev: nada
    mudar(1);
    vi.advanceTimersByTime(2_000);
    expect(ultimo().snapshots).toHaveLength(1);
    // passado o intervalo, a mudança sai na hora; a rajada seguinte vira um único envio, 1 s depois, com o rev mais novo
    mudar(2);
    vi.advanceTimersByTime(0);
    expect(ultimo().snapshots.map((m) => m.rev)).toEqual([1, 2]);
    mudar(3);
    mudar(4);
    vi.advanceTimersByTime(999);
    expect(ultimo().snapshots).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(ultimo().snapshots.map((m) => m.rev)).toEqual([1, 2, 4]);
    uplink.stop();
  });

  it('welcome sem ack não zera a espera: hub que aceita e derruba cada conexão não vira laço de 1 s', () => {
    const { uplink } = montar();
    uplink.start();
    conectado();
    vi.advanceTimersByTime(0);
    ultimo().cair(); // queda sem nenhum ack do hub
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.todos).toHaveLength(2);
    conectado(); // welcome de novo, mas sem o hub aceitar nada
    ultimo().cair();
    vi.advanceTimersByTime(1_999);
    expect(FakeSocket.todos).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.todos).toHaveLength(3);
    uplink.stop();
  });

  it('snapshot recusado por frequencia é reenviado no próximo intervalo, sem mudança no escritório', () => {
    const { uplink } = montar();
    uplink.start();
    conectado();
    vi.advanceTimersByTime(0);
    expect(ultimo().snapshots).toHaveLength(1);
    ultimo().receber(serializar({ t: 'erro', codigo: 'frequencia' }));
    vi.advanceTimersByTime(999);
    expect(ultimo().snapshots).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(ultimo().snapshots).toHaveLength(2);
    uplink.stop();
  });

  it('reconecta com espera crescente (1 s, 2 s, ... até 30 s) e reenvia tudo no welcome', () => {
    const { uplink } = montar();
    uplink.start();
    conectado();
    vi.advanceTimersByTime(0);
    ultimo().cair();
    expect(FakeSocket.todos).toHaveLength(1);
    vi.advanceTimersByTime(999);
    expect(FakeSocket.todos).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.todos).toHaveLength(2);
    ultimo().cair(); // sem welcome: a espera continua crescendo
    vi.advanceTimersByTime(1_999);
    expect(FakeSocket.todos).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.todos).toHaveLength(3);
    for (let i = 0; i < 8; i++) {
      ultimo().cair();
      vi.advanceTimersByTime(30_000);
    }
    const n = FakeSocket.todos.length;
    ultimo().cair();
    vi.advanceTimersByTime(29_999);
    expect(FakeSocket.todos).toHaveLength(n);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.todos).toHaveLength(n + 1);
    // welcome zera a espera e manda o escritório inteiro de novo, mesmo com o mesmo rev
    conectado();
    vi.advanceTimersByTime(0);
    expect(ultimo().snapshots.map((m) => m.rev)).toEqual([1]);
    uplink.stop();
  });

  it('hub fora do ar (socket que lança, erro e close) não lança nem derruba nada', () => {
    const a = montar({ falhaFactory: true });
    expect(() => a.uplink.start()).not.toThrow();
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
    a.uplink.stop();
    const b = montar();
    b.uplink.start();
    expect(() => {
      ultimo().onerror?.({});
      ultimo().cair();
      b.mudar(9);
      vi.advanceTimersByTime(5_000);
    }).not.toThrow();
    b.uplink.stop();
  });

  it('filtro que lança não derruba; hub só manda avisos (resto ignorado)', () => {
    const { uplink, mudar } = montar({
      filtro: () => {
        throw new Error('filtro quebrou');
      },
    });
    uplink.start();
    ultimo().abrir();
    expect(() => {
      ultimo().receber('lixo');
      ultimo().receber(JSON.stringify({ t: 'comando', acao: 'apagar' }));
      ultimo().receber(serializar({ t: 'erro', codigo: 'token' }));
      ultimo().receber(WELCOME);
      mudar(2);
      vi.advanceTimersByTime(3_000);
    }).not.toThrow();
    expect(ultimo().snapshots).toHaveLength(0);
    uplink.stop();
  });

  it('o token não vai a log', () => {
    setQuiet(false);
    const spies = (['log', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const { uplink } = montar();
    uplink.start();
    ultimo().abrir();
    ultimo().receber(serializar({ t: 'erro', codigo: 'token' }));
    ultimo().cair();
    const saida = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    spies.forEach((s) => s.mockRestore());
    setQuiet(true);
    expect(saida).toContain('192.168.0.10:4800');
    expect(saida).not.toContain(CONFIG.token);
    uplink.stop();
  });

  it("nivel 'fechado': na config não conecta; em execução avisa o hub e para de enviar", () => {
    const f = montar({ config: { nivel: 'fechado' as never } });
    f.uplink.start();
    expect(FakeSocket.todos).toHaveLength(0);
    f.uplink.stop();

    const { uplink, mudar } = montar();
    uplink.start();
    conectado();
    vi.advanceTimersByTime(0);
    uplink.setNivel('fechado');
    expect(ultimo().enviadas.at(-1)).toEqual({ t: 'nivel', nivel: 'fechado' });
    mudar(7);
    vi.advanceTimersByTime(5_000);
    expect(ultimo().snapshots).toHaveLength(1);
    uplink.stop();
  });

  it('stop fecha o socket e cancela a reconexão', () => {
    const { uplink } = montar();
    uplink.start();
    conectado();
    uplink.stop();
    expect(ultimo().readyState).toBe(3);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.todos).toHaveLength(1);
  });

  describe('tamanho, welcome e keepalive', () => {
    const grande = (n: number) => marcar({ ...snap(1), agents: Array.from({ length: n }, (_, i) => ({ id: `a${i}`, recent: Array(30).fill({ t: 'x'.repeat(300) }), tasks: [], shells: [] })) } as never);
    const bytes = (m: Record<string, any>) => new TextEncoder().encode(JSON.stringify(m)).length;

    it('snapshot acima do teto é reduzido para caber, sem laço de reconexão', () => {
      const { uplink } = montar({ filtro: () => grande(60) });
      uplink.start();
      conectado();
      vi.advanceTimersByTime(0);
      const [m] = ultimo().snapshots;
      expect(m).toBeDefined();
      expect(bytes(m)).toBeLessThanOrEqual(262144 * 0.9);
      expect(FakeSocket.todos).toHaveLength(1);
      uplink.stop();
    });

    it('se nada couber, não envia nem reenvia o mesmo rev', () => {
      const enorme = marcar({ ...snap(1), meta: { x: 'y'.repeat(300_000) } } as never);
      const { uplink, filtro } = montar({ filtro: () => enorme });
      uplink.start();
      conectado();
      vi.advanceTimersByTime(5_000);
      expect(ultimo().snapshots).toHaveLength(0);
      expect(filtro).toHaveBeenCalledTimes(1);
      expect(FakeSocket.todos).toHaveLength(1);
      uplink.stop();
    });

    it('sem welcome em 10 s derruba e reconecta com backoff', () => {
      const { uplink } = montar();
      uplink.start();
      ultimo().abrir();
      vi.advanceTimersByTime(9_999);
      expect(FakeSocket.todos).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(ultimo().readyState).toBe(3);
      vi.advanceTimersByTime(1_000);
      expect(FakeSocket.todos).toHaveLength(2);
      uplink.stop();
    });

    it('com welcome o prazo não derruba; manda ping e, sem nenhum sinal do hub por 60 s, reconecta', () => {
      const { uplink } = montar();
      uplink.start();
      conectado();
      vi.advanceTimersByTime(15_000);
      expect(FakeSocket.todos).toHaveLength(1);
      vi.advanceTimersByTime(15_000);
      expect(ultimo().enviadas.filter((m) => m.t === 'ping')).toHaveLength(1);
      ultimo().receber(serializar({ t: 'pong' }));
      vi.advanceTimersByTime(60_000); // pong zerou o silêncio; ainda dentro do limite
      expect(FakeSocket.todos).toHaveLength(1);
      vi.advanceTimersByTime(60_000);
      expect(FakeSocket.todos[0].readyState).toBe(3);
      expect(FakeSocket.todos).toHaveLength(2);
      uplink.stop();
    });
  });

  it('intervalo pedido pelo hub no welcome tem teto de 60 s', () => {
    const { uplink, mudar } = montar();
    uplink.start();
    ultimo().abrir();
    ultimo().receber(serializar({ t: 'welcome', v: 1, limites: { bytesMaximos: 262144, intervaloMinimoMs: 3_600_000 } }));
    vi.advanceTimersByTime(0);
    mudar(2);
    vi.advanceTimersByTime(60_000);
    expect(ultimo().snapshots.map((m) => m.rev)).toEqual([1, 2]);
    uplink.stop();
  });
});
