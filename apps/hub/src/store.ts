// Estado do hub em MEMÓRIA: por pessoa, só o último snapshot (nunca histórico) e o que a lista precisa. Nada vai a
// disco de propósito: reiniciar o hub só faz cada Habblaud reconectar e reenviar, e não há dado a proteger em repouso.
import { EventEmitter } from 'node:events';
import { resumir, type Nivel, type ResumoPessoa } from '@habblaud/protocol/hub/protocol';
import type { OfficeSnapshot } from '@habblaud/protocol/types';

/** Prazo até a pessoa sair da lista depois de desconectar (tolera queda curta de rede sem piscar na lista). */
export const PRAZO_SAIDA_MS = 30_000;

/** Relógio injetável: os testes avançam o tempo na mão em vez de esperar 30 s de verdade. */
export interface Relogio {
  agora(): number;
  /** Agenda `fn` daqui a `ms`; devolve a função que cancela. */
  agendar(fn: () => void, ms: number): () => void;
}

export const relogioReal: Relogio = {
  agora: () => Date.now(),
  agendar(fn, ms) {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
};

export interface PessoaGuardada {
  nome: string;
  nivel: Nivel;
  snapshot?: OfficeSnapshot;
  rev: number;
  atualizadoEm: number;
}

interface Eventos {
  'pessoa:atualizada': [pessoa: PessoaGuardada];
  'pessoa:saiu': [nome: string];
}

interface Registro extends PessoaGuardada {
  cancelarSaida?: () => void;
}

export class Loja {
  private readonly pessoas = new Map<string, Registro>();
  private readonly emissor = new EventEmitter();

  constructor(
    private readonly relogio: Relogio = relogioReal,
    private readonly prazoSaidaMs: number = PRAZO_SAIDA_MS,
  ) {}

  on<K extends keyof Eventos>(evento: K, ouvinte: (...args: Eventos[K]) => void): () => void {
    this.emissor.on(evento, ouvinte as (...args: unknown[]) => void);
    return () => this.emissor.off(evento, ouvinte as (...args: unknown[]) => void);
  }

  /** Quantas pessoas ocupam vaga (inclui as em carência de 30 s e as em nível `fechado`). */
  total(): number {
    return this.pessoas.size;
  }

  existe(nome: string): boolean {
    return this.pessoas.has(nome);
  }

  /** Pessoa (re)conectou: cancela a saída pendente e mantém o último snapshot, se o nível ainda permite. */
  conectar(nome: string, nivel: Nivel): void {
    const atual = this.pessoas.get(nome);
    atual?.cancelarSaida?.();
    if (!atual) {
      this.pessoas.set(nome, { nome, nivel, rev: 0, atualizadoEm: 0 });
      return;
    }
    atual.cancelarSaida = undefined;
    this.mudarNivel(nome, nivel);
  }

  atualizar(nome: string, rev: number, snapshot: OfficeSnapshot): void {
    const p = this.pessoas.get(nome);
    // Snapshot em nível `fechado` não deveria chegar (a pessoa parou de compartilhar): descarta sem guardar.
    if (!p || p.nivel === 'fechado') return;
    p.snapshot = snapshot;
    p.rev = rev;
    p.atualizadoEm = this.relogio.agora();
    this.emissor.emit('pessoa:atualizada', p);
  }

  mudarNivel(nome: string, nivel: Nivel): void {
    const p = this.pessoas.get(nome);
    if (!p || p.nivel === nivel) return;
    p.nivel = nivel;
    if (nivel === 'fechado') {
      // Fechar apaga o que havia: o hub não guarda o que a pessoa deixou de compartilhar.
      const tinha = p.snapshot !== undefined;
      p.snapshot = undefined;
      if (tinha) this.emissor.emit('pessoa:saiu', nome);
    } else if (p.snapshot) {
      this.emissor.emit('pessoa:atualizada', p);
    }
  }

  /** Conexão caiu: a pessoa só sai da lista depois do prazo. */
  desconectar(nome: string): void {
    const p = this.pessoas.get(nome);
    if (!p) return;
    p.cancelarSaida?.();
    p.cancelarSaida = this.relogio.agendar(() => this.remover(nome), this.prazoSaidaMs);
  }

  remover(nome: string): void {
    const p = this.pessoas.get(nome);
    if (!p) return;
    p.cancelarSaida?.();
    this.pessoas.delete(nome);
    this.emissor.emit('pessoa:saiu', nome);
  }

  /** Só quem tem snapshot e não está `fechado` aparece. */
  obter(nome: string): PessoaGuardada | undefined {
    const p = this.pessoas.get(nome);
    return p && p.snapshot && p.nivel !== 'fechado' ? p : undefined;
  }

  lista(): ResumoPessoa[] {
    const agora = this.relogio.agora();
    const saida: ResumoPessoa[] = [];
    for (const p of this.pessoas.values()) {
      if (!p.snapshot || p.nivel === 'fechado') continue;
      const r = resumir(p.nome, p.nivel, p.snapshot, agora);
      saida.push({ ...r, atualizadoEm: p.atualizadoEm });
    }
    return saida.sort((a, b) => a.nome.localeCompare(b.nome));
  }

  /** Cancela timers pendentes (desligamento limpo do hub / fim de teste). */
  limpar(): void {
    for (const p of this.pessoas.values()) p.cancelarSaida?.();
    this.pessoas.clear();
  }
}
