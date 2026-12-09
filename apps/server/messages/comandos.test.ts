// Comandos pelas mensagens do escritório (opt-in HABBLAUD_MENSAGENS_COMANDOS): leitura da variável, uma linha só,
// tamanho, lista de permitidos e o efeito em parseSend (desligado = como antes).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { COMANDO_MAX, COMANDOS_PADRAO, comandosPermitidos, ehComando, parseComando, recusaComando } from './comandos';
import { createMessageRoutes } from './http';
import { InvalidRequest, parseSend, type MessageRegistry } from './registry';

const PADRAO = new Set(COMANDOS_PADRAO);

describe('comandosPermitidos (HABBLAUD_MENSAGENS_COMANDOS)', () => {
  it('desligado por padrão, com "0"/"off" e com lista inválida', () => {
    for (const v of [undefined, '', '  ', '0', 'false', 'off', 'no', 'não', 'compact,rm -rf', '!ls', ',,'])
      expect(comandosPermitidos(v), String(v)).toBeUndefined();
  });

  it('"1"/"on" = lista padrão; uma lista = só ela (com ou sem barra, sem diferença de caixa)', () => {
    expect(comandosPermitidos('1')).toEqual(PADRAO);
    expect(comandosPermitidos('on')).toEqual(PADRAO);
    expect(comandosPermitidos(' /Compact , model ')).toEqual(new Set(['compact', 'model']));
  });

  it('a lista padrão não tem nada que rode shell, instale ou mexa em permissão', () => {
    for (const n of ['bash', 'install', 'install-github-app', 'permissions', 'hooks', 'mcp', 'plugin', 'config', 'init', 'login'])
      expect(PADRAO.has(n), n).toBe(false);
  });
});

describe('recusaComando', () => {
  it('comando permitido, com ou sem argumentos: passa', () => {
    expect(recusaComando('/compact', PADRAO)).toBeUndefined();
    expect(recusaComando('  /compact foca no PR aberto ', PADRAO)).toBeUndefined();
    expect(recusaComando('/MODEL sonnet', PADRAO)).toBeUndefined();
    expect(parseComando('  /compact foca no PR ')).toEqual({ nome: 'compact', args: 'foca no PR' });
  });

  it('não permitido ou inválido: recusa clara, com a lista', () => {
    expect(recusaComando('/install-github-app', PADRAO)).toMatch(/\/install-github-app.*\/compact/);
    expect(recusaComando('/bash ls', PADRAO)).toMatch(/permitid/);
    expect(recusaComando('/', PADRAO)).toMatch(/\/nome/);
    expect(recusaComando('/../etc', PADRAO)).toMatch(/\/nome/);
  });

  it('quebra de linha (ou outro controle) recusa, mesmo com o primeiro comando permitido', () => {
    for (const t of ['/compact\n/install-github-app', '/compact\r/bash', '/compact\u2028x', '/compact\tx'])
      expect(recusaComando(t, PADRAO), JSON.stringify(t)).toMatch(/uma linha/);
    // quebra só nas pontas some com o trim: continua um comando de uma linha
    expect(recusaComando('/compact\n', PADRAO)).toBeUndefined();
  });

  it('comprimento: até COMANDO_MAX passa, um a mais recusa', () => {
    const base = '/compact ';
    expect(recusaComando(base + 'x'.repeat(COMANDO_MAX - base.length), PADRAO)).toBeUndefined();
    expect(recusaComando(base + 'x'.repeat(COMANDO_MAX - base.length + 1), PADRAO)).toMatch(/500/);
  });

  it('ehComando como o Claude Code decide (espaço antes conta)', () => {
    expect(ehComando('  /compact')).toBe(true);
    expect(ehComando('roda /compact')).toBe(false);
  });
});

describe('parseSend com comandos', () => {
  const corpo = (text: string) => ({ agentId: 'a1', text });

  it('opt-in desligado: "/..." segue como no oficial (o plugin manda pelo command.run)', () => {
    expect(parseSend(corpo('/bash\nrm'), undefined)).toEqual({ agentId: 'a1', text: '/bash\nrm', attachments: [] });
  });

  it('ligado: permitido passa intacto; não permitido, quebra e comprimento viram 400', () => {
    expect(parseSend(corpo('/compact'), PADRAO)).toEqual({ agentId: 'a1', text: '/compact', attachments: [] });
    expect(() => parseSend(corpo('/install-github-app'), PADRAO)).toThrow(InvalidRequest);
    expect(() => parseSend(corpo('/compact\n/bash'), PADRAO)).toThrow(InvalidRequest);
    expect(() => parseSend(corpo(`/compact ${'x'.repeat(COMANDO_MAX)}`), PADRAO)).toThrow(InvalidRequest);
    // texto comum não é afetado
    expect(parseSend(corpo('linha 1\nlinha 2'), PADRAO).text).toBe('linha 1\nlinha 2');
  });
});

describe('POST /api/messages pelo acesso remoto', () => {
  const antes = process.env.HABBLAUD_MENSAGENS_COMANDOS;
  let server: http.Server | undefined;
  afterEach(async () => {
    if (antes === undefined) delete process.env.HABBLAUD_MENSAGENS_COMANDOS;
    else process.env.HABBLAUD_MENSAGENS_COMANDOS = antes;
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  /** As rotas de verdade com toda requisição tratada como remota e um registro que só conta as mensagens aceitas. */
  async function post(text: string): Promise<{ status: number; sent: number }> {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    let sent = 0;
    const registry = { send: () => (sent++, { message: { id: 'm1' } }) } as unknown as MessageRegistry;
    const routes = createMessageRoutes(registry, undefined, undefined, () => true);
    server = http.createServer((req, res) => routes(req, res, '/api/messages'));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'a1', text }),
    });
    return { status: res.status, sent };
  }

  it('comando pela porta remota = 403 e nada entra na fila; texto comum passa', async () => {
    process.env.HABBLAUD_MENSAGENS_COMANDOS = '1';
    expect(await post('/compact')).toEqual({ status: 403, sent: 0 });
    expect(await post('oi')).toEqual({ status: 201, sent: 1 });
  });

  it('desligado aqui também = 403 (o plugin pode estar com o dele ligado e não sabe de onde veio)', async () => {
    delete process.env.HABBLAUD_MENSAGENS_COMANDOS;
    expect(await post('  /compact')).toEqual({ status: 403, sent: 0 });
  });
});
