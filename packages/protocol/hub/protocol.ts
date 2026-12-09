// Protocolo do Habblaud Hub: o que o Habblaud pessoal (coletor) e o hub trocam pelo WebSocket de saída.
//
// Arquivo autossuficiente (só um import de TIPO, apagado na compilação): o servidor do Habblaud e o hub o importam
// por caminho relativo e o esbuild o empacota, então ele não pode depender de nada em tempo de execução.
// O sentido é único: o coletor manda o escritório (já filtrado pelo nível) e o hub só devolve avisos. Nenhuma
// mensagem do hub age no Habblaud pessoal; por isso `MensagemHub` não tem (nem pode ganhar) um comando.
// Mudanças só aditivas; `PROTOCOLO_VERSAO` sobe quando algo deixa de ser.

import type { OfficeSnapshot } from '../types';

export const PROTOCOLO_VERSAO = 1;

/** Do mais fechado ao mais aberto; quem filtra o conteúdo por nível é `filter.ts`, aqui só se valida o nome. */
export const NIVEIS = ['fechado', 'discreto', 'status', 'aberto'] as const;
export type Nivel = (typeof NIVEIS)[number];

export const LIMITES = { bytesMaximos: 256 * 1024, intervaloMinimoMs: 1000, nomeMin: 3, nomeMax: 20 } as const;

export const CODIGOS_ERRO = ['formato', 'token', 'nome', 'nome_em_uso', 'tamanho', 'frequencia', 'versao', 'nivel'] as const;
export type CodigoErro = (typeof CODIGOS_ERRO)[number];

// Coletor (Habblaud pessoal) -> Hub
export type MensagemColetor =
  | { t: 'hello'; v: number; token: string; nome: string; nivel: Nivel; versao: string }
  | { t: 'snapshot'; rev: number; snapshot: OfficeSnapshot } // já filtrado pelo nível
  | { t: 'nivel'; nivel: Nivel } // 'fechado' = parar de compartilhar
  | { t: 'ping' };

// Hub -> Coletor (só avisos; NENHUM comando que aja no Habblaud pessoal)
export type MensagemHub =
  | { t: 'welcome'; v: number; limites: { bytesMaximos: number; intervaloMinimoMs: number } }
  | { t: 'ack'; rev: number }
  | { t: 'erro'; codigo: CodigoErro; detalhe?: string }
  | { t: 'pong' };

type Resultado<M> = { ok: true; msg: M } | { ok: false; erro: CodigoErro };

// Letras (com acento, em qualquer alfabeto), dígitos, espaço, `_` e `-`. É uma lista de permitidos: `< > & " ' / \` e
// caracteres de controle (o nome vira HTML na lista do hub e texto de terceiro) ficam de fora sem precisar listá-los.
const NOME_VALIDO = /^[\p{L}\p{N} _-]+$/u;

/** Nome da pessoa no hub: NFC + trim, 3 a 20 caracteres; `undefined` se não servir. */
export function parseNomePessoa(bruto: unknown): string | undefined {
  if (typeof bruto !== 'string') return undefined;
  // NFC para "é" digitado de um jeito ou de outro ser o mesmo nome (e o limite contar o que a pessoa vê).
  const nome = bruto.normalize('NFC').trim();
  const tamanho = [...nome].length; // pontos de código, não unidades UTF-16
  if (tamanho < LIMITES.nomeMin || tamanho > LIMITES.nomeMax) return undefined;
  return NOME_VALIDO.test(nome) ? nome : undefined;
}

function dentroDoLimite(texto: string): boolean {
  // UTF-16: cada unidade ocupa de 1 a 3 bytes em UTF-8 (par substituto = 4 bytes para 2 unidades), então só se
  // codifica quando o tamanho em caracteres não decide sozinho.
  if (texto.length * 3 <= LIMITES.bytesMaximos) return true;
  if (texto.length > LIMITES.bytesMaximos) return false;
  return new TextEncoder().encode(texto).length <= LIMITES.bytesMaximos;
}

function lerJson(texto: unknown): { ok: true; obj: Record<string, unknown> } | { ok: false; erro: CodigoErro } {
  if (typeof texto !== 'string') return { ok: false, erro: 'formato' };
  if (!dentroDoLimite(texto)) return { ok: false, erro: 'tamanho' };
  let valor: unknown;
  try {
    valor = JSON.parse(texto);
  } catch {
    return { ok: false, erro: 'formato' };
  }
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) return { ok: false, erro: 'formato' };
  return { ok: true, obj: valor as Record<string, unknown> };
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ehNivel = (v: unknown): v is Nivel => typeof v === 'string' && (NIVEIS as readonly string[]).includes(v);

/**
 * Valida só a FORMA da mensagem do coletor; o conteúdo do snapshot é assunto do filtro. Campos extras são ignorados:
 * a mensagem devolvida é remontada só com os campos conhecidos (o que o hub guarda e repassa nunca carrega lixo).
 */
export function parseMensagemColetor(texto: string): Resultado<MensagemColetor> {
  const lido = lerJson(texto);
  if (!lido.ok) return lido;
  const o = lido.obj;

  switch (o.t) {
    case 'ping':
      return { ok: true, msg: { t: 'ping' } };

    case 'nivel':
      if (typeof o.nivel !== 'string') return { ok: false, erro: 'formato' };
      if (!ehNivel(o.nivel)) return { ok: false, erro: 'nivel' };
      return { ok: true, msg: { t: 'nivel', nivel: o.nivel } };

    case 'snapshot': {
      if (typeof o.rev !== 'number' || !Number.isInteger(o.rev) || o.rev < 0) return { ok: false, erro: 'formato' };
      const s = o.snapshot;
      if (!ehObjeto(s) || !Array.isArray(s.rooms) || !Array.isArray(s.agents)) return { ok: false, erro: 'formato' };
      return { ok: true, msg: { t: 'snapshot', rev: o.rev, snapshot: s as unknown as OfficeSnapshot } };
    }

    case 'hello': {
      if (typeof o.v !== 'number' || !Number.isInteger(o.v)) return { ok: false, erro: 'formato' };
      if (typeof o.token !== 'string' || typeof o.nome !== 'string' || typeof o.nivel !== 'string' || typeof o.versao !== 'string') {
        return { ok: false, erro: 'formato' };
      }
      // Ordem: versão primeiro, porque numa versão diferente nem os outros campos têm o mesmo significado.
      if (o.v !== PROTOCOLO_VERSAO) return { ok: false, erro: 'versao' };
      if (o.token === '') return { ok: false, erro: 'token' };
      const nome = parseNomePessoa(o.nome);
      if (nome === undefined) return { ok: false, erro: 'nome' };
      if (!ehNivel(o.nivel)) return { ok: false, erro: 'nivel' };
      return { ok: true, msg: { t: 'hello', v: o.v, token: o.token, nome, nivel: o.nivel, versao: o.versao } };
    }

    default:
      return { ok: false, erro: 'formato' };
  }
}

/** Valida a forma da mensagem do hub (o coletor não confia cegamente no que chega). Extras ignorados, como acima. */
export function parseMensagemHub(texto: string): Resultado<MensagemHub> {
  const lido = lerJson(texto);
  if (!lido.ok) return lido;
  const o = lido.obj;

  switch (o.t) {
    case 'pong':
      return { ok: true, msg: { t: 'pong' } };

    case 'ack':
      if (typeof o.rev !== 'number' || !Number.isInteger(o.rev)) return { ok: false, erro: 'formato' };
      return { ok: true, msg: { t: 'ack', rev: o.rev } };

    case 'erro': {
      if (typeof o.codigo !== 'string' || !(CODIGOS_ERRO as readonly string[]).includes(o.codigo)) return { ok: false, erro: 'formato' };
      if (o.detalhe !== undefined && typeof o.detalhe !== 'string') return { ok: false, erro: 'formato' };
      const msg: MensagemHub = { t: 'erro', codigo: o.codigo as CodigoErro };
      if (o.detalhe !== undefined) msg.detalhe = o.detalhe;
      return { ok: true, msg };
    }

    case 'welcome': {
      const l = o.limites;
      if (typeof o.v !== 'number' || !Number.isInteger(o.v) || !ehObjeto(l)) return { ok: false, erro: 'formato' };
      const { bytesMaximos, intervaloMinimoMs } = l;
      if (typeof bytesMaximos !== 'number' || typeof intervaloMinimoMs !== 'number') return { ok: false, erro: 'formato' };
      if (!Number.isFinite(bytesMaximos) || !Number.isFinite(intervaloMinimoMs)) return { ok: false, erro: 'formato' };
      return { ok: true, msg: { t: 'welcome', v: o.v, limites: { bytesMaximos, intervaloMinimoMs } } };
    }

    default:
      return { ok: false, erro: 'formato' };
  }
}

export function serializar(msg: MensagemColetor | MensagemHub): string {
  return JSON.stringify(msg);
}

export interface ResumoPessoa {
  nome: string;
  nivel: Nivel;
  agentes: number;
  trabalhando: number;
  esperando: number;
  atualizadoEm: number;
}

/**
 * Números da lista do hub. Conta só agentes PRINCIPAIS (`kind === 'main'`): cada sessão aberta é "um agente" para
 * quem olha a lista, e os subagentes (muitos, efêmeros) inflariam o total e o "trabalhando" sem dizer nada a mais.
 * `agentes` conta os principais em qualquer status; `trabalhando` e `esperando` só os com esse status.
 * `agora` vem de fora (relógio do hub) para o resultado ser determinístico e testável.
 */
export function resumir(nome: string, nivel: Nivel, snapshot: OfficeSnapshot, agora: number): ResumoPessoa {
  let agentes = 0;
  let trabalhando = 0;
  let esperando = 0;
  for (const a of snapshot.agents) {
    if (a.kind !== 'main') continue;
    agentes++;
    if (a.status === 'working') trabalhando++;
    else if (a.status === 'waiting') esperando++;
  }
  return { nome, nivel, agentes, trabalhando, esperando, atualizadoEm: agora };
}
