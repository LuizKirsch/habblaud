// Ponto de entrada do hub (bundle em dist/hub.js). Toda a configuração vem do ambiente.
import { resolve } from 'node:path';
import { criarServidorHub } from './http';
import { parseTokensPessoas } from './tokens';

const token = process.env.HUB_TOKEN ?? '';
// Sem token o hub ficaria aberto a qualquer um da rede: recusa subir em vez de assumir um padrão fraco.
if (token.length < 16) {
  console.error('HUB_TOKEN é obrigatório e precisa ter pelo menos 16 caracteres. O hub não vai subir sem ele.');
  process.exit(1);
}

// HUB_TOKENS liga o token por pessoa para publicar; HUB_TOKEN passa a ser só de visita. Vazio (o compose repassa
// `${HUB_TOKENS:-}`) mantém o modo antigo, para o hub no ar não mudar até o dono decidir.
let tokensPorNome: Map<string, string> | undefined;
const tokensBrutos = (process.env.HUB_TOKENS ?? '').trim();
if (tokensBrutos) {
  const r = parseTokensPessoas(tokensBrutos);
  if (!r.ok) {
    console.error(`HUB_TOKENS malformada: ${r.erro}. Formato: nome=token,nome2=token2. O hub não vai subir.`);
    process.exit(1);
  }
  // Se o token de visita publicasse por alguém, quem só visita assumiria o nome dessa pessoa.
  if ([...r.mapa.values()].includes(token)) {
    console.error('HUB_TOKEN (visita) não pode ser igual a um token de HUB_TOKENS. O hub não vai subir.');
    process.exit(1);
  }
  tokensPorNome = r.mapa;
}

const porta = Number(process.env.HUB_PORT ?? 4800);
if (!Number.isInteger(porta) || porta < 0 || porta > 65535) {
  console.error('HUB_PORT inválida.');
  process.exit(1);
}
const bind = process.env.HUB_BIND ?? '0.0.0.0';
const clienteDir = resolve(process.env.HUB_CLIENT_DIR ?? 'dist/client');

// Tetos por IP: atrás do portproxy do WSL (ou de NAT) todo o time chega com o mesmo IP, então o dono precisa poder
// afrouxar. Vazio usa o padrão do hub; 0 desliga o teto por IP (os tetos totais continuam).
function inteiroOpcional(nome: string): number | undefined {
  const bruto = (process.env[nome] ?? '').trim();
  if (!bruto) return undefined;
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < 0 || n > 100_000) {
    console.error(`${nome} inválida: use um inteiro de 0 a 100000 (0 = sem limite por IP).`);
    process.exit(1);
  }
  return n;
}
const maxSsePorIp = inteiroOpcional('HUB_MAX_SSE_POR_IP');
const maxMudasPorIp = inteiroOpcional('HUB_MAX_MUDAS_POR_IP');

const hub = criarServidorHub({ token, clienteDir, tokensPorNome, maxSsePorIp, maxMudasPorIp });
hub.servidor.listen(porta, bind, () => {
  // O token nunca vai para o log.
  const modo = tokensPorNome
    ? `token por pessoa para publicar (${tokensPorNome.size} pessoas); HUB_TOKEN só para visitar`
    : 'token único (HUB_TOKEN) para visitar e publicar';
  console.log(`Hub no ar em ${bind}:${porta} (cliente em ${clienteDir}). Modo: ${modo}.`);
});

function encerrar(): void {
  hub.fechar();
  process.exit(0);
}
process.on('SIGTERM', encerrar);
process.on('SIGINT', encerrar);
