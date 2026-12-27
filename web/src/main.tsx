import { createRoot } from 'react-dom/client';
import { useState, useEffect, useContext, useRef, lazy, Suspense } from 'react';
import { BrowserRouter, Link, NavLink, Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import {
  House,
  Layers,
  Monitor,
  SquareTerminal,
  Bell,
  Search,
  ChevronRight,
  ArrowUpRight,
  MessageSquare,
  Plus,
  FolderGit2,
  Play,
  Activity,
  ChartNoAxesColumn,
  ChevronUp,
  Server,
  Wallet,
  Clock3,
  Box,
  Check,
} from 'lucide-react';
import { account, useT, api, useData, act, notice, qc, Toast, Modal, money, date } from './ui';
import { Agents, NewRun, Session, Clock, RunLink, status } from './runs';
import { Profile, Machines, OpenRouter } from './settings';
import type { HomeDTO, LiveDTO, NotificationDTO } from '../../shared/types';
import '@fontsource-variable/inter';
import './style.css';
const Models = lazy(() => import('./models'));
function Terrain() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    ctx.scale(2, 2);
    let seed = 303;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 570; i++) {
      ctx.fillStyle = `rgba(255,255,255,${rand() * 0.66})`;
      const s = rand() * 1.4;
      ctx.fillRect(rand() * 880, rand() * 280, s, s);
    }
    const glow = ctx.createRadialGradient(592, 93, 6, 592, 93, 129);
    glow.addColorStop(0, '#ffffff21');
    glow.addColorStop(1, '#ffffff00');
    ctx.fillStyle = glow;
    ctx.fillRect(410, 0, 390, 270);
    ctx.fillStyle = '#eeeeef';
    ctx.beginPath();
    ctx.arc(592, 93, 49, 0, Math.PI * 2);
    ctx.fill();
    const { exp, sin, cos } = Math;
    for (let z = 0; z < 146; z++) {
      ctx.beginPath();
      for (let x = 0; x <= 882; x += 2) {
        const peak = (a: number, b: number, w: number, d: number) =>
          exp(-(((x - a) / w) ** 2 + ((z - b) / d) ** 2));
        const h =
          148 * peak(688, 34, 95, 36) +
          91 * peak(503, 48, 115, 38) +
          128 * peak(824, 82, 125, 49) +
          84 * peak(425, 97, 151, 38) +
          94 * peak(592, 122, 135, 33) +
          65 * peak(240, 53, 153, 41);
        const p = x * 0.024 + sin(z * 0.036) * 2 + z * 0.033;
        const y =
          178 +
          z * 1.06 -
          h *
            (1 +
              0.105 * sin(p) +
              0.05 * cos(p * 2.1 + z * 0.021) +
              0.028 * sin(p * 5 + sin(x * 0.051)) +
              0.013 * cos(p * 11)) +
          10 * sin(p * 0.54);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(883, 330);
      ctx.lineTo(0, 330);
      ctx.fillStyle = '#121214';
      ctx.fill();
      ctx.lineWidth = 0.78;
      ctx.strokeStyle = `rgba(238,238,248,${0.3 + 0.48 * (1 - z / 146) + 0.12 * sin(z * 0.17)})`;
      ctx.stroke();
    }
  }, []);
  return <canvas aria-hidden ref={ref} width="1760" height="600" />;
}
function Home() {
  const t = useT(),
    a = useContext(account);
  const [period, set] = useState('7d');
  const { data: h } = useData<HomeDTO>('home?period=' + period, 4000);
  if (!h) return <p>…</p>;
  const points = h.spend.points,
    max = Math.max(1, ...points.map((p) => p.amountMicros));
  const recent = h.recentRuns.filter((r) => r.id !== h.activeRun?.id);
  return (
    <div className="home stack">
      <div className="row">
        <h1>{t('Главная', 'Home')}</h1>
        <Link className="balance" to="/profile">
          <Wallet />
          {money(a.balanceMicros)} <small>{t('Тестовый баланс', 'Test balance')}</small>
        </Link>
      </div>
      {h.activeRun ? (
        <Session key={h.activeRun.id} id={h.activeRun.id} compact />
      ) : (
        <section className="hero">
          <Terrain />
          <div className="heroText">
            <div className="inline">
              <span className="tag">{t('Демо-задача', 'Demo task')}</span>
              <FolderGit2 size={16} /> reading-list
            </div>
            <h2>{t('Исправь поиск по названию', 'Fix title search')}</h2>
            <p>
              {t(
                'Научи поиск игнорировать пробелы по краям запроса и добавь регрессионный тест.',
                'Ignore leading and trailing spaces in search queries and add a regression test.',
              )}
            </p>
            <Link className="btn primary" to="/agents/new">
              <Play fill="currentColor" size={16} />
              {t('Запустить агента', 'Run agent')}
            </Link>
          </div>
        </section>
      )}
      <div className="shortcuts">
        {(
          [
            [MessageSquare, t('Новый чат', 'New chat'), '/models/new'],
            [Layers, t('Выбрать модель', 'Select model'), '/models/catalog'],
            [Monitor, t('Подключить ПК', 'Connect PC'), '/machines/connect'],
          ] as const
        ).map(([Icon, label, url]) => (
          <Link to={url} className="shortcut" key={url}>
            <Icon />
            {label}
            <ArrowUpRight />
          </Link>
        ))}
      </div>
      <div className="columns">
        <section>
          <Link to="/agents" className="row">
            <h2>{t('Последние запуски', 'Recent runs')}</h2>
            <ChevronRight />
          </Link>
          {recent.length ? (
            recent.slice(0, 4).map((r) => <RunLink key={r.id} r={r} />)
          ) : (
            <div className="empty">
              <span className="circle">
                <Activity />
              </span>
              <b>{t('Запусков пока нет', 'No runs yet')}</b>
              <small>{t('Здесь появится история задач агентов', 'Your agent history will appear here')}</small>
            </div>
          )}
        </section>
        <section>
          <div className="row">
            <Link to="/profile">
              <h2>{t('Расходы', 'Usage')}</h2>
            </Link>
            <select className="tiny" aria-label="Период" value={period} onChange={(e) => set(e.target.value)}>
              <option value="7d">{t('7 дней', '7 days')}</option>
              <option value="30d">{t('30 дней', '30 days')}</option>
              <option value="today">{t('Сегодня', 'Today')}</option>
            </select>
          </div>
          <h1 className="total">{money(h.spend.totalMicros)}</h1>
          <div className="chart">
            {points.map((p, i) => (
              <div key={p.date} title={p.date + ' · ' + money(p.amountMicros)}>
                <i style={{ height: `${(p.amountMicros / max) * 100}%` }} />
                <small>
                  {points.length <= 7
                    ? new Date(p.date).toLocaleDateString(a.locale, { weekday: 'short', timeZone: 'UTC' })
                    : i % 7 === 0
                      ? p.date.slice(-2)
                      : ''}
                </small>
              </div>
            ))}
          </div>
        </section>
      </div>
      <section>
        <h2>{t('Проекты', 'Projects')}</h2>
        {h.recentProjects.map((p) => (
          <Link className="line" key={p.id} to="/agents/new">
            <FolderGit2 />
            <div>
              {p.name}
              <small>{p.name === 'reading-list' ? t(p.description ?? '', 'Book title search with Node.js and the built-in test runner.') : p.description}</small>
            </div>
            <ChevronRight />
          </Link>
        ))}
      </section>
      {h.recentConversations.length > 0 && (
        <section>
          <h2>{t('Чаты', 'Chats')}</h2>
          {h.recentConversations.map((c) => (
            <Link className="line" key={c.id} to={'/models/' + c.id}>
              <MessageSquare />
              {c.title}
            </Link>
          ))}
        </section>
      )}
    </div>
  );
}
function Login({ local }: { local: boolean }) {
  const [reg, set] = useState(false);
  return (
    <form
      className="stack narrow"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await act('auth/' + (reg ? 'register' : 'login'), Object.fromEntries(new FormData(e.currentTarget))))
          location.href = '/';
      }}
    >
      <h1>workspace</h1>
      {reg && <input name="name" required placeholder="Имя" />}
      <input name="email" type="email" required placeholder="Email" />
      <input name="password" required type="password" placeholder="Пароль" />
      <button className="primary">{reg ? 'Зарегистрироваться' : 'Войти'}</button>
      <button type="button" onClick={() => set(!reg)}>
        {reg ? 'Уже есть аккаунт' : 'Регистрация'}
      </button>
      {local && (
        <button
          type="button"
          onClick={async () => {
            if (await act('auth/local')) location.href = '/';
          }}
        >
          Локальный вход
        </button>
      )}
    </form>
  );
}
function Shell() {
  const a = useContext(account),
    t = useT(),
    nav = useNavigate(),
    { pathname } = useLocation();
  const [popup, set] = useState(''),
    [search, query] = useState('');
  const live = useData<LiveDTO>('live', 2000);
  const alerts = useData('notifications', 5000).data;
  const run = live.data?.activeRuns[0],
    mini = run && pathname !== '/' && pathname !== '/agents/' + run.id;
  const commands = useData(popup === 'find' ? 'runs' : '').data?.runs ?? [];
  const links = [
    [House, t('Главная', 'Home'), '/'],
    [Layers, t('Модели', 'Models'), '/models'],
    [SquareTerminal, t('Агенты', 'Agents'), '/agents'],
    [Monitor, t('Машины', 'Machines'), '/machines'],
  ] as const;
  useEffect(() => {
    document.documentElement.lang = a.locale;
  }, [a.locale]);
  useEffect(() => {
    set('');
    query('');
    window.scrollTo(0, 0);
  }, [pathname]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        set('find');
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const brand = (
    <Link to="/" className="brand">
      <img src="/mark.svg" />
      workspace
    </Link>
  );
  return (
    <>
      <aside>
        {brand}
        <nav>
          {links.map(([Icon, label, path]) => (
            <NavLink to={path} key={path}>
              <Icon />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="foot">
          <Link to="/profile" className="row">
            <Box /> {t('Тариф', 'Plan')} {a.plan[0].toUpperCase() + a.plan.slice(1)}
            <ChevronRight />
          </Link>
          <small className="inline">
            <i className={live.isError ? 'dot bad' : 'dot'} />
            {live.isError ? 'Offline' : t('Сервер в сети', 'Server online')}
          </small>
        </div>
      </aside>
      <header>
        {brand}
        <button className="search" aria-label="Поиск" onClick={() => set('find')}>
          <Search />
          <span>{t('Поиск', 'Search')}</span>
          <kbd>Ctrl K</kbd>
        </button>
        {a.testAdapters && (
          <small className="warn" title="Тестовые адаптеры · без инференса">
            TEST
          </small>
        )}
        {mini && (
          <Link className="compact" to={'/agents/' + run.id}>
            <Activity />
            {status(run, a.locale)}
          </Link>
        )}
        <button aria-label="Уведомления" className="bell" onClick={() => set('alerts')}>
          <Bell />
          {!!alerts?.unread && <i className="dot" />}
        </button>
        <Link aria-label="Профиль" className="avatar" to="/profile">
          {a.name
            .split(' ')
            .map((w) => w[0])
            .join('')
            .slice(0, 2)
            .toUpperCase()}
        </Link>
      </header>
      <main>
        {live.isError && (
          <p className="warn">
            Offline · {t('Последняя связь', 'Last sync')} {date(live.data?.serverNow || '')}
          </p>
        )}
        <Suspense fallback="…">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/agents" element={<Agents />} />
            <Route path="/agents/new" element={<NewRun />} />
            <Route path="/agents/:id" element={<Session key={pathname} />} />
            <Route path="/models/:page?" element={<Models key={pathname} />} />
            <Route path="/machines/:page?" element={<Machines />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/openrouter" element={<OpenRouter />} />
            <Route path="*" element={<Link to="/">workspace</Link>} />
          </Routes>
        </Suspense>
      </main>
      {mini && (
        <Link to={'/agents/' + run.id} className="mini">
          <div>
            <Clock r={run} frozen={live.isError} />
            <small>{run.projectName}</small>
          </div>
          <span className={run.status === 'awaiting_approval' ? 'warn' : ''}>{status(run, a.locale)}</span>
          <ChevronUp />
        </Link>
      )}
      {popup === 'find' && (
        <Modal title={t('Быстрый переход', 'Quick switch')} close={() => set('')}>
          <input
            autoFocus
            placeholder={t('Раздел или задача', 'Section or task')}
            value={search}
            onChange={(e) => query(e.target.value)}
          />
          {[
            ...links,
            [Plus, t('Новая задача', 'New task'), '/agents/new'],
            ...commands.map((r: any) => [Clock3, r.title, '/agents/' + r.id]),
          ]
            .filter(([, label]) => label.toLowerCase().includes(search.toLowerCase()))
            .map(([Icon, label, url]) => (
              <button
                key={url}
                onClick={() => {
                  nav(url);
                  set('');
                }}
              >
                <Icon />
                {label}
              </button>
            ))}
        </Modal>
      )}
      {popup === 'alerts' && (
        <Modal title={t('Уведомления', 'Notifications')} close={() => set('')}>
          {!alerts?.notifications.length && <p>{t('Пока нет уведомлений', 'No notifications')}</p>}
          {alerts?.notifications.map((n: NotificationDTO) => (
            <button
              key={n.id}
              onClick={async () => {
                const x = await act('notifications/' + n.id + '/read');
                if (x?.runId) nav('/agents/' + x.runId);
                set('');
              }}
            >
              {!n.readAt && <i className="dot" />}
              {n.title} · {date(n.createdAt)}
            </button>
          ))}
          {!!alerts?.unread && (
            <button onClick={() => act('notifications/read-all')}>
              <Check />
              Прочитать все
            </button>
          )}
        </Modal>
      )}
    </>
  );
}
function App() {
  const { data, error } = useData('auth/me');
  return (
    <>
      <Toast />
      {!data ? (
        <p className="narrow">{error ? 'Offline · нет связи с сервером' : 'workspace …'}</p>
      ) : data.account ? (
        <account.Provider value={data.account}>
          <Shell />
        </account.Provider>
      ) : (
        <Login local={data.localAvailable} />
      )}
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={qc}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </QueryClientProvider>,
);
if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js');
