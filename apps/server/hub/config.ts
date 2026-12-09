// Configuração do envio ao Habblaud Hub (hub/), só por variáveis de ambiente. Sem HABBLAUD_HUB_URL o módulo fica
// desligado; valor inválido também desliga, com aviso: um erro de digitação aqui nunca pode derrubar o Habblaud.
import { tr } from '@habblaud/protocol/i18n';
import { NIVEIS, parseNomePessoa, type Nivel } from '@habblaud/protocol/hub/protocol';
import { log } from '../log';

export interface HubConfig {
  url: string;
  token: string;
  nome: string;
  nivel: Nivel;
}

/** `undefined` = desligado. O token nunca entra em mensagem de log. */
export function parseHubConfig(env: NodeJS.ProcessEnv = process.env): HubConfig | undefined {
  const url = env.HABBLAUD_HUB_URL?.trim();
  if (!url) return undefined;
  const recusar = (variavel: string): undefined => {
    log.warn(tr('Compartilhamento com o hub desligado: {0} ausente ou inválida.', [variavel]));
    return undefined;
  };
  const enderecoDoHub = normalizarUrlDoHub(url);
  if (!enderecoDoHub) return recusar('HABBLAUD_HUB_URL');
  const token = env.HABBLAUD_HUB_TOKEN?.trim();
  if (!token) return recusar('HABBLAUD_HUB_TOKEN');
  const nome = parseNomePessoa(env.HABBLAUD_HUB_NOME);
  if (!nome) return recusar('HABBLAUD_HUB_NOME');
  // Padrão discreto: quem não escolheu nada compartilha o mínimo.
  const bruto = env.HABBLAUD_HUB_NIVEL?.trim() || 'discreto';
  const nivel = NIVEIS.find((n) => n === bruto);
  if (!nivel) return recusar('HABBLAUD_HUB_NIVEL');
  return { url: enderecoDoHub, token, nome, nivel };
}

/** O hub só aceita a conexão do coletor neste caminho (apps/hub/src/gateway.ts). */
const CAMINHO_DO_COLETOR = '/coletar';

/**
 * Quem configura costuma colar o endereço como o hub o mostra (`http://IP:4800`), sem saber do caminho do WebSocket:
 * aceita http(s) e ws(s) e acrescenta `/coletar` quando não há caminho. Sem isso, a conexão seria recusada sem pista do
 * motivo. Endereço com usuário, senha ou parâmetros é recusado: o token tem variável própria e não deve ir na URL.
 */
export function normalizarUrlDoHub(bruto: string): string | undefined {
  let u: URL;
  try {
    u = new URL(bruto);
  } catch {
    return undefined;
  }
  if (u.username || u.password || u.search || u.hash) return undefined;
  if (u.protocol === 'http:') u.protocol = 'ws:';
  else if (u.protocol === 'https:') u.protocol = 'wss:';
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return undefined;
  if (u.pathname === '/' || u.pathname === '') u.pathname = CAMINHO_DO_COLETOR;
  return u.toString();
}
