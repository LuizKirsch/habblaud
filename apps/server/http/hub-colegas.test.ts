import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { criarColegas, validarColegas } from './hub-colegas';

let srv: Server | undefined;
afterEach(() => void srv?.close());

async function hubFalso(h: (auth: string | undefined, res: import('node:http').ServerResponse) => void): Promise<NodeJS.ProcessEnv> {
  srv = createServer((req, res) => h(req.headers.authorization, res));
  await new Promise<void>((r) => srv!.listen(0, '127.0.0.1', r));
  const porta = (srv.address() as AddressInfo).port;
  return { HABBLAUD_HUB_URL: `http://127.0.0.1:${porta}`, HABBLAUD_HUB_TOKEN: 'segredo-xyz', HABBLAUD_HUB_NOME: 'Ana' };
}

describe('criarColegas', () => {
  it('desligado sem hub configurado', () => expect(criarColegas({})).toBeUndefined());

  it('sucesso: valida, manda o token ao hub e não o devolve', async () => {
    let auth: string | undefined;
    const env = await hubFalso((a, res) => {
      auth = a;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify([{ nome: 'Bia', agentes: 2 }, { nome: 'x', agentes: 1 }, { nome: 'Caio', agentes: -1 }]));
    });
    const r = await criarColegas(env)!();
    expect(auth).toBe('Bearer segredo-xyz');
    expect(r.pessoas).toEqual([{ nome: 'Bia', agentes: 2 }]);
    expect(r.eu).toBe('Ana');
    expect(r.indisponivel).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain('segredo');
  });

  it('401 vira indisponível, sem token na saída', async () => {
    const env = await hubFalso((_a, res) => void res.writeHead(401).end('segredo-xyz'));
    const r = await criarColegas(env)!();
    expect(r).toMatchObject({ pessoas: [], indisponivel: true });
    expect(JSON.stringify(r)).not.toContain('segredo');
  });

  it('lixo e redirecionamento viram indisponível', async () => {
    const env = await hubFalso((_a, res) => void res.end('não é json'));
    expect((await criarColegas(env)!()).indisponivel).toBe(true);
    srv!.close();
    const env2 = await hubFalso((_a, res) => void res.writeHead(302, { location: 'http://127.0.0.1:1/' }).end());
    expect((await criarColegas(env2)!()).indisponivel).toBe(true);
  });

  it('timeout vira indisponível e o resultado fica em cache por 5 s', async () => {
    let chamadas = 0;
    const env = await hubFalso(() => void chamadas++); // nunca responde
    let t = 0;
    const f = ((url: string, init: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(50) })) as typeof fetch;
    const colegas = criarColegas(env, f, () => t)!;
    expect((await colegas()).indisponivel).toBe(true);
    await colegas();
    expect(chamadas).toBe(1);
    t = 6000;
    await colegas();
    expect(chamadas).toBe(2);
    srv!.closeAllConnections();
  });
});

describe('validarColegas', () => {
  it('limita a 64 e rejeita o que não é array', () => {
    expect(validarColegas('x')).toEqual([]);
    expect(validarColegas(Array.from({ length: 100 }, () => ({ nome: 'Bia', agentes: 1 })))).toHaveLength(64);
  });
});
