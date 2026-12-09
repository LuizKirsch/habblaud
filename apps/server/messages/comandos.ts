// Comandos do Claude Code (/compact, /clear...) pelas mensagens do escritório: opt-in, desligado por padrão.
//
// O plugin habblaud-mensagens entrega o texto com `$.prompt.submit`, e o Claude Code recusa ali um texto que começa
// com "/" (rodaria um comando como se fosse você). Com HABBLAUD_MENSAGENS_COMANDOS ligado AQUI e na sessão (o plugin
// lê a mesma variável), uma mensagem que começa com "/" vai por `$.command.run` em vez disso, mas só se passar por
// estas regras, conferidas aqui (antes de entrar na fila) e de novo no plugin:
// - uma linha só (uma quebra de linha não injeta um segundo comando) e no máximo COMANDO_MAX caracteres;
// - o nome na lista de permitidos: a padrão (comandos que só mexem na conversa ou mostram informação; nada que rode
//   shell, instale, edite arquivo ou mude permissão) ou a que a variável listar.
// Desligado, nada muda: a mensagem segue como hoje e a recusa do Claude Code chega à página como falha.
// A rota só existe para o Habblaud local (trava do Host em http/app.ts, Origin local no guard); o hub não chega a ela.
import { isTruthy } from '../config';
import { tr } from '@habblaud/protocol/i18n';

/** Comandos permitidos com HABBLAUD_MENSAGENS_COMANDOS=1. Cópia em mod/habblaud-mensagens/hooks/register.ts. */
export const COMANDOS_PADRAO: readonly string[] = ['compact', 'clear', 'context', 'cost', 'model', 'help', 'status'];
/** Tamanho máximo de um comando com os argumentos (ex.: as instruções do /compact). */
export const COMANDO_MAX = 500;
/** Nome de comando do Claude Code (com o `plugin:` de um comando de plugin). */
const NOME = /^[a-z][a-z0-9_:-]{0,63}$/;
const DESLIGADO = /^(0|false|no|nao|não|off)$/i;
// Qualquer caractere de controle (inclui \r, \n e tab) e os separadores de linha do Unicode.
const QUEBRA = /[\u0000-\u001f\u007f\u2028\u2029]/;

/**
 * Lista de permitidos a partir de HABBLAUD_MENSAGENS_COMANDOS; undefined = desligado. "1"/"true"/"on"... = a lista
 * padrão; "compact,model" (com ou sem a barra) = só esses. Vazio, "0"/"off"... ou uma lista com nome inválido =
 * desligado (na dúvida, não executa nada).
 */
export function comandosPermitidos(valor: string | undefined): ReadonlySet<string> | undefined {
  const v = valor?.trim();
  if (!v || DESLIGADO.test(v)) return undefined;
  if (isTruthy(v)) return new Set(COMANDOS_PADRAO);
  const nomes = v.split(',').map((s) => s.trim().replace(/^\//, '').toLowerCase()).filter(Boolean);
  return nomes.length && nomes.every((n) => NOME.test(n)) ? new Set(nomes) : undefined;
}

/** O texto é um comando (começa com "/", como o Claude Code decide). */
export function ehComando(texto: string): boolean {
  return texto.trimStart().startsWith('/');
}

/** Nome (sem a barra, minúsculo) e argumentos de um comando; undefined se o nome não for válido. */
export function parseComando(texto: string): { nome: string; args: string } | undefined {
  const m = /^\/(\S+)(?:\s+(.*))?$/s.exec(texto.trim());
  const nome = m?.[1]?.toLowerCase();
  return nome && NOME.test(nome) ? { nome, args: m?.[2]?.trim() ?? '' } : undefined;
}

/** Por que o comando não vai à sessão (undefined = vai). Só para texto que começa com "/" e opt-in ligado. */
export function recusaComando(texto: string, permitidos: ReadonlySet<string>): string | undefined {
  const t = texto.trim();
  if (QUEBRA.test(t)) return tr('comando pelo escritório: uma linha só, sem quebras');
  if (t.length > COMANDO_MAX) return tr('comando pelo escritório: no máximo {0} caracteres', [COMANDO_MAX]);
  const c = parseComando(t);
  if (!c) return tr('comando inválido: escreva /nome, como /compact');
  if (!permitidos.has(c.nome)) {
    const lista = [...permitidos].map((n) => `/${n}`).join(', ');
    return tr('/{0} não é permitido pelo escritório; permitidos: {1} (HABBLAUD_MENSAGENS_COMANDOS)', [c.nome, lista]);
  }
  return undefined;
}
