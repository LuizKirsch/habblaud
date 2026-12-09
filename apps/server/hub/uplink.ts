// O escritório sobe ao Habblaud Hub: WebSocket cliente (o `WebSocket` global do Node), no molde de world/uplink.ts.
// - `hello` ao abrir; com o `welcome`, manda o `snapshot` filtrado (packages/protocol/hub/filter.ts: o filtro é a única fonte do
//   que sai da máquina) e depois um a cada mudança do escritório, no máximo 1 por segundo e só se o `rev` mudou.
// - Caiu: reconecta com espera crescente (1 s até 30 s). `nivel: 'fechado'` não envia nada e avisa o hub.
// - O hub só manda avisos (welcome, ack, erro, pong): nada que venha dele age no Habblaud. Nunca lança; falha vai ao log.
import { tr } from '@habblaud/protocol/i18n';
import { filtrarSnapshot } from '@habblaud/protocol/hub/filter';
import { LIMITES, PROTOCOLO_VERSAO, parseMensagemHub, serializar, type Nivel } from '@habblaud/protocol/hub/protocol';
import type { OfficeSnapshot } from '@habblaud/protocol/types';
import { errMsg, log } from '../log';
import type { HubConfig } from './config';

/** O mínimo do WebSocket WHATWG que o envio usa (o global do Node; nos testes, um falso). */
export interface HubSocket {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface HubUplinkOptions {
  config: HubConfig;
  /** Versão do Habblaud (vai no `hello`). */
  version: string;
  /** Snapshot atual do escritório (Hub de http/sse.ts: `current()`). */
  current: () => OfficeSnapshot;
  /** Avisa a cada snapshot novo (Hub de http/sse.ts: `onSnapshot`). */
  subscribe: (cb: (snap: OfficeSnapshot) => void) => () => void;
  socket?: (url: string) => HubSocket;
  filtro?: typeof filtrarSnapshot;
}

const OPEN = 1;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const PRAZO_WELCOME_MS = 10_000;
const PING_MS = 30_000;
// ponytail: o WebSocket global do Node não expõe ping/pong de protocolo; usa-se o `ping` de aplicação (o hub responde
// `pong`). Conexão morta é detectada por silêncio total do hub por 2 intervalos (qualquer mensagem conta), até ~60 s.
const SILENCIO_MAXIMO_MS = PING_MS * 2;
/** Folga sobre o teto do hub: o envelope (`t`, `rev`) e a contagem em bytes UTF-8 não podem estourar. */
const MARGEM = 0.9;

export class HubUplink {
  private ws?: HubSocket;
  private pronto = false;
  private bytesMaximos: number = LIMITES.bytesMaximos;
  private ultimoRecebido = 0;
  private timerWelcome?: ReturnType<typeof setTimeout>;
  private timerPing?: ReturnType<typeof setInterval>;
  private parado = false;
  private nivel: Nivel;
  private tentativa = 0;
  private intervaloMs: number = LIMITES.intervaloMinimoMs;
  private ultimoRev?: number;
  private ultimoEnvio = -Infinity;
  private pendente?: OfficeSnapshot;
  private timerEnvio?: ReturnType<typeof setTimeout>;
  private timerReconexao?: ReturnType<typeof setTimeout>;
  private desinscrever?: () => void;
  private readonly filtro: typeof filtrarSnapshot;

  constructor(private readonly o: HubUplinkOptions) {
    this.nivel = o.config.nivel;
    this.filtro = o.filtro ?? filtrarSnapshot;
  }

  start(): void {
    if (this.desinscrever || this.parado) return;
    try {
      const host = new URL(this.o.config.url).host;
      log.info(tr('Compartilhando com {0} como {1} (nível {2}).', [host, this.o.config.nome, this.nivel]));
      this.desinscrever = this.o.subscribe((snap) => {
        this.pendente = snap;
        this.agendar();
      });
    } catch (err) {
      log.warnOnce('hub-uplink', tr('Compartilhamento com o hub falhou ao iniciar ({0}).', [errMsg(err)]));
      return;
    }
    if (this.nivel !== 'fechado') this.conectar();
  }

  stop(): void {
    this.parado = true;
    this.desinscrever?.();
    this.desinscrever = undefined;
    if (this.timerEnvio) clearTimeout(this.timerEnvio);
    if (this.timerReconexao) clearTimeout(this.timerReconexao);
    this.timerEnvio = this.timerReconexao = undefined;
    this.pararVigias();
    const ws = this.ws;
    this.ws = undefined;
    this.pronto = false;
    try {
      ws?.close(1000, 'bye');
    } catch {
      // já fechado
    }
  }

  /** Troca o nível: `fechado` para de enviar e avisa o hub; sair de `fechado` volta a conectar e manda tudo de novo. */
  setNivel(nivel: Nivel): void {
    if (this.parado || nivel === this.nivel) return;
    this.nivel = nivel;
    this.ultimoRev = undefined;
    if (this.pronto) this.enviar({ t: 'nivel', nivel });
    if (nivel === 'fechado') {
      if (this.timerEnvio) clearTimeout(this.timerEnvio);
      this.timerEnvio = undefined;
    } else if (this.pronto) this.agendar();
    else if (!this.ws && !this.timerReconexao) this.conectar();
  }

  // ------------------------------------------------------------------------------------------------ conexão

  private conectar(): void {
    let ws: HubSocket;
    try {
      ws = (this.o.socket ?? ((url) => new WebSocket(url) as unknown as HubSocket))(this.o.config.url);
    } catch (err) {
      log.warnOnce('hub-uplink-conn', tr('Sem conexão com o hub ({0}); tentando de novo.', [errMsg(err)]));
      return this.reconectar();
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      const { nome, token } = this.o.config;
      this.enviar({ t: 'hello', v: PROTOCOLO_VERSAO, token, nome, nivel: this.nivel, versao: this.o.version });
      this.ultimoRecebido = Date.now();
      this.timerWelcome = setTimeout(() => this.derrubar(ws), PRAZO_WELCOME_MS);
      this.timerWelcome.unref?.();
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.ultimoRecebido = Date.now();
      if (typeof ev.data === 'string') this.aoReceber(ev.data);
    };
    ws.onerror = () => {
      // o close vem logo depois
    };
    ws.onclose = () => this.aoFechar(ws);
  }

  private aoFechar(ws: HubSocket): void {
    if (this.ws !== ws) return;
    this.ws = undefined;
    this.pronto = false;
    this.pararVigias();
    if (this.timerEnvio) clearTimeout(this.timerEnvio);
    this.timerEnvio = undefined;
    log.warnOnce('hub-uplink-conn', tr('Sem conexão com o hub; tentando de novo.'));
    this.reconectar();
  }

  /** Conexão sem welcome ou sem sinal do hub: não espera o `close` (que pode nunca vir numa conexão meio aberta). */
  private derrubar(ws: HubSocket): void {
    if (this.ws !== ws) return;
    try {
      ws.close(4000, 'timeout');
    } catch {
      // já fechado
    }
    this.aoFechar(ws);
  }

  private pararVigias(): void {
    if (this.timerWelcome) clearTimeout(this.timerWelcome);
    if (this.timerPing) clearInterval(this.timerPing);
    this.timerWelcome = this.timerPing = undefined;
  }

  private reconectar(): void {
    if (this.parado || this.timerReconexao || this.nivel === 'fechado') return;
    const espera = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(this.tentativa++, 10));
    this.timerReconexao = setTimeout(() => {
      this.timerReconexao = undefined;
      if (!this.parado && !this.ws && this.nivel !== 'fechado') this.conectar();
    }, espera);
    this.timerReconexao.unref?.();
  }

  /** Só avisos do hub; qualquer outra coisa é ignorada. */
  private aoReceber(texto: string): void {
    const r = parseMensagemHub(texto);
    if (!r.ok) return;
    if (r.msg.t === 'welcome') {
      this.pronto = true;
      if (this.timerWelcome) clearTimeout(this.timerWelcome);
      this.timerWelcome = undefined;
      const ws = this.ws;
      if (ws && !this.timerPing) {
        this.timerPing = setInterval(() => {
          if (Date.now() - this.ultimoRecebido > SILENCIO_MAXIMO_MS) return this.derrubar(ws);
          this.enviar({ t: 'ping' });
        }, PING_MS);
        this.timerPing.unref?.();
      }
      this.bytesMaximos = Math.min(LIMITES.bytesMaximos, r.msg.limites.bytesMaximos);
      const pedido = Number(r.msg.limites.intervaloMinimoMs);
      // Teto de 60 s: um hub (ou impostor) não pode pedir um intervalo que cale o compartilhamento.
      this.intervaloMs = Number.isFinite(pedido) ? Math.min(60_000, Math.max(LIMITES.intervaloMinimoMs, pedido)) : LIMITES.intervaloMinimoMs;
      log.clearOnce('hub-uplink-conn');
      // A cada welcome o escritório vai inteiro, mesmo com o mesmo rev: o hub não guarda nada da conexão anterior.
      this.ultimoRev = undefined;
      this.pendente = undefined;
      this.agendar();
    } else if (r.msg.t === 'ack') {
      // Só o hub aceitar um snapshot prova que a ligação está boa: antes disso, welcome seguido de queda não zera a espera.
      this.tentativa = 0;
    } else if (r.msg.t === 'erro') {
      log.warnOnce(`hub-uplink-erro:${r.msg.codigo}`, tr('O hub recusou o compartilhamento ({0}).', [r.msg.codigo]));
      // Snapshot recusado por pressa (folga de 100 ms no hub): reenvia o atual no próximo intervalo, senão o hub fica
      // com o escritório velho até a próxima mudança. ponytail: folga do hub fixa; afrouxar no gateway se repetir muito.
      if (r.msg.codigo === 'frequencia') {
        this.ultimoRev = undefined;
        this.agendar();
      }
    }
  }

  private enviar(msg: Parameters<typeof serializar>[0]): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) return false;
    try {
      ws.send(serializar(msg));
      return true;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------------------------------------ remessas

  private agendar(): void {
    if (!this.pronto || this.nivel === 'fechado' || this.timerEnvio) return;
    const espera = Math.max(0, this.ultimoEnvio + this.intervaloMs - Date.now());
    this.timerEnvio = setTimeout(() => {
      this.timerEnvio = undefined;
      this.remeter();
    }, espera);
    this.timerEnvio.unref?.();
  }

  private remeter(): void {
    if (!this.pronto || this.nivel === 'fechado') return;
    try {
      const snap = this.pendente ?? this.o.current();
      this.pendente = undefined;
      if (snap.rev === this.ultimoRev) return;
      const filtrado = this.filtro(snap, { nivel: this.nivel, pessoa: this.o.config.nome });
      const msg = this.caber(snap.rev, filtrado);
      if (!msg) {
        // Nada cabe: não reenvia o mesmo rev (seria laço); tenta de novo só quando o escritório mudar.
        this.ultimoRev = snap.rev;
        log.warnOnce('hub-uplink-tamanho', tr('O escritório é grande demais para o hub; compartilhamento pausado.'));
        return;
      }
      if (!this.enviar(msg)) return;
      log.clearOnce('hub-uplink-tamanho');
      this.ultimoRev = snap.rev;
      this.ultimoEnvio = Date.now();
    } catch (err) {
      log.warnOnce('hub-uplink-envio', tr('Falha ao enviar o escritório ao hub ({0}).', [errMsg(err)]));
    }
  }

  /** Reduz o snapshot filtrado, em passos fixos, até a mensagem caber com margem; `undefined` se nem vazio couber. */
  private caber(rev: number, filtrado: OfficeSnapshot): Parameters<typeof serializar>[0] | undefined {
    const teto = this.bytesMaximos * MARGEM;
    const tamanho = (snapshot: OfficeSnapshot) => new TextEncoder().encode(serializar({ t: 'snapshot', rev, snapshot })).length;
    const agentes = Array.isArray(filtrado.agents) ? filtrado.agents : [];
    const com = (lista: typeof agentes, f: (a: (typeof agentes)[number]) => (typeof agentes)[number]): OfficeSnapshot => ({ ...filtrado, agents: lista.map(f) });
    const passos: Array<() => OfficeSnapshot> = [
      () => filtrado,
      () => com(agentes, (a) => ({ ...a, recent: (a.recent ?? []).slice(-10) })),
      () => com(agentes, (a) => ({ ...a, recent: (a.recent ?? []).slice(-3), tasks: (a.tasks ?? []).slice(0, 5), shells: [] })),
      () => com(agentes, (a) => ({ ...a, recent: [], tasks: [], shells: [] })),
    ];
    for (const passo of passos) {
      const snapshot = passo();
      if (tamanho(snapshot) <= teto) return { t: 'snapshot', rev, snapshot };
    }
    // Último recurso: metade dos agentes por vez, do fim (mais recentes na ordem do escritório ficam no começo).
    let n = agentes.length;
    while (n > 0) {
      n = Math.floor(n / 2);
      const snapshot = com(agentes.slice(0, n), (a) => ({ ...a, recent: [], tasks: [], shells: [] }));
      if (tamanho(snapshot) <= teto) return { t: 'snapshot', rev, snapshot };
    }
    return undefined;
  }
}
