import { describe, expect, it } from 'vitest';
import { andarUrl } from './time-menu';

describe('andarUrl', () => {
  it('aponta para a rota local, com o nome codificado em ?p=', () => {
    expect(andarUrl('Ana Lúcia/x')).toBe('/api/time/abrir?p=Ana%20L%C3%BAcia%2Fx');
  });
  it('sem nome abre o prédio', () => expect(andarUrl()).toBe('/api/time/abrir'));
});
