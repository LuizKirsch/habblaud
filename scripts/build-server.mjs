// Empacota o servidor (TypeScript) em um único arquivo ESM em dist/server e grava dist/build.json (commit e "cópia
// modificada", ver scripts/build-info.mjs).
import { build } from 'esbuild';
import { writeBuildInfo } from './build-info.mjs';

await build({
  entryPoints: ['apps/server/index.ts'],
  outfile: 'dist/server/index.js',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  // Pacotes do npm ficam de fora (o servidor só usa os opcionais, como node-pty); os do workspace (@habblaud/*) são
  // TypeScript cru e entram no bundle.
  plugins: [{
    name: 'externos-menos-workspace',
    setup: (b) => b.onResolve({ filter: /^[^./]/ }, (a) => (a.path.startsWith('@habblaud/') ? undefined : { path: a.path, external: true })),
  }],
  sourcemap: true,
  logLevel: 'info',
});

const info = writeBuildInfo('dist/build.json');
console.log(`  dist/build.json  ${info.commit === 'unknown' ? 'unknown' : info.commit.slice(0, 12)}${info.dirty ? ' (dirty)' : ''}`);
