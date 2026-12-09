// Validação de borda do snapshot que o coletor manda ao hub. O filtro roda no PC de cada pessoa, mas o hub não pode
// confiar nisso: um coletor modificado (ou um bug) mandaria e-mail de conta, sessionId real ou `permission` direto ao
// navegador, e `agents: [null]` derrubaria as rotas de leitura. Por isso o objeto é RECONSTRUÍDO aqui, campo a campo,
// só com a forma que `filtrarSnapshot` emite (lista de permitidos): campo desconhecido é descartado; estrutura
// quebrada (tipo errado, excesso, sala inexistente) rejeita o snapshot inteiro.
import { PART_KEYS, type AppearanceParts } from '@habblaud/protocol/appearance';
import type {
  AccountInfo,
  AccountUsage,
  Activity,
  ActivityKind,
  AgentInfo,
  AgentStats,
  AgentStatus,
  OfficeSnapshot,
  RoomInfo,
  ShellJob,
  TaskItem,
  UsageWindow,
} from '@habblaud/protocol/types';

// Tetos folgados em relação ao que o filtro emite (recent 30, tasks 50, shells 20); o limite de bytes da mensagem
// já existe no protocolo, estes cortam a quantidade de objetos.
const MAX = { salas: 200, agentes: 500, contas: 50, recent: 30, tarefas: 50, shells: 20 } as const;

const STATUS: readonly AgentStatus[] = ['working', 'waiting', 'idle', 'shell', 'done', 'offline'];
// Cópia de KINDS do filtro (não exportada lá): se o tipo ganhar valor novo, o teste com snapshot real acusa.
const KINDS: readonly ActivityKind[] = [
  'prompt', 'think', 'respond', 'read', 'search', 'edit', 'write', 'run', 'test', 'git', 'web', 'browser', 'plan', 'delegate',
  'communicate', 'ask', 'mcp', 'skill', 'wait', 'error', 'compact', 'done', 'other',
];

class Invalido extends Error {}
const falha = (): never => {
  throw new Invalido();
};

type Reg = Record<string, unknown>;
// Objeto simples. Lê com `in`-seguro: getter que lança cai no catch do chamador.
const reg = (v: unknown): Reg => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Reg) : falha());
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) && v.length <= max ? v : falha());
const str = (v: unknown, max: number): string => (typeof v === 'string' && v.length <= max ? v : falha());
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : falha());
const em = <T extends string>(v: unknown, ok: readonly T[]): T => ((ok as readonly unknown[]).includes(v) ? (v as T) : falha());
const bool = (v: unknown): boolean => (typeof v === 'boolean' ? v : falha());
// Campo opcional: ausente passa (undefined); presente é validado.
const opc = <T>(v: unknown, f: (x: unknown) => T): T | undefined => (v === undefined ? undefined : f(v));

function atividade(x: unknown): Activity {
  const o = reg(x);
  const out: Activity = { id: str(o.id, 64), kind: em(o.kind, KINDS), icon: str(o.icon, 32), text: str(o.text, 300), at: num(o.at) };
  const detail = opc(o.detail, (v) => str(v, 400));
  if (detail !== undefined) out.detail = detail;
  const tool = opc(o.tool, (v) => str(v, 120));
  if (tool !== undefined) out.tool = tool;
  const duracao = opc(o.durationMs, num);
  if (duracao !== undefined) out.durationMs = duracao;
  if (o.error === true) out.error = true;
  return out;
}

function tarefa(x: unknown): TaskItem {
  const o = reg(x);
  const out: TaskItem = { id: str(o.id, 64), title: str(o.title, 300), status: em(o.status, ['pending', 'in_progress', 'completed'] as const) };
  const ativa = opc(o.activeForm, (v) => str(v, 300));
  if (ativa !== undefined) out.activeForm = ativa;
  return out;
}

function shell(x: unknown): ShellJob {
  const o = reg(x);
  const out: ShellJob = {
    id: str(o.id, 64),
    label: str(o.label, 200),
    startedAt: num(o.startedAt),
    background: bool(o.background),
    kind: em(o.kind, ['shell', 'monitor'] as const),
  };
  const comando = opc(o.command, (v) => str(v, 400));
  if (comando !== undefined) out.command = comando;
  return out;
}

function stats(x: unknown): AgentStats {
  const o = reg(x);
  const out: AgentStats = { toolCalls: num(o.toolCalls), tokensIn: num(o.tokensIn), tokensOut: num(o.tokensOut), subagents: num(o.subagents) };
  for (const k of ['costUSD', 'linesAdded', 'linesRemoved'] as const) {
    const v = opc(o[k], num);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function pecas(x: unknown): AppearanceParts {
  const o = reg(x);
  const out: Record<string, string> = {};
  // Chaves fixas de PART_KEYS: uma chave "__proto__" do JSON nunca é lida nem copiada.
  for (const k of PART_KEYS) {
    const v = opc(o[k], (s) => str(s, 24));
    if (v !== undefined) out[k] = v;
  }
  return out as AppearanceParts;
}

function sala(x: unknown): RoomInfo {
  const o = reg(x);
  const out: RoomInfo = { id: str(o.id, 128), name: str(o.name, 120), path: str(o.path, 300), slot: num(o.slot), seed: num(o.seed), createdAt: num(o.createdAt) };
  if (o.effect !== undefined) {
    const e = reg(o.effect);
    out.effect = { kind: em(e.kind, ['party', 'alarm'] as const), text: str(e.text, 200), at: num(e.at), until: num(e.until) };
    const agente = opc(e.agentId, (v) => str(v, 128));
    if (agente !== undefined) out.effect.agentId = agente;
  }
  return out;
}

function agente(x: unknown, salas: ReadonlySet<string>): AgentInfo {
  const o = reg(x);
  const roomId = str(o.roomId, 128);
  if (!salas.has(roomId)) falha();
  const out: AgentInfo = {
    id: str(o.id, 128),
    kind: em(o.kind, ['main', 'sub'] as const),
    roomId,
    name: str(o.name, 120),
    look: em(o.look, ['f', 'm'] as const),
    role: str(o.role, 120),
    sessionId: str(o.sessionId, 128),
    account: str(o.account, 128),
    status: em(o.status, STATUS),
    recent: arr(o.recent, MAX.recent).map(atividade),
    tasks: arr(o.tasks, MAX.tarefas).map(tarefa),
    startedAt: num(o.startedAt),
    lastEventAt: num(o.lastEventAt),
    statusSince: num(o.statusSince),
    stats: stats(o.stats),
    seed: num(o.seed),
  };
  if (o.provider === 'codex') out.provider = 'codex';
  const pai = opc(o.parentId, (v) => str(v, 128));
  if (pai !== undefined) out.parentId = pai;
  const titulo = opc(o.title, (v) => str(v, 300));
  if (titulo !== undefined) out.title = titulo;
  const espera = opc(o.waitingFor, (v) => str(v, 300));
  if (espera !== undefined) out.waitingFor = espera;
  if (o.activity !== undefined) out.activity = atividade(o.activity);
  if (o.shells !== undefined) out.shells = arr(o.shells, MAX.shells).map(shell);
  const modelo = opc(o.model, (v) => str(v, 120));
  if (modelo !== undefined) out.model = modelo;
  const branch = opc(o.gitBranch, (v) => str(v, 200));
  if (branch !== undefined) out.gitBranch = branch;
  if (o.parts !== undefined) out.parts = pecas(o.parts);
  if (o.custom === true) out.custom = true;
  if (o.background === true) out.background = true;
  // Fora de propósito: permission, permissionMode, canMessage (dão ação ou revelam o ambiente local).
  return out;
}

function janela(x: unknown): UsageWindow {
  const o = reg(x);
  const out: UsageWindow = { utilization: num(o.utilization) };
  const r = opc(o.resetsAt, num);
  if (r !== undefined) out.resetsAt = r;
  return out;
}

function conta(x: unknown): AccountInfo {
  const o = reg(x);
  // email, organization e configDir nunca passam: configDir sai sempre vazio, como no filtro.
  const out: AccountInfo = {
    id: str(o.id, 64),
    short: str(o.short, 8),
    name: str(o.name, 60),
    color: str(o.color, 16),
    configDir: '',
    sessions: num(o.sessions),
    usageStatus: em(o.usageStatus, ['ok', 'stale', 'disabled'] as const),
  };
  if (o.provider === 'codex') out.provider = 'codex';
  const plano = opc(o.plan, (v) => str(v, 20));
  if (plano !== undefined) out.plan = plano;
  if (o.usage !== undefined) {
    const u = reg(o.usage);
    const uso: AccountUsage = { source: em(u.source, ['cache', 'statusline', 'codex'] as const), fetchedAt: num(u.fetchedAt) };
    for (const k of ['fiveHour', 'sevenDay', 'sevenDayOpus', 'sevenDaySonnet'] as const) {
      if (u[k] !== undefined) uso[k] = janela(u[k]);
    }
    if (u.noQuota === true) uso.noQuota = true;
    out.usage = uso;
  }
  return out;
}

/**
 * Reconstrói o snapshot recebido do coletor só com a forma que o filtro emite. Devolve `undefined` (descartar o
 * snapshot inteiro) se algo estiver fora do formato. Nunca lança.
 */
export function validarSnapshot(entrada: unknown): OfficeSnapshot | undefined {
  try {
    const o = reg(entrada);
    const m = reg(o.meta);
    const rooms = arr(o.rooms, MAX.salas).map(sala);
    const ids = new Set(rooms.map((r) => r.id));
    if (ids.size !== rooms.length) return undefined;
    const agents = arr(o.agents, MAX.agentes).map((a) => agente(a, ids));
    const idsAgentes = new Set(agents.map((a) => a.id));
    if (idsAgentes.size !== agents.length) return undefined;
    // Pai que não existe: o filtro já remove; aqui só evita referência solta no cliente.
    for (const a of agents) if (a.parentId !== undefined && !idsAgentes.has(a.parentId)) delete a.parentId;
    return {
      rev: num(o.rev),
      serverTime: num(o.serverTime),
      rooms,
      agents,
      accounts: arr(o.accounts, MAX.contas).map(conta),
      // `sources` sai sempre vazio (o filtro também não envia fontes locais).
      meta: { demo: false, sources: [], startedAt: num(m.startedAt), version: str(m.version, 32) },
    };
  } catch {
    return undefined;
  }
}
