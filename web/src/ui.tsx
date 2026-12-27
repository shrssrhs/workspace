import { createContext, useContext, useEffect, useState, useId, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useQuery, QueryClient } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { AccountDTO } from '../../shared/types';
export const qc = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: 'always' } } });
export const account = createContext<AccountDTO>(null!);
export function useT() {
  const en = useContext(account)?.locale === 'en';
  return (ru: string, english: string) => (en ? english : ru);
}
export const money = (n: number | null) =>
  n == null
    ? 'Нет данных'
    : '$' + (n / 1e6).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
export const date = (s: string) =>
  s
    ? new Date(s).toLocaleString(document.documentElement.lang, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';
export const headers = { 'Content-Type': 'application/json', 'x-workspace-client': 'web' };
export async function api(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const r = await fetch('/api/' + path, { method, headers, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) {
    if (r.status === 401 && !path.startsWith('auth/')) qc.invalidateQueries({ queryKey: ['auth/me'] });
    throw Error(data.message || data.error);
  }
  return data;
}
export function useData<T = any>(path: string, interval: number | false = false) {
  return useQuery<T>({ queryKey: [path], queryFn: () => api(path), refetchInterval: interval, enabled: !!path });
}
export function refresh() {
  void qc.invalidateQueries();
}
export function notice(text: string) {
  window.dispatchEvent(new CustomEvent('notice', { detail: text }));
}
export async function act(path: string, body: unknown = {}, method = 'POST') {
  try {
    const d = await api(path, body, method);
    refresh();
    return d;
  } catch (e) {
    notice((e as Error).message);
  }
}
export function Toast() {
  const [msg, set] = useState('');
  useEffect(() => {
    let timer: number;
    function show(e: any) {
      set(e.detail);
      clearTimeout(timer);
      timer = window.setTimeout(() => set(''), 5500);
    }
    window.addEventListener('notice', show);
    return () => window.removeEventListener('notice', show);
  }, []);
  return msg ? (
    <button role="alert" className="toast" onClick={() => set('')}>
      {msg} <X />
    </button>
  ) : null;
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return (
    <Dialog.Root open onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="modal stack" aria-describedby={undefined}>
          <div className="row">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close aria-label="Закрыть">
              <X />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Tabs({ items, value, set }: { items: string[]; value: string; set: (s: string) => void }) {
  const id = useId(),
    reduce = useReducedMotion();
  return (
    <div className="tabs">
      {items.map((s) => (
        <button key={s} aria-pressed={value === s} onClick={() => set(s)}>
          {value === s && (
            <motion.span className="indicator" layoutId={id} transition={{ duration: reduce ? 0 : 0.17 }} />
          )}
          {s}
        </button>
      ))}
    </div>
  );
}
