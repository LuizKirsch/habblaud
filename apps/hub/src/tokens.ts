// Tokens pessoais de publicação (HUB_TOKENS). Utilitários puros: o index.ts decide o que fazer com o erro.
import { randomBytes } from 'node:crypto';
import { parseNomePessoa } from '@habblaud/protocol/hub/protocol';

export const TOKEN_MINIMO = 16;

export type ResultadoTokens = { ok: true; mapa: Map<string, string> } | { ok: false; erro: string };

/**
 * Lê `nome=token,nome2=token2`. O nome segue `parseNomePessoa` (o mesmo critério do hello, então a chave do mapa é
 * exatamente o nome que o gateway recebe). As mensagens de erro citam a posição ou o nome, nunca o token.
 */
export function parseTokensPessoas(texto: string): ResultadoTokens {
  const mapa = new Map<string, string>();
  const vistos = new Set<string>();
  const partes = texto.split(',');
  for (let i = 0; i < partes.length; i++) {
    const item = partes[i].trim();
    const pos = `item ${i + 1}`;
    if (!item) return { ok: false, erro: `${pos} vazio (vírgula sobrando?)` };
    const igual = item.indexOf('=');
    if (igual < 0) return { ok: false, erro: `${pos} sem "=" (formato: nome=token)` };
    const nome = parseNomePessoa(item.slice(0, igual));
    if (!nome) return { ok: false, erro: `${pos}: nome inválido (3 a 20 letras, dígitos, espaço, _ ou -)` };
    const token = item.slice(igual + 1).trim();
    // Espaço, vírgula ou "=" no token indicam item colado errado; melhor recusar do que guardar um token diferente.
    if (token.length < TOKEN_MINIMO || /[\s,=]/.test(token)) {
      return { ok: false, erro: `token de "${nome}" precisa ter pelo menos ${TOKEN_MINIMO} caracteres, sem espaço` };
    }
    if (mapa.has(nome)) return { ok: false, erro: `nome "${nome}" repetido` };
    // Token repetido faria duas pessoas publicarem uma como a outra.
    if (vistos.has(token)) return { ok: false, erro: `token de "${nome}" repete o de outra pessoa` };
    mapa.set(nome, token);
    vistos.add(token);
  }
  return { ok: true, mapa };
}

export function gerarToken(): string {
  return randomBytes(24).toString('hex');
}
