import { describe, expect, it } from 'vitest';
import { andarUrl } from './time-menu';

describe('andarUrl', () => {
  it('codifica o nome no caminho e em ?p=', () => {
    expect(andarUrl('http://10.0.0.5:4800/', 'Ana Lúcia/x')).toBe('http://10.0.0.5:4800/v/Ana%20L%C3%BAcia%2Fx?p=Ana%20L%C3%BAcia%2Fx');
  });
});
