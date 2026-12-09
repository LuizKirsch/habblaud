// Gateway do hub: recebe o WebSocket de saída de cada Habblaud pessoal em `/coletar`. O hub só OUVE: o canal de volta
// leva apenas welcome/ack/erro/pong, nunca comando que aja no Habblaud de alguém.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  LIMITES,
  NIVEIS,
  PROTOCOLO_VERSAO,
  parseMensagemColetor,
  parseNomePessoa,
  serializar,
  type CodigoErro,
  type MensagemHub,
} from '@habblaud/protocol/hub/protocol';
import { validarSnapshot } from './snapshot';
import { Loja, relogioReal, type Relogio } from './store';

export interface OpcoesGateway {
  token: string;
  /**
   * Token pessoal de publicação por nome. Presente, o hello só passa com o token daquele nome e `token` (visita)
   * deixa de publicar; ausente, `token` serve para ver e publicar, como antes.
   */
  tokensPorNome?: ReadonlyMap<string, string>;
  relogio?: Relogio;
  /** Limite de pessoas simultâneas (protege a memória do hub). */
  maxPessoas?: number;
  /** Prazo para o primeiro `hello`; socket mudo é derrubado (evita acumular conexões ociosas). */
  prazoHelloMs?: number;
  /** Prazo de saída da lista após desconectar. */
  prazoSaidaMs?: number;
  /**
   * Conexões sem `hello` válido por IP remoto (autenticadas não contam; padrão 16, 0 = sem teto por IP). Atrás de
   * portproxy/NAT o IP é o mesmo para todos: a defesa principal é o prazo do hello e o do primeiro byte no HTTP.
   */
  maxMudasPorIp?: number;
  /** Conexões sem `hello` válido no total (autenticadas não contam). */
  maxMudasTotal?: number;
}

// Tolerância no intervalo: o envio é "no máximo 1 por segundo", mas a rede agrupa/atrasa pacotes; sem folga um
// cliente correto seria punido por jitter.
const FOLGA_FREQUENCIA = 0.9;
// Excessos seguidos de snapshot antes de derrubar: o primeiro só avisa (pode ser jitter), insistir é abuso.
const EXCESSOS_ATE_DERRUBAR = 5;
// Teto geral de mensagens por segundo (ping etc. também custam CPU); a frequência de snapshot é checada à parte.
const MENSAGENS_POR_SEGUNDO = 20;

function igualTempoConstante(a: string, b: string): boolean {
  // Hash dos dois lados: tamanhos iguais para o timingSafeEqual, sem revelar o comprimento do token.
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function criarGateway(opcoes: OpcoesGateway) {
  const relogio = opcoes.relogio ?? relogioReal;
  const maxPessoas = opcoes.maxPessoas ?? 32;
  const prazoHelloMs = opcoes.prazoHelloMs ?? 5000;
  const loja = new Loja(relogio, opcoes.prazoSaidaMs);
  // O ws derruba sozinho (1009) acima do maxPayload, sem dar chance de responder `tamanho`. Por isso o teto duro fica
  // um pouco acima do limite do protocolo e a checagem "de verdade" é a nossa, que responde o erro.
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITES.bytesMaximos + 1024 });
  const ativas = new Map<string, WebSocket>();
  const maxMudasPorIp = opcoes.maxMudasPorIp ?? 16;
  const maxMudasTotal = opcoes.maxMudasTotal ?? 16;
  // Conexões ainda sem hello válido -> IP. Limitadas à parte para sockets mudos não tomarem a vaga de quem autenticou.
  const mudas = new Map<WebSocket, string>();
  const tokensPorNome = opcoes.tokensPorNome;
  // Nome fora do mapa compara contra um valor aleatório: mesmo custo e mesma recusa de um token errado, então quem
  // tenta não descobre quais nomes existem.
  const tokenInexistente = randomBytes(32).toString('hex');

  function tokenAutoriza(token: string, nome: string): boolean {
    if (!tokensPorNome) return igualTempoConstante(token, opcoes.token);
    const esperado = tokensPorNome.get(nome);
    const confere = igualTempoConstante(token, esperado ?? tokenInexistente);
    return confere && esperado !== undefined;
  }

  /** Token e nome de um hello com esses campos em texto; `undefined` em qualquer outra forma (o parser responde). */
  function tokenDoHello(texto: string): { token: string; nome: string } | undefined {
    let o: unknown;
    try {
      o = JSON.parse(texto);
    } catch {
      return undefined;
    }
    if (typeof o !== 'object' || o === null) return undefined;
    const { t, token, nome } = o as Record<string, unknown>;
    if (t !== 'hello' || typeof token !== 'string' || typeof nome !== 'string') return undefined;
    return { token, nome: parseNomePessoa(nome) ?? nome };
  }

  function enviar(ws: WebSocket, msg: MensagemHub): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(serializar(msg));
  }

  function recusar(ws: WebSocket, codigo: CodigoErro, detalhe?: string): void {
    enviar(ws, { t: 'erro', codigo, ...(detalhe ? { detalhe } : {}) });
    ws.close(1008, codigo);
  }

  wss.on('connection', (ws: WebSocket) => {
    let nome: string | undefined;
    let ultimoSnapshotEm = -Infinity;
    let excessos = 0;
    let janelaInicio = relogio.agora();
    let naJanela = 0;

    // Sem registro de IP (não deveria ocorrer) a conexão não conta, mas o prazo do hello continua valendo.
    const cancelarHello = relogio.agendar(() => ws.terminate(), prazoHelloMs);

    // Sem esse ouvinte, um erro do socket (ex.: frame inválido) vira exceção não tratada e derruba o hub inteiro.
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      cancelarHello();
      mudas.delete(ws);
      // Só a conexão vigente desconecta a pessoa; a substituída fechou porque outra assumiu o nome.
      if (nome && ativas.get(nome) === ws) {
        ativas.delete(nome);
        loja.desconectar(nome);
      }
    });

    ws.on('message', (dados: RawData, ehBinaria: boolean) => {
      const agora = relogio.agora();
      if (agora - janelaInicio >= 1000) {
        janelaInicio = agora;
        naJanela = 0;
      }
      if (++naJanela > MENSAGENS_POR_SEGUNDO) return recusar(ws, 'frequencia');

      const bruto = Array.isArray(dados) ? Buffer.concat(dados) : Buffer.from(dados as ArrayBuffer);
      if (bruto.length > LIMITES.bytesMaximos) return recusar(ws, 'tamanho');
      if (ehBinaria) return recusar(ws, 'formato');

      const texto = bruto.toString('utf8');
      // O parser do protocolo responde versão e formato do nome antes de olhar o token; antes do hello, o token é
      // conferido primeiro para quem não o tem não aprender nada sobre o contrato.
      if (!nome) {
        const pre = tokenDoHello(texto);
        if (pre && !tokenAutoriza(pre.token, pre.nome)) return recusar(ws, 'token');
      }
      const r = parseMensagemColetor(texto);
      if (!r.ok) {
        // Antes do hello, qualquer lixo derruba; depois, só avisa (um frame ruim não deve tirar a pessoa do ar).
        return nome ? enviar(ws, { t: 'erro', codigo: r.erro }) : recusar(ws, r.erro);
      }
      const msg = r.msg;

      if (!nome) {
        if (msg.t !== 'hello') return recusar(ws, 'formato', 'hello_primeiro');
        // Token primeiro: quem não o tem não aprende nada sobre versão ou nomes aceitos.
        if (!tokenAutoriza(msg.token, msg.nome)) return recusar(ws, 'token');
        if (msg.v !== PROTOCOLO_VERSAO) return recusar(ws, 'versao');
        const nomeValido = parseNomePessoa(msg.nome);
        if (!nomeValido) return recusar(ws, 'nome');
        if (!NIVEIS.includes(msg.nivel)) return recusar(ws, 'nivel');
        if (!loja.existe(nomeValido) && loja.total() >= maxPessoas) return recusar(ws, 'formato', 'hub_cheio');

        cancelarHello();
        mudas.delete(ws);
        const antiga = ativas.get(nomeValido);
        nome = nomeValido;
        ativas.set(nome, ws);
        // Substituição: a conexão nova vence (o Habblaud reconectou antes de o hub notar a queda da antiga).
        if (antiga) antiga.close(1000, 'substituida');
        loja.conectar(nome, msg.nivel);
        enviar(ws, {
          t: 'welcome',
          v: PROTOCOLO_VERSAO,
          limites: { bytesMaximos: LIMITES.bytesMaximos, intervaloMinimoMs: LIMITES.intervaloMinimoMs },
        });
        return;
      }

      switch (msg.t) {
        case 'snapshot': {
          if (agora - ultimoSnapshotEm < LIMITES.intervaloMinimoMs * FOLGA_FREQUENCIA) {
            if (++excessos >= EXCESSOS_ATE_DERRUBAR) return recusar(ws, 'frequencia');
            return enviar(ws, { t: 'erro', codigo: 'frequencia' });
          }
          excessos = 0;
          ultimoSnapshotEm = agora;
          // Nunca guarda o objeto recebido: só a cópia reconstruída (campos extras e formato quebrado não passam).
          const limpo = validarSnapshot(msg.snapshot);
          if (!limpo) return enviar(ws, { t: 'erro', codigo: 'formato' });
          loja.atualizar(nome, msg.rev, limpo);
          return enviar(ws, { t: 'ack', rev: msg.rev });
        }
        case 'nivel':
          if (!NIVEIS.includes(msg.nivel)) return enviar(ws, { t: 'erro', codigo: 'nivel' });
          return loja.mudarNivel(nome, msg.nivel);
        case 'ping':
          return enviar(ws, { t: 'pong' });
        default:
          // `hello` repetido ou tipo que o hub não conhece.
          return enviar(ws, { t: 'erro', codigo: 'formato' });
      }
    });
  });

  return {
    loja,
    /** Anexa ao servidor HTTP: só `/coletar` vira WebSocket; qualquer outro upgrade é fechado. */
    anexar(servidor: Server): void {
      servidor.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const caminho = (req.url ?? '').split('?')[0];
        const ip = req.socket.remoteAddress ?? '?';
        let doIp = 0;
        for (const v of mudas.values()) if (v === ip) doIp++;
        // Navegador sempre manda Origin; o coletor é um cliente Node e não manda. Recusar fecha a porta para páginas
        // abertas em qualquer navegador da rede.
        if (caminho !== '/coletar' || req.headers.origin !== undefined) {
          socket.destroy();
          return;
        }
        if ((maxMudasPorIp > 0 && doIp >= maxMudasPorIp) || mudas.size >= maxMudasTotal) {
          socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          mudas.set(ws, ip);
          wss.emit('connection', ws, req);
        });
      });
    },
    fechar(): void {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      loja.limpar();
    },
  };
}
