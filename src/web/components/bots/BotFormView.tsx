// The bot form (FD-BOT §1–§6): where it trades, the strategy's settings, the limits, the period, the safety; under them
// the server's summary of what the bot will do (POST /api/bots/check). A bot that exists edits every setting the same
// way (FD-BOTEDIT), with its own check: what becomes of its open positions too.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { AlertTriangle, Loader2, Plus, X } from 'lucide-react';
import { BOT_MARGIN_MODES, CRYPTO_PAIR_RE, defaultBotName, MAX_BOT_SYMBOLS, END_ACTION_RO, ENTRY_RO, MARGIN_HINT_PAPER_RO, MARGIN_HINT_RO, MARGIN_RO, signalStrategy, STOCK_TICKER_RE, STRATEGY_RO, VWAP_BOT_TFS, VWAP_LEVELS_RO, VWAP_WEIGHT_KEYS, WEIGHT_KEYS, WEIGHT_RO, type BotCheck, type BotDetail, type BotEdit, type BotEndAction, type BotMarginMode, type BotTransition, type PositionsMode, type ScoreKey } from '../../../shared/bot.ts';
import { isPaperExchange, providerById } from '../../../shared/providers.ts';
import { commissionText } from '../../../shared/paper.ts';
import type { AccountView } from '../../../shared/api-types.ts';
import { TIMEFRAMES, type Timeframe } from '../../../shared/time.ts';
import { ETORO_LEVERAGES, isDemoEnv, TRADING, type TradingCaps } from '../../../shared/trading.ts';
import { api, errorMessage } from '../../api.ts';
import { useTz, useWatchlist } from '../../hooks.ts';
import { fmtDateTime, fmtNum, fmtPrice, autoDigits } from '../../format.ts';
import { useTradingCaps } from '../OrderTicket.tsx';
import { Seg, Warning } from '../ui.tsx';
import { Check, Field, ReadOnly, Section } from './bot-ui.tsx';
import { longPatch, marketPatch, numText, ratioOf, toInput, weightsTotal, withoutSymbol, zoneText, type BotForm } from './bot-form.ts';

export const BOTS_KEY = ['bots'] as const;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** The signals' timeframe (Premium): the same list for a new bot and an edited one (FD-BOTTF). FD-VWAPBOT: VWAP's 1m – 4h. */
const TfSelect = ({ value, onChange, options = TIMEFRAMES }: { value: Timeframe; onChange: (tf: Timeframe) => void; options?: readonly Timeframe[] }) => (
  <select value={value} onChange={(e) => onChange(e.target.value as Timeframe)}>
    {(options.includes(value) ? options : [...options, value]).map((t) => (
      <option key={t} value={t}>
        {t}
      </option>
    ))}
  </select>
);

const Num = ({ value, onChange, placeholder, label, className }: { value: string; onChange: (v: string) => void; placeholder?: string; label?: string; className?: string }) => (
  <input value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" className={clsx('num', className)} placeholder={placeholder} aria-label={label} autoComplete="off" />
);

export function BotFormView({ form, setForm, edit, onDone, onCancel }: { form: BotForm; setForm: (f: BotForm) => void; edit: BotDetail | null; onDone: (bot: BotDetail) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const caps = useTradingCaps();
  const watch = useWatchlist();
  const tz = useTz();
  const [ack, setAck] = useState(false);
  /** FD-BOTEDIT §3: the edit's choice for the open positions the new settings cannot keep (null: the check's default). */
  const [positions, setPositions] = useState<PositionsMode | null>(null);
  const [symbolText, setSymbolText] = useState('');
  const stocks = form.market === 'stock';
  const futures = form.market === 'futures';
  const set = (patch: Partial<BotForm>) => {
    const next = { ...form, ...patch };
    // The name follows the symbols and the strategy until it is typed.
    if (!next.nameTyped) next.name = defaultBotName(next.strategy, next.symbols);
    setForm(next);
  };
  const setGrid = (p: Partial<BotForm['grid']>) => set({ grid: { ...form.grid, ...p } });
  const setDca = (p: Partial<BotForm['dca']>) => set({ dca: { ...form.dca, ...p } });
  const setPremium = (p: Partial<BotForm['premium']>) => set({ premium: { ...form.premium, ...p } });
  const setVwap = (p: Partial<BotForm['vwap']>) => set({ vwap: { ...form.vwap, ...p } });
  /** FD-VWAPBOT: the settings Slingshot and VWAP share (the Sentiq filter, the budget): the strategy's own. */
  const vwap = form.strategy === 'vwap';
  const sig = vwap ? form.vwap : form.premium;
  const setSig = (p: Partial<BotForm['premium']> & Partial<BotForm['vwap']>) => (vwap ? setVwap(p as Partial<BotForm['vwap']>) : setPremium(p as Partial<BotForm['premium']>));
  const weightKeys: readonly ScoreKey[] = vwap ? VWAP_WEIGHT_KEYS : WEIGHT_KEYS;

  // Coins trade on an exchange, shares at a broker (FD-BOT §10): the accounts of the bot's area where trading is on; at an
  // edit, the bot's own too (its trading switched off since: the check says so, the form does not change it silently).
  // FD-PAPER §7: the Paper Trading profiles first (a simulation), then the real accounts.
  const accounts = (caps.data?.accounts ?? [])
    .filter((a) => (a.enabled && (stocks ? a.kind === 'stocks' && a.markets.includes('stock') : a.kind === 'crypto' && a.markets.some((m) => m === 'spot' || m === 'futures'))) || (edit !== null && a.accountId === edit.input.accountId))
    .sort((a, b) => Number(isPaperExchange(b.exchange)) - Number(isPaperExchange(a.exchange)));
  // A profile's commission is the bot's (FD-PAPER §7): read with the accounts.
  const views = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<AccountView[]>('/api/accounts') });
  const paperFee = (accountId: number): string | null => {
    const p = views.data?.find((v) => v.id === accountId)?.paper;
    if (!p) return null;
    return numText(p.commissionType === 'percent' ? p.commissionValue : 0);
  };
  const account = accounts.find((a) => a.accountId === form.accountId) ?? null;
  const etoroOf = (a: TradingCaps | null) => Boolean(a && TRADING[a.exchange as keyof typeof TRADING]?.etoro);
  const paper = account !== null && isPaperExchange(account.exchange);
  const paperProfile = paper ? views.data?.find((v) => v.id === account?.accountId)?.paper : undefined;
  const paperCommission = paperProfile ? `${commissionText(paperProfile.commissionType, paperProfile.commissionValue)} (al profilului)` : null;
  // FIX-BOTMARGIN: Bybit's account sets the margin itself (Sentiq does not change it), as in the order form.
  const accountMargin = form.exec === 'real' && account !== null && TRADING[account.exchange as keyof typeof TRADING]?.futures?.marginModes === null;
  /** The account picked: its market, and on shares long only unless it is eToro. */
  const accountPatch = (a: TradingCaps): Partial<BotForm> => {
    const fee = isPaperExchange(a.exchange) ? paperFee(a.accountId) : null;
    const withFee = fee !== null ? { fee } : {};
    return stocks
      ? { exec: 'real', accountId: a.accountId, ...withFee, ...(etoroOf(a) || isPaperExchange(a.exchange) ? {} : longPatch(form)) }
      : { exec: 'real', accountId: a.accountId, ...withFee, ...marketPatch(form, a.markets.includes(form.market) ? form.market : (a.markets.find((m) => m !== 'stock') ?? 'spot'), isPaperExchange(a.exchange)) };
  };
  // FIX-PAPERLEV: on a Paper Trading profile every market has leverage and margin (as futures).
  const margined = futures || paper;
  // FIX-ETOROLEV: eToro opens every position with a leverage (its app, its virtual portfolio): a bot's too.
  const leveraged = margined || (form.exec === 'real' && account !== null && etoroOf(account));
  const { input, error } = useMemo(() => toInput(form, Date.now(), margined, leveraged), [form, margined, leveraged]);
  // At an edit, the bot's own check (FD-BOTEDIT §4): its open positions, and the choice for them.
  const body = useDebounced(input ? JSON.stringify(edit ? ({ input, ...(positions ? { positions } : {}) } satisfies BotEdit) : input) : null, 400);
  const check = useQuery({
    queryKey: ['bots', 'check', edit?.id ?? null, body],
    queryFn: () => api.post<BotCheck>(edit ? `/api/bots/${edit.id}/check` : '/api/bots/check', JSON.parse(body as string)),
    enabled: body !== null,
    staleTime: 15_000,
    retry: false,
  });
  // The last transition stays while the check runs again (its choice does not blink away and back).
  const [lastTransition, setLastTransition] = useState<BotTransition | null>(null);
  useEffect(() => {
    if (check.data) setLastTransition(check.data.transition ?? null);
  }, [check.data]);
  const transition = check.data ? (check.data.transition ?? null) : lastTransition;
  const mode: PositionsMode | null = transition?.modes.length ? (positions !== null && transition.modes.includes(positions) ? positions : transition.mode) : null;
  const save = useMutation({
    mutationFn: () => {
      if (!input) throw new Error(error ?? 'Setări invalide.');
      if (!edit) return api.post<BotDetail>('/api/bots', input);
      const e: BotEdit = { input, ...(mode ? { positions: mode } : {}) };
      return api.put<BotDetail>(`/api/bots/${edit.id}`, e);
    },
    onSuccess: (bot) => {
      void qc.invalidateQueries({ queryKey: BOTS_KEY });
      onDone(bot);
    },
  });

  // Real money is acknowledged for the account it names: another account asks again.
  useEffect(() => setAck(false), [form.exec, form.accountId]);

  // The first account (a Paper Trading profile when there is one), until one is chosen (an edited bot's own stays).
  useEffect(() => {
    if (form.accountId === null && accounts[0]) set(accountPatch(accounts[0]));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once the accounts are known
  }, [accounts.length]);
  // A profile's commission known only once the accounts are read: the bot's then.
  useEffect(() => {
    if (!paper || form.accountId === null) return;
    const fee = paperFee(form.accountId);
    if (fee !== null && fee !== form.fee) set({ fee });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the profiles are read
  }, [paper, form.accountId, views.data]);

  const suggestions = (watch.data ?? []).filter((w) => (stocks ? w.kind === 'stock' : w.kind === 'crypto')).map((w) => (stocks ? w.coin : `${w.coin}/${w.quote}`));
  const addSymbol = () => {
    const s = symbolText.trim().toUpperCase();
    if (!s || form.symbols.includes(s) || form.symbols.length >= MAX_BOT_SYMBOLS) return;
    set({ symbols: [...form.symbols, s] });
    setSymbolText('');
  };
  const symbolOk = (s: string) => (stocks ? STOCK_TICKER_RE.test(s) : CRYPTO_PAIR_RE.test(s));
  const many = signalStrategy(form.strategy);
  const marketOptions = form.exec === 'real' && account ? account.markets.filter((m): m is 'spot' | 'futures' => m === 'spot' || m === 'futures') : (['spot', 'futures'] as const);
  const longOnly = (form.market === 'spot' && !paper) || (stocks && !etoroOf(account) && !paper);
  /** The Slingshot bot's direction as the form shows it. */
  const direction = longOnly ? 'long' : sig.direction;
  const longOnlyText = (
    <>
      Long <span className="text-faint">· {stocks ? 'short pe acțiuni doar la eToro sau pe Paper Trading' : 'short doar pe futures sau pe Paper Trading'}</span>
    </>
  );
  const cur = stocks ? 'USD' : (form.symbols[0]?.split('/')[1] ?? 'USDT');
  /** Real money on an account the bot did not trade on before (a new bot, or an edit to Real or to another account). */
  const askAck = form.exec === 'real' && account !== null && !paper && (!edit || edit.input.exec !== 'real' || edit.input.accountId !== form.accountId);
  const ready = input !== null && check.data !== undefined && !check.data.errors.length && (!askAck || ack);
  /** FD-BOTEDIT §1: a bot that has started keeps its start. */
  const started = edit !== null && edit.status !== 'scheduled';
  const scheduled = input?.startsAt !== null && input?.startsAt !== undefined;
  const price = check.data?.price ?? null;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <Section title="Unde tranzacționează">
        <Field label="Nume">
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, nameTyped: true })} maxLength={60} />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* FD-PAPER §7: no „Execuția”: a simulation is a Paper Trading profile, chosen here like any account. */}
          <Field
            label="Contul"
            hint={
              accounts.length === 0
                ? `Niciun cont ${stocks ? 'de acțiuni' : 'crypto'} cu tranzacționarea pornită. Pentru o simulare, fă un cont Paper Trading (Tranzacții → Adaugă un cont).`
                : paper
                  ? `Paper Trading: niciun ordin real.${stocks ? ' Doar cât bursa e deschisă.' : ''}`
                  : stocks
                    ? 'Ordine reale. Doar cât bursa e deschisă.'
                    : 'Ordine reale.'
            }
          >
            <select
              value={form.accountId ?? ''}
              disabled={accounts.length === 0}
              onChange={(e) => {
                const a = accounts.find((x) => x.accountId === Number(e.target.value));
                if (a) set(accountPatch(a));
              }}
            >
              {accounts.length === 0 && <option value="">—</option>}
              {accounts.map((a) => (
                <option key={a.accountId} value={a.accountId}>
                  {a.label}
                  {isPaperExchange(a.exchange) ? ' · Paper' : ` · Real${isDemoEnv(a.env) ? ' (DEMO)' : ''}`}
                </option>
              ))}
            </select>
          </Field>
          {!stocks && (
            <Field label="Piața" group>
              <div className="seg" role="group" aria-label="Piața">
                {marketOptions.map((m) => (
                  <button key={m} type="button" aria-pressed={form.market === m} onClick={() => set(marketPatch(form, m, paper))}>
                    {m === 'spot' ? 'Spot' : 'Futures'}
                  </button>
                ))}
              </div>
            </Field>
          )}
          {signalStrategy(form.strategy) && (
            <Field label="Timeframe-ul semnalelor" hint={edit ? 'Botul îl preia la următoarea verificare (≤ 30 s) și ia semnalele de pe lumânările care se închid după ea; pozițiile deschise își păstrează SL / TP-ul.' : vwap ? 'VWAP-ul de sesiune: de la 1m la 4h.' : undefined}>
              <TfSelect value={form.tf} onChange={(tf) => set({ tf })} options={vwap ? VWAP_BOT_TFS : TIMEFRAMES} />
            </Field>
          )}
        </div>
        <Field label={many ? `Simbolurile (${form.symbols.length} din ${MAX_BOT_SYMBOLS})` : 'Simbolul'} group={many} hint={many ? 'Botul urmărește fiecare simbol; o singură poziție pe simbol.' : undefined}>
          {many ? (
            <div className="flex flex-col gap-2">
              {form.symbols.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {form.symbols.map((s) => (
                    <span key={s} className={clsx('chip num', !symbolOk(s) && 'border-bear text-bear')}>
                      {s}
                      <button type="button" className="-mr-1 flex size-5 items-center justify-center rounded-full text-faint hover:text-text" aria-label={`Scoate ${s}`} onClick={() => set(withoutSymbol(form, s))}>
                        <X size={12} aria-hidden />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex gap-2">
                <input
                  value={symbolText}
                  onChange={(e) => setSymbolText(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addSymbol();
                    }
                  }}
                  list="bot-symbols"
                  placeholder={stocks ? 'MSFT' : 'ETH/USDT'}
                  className="num min-w-0 flex-1"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Adaugă un simbol"
                />
                <button type="button" className="btn" onClick={addSymbol} disabled={!symbolText.trim() || form.symbols.length >= MAX_BOT_SYMBOLS}>
                  <Plus size={15} aria-hidden /> Adaugă
                </button>
              </div>
            </div>
          ) : (
            <input value={form.symbols[0] ?? ''} onChange={(e) => set({ symbols: [e.target.value.toUpperCase()] })} list="bot-symbols" className="num" autoComplete="off" spellCheck={false} />
          )}
          <datalist id="bot-symbols">
            {suggestions.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </Field>
      </Section>

      {form.strategy === 'grid' && (
        <Section title="Grila" aside={price !== null ? <span className="text-[12.5px] text-muted">Prețul acum: <span className="num text-text">{fmtPrice(price, autoDigits(price))}</span></span> : null}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Limita de jos">
              <Num value={form.grid.lower} onChange={(v) => setGrid({ lower: v })} />
            </Field>
            <Field label="Limita de sus">
              <Num value={form.grid.upper} onChange={(v) => setGrid({ upper: v })} />
            </Field>
            <Field label="Grile (2–100)">
              <Num value={form.grid.grids} onChange={(v) => setGrid({ grids: v })} />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Spațierea" group>
              <Seg label="Spațierea" value={form.grid.spacing} options={[{ value: 'arithmetic', label: 'Aritmetică' }, { value: 'geometric', label: 'Geometrică' }]} onChange={(v) => setGrid({ spacing: v })} />
            </Field>
            {longOnly ? (
              <ReadOnly label="Direcția">{longOnlyText}</ReadOnly>
            ) : (
              <Field label="Direcția" group>
                <Seg label="Direcția" value={form.grid.direction} options={[{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short' }, { value: 'neutral', label: 'Neutru' }]} onChange={(v) => setGrid({ direction: v })} />
              </Field>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Prețul de pornire" hint="Opțional: așteaptă până îl atinge.">
              <Num value={form.grid.trigger} onChange={(v) => setGrid({ trigger: v })} />
            </Field>
            <Field label="Oprește sub" hint="Opțional: închide tot.">
              <Num value={form.grid.stopBelow} onChange={(v) => setGrid({ stopBelow: v })} />
            </Field>
            <Field label="Oprește peste" hint="Opțional: închide tot.">
              <Num value={form.grid.stopAbove} onChange={(v) => setGrid({ stopAbove: v })} />
            </Field>
          </div>
        </Section>
      )}

      {form.strategy === 'dca' && (
        <Section title="DCA">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {longOnly ? (
              <ReadOnly label="Direcția">{longOnlyText}</ReadOnly>
            ) : (
              <Field label="Direcția" group>
                <Seg label="Direcția DCA" value={form.dca.direction} options={[{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short' }]} onChange={(v) => setDca({ direction: v })} />
              </Field>
            )}
            <Field label={`Ordinul de bază (${cur})`}>
              <Num value={form.dca.baseOrder} onChange={(v) => setDca({ baseOrder: v })} />
            </Field>
            <Field label="Ordine de siguranță (0–25)">
              <Num value={form.dca.safetyOrders} onChange={(v) => setDca({ safetyOrders: v })} />
            </Field>
            <Field label={`Primul ordin de siguranță (${cur})`}>
              <Num value={form.dca.safetyOrder} onChange={(v) => setDca({ safetyOrder: v })} />
            </Field>
            <Field label="Multiplicatorul de volum">
              <Num value={form.dca.volumeScale} onChange={(v) => setDca({ volumeScale: v })} />
            </Field>
            <Field label="Abaterea până la primul (%)">
              <Num value={form.dca.deviation} onChange={(v) => setDca({ deviation: v })} />
            </Field>
            <Field label="Multiplicatorul de pas">
              <Num value={form.dca.stepScale} onChange={(v) => setDca({ stepScale: v })} />
            </Field>
            <Field label="Take profit (% din prețul mediu)">
              <Num value={form.dca.takeProfit} onChange={(v) => setDca({ takeProfit: v })} />
            </Field>
            <Field label="Stop loss (% din prețul de bază)" hint="Opțional.">
              <Num value={form.dca.stopLoss} onChange={(v) => setDca({ stopLoss: v })} />
            </Field>
            <Field label="La stop loss">
              <select value={form.dca.slAction} onChange={(e) => setDca({ slAction: e.target.value as 'restart' | 'stop' })}>
                <option value="stop">Închide și oprește botul</option>
                <option value="restart">Închide și începe alt ciclu</option>
              </select>
            </Field>
            <Field label="Cicluri cel mult" hint="Opțional.">
              <Num value={form.dca.maxCycles} onChange={(v) => setDca({ maxCycles: v })} />
            </Field>
            <Field label="Pauza între cicluri (min)">
              <Num value={form.dca.cooldownMin} onChange={(v) => setDca({ cooldownMin: v })} />
            </Field>
          </div>
          <Check checked={form.dca.repeat} onChange={(on) => setDca({ repeat: on })}>
            Repetă după take profit
          </Check>
        </Section>
      )}

      {form.strategy === 'premium' && (
        <>
          <Section title="Semnalele și ieșirea">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {longOnly ? (
                <ReadOnly label="Direcția">{longOnlyText}</ReadOnly>
              ) : (
                <Field label="Direcția" group>
                  <Seg label="Direcția Slingshot" value={form.premium.direction} options={[{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short' }, { value: 'both', label: 'Ambele' }]} onChange={(v) => setPremium({ direction: v })} />
                </Field>
              )}
              {/* FIX-BOTSHORTS: at the close of the first bar with the setup forming (the levels moved at the confirmation), or on the confirmed signal. */}
              <Field label="Intrarea" group>
                <Seg label="Intrarea" value={form.premium.entry} options={[{ value: 'setup', label: ENTRY_RO.setup }, { value: 'signal', label: ENTRY_RO.signal }]} onChange={(v) => setPremium({ entry: v })} />
              </Field>
              <p className="text-[12.5px] text-muted sm:col-span-2">
                <span className="text-text">La setup:</span> botul intră la închiderea primei lumânări pe care setup-ul Slingshot e în formare (eticheta de previzualizare de pe grafic). Stop loss-ul stă la maximul V1 (minimul, la long), unde Slingshot anulează setup-ul; take profit-ul e cel de pe grafic. La confirmare, SL-ul și TP-ul se mută la cele ale semnalului; dacă trendul se întoarce înainte, iese (cu „Ieși când trendul se întoarce”).{' '}
                <span className="text-text">La confirmare:</span> așteaptă semnalul confirmat (stocasticul iese din supracumpărare / supravânzare).
              </p>
              {/* FD-BOTSLRR / FD-BOTPCT: Slingshot's levels as they are, or a stop and a take profit of one's own; never both. */}
              <Field label="Stop loss și take profit" group>
                <Seg
                  label="Stop loss și take profit"
                  value={form.premium.levels}
                  options={[{ value: 'slingshot', label: 'Slingshot' }, { value: 'percent', label: 'Risc / câștig' }]}
                  onChange={(v) => setPremium({ levels: v })}
                />
              </Field>
              <span className="hidden sm:block" />
              <p className="text-[12.5px] text-muted sm:col-span-2">
                Două variante care se exclud, nu merg împreună. <span className="text-text">Slingshot:</span> botul intră cu stop loss-ul și take profit-ul semnalului, exact ca pe grafic. Slingshot își calculează singur raportul risc / câștig, deci botul nu pune niciun R:R peste el.{' '}
                <span className="text-text">Risc / câștig:</span> nu respectă nivelurile Slingshot. Alegi tu până unde merge stop loss-ul și până unde merge take profit-ul, în procente de la intrare; raportul risc : câștig se calculează din ele (de exemplu 1% și 2% dau 1:2).
              </p>
              {form.premium.levels === 'percent' && (
                <>
                  <Field label="Stop loss (% de la intrare)">
                    <Num value={form.premium.slPct} onChange={(v) => setPremium({ slPct: v })} />
                  </Field>
                  <Field label="Take profit (% de la intrare)">
                    <Num value={form.premium.tpPct} onChange={(v) => setPremium({ tpPct: v })} />
                  </Field>
                  {/* Calculated from the two, risk first (1:2), never typed as one number. */}
                  <p className="text-[13px] text-muted sm:col-span-2">
                    Raportul risc : câștig: <span className="num text-text">{ratioOf(form.premium.slPct, form.premium.tpPct)}</span> (calculat din cele două procente).
                  </p>
                </>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Check checked={form.premium.exitOnTpSignal} onChange={(on) => setPremium({ exitOnTpSignal: on })}>
                Ieși la semnalul de take profit Slingshot
              </Check>
              <Check checked={form.premium.exitOnFlip} onChange={(on) => setPremium({ exitOnFlip: on })}>
                Ieși când trendul se întoarce (invalidarea semnalului)
              </Check>
              <Check checked={form.premium.exitOnOpposite} onChange={(on) => setPremium({ exitOnOpposite: on })}>
                Închide la un semnal în direcția opusă
              </Check>
              {/* FD-BOTBREAKEVEN: once the price went the percent the trade's way, its stop loss moves to the entry. */}
              <Check checked={form.premium.exitAtEntry} onChange={(on) => setPremium({ exitAtEntry: on })}>
                Ieși la prețul de intrare
                <span className="mt-0.5 block text-[12.5px] text-muted">După ce prețul a mers în favoarea ta cu profitul de mai jos, stop loss-ul se mută la prețul de intrare. Dacă prețul revine acolo, tranzacția se închide pierzând doar comisionul.</span>
              </Check>
            </div>
            <fieldset disabled={!form.premium.exitAtEntry} className={clsx('grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2', !form.premium.exitAtEntry && 'opacity-55')}>
              <Field label="După un profit de (% de la intrare)">
                <Num value={form.premium.exitAtEntryPct} onChange={(v) => setPremium({ exitAtEntryPct: v })} />
              </Field>
              <span className="hidden sm:block" />
            </fieldset>
          </Section>
        </>
      )}

      {/* FD-VWAPBOT: the user's rule; its levels (the bands or one's own percents) and exits. */}
      {vwap && (
        <Section title="Semnalele și ieșirea">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {longOnly ? (
              <ReadOnly label="Direcția">{longOnlyText}</ReadOnly>
            ) : (
              <Field label="Direcția" group>
                <Seg label="Direcția VWAP" value={form.vwap.direction} options={[{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short' }, { value: 'both', label: 'Ambele' }]} onChange={(v) => setVwap({ direction: v })} />
              </Field>
            )}
            <Field label="Stop loss și take profit" group>
              <Seg label="Stop loss și take profit" value={form.vwap.levels} options={[{ value: 'vwap', label: VWAP_LEVELS_RO.vwap }, { value: 'percent', label: VWAP_LEVELS_RO.percent }]} onChange={(v) => setVwap({ levels: v })} />
            </Field>
            <p className="text-[12.5px] text-muted sm:col-span-2">
              <span className="text-text">Semnalul:</span> o lumânare închide peste VWAP după una sub el sau pe el (short: invers), în aceeași sesiune; botul intră la prețul de atunci. VWAP-ul e cel de pe grafic: sesiunea, benzile la ±1σ.{' '}
              <span className="text-text">VWAP:</span> stop loss-ul la banda opusă de la semnal (trimis la broker), take profit-ul la banda din direcție, mutat de bot la fiecare lumânare.{' '}
              <span className="text-text">Risc / câștig:</span> SL și TP la procentele tale de la intrare.
            </p>
            {form.vwap.levels === 'percent' && (
              <>
                <Field label="Stop loss (% de la intrare)">
                  <Num value={form.vwap.slPct} onChange={(v) => setVwap({ slPct: v })} />
                </Field>
                {form.vwap.afterBand ? (
                  <ReadOnly label="Take profit">fără („Ieșire după bandă”)</ReadOnly>
                ) : (
                  <Field label="Take profit (% de la intrare)">
                    <Num value={form.vwap.tpPct} onChange={(v) => setVwap({ tpPct: v })} />
                  </Field>
                )}
                {!form.vwap.afterBand && (
                  <p className="text-[13px] text-muted sm:col-span-2">
                    Raportul risc : câștig: <span className="num text-text">{ratioOf(form.vwap.slPct, form.vwap.tpPct)}</span> (calculat din cele două procente).
                  </p>
                )}
              </>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <Check checked={form.vwap.afterBand} onChange={(on) => setVwap({ afterBand: on })}>
              Ieșire după bandă
              <span className="mt-0.5 block text-[12.5px] text-muted">Fără take profit. Până când prețul atinge banda din direcție, botul iese la o închidere înapoi peste / sub VWAP; după ce a atins-o, iese la 2 lumânări la rând în sens opus (la long, roșii). Închiderea înapoi peste / sub VWAP rămâne și după bandă, dacă vine prima.</span>
            </Check>
            <Check checked={form.vwap.dayTrend} onChange={(on) => setVwap({ dayTrend: on })}>
              Doar în direcția zilei
              <span className="mt-0.5 block text-[12.5px] text-muted">Long doar când închiderea semnalului e peste închiderea de ieri, short doar sub ea.</span>
            </Check>
            <Check checked={form.vwap.exitAtEntry} onChange={(on) => setVwap({ exitAtEntry: on })}>
              Ieși la prețul de intrare
              <span className="mt-0.5 block text-[12.5px] text-muted">După ce prețul a mers în favoarea ta cu profitul de mai jos, stop loss-ul se mută la prețul de intrare. Dacă prețul revine acolo, tranzacția se închide pierzând doar comisionul.</span>
            </Check>
          </div>
          <fieldset disabled={!form.vwap.exitAtEntry} className={clsx('grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2', !form.vwap.exitAtEntry && 'opacity-55')}>
            <Field label="După un profit de (% de la intrare)">
              <Num value={form.vwap.exitAtEntryPct} onChange={(v) => setVwap({ exitAtEntryPct: v })} />
            </Field>
            <span className="hidden sm:block" />
          </fieldset>
          <p className="text-[12.5px] text-muted">Mereu: botul iese la o închidere înapoi peste / sub VWAP și cu un minut înainte de sfârșitul sesiunii (la acțiuni 15:59 New York, la crypto 23:59 UTC); atunci nu mai intră. La acțiuni intră doar în sesiunea normală.</p>
        </Section>
      )}

      {signalStrategy(form.strategy) && (
        <>
          <Section title="Filtrul Sentiq">
            {/* FIX-AREASCORE: the option, the thresholds and the weights, one group; off, the score is not used (the
                values stay for when it is on again). */}
            <div role="group" aria-label="Scorul pieței" className="flex flex-col gap-3 rounded-xl border border-line-soft bg-panel-2 p-3.5">
              <Check checked={sig.areaVeto} onChange={(on) => setSig({ areaVeto: on })}>
                <span className="font-semibold text-text">Aria trebuie să fie de acord</span>
                <span className="mt-0.5 block text-[12.5px] text-muted">
                  {sig.areaVeto
                    ? `Botul intră doar când scorul pieței e în pragurile de mai jos. Scorul (0–100, 50 neutru) adună scorul zilei, aria, sentimentul pe 7 zile, știrile simbolului și ${vwap ? 'panta VWAP' : 'structura pieței'}: un scor mare favorizează long-urile, unul mic short-urile.`
                    : `Oprită: botul nu folosește scorul pieței, pragurile și ponderile. Intră pe semnalele ${STRATEGY_RO[form.strategy]} după celelalte reguli.`}
                </span>
              </Check>
              <fieldset disabled={!sig.areaVeto} className={clsx('flex min-w-0 flex-col gap-3', !sig.areaVeto && 'opacity-55')}>
                {/* FD-BOTDIR: the thresholds of the sides the bot trades (as the direction above shows them); one side alone keeps the row's second cell empty. */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {direction !== 'short' && (
                    <Field label="Scorul minim pentru long">
                      <Num value={sig.longMin} onChange={(v) => setSig({ longMin: v })} />
                    </Field>
                  )}
                  {direction !== 'long' && (
                    <Field label="Scorul maxim pentru short">
                      <Num value={sig.shortMax} onChange={(v) => setSig({ shortMax: v })} />
                    </Field>
                  )}
                  {direction !== 'both' && <span className="hidden sm:block" />}
                  <p className="text-[12.5px] text-muted sm:col-span-2">{zoneText({ ...form.premium, direction })}</p>
                </div>
                <details className="text-[13px]">
                  <summary className="cursor-pointer text-muted select-none">
                    Ponderile scorului (%)
                    {/* FIX-WEIGHTS100: percents of the score, 100 together. */}
                    <span className={clsx('tabular-nums', weightsTotal(sig.weights) === 100 ? 'text-faint' : 'text-bear')}> · total {weightsTotal(sig.weights) ?? '—'}%{weightsTotal(sig.weights) === 100 ? '' : ', trebuie 100%'}</span>
                  </summary>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-5">
                    {weightKeys.map((k) => (
                      <Field key={k} label={WEIGHT_RO[k]}>
                        <Num value={(sig.weights as Record<string, string>)[k] ?? ''} onChange={(v) => setSig({ weights: { ...sig.weights, [k]: v } as never })} />
                      </Field>
                    ))}
                  </div>
                </details>
              </fieldset>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* FD-NEWSWIN: named by what it does; a row of its own (the name is long), the field one column wide. */}
              <Field
                label="Evită deschiderea de tranzacții în perioada știrilor economice importante"
                hint="Minutele dinaintea unei știri economice cu impact mare pentru dolar (și încă 15 după ea) în care botul nu deschide tranzacții. Pozițiile deschise merg normal. 0: oprit."
                className="sm:col-span-2"
              >
                <Num value={sig.newsWindowMin} onChange={(v) => setSig({ newsWindowMin: v })} className="sm:w-[calc(50%-6px)]" />
              </Field>
              {/* FIX-PAUSESYMBOL: the symbol's pause, the others enter as usual. */}
              <Field label="Pauză după o pierdere (min)" hint="Doar pe simbolul pe care s-a pierdut; celelalte intră normal. 0: oprită.">
                <Num value={sig.cooldownMin} onChange={(v) => setSig({ cooldownMin: v })} />
              </Field>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="AI" group>
                <Seg label="AI" value={sig.ai} options={[{ value: 'off', label: 'Fără AI' }, { value: 'confirm', label: 'AI confirmă' }]} onChange={(v) => setSig({ ai: v })} />
              </Field>
              {sig.ai === 'confirm' && (
                <Field label="Dacă AI-ul nu răspunde">
                  <select value={sig.aiFallback} onChange={(e) => setSig({ aiFallback: e.target.value as 'skip' | 'rules' })}>
                    <option value="skip">Nu intra</option>
                    <option value="rules">Intră după reguli</option>
                  </select>
                </Field>
              )}
            </div>
            {sig.ai === 'confirm' && <p className="text-[12.5px] text-muted">Modelul din Setări → AI se uită la semnal, la scor, la știrile simbolului și la calendar înainte de fiecare intrare aprobată de reguli. Poate opri o intrare, niciodată porni una refuzată, și alege suma ei, în intervalul botului.</p>}
          </Section>
        </>
      )}

      <Section title="Limitele">
        {signalStrategy(form.strategy) && (
          <p className="text-[12.5px] text-muted">
            Botul împarte bugetul liber între tranzacțiile pe care le mai poate deschide, cel mult suma maximă pe fiecare{sig.ai === 'confirm' ? ', iar AI-ul alege suma fiecăreia în interval' : ''}.
          </p>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {/* FIX-BOTBUDGET: a Slingshot bot's budget, the most a trade takes from it, how many trades share it. */}
          {signalStrategy(form.strategy) ? (
            <>
              <Field label={`Bugetul botului (${cur})`} hint="Cât folosește botul, cel mult, în toate tranzacțiile lui deschise (marja, fără levier).">
                <Num value={form.maxAmount} onChange={(v) => set({ maxAmount: v })} />
              </Field>
              <Field label={`Suma maximă pe tranzacție (${cur})`} hint={leveraged ? 'Cât ia, cel mult, o tranzacție din buget; poziția e suma × levierul.' : 'Cât ia, cel mult, o tranzacție din buget.'}>
                <Num value={sig.maxPerTrade} onChange={(v) => setSig({ maxPerTrade: v })} />
              </Field>
              <Field label="Tranzacții deschise odată" hint="Cel mult; cu mai puține simboluri, câte unul pe simbol.">
                <Num value={sig.maxOpen} onChange={(v) => setSig({ maxOpen: v })} />
              </Field>
            </>
          ) : (
            <Field label={`Suma maximă (${cur})`} hint={form.strategy === 'grid' ? 'Investiția grilei.' : leveraged ? 'Marja angajată, cel mult.' : 'Valoarea angajată, cel mult.'}>
              <Num value={form.maxAmount} onChange={(v) => set({ maxAmount: v })} />
            </Field>
          )}
          {leveraged &&
            (!margined && account !== null && etoroOf(account) ? (
              // FIX-ETOROLEV3: eToro accepts 1×, 2× or 5× (another one saved before: shown, the check refuses it).
              <Field label="Levierul">
                <select value={form.leverage} onChange={(e) => set({ leverage: e.target.value })}>
                  {!(ETORO_LEVERAGES as readonly number[]).includes(Number(form.leverage)) && <option value={form.leverage}>{form.leverage}×</option>}
                  {ETORO_LEVERAGES.map((l) => (
                    <option key={l} value={String(l)}>
                      {l}×
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field label="Levierul">
                <Num value={form.leverage} onChange={(v) => set({ leverage: v })} />
              </Field>
            ))}
          {margined &&
            (accountMargin && account ? (
              <ReadOnly label="Marja">Cea din contul {providerById(account.exchange)?.name ?? account.exchange}</ReadOnly>
            ) : (
              <Field label="Marja" hint={<MarginHint shown={form.marginMode} hints={paper ? MARGIN_HINT_PAPER_RO : MARGIN_HINT_RO} />}>
                <select value={form.marginMode} onChange={(e) => set({ marginMode: e.target.value as BotMarginMode })}>
                  {BOT_MARGIN_MODES.map((m) => (
                    <option key={m} value={m}>
                      {MARGIN_RO[m]}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          <Field label={`Pierdere maximă pe zi (${cur})`} hint="Atinsă: nicio intrare până mâine.">
            <Num value={form.dailyLoss} onChange={(v) => set({ dailyLoss: v })} placeholder="fără" />
          </Field>
          <Field label={`Oprește la o pierdere de (${cur})`} hint="Închide tot și se oprește.">
            <Num value={form.lossStop} onChange={(v) => set({ lossStop: v })} placeholder="fără" />
          </Field>
          {/* FD-PAPER §7: a profile's commission is its own (Setări profil). */}
          {paper ? (
            <ReadOnly label="Comision">{paperCommission ?? '—'}</ReadOnly>
          ) : (
            <Field label="Comision (%)" hint="Pentru câștigul afișat.">
              <Num value={form.fee} onChange={(v) => set({ fee: v })} />
            </Field>
          )}
        </div>
      </Section>

      <Section title="Perioada">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {started ? (
            <ReadOnly label="Începe">A pornit pe {fmtDateTime(edit.startsAt, tz)}</ReadOnly>
          ) : (
            <Field label="Începe" group>
              <div className="flex flex-wrap items-center gap-2">
                <Seg label="Începe" value={form.startsAt === null ? 'now' : 'at'} options={[{ value: 'now', label: 'Acum' }, { value: 'at', label: 'La data' }]} onChange={(v) => set({ startsAt: v === 'now' ? null : '' })} />
                {form.startsAt !== null && <input type="datetime-local" value={form.startsAt} onChange={(e) => set({ startsAt: e.target.value })} aria-label="Data începutului" className="min-w-0" />}
              </div>
            </Field>
          )}
          <Field label="Se termină" group>
            <div className="flex flex-wrap items-center gap-2">
              <Seg label="Se termină" value={form.endsAt === null ? 'never' : 'at'} options={[{ value: 'never', label: 'Fără sfârșit' }, { value: 'at', label: 'La data' }]} onChange={(v) => set({ endsAt: v === 'never' ? null : '' })} />
              {form.endsAt !== null && <input type="datetime-local" value={form.endsAt} onChange={(e) => set({ endsAt: e.target.value })} aria-label="Data sfârșitului" className="min-w-0" />}
            </div>
          </Field>
          <Field label="La sfârșit">
            <select value={form.endAction} onChange={(e) => set({ endAction: e.target.value as BotEndAction })}>
              {(form.strategy === 'grid' ? (['close', 'leave'] as const) : (['finish', 'close', 'leave'] as const)).map((a) => (
                <option key={a} value={a}>
                  {END_ACTION_RO[a]}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </Section>

      <Section title="Ce va face botul">
        {/* FD-BOTEDIT §3: the open positions the new settings cannot keep, and the choice for them. */}
        {mode !== null && transition && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {transition.modes.length > 1 ? (
              <Field label="Pozițiile deschise acum" group>
                <Seg label="Pozițiile deschise acum" value={mode} options={[{ value: 'finish', label: 'Se termină' }, { value: 'close', label: 'Se închid acum' }]} onChange={(v) => setPositions(v)} />
              </Field>
            ) : (
              <ReadOnly label="Pozițiile deschise acum">Se închid la piață; grila pornește din nou</ReadOnly>
            )}
          </div>
        )}
        {error ? (
          <p className="text-[13px] text-bear">{error}</p>
        ) : check.isError ? (
          <p className="text-[13px] text-bear">{errorMessage(check.error)}</p>
        ) : !check.data ? (
          <p className="flex items-center gap-2 text-[13px] text-muted">
            <Loader2 size={14} className="animate-spin" aria-hidden /> Se verifică…
          </p>
        ) : (
          <CheckView check={check.data} currency={cur} />
        )}
      </Section>

      {askAck && account && (
        <Check checked={ack} onChange={setAck}>
          Înțeleg că botul trimite ordine reale în contul <strong>{account.label}</strong>
          {isDemoEnv(account.env) ? ' (DEMO)' : ''} și le închide el însuși, doar cât timp serverul Sentiq rulează.
        </Check>
      )}

      {save.error && (
        <div role="alert" className="rounded-[10px] border border-bear/40 bg-bear/[0.07] px-3 py-2.5 text-[13px]">
          {errorMessage(save.error)}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary" disabled={!ready || save.isPending}>
          {save.isPending && <Loader2 size={15} className="animate-spin" aria-hidden />}
          {edit ? 'Salvează' : scheduled ? 'Programează botul' : 'Pornește botul'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Renunță
        </button>
      </div>
    </form>
  );
}

/** The server's word on the form: what the bot will do, the warnings and what stops it. */
function CheckView({ check, currency }: { check: BotCheck; currency: string }) {
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      <ul className="flex list-disc flex-col gap-1 pl-5 text-text">
        {check.summary.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      {check.dca && check.dca.length > 1 && (
        <div className="overflow-x-auto rounded-[10px] border border-line">
          <table className="table [&_td]:align-middle">
            <thead>
              <tr>
                <th>Ordin</th>
                <th className="text-right">Abatere</th>
                <th className="text-right">Preț</th>
                <th className="text-right">Sumă</th>
                <th className="text-right">Preț mediu</th>
                <th className="text-right">Take profit</th>
              </tr>
            </thead>
            <tbody>
              {check.dca.map((o) => (
                <tr key={o.k}>
                  <td>{o.k === 0 ? 'Bază' : `Siguranță ${o.k}`}</td>
                  <td className="num text-right">{fmtNum(o.deviation, 2)}%</td>
                  <td className="num text-right">{fmtPrice(o.price, autoDigits(o.price))}</td>
                  <td className="num text-right">{fmtNum(o.amount, 2)}</td>
                  <td className="num text-right">{fmtPrice(o.avg, autoDigits(o.avg))}</td>
                  <td className="num text-right">{fmtPrice(o.tp, autoDigits(o.tp))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-muted">
        Capitalul folosit: <span className="num text-text">{fmtNum(check.capital, 2)}</span> {currency}
      </p>
      {check.warnings.map((w) => (
        <Warning key={w}>{w}</Warning>
      ))}
      {check.errors.map((e) => (
        <div key={e} role="alert" className="flex items-start gap-3 rounded-xl border border-bear/40 bg-bear/[0.06] px-4 py-3 text-[13.5px]">
          <span className="flex h-[1lh] shrink-0 items-center">
            <AlertTriangle size={18} className="text-bear" aria-hidden />
          </span>
          <div className="min-w-0">{e}</div>
        </div>
      ))}
    </div>
  );
}

/**
 * FIX-BOTMARGIN: the words under „Marja”. All of them take the same place (the one shown over the others, which stay
 * hidden), so another choice never makes the row taller and pushes the form down. FIX-PAPERLEV: a profile's own words.
 */
function MarginHint({ shown, hints }: { shown: BotMarginMode; hints: Record<BotMarginMode, string> }) {
  return (
    <span className="grid">
      {(Object.keys(hints) as BotMarginMode[]).map((k) => (
        <span key={k} className={clsx('[grid-area:1/1]', k !== shown && 'invisible')} aria-hidden={k !== shown}>
          {hints[k]}
        </span>
      ))}
    </span>
  );
}
