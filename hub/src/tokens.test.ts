import { describe, expect, it } from 'vitest';
import { gerarToken, parseTokensPessoas } from './tokens';

const A = 'a'.repeat(16);
const B = 'b'.repeat(20);

describe('parseTokensPessoas', () => {
  it('lê pares, apara espaços e normaliza o nome como o hello', () => {
    const r = parseTokensPessoas(` Ana=${A} , Bruno Lima=${B}`);
    expect(r).toEqual({ ok: true, mapa: new Map([['Ana', A], ['Bruno Lima', B]]) });
  });

  it.each([
    ['vazio', ''],
    ['vírgula sobrando', `Ana=${A},`],
    ['sem =', `Ana${A}`],
    ['nome inválido', `<b>=${A}`],
    ['nome curto', `Al=${A}`],
    ['token curto', 'Ana=curto'],
    ['token com espaço', `Ana=${A} x`],
    ['nome repetido', `Ana=${A},Ana=${B}`],
    ['token repetido', `Ana=${A},Bia=${A}`],
  ])('recusa %s', (_, texto) => {
    expect(parseTokensPessoas(texto).ok).toBe(false);
  });

  it('a mensagem de erro nunca contém o token', () => {
    const r = parseTokensPessoas(`Ana=${A},Bia=${A}`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.erro).not.toContain(A);
  });
});

describe('gerarToken', () => {
  it('48 hex e diferente a cada chamada', () => {
    const t = gerarToken();
    expect(t).toMatch(/^[0-9a-f]{48}$/);
    expect(gerarToken()).not.toBe(t);
  });
});
