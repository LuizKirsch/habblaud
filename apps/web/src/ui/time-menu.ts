// Menu "Time" da barra superior: colegas online (GET /api/time) e o caminho até o andar de cada um no hub. O nome vem
// de fora: o DOM só leva textContent. O token do hub nunca chega aqui (a consulta ao hub é do servidor).
import { onAccessChange, access } from '../net/access';
import { h, iconButton, setHidden } from './dom';
import { ICONS } from './icons';
import { tr } from '@habblaud/protocol/i18n';

export interface PessoaTime {
  nome: string;
  agentes: number;
}
interface RespostaTime {
  pessoas: PessoaTime[];
  eu: string;
  indisponivel?: boolean;
}

/** Rota local que abre o hub já autenticado (o servidor põe o token); com `nome`, no andar dele. */
export function andarUrl(nome?: string): string {
  return nome ? `/api/time/abrir?p=${encodeURIComponent(nome)}` : '/api/time/abrir';
}

export class TimeMenu {
  readonly button: HTMLButtonElement;
  private readonly menu = h('div', { class: 'ui-time-menu', role: 'menu', hidden: true });
  private seq = 0;

  constructor(root: HTMLElement) {
    this.button = iconButton(ICONS.office, tr('Time'), () => this.toggle(), 'ui-btn-time');
    this.button.setAttribute('aria-haspopup', 'menu');
    root.append(this.menu);
    document.addEventListener('pointerdown', (ev) => {
      if (!this.menu.hidden && !this.menu.contains(ev.target as Node) && !this.button.contains(ev.target as Node)) this.close();
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !this.menu.hidden) this.close();
    });
    const sync = () => {
      // O servidor só atende /api/time pelo próprio computador.
      const on = !!access().hubUrl && !access().remote;
      setHidden(this.button, !on);
      if (!on) this.close();
    };
    onAccessChange(sync);
    sync();
  }

  private close(): void {
    this.menu.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }

  private toggle(): void {
    if (!this.menu.hidden) return this.close();
    this.menu.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    const r = this.button.getBoundingClientRect();
    this.menu.style.top = `${Math.round(r.bottom + 6)}px`;
    this.menu.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
    void this.load();
  }

  private async load(): Promise<void> {
    const mine = ++this.seq;
    this.show(null);
    let r: RespostaTime | undefined;
    try {
      const res = await fetch('/api/time', { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) r = (await res.json()) as RespostaTime;
    } catch {
      // cai em "Hub indisponível"
    }
    if (mine === this.seq) this.show(r ?? null, true);
  }

  private show(r: RespostaTime | null, loaded = false): void {
    const hubUrl = access().hubUrl;
    const items: HTMLElement[] = [];
    if (!hubUrl) return;
    const link = (href: string, text: string, extra?: string) => {
      const a = h('a', { class: 'ui-time-menu__item', role: 'menuitem', attrs: { href, target: '_blank', rel: 'noopener noreferrer' } }, h('span', { text }));
      if (extra) a.append(h('span', { class: 'ui-time-menu__count', text: extra }));
      a.addEventListener('click', () => this.close());
      return a;
    };
    if (!loaded) items.push(h('div', { class: 'ui-time-menu__note', text: tr('Carregando…') }));
    else if (!r || r.indisponivel) items.push(h('div', { class: 'ui-time-menu__note', text: tr('Hub indisponível') }));
    else {
      const outros = r.pessoas.filter((p) => p.nome !== r.eu);
      if (!outros.length) items.push(h('div', { class: 'ui-time-menu__note', text: tr('Ninguém online') }));
      for (const p of outros) items.push(link(andarUrl(p.nome), p.nome, String(p.agentes)));
    }
    items.push(link(andarUrl(), tr('Abrir o prédio')));
    this.menu.replaceChildren(...items);
  }
}
