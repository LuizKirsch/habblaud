// Ponto de entrada do hub (bundle em dist/hub.js). Toda a configuração vem do ambiente.
import { resolve } from 'node:path';
import { criarServidorHub } from './http';

const token = process.env.HUB_TOKEN ?? '';
// Sem token o hub ficaria aberto a qualquer um da rede: recusa subir em vez de assumir um padrão fraco.
if (token.length < 16) {
  console.error('HUB_TOKEN é obrigatório e precisa ter pelo menos 16 caracteres. O hub não vai subir sem ele.');
  process.exit(1);
}

const porta = Number(process.env.HUB_PORT ?? 4800);
if (!Number.isInteger(porta) || porta < 0 || porta > 65535) {
  console.error('HUB_PORT inválida.');
  process.exit(1);
}
const bind = process.env.HUB_BIND ?? '0.0.0.0';
const clienteDir = resolve(process.env.HUB_CLIENT_DIR ?? 'dist/client');

const hub = criarServidorHub({ token, clienteDir });
hub.servidor.listen(porta, bind, () => {
  // O token nunca vai para o log.
  console.log(`Hub no ar em ${bind}:${porta} (cliente em ${clienteDir}).`);
});

function encerrar(): void {
  hub.fechar();
  process.exit(0);
}
process.on('SIGTERM', encerrar);
process.on('SIGINT', encerrar);
