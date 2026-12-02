// FD-TRADING §1, §4: switching trading on for an account (password and code again, the key's permissions read again)
// or off, and cancelling an order. FD-TRADES: the journal of what Sentiq sent is no longer shown (it stays in the database).
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { startAuthentication } from '@simplewebauthn/browser';
import { passkeyAuthenticate, supportsPasskeys } from '../webauthn.ts';
import { Fingerprint, Loader2, ShieldAlert, X } from 'lucide-react';
import type { AccountView, OrderRow, PositionRow } from '../../shared/api-types.ts';
import { TRADING, isDemoEnv, type CloseAllResult, type OrderResult } from '../../shared/trading.ts';
import { providerById } from '../../shared/providers.ts';
import { api, errorMessage } from '../api.ts';
import { useAccountInfo } from '../hooks.ts';
import { passkeyMessage } from '../passkey.ts';
import { Modal } from './Modal.tsx';
import { TRADING_KEY, TRADING_LOG_KEY, uuid } from './OrderTicket.tsx';
import { closeAllConfirm, closeAllPositions, closeAllProblems } from './close-all.ts';

/** After switching: the accounts and what each can trade are read again. */
function useAfterSwitch() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['accounts'] });
    void qc.invalidateQueries({ queryKey: TRADING_KEY });
  };
}

export function EnableTradingDialog({ account, onClose }: { account: AccountView; onClose: () => void }) {
  const after = useAfterSwitch();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const platform = TRADING[account.exchange as keyof typeof TRADING];
  const name = providerById(account.exchange)?.name ?? account.exchange;
  // FD-TRADEUNLOCK: a passkey answers for both factors, as at sign-in, when the account has one this browser can use.
  const canPasskey = supportsPasskeys();
  const me = useAccountInfo(canPasskey);
  const withPasskey = canPasskey && Boolean(me.data?.passkeysHere) && (me.data?.passkeys.length ?? 0) > 0;
  const switchOn = (body: Record<string, unknown>) => api.post<AccountView>(`/api/accounts/${account.id}/trading`, { enabled: true, ...body });
  const done = () => {
    after();
    onClose();
  };
  const enable = useMutation({ mutationFn: () => switchOn({ password, code }), onSuccess: done });
  const byPasskey = useMutation({
    mutationFn: async () => {
      const options = await api.post<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/api/trading/passkey/options');
      let response;
      try {
        response = await passkeyAuthenticate(options);
      } catch (err) {
        throw new Error(passkeyMessage(err));
      }
      return switchOn({ passkey: response });
    },
    onSuccess: done,
  });
  const busy = enable.isPending || byPasskey.isPending;
  // Each way clears the other's error when it starts: the one shown is the last attempt's.
  const error = byPasskey.error ?? enable.error;
  const demo = isDemoEnv(account.env);
  return (
    <Modal title={`Pornește tranzacționarea: ${account.label}`} onClose={onClose} locked={busy}>
      <form
        className="flex flex-col gap-3.5 text-[13.5px]"
        onSubmit={(e) => {
          e.preventDefault();
          byPasskey.reset();
          enable.mutate();
        }}
      >
        <p>
          {demo
            ? 'Contul e de test (Demo / Paper): ordinele merg pe mediul de test al platformei.'
            : 'Ordinele trimise din Sentiq pe acest cont sunt reale: cumpără și vând cu banii din cont.'}{' '}
          Fiecare ordin cere o confirmare. Sentiq nu face niciodată retrageri sau transferuri.
        </p>
        <div className="rounded-[10px] border border-line-strong bg-panel-2 px-3 py-2.5">
          <div className="mb-1 font-semibold">Cheia trebuie să poată tranzacționa, dar nu și retrage:</div>
          <ol className="list-decimal space-y-1 pl-5 text-muted">
            {platform?.tradeSteps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <p className="mt-1.5 text-muted">Sentiq recitește permisiunile cheii de la {name} înainte de confirmare.</p>
        </div>
        {withPasskey && (
          <>
            <button
              type="button"
              className="btn btn-primary self-start"
              disabled={busy}
              onClick={() => {
                enable.reset();
                byPasskey.mutate();
              }}
            >
              {byPasskey.isPending ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Fingerprint size={15} aria-hidden />}
              Confirmă cu passkey
            </button>
            <p className="text-faint">sau cu parola și codul 2FA:</p>
          </>
        )}
        {!withPasskey && <p className="text-muted">Confirmă cu parola și codul 2FA ale contului tău Sentiq (nu cele de la {name}).</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-faint">Parola ta Sentiq</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required maxLength={200} />
            <span className="text-[12px] text-faint">Cea cu care intri în Sentiq, nu parola sau passphrase-ul {name}.</span>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-faint">Codul 2FA Sentiq</span>
            <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" required maxLength={20} spellCheck={false} className="num" />
            <span className="text-[12px] text-faint">Din aplicația de autentificare, intrarea Sentiq (nu codul {name}), sau un cod de recuperare.</span>
          </label>
        </div>
        {error && (
          <div role="alert" className="rounded-[10px] border border-bear/40 bg-bear/[0.07] px-3 py-2.5 text-[13px]">
            {errorMessage(error)}
          </div>
        )}
        <div className="flex gap-2">
          <button className={withPasskey ? 'btn' : 'btn btn-primary'} disabled={busy}>
            {enable.isPending && <Loader2 size={15} className="animate-spin" aria-hidden />}
            Pornește cu parola și codul
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Renunță
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function useDisableTrading(account: AccountView) {
  const after = useAfterSwitch();
  return useMutation({ mutationFn: () => api.post<AccountView>(`/api/accounts/${account.id}/trading`, { enabled: false }), onSuccess: after });
}

/** "Anulează" on an open order (a short confirmation first). */
export function CancelOrderButton({ account, order }: { account: AccountView; order: OrderRow }) {
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: () =>
      api.post<OrderResult>(`/api/trading/${account.id}/cancel`, {
        orderId: order.id,
        symbol: order.symbol,
        market: account.kind === 'stocks' ? 'stock' : order.market,
        trigger: order.triggerPrice !== null,
      }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['portfolio', account.id] });
      void qc.invalidateQueries({ queryKey: ['portfolio-all'] });
      void qc.invalidateQueries({ queryKey: TRADING_LOG_KEY });
      // FIX-ETOROOPENORDERS: a bot whose opening this was lets it go at its next look (in about 5 s).
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['bots'] }), 8_000);
    },
  });
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        className="btn h-8 px-2 text-[12px]"
        disabled={cancel.isPending || cancel.isSuccess}
        onClick={() => {
          if (window.confirm(`Anulezi ordinul ${order.side === 'buy' ? 'de cumpărare' : 'de vânzare'} ${order.symbol} (${order.amount ?? ''})?`)) cancel.mutate();
        }}
        aria-label={`Anulează ordinul ${order.symbol}`}
      >
        {cancel.isPending ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <X size={13} aria-hidden />}
        {cancel.isSuccess ? 'Anulare cerută' : 'Anulează'}
      </button>
      {cancel.error && <span className="max-w-[28ch] text-[11.5px] text-bear">{errorMessage(cancel.error)}</span>}
    </span>
  );
}

/**
 * FD-CLOSEALL: „Închide tot” in the positions panel's title: the account's positions as shown, after a confirmation, each
 * closed at market as its own „Închide” would (the server reads them again). `onDone`: what did not close (empty: all did).
 */
export function CloseAllButton({ account, positions, onDone }: { account: AccountView; positions: readonly PositionRow[]; onDone: (problems: string[] | null, error: string | null) => void }) {
  const qc = useQueryClient();
  const stock = account.kind === 'stocks';
  const close = useMutation({
    mutationFn: (key: string) => api.post<CloseAllResult>(`/api/trading/${account.id}/close-all`, { idemKey: key, positions: closeAllPositions(positions) }),
    onSuccess: (r) => onDone(closeAllProblems(r, stock), null),
    onError: (err) => onDone(null, errorMessage(err)),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['portfolio', account.id] });
      void qc.invalidateQueries({ queryKey: ['portfolio-all'] });
      void qc.invalidateQueries({ queryKey: TRADING_LOG_KEY });
      // The account's bots were told (they take the positions out at once): their lists now, and once they have looked.
      void qc.invalidateQueries({ queryKey: ['bots'] });
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['bots'] }), 3000);
    },
  });
  return (
    <button
      className="btn h-8 px-2.5 text-[12px]"
      disabled={close.isPending}
      onClick={() => {
        if (window.confirm(closeAllConfirm(account.label, positions, stock))) {
          onDone(null, null);
          close.mutate(uuid());
        }
      }}
      aria-label={`Închide toate pozițiile de pe ${account.label}`}
    >
      {close.isPending ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <X size={13} aria-hidden />}
      Închide tot
    </button>
  );
}

/** The key may move funds: such a key never trades through Sentiq (FD-TRADING §1). */
export function FundsRiskNote({ account }: { account: AccountView }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-bear/40 bg-bear/[0.06] px-4 py-3 text-[13.5px]">
      <span className="flex h-[1lh] shrink-0 items-center">
        <ShieldAlert size={16} className="text-bear" aria-hidden />
      </span>
      <span>
        Cheia „{account.label}” poate retrage sau transfera fonduri ({account.permissions}). Recomandat: înlocuiește-o cu o cheie fără retrageri și transferuri. Sentiq nu pornește
        tranzacționarea cu ea.
      </span>
    </div>
  );
}
