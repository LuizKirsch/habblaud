// Service worker mínimo do Habblaud: só mostra as notificações do sistema (ui/notify.ts), que no celular e no app
// instalado só funcionam pelo service worker. Sem cache e sem fetch: a página segue como sempre.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Clique numa notificação: foca a janela aberta e manda o agente para a página (ou abre a raiz, se não há janela).
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const agentId = event.notification.data?.agentId;
  event.waitUntil(
    (async () => {
      const [client] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (client) {
        await client.focus();
        client.postMessage({ type: 'notification-click', agentId });
      } else {
        await self.clients.openWindow('/');
      }
    })(),
  );
});
