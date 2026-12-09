import { describe, expect, it } from 'vitest';
import { filtrarSnapshot } from '@habblaud/protocol/hub/filter';
import type { OfficeSnapshot } from '@habblaud/protocol/types';
import { validarSnapshot } from './snapshot';

const ativ = (id: string) => ({ id, kind: 'edit', icon: 'x', text: 'Editando a.ts', detail: 'a.ts', tool: 'Edit', at: 5, durationMs: 3, error: true });
const original = {
  rev: 3,
  serverTime: 10,
  rooms: [
    { id: '/home/ana/proj', name: 'proj', path: '/home/ana/proj', slot: 0, seed: 1, createdAt: 1, effect: { kind: 'party', text: 'PR #1 mergeado!', at: 1, until: 2, agentId: 'c:1' } },
  ],
  agents: [
    {
      id: 'c:1', kind: 'main', roomId: '/home/ana/proj', name: 'Marina', look: 'f', role: 'Agente principal', title: 'T', sessionId: 'real-sess', account: '.claude',
      status: 'waiting', waitingFor: 'aprovar', activity: ativ('a1'), recent: [ativ('a2')], tasks: [{ id: 't1', title: 'x', status: 'pending', activeForm: 'Fazendo' }],
      shells: [{ id: 's1', label: 'npm', startedAt: 1, background: true, kind: 'shell', command: 'npm t' }], model: 'm', gitBranch: 'main', permissionMode: 'x',
      startedAt: 1, lastEventAt: 2, statusSince: 3, stats: { toolCalls: 1, tokensIn: 2, tokensOut: 3, subagents: 0, costUSD: 1.5 }, seed: 9,
      parts: { skin: '#aabbcc' }, custom: true, permission: { tool: 'Bash' }, canMessage: true,
    },
    { id: 'c:2', kind: 'sub', parentId: 'c:1', roomId: '/home/ana/proj', name: 'Beto', look: 'm', role: 'Explore', sessionId: 's', account: '.claude', status: 'working', recent: [], tasks: [], startedAt: 1, lastEventAt: 1, statusSince: 1, stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 }, seed: 2, background: true },
  ],
  accounts: [
    { id: '.claude', short: 'C', name: 'Conta C', email: 'a@b.com', organization: 'Org', plan: 'Max', color: '#112233', configDir: '/home/ana/.claude', sessions: 2, usageStatus: 'ok', usage: { source: 'cache', fetchedAt: 1, fiveHour: { utilization: 10, resetsAt: 5 }, noQuota: true } },
  ],
  meta: { demo: false, sources: [], startedAt: 1, version: '1.2.3' },
} as unknown as OfficeSnapshot;

const real = (nivel: 'discreto' | 'status' | 'aberto') => filtrarSnapshot(original, { nivel, pessoa: 'ana' });
const clone = () => JSON.parse(JSON.stringify(real('aberto')));

describe('validarSnapshot', () => {
  it.each(['discreto', 'status', 'aberto'] as const)('snapshot real do filtro (%s) passa idêntico', (nivel) => {
    const s = real(nivel);
    expect(s.agents.length).toBeGreaterThan(0);
    expect(validarSnapshot(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it('remove campos extras em todos os níveis da árvore', () => {
    const s = clone();
    s.extra = 1;
    s.meta.terminal = true;
    s.rooms[0].path2 = 'x';
    s.agents[0].permission = { a: 1 };
    s.agents[0].canMessage = true;
    s.agents[0].activity.questions = [];
    s.agents[0].stats.x = 1;
    s.accounts[0].email = 'a@b.com';
    s.accounts[0].configDir = '/home/ana/.claude';
    s.accounts[0].usage.fiveHour.y = 1;
    const v = validarSnapshot(s)!;
    expect(v).toEqual(real('aberto'));
    expect(JSON.stringify(v)).not.toContain('a@b.com');
  });

  it.each([
    ['agente nulo', (s: any) => (s.agents = [null])],
    ['sala nula', (s: any) => (s.rooms = [null])],
    ['agents não é array', (s: any) => (s.agents = {})],
    ['tipo errado', (s: any) => (s.agents[0].stats.toolCalls = '1')],
    ['número infinito', (s: any) => (s.rev = null)],
    ['enum inválido', (s: any) => (s.agents[0].status = 'hacker')],
    ['roomId inexistente', (s: any) => (s.agents[0].roomId = 'sala-999')],
    ['id de sala repetido', (s: any) => s.rooms.push({ ...s.rooms[0] })],
    ['string enorme', (s: any) => (s.agents[0].name = 'x'.repeat(100_000))],
    ['agentes demais', (s: any) => (s.agents = Array.from({ length: 501 }, () => s.agents[0]))],
    ['recent demais', (s: any) => (s.agents[0].recent = Array.from({ length: 31 }, () => s.agents[0].recent[0]))],
    ['sem meta', (s: any) => delete s.meta],
  ])('rejeita: %s', (_nome, quebrar) => {
    const s = clone();
    quebrar(s);
    expect(validarSnapshot(s)).toBeUndefined();
  });

  it('nunca lança com entrada hostil', () => {
    const getter = { get rooms(): never { throw new Error('boom'); } };
    for (const x of [undefined, null, 1, 'x', [], [null], () => 1, getter, Object.create(null), new Proxy({}, { get: () => { throw new Error('p'); } })]) {
      expect(validarSnapshot(x)).toBeUndefined();
    }
  });

  it('__proto__ no JSON não polui nada', () => {
    const texto = JSON.stringify(clone()).replace('{"rev"', '{"__proto__":{"polu":1},"rev"').replace('"skin"', '"__proto__":{"polu":1},"skin"');
    const v = validarSnapshot(JSON.parse(texto))!;
    expect(v).toBeDefined();
    expect(({} as any).polu).toBeUndefined();
    expect((v as any).polu).toBeUndefined();
    expect(Object.keys(v.agents[0].parts!)).toEqual(['skin']);
  });
});
