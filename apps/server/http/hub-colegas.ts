// GET /api/time: colegas online, lidos do hub (GET /api/colegas) pelo servidor. O token fica só aqui: nunca vai ao
// navegador, a log nem a mensagem de erro. Qualquer falha vira `indisponivel`, sem detalhe.
import { parseNomePessoa } from '@habblaud/protocol/hub/protocol';
import { parseHubConfig } from '../hub/config';
import { hubUrlParaCliente } from './hub-link';

export interface Colega {
  nome: string;
  agentes: number;
}
export interface RespostaTime {
  pessoas: Colega[];
  eu: string;
  hubUrl: string;
  indisponivel?: true;
}

const TIMEOUT_MS = 3000;
const CACHE_MS = 5000;
const MAX_COLEGAS = 64;

/** Só o que tem a forma esperada passa; o resto é descartado. */
export function validarColegas(bruto: unknown): Colega[] {
  if (!Array.isArray(bruto)) return [];
  const saida: Colega[] = [];
  for (const item of bruto.slice(0, MAX_COLEGAS)) {
    const o = item as { nome?: unknown; agentes?: unknown } | null;
    const nome = parseNomePessoa(o?.nome);
    if (nome && typeof o?.agentes === 'number' && Number.isInteger(o.agentes) && o.agentes >= 0) saida.push({ nome, agentes: o.agentes });
  }
  return saida;
}

/** `undefined` = compartilhamento desligado (a rota responde 404). */
export function criarColegas(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch, agora: () => number = Date.now): (() => Promise<RespostaTime>) | undefined {
  const config = parseHubConfig(env);
  const hubUrl = hubUrlParaCliente(env);
  if (!config || !hubUrl) return undefined;
  const alvo = new URL('/api/colegas', hubUrl).toString();
  let cache: { ate: number; resposta: RespostaTime } | undefined;
  return async () => {
    if (cache && cache.ate > agora()) return cache.resposta;
    const base = { eu: config.nome, hubUrl };
    let resposta: RespostaTime;
    try {
      const res = await fetchImpl(alvo, { headers: { authorization: `Bearer ${config.token}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error('hub');
      resposta = { pessoas: validarColegas(await res.json()), ...base };
    } catch {
      resposta = { pessoas: [], ...base, indisponivel: true };
    }
    cache = { ate: agora() + CACHE_MS, resposta };
    return resposta;
  };
}
