// FD-TRADESALL on the site (as the iOS app's Setări sheet): whether „Toate” counts the virtual accounts (eToro Virtual,
// Paper Trading; off by default), and the accounts' order („Toate” first and fixed, the accounts by their handle). Each
// change is saved at once (the same for the app); a failed save puts the choice back and says why.
import { useState } from 'react';
import { clsx } from 'clsx';
import { useQueryClient } from '@tanstack/react-query';
import { GripVertical, Layers } from 'lucide-react';
import type { AccountView } from '../../shared/api-types.ts';
import { isDemoEnv } from '../../shared/trading.ts';
import { isPaperExchange } from '../../shared/providers.ts';
import { errorMessage } from '../api.ts';
import { saveSettingsPatch } from '../chart/prefs.ts';
import { useSettings, type ListReorder } from '../hooks.ts';
import { Modal } from './Modal.tsx';
import { PaperBadge } from './PaperDialogs.tsx';
import { ProviderLogo } from './ProviderLogo.tsx';
import { FavoritesDnd, SortableFavorite } from './SortableFavorites.tsx';

/** An account with virtual money: a demo environment (eToro Virtual, a testnet) or a Paper Trading profile. */
export const isVirtualAccount = (a: Pick<AccountView, 'env' | 'exchange'>): boolean => isDemoEnv(a.env) || isPaperExchange(a.exchange);

/** „VIRTUAL” next to a demo account's name (a Paper profile has its own „PAPER”). */
export function VirtualBadge() {
  return (
    <span className="inline-flex shrink-0 items-center rounded-[5px] border border-line-strong px-1.5 text-[10.5px] leading-[16px] font-semibold tracking-wide text-muted uppercase [[aria-pressed=true]_&]:border-current/45 [[aria-pressed=true]_&]:text-current">
      Virtual
    </span>
  );
}

/** What „Toate” reads again after a change of its settings. */
export function afterAllChange(qc: ReturnType<typeof useQueryClient>): void {
  void qc.invalidateQueries({ queryKey: ['accounts'] });
  void qc.invalidateQueries({ queryKey: ['portfolio-all'] });
  void qc.invalidateQueries({ queryKey: ['portfolio-all-stats'] });
  void qc.invalidateQueries({ queryKey: ['portfolio-all-history'] });
}

export function TradesAllSettingsDialog({ accounts, onClose }: { accounts: AccountView[]; onClose: () => void }) {
  const qc = useQueryClient();
  const settings = useSettings();
  const [virtual, setVirtual] = useState<boolean>(settings.data?.trades?.allVirtual ?? false);
  const [order, setOrder] = useState<string[]>(() => accounts.map((a) => String(a.id)));
  const [error, setError] = useState<unknown>(null);
  const byId = new Map(accounts.map((a) => [String(a.id), a]));

  /** Both values go together (as the app saves them): the one changed and the other as it is. */
  const save = (next: { virtual: boolean; order: string[] }, undo: () => void) => {
    setError(null);
    saveSettingsPatch(qc, { trades: { allVirtual: next.virtual, accountOrder: next.order.map(Number) } })
      .then(() => afterAllChange(qc))
      .catch((err: unknown) => {
        undo();
        setError(err);
      });
  };
  const toggle = (v: boolean) => {
    const before = virtual;
    setVirtual(v);
    save({ virtual: v, order }, () => setVirtual(before));
  };
  const reorder: ListReorder = {
    save: (ids) => {
      const before = order;
      setOrder(ids);
      save({ virtual, order: ids }, () => setOrder(before));
    },
    isError: false,
    error: null,
  };

  return (
    <Modal title="Setări „Toate”" onClose={onClose} width={480}>
      <div className="flex flex-col gap-5 text-[13.5px]">
        <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" className="mt-0.5" checked={virtual} onChange={(e) => toggle(e.target.checked)} />
          <span>
            <span className="font-medium text-text">Include conturile virtuale</span>
            <span className="block text-[12.5px] text-muted">eToro Virtual, Paper Trading. Oprit: „Toate” arată doar banii reali.</span>
          </span>
        </label>
        <div className="flex flex-col gap-2">
          <div>
            <div className="font-medium text-text">Ordinea conturilor</div>
            <div className="text-[12.5px] text-muted">În Tranzacții, în formularul de ordin și în cel al botului. Trage de mâner sau folosește Alt și săgețile.</div>
          </div>
          <FavoritesDnd ids={order} layout="rows" reorder={reorder} label={(id) => byId.get(id)?.label ?? id}>
            {(o) => (
              <ul className="flex flex-col gap-0.5 rounded-lg border border-line p-1.5">
                <li className="flex min-h-9 items-center gap-2 rounded-md py-2 pr-1 text-muted">
                  {/* „Toate” stays first: no handle, the handle's room kept so the names line up. */}
                  <span className="w-[22px] shrink-0" aria-hidden />
                  <Layers size={16} className="shrink-0 text-accent" aria-hidden />
                  <span className="font-medium text-text">Toate</span>
                  <span className="ml-auto text-[12px] text-faint">mereu prima</span>
                </li>
                {order.map((id) => {
                  const a = byId.get(id);
                  if (!a) return null;
                  return (
                    <SortableFavorite key={id} id={id}>
                      {(srt) => (
                        <li ref={srt.setNodeRef} style={srt.style} className={clsx('flex min-h-9 items-center gap-2 rounded-md pr-1', srt.isDragging && 'bg-panel-2 shadow-drag')}>
                          <button
                            ref={srt.setActivatorNodeRef}
                            {...srt.attributes}
                            {...srt.listeners}
                            type="button"
                            className="cursor-grab px-1 py-2 text-faint transition-colors hover:text-accent active:cursor-grabbing"
                            aria-label={`Trage ca să muți contul ${a.label}`}
                            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                            title="Trage ca să muți"
                            onKeyDown={o.keyMove(id, 'y')}
                          >
                            <GripVertical size={14} aria-hidden />
                          </button>
                          <ProviderLogo id={a.exchange} size={16} />
                          <span className="min-w-0 truncate">{a.label}</span>
                          {a.exchange === 'paper' ? <PaperBadge /> : isVirtualAccount(a) ? <VirtualBadge /> : null}
                        </li>
                      )}
                    </SortableFavorite>
                  );
                })}
              </ul>
            )}
          </FavoritesDnd>
        </div>
        {error !== null && (
          <div role="alert" className="rounded-lg border border-bear/40 bg-bear/[0.07] px-3 py-2.5 text-[13px] text-bear">
            Nu s-a salvat: {errorMessage(error)}
          </div>
        )}
      </div>
    </Modal>
  );
}
