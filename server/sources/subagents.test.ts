import { describe, expect, it } from 'vitest';
import { PENDING_TOOL_TIMEOUT_MS, concludedByIdle, parseSubagentMeta } from './subagents';

describe('teammate de agent team', () => {
  it('meta com taskKind in_process_teammate marca teammate', () => {
    expect(parseSubagentMeta('{"agentType":"qa","taskKind":"in_process_teammate"}')?.teammate).toBe(true);
    expect(parseSubagentMeta('{"agentType":"Explore"}')?.teammate).toBeUndefined();
  });

  it('teammate esperando mensagem depois do end_turn continua; subagente comum conclui', () => {
    const base = { now: 60_000, lastWriteAt: 0, ended: true, pendingTool: false };
    expect(concludedByIdle(base)).toBe(true);
    expect(concludedByIdle({ ...base, teammate: true })).toBe(false);
    expect(concludedByIdle({ ...base, teammate: true, now: PENDING_TOOL_TIMEOUT_MS })).toBe(true);
  });

  it('teammate que aprovou o encerramento sai na hora', () => {
    expect(concludedByIdle({ now: 1, lastWriteAt: 0, ended: false, pendingTool: true, teammate: true, shutdown: true })).toBe(true);
  });
});
