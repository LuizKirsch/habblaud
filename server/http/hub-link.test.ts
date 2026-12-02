import { describe, expect, it } from 'vitest';
import { hubUrlParaCliente } from './hub-link';

const base = { HABBLAUD_HUB_URL: 'ws://10.0.0.5:4800', HABBLAUD_HUB_TOKEN: 'segredo-123', HABBLAUD_HUB_NOME: 'Ana' };

describe('hubUrlParaCliente', () => {
  it('sem hub configurado não devolve nada', () => {
    expect(hubUrlParaCliente({})).toBeUndefined();
    expect(hubUrlParaCliente({ HABBLAUD_HUB_URL: 'http://x:4800' })).toBeUndefined(); // sem token e nome
  });
  it('devolve a origem em http(s), sem caminho do coletor e sem token', () => {
    expect(hubUrlParaCliente(base)).toBe('http://10.0.0.5:4800/');
    expect(hubUrlParaCliente({ ...base, HABBLAUD_HUB_URL: 'https://hub.exemplo.com/' })).toBe('https://hub.exemplo.com/');
    expect(hubUrlParaCliente(base)).not.toContain('segredo');
  });
});
