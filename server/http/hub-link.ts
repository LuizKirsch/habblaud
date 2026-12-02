// Endereço do hub do time para o link "Visitar o time" da página. Sai de HABBLAUD_HUB_URL pelo mesmo parseHubConfig do
// envio: o link só aparece quando o compartilhamento está de fato configurado. Devolve só a origem em http(s), nunca
// token nem caminho do coletor.
import { parseHubConfig } from '../hub/config';

export function hubUrlParaCliente(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const config = parseHubConfig(env);
  if (!config) return undefined;
  const u = new URL(config.url);
  u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
  return `${u.origin}/`;
}
