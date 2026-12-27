import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useT } from './ui';

interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let pending: InstallEvent | undefined;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  pending = event as InstallEvent;
  window.dispatchEvent(new Event('workspace-install'));
});

export function Install() {
  const t = useT();
  const [prompt, setPrompt] = useState(pending);
  const [installed, setInstalled] = useState(() => matchMedia('(display-mode: standalone)').matches ||
    !!(navigator as Navigator & { standalone?: boolean }).standalone);
  useEffect(() => {
    const ready = () => setPrompt(pending);
    const done = () => { pending = undefined; setInstalled(true); };
    window.addEventListener('workspace-install', ready);
    window.addEventListener('appinstalled', done);
    return () => {
      window.removeEventListener('workspace-install', ready);
      window.removeEventListener('appinstalled', done);
    };
  }, []);
  if (installed) return null;
  return (
    <section className="stack">
      <h2>{t('Установить Workspace', 'Install Workspace')}</h2>
      {prompt ? (
        <button className="primary" onClick={async () => {
          pending = undefined;
          setPrompt(undefined);
          await prompt.prompt();
          if ((await prompt.userChoice).outcome === 'accepted') setInstalled(true);
        }}>
          <Download />{t('Установить приложение', 'Install app')}
        </button>
      ) : (
        <p>{t('iPhone: Safari → Поделиться → На экран «Домой». Android: Chrome → ⋮ → Добавить на главный экран. На ПК выберите установку приложения в меню Edge или Chrome.',
          'iPhone: Safari → Share → Add to Home Screen. Android: Chrome → ⋮ → Add to Home screen. On desktop, use the install option in Edge or Chrome.')}</p>
      )}
      <small>{t('Для чатов и задач нужен доступ к запущенному серверу на ПК.',
        'Chats and runs need a connection to the server on your PC.')}</small>
    </section>
  );
}
