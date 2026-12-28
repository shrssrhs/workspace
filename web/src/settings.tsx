import { useContext, useState } from 'react';
import { Install } from './install';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { Download, Monitor, Plus, LogOut } from 'lucide-react';
import { account, act, date, Modal, money, notice, Tabs, useData, useT } from './ui';
import type { AppConfigDTO, DeviceDTO, UsageEntryDTO } from '../../shared/types';
export function Machines() {
  const t = useT(),
    nav = useNavigate(),
    { page } = useParams();
  const [pair, set] = useState<any>(),
    [template, pick] = useState('Node.js'),
    [min, time] = useState(20);
  const { data: devices } = useData<DeviceDTO[]>('devices', 5000),
    { data: p } = useData(pair ? 'pairs/' + pair.id : '', 1500),
    { data: r } = useData('rentals', 5000);
  const tabs = [t('Свои ПК', 'My PCs'), t('Аренда', 'Rent')],
    rent = page === 'rent';
  const gb = (v?: number | null) =>
    v == null ? t('Недоступно', 'Unavailable') : (v / 2 ** 30).toFixed(1) + ' GiB';
  async function close() {
    if (pair && p?.status !== 'confirmed') await act('pairs/' + pair.id, {}, 'DELETE');
    set(null);
    nav('/machines');
  }
  return (
    <div className="stack narrow">
      <h1>{t('Машины', 'Machines')}</h1>
      <Tabs items={tabs} value={tabs[+rent]} set={(s) => nav(s === tabs[0] ? '/machines' : '/machines/rent')} />
      {!rent ? (
        <>
          <section className="stack">
            <h2>{t('Подключить ПК', 'Connect PC')}</h2>
            <p>
              {t(
                'Утилита передаёт показатели системы и список локальных моделей. На ПК разрешены только тесты встроенного проекта reading-list.',
                'The utility reports system metrics and local models. Only bundled reading-list tests are permitted.',
              )}
            </p>
            <button className="primary" onClick={() => nav('/machines/connect')}>
              <Plus />
              {t('Подключить ПК', 'Connect PC')}
            </button>
          </section>
          {devices?.map((d) => {
            const x = d.telemetry;
            return (
              <section className="stack" key={d.id}>
                <h2>
                  <Monitor /> {d.name} · {d.status}
                </h2>
                <small>
                  {d.platform} · {date(d.lastSeenAt || '')}
                </small>
                <p>
                  CPU · {x?.cpuModel} {x?.cpuPercent == null ? '—' : x.cpuPercent + '%'}
                  <br />
                  RAM · {gb(x?.memoryUsedBytes)} / {gb(x?.memoryTotalBytes)}
                  <br />
                  GPU · {x?.gpuName ?? '—'} · VRAM {gb(x?.vramTotalBytes)}
                  <br />
                  {t('Свободно', 'Free disk')} · {gb(x?.diskFreeBytes)} · {x?.latencyMs ?? '—'} ms
                </p>
                <button onClick={() => confirm('Отозвать доступ ПК?') && act('devices/' + d.id, {}, 'DELETE')}>
                  {t('Отозвать', 'Revoke')}
                </button>
              </section>
            );
          })}
          {page === 'connect' && (
            <Modal title={t('Подключить ПК', 'Connect PC')} close={close}>
              <p>
                {t(
                  'В папке проекта запустите утилиту и введите одноразовый код.',
                  'Run the utility in the project directory and enter the one-time code.',
                )}
              </p>
              <pre>pnpm utility connect</pre>
              {!pair ? (
                <button onClick={async () => set(await act('pairs'))}>{t('Получить код', 'Get code')}</button>
              ) : p?.status === 'claimed' ? (
                <button className="primary" onClick={() => act('pairs/' + pair.id + '/confirm')}>
                  {t('Подтвердить', 'Confirm')} {p.name} · {p.platform}
                </button>
              ) : p && p.status !== 'pending' ? (
                <b>{p.status}</b>
              ) : (
                <>
                  <img style={{ alignSelf: 'center' }} src={pair.qr} />
                  <h1>{pair.code}</h1>
                  <small>{date(pair.expires)}</small>
                </>
              )}
              <button onClick={close}>
                {p?.status === 'confirmed' ? t('Готово', 'Done') : t('Отмена', 'Cancel')}
              </button>
            </Modal>
          )}
        </>
      ) : (
        r && (
          <section className="stack">
            <h2>Daytona · Linux {t('контейнер, не VM', 'container, not a VM')}</h2>
            <select value={template} onChange={(e) => pick(e.target.value)}>
              {r.templates.map((v: string) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <label>
              {t('Срок жизни, мин', 'Lifetime, min')}
              <input type="number" min={1} max={r.limit} value={min} onChange={(e) => time(+e.target.value)} />
            </label>
            <small>
              {t('Автоостановка при простое', 'Stop after idle')} · {r.idle} min · max{' '}
              {money(r.rate ? min * r.rate : null)}
            </small>
            {!r.configured ? (
              <p className="warn">
                {t(
                  'Аренда не настроена. Нужны ключ Daytona и проверенный тариф.',
                  'Rental unavailable. Configure a Daytona key and verified rates.',
                )}
              </p>
            ) : (
              <button
                disabled={min < 1 || min > r.limit}
                onClick={() =>
                  (r.test ||
                    confirm('Реальная платная аренда Daytona. Создать пустой контейнер без передачи проекта?')) &&
                  act('rentals', { template, minutes: min, max: min * r.rate, confirm: true })
                }
              >
                {r.test ? 'Тест аренды · без ресурсов' : t('Арендовать', 'Rent')}
              </button>
            )}
            {r.machines.map((m: any) => (
              <div className="row" key={m.id}>
                {m.name} · {m.status} · {date(m.expires)}
                {!['stopped', 'destroyed', 'deleted'].includes(m.status) && (
                  <button onClick={() => act('rentals/' + m.id + '/stop')}>{t('Остановить', 'Stop')}</button>
                )}
              </div>
            ))}
          </section>
        )
      )}
    </div>
  );
}
export function OpenRouter() {
  const t = useT();
  const a = useContext(account);
  const { data } = useData<AppConfigDTO>('config');
  const provider = data?.providers.find((p) => p.id === 'openrouter');
  const [busy, setBusy] = useState(false);
  const path = 'providers/openrouter/key';
  return (
    <section className="stack narrow">
      <h2>OpenRouter</h2>
      {!a.testAdapters && <Link className="btn" to="/models/new?model=openrouter%2Ffree">{t('Выбрать модель','Choose model')} ▾</Link>}
      {a.testAdapters ? (
        <p>{t('В режиме TEST ключи отключены. Запустите openrouter.cmd и откройте http://127.0.0.1:8788/openrouter.',
          'Keys are disabled in TEST. Run pnpm openrouter and open http://127.0.0.1:8788/openrouter.')}</p>
      ) : !provider ? '…' : (
        <>
          {provider.keyHint && (
            <>
              <b className="ok">{t('Подключено', 'Connected')} · {provider.keyHint}</b>
              <Link className="btn primary" to="/models/new?model=openrouter%2Ffree">
                {t('Начать чат', 'Start chat')} · OpenRouter Free
              </Link>
              <small>{t('OpenRouter выбирает бесплатную модель. Доступность и лимиты зависят от провайдера.',
                'OpenRouter selects a free model. Availability and rate limits vary.')}</small>
            </>
          )}
          <p>{t('История чата и вложения передаются OpenRouter и выбранному провайдеру модели. Платные запросы списываются с вашего счёта OpenRouter.',
            'OpenRouter and the model provider receive your chat history and attachments. Paid requests use your OpenRouter credits.')}</p>
          <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener noreferrer">
            {t('Создать API-ключ в OpenRouter', 'Create an OpenRouter API key')} ↗
          </a>
          <form className="stack" onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const form = e.currentTarget;
            setBusy(true);
            const saved = await act(path, Object.fromEntries(new FormData(form)), 'PUT');
            setBusy(false);
            if (saved) {
              form.reset();
              notice(t('Ключ OpenRouter проверен и сохранён', 'OpenRouter key verified and saved'));
            }
          }}>
            <input aria-label="OpenRouter API key" type="password" name="apiKey" autoComplete="off"
              required disabled={busy} placeholder="sk-or-…" />
            <small>{t('Проверка без отправки сообщений', 'Validation without sending a prompt')} · {provider.baseUrlHost}
              {' · '}{t('Ключ хранится на сервере в зашифрованном виде.', 'Stored encrypted on the server.')}</small>
            <button disabled={busy} className={provider.keyHint ? '' : 'primary'}>
              {busy ? t('Проверка…', 'Checking…') : provider.keyHint ? t('Заменить ключ', 'Replace key') : t('Подключить OpenRouter', 'Connect OpenRouter')}
            </button>
          </form>
          {provider.keyHint && <button disabled={busy} onClick={() => act(path, {}, 'DELETE')}>
            {t('Удалить ключ из workspace', 'Remove key from workspace')}
          </button>}
        </>
      )}
    </section>
  );
}

export function Profile() {
  const t = useT(),
    a = useContext(account),
    c = useData<AppConfigDTO>('config').data;
  const [period, range] = useState('30d'),
    [category, filter] = useState(''),
    [payment, set] = useState<any>();
  const params = '?period=' + period + '&category=' + category,
    u = useData('usage' + params).data,
    sessions = useData('sessions').data?.sessions;
  const cats: Record<string, string> = {
    subscription: t('Подписка', 'Subscription'),
    model_platform: t('Модели с баланса', 'Platform'),
    model_byok: t('Свои ключи · справочно', 'Own keys · reference'),
    compute: t('Вычисления', 'Compute'),
    storage: t('Хранение', 'Storage'),
  };
  async function pay(body: object) {
    set((await act('billing/test-payments', body))?.payment);
  }
  async function logout(all = false) {
    if (await act(all ? 'auth/logout-all' : 'auth/logout')) {
      sessionStorage.clear();
      location.href = '/';
    }
  }
  return (
    <div className="stack narrow">
      <div className="row">
        <div>
          <h1>{t('Профиль', 'Profile')}</h1>
          <small>{a.email}</small>
        </div>
        <button onClick={() => logout()}>
          <LogOut />
          {t('Выйти', 'Sign out')}
        </button>
      </div>
      <Install />
      <section className="stack">
        <h2>{t('Настройки', 'Settings')}</h2>
        <Tabs
          items={['RU', 'EN']}
          value={a.locale.toUpperCase()}
          set={(s) => act('account', { locale: s.toLowerCase() }, 'PATCH')}
        />
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            void act(
              'account/spend-limit',
              { spendLimitMicros: Math.round(Number(new FormData(e.currentTarget).get('limit')) * 1e6) },
              'PUT',
            );
          }}
        >
          {t('Лимит операции, $', 'Operation limit, $')}
          <input required type="number" min={0} step=".01" name="limit" defaultValue={a.spendLimitMicros / 1e6} />
          <button>{t('Сохранить', 'Save')}</button>
        </form>
      </section>
      {u && (
        <section className="stack">
          <div className="row">
            <h2>{t('Расходы', 'Usage')}</h2>
            <a className="btn" href={'/api/usage.csv' + params}>
              <Download /> CSV
            </a>
          </div>
          <div className="inline">
            <Tabs items={['today', '7d', '30d', 'all']} value={period} set={range} />
            <select value={category} onChange={(e) => filter(e.target.value)}>
              <option value="">{t('Все', 'All')}</option>
              {Object.entries(cats).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <h2>{money(u.totals.billableMicros)}</h2>
          <small>
            {t('Тестовый баланс', 'Test balance')} {money(u.balance.balanceMicros)} · {t('резерв', 'held')}{' '}
            {money(u.balance.reservedMicros)} · {t('доступно', 'available')} {money(u.balance.availableMicros)}
          </small>
          {Object.entries(cats)
            .filter(([k]) => !category || category === k)
            .map(([k, v]) => (
              <div className="row" key={k}>
                {v}
                <b>{money(u.totals.byCategory[k].amountMicros + u.totals.byCategory[k].referenceMicros)}</b>
              </div>
            ))}
          {u.entries.map((x: UsageEntryDTO) => (
            <div key={x.id} className="row">
              <small>
                {date(x.occurredAt)} · {x.description}
              </small>
              {money(x.status === 'reference_price_unknown' ? null : x.amountMicros)}
            </div>
          ))}
          {c?.payments.testMode && (
            <button onClick={() => pay({ kind: 'topup', amountMicros: 1000000 })}>
              {t('Пополнить на $1 · тест', 'Add $1 · sandbox')}
            </button>
          )}
        </section>
      )}
      <section className="stack">
        <h2>
          {cats.subscription} · {a.plan}
        </h2>
        <small>{t('Тестовые тарифы. Цены не утверждены.', 'Test plans. Prices pending.')}</small>
        {c?.plans.map((p) => (
          <button
            key={p.id}
            disabled={a.plan === p.id || !c.payments.testMode}
            onClick={() => pay({ kind: 'plan', plan: p.id })}
          >
            {p.name} · {p.concurrentRuns} {t('одновременно', 'concurrent')}
          </button>
        ))}
      </section>
      {payment && (
        <Modal title={t('Тестовый платёж', 'Sandbox payment')} close={() => set(null)}>
          <p>
            {payment.plan} {money(payment.amountMicros)} · {t('Реального списания нет', 'No real charge')}
          </p>
          <button
            onClick={async () => {
              if (await act('billing/test-payments/' + payment.id + '/simulate')) set(null);
            }}
          >
            {t('Провести тестовый платёж', 'Simulate payment')}
          </button>
        </Modal>
      )}
      <section className="stack">
        <h2>{t('Подключения', 'Connections')}</h2>
        <small>
          {t(
            'Ключ проверяется у провайдера и хранится зашифрованным на сервере. Вызовы могут быть платными.',
            'Keys are validated by providers and encrypted on server. Calls may incur charges.',
          )}
        </small>
        <OpenRouter />
        {!a.testAdapters && c?.providers.filter((p) => p.id !== 'openrouter').map((p) => (
          <form
            className="stack"
            key={p.id}
            onSubmit={async (e) => {
              e.preventDefault();
              const f = e.currentTarget;
              if (await act(`providers/${p.id}/key`, Object.fromEntries(new FormData(f)), 'PUT')) {
                f.reset();
                notice('OK');
              }
            }}
          >
            <b>
              {p.label} · {p.baseUrlHost} {p.keyHint}
            </b>
            <div className="inline">
              <input type="password" autoComplete="off" placeholder="API key" required name="apiKey" />
              <button>{t('Сохранить', 'Save')}</button>
              {p.keyHint && (
                <button type="button" onClick={() => act(`providers/${p.id}/key`, {}, 'DELETE')}>
                  ×
                </button>
              )}
            </div>
          </form>
        ))}
      </section>
      <section className="stack">
        <h2>{t('Безопасность', 'Security')}</h2>
        {sessions?.map((s: any) => (
          <div className="row" key={s.id}>
            <small>
              {s.userAgent} · {date(s.lastSeenAt)}
            </small>
            {!s.current && <button onClick={() => act('sessions/' + s.id, {}, 'DELETE')}>×</button>}
          </div>
        ))}
        <button onClick={() => logout(true)}>{t('Выйти на всех устройствах', 'Sign out everywhere')}</button>
      </section>
    </div>
  );
}
