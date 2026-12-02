// FD-AIADVICE §2: „Părerea AI” on the chart: the user's own AI says long, short or no trade on the chart's symbol and
// timeframe, with its levels, its sum from the budget and its reasons; „Execută recomandarea” opens the order ticket
// filled in with them.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { AlertTriangle, ArrowRightLeft, Loader2, RefreshCw, Sparkles, TrendingDown, TrendingUp, X } from 'lucide-react';
import { AI_PROVIDER_INFO, modelLabel, providerOfModel } from '../../shared/ai.ts';
import type { AdviceState } from '../../shared/api-types.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { amountIn as fmtAmount, autoDigits, fmtAgo, fmtIn, fmtNum, fmtPct } from '../format.ts';
import { useNow } from '../hooks.ts';
import { lockScroll } from '../scroll-lock.ts';
import { useVisibleArea } from '../visible-area.ts';
import type { TicketSeed } from './OrderTicket.tsx';

type Stored = NonNullable<AdviceState['advice']>;
export type AdviceAsset = 'crypto' | 'stock';

// „slingshot”: an analysis kept from before 25 nov. (the AI no longer reads Slingshot).
const SOURCE_RO: Record<string, string> = { grafic: 'Grafic', vwap: 'VWAP', slingshot: 'Slingshot', stiri: 'Știri', piata: 'Piața', calendar: 'Calendar', cont: 'Cont' };
const TF_RO: Record<string, string> = { '1d': '1 zi', '1w': '1 săptămână' };
const productOf = (model: string | undefined) => {
  const p = model ? providerOfModel(model) : null;
  return p ? AI_PROVIDER_INFO[p].product : 'AI';
};
/** „1:2,2”: risk first (the app's way of writing a ratio). */
export function riskReward(entry: number, sl: number, tp: number): string | null {
  const risk = Math.abs(entry - sl);
  const reward = Math.abs(tp - entry);
  if (!(risk > 0) || !(reward > 0)) return null;
  return `1:${fmtNum(reward / risk, 1)}`;
}

/** The ticket's seed from the advice (FD-AIADVICE §4); null when it cannot be executed. */
export function adviceSeed(a: Stored): TicketSeed | null {
  const t = a.ticket;
  if (!t || a.blocked || a.content.decision === 'none') return null;
  return {
    accountId: t.accountId,
    kind: t.kind,
    market: t.market,
    symbol: t.symbol,
    side: t.side,
    orderKind: t.orderKind,
    // „At a price” (eToro's market-if-touched) has its price in the trigger field.
    ...(t.price !== null ? (t.orderKind === 'mit' ? { triggerPrice: t.price } : { price: t.price }) : {}),
    ...(t.amount !== null ? { amount: t.amount, amountIn: t.amountIn } : {}),
    stopLoss: t.stopLoss,
    takeProfit: t.takeProfit,
    leverage: t.leverage,
    title: `Ordin din părerea AI · ${t.side === 'buy' ? 'LONG' : 'SHORT'}`,
  };
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] items-baseline gap-3 py-1.5 text-[13.5px] max-sm:grid-cols-[104px_1fr]">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-text [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function AdviceBody({ a, dim }: { a: Stored; dim: boolean }) {
  const c = a.content;
  const p = (v: number) => fmtNum(v, autoDigits(v), autoDigits(v));
  const long = c.decision === 'long';
  const entry = c.entryType === 'limit' ? c.entryPrice : a.price;
  const dist = (v: number) => fmtPct(((v - entry) / entry) * 100, 2);
  const rr = c.decision !== 'none' ? riskReward(entry, c.stopLoss, c.takeProfit) : null;
  const t = a.ticket;
  const margin = t?.margin ?? null;
  const tone = c.decision === 'long' ? 'bull' : c.decision === 'short' ? 'bear' : 'muted';
  return (
    <div className={clsx('flex flex-col gap-5 transition-opacity', dim && 'opacity-50')}>
      <section className={clsx('flex flex-col gap-2 rounded-[16px] border px-5 py-4', tone === 'bull' ? 'border-bull/50 bg-bull/[0.07]' : tone === 'bear' ? 'border-bear/50 bg-bear/[0.07]' : 'border-line-strong bg-panel-2')}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={clsx('inline-flex items-center gap-2 text-[22px] font-[650] tracking-[-0.02em]', tone === 'bull' ? 'text-bull' : tone === 'bear' ? 'text-bear' : 'text-text')}>
            {c.decision === 'long' ? <TrendingUp size={22} aria-hidden /> : c.decision === 'short' ? <TrendingDown size={22} aria-hidden /> : null}
            {c.decision === 'long' ? 'LONG' : c.decision === 'short' ? 'SHORT' : 'Fără tranzacție'}
          </span>
          <span className="ml-auto text-[12.5px] text-muted">încredere {c.confidence}%</span>
        </div>
        <p className="text-[15.5px] leading-snug font-medium text-text">{c.headline}</p>
      </section>

      {c.decision !== 'none' && (
        <section className="flex flex-col gap-1">
          <h3 className="text-[14px] font-semibold text-text">Nivelurile</h3>
          <dl className="flex flex-col divide-y divide-line/60">
            <Row label="Intrare">
              {c.entryType !== 'limit' ? 'la piață, ~' : t?.orderKind === 'mit' ? 'la atingerea prețului ' : 'limită '}
              <span className="num">{p(c.entryType === 'limit' ? c.entryPrice : a.price)}</span>
            </Row>
            <Row label="Stop loss">
              <span className="num">{p(c.stopLoss)}</span> <span className="num text-muted">({dist(c.stopLoss)})</span>
            </Row>
            <Row label="Take profit">
              <span className="num">{p(c.takeProfit)}</span> <span className="num text-muted">({dist(c.takeProfit)})</span>
            </Row>
            {rr && (
              <Row label="Risc:câștig">
                <span className="num">{rr}</span>
              </Row>
            )}
            <Row label="Levier">
              <span className="num">{t ? t.leverage : c.leverage}×</span>
            </Row>
            <Row label="Suma">
              {margin !== null && a.account ? (
                <>
                  <span className="num whitespace-nowrap">{fmtAmount(margin, a.account.currency)}</span> din buget × levier <span className="num">{t?.leverage ?? c.leverage}</span>
                  <span className="text-muted"> · {a.account.label}</span>
                </>
              ) : (
                <span className="text-muted">o alegi în bilet</span>
              )}
            </Row>
            <Row label="Orizont">{c.horizon}</Row>
          </dl>
          {(a.blocked || a.notes.length > 0) && (
            <ul className="mt-2 flex flex-col gap-1 text-[12.5px]">
              {a.blocked && (
                <li className="flex gap-1.5 text-warn">
                  <AlertTriangle size={14} className="mt-[2px] shrink-0" aria-hidden />
                  {a.blocked}
                </li>
              )}
              {a.notes.map((n, k) => (
                <li key={k} className="text-muted">
                  {n}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h3 className="text-[14px] font-semibold text-text">De ce</h3>
        <ul className="flex flex-col gap-1.5 text-[13.5px] leading-snug">
          {c.reasons.map((r, k) => (
            <li key={k} className="flex gap-2">
              <span className="mt-[1px] h-fit shrink-0 rounded-md border border-line px-1.5 text-[11px] font-semibold text-muted">{SOURCE_RO[r.source] ?? r.source}</span>
              <span>{r.text}</span>
            </li>
          ))}
        </ul>
      </section>
      {c.risks.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-bear">
            <AlertTriangle size={15} aria-hidden />
            Riscuri
          </h3>
          <ul className="flex flex-col gap-1.5 text-[13.5px] leading-snug">
            {c.risks.map((r, k) => (
              <li key={k} className="flex gap-2">
                <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-bear" aria-hidden />
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="flex flex-col gap-1">
        <h3 className="text-[14px] font-semibold text-text">Ce ar anula ideea</h3>
        <p className="text-[13.5px] leading-snug text-muted">{c.invalidation}</p>
      </section>
    </div>
  );
}

export function AiAdvice({ symbol, asset, tf, onClose, onExecute }: { symbol: string; asset: AdviceAsset; tf: string; onClose: () => void; onExecute: (seed: TicketSeed) => void }) {
  const qc = useQueryClient();
  const now = useNow(1000);
  const dialog = useRef<HTMLDivElement>(null);
  const area = useVisibleArea();
  const key = ['advice', asset, symbol, tf] as const;
  const q = useQuery({ queryKey: key, queryFn: () => api.get<AdviceState>(`/api/advice?${new URLSearchParams({ asset, symbol, tf })}`), staleTime: 0 });
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const gen = useMutation({
    mutationFn: () => api.post<AdviceState>('/api/advice', { asset, symbol, tf }),
    onMutate: () => setStartedAt(Date.now()),
    onSuccess: (data) => qc.setQueryData(key, data),
    onError: (err) => {
      if (err instanceof ApiError && (err.status === 429 || err.status === 400)) void qc.invalidateQueries({ queryKey: key });
    },
  });
  // Opened without one from the last 30 minutes: a new one (FD-AIADVICE §2).
  const [autoTried, setAutoTried] = useState(false);
  useEffect(() => {
    if (!autoTried && q.data && !q.data.advice && q.data.hasKey && !q.data.retryAt && !gen.isPending) {
      setAutoTried(true);
      gen.mutate();
    }
  }, [autoTried, q.data, gen]);

  // Esc closes; focus moves into the window, Tab stays inside it, and the focus goes back to the button afterwards.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Tab' && dialog.current) {
        const els = [...dialog.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])')];
        const first = els[0];
        const last = els[els.length - 1];
        if (!first || !last) return;
        const at = document.activeElement;
        if (e.shiftKey && (at === first || at === dialog.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (at === last || !dialog.current.contains(at))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    const release = lockScroll();
    return () => {
      window.removeEventListener('keydown', onKey);
      release();
      before?.focus?.();
    };
  }, [onClose]);

  const a = q.data?.advice ?? null;
  const retryAt = q.data?.retryAt && q.data.retryAt > now ? q.data.retryAt : null;
  const busy = gen.isPending;
  const noKey = q.data && !q.data.hasKey;
  const writer = q.data?.ai ? AI_PROVIDER_INFO[q.data.ai.provider].product : productOf(a?.model);
  const seed = a ? adviceSeed(a) : null;
  const tfText = TF_RO[tf] ?? tf;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-scrim p-0 backdrop-blur-sm sm:p-4 sm:pt-[3vh]" style={area} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="advice-title"
        tabIndex={-1}
        className="flex h-full w-full max-w-[680px] flex-col overflow-hidden border border-line-strong bg-panel shadow-modal outline-none sm:h-auto sm:max-h-full sm:rounded-[20px]"
      >
        <header className="flex items-center gap-x-3 border-b border-line px-5 py-3.5">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <span className="flex h-[1lh] shrink-0 items-center text-[17px]">
              <Sparkles size={18} className="text-accent" aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 id="advice-title" className="text-[17px] font-[650] tracking-[-0.01em] text-balance">
                Părerea AI · {symbol} · {tfText}
              </h2>
              <p className="text-[12.5px] text-faint">{a ? <span className="whitespace-nowrap">{fmtAgo(a.createdAt, now)}</span> : 'long, short sau fără tranzacție, acum'}</p>
            </div>
          </div>
          <button type="button" className="btn px-2.5" onClick={onClose} aria-label="Închide">
            <X size={16} aria-hidden />
          </button>
        </header>

        {/* FD-AIADVICE §2: the answer's place is kept from the start (nothing jumps when it comes). */}
        <div className="min-h-[360px] flex-1 overflow-y-auto overscroll-contain px-5 py-5">
          {q.isPending && (
            <div className="flex items-center gap-2 py-10 text-muted" role="status">
              <Loader2 size={16} className="animate-spin text-accent" aria-hidden />
              Se încarcă…
            </div>
          )}
          {q.isError && <p className="py-6 text-bear">{errorMessage(q.error)}</p>}
          {noKey && (
            <div className="flex flex-col items-start gap-3 py-8 text-[14px]">
              <p>Părerea AI folosește cheia ta AI (Claude, ChatGPT sau Gemini). Plătești direct la furnizor, după consum.</p>
              <Link to="/settings#ai" className="btn btn-primary" onClick={onClose}>
                Pune cheia în Setări
              </Link>
            </div>
          )}
          {busy && (
            <div className="mb-4 flex items-center gap-2.5 rounded-[12px] border border-accent-dim/60 bg-accent/[0.06] px-4 py-3 text-[13.5px]" role="status">
              <Loader2 size={16} className="shrink-0 animate-spin text-accent" aria-hidden />
              <span className="flex-1">
                {writer} citește graficul, sesiunile și VWAP-ul, știrile, piața și calendarul pentru {symbol}. Durează de obicei 20–60 de secunde.
              </span>
              {startedAt !== null && <span className="num shrink-0 text-muted">{Math.max(0, Math.round((now - startedAt) / 1000))} s</span>}
            </div>
          )}
          {gen.isError && !busy && !noKey && !(gen.error instanceof ApiError && (gen.error.status === 429 || gen.error.status === 400)) && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-[12px] border border-bear/40 bg-bear/[0.06] px-4 py-3 text-[13.5px]" role="alert">
              <span className="flex-1">{errorMessage(gen.error)}</span>
            </div>
          )}
          {a && <AdviceBody a={a} dim={busy} />}
          {/* What it read: at the end of the answer (the footer keeps only the buttons, the phone's room is the answer's). */}
          {a && (
            <p className="mt-5 border-t border-line/60 pt-3 text-[11.5px] text-faint">
              {modelLabel(a.model)} a citit: {a.read.join('; ')}
              {a.missing.length > 0 ? `; nu s-au putut citi: ${a.missing.join(', ')}` : ''}. Părerea unui model AI, nu un sfat financiar. Verifici biletul înainte de a-l trimite.
            </p>
          )}
        </div>

        <footer className="border-t border-line px-5 py-3">
          <div className="grid grid-cols-2 gap-2.5 max-sm:grid-cols-1">
            <button type="button" className="btn btn-primary justify-center" disabled={!seed || busy} onClick={() => seed && onExecute(seed)} title={a && !seed ? (a.blocked ?? (a.content.decision === 'none' ? 'AI-ul nu recomandă o tranzacție acum.' : undefined)) : undefined}>
              <ArrowRightLeft size={16} aria-hidden /> Execută recomandarea
            </button>
            <button type="button" className="btn justify-center" disabled={busy || !!retryAt || !!noKey || q.isPending} onClick={() => gen.mutate()} title={retryAt ? 'O analiză nouă se poate cere la 2 minute după cea anterioară.' : undefined}>
              {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <RefreshCw size={15} aria-hidden />}
              {busy ? 'Se analizează…' : retryAt ? `Cere din nou ${fmtIn(retryAt, now)}` : 'Cere din nou'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
