import { useContext, useState, useEffect, useRef, useLayoutEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Archive,
  ArrowLeft,
  Copy,
  GitBranch,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  Square,
  Star,
  Trash2,
} from 'lucide-react';
import Markdown from 'react-markdown';
import gfm from 'remark-gfm';
import math from 'remark-math';
import katex from 'rehype-katex';
import highlight from 'rehype-highlight';
import 'katex/dist/katex.min.css';
import 'highlight.js/styles/github-dark.css';
import { account, act, api, date, headers, money, notice, refresh, Tabs, useData, useT, qc } from './ui';
import type { ConversationDTO, LocalRuntimeStatus, MessageDTO, ModelDescriptor } from '../../shared/types';
type Catalog = {
  catalog: {source:string; stale?:boolean; updatedAt:string|null};
  local: LocalRuntimeStatus[];
  deviceLocal: LocalRuntimeStatus[];
  cloud: ModelDescriptor[];
  builtin: ModelDescriptor[];
  favorites: string[];
};
const free = (m:ModelDescriptor) => m.pricing.freeRoute ?? (m.id==='openrouter/free' && m.pricing.inputPerMillionMicros===0 && m.pricing.outputPerMillionMicros===0);
function CatalogStatus({data}:{data:Catalog}) {
  const t=useT(), [loading,setLoading]=useState(false);
  if(data.catalog.source!=='OpenRouter') return null;
  return <div className="row"><small>OpenRouter · {data.cloud.length} · {data.catalog.stale
    ? t('Нет связи, резервный список','Offline, fallback list')
    : date(data.catalog.updatedAt!)}</small>
    <button disabled={loading} onClick={async()=>{
      setLoading(true);
      try { qc.setQueryData(['models'],await api('models?refresh=1')); }
      catch { notice(t('Не удалось обновить','Refresh failed')); }
      finally {setLoading(false);}
    }}>{loading?'…':t('Обновить','Refresh')}</button></div>
}
const logos=import.meta.glob<string>('./logos/*.png',{eager:true,import:'default',query:'?url'});
function ModelLogo({id}:{id:string}) {
  const [provider,model]=id.replace(/^~/,'').split('/');
  const key=provider==='google'&&model?.startsWith('gemma')?'gemma':provider==='meta-llama'?'meta':provider==='bytedance-seed'?'bytedance':provider;
  const src=logos[`./logos/${key}.png`];
  return src?<img className="model-logo" alt="" src={src}/>:<i className="model-logo" aria-hidden>{key.slice(0,2).toUpperCase()}</i>;
}
function Picker({models,ids,index,choose,close}:{models:ModelDescriptor[];ids:string[];index:number;choose:(id:string)=>void;close:()=>void}) {
  const t=useT(), [q,search]=useState(''), [filter,set]=useState(''), {data}=useData<Catalog>('models');
  const card=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const el=card.current!, composer=el.parentElement!, viewport=window.visualViewport;
    function position(){
      const r=composer.getBoundingClientRect(), top=viewport?.offsetTop??0, height=viewport?.height??innerHeight;
      const bottom=Math.min(r.top-8,top+height-12);
      const room=bottom-top-12;
      el.style.left=`${r.left}px`;
      el.style.width=`${Math.min(430,r.width)}px`;
      el.style.bottom=`${innerHeight-(room<240?top+height-12:bottom)}px`;
      el.style.maxHeight=`${room<240?height-24:room}px`;
    }
    position();
    const observer=new ResizeObserver(position);
    observer.observe(composer);
    window.addEventListener('scroll',position);
    viewport?.addEventListener('resize',position);
    viewport?.addEventListener('scroll',position);
    return ()=>{
      observer.disconnect();
      window.removeEventListener('scroll',position);
      viewport?.removeEventListener('resize',position);
      viewport?.removeEventListener('scroll',position);
    };
  },[]);
  useEffect(()=>{
    const outside=(e:PointerEvent)=>{if(!card.current?.contains(e.target as Node)&&!(e.target as Element).closest('.model-trigger'))close()};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')close()};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)};
  },[close]);
  const rows=models.filter(m=>(m.label+' '+m.id+' '+m.providerLabel).toLowerCase().includes(q.trim().toLowerCase())
    && (!filter || (filter==='free'?free(m):filter==='fav'?data?.favorites.includes(m.id):m.capabilities.vision)));
  return <div className="model-picker" ref={card} role="dialog" aria-label={t('Выбрать модель','Choose model')}>
    <div className="picker-filters"><input type="search" autoFocus={matchMedia('(pointer:fine)').matches} value={q} onChange={e=>search(e.target.value)} placeholder={t('Поиск моделей…','Search models…')}/>
      <button onClick={close} aria-label={t('Закрыть','Close')}>×</button></div>
    <div className="picker-filters">{[['',t('Все','All')],['free','Free'],['vision','Vision'],['fav','★']].map(([id,label])=>
      <button key={id} aria-pressed={filter===id} onClick={()=>set(id!)}>{label}</button>)}<small>{rows.length}</small></div>
    <div className="picker-results" key={filter+q}>
      {!rows.length && <p>{t('Нет совпадений','No matches')}</p>}
      {rows.map(m=><button key={m.id} disabled={ids.includes(m.id)&&ids[index]!==m.id}
        aria-pressed={ids[index]===m.id} onClick={()=>choose(m.id)}>
        <ModelLogo id={m.id}/><span title={m.id}>{m.label.replace(/^[^:]+: /,'')}</span>
        {free(m)&&<small>Free</small>}{ids[index]===m.id&&'✓'}
      </button>)}
    </div>
  </div>
}
type Detail = { conversation: ConversationDTO; messages: MessageDTO[] };
const gb = (n?: number | null) => (n ? (n / 2 ** 30).toFixed(2) + ' GiB' : '—');
export default function Models() {
  const { page } = useParams(),
    nav = useNavigate(),
    t = useT();
  const testMode = useContext(account).testAdapters;
  const [q, search] = useState(''),
    [archive, setArchive] = useState(false),
    [scope, select] = useState(testMode?'Local':'Cloud'),
    [filter, setFilter] = useState(''),
    [device, pc] = useState('');
  const { data: d } = useData<Catalog>('models');
  const catalog = page === 'catalog';
  const chats = useData(!page ? 'conversations?archived=' + Number(archive) + '&q=' + encodeURIComponent(q) : '');
  if (!d) return <>…</>;
  const local = [...d.local, ...d.deviceLocal],
    runtimes = local.filter((r) => !device || r.endpoint.split('/')[2] === device);
  if (page && !catalog)
    return (
      <Chat
        id={page === 'new' ? '' : page}
        models={d.catalog.source==='OpenRouter'?[...d.cloud,...d.builtin]:[...d.builtin, ...d.local.flatMap((r) => r.models), ...d.cloud]}
      />
    );
  const rows = scope === 'Cloud' ? d.cloud : [...(!device ? d.builtin : []), ...runtimes.flatMap((r) => r.models)];
  const tabs = [t('Чаты', 'Chats'), t('Модели', 'Models')];
  return (
    <div className="stack">
      <div className="row">
        <Tabs
          items={tabs}
          value={tabs[+catalog]}
          set={(x) => nav(x === tabs[0] ? '/models' : '/models/catalog')}
        />
        <Link to="/models/new" className="btn">
          <Plus />
          {t('Чат', 'Chat')}
        </Link>
      </div>
      {!testMode && <Link className="btn" to="/openrouter">
        {d.cloud.some(m => m.provider === 'openrouter' && m.modes?.byok)
          ? t('OpenRouter · подключено', 'OpenRouter · connected')
          : t('Подключить OpenRouter', 'Connect OpenRouter')}
      </Link>}
      <input type="search" placeholder={t('Поиск', 'Search')} value={q} onChange={(e) => search(e.target.value)} />
      {catalog ? (
        <>
          {scope==='Cloud' && <CatalogStatus data={d}/>}
          <div className="inline">
            <Tabs items={['Local', 'Cloud']} value={scope} set={select} />
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">{t('Все', 'All')}</option>
              <option value="fav">★ {t('Избранное', 'Favorites')}</option>
              <option value="free">Free</option>
              <option value="vision">{t('Изображения', 'Images')}</option>
              <option value="tools">{t('Инструменты', 'Tools')}</option>
              <option value="available">{t('Доступны', 'Available')}</option>
            </select>
          </div>
          {scope === 'Local' ? (
            <>
              <select value={device} onChange={(e) => pc(e.target.value)}>
                <option value="">{t('Все машины', 'All machines')}</option>
                {local.map((r) => (
                  <option key={r.endpoint} value={r.endpoint.split('/')[2]}>
                    {r.label}
                  </option>
                ))}
              </select>
              {runtimes.map((r) => (
                <small key={r.endpoint}>
                  {r.label} · {r.status} · {date(r.lastCheckedAt)}
                </small>
              ))}
            </>
          ) : (
            <p>
              {t(
                'Облако получает историю и вложения. Цены за 1 млн токенов: вход / выход.',
                'Cloud providers receive history and attachments. Prices per million input / output tokens.',
              )}
            </p>
          )}
          {rows
            .filter(
              (m) =>
                (m.label + m.providerLabel + m.id).toLowerCase().includes(q.toLowerCase()) &&
                (!filter ||
                  (filter === 'free' ? free(m) : filter === 'fav'
                    ? d.favorites.includes(m.id)
                    : filter === 'available'
                      ? m.available
                      : filter === 'vision'
                        ? m.capabilities.vision
                        : m.capabilities.tools)),
            )
            .map((m) => {
              const fav = d.favorites.includes(m.id),
                p = m.pricing,
                l = m.local;
              return (
                <section key={m.id + l?.deviceId} className="stack">
                  <div className="row">
                    <h2>{m.label}</h2>
                    <button
                      aria-label="Избранное"
                      onClick={() =>
                        fav
                          ? act('models/favorites/' + encodeURIComponent(m.id), {}, 'DELETE')
                          : act('models/favorites', { modelId: m.id })
                      }
                    >
                      <Star fill={fav ? 'currentColor' : 'none'} />
                    </button>
                  </div>
                  <small>
                    {m.providerLabel} · {t('Контекст', 'Context')} {m.capabilities.contextWindow ?? '—'}{' '}
                    {m.capabilities.vision ? ' · Vision' : ''}
                    {m.capabilities.tools ? ' · Tools' : ''}
                  </small>
                  {l ? (
                    <small>
                      {l.deviceName} · {gb(l.sizeBytes)} · {l.quantization ?? '—'} · RAM {gb(l.memoryBytes)} ·{' '}
                      {l.estimatedFit}
                    </small>
                  ) : (
                    <small>
                      {p.requestMicros?`${money(p.requestMicros)} / ${t('запрос','request')}`:`${money(p.inputPerMillionMicros)} / ${money(p.outputPerMillionMicros)}`} · {p.source} ·{' '}
                      {p.updatedAt}
                    </small>
                  )}
                  <p>{m.availabilityNote}</p>
                  {m.chatRoutable || m.provider==='openrouter' ? (
                    <Link className="btn" to={'/models/new?model=' + encodeURIComponent(m.id)}>
                      {t('Новый чат', 'New chat')}
                    </Link>
                  ) : (
                    m.source === 'cloud' && <Link to={m.provider === 'openrouter' ? '/openrouter' : '/profile'}>{t('Подключить ключ', 'Connect key')} →</Link>
                  )}
                </section>
              );
            })}
        </>
      ) : (
        <>
          <button onClick={() => setArchive(!archive)}>
            <Archive />
            {archive ? t('Вернуться к чатам', 'Back to chats') : t('Архив', 'Archive')}
          </button>
          {chats.data?.conversations.length === 0 && <p>{t('Диалогов пока нет', 'No conversations')}</p>}
          {chats.data?.conversations.map((c: ConversationDTO) => (
            <section key={c.id} className="row">
              <Link to={'/models/' + c.id}>
                {c.title}
                <small>
                  {date(c.updatedAt)} · {c.modelId}
                </small>
              </Link>
              <div className="inline">
                <button
                  aria-label="Архив"
                  onClick={() => act('conversations/' + c.id, { archived: !archive }, 'PATCH')}
                >
                  <Archive />
                </button>
                <button
                  aria-label="Удалить"
                  onClick={() =>
                    confirm(t('Удалить чат?', 'Delete conversation?')) &&
                    act('conversations/' + c.id, {}, 'DELETE')
                  }
                >
                  <Trash2 />
                </button>
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
function Chat({ id, models }: { id: string; models: ModelDescriptor[] }) {
  const t = useT(),
    nav = useNavigate(),
    a = useContext(account);
  const path = 'conversations/' + id;
  const { data } = useData<Detail>(id ? path : '');
  const key = a.id + ':draft:' + id;
  const [text, set] = useState(() => sessionStorage.getItem(key) || ''),
    [selection, choose] = useState<string[]>(),
    [picker, openPicker] = useState<number>(),
    [messages, write] = useState<MessageDTO[]>(),
    [busy, lock] = useState(false),
    [parent, edit] = useState<string | null>(),
    [files, attach] = useState<File[]>([]),
    [tab, switchTab] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const mounted=useRef(true)
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[])
  const rows = messages ?? data?.messages ?? [];
  const ids = selection ??
    data?.conversation.comparison ?? [
      data?.conversation.modelId || new URLSearchParams(location.search).get('model') ||
      (!id && models.find(m => m.id === 'openrouter/free' && (m.modes?.byok || models[0].provider==='openrouter'))?.id) || models[0].id,
    ];
  const selected = ids.map((i) => models.find((m) => m.id === i));
  const [modes, setModes] = useState<Record<string, string>>({});
  const [research,setResearch]=useState(false);
  const modeFor = (m: ModelDescriptor) => modes[m.id] ?? (m.modes?.byok ? 'byok' : 'platform');
  const images = files.length > 0 || rows.some((m) => m.attachments?.length);
  const copy = (s: string) => navigator.clipboard.writeText(s).then(() => notice(t('Скопировано', 'Copied')));
  function draft(s: string) {
    set(s);
    if (s.includes('sk-or-')) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, s);
  }
  async function send(retry?: MessageDTO) {
    if (busy || (!retry && !text.trim())) return;
    if (!retry && selected.some(m=>!m?.chatRoutable)) {
      notice(t('Выберите доступную модель или подключите ключ','Choose an available model or connect your key'));
      return;
    }
    if (!retry && text.includes('sk-or-')) {
      notice(t('Введите ключ в разделе OpenRouter, а не в чате.', 'Enter the key in OpenRouter settings, not here.'));
      return;
    }
    const modelIds = retry ? [retry.modelId!] : ids;
    if(research && (modelIds.length!==1 || !models.some(m=>m.id===modelIds[0] && m.provider==='openrouter' && modeFor(m)==='byok'))){
      notice(t('Research: выберите одну модель OpenRouter и свой ключ.','Research requires one OpenRouter model and your own key.'));
      return;
    }
    if (
      modelIds.some((i) => models.find((m) => m.id === i)?.source === 'cloud') &&
      !confirm(
        t(
          'История выбранной ветки и изображения будут переданы облачным моделям: ',
          'Send branch history and images to cloud models: ',
        ) + modelIds.join(', ') + (research?t('\nПоиск и чтение страниц: до 4 вызовов. Возможна доплата даже на Free.','\nSearch and page retrieval: up to 4 calls. Extra charges may apply even on Free.'):''),
      )
    )
      return;
    lock(true);
    let target = id;
    try {
      const attachments = await Promise.all(
        files.map(async (f) => {
          if (f.size > 2097152) throw Error('Максимум 2 МБ');
          return {
            name: f.name,
            mediaType: f.type,
            dataBase64: await new Promise<string>((resolve, reject) => {
              const r = new FileReader();
              r.onload = () => resolve(String(r.result));
              r.onerror = reject;
              r.readAsDataURL(f);
            }),
          };
        }),
      );
      if (!target) target = (await api('conversations', { modelId: modelIds[0] })).conversation.id;
      const url = 'conversations/' + target;
      const billing = Object.fromEntries(
        models.filter((m) => modelIds.includes(m.id) && m.source === 'cloud').map((m) => [m.id, modeFor(m)]),
      );
      const res = await fetch('/api/' + url + '/messages/stream', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          modes: billing,
          research,
          modelIds,
          ...(retry ? { userMessageId: retry.parentId } : { content: text, parentId: parent, attachments }),
        }),
      });
      if (!res.ok) throw Error((await res.json()).message);
      if (!retry) {
        draft('');
        attach([]);
        edit(undefined);
        choose(modelIds);
      }
      let next = [...rows],
        buffer = '',
        user = '',
        reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (buffer + value).split('\n');
        buffer = lines.pop()!;
        for (const line of lines) {
          const e = JSON.parse(line);
          if (e.type === 'user_message') {
            user = e.message.id;
            if (e.created) next.push(e.message);
          }
          if (e.type === 'plan')
            for (const c of e.columns)
              next.push({
                ...c,
                id: c.messageId,
                role: 'assistant',
                parentId: user,
                status: 'streaming',
                content: '',
              });
          if (e.type === 'delta')
            next = next.map((m) => (m.id === e.messageId ? { ...m, content: m.content + e.delta } : m));
          if (['done', 'error'].includes(e.type)) next = next.map((m) => (m.id === e.messageId ? e.message : m));
        }
        write([...next]);
        if (!retry) input.current?.scrollIntoView({ block: 'nearest' });
      }
    } catch (e) {
      notice((e as Error).message);
    } finally {
      lock(false);
      refresh();
      if (!id && target&&mounted.current){
        const draftText=sessionStorage.getItem(key)
        if(draftText){
          sessionStorage.setItem(key+target,draftText)
          sessionStorage.removeItem(key)
        }
        nav('/models/' + target, { replace: true });
      }
    }
  }
  return (
    <div className="stack">
      <Link className="inline" to="/models">
        <ArrowLeft />
        {t('Чаты', 'Chats')}
      </Link>
      <h1>{data?.conversation.title ?? t('Новый чат', 'New chat')}</h1>
      {rows
        .filter((m) => m.role === 'user')
        .map((m) => {
          const answers = rows.filter((x) => x.parentId === m.id);
          return (
            <div key={m.id} className="stack">
              <div className="row">
                <b>{m.content}</b>
                <button
                  disabled={busy}
                  aria-label="Редактировать"
                  onClick={() => {
                    draft(m.content);
                    edit(m.parentId);
                    input.current?.focus();
                  }}
                >
                  <Pencil />
                </button>
              </div>
              {m.attachments?.map((f) => (
                <a key={f.id} href={'/api/attachments/' + f.id}>
                  {f.name}
                </a>
              ))}
              {answers.length > 1 && (
                <div className="mobileTabs">
                  <Tabs
                    items={answers.map((_, i) => `${i + 1}`)}
                    value={String(Math.min(tab + 1, answers.length))}
                    set={(s) => switchTab(+s - 1)}
                  />
                </div>
              )}
              <div className="answers">
                {answers.map((x, i) => (
                  <section
                    key={x.id}
                    className={'stack answer ' + (i === Math.min(tab, answers.length - 1) ? 'chosen' : '')}
                  >
                    <b>{x.modelLabel}</b>
                    <div className="markdown">
                      <Markdown
                        remarkPlugins={[gfm, math]}
                        rehypePlugins={[katex, highlight]}
                        components={{
                          img: () => null,
                          pre: ({ children }) => (
                            <>
                              <pre>{children}</pre>
                              <button onClick={(e) => copy(e.currentTarget.previousElementSibling!.textContent!)}>
                                Copy code
                              </button>
                            </>
                          ),
                        }}
                      >
                        {x.content}
                      </Markdown>
                    </div>
                    {x.error && <p className="bad">{x.error}</p>}
                    {x.status === 'streaming' ? (
                      <button onClick={() => act(`conversations/${x.conversationId}/messages/${x.id}/stop`)}>
                        <Square />
                        {t('Остановить', 'Stop')}
                      </button>
                    ) : (
                      <>
                        <small>
                          {x.status} · {x.costSource} ·{' '}
                          {x.costSource === 'builtin'
                            ? 'без LLM'
                            : `${x.usage?.inputTokens ?? 0} → ${x.usage?.outputTokens ?? 0} tokens`}{' '}
                          · {money(x.costSource === 'byok_price_unknown' ? null : x.costMicros)} ·{' '}
                          {Math.max(0, Date.parse(x.updatedAt) - Date.parse(x.createdAt))} ms
                        </small>
                        <div className="inline actions">
                          <button onClick={() => copy(x.content)} aria-label="Копировать">
                            <Copy />
                          </button>
                          <button disabled={busy} onClick={() => send(x)} aria-label="Повторить">
                            <RotateCcw />
                          </button>
                          <button
                            disabled={busy}
                            onClick={async () => {
                              const d = await act(path + '/branch', { messageId: x.id });
                              if (d) nav('/models/' + d.conversation.id);
                            }}
                          >
                            <GitBranch />
                            {t('Продолжить', 'Continue')}
                          </button>
                        </div>
                      </>
                    )}
                  </section>
                ))}
              </div>
            </div>
          );
        })}
      <section className="composer stack">
        {selected[0]?.provider==='openrouter' && <div className="picker-filters">
          <button disabled={busy} aria-pressed={!research} onClick={()=>setResearch(false)}>Chat</button>
          <button disabled={busy} aria-pressed={research} onClick={()=>setResearch(true)}>Research</button>
          {research&&<small>{t('Платный веб-поиск','Paid web tools')}</small>}
        </div>}
        {picker!==undefined && <Picker models={models} ids={ids} index={picker} close={()=>openPicker(undefined)}
          choose={model=>{
            if (!rows.length || model===ids[picker] || confirm(t('Новая модель получит историю ветки. Продолжить?', 'Share history with new model?'))) {
              const next=[...ids]; next[picker]=model; choose(next); openPicker(undefined);
            }
          }}/>}
        {selected.some(m=>m?.provider==='openrouter'&&!m.chatRoutable) && <Link to="/openrouter">{t('Подключить ключ OpenRouter','Connect OpenRouter key')} →</Link>}
        {ids.map((id, i) => (
          <div className="row" key={i}>
            <button className="model-trigger" aria-expanded={picker===i} disabled={busy} onClick={()=>openPicker(picker===i?undefined:i)}>
               <ModelLogo id={id}/><span>{selected[i]?.label??id}</span> {picker===i?'▴':'▾'}
            </button>
            {i > 0 && (
              <button disabled={busy} onClick={() => choose(ids.filter((v) => v !== id))}>
                −
              </button>
            )}
            {i === 0 && ids.length < 3 && (
              <button
                disabled={busy}
                onClick={() => openPicker(ids.length)}
              >
                + {t('Сравнить', 'Compare')}
              </button>
            )}
          </div>
        ))}
        {selected.map(
          (m) =>
            m?.modes?.byok &&
            m.modes.balance && (
              <label key={m.id}>
                {m.label}
                <select
                  disabled={busy}
                  value={modeFor(m)}
                  onChange={(e) => setModes({ ...modes, [m.id]: e.target.value })}
                >
                  <option value="byok">BYOK</option>
                  <option value="platform">{t('Баланс', 'Balance')}</option>
                </select>
              </label>
            ),
        )}
        <small>
          {selected.filter((m) => m?.chatRoutable && (!images || m.capabilities.vision)).length} ×{' '}
          {t('отправка', 'send')} ·{' '}
          {selected
            .map(
              (m) =>
                `${m?.providerLabel} (${m?.source === 'cloud' ? (m.chatRoutable ? modeFor(m) : t('нет ключа', 'no key')) : m?.builtin ? 'демо' : 'local'}) · ${m?.capabilities.contextWindow ?? '—'}`,
            )
            .join(' / ')}
          {images &&
            ' · Вложения → ' +
              (selected
                .filter((m) => m?.chatRoutable && m.capabilities.vision)
                .map((m) => m!.label)
                .join(', ') || '—')}
        </small>
        {parent !== undefined && <button onClick={() => edit(undefined)}>{t('Новая ветка · отменить','New branch · cancel')}</button>}
        <textarea
          ref={input}
          value={text}
          placeholder={t('Сообщение', 'Message')}
          onChange={(e) => draft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="row">
          <label className="inline">
            <Paperclip />
            {files.length ? files.map((f) => f.name).join(', ') : t('Изображения', 'Images')}
            <input
              hidden
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              disabled={busy||!selected.some((m) => m?.capabilities.vision)}
              onChange={(e) => attach(Array.from(e.target.files ?? []))}
            />
          </label>
          {!!files.length && <button onClick={() => attach([])}>×</button>}
          <button
            className="primary"
            aria-label="Отправить"
            disabled={busy || !text.trim() || (!!id && !data)}
            onClick={() => send()}
          >
            <Send />
          </button>
        </div>
      </section>
    </div>
  );
}
