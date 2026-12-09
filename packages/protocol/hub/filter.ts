// Filtro de privacidade do Habblaud Hub: o ÚNICO lugar que decide o que do escritório local sai para o hub do time.
// Puro (sem Node nem DOM). O uplink (apps/server/hub/uplink.ts) só envia o que sai daqui.
//
// Lista de PERMITIDOS, nunca de bloqueados: cada objeto de saída é montado campo a campo, lendo do original só o que
// foi liberado. Nada de `{ ...original }` nem de apagar campos: um campo novo em AgentInfo/RoomInfo/OfficeSnapshot no
// futuro simplesmente não sai até alguém liberá-lo aqui. Todo valor lido é revalidado (tipo, enum), porque o tipo
// TypeScript não garante nada em tempo de execução.
//
// Ids: o id da sala hoje é o cwd normalizado, o do agente "<conta>:<pid>" (com o nome da pasta da conta), o da
// atividade carrega o id do agente. Tudo isso vira id OPACO por uma tabela por pessoa (ordem de chegada: sala-1,
// fulano:1, ...). Escolhemos tabela em vez de hash porque um hash do cwd ou de "<conta>:<pid>" é atacável por
// dicionário (o hub conhece a pessoa e pode testar caminhos e pids prováveis); um contador não carrega nada do
// original. As tabelas ficam num Map indexado pela pessoa: o mesmo agente mantém o id entre chamadas para a mesma
// pessoa, e pessoas diferentes nunca compartilham numeração. As sementes visuais (hash32 do id real) são
// recalculadas a partir do id opaco pelo mesmo motivo.
import { hash32 } from '../hash';
import { PART_KEYS, type AppearanceParts } from '../appearance';
import type {
  AccountInfo,
  AccountUsage,
  Activity,
  ActivityKind,
  AgentInfo,
  AgentStats,
  AgentStatus,
  OfficeSnapshot,
  RoomInfo,
  ShellJob,
  TaskItem,
  UsageWindow,
} from '../types';
import type { Nivel } from './protocol';

// ---------------------------------------------------------------------------------------------------------------
// Segredos e caminhos

const MASCARA = '***';

// Todas as regex abaixo têm custo LINEAR no tamanho do texto, porque rodam na thread principal do Habblaud pessoal
// sobre texto que vem de ferramentas (saída de comando, títulos): uma regex quadrática trava o servidor com 40 KB.
// Regras usadas: quantificador repetido só com teto ({0,40}) ou no fim do padrão (onde não há retrocesso que falhe);
// onde o começo do padrão pertence à mesma classe do resto, um lookbehind garante que a tentativa só começa no início
// da sequência (sem isso, cada posição de uma sequência longa varre a sequência inteira de novo).

// Nomes de chave que denunciam um segredo. Casam também dentro de nomes maiores (GITHUB_TOKEN, db_password, x-api-key).
// "pass" e "pw" sozinhos só como palavra (DB_PASS, PW=), senão "passo:", "compass=" e "bypass=" perderiam o valor.
const CHAVES =
  'token|secret|password|passwd|passphrase|(?<![a-z])pass(?![a-z])|(?<![a-z])pw(?![a-z])|pwd|senha|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth|authorization|credential|cookie|session';

// Valor de chave=valor. Entre aspas aceita \" escapado e, sem a aspa de fechamento (texto cortado), mascara até o teto.
const VALOR = `("(?:[^"\\\\]|\\\\.){0,300}"?|'(?:[^'\\\\]|\\\\.){0,300}'?|[^\\s"',;&}]+)`;

// Senha passada em flag de comando: [comandos, flag]. Sem a flag i: "mysql -P" é a porta, "zip -p" não é senha.
const FLAGS_SENHA: ReadonlyArray<[string, string]> = [
  ['mysql|mysqldump|mariadb|sshpass|7za?|docker\\s+login|podman\\s+login', '-p'],
  ['zip|unzip', '-P'],
  ['openssl', '-[kK]'],
];

const PADROES: ReadonlyArray<[RegExp, string | ((m: string, ...g: string[]) => string)]> = [
  // Bloco de chave privada inteiro (ou até o fim, se o texto foi cortado no meio do bloco).
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, MASCARA],
  // Credencial embutida em URL (scheme://usuario:senha@host).
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@:]{1,128}:[^\s/@]{1,256}@/gi, `$1${MASCARA}@`],
  // "Bearer xyz" / "Basic xyz" antes do par chave/valor, senão "Authorization: Bearer" mascararia só a palavra Bearer.
  [/\b(bearer|basic)\s+[^\s"']+/gi, `$1 ${MASCARA}`],
  // Qualquer esquema depois de Authorization ("Token xyz", "Digest xyz"): o par chave/valor abaixo só pegaria a palavra.
  [/\b(authorization["']?\s*[:=]\s*["']?)([A-Za-z0-9-]{1,30})\s+[^\s"']+/gi, `$1$2 ${MASCARA}`],
  // chave=valor, chave: valor, "chave": "valor". O prefixo da chave (GITHUB_ de GITHUB_TOKEN) fica fora do casamento:
  // não é mascarado de qualquer jeito, e sem ele o padrão só começa onde há uma chave.
  [new RegExp(`((?:${CHAVES})[A-Za-z0-9_.-]{0,40}["']?\\s*[:=]\\s*)${VALOR}`, 'gi'), (_m, chave: string) => `${chave}${MASCARA}`],
  // Linguagem natural: "a senha é X", "senha do banco é X", "password is X". Sem "e" sem acento ("senha e usuário").
  [/\b((?:senha|password|passwd)(?:\s+d[aoe]s?\s+[^\s]{1,30})?\s+(?:é|eh|era|is|was)\s+)("[^"\n]{0,300}"?|'[^'\n]{0,300}'?|[^\s"',;]+)/gi, `$1${MASCARA}`],
  // --chave valor (flag de linha de comando). Só com "--": "chave valor" solto pegaria texto comum ("Editando auth.ts").
  [
    new RegExp(`(?<![A-Za-z0-9_-])(--[A-Za-z0-9_-]{0,40}(?:${CHAVES})[A-Za-z0-9_-]{0,40}\\s+)("[^"]{0,300}"?|'[^']{0,300}'?|[^\\s"']+)`, 'gi'),
    (_m, chave: string) => `${chave}${MASCARA}`,
  ],
  // Senha colada na flag ("mysql -uroot -pSegredo", "sshpass -p Segredo", "docker login -p X", "zip -P X", "openssl -k X").
  ...FLAGS_SENHA.map(([cmds, flag]): [RegExp, string] => [new RegExp(`\\b(${cmds})\\b([^\\n]{0,200}?\\s${flag})\\s*[^\\s-]\\S*`, 'g'), `$1$2${MASCARA}`]),
  // Prefixos de chaves conhecidas.
  [/\b(?:sk|pk|rk)[-_](?:live_|test_|proj-|ant-)?[A-Za-z0-9_-]{8,}/g, MASCARA],
  [/\bgh[pousr]_[A-Za-z0-9]{10,}/g, MASCARA],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}/g, MASCARA],
  [/\bglpat-[A-Za-z0-9_-]{10,}/g, MASCARA],
  [/\bxox[a-z]-[A-Za-z0-9-]{6,}/gi, MASCARA],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{12,}/g, MASCARA],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, MASCARA],
  [/\bnpm_[A-Za-z0-9]{20,}/g, MASCARA],
  [/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*)?/g, MASCARA],
  // E-mail (dado pessoal, e "usuario@host" de ssh/git junto).
  [/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, MASCARA],
  // CPF e CNPJ (dado pessoal). Com pontuação, sempre. Só dígitos, apenas com a palavra cpf/cnpj logo antes: 11 ou 14
  // dígitos soltos também são telefone, pedido, código de barras, e mascarar todos estragaria o nível aberto.
  [/(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/g, MASCARA],
  [/(?<![\d.])\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?!\d)/g, MASCARA],
  [/\b(cpf|cnpj)\b([^\d\n]{0,20})\d{11,14}(?!\d)/gi, `$1$2${MASCARA}`],
  // Sequência longa de base64/hex. Exige um dígito: sem isso, caminhos e identificadores longos sem número
  // ("Modules/Financeiro/App/Services/...") virariam *** e o nível aberto perderia sentido. Um segredo aleatório de
  // 32+ caracteres sem nenhum dígito é raríssimo (ver riscos no relatório).
  [/[A-Za-z0-9+/=_-]{32,}/g, (m: string) => (/\d/.test(m) ? MASCARA : m)],
];

/** Mascara segredos conhecidos num texto livre (valor vira `***`). Na dúvida, mascara. */
export function mascararSegredos(texto: string): string {
  let saida = texto;
  for (const [re, troca] of PADROES) saida = saida.replace(re, troca as never);
  return saida;
}

// Diretório pessoal: /home/x, /Users/x, /mnt/c/Users/x (WSL), C:\Users\x (com \ ou /, simples ou dobrada), /root.
// Em Users o nome pode ter espaço ("C:\Users\Ana Souza"): vai até a próxima barra ou aspa. Custo: sem barra depois,
// o resto da frase também vira ~ (na dúvida, mascara).
const HOME = /(?:\/mnt\/[a-z])?\/home\/[^/\\\s"'`]+|(?:\/mnt\/[a-z]|\b[A-Za-z]:)?[\\/]{1,4}Users[\\/]{1,4}[^\\/"'`\n]+|\/root\b/gi;

// Pasta de conta com sufixo (~/.claude-conta2, ~/.codex-trabalho): o sufixo identifica a conta (é o AgentInfo.account).
const PASTA_CONTA = /\.(claude|codex)-[A-Za-z0-9_.-]+/gi;

// Folga além do tamanho final: as máscaras encurtam o texto (um bloco de chave vira ***), então é preciso texto além do
// teto para preencher a saída. Mais folga, mais custo; 1 KB cobre os segredos comuns.
const FOLGA = 1024;

/** Texto livre que vai ao hub: tira o diretório pessoal (o nome do usuário) e os segredos; corta o tamanho. */
function limpar(v: unknown, max = 300): string {
  if (typeof v !== 'string') return '';
  let texto = v;
  // Corta ANTES de mascarar: o custo das regex não depende do tamanho que a ferramenta mandou. O corte numa posição
  // qualquer pode deixar o começo de um segredo ("AKIAIOSF", curto demais para ser reconhecido) e o encurtamento das
  // máscaras puxaria esse pedaço para dentro da saída; por isso a última palavra, que pode estar partida, sai inteira.
  if (texto.length > max + FOLGA) {
    texto = texto.slice(0, max + FOLGA);
    const espaco = Math.max(texto.lastIndexOf(' '), texto.lastIndexOf('\n'), texto.lastIndexOf('\t'));
    if (espaco > 0) texto = texto.slice(0, espaco);
  }
  return mascararSegredos(texto.replace(HOME, '~').replace(PASTA_CONTA, '.$1-***')).slice(0, max);
}

const limparOpcional = (v: unknown, max?: number): string | undefined => (typeof v === 'string' && v ? limpar(v, max) : undefined);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const numOpcional = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const umDe = <T extends string>(v: unknown, permitidos: readonly T[], padrao: T): T =>
  (permitidos as readonly unknown[]).includes(v) ? (v as T) : padrao;
const lista = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
// Lê um campo de um objeto que pode nem ser objeto (entrada externa).
const campo = (o: unknown, k: string): unknown => (o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined);

// ---------------------------------------------------------------------------------------------------------------
// Ids opacos

// ponytail: cada tabela cresce com o que já foi visto (pids, atividades). Passou do teto, zera: os ids daquele tipo
// mudam uma vez (o cliente vê agentes "novos"), em troca de memória limitada num Habblaud que roda por semanas.
const TETO_TABELA = 20_000;

class Tabela {
  private readonly ids = new Map<string, number>();
  private proximo = 1;
  numero(original: string): number {
    let n = this.ids.get(original);
    if (n === undefined) {
      if (this.ids.size >= TETO_TABELA) this.ids.clear();
      n = this.proximo++;
      this.ids.set(original, n);
    }
    return n;
  }
}

interface Tabelas {
  sala: Tabela;
  agente: Tabela;
  sessao: Tabela;
  conta: Tabela;
  atividade: Tabela;
  tarefa: Tabela;
  shell: Tabela;
}

// Uma entrada por pessoa (na prática o uplink usa uma só); nada é compartilhado entre pessoas.
const porPessoa = new Map<string, Tabelas>();

function tabelasDe(pessoa: string): Tabelas {
  let t = porPessoa.get(pessoa);
  if (!t) {
    t = { sala: new Tabela(), agente: new Tabela(), sessao: new Tabela(), conta: new Tabela(), atividade: new Tabela(), tarefa: new Tabela(), shell: new Tabela() };
    porPessoa.set(pessoa, t);
  }
  return t;
}

// ---------------------------------------------------------------------------------------------------------------
// Construção campo a campo

const STATUS: readonly AgentStatus[] = ['working', 'waiting', 'idle', 'shell', 'done', 'offline'];
const KINDS: readonly ActivityKind[] = [
  'prompt', 'think', 'respond', 'read', 'search', 'edit', 'write', 'run', 'test', 'git', 'web', 'browser', 'plan', 'delegate',
  'communicate', 'ask', 'mcp', 'skill', 'wait', 'error', 'compact', 'done', 'other',
];

interface Contexto {
  nivel: Exclude<Nivel, 'fechado'>;
  pessoa: string;
  t: Tabelas;
}

// O prefixo do id de agente é o nome da pessoa: só caracteres seguros em URL (o cliente monta rotas com o id, sem
// "/"), e nunca "demo", que o cliente trata como demonstração (isDemoId, prefixo "demo:").
function prefixoPessoa(pessoa: string): string {
  const p = String(pessoa).replace(/[^A-Za-z0-9_-]/g, '_') || 'pessoa';
  return p.toLowerCase() === 'demo' ? `p_${p}` : p;
}

const idSala = (c: Contexto, original: unknown) => `sala-${c.t.sala.numero(String(original))}`;
const idAgente = (c: Contexto, original: unknown) => `${c.pessoa}:${c.t.agente.numero(String(original))}`;

function sala(c: Contexto, r: unknown): RoomInfo {
  const id = idSala(c, campo(r, 'id'));
  // Em discreto nem o nome do projeto sai: "Sala N" com o mesmo N do id opaco.
  const nome = c.nivel === 'discreto' ? `Sala ${id.slice(5)}` : limpar(campo(r, 'name'), 60) || `Sala ${id.slice(5)}`;
  const out: RoomInfo = { id, name: nome, path: nome, slot: num(campo(r, 'slot')), seed: hash32(`${c.pessoa}|${id}`), createdAt: num(campo(r, 'createdAt')) };
  const efeito = campo(r, 'effect');
  if (c.nivel === 'aberto' && efeito && typeof efeito === 'object') {
    const agenteEfeito = campo(efeito, 'agentId');
    out.effect = {
      kind: umDe(campo(efeito, 'kind'), ['party', 'alarm'] as const, 'party'),
      text: limpar(campo(efeito, 'text'), 80),
      at: num(campo(efeito, 'at')),
      until: num(campo(efeito, 'until')),
      ...(typeof agenteEfeito === 'string' ? { agentId: idAgente(c, agenteEfeito) } : {}),
    };
  }
  return out;
}

function atividade(c: Contexto, a: unknown): Activity {
  const out: Activity = {
    id: `act-${c.t.atividade.numero(String(campo(a, 'id')))}`,
    kind: umDe(campo(a, 'kind'), KINDS, 'other'),
    icon: limpar(campo(a, 'icon'), 8),
    text: limpar(campo(a, 'text'), 120),
    at: num(campo(a, 'at')),
  };
  const detalhe = limparOpcional(campo(a, 'detail'));
  if (detalhe) out.detail = detalhe;
  const ferramenta = limparOpcional(campo(a, 'tool'), 80);
  if (ferramenta) out.tool = ferramenta;
  const duracao = numOpcional(campo(a, 'durationMs'));
  if (duracao !== undefined) out.durationMs = duracao;
  if (campo(a, 'error') === true) out.error = true;
  // `questions` (opções do AskUserQuestion) fica de fora: texto longo e livre demais para o ganho.
  return out;
}

function tarefa(c: Contexto, t: unknown): TaskItem {
  const out: TaskItem = {
    id: `t-${c.t.tarefa.numero(String(campo(t, 'id')))}`,
    title: limpar(campo(t, 'title'), 120),
    status: umDe(campo(t, 'status'), ['pending', 'in_progress', 'completed'] as const, 'pending'),
  };
  const ativa = limparOpcional(campo(t, 'activeForm'), 120);
  if (ativa) out.activeForm = ativa;
  return out;
}

function shell(c: Contexto, s: unknown): ShellJob {
  const out: ShellJob = {
    id: `sh-${c.t.shell.numero(String(campo(s, 'id')))}`,
    label: limpar(campo(s, 'label'), 80),
    startedAt: num(campo(s, 'startedAt')),
    background: campo(s, 'background') === true,
    kind: umDe(campo(s, 'kind'), ['shell', 'monitor'] as const, 'shell'),
  };
  const comando = limparOpcional(campo(s, 'command'));
  if (comando) out.command = comando;
  return out;
}

function estatisticas(s: unknown): AgentStats {
  const out: AgentStats = { toolCalls: num(campo(s, 'toolCalls')), tokensIn: num(campo(s, 'tokensIn')), tokensOut: num(campo(s, 'tokensOut')), subagents: num(campo(s, 'subagents')) };
  for (const k of ['costUSD', 'linesAdded', 'linesRemoved'] as const) {
    const v = numOpcional(campo(s, k));
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function pecas(p: unknown): AppearanceParts | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const out: Record<string, string> = {};
  // Peças são cores e nomes de estilo curtos; qualquer coisa fora disso não é peça.
  for (const k of PART_KEYS) {
    const v = campo(p, k);
    if (typeof v === 'string' && /^[#A-Za-z0-9_-]{1,24}$/.test(v)) out[k] = v;
  }
  return Object.keys(out).length ? (out as AppearanceParts) : undefined;
}

function agente(c: Contexto, a: unknown, contaOpaca: (original: unknown) => string): AgentInfo {
  const id = idAgente(c, campo(a, 'id'));
  const personalizado = campo(a, 'custom') === true;
  const semente = campo(a, 'seed');
  const out: AgentInfo = {
    id,
    kind: umDe(campo(a, 'kind'), ['main', 'sub'] as const, 'main'),
    roomId: idSala(c, campo(a, 'roomId')),
    name: limpar(campo(a, 'name'), 40) || '?',
    look: umDe(campo(a, 'look'), ['f', 'm'] as const, 'm'),
    role: limpar(campo(a, 'role'), 40),
    sessionId: `sessao-${c.t.sessao.numero(String(campo(a, 'sessionId')))}`,
    account: contaOpaca(campo(a, 'account')),
    status: umDe(campo(a, 'status'), STATUS, 'idle'),
    recent: [],
    tasks: [],
    startedAt: num(campo(a, 'startedAt')),
    lastEventAt: num(campo(a, 'lastEventAt')),
    statusSince: num(campo(a, 'statusSince')),
    stats: estatisticas(undefined),
    // A semente sorteada é hash32 do id real ("<conta>:<pid>"): atacável por dicionário. Só a escolhida no editor
    // (custom) é mantida, porque não deriva de nada local.
    seed: personalizado && typeof semente === 'number' && Number.isInteger(semente) ? semente >>> 0 : hash32(`${c.pessoa}|${id}`),
  };
  if (campo(a, 'provider') === 'codex') out.provider = 'codex';
  const pai = campo(a, 'parentId');
  if (typeof pai === 'string') out.parentId = idAgente(c, pai);
  const p = pecas(campo(a, 'parts'));
  if (p) out.parts = p;
  if (personalizado) out.custom = true;
  if (campo(a, 'background') === true) out.background = true;

  if (c.nivel !== 'discreto' && out.status === 'waiting') {
    const motivo = limparOpcional(campo(a, 'waitingFor'), 120);
    if (motivo) out.waitingFor = motivo;
  }
  if (c.nivel === 'aberto') {
    const titulo = limparOpcional(campo(a, 'title'), 120);
    if (titulo) out.title = titulo;
    const atual = campo(a, 'activity');
    if (atual && typeof atual === 'object') out.activity = atividade(c, atual);
    out.recent = lista(campo(a, 'recent')).slice(-30).map((x) => atividade(c, x));
    out.tasks = lista(campo(a, 'tasks')).slice(0, 50).map((x) => tarefa(c, x));
    const shells = campo(a, 'shells');
    if (Array.isArray(shells)) out.shells = shells.slice(0, 20).map((x) => shell(c, x));
    const modelo = limparOpcional(campo(a, 'model'), 60);
    if (modelo) out.model = modelo;
    const branch = limparOpcional(campo(a, 'gitBranch'), 80);
    if (branch) out.gitBranch = branch;
    out.stats = estatisticas(campo(a, 'stats'));
  }
  // Nunca: permission (entrada da ferramenta), permissionMode, canMessage, sessionId/account reais.
  return out;
}

function janela(w: unknown): UsageWindow | undefined {
  if (!w || typeof w !== 'object') return undefined;
  const out: UsageWindow = { utilization: num(campo(w, 'utilization')) };
  const r = numOpcional(campo(w, 'resetsAt'));
  if (r !== undefined) out.resetsAt = r;
  return out;
}

function uso(u: unknown): AccountUsage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const out: AccountUsage = { source: umDe(campo(u, 'source'), ['cache', 'statusline', 'codex'] as const, 'cache'), fetchedAt: num(campo(u, 'fetchedAt')) };
  for (const k of ['fiveHour', 'sevenDay', 'sevenDayOpus', 'sevenDaySonnet'] as const) {
    const w = janela(campo(u, k));
    if (w) out[k] = w;
  }
  if (campo(u, 'noQuota') === true) out.noQuota = true;
  return out;
}

// Conta no nível aberto: só o uso do plano. Id, nome e rótulo são reconstruídos (o original tem a pasta da conta e
// o nome escolhido pela pessoa); e-mail, organização e configDir nunca.
function conta(c: Contexto, a: unknown): AccountInfo {
  const n = c.t.conta.numero(String(campo(a, 'id')));
  const out: AccountInfo = {
    id: `conta-${n}`,
    short: String(n),
    name: `Conta ${n}`,
    color: (() => {
      const cor = campo(a, 'color');
      return typeof cor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(cor) ? cor : '#888888';
    })(),
    configDir: '',
    sessions: num(campo(a, 'sessions')),
    usageStatus: umDe(campo(a, 'usageStatus'), ['ok', 'stale', 'disabled'] as const, 'disabled'),
  };
  if (campo(a, 'provider') === 'codex') out.provider = 'codex';
  const plano = campo(a, 'plan');
  if (typeof plano === 'string' && /^[A-Za-z0-9 +._-]{1,20}$/.test(plano)) out.plan = plano;
  const u = uso(campo(a, 'usage'));
  if (u) out.usage = u;
  return out;
}

/**
 * Snapshot do escritório pronto para sair ao hub, conforme o nível escolhido pela pessoa. Mantém a forma de
 * OfficeSnapshot (o cliente atual desenha sem mudança). Nível desconhecido = fechado.
 */
export function filtrarSnapshot(snapshot: OfficeSnapshot, opcoes: { nivel: Nivel; pessoa: string }): OfficeSnapshot {
  const meta = campo(snapshot, 'meta');
  const versao = campo(meta, 'version');
  const out: OfficeSnapshot = {
    rev: num(campo(snapshot, 'rev')),
    serverTime: num(campo(snapshot, 'serverTime')),
    rooms: [],
    agents: [],
    accounts: [],
    meta: {
      demo: false,
      sources: [],
      startedAt: num(campo(meta, 'startedAt')),
      version: typeof versao === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(versao) ? versao : '0',
    },
  };
  const nivel = opcoes.nivel;
  if (nivel !== 'discreto' && nivel !== 'status' && nivel !== 'aberto') return out;
  const c: Contexto = { nivel, pessoa: prefixoPessoa(opcoes.pessoa), t: tabelasDe(opcoes.pessoa) };

  // A conta do agente e a da lista de contas precisam do mesmo id opaco; fora do aberto não há lista, então todas
  // viram a mesma "conta" (nem a quantidade de contas sai).
  const contaOpaca = nivel === 'aberto' ? (original: unknown) => `conta-${c.t.conta.numero(String(original))}` : () => 'conta';
  // Sala ou agente sem id em texto, ou com id repetido, colapsaria num id opaco só: fica de fora.
  const unicos = (v: unknown[]) => {
    const vistos = new Set<string>();
    return v.filter((x) => {
      const id = campo(x, 'id');
      if (typeof id !== 'string' || vistos.has(id)) return false;
      vistos.add(id);
      return true;
    });
  };
  out.rooms = unicos(lista(campo(snapshot, 'rooms'))).map((r) => sala(c, r));
  // O cliente sobrepõe salas de slot repetido: slot inválido ou repetido vai para a primeira vaga livre.
  const vagas = new Set<number>();
  for (const r of out.rooms) {
    if (!Number.isInteger(r.slot) || r.slot < 0 || vagas.has(r.slot)) {
      let v = 0;
      while (vagas.has(v)) v++;
      r.slot = v;
    }
    vagas.add(r.slot);
  }
  // Agente sem sala some no cliente (e uma sala inventada aqui seria dado falso): fica de fora. O pai que não sai
  // deixa o subagente sem parentId, como na projeção do World.
  const salas = new Set(out.rooms.map((r) => r.id));
  out.agents = unicos(lista(campo(snapshot, 'agents')))
    .filter((a) => typeof campo(a, 'roomId') === 'string')
    .map((a) => agente(c, a, contaOpaca))
    .filter((a) => salas.has(a.roomId));
  const agentes = new Set(out.agents.map((a) => a.id));
  for (const a of out.agents) if (a.parentId !== undefined && !agentes.has(a.parentId)) delete a.parentId;
  if (nivel === 'aberto') out.accounts = lista(campo(snapshot, 'accounts')).map((a) => conta(c, a));
  return out;
}
