import { useContext, useState, useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Check,
  Clock3,
  ChevronRight,
  ArrowLeft,
  Pause,
  Play,
  Square,
  ChevronDown,
  ShieldQuestion,
  Download,
  Plus,
  FileCode,
  Terminal,
  ArrowUpRight,
  Send,
  Activity,
} from 'lucide-react';
import { account, act, api, date, Modal, money, notice, refresh, Tabs, useData, useT } from './ui';
import {
  ACTIVE_RUN_STATUSES,
  type AppConfigDTO,
  type RunDTO,
  type RunSnapshotDTO,
  type Locale,
  type ModelDescriptor,
  type LocalRuntimeStatus,
} from '../../shared/types';
import { DEMO, STATUS_LABELS } from '../../shared/demo';
const runTitle = (r: RunDTO, locale: Locale) =>
  locale === 'en' && r.title === DEMO.title ? 'Fix title search' : r.title;
export const status = (r: RunDTO, l: Locale) =>
  r.outcome === 'verification_declined'
    ? l === 'ru'
      ? 'Проверка отклонена'
      : 'Verification declined'
    : STATUS_LABELS[r.status][l];
const active = (r: RunDTO) => ACTIVE_RUN_STATUSES.includes(r.status);
export function Clock({ r, frozen = false }: { r: RunDTO; frozen?: boolean }) {
  const [delta, set] = useState(0);
  useEffect(() => {
    set(0);
    if (!r.timing.activeSince || frozen) return;
    const start = performance.now(),
      timer = setInterval(() => set(performance.now() - start), 250);
    return () => clearInterval(timer);
  }, [r.timing.serverNow, frozen]);
  const s = Math.floor((r.elapsedMs + delta) / 1000);
  return (
    <time>
      {[...(s >= 3600 ? [Math.floor(s / 3600)] : []), Math.floor(s / 60) % 60, s % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':')}
    </time>
  );
}
export function RunLink({ r }: { r: RunDTO }) {
  const l = useContext(account).locale;
  return (
    <Link className="line" to={'/agents/' + r.id}>
      <span className={'circle ' + (r.outcome === 'tests_passed' ? 'ok' : active(r) ? '' : 'warn')}>
        {active(r) ? <Activity /> : r.outcome === 'tests_passed' ? <Check /> : <Square />}
      </span>
      <div>
        {runTitle(r, l)}
        <small>
          {status(r, l)} · {date(r.createdAt)}
        </small>
      </div>
      <Clock r={r} />
      <ChevronRight />
    </Link>
  );
}
function DesktopReview(){
  const t=useT();
  const {data}=useData<{review:null|{id:string;title:string;preview:string;action:string;model:string;expires:number}}>('desktop-review',2500);
  const r=data?.review;
  if(!r||r.expires<=Date.now())return null;
  return <section className="stack" key={r.id}>
    <small>Workspace Native · {r.model}</small>
    <b>{r.title}</b>
    <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'40dvh',overflowY:'auto'}}>{r.preview}</pre>
    <div className="row">
      <button onClick={()=>act('desktop-review/decision',{id:r.id,allow:false})}>{t('Отклонить','Deny')}</button>
      <button className="primary" onClick={()=>{
        if(confirm(`${r.action} · ${r.title}?`))void act('desktop-review/decision',{id:r.id,allow:true});
      }}>{r.action}</button>
    </div>
  </section>
}
export function Agents() {
  const t = useT(),
    l = useContext(account).locale;
  const tabs = t(
    'Все|В работе|Ждут решения|Завершены|Ошибки|Отмены',
    'All|Active|Pending|Completed|Failed|Cancelled',
  ).split('|');
  const [i, set] = useState(0);
  const rows =
    useData<{ runs: RunDTO[] }>('runs?limit=200', 3000).data?.runs.filter(
      (r) =>
        [
          true,
          active(r),
          r.status === 'awaiting_approval',
          r.status === 'succeeded',
          ['limit_reached', 'failed'].includes(r.status),
          r.status === 'cancelled',
        ][i],
    ) ?? [];
  const day = (r: RunDTO) => new Date(r.createdAt).toLocaleDateString(l, { dateStyle: 'long' });
  return (
    <div className="stack">
      <div className="row">
        <h1>{t('Агенты', 'Agents')}</h1>
        <Link className="btn primary" to="/agents/new">
          <Plus />
          {t('Новая задача', 'New task')}
        </Link>
      </div>
      <DesktopReview/>
      <Tabs value={tabs[i]} items={tabs} set={(s) => set(tabs.indexOf(s))} />
      <section>
        {!rows.length && <p>{t('Нет задач с этим статусом', 'No matching runs')}</p>}
        {rows.map((r, j) => (
          <div key={r.id}>
            {(!j || day(rows[j - 1]) !== day(r)) && <h3>{day(r)}</h3>}
            <RunLink r={r} />
          </div>
        ))}
      </section>
    </div>
  );
}
export function NewRun() {
  const { data: c } = useData<AppConfigDTO>('config'),
    t = useT(),
    nav = useNavigate();
  const models = useData<{ local: LocalRuntimeStatus[]; cloud: ModelDescriptor[] }>('models').data;
  const [model, setModel] = useState('');
  const [machine, selectMachine] = useState('');
  const devices = useData('devices').data ?? [];
  const rentals = useData('rentals').data;
  const container = rentals?.machines.find((m: any) => m.id === machine);
  const testMode = useContext(account).testAdapters;
  const options = [...(models?.local.flatMap((r) => r.models) ?? []), ...(models?.cloud ?? [])];
  const selected = options.find((m) => m.id === model);
  const [key] = useState(() => crypto.randomUUID()),
    [busy, set] = useState(false),
    [minutes, time] = useState(20),
    [usd, budget] = useState('1.00');
  if (!c) return <>…</>;
  const d = c.demo,
    reserve = machine ? 0 : d.ratePerMinuteMicros * minutes;
  return (
    <form
      className="stack narrow"
      onSubmit={async (e) => {
        e.preventDefault();
        if (
          model &&
          !testMode &&
          !confirm(
            `${selected?.providerLabel} · ${selected?.label}: ${t('передать задачу, search.mjs и пример ошибки? Модель может загрузиться в память.', 'send the task, search.mjs and a failing example? Model may load into memory.')}`,
          )
        )
          return;
        if (
          container &&
          !confirm(
            t(
              'Отправить обе версии двух учебных файлов в контейнер Daytona для тестирования?',
              'Send both versions of the two exercise files to Daytona for tests?',
            ),
          )
        )
          return;
        set(true);
        const x = await act('runs', {
          ...(machine ? { machineId: machine, consentMachineId: machine } : {}),
          ...(model ? { executor: 'guided', modelId: model, consentModelId: model } : {}),
          projectId: d.projectId,
          instruction: d.instruction,
          idempotencyKey: key,
          budgetMicros: Math.round(Number(usd) * 1e6),
          timeLimitMinutes: minutes,
        });
        set(false);
        if (x) nav('/agents/' + x.run.id);
      }}
    >
      <Link to="/agents" className="inline">
        <ArrowLeft />
        {t('Агенты', 'Agents')}
      </Link>
      <h1>{t('Новая задача', 'New task')}</h1>
      <section>
        <h2>{t(d.title, 'Fix title search')}</h2>
        <p>{t(d.instruction, 'Ignore leading and trailing spaces in search queries and add a regression test.')}</p>
        {[
          [t('Проект', 'Project'), d.projectName],
          [
            t('Исполнитель', 'Executor'),
            model ? t('Выбор правки моделью', 'Model-selected edit') : t('Встроенный · демо', 'Built-in · demo'),
          ],
        ].map(([label, v]) => (
          <div key={label} className="row line">
            <small>{label}</small>
            {v}
          </div>
        ))}
        <label>
          {t('Машина для тестов', 'Test runner')}
          <select value={machine} onChange={(e) => selectMachine(e.target.value)}>
            <option value="">{t('Демо-стенд · Node.js 22', 'Demo runner · Node.js 22')}</option>
            {devices.map((d: any) => (
              <option
                key={d.id}
                value={d.id}
                disabled={d.status !== 'online' || !d.projects.some((p: any) => p.name === 'reading-list')}
              >
                {d.name} · {d.status}
              </option>
            ))}
            {!rentals?.test &&
              rentals?.machines.map((m: any) => (
                <option key={m.id} value={m.id} disabled={m.status !== 'started' || m.name !== 'Node.js'}>
                  Daytona · {m.name} · {m.status}
                </option>
              ))}
          </select>
        </label>
        {machine && (
          <p>
            {container
              ? t(
                  'Daytona получает две версии файлов. Аренда оплачивается отдельно.',
                  'Daytona receives both file versions. Rental is billed separately.',
                )
              : t(
                  'ПК проверит встроенную копию по контрольной сумме.',
                  'PC checks its bundled copy against the digest.',
                )}
          </p>
        )}
        <label>
          {t('Модель', 'Model')}
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">{t('Фиксированный сценарий без LLM', 'Fixed task, no LLM')}</option>
            {options.map((m) => (
              <option key={m.id} value={m.id} disabled={m.source === 'cloud' && !m.modes?.byok}>
                {m.label} ·{' '}
                {m.source === 'cloud' ? (m.modes?.byok ? 'BYOK' : t('нужен ключ', 'add key')) : m.providerLabel}
              </option>
            ))}
          </select>
        </label>
        <p>
          {selected
            ? testMode
              ? t('Тестовый адаптер · без инференса', 'Test adapter · no inference')
              : `${selected.providerLabel} · ${selected.label} · ${t('Модель получит search.mjs и выберет одно из четырёх преобразований.', 'Model receives search.mjs and chooses one of four transformations.')}`
            : t(
                'Изменения и проверка патча выполняются в копиях reading-list на сервере.',
                'Edits and patch verification use server copies of reading-list.',
              )}
        </p>
      </section>
      <section className="stack">
        <h2>{t('Ограничения', 'Limits')}</h2>
        <div className="pair">
          <label>
            {t('Время, мин', 'Time, min')}
            <input
              type="number"
              min={1}
              max={120}
              required
              value={minutes || ''}
              onChange={(e) => time(+e.target.value)}
            />
          </label>
          <label>
            {t('Бюджет, USD', 'Budget, USD')}
            <input
              type="number"
              min="0.01"
              step=".01"
              required
              value={usd}
              onChange={(e) => budget(e.target.value)}
            />
          </label>
        </div>
        <small>
          {t(
            'Чтение и запись двух файлов. Повтор тестов — с разрешения.',
            'Read/write two files. Test rerun requires approval.',
          )}
        </small>
        <div className="row">
          {t('Резерв · тестовый тариф', 'Hold · test pricing')}
          <strong>{money(reserve)}</strong>
        </div>
        <small>
          {selected?.source === 'cloud'
            ? t('Провайдер списывает отдельно, вне бюджета: ', 'Provider billed separately, outside budget: ') +
              money(selected.pricing.inputPerMillionMicros) +
              ' / ' +
              money(selected.pricing.outputPerMillionMicros) +
              ' per 1M'
            : t('Модель $0', 'Model $0')}{' '}
          ·{' '}
          {machine
            ? container
              ? `Daytona max ${money(container.max)}`
              : 'CPU $0 · Storage $0'
            : t('вычисления $0.04/мин · хранение $0', 'compute $0.04/min · storage $0')}
        </small>
        {reserve > Number(usd) * 1e6 && (
          <span className="warn">
            {t('Увеличьте бюджет или уменьшите время', 'Increase budget or reduce time')}
          </span>
        )}
        <button className="primary" disabled={busy || (!machine && !d.enabled) || reserve > Number(usd) * 1e6}>
          <Play />
          {t('Подтвердить запуск', 'Confirm run')}
        </button>
      </section>
    </form>
  );
}
export function Session({ id, compact = false }: { id?: string; compact?: boolean }) {
  const params = useParams(),
    path = 'runs/' + (id ?? params.id),
    a = useContext(account),
    t = useT();
  const q = useData<RunSnapshotDTO>(path),
    s = q.data,
    r = s?.run,
    approval = s?.activeApproval;
  const [dialog, show] = useState(''),
    [busy, lock] = useState(false),
    [applied, save] = useState<any>();
  const running = r && active(r);
  const list = useData(!compact ? 'runs' : '');
  useEffect(() => {
    if (!running || !s) return;
    let cursor = s.latestSeq;
    const es = new EventSource('/api/' + path + '/events?after=' + cursor);
    const sync = () => void q.refetch();
    es.addEventListener('run-event', (e) => {
      const seq = Number(e.lastEventId);
      if (seq > cursor) {
        cursor = seq;
        sync();
      }
    });
    es.addEventListener('reset', () => {
      cursor = 0;
      sync();
    });
    es.addEventListener('end', () => {
      es.close();
      refresh();
    });
    const timer = setInterval(sync, 4000);
    return () => {
      clearInterval(timer);
      es.close();
    };
  }, [running, path]);
  if (!s || !r) return <p>{q.error?.message || '…'}</p>;
  const machineName = r.machineKind === 'demo' ? t(r.machineLabel ?? '', 'Demo runner · Node.js 22') : r.machineLabel;
  const steps = new Map<string, any>();
  for (const e of s.events) {
    const p = e.payload;
    if (e.type.startsWith('step.')) steps.set(String(p.stepId), { ...p, pending: e.type === 'step.started' });
    if (e.type === 'user.message') steps.set(e.eventId, { verb: p.text, detail: t('Заметка', 'Note') });
    if (e.type === 'approval.resolved') steps.set(e.eventId, { verb: p.note });
  }
  const result = r.result,
    diff = s.artifacts.find((x) => x.kind === 'diff');
  async function decide(decision: string) {
    if (!approval || busy) return;
    lock(true);
    await act(path + '/approvals/' + approval.id + '/decision', {
      operationHash: approval.operationHash,
      decision,
      idempotencyKey: approval.id + decision,
    });
    lock(false);
    show('');
    refresh();
  }
  return (
    <div className={compact ? '' : 'sessionLayout'}>
      <div className="stack">
        {!compact && (
          <div className="row">
            <Link to="/agents" className="inline">
              <ArrowLeft />
              {t('Агенты', 'Agents')}
            </Link>
            <Link to="/models" className="inline">
              {t('Свернуть', 'Minimize')}
              <ChevronDown />
            </Link>
          </div>
        )}
        <section className="stack">
          <div className="row">
            <small>
              {r.projectName} · {machineName} · {r.modelSource === 'builtin' ? t(r.modelLabel ?? '', 'Built-in') : r.modelLabel}
            </small>
            {compact ? (
              <Link to={'/agents/' + r.id}>
                <ArrowUpRight />
              </Link>
            ) : (
              <small>{date(r.createdAt)}</small>
            )}
          </div>
          <h2>{runTitle(r, a.locale)}</h2>
          <div className="row">
            <div className="timer">
              <Clock r={r} frozen={q.isError} />
            </div>
            <div
              className={
                approval || result?.tests.rerunSkipped ? 'warn' : r.outcome === 'tests_passed' ? 'ok' : ''
              }
            >
              {status(r, a.locale)}
              <small>
                {money(r.costs.totalMicros)} · {t('тестовый тариф', 'test rate')}
              </small>
            </div>
          </div>
          {approval && (
            <button className="primary" onClick={() => show('approve')}>
              <ShieldQuestion />
              {t('Проверить команду', 'Review command')}
            </button>
          )}
          {running && (
            <div className="pair">
              {['running', 'paused', 'pausing'].includes(r.status) && (
                <button onClick={() => act(path + (r.status === 'running' ? '/pause' : '/resume'))}>
                  {r.status === 'running' ? (
                    <>
                      <Pause />
                      {t('Пауза', 'Pause')}
                    </>
                  ) : (
                    <>
                      <Play />
                      {t('Продолжить', 'Resume')}
                    </>
                  )}
                </button>
              )}
              <button onClick={() => show('stop')}>
                <Square />
                {t('Остановить', 'Stop')}
              </button>
            </div>
          )}
          {r.error && <p className="bad">{r.error}</p>}
          {result && (
            <>
              <b className={result.tests.rerunSkipped ? 'warn' : ''}>
                {result.outcome === 'tests_passed'
                  ? t(result.summary, 'Search now ignores surrounding spaces. The patch passed all tests in a clean checkout.')
                  : result.outcome === 'verification_declined'
                    ? t(result.summary, 'You declined the test rerun. The diff and patch are available but unverified.')
                    : result.summary}
              </b>
              {result.tests.before&&<small>{t('До исправления','Before fix')}: {result.tests.before.passed}/{result.tests.before.total}</small>}
              {result.tests.rerunSkipped ? (
                <Link to="/agents/new">{t('Запросить новый запуск','Start a new run')} →</Link>
              ) : (
                result.tests.after && (
                  <b className={r.outcome==='tests_passed'?'ok':'bad'}>
                    {t('Тесты', 'Tests')}: {result.tests.after.passed}/{result.tests.after.total}
                  </b>
                )
              )}
              <small>
                {t('Модель', 'Model')} {r.modelSource==='byok'?t('BYOK · отдельно','BYOK · separate'):money(r.costs.modelMicros)} · CPU {r.machineKind==='container'?t('в аренде','rental'):money(r.costs.computeMicros)} ·{' '}
                {t('Хранение', 'Storage')} {money(r.costs.storageMicros)}
              </small>
            </>
          )}
        </section>
        {diff && (
          <section className="stack">
            <h2>{t('Изменения', 'Changes')}</h2>
            <small>Git · {r.baseRevision}</small>
            {result?.changedFiles.map((f) => (
              <div className="inline" key={f.path}>
                <FileCode />
                {f.path}
                <span className="ok">+{f.additions}</span>
                <span className="bad">−{f.deletions}</span>
              </div>
            ))}
            <pre>
              {diff.content?.split('\n').map((l, i) => (
                <div key={i} className={l.startsWith('+') ? 'ok' : l.startsWith('-') ? 'bad' : ''}>
                  {l}
                </div>
              ))}
            </pre>
            {s.artifacts
              .filter((x) => x.kind !== 'diff')
              .map((x) => (
                <a
                  className={'btn ' + (x.kind === 'patch' ? 'primary' : '')}
                  key={x.id}
                  download
                  href={`/api/${path}/artifacts/${x.id}`}
                >
                  <Download />
                  {x.kind === 'patch' ? t('Скачать патч', 'Download patch') : x.name}
                </a>
              ))}
            {r.outcome === 'tests_passed' && (
              <button
                disabled={busy}
                onClick={async () => {
                  lock(true);
                  save(await act(path + '/apply'));
                  lock(false);
                }}
              >
                {t('Применить к чистой копии и проверить', 'Apply to clean copy and test')}
              </button>
            )}
            {applied && (
              <p>
                {applied.relativePath} · {applied.testsPassed}/{applied.testsTotal}
              </p>
            )}
          </section>
        )}
        <section>
          <h2>{t('Журнал действий', 'Activity log')}</h2>
          {[...steps].map(([k, p]) => (
            <details key={k}>
              <summary className="line">
                <span className={'circle ' + (p.pending ? '' : p.status === 'failed' ? 'warn' : 'ok')}>
                  {p.pending ? <Clock3 /> : <Check />}
                </span>
                <div>
                  {p.verb} {p.object}
                  <small>{p.detail}</small>
                </div>
                {p.tests && (
                  <small>
                    {p.tests.passed}/{p.tests.total}
                  </small>
                )}
                <ChevronRight />
              </summary>
              <pre>{p.diff || p.output || p.summary || JSON.stringify(p.call ?? p, null, 2)}</pre>
            </details>
          ))}
          {running && (
            <form
              className="inline"
              onSubmit={async (e) => {
                e.preventDefault();
                const f = e.currentTarget;
                if (await act(path + '/messages', { text: new FormData(f).get('text') })) f.reset();
              }}
            >
              <input required name="text" placeholder={t('Заметка к запуску', 'Run note')} />
              <button aria-label="Отправить">
                <Send />
              </button>
            </form>
          )}
        </section>
        {dialog === 'approve' && (
          <Modal title={t('Нужно разрешение', 'Approval needed')} close={() => show('')}>
            {approval ? (
              <>
                <pre>{approval.payload.argv.join(' ')}</pre>
                <b>
                  {r.projectName}/{approval.payload.cwd} · {machineName}
                </b>
                <p>{approval.tool === 'run_tests'
                  ? t(approval.payload.reason ?? '', 'The runner needs your permission to rerun the tests after editing the search function.')
                  : approval.payload.reason}</p>
                <small>{approval.tool === 'run_tests' && r.machineKind === 'demo'
                  ? t(approval.payload.consequences ?? '', 'Three tests will run in the working copy. If they pass, the server will apply the patch and test it again in a clean checkout. The test rate of $0.04/min continues while you decide. Declining skips the rerun.')
                  : approval.payload.consequences}</small>
                <span className="warn">
                  {t('До', 'Until')} {date(approval.expiresAt)}
                </span>
                <button disabled={busy || q.isError} onClick={() => decide('allow_once')}>
                  {t('Разрешить один раз', 'Allow once')}
                </button>
                <button disabled={busy || q.isError} onClick={() => decide('deny')}>
                  {t('Отклонить', 'Decline')}
                </button>
              </>
            ) : (
              <p>{t('Запрос закрыт или обработан на другом устройстве', 'Request closed or handled elsewhere')}</p>
            )}
          </Modal>
        )}
        {dialog === 'stop' && (
          <Modal title={t('Остановить задачу?', 'Stop task?')} close={() => show('')}>
            <button
              onClick={() => {
                void act(path + '/cancel');
                show('');
              }}
            >
              {t('Остановить', 'Stop')}
            </button>
          </Modal>
        )}
      </div>
      {!compact && (
        <section className="rail">
          <h2>{t('Запуски', 'Runs')}</h2>
          {list.data?.runs.map((x: RunDTO) => (
            <RunLink r={x} key={x.id} />
          ))}
        </section>
      )}
    </div>
  );
}
