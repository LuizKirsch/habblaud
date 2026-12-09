// O sorteio da aparência mora em packages/protocol/world/appearance-flat.ts; o módulo antigo só re-exporta (a regressão das 20
// sementes fica em packages/protocol/world/appearance-flat.test.ts).
import { describe, expect, it } from 'vitest';
import * as shared from '@habblaud/protocol/world/appearance-flat';
import { appearanceFromSeed, SKINS } from './appearance';

describe('apps/web/src/art/character/appearance', () => {
  it('re-exporta o sorteio e as cores de pele de packages/protocol/world', () => {
    expect(appearanceFromSeed).toBe(shared.appearanceFromSeed);
    expect(SKINS).toBe(shared.SKINS);
  });
});
