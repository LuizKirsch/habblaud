import { describe, expect, it } from 'vitest';
import type { OfficeSnapshot } from '../types';
import {
  CODIGOS_ERRO,
  LIMITES,
  NIVEIS,
  PROTOCOLO_VERSAO,
  parseMensagemColetor,
  parseMensagemHub,
  parseNomePessoa,
  resumir,
  serializar,
  type MensagemColetor,
  type MensagemHub,
} from './protocol';

const snapshotVazio = { rev: 1, serverTime: 0, rooms: [], agents: [], accounts: [], meta: {} } as unknown as OfficeSnapshot;
const hello = { t: 'hello', v: PROTOCOLO_VERSAO, token: 'abc', nome: 'Maria', nivel: 'status', versao: '1.0.0' };
const erroDe = (t: string) => {
  const r = parseMensagemColetor(t);
  return r.ok ? 'ok' : r.erro;
};

describe('parseNomePessoa', () => {
  it('aceita letras com acento, dígitos, espaço, _ e -, com trim e NFC', () => {
    expect(parseNomePessoa('  José_Ação-2 ')).toBe('José_Ação-2');
    expect(parseNomePessoa('Ana Paula')).toBe('Ana Paula');
    expect(parseNomePessoa('José')).toBe('José'); // e + acento combinante vira "é"
  });
  it('respeita 3..20 caracteres', () => {
    expect(parseNomePessoa('ab')).toBeUndefined();
    expect(parseNomePessoa('abc')).toBe('abc');
    expect(parseNomePessoa('a'.repeat(20))).toBe('a'.repeat(20));
    expect(parseNomePessoa('a'.repeat(21))).toBeUndefined();
    expect(parseNomePessoa('  ab  ')).toBeUndefined(); // o trim vem antes da contagem
  });
  it('rejeita < > & " \' / \\, controle e não-string', () => {
    for (const c of ['<', '>', '&', '"', "'", '/', '\\', '\n', '\t', '\u0000', '‮']) {
      expect(parseNomePessoa(`Ma${c}ria`)).toBeUndefined();
    }
    for (const v of [undefined, null, 42, {}, ['abc']]) expect(parseNomePessoa(v)).toBeUndefined();
  });
});

describe('parseMensagemColetor', () => {
  it('caso feliz de cada mensagem', () => {
    expect(parseMensagemColetor(JSON.stringify(hello))).toEqual({ ok: true, msg: hello });
    expect(parseMensagemColetor('{"t":"ping"}')).toEqual({ ok: true, msg: { t: 'ping' } });
    expect(parseMensagemColetor('{"t":"nivel","nivel":"fechado"}')).toEqual({ ok: true, msg: { t: 'nivel', nivel: 'fechado' } });
    const snap = serializar({ t: 'snapshot', rev: 7, snapshot: snapshotVazio });
    expect(parseMensagemColetor(snap)).toEqual({ ok: true, msg: { t: 'snapshot', rev: 7, snapshot: snapshotVazio } });
  });

  it('formato: JSON inválido, não-objeto, tipo desconhecido e campos de tipo errado', () => {
    for (const t of ['', 'nao json', '[]', '42', 'null', '"x"', '{}', '{"t":"x"}', '{"t":1}']) expect(erroDe(t)).toBe('formato');
    const h = (o: object) => JSON.stringify({ ...hello, ...o });
    for (const o of [{ v: '1' }, { v: 1.5 }, { token: 1 }, { nome: null }, { nivel: 3 }, { versao: undefined }]) {
      expect(erroDe(h(o))).toBe('formato');
    }
    expect(erroDe('{"t":"nivel"}')).toBe('formato');
    expect(parseMensagemColetor(123 as unknown as string)).toEqual({ ok: false, erro: 'formato' });
  });

  it('snapshot: rev inteiro e rooms/agents arrays', () => {
    const s = (o: object) => JSON.stringify({ t: 'snapshot', rev: 1, snapshot: snapshotVazio, ...o });
    for (const o of [{ rev: 1.5 }, { rev: '1' }, { rev: -1 }, { rev: undefined }, { snapshot: null }, { snapshot: [] }, { snapshot: 'x' },
      { snapshot: { ...snapshotVazio, rooms: {} } }, { snapshot: { ...snapshotVazio, agents: null } }, { snapshot: { agents: [] } }]) {
      expect(erroDe(s(o))).toBe('formato');
    }
  });

  it('códigos versao, token, nome e nivel', () => {
    const h = (o: object) => JSON.stringify({ ...hello, ...o });
    expect(erroDe(h({ v: PROTOCOLO_VERSAO + 1 }))).toBe('versao');
    expect(erroDe(h({ token: '' }))).toBe('token');
    expect(erroDe(h({ nome: 'a<b' }))).toBe('nome');
    expect(erroDe(h({ nome: 'ab' }))).toBe('nome');
    expect(erroDe(h({ nivel: 'total' }))).toBe('nivel');
    expect(erroDe('{"t":"nivel","nivel":"total"}')).toBe('nivel');
  });

  it('normaliza o nome e descarta campos extras', () => {
    const r = parseMensagemColetor(JSON.stringify({ ...hello, nome: '  Maria ', extra: 1 }));
    expect(r).toEqual({ ok: true, msg: { ...hello, nome: 'Maria' } });
    const p = parseMensagemColetor('{"t":"ping","x":1}');
    expect(p).toEqual({ ok: true, msg: { t: 'ping' } });
  });

  it('tamanho: mede bytes UTF-8, não caracteres', () => {
    const corpo = (n: number, c: string) => JSON.stringify({ t: 'nivel', nivel: 'aberto', pad: c.repeat(n) });
    const base = new TextEncoder().encode(corpo(0, 'a')).length;
    const exato = corpo(LIMITES.bytesMaximos - base, 'a');
    expect(new TextEncoder().encode(exato).length).toBe(LIMITES.bytesMaximos);
    expect(erroDe(exato)).toBe('ok');
    expect(erroDe(corpo(LIMITES.bytesMaximos - base + 1, 'a'))).toBe('tamanho');
    // "é" tem 1 caractere e 2 bytes: com metade dos caracteres já estoura o limite em bytes.
    const metade = Math.floor((LIMITES.bytesMaximos - base) / 2);
    expect(erroDe(corpo(metade, 'é'))).toBe('ok');
    expect(erroDe(corpo(metade + 1, 'é'))).toBe('tamanho');
    // emoji = 2 unidades UTF-16 e 4 bytes
    expect(erroDe(corpo(Math.floor(LIMITES.bytesMaximos / 4) + 1, '😀'))).toBe('tamanho');
    // o limite vence o JSON inválido
    expect(erroDe('x'.repeat(LIMITES.bytesMaximos + 1))).toBe('tamanho');
  });
});

describe('parseMensagemHub', () => {
  it('caso feliz de cada mensagem', () => {
    const msgs: MensagemHub[] = [
      { t: 'welcome', v: 1, limites: { bytesMaximos: LIMITES.bytesMaximos, intervaloMinimoMs: LIMITES.intervaloMinimoMs } },
      { t: 'ack', rev: 3 },
      { t: 'erro', codigo: 'token' },
      { t: 'erro', codigo: 'frequencia', detalhe: 'devagar' },
      { t: 'pong' },
    ];
    for (const m of msgs) expect(parseMensagemHub(serializar(m))).toEqual({ ok: true, msg: m });
  });
  it('rejeita formato inválido e tamanho', () => {
    for (const t of ['', '{', '[]', '{"t":"x"}', '{"t":"ack","rev":1.5}', '{"t":"erro","codigo":"nada"}', '{"t":"erro","codigo":"token","detalhe":1}',
      '{"t":"welcome","v":1}', '{"t":"welcome","v":1,"limites":{"bytesMaximos":"a","intervaloMinimoMs":1}}']) {
      expect(parseMensagemHub(t)).toEqual({ ok: false, erro: 'formato' });
    }
    expect(parseMensagemHub('x'.repeat(LIMITES.bytesMaximos + 1))).toEqual({ ok: false, erro: 'tamanho' });
  });
});

describe('serializar', () => {
  it('ida e volta com o parse', () => {
    const m: MensagemColetor = hello as MensagemColetor;
    expect(parseMensagemColetor(serializar(m))).toEqual({ ok: true, msg: m });
  });
  it('todo código de erro e todo nível são aceitos', () => {
    for (const codigo of CODIGOS_ERRO) expect(parseMensagemHub(serializar({ t: 'erro', codigo })).ok).toBe(true);
    for (const nivel of NIVEIS) expect(parseMensagemColetor(serializar({ t: 'nivel', nivel })).ok).toBe(true);
  });
});

describe('resumir', () => {
  const ag = (kind: string, status: string) => ({ kind, status });
  const snap = { ...snapshotVazio, agents: [
    ag('main', 'working'), ag('main', 'working'), ag('main', 'waiting'), ag('main', 'idle'), ag('main', 'done'),
    ag('sub', 'working'), ag('sub', 'waiting'),
  ] } as unknown as OfficeSnapshot;
  it('conta só agentes principais', () => {
    expect(resumir('Maria', 'aberto', snap, 99)).toEqual({ nome: 'Maria', nivel: 'aberto', agentes: 5, trabalhando: 2, esperando: 1, atualizadoEm: 99 });
  });
  it('escritório vazio', () => {
    expect(resumir('Ana', 'discreto', snapshotVazio, 1)).toMatchObject({ agentes: 0, trabalhando: 0, esperando: 0 });
  });
});
