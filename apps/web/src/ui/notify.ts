// Notificações (opt-in): Notification do navegador para alertas com a aba oculta, sons de aviso
// (sino de "precisa de você", estalo de conclusão; pela mesa de som da UI) e o contador no título da
// aba quando há agentes esperando você.
import type { Notice } from '@habblaud/protocol/types';
import type { SoundBoard } from '../audio/board';
import type { UiComponent, UiContext } from './context';
import { computeCounters } from './model';
import { tr } from '@habblaud/protocol/i18n';

const BASE_TITLE = 'Habblaud';

export type NotificationState = 'unsupported' | 'default' | 'granted' | 'denied';

export function notificationState(): NotificationState {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

export class Notifier implements UiComponent {
  private lastTitle = '';

  constructor(
    private ctx: UiContext,
    private sounds: SoundBoard,
  ) {
    ctx.store.on('notice', (n) => this.onNotice(n));
    navigator.serviceWorker?.addEventListener('message', (ev) => this.onWorkerMessage(ev));
  }

  /** Pede permissão de notificação ao ligar a opção. Devolve o estado final. */
  async enableBrowserNotifications(): Promise<NotificationState> {
    const state = notificationState();
    if (state === 'unsupported' || state === 'denied' || state === 'granted') return state;
    try {
      return await Notification.requestPermission();
    } catch {
      return notificationState();
    }
  }

  render(): void {
    // Ao vivo, mesmo durante o timelapse: o título da aba avisa quem precisa de você agora.
    const waiting = computeCounters(this.ctx.store.liveSnapshot).waiting;
    const title = waiting > 0 ? `(${waiting}) ${BASE_TITLE}` : BASE_TITLE;
    if (title !== this.lastTitle) {
      this.lastTitle = title;
      document.title = title;
    }
  }

  private onNotice(n: Notice): void {
    const prefs = this.ctx.prefs;
    // o sino toca mesmo com a aba oculta (é ele que chama você de volta); o estalo, só com ela à vista
    if (n.level === 'alert') this.sounds.play('chime');
    else if (n.level === 'success') this.sounds.play('pop');
    if (n.level === 'alert' && prefs.browserNotifications && document.hidden && notificationState() === 'granted') {
      this.showSystemNotification(n).catch(() => undefined); // o toast continua aparecendo
    }
  }

  /** Mostra pelo service worker (apps/web/public/sw.js) quando há um; senão, Notification direto na página. */
  private async showSystemNotification(n: Notice): Promise<void> {
    const title = tr('Habblaud — precisa de você');
    const options: NotificationOptions = { body: n.text, tag: n.agentId ?? n.id, icon: '/assets/brand/favicon-32.png', data: { agentId: n.agentId } };
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
    try {
      const notification = new Notification(title, options);
      notification.onclick = () => {
        window.focus();
        if (n.agentId && this.ctx.agent(n.agentId)) this.ctx.select({ type: 'agent', id: n.agentId }, { focus: true });
        notification.close();
      };
    } catch {
      // Sem service worker e sem Notification (ex.: celular): o toast continua aparecendo.
    }
  }

  /** Clique numa notificação do service worker: leva à janela e ao agente. */
  private onWorkerMessage(ev: MessageEvent): void {
    const agentId = ev.data?.agentId;
    if (ev.data?.type === 'notification-click' && typeof agentId === 'string' && this.ctx.agent(agentId)) {
      this.ctx.select({ type: 'agent', id: agentId }, { focus: true });
    }
  }
}
