import { describe, expect, it } from 'vitest';
import type { AgentInfo, OfficeSnapshot } from '../types';
import { filtrarSnapshot, mascararSegredos } from './filter';
import { NIVEIS, type Nivel } from './protocol';

// Canários: nenhuma destas strings pode aparecer no JSON de saída, em nível nenhum.
const CANARIOS = [
  'fulano', // usuário do diretório pessoal
  '/home/',
  'C:\\Users',
  'Users/',
  '.claude-conta2',
  'conta2',
  'sess-7f3a9c',
  'fulano@empresa.com',
  'Empresa SA',
  'sk-ant-api03-ABCDEFGH1234567890',
  'ghp_abcdefghij1234567890ABCD',
  'SenhaSuper123',
  'hunter2',
  'AKIAIOSFODNN7EXAMPLE',
  'eyJhbGciOiJIUzI1NiJ9',
  'deadbeefdeadbeefdeadbeefdeadbeef01',
  'pty-segredo',
  'canario-extra',
  'permissao-secreta',
  'acceptEdits',
  'statusline-path',
  '/home/fulano/.claude-conta2/projects',
  'build-canario',
];

function agenteRecheado(over: Partial<AgentInfo> = {}): AgentInfo {
  const atv = {
    id: '.claude-conta2:4242#wait:1',
    kind: 'run' as const,
    icon: '▶',
    text: 'Rodando teste em /home/fulano/proj',
    detail: 'TOKEN=SenhaSuper123 curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefgh" https://fulano@empresa.com',
    tool: 'Bash',
    at: 1,
    questions: [{ index: 0, question: 'canario-extra?', options: [] }],
  };
  return {
    id: '.claude-conta2:4242',
    kind: 'main',
    roomId: '/home/fulano/projetos/segredo',
    name: 'Marina',
    look: 'f',
    role: 'Agente principal',
    title: 'Ajustar login em C:\\Users\\fulano\\app com sk-ant-api03-ABCDEFGH1234567890',
    sessionId: 'sess-7f3a9c',
    account: '.claude-conta2',
    status: 'waiting',
    waitingFor: 'aprovar cat /home/fulano/.claude-conta2/projects senha: hunter2',
    activity: atv,
    recent: [atv, { ...atv, id: 'x2', text: 'git push ghp_abcdefghij1234567890ABCD' }],
    tasks: [{ id: '1', title: 'export AWS=AKIAIOSFODNN7EXAMPLE', status: 'in_progress', activeForm: 'hash deadbeefdeadbeefdeadbeefdeadbeef01' }],
    shells: [{ id: 'bg1', label: 'mysql', command: 'mysql -uroot -pSenhaSuper123 -h db --password=hunter2', startedAt: 1, background: true, kind: 'shell' }],
    model: 'claude-opus',
    gitBranch: 'feat/fulano@empresa.com',
    permissionMode: 'acceptEdits',
    startedAt: 1,
    lastEventAt: 2,
    statusSince: 3,
    stats: { toolCalls: 5, tokensIn: 10, tokensOut: 20, subagents: 1, costUSD: 0.5 },
    seed: 123,
    permission: { canario: 'permissao-secreta' } as never,
    canMessage: true,
    ...over,
  };
}

function snapshotRecheado(): OfficeSnapshot {
  const snap = {
    rev: 7,
    serverTime: 100,
    rooms: [
      { id: '/home/fulano/projetos/segredo', name: 'segredo', path: '/home/fulano/projetos/segredo', slot: 0, seed: 9, createdAt: 5, effect: { kind: 'party', text: 'PR de fulano@empresa.com', at: 1, until: 2, agentId: '.claude-conta2:4242' } },
      { id: '/mnt/c/Users/fulano/outro', name: 'outro', path: '/mnt/c/Users/fulano/outro', slot: 1, seed: 8, createdAt: 6, canario: 'canario-extra' },
    ],
    agents: [
      agenteRecheado(),
      agenteRecheado({ id: 'sess-7f3a9c:agent1', kind: 'sub', parentId: '.claude-conta2:4242', roomId: '/mnt/c/Users/fulano/outro', status: 'working' }),
    ],
    ptys: [{ id: 'pty-segredo' }],
    accounts: [
      { id: '.claude-conta2', short: 'C', name: 'Conta fulano', email: 'fulano@empresa.com', organization: 'Empresa SA', plan: 'Max', color: '#ff0000', configDir: '/home/fulano/.claude-conta2', sessions: 1, usageStatus: 'ok', usage: { source: 'statusline', fetchedAt: 1, fiveHour: { utilization: 40 } } },
    ],
    meta: { demo: true, sources: [{ label: '.claude-conta2', path: '/home/fulano/statusline-path', sessions: 1, ok: true }], startedAt: 1, version: '1.2.3', build: 'build-canario', terminal: true },
    canario: 'canario-extra',
  };
  return snap as unknown as OfficeSnapshot;
}

const json = (nivel: Nivel, pessoa = 'beltrano') => JSON.stringify(filtrarSnapshot(snapshotRecheado(), { nivel, pessoa }));

describe('filtrarSnapshot: canários', () => {
  for (const nivel of NIVEIS) {
    it(`nada sensível vaza no nível ${nivel}`, () => {
      const s = json(nivel);
      for (const c of CANARIOS) expect(s, c).not.toContain(c);
      expect(s).not.toMatch(/@/);
    });
  }
});

describe('filtrarSnapshot: campos por nível', () => {
  it('fechado devolve escritório vazio', () => {
    const r = filtrarSnapshot(snapshotRecheado(), { nivel: 'fechado', pessoa: 'beltrano' });
    expect(r.rooms).toEqual([]);
    expect(r.agents).toEqual([]);
    expect(r.accounts).toEqual([]);
    expect(r.meta).toEqual({ demo: false, sources: [], startedAt: 1, version: '1.2.3' });
  });

  it('nível desconhecido conta como fechado', () => {
    const r = filtrarSnapshot(snapshotRecheado(), { nivel: 'tudo' as Nivel, pessoa: 'beltrano' });
    expect(r.agents).toEqual([]);
  });

  const BASE = ['id', 'kind', 'roomId', 'name', 'look', 'role', 'sessionId', 'account', 'status', 'recent', 'tasks', 'startedAt', 'lastEventAt', 'statusSince', 'stats', 'seed'];

  it('discreto: só o básico, sala sem nome do projeto', () => {
    const r = filtrarSnapshot(snapshotRecheado(), { nivel: 'discreto', pessoa: 'beltrano' });
    expect(Object.keys(r.agents[0]).sort()).toEqual([...BASE].sort());
    expect(Object.keys(r.agents[1]).sort()).toEqual([...BASE, 'parentId'].sort());
    expect(r.agents[0].recent).toEqual([]);
    expect(r.agents[0].stats).toEqual({ toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 });
    expect(r.rooms[0].name).toMatch(/^Sala \d+$/);
    expect(r.rooms[0].path).toBe(r.rooms[0].name);
    expect(r.rooms[0].effect).toBeUndefined();
    expect(r.accounts).toEqual([]);
    expect(r.ptys).toBeUndefined();
  });

  it('status: acrescenta só waitingFor (mascarado)', () => {
    const r = filtrarSnapshot(snapshotRecheado(), { nivel: 'status', pessoa: 'beltrano' });
    expect(Object.keys(r.agents[0]).sort()).toEqual([...BASE, 'waitingFor'].sort());
    expect(r.agents[0].waitingFor).toMatch(/^aprovar cat ~\//);
    expect(r.agents[0].waitingFor).toContain('senha: ***');
    // Subagente trabalhando não tem motivo de espera.
    expect(r.agents[1].waitingFor).toBeUndefined();
    expect(r.rooms[0].name).toBe('segredo');
    expect(r.accounts).toEqual([]);
  });

  it('aberto: texto livre mascarado, caminhos com ~, contas só com uso', () => {
    const r = filtrarSnapshot(snapshotRecheado(), { nivel: 'aberto', pessoa: 'beltrano' });
    const a = r.agents[0];
    expect(Object.keys(a).sort()).toEqual([...BASE, 'waitingFor', 'title', 'activity', 'shells', 'model', 'gitBranch'].sort());
    expect(a.activity!.text).toBe('Rodando teste em ~/proj');
    expect(Object.keys(a.activity!).sort()).toEqual(['at', 'detail', 'icon', 'id', 'kind', 'text', 'tool']);
    expect(a.shells![0].command).toContain('--password=***');
    expect(a.shells![0].command).toContain('-p***');
    expect(a.stats.costUSD).toBe(0.5);
    expect(r.accounts).toHaveLength(1);
    expect(Object.keys(r.accounts[0]).sort()).toEqual(['color', 'configDir', 'id', 'name', 'plan', 'sessions', 'short', 'usage', 'usageStatus']);
    expect(r.accounts[0].configDir).toBe('');
    expect(a.account).toBe(r.accounts[0].id);
    expect(r.rooms[0].effect?.agentId).toBe(a.id);
  });
});

describe('filtrarSnapshot: ids opacos', () => {
  it('consistentes entre salas, agentes e pais', () => {
    const r = filtrarSnapshot(snapshotRecheado(), { nivel: 'discreto', pessoa: 'consist' });
    const [sala1, sala2] = r.rooms;
    expect(sala1.id).toMatch(/^sala-\d+$/);
    expect(r.agents[0].roomId).toBe(sala1.id);
    expect(r.agents[1].roomId).toBe(sala2.id);
    expect(r.agents[0].id).toMatch(/^consist:\d+$/);
    expect(r.agents[1].parentId).toBe(r.agents[0].id);
    expect(r.agents[0].sessionId).toBe(r.agents[1].sessionId);
  });

  it('estáveis entre chamadas e independentes entre pessoas', () => {
    const a1 = filtrarSnapshot(snapshotRecheado(), { nivel: 'aberto', pessoa: 'estavel' });
    const outra = filtrarSnapshot(snapshotRecheado(), { nivel: 'aberto', pessoa: 'outra' });
    const a2 = filtrarSnapshot(snapshotRecheado(), { nivel: 'aberto', pessoa: 'estavel' });
    expect(JSON.stringify(a2)).toBe(JSON.stringify(a1));
    expect(outra.agents[0].id.startsWith('outra:')).toBe(true);
    // Sementes não derivam do id real: mudam com a pessoa.
    expect(outra.agents[0].seed).not.toBe(a1.agents[0].seed);
  });

  it('semente escolhida no editor (custom) é mantida', () => {
    const snap = snapshotRecheado();
    snap.agents[0] = { ...snap.agents[0], custom: true, seed: 777 };
    expect(filtrarSnapshot(snap, { nivel: 'discreto', pessoa: 'x1' }).agents[0].seed).toBe(777);
  });
});

describe('filtrarSnapshot: campo inventado nunca sai', () => {
  it('em todos os objetos e níveis', () => {
    const snap = snapshotRecheado() as unknown as Record<string, unknown>;
    const marcar = (o: unknown) => {
      if (o && typeof o === 'object') {
        (o as Record<string, unknown>).campoFuturo = 'canario-extra';
        for (const v of Object.values(o)) marcar(v);
      }
    };
    marcar(snap);
    for (const nivel of NIVEIS) {
      const s = JSON.stringify(filtrarSnapshot(snap as unknown as OfficeSnapshot, { nivel, pessoa: 'prop' }));
      expect(s).not.toContain('campoFuturo');
      expect(s).not.toContain('canario-extra');
    }
  });

  it('entrada malformada não quebra nem vaza', () => {
    const lixo = {
      rooms: [null, { slot: -3 }, { id: 'r1', slot: -3 }, { id: 'r2', slot: 'x' }, { id: 'r1' }],
      agents: [null, 3, { id: { a: 'fulano' } }, { id: 'a1' }, { id: 'a2', roomId: 'r2' }, { id: 'a2', roomId: 'r1' }],
      meta: null,
    } as unknown as OfficeSnapshot;
    const r = filtrarSnapshot(lixo, { nivel: 'aberto', pessoa: 'lixo' });
    expect(r.rooms.map((x) => x.slot)).toEqual([0, 1]);
    expect(r.agents).toHaveLength(1);
    expect(r.agents[0].roomId).toBe(r.rooms[1].id);
    expect(JSON.stringify(r)).not.toContain('fulano');
  });
});

describe('mascararSegredos', () => {
  const casos: Array<[string, string]> = [
    ['password=abc123', 'password=***'],
    ['DB_PASSWORD: "minha senha longa"', 'DB_PASSWORD: ***'],
    ['{"api_key":"xyz"}', '{"api_key":***}'],
    ['senha=batata', 'senha=***'],
    ['passwd=x', 'passwd=***'],
    ['Authorization: Bearer abc.def', 'Authorization: *** ***'],
    ['gh auth --token abc', 'gh auth --token ***'],
    ['usar sk-proj-abcdefgh12345 agora', 'usar *** agora'],
    ['xoxb-1234-abcdef', '***'],
    ['github_pat_11ABCDEFG0123456789', '***'],
    ['AKIAIOSFODNN7EXAMPLE', '***'],
    ['jwt eyJhbGciOi.eyJzdWIi.sig', 'jwt ***'],
    ['https://user:pa55@host/x', 'https://***@host/x'],
    ['hash 0123456789abcdef0123456789abcdef', 'hash ***'],
    ['email fulano@empresa.com.br', 'email ***'],
    ['sshpass -p segredo ssh host', 'sshpass -p*** ssh host'],
  ];
  for (const [entrada, esperado] of casos) it(entrada, () => expect(mascararSegredos(entrada)).toBe(esperado));

  it('não estraga texto comum', () => {
    for (const t of ['Editando auth.ts', 'Lendo Modules/Financeiro/App/Services/MovimentacaoContaCorrenteService.php', 'Rodando npm test']) {
      expect(mascararSegredos(t)).toBe(t);
    }
  });
});

describe('mascararSegredos: senhas que passavam no nível aberto', () => {
  const casos: Array<[string, string]> = [
    ['docker login -u eu -p Hunter22 registry.io', 'docker login -u eu -p*** registry.io'],
    ['podman login -p Hunter22 r.io', 'podman login -p*** r.io'],
    ['PASS=hunter2 ./run.sh', 'PASS=*** ./run.sh'],
    ['DB_PASS=hunter2', 'DB_PASS=***'],
    ['export MYSQL_PASSWORD=hunter2', 'export MYSQL_PASSWORD=***'],
    ['PW=hunter2', 'PW=***'],
    ['zip -r -P hunter2 a.zip pasta', 'zip -r -P*** a.zip pasta'],
    ['unzip -P hunter2 a.zip', 'unzip -P*** a.zip'],
    ['7z a -phunter2 a.7z', '7z a -p*** a.7z'],
    ['openssl enc -aes-256-cbc -k hunter2 -in x', 'openssl enc -aes-256-cbc -k*** -in x'],
    ['openssl enc -pass pass:hunter2 -in x', 'openssl enc -pass pass:*** -in x'],
    ['a senha é hunter2', 'a senha é ***'],
    ['a senha do banco é hunter2', 'a senha do banco é ***'],
    ['senha: hunter2', 'senha: ***'],
    ['the password is hunter2', 'the password is ***'],
    ['Authorization: Token abc123', 'Authorization: *** ***'],
    ['curl -H "Authorization: Digest abc123"', 'curl -H "Authorization: *** ***"'],
    ['{"password":"a\\"b c"}', '{"password":***}'],
    ['password="cortado sem fechar', 'password=***'],
    ['CPF 123.456.789-09 do cliente', 'CPF *** do cliente'],
    ['cnpj 12.345.678/0001-95', 'cnpj ***'],
    ['cpf: 12345678909', 'cpf: ***'],
    ['CPF=12345678909', 'CPF=***'],
    ['cnpj 12345678000195', 'cnpj ***'],
  ];
  for (const [entrada, esperado] of casos) it(entrada, () => expect(mascararSegredos(entrada)).toBe(esperado));

  it('não mascara o que só parece senha', () => {
    for (const t of [
      'passo: rodar os testes',
      'compass=norte',
      'bypass=true',
      'mysql -h db -P 3306 -uroot',
      'senha e usuário conferidos',
      'pedido 12345678909 conferido', // 11 dígitos sem a palavra cpf: decidido não mascarar (telefone, pedido...)
      'versão 1.2.3-4',
      'zip -r a.zip pasta',
    ]) {
      expect(mascararSegredos(t)).toBe(t);
    }
  });
});

describe('mascararSegredos: custo linear (ReDoS)', () => {
  // Entradas da revisão de segurança (40 KB levavam 5 a 9 s, 1 MB não terminava), agora em 1 MB.
  const MB = 1024 * 1024;
  const repetir = (s: string) => s.repeat(Math.ceil(MB / s.length)).slice(0, MB);
  const adversarios: Array<[string, string]> = [
    ['letras', 'a'.repeat(MB)],
    ['a.b.c (e-mail sem @)', repetir('a.')],
    ['base64 sem dígito', 'A'.repeat(MB)],
    ['mysql -x', 'mysql ' + repetir(' -x')],
    ['scheme a:b sem @', repetir('a://' + 'b:'.repeat(20))],
    ['traços', '-'.repeat(MB)],
    ['chave sem valor', repetir('password ')],
    ['aspas sem fechar', repetir('password="')],
    ['eyJ sem ponto', repetir('eyJaaaaaa-')],
    ['barras', '/'.repeat(MB)],
    ['BEGIN sem END', repetir('-----BEGIN AAAA ')],
    ['senha é sem valor', repetir('senha é ')],
    ['cpf sem dígitos', repetir('cpf ')],
  ];
  for (const [nome, texto] of adversarios) {
    it(`1 MB de "${nome}" em menos de 200 ms`, () => {
      const t0 = performance.now();
      mascararSegredos(texto);
      expect(performance.now() - t0).toBeLessThan(200);
    });
  }

  it('filtrarSnapshot corta antes de mascarar e não deixa segredo partido na borda', () => {
    const snap = snapshotRecheado();
    // O texto além do teto nunca chega às regex; a palavra que o corte partiria sai inteira.
    const longo = 'x '.repeat(2000) + 'AKIAIOSFODNN7EXAMPLE';
    snap.agents[0] = { ...snap.agents[0], title: longo, activity: { ...snap.agents[0].activity!, detail: 'a'.repeat(MB) } };
    const t0 = performance.now();
    const r = filtrarSnapshot(snap, { nivel: 'aberto', pessoa: 'redos' });
    expect(performance.now() - t0).toBeLessThan(200);
    expect(r.agents[0].title!.length).toBeLessThanOrEqual(120);
    expect(r.agents[0].activity!.detail!.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(r)).not.toContain('AKIA');
  });

  it('segredo partido pelo corte não vaza mesmo com máscara encurtando o texto antes', () => {
    const snap = snapshotRecheado();
    // A sequência base64 vira *** e puxa o texto seguinte para dentro dos 120 caracteres; o AKIA partido no corte
    // (posição 120 + 1024) precisa ter sumido junto com a palavra.
    const chave = 'A1'.repeat(567) + ' '; // 1135 caracteres: o corte cai em AKIAIOSFO
    expect(chave.length).toBe(120 + 1024 - 9);
    snap.agents[0] = { ...snap.agents[0], title: chave + 'AKIAIOSFODNN7EXAMPLE resto' };
    const r = filtrarSnapshot(snap, { nivel: 'aberto', pessoa: 'borda' });
    expect(r.agents[0].title).not.toContain('AKIA');
  });
});

describe('filtrarSnapshot: diretório pessoal com espaço', () => {
  for (const caminho of ['C:\\Users\\Ana Souza\\app', 'C:/Users/Ana Souza/app', '/mnt/c/Users/Ana Souza/app']) {
    it(caminho, () => {
      const snap = snapshotRecheado();
      snap.agents[0] = { ...snap.agents[0], activity: { ...snap.agents[0].activity!, text: `Lendo ${caminho}` } };
      const texto = filtrarSnapshot(snap, { nivel: 'aberto', pessoa: 'espaco' }).agents[0].activity!.text;
      expect(texto).not.toContain('Souza');
      expect(texto).toMatch(/^Lendo ~[\\/]app$/);
    });
  }
});

describe('filtrarSnapshot: o que o cliente precisa (NOTAS-CLIENTE §4-5)', () => {
  for (const nivel of NIVEIS) {
    it(`meta enxuta, rev e startedAt preservados, ids seguros no nível ${nivel}`, () => {
      const r = filtrarSnapshot(snapshotRecheado(), { nivel, pessoa: 'demo' });
      // build divergente faz o cliente recarregar em loop; terminal/messages/pty/world/updates ligam recursos locais.
      expect(Object.keys(r.meta).sort()).toEqual(['demo', 'sources', 'startedAt', 'version']);
      expect(JSON.stringify(r)).not.toMatch(/"(build|terminal|messages|pty|world|updates|ptys)"/);
      expect(r.rev).toBe(7);
      expect(r.meta.startedAt).toBe(1);
      const salas = new Set(r.rooms.map((x) => x.id));
      for (const a of r.agents) expect(salas.has(a.roomId)).toBe(true);
      const ids = [...r.rooms.map((x) => x.id), ...r.agents.flatMap((a) => [a.id, a.roomId, a.parentId ?? ''])];
      for (const id of ids) {
        expect(id).not.toContain('/');
        expect(id.startsWith('demo:')).toBe(false);
      }
      if (nivel !== 'fechado') expect(r.agents.map((a) => a.kind)).toEqual(['main', 'sub']);
    });
  }

  it('agente sem sala fica de fora; pai ausente tira o parentId; slot repetido é refeito', () => {
    const snap = snapshotRecheado();
    snap.rooms[1] = { ...snap.rooms[1], slot: 0 };
    snap.agents.push({ ...snap.agents[0], id: 'orfao', roomId: '/home/fulano/sem-sala' });
    snap.agents[1] = { ...snap.agents[1], parentId: 'pai-que-saiu' };
    const r = filtrarSnapshot(snap, { nivel: 'status', pessoa: 'slots' });
    expect(r.agents).toHaveLength(2);
    expect(r.agents[1].parentId).toBeUndefined();
    expect(new Set(r.rooms.map((x) => x.slot)).size).toBe(r.rooms.length);
  });
});
