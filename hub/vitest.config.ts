import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Raiz do repositório: os testes do hub importam ../shared/hub, então o vitest precisa enxergar a árvore inteira.
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  test: {
    include: ['hub/src/**/*.test.ts'],
    environment: 'node',
  },
});
