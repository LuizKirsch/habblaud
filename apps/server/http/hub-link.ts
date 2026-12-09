// Endereço do hub do time para o link "Visitar o time" da página. Sai de HABBLAUD_HUB_URL pelo mesmo parseHubConfig do
// envio: o link só aparece quando o compartilhamento está de fato configurado. Devolve só a origem em http(s), nunca
// token nem caminho do coletor.
import { parseNomePessoa } from '@habblaud/protocol/hub/protocol';
import { parseHubConfig } from '../hub/config';

export function hubUrlParaCliente(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const config = parseHubConfig(env);
  if (!config) return undefined;
  const u = new URL(config.url);
  u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
  return `${u.origin}/`;
}

/**
 * Endereço para abrir o hub JÁ autenticado (GET /api/time/abrir): `?token=` que o hub troca por cookie e tira da URL.
 * Só o servidor local o monta e o devolve num 302, nunca em corpo, log ou erro. No modo por pessoa (HUB_TOKENS) o token
 * daqui é o pessoal, que o hub não aceita para visita: cai em "Acesso negado", como o link sem token já caía.
 */
export function urlAbrirHub(env: NodeJS.ProcessEnv, pessoa?: unknown): string | undefined {
  const config = parseHubConfig(env);
  const base = hubUrlParaCliente(env);
  if (!config || !base) return undefined;
  const u = new URL(base);
  const nome = parseNomePessoa(pessoa);
  if (nome) {
    u.pathname = `/v/${encodeURIComponent(nome)}`;
    u.searchParams.set('p', nome);
  }
  u.searchParams.set('token', config.token);
  return u.toString();
}
