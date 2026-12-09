// Empacota o hub (TypeScript, com @habblaud/protocol) em um único arquivo ESM em dist/hub.js. Só o `ws` fica de fora:
// ele é a única dependência de runtime, instalada em node_modules pelo Dockerfile.
// esbuild vem da raiz do repositório: o hub não tem devDependency própria para ele.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url));
const { build } = createRequire(import.meta.url)('../../node_modules/esbuild');

await build({
  absWorkingDir: aqui,
  entryPoints: [join(aqui, 'src/index.ts')],
  outfile: join(aqui, 'dist/hub.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['ws'],
  sourcemap: true,
  logLevel: 'info',
});
