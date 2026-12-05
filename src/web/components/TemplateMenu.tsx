// FD-INDTEMPLATES §1–§4: „Șablon ˅” at the bottom of an indicator's settings, as TradingView's „Template ▾” of drawings:
// „Salvează ca șablon…” (a name; the same name again asks before replacing), then the indicator's templates in
// alphabetical order, each applied with a click and deleted with its × (after a question).
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clsx } from 'clsx';
import { ChevronDown, Plus, X } from 'lucide-react';
import { sameTemplateName, sortedTemplates, templateName, TEMPLATE_MAX, TEMPLATE_NAME_MAX, TEMPLATES_FULL } from '../../shared/indicator-templates.ts';
import { errorMessage } from '../api.ts';
import { overlayRoot } from '../chart/fullscreen.ts';
import { usePopover } from '../popover.ts';
import { Modal } from './Modal.tsx';

export interface TemplateActions {
  /** The indicator's template names, as saved. */
  names: readonly string[];
  /** Applies the template (the form shows its values and saves them). */
  onApply: (name: string) => void;
  /** Checks the form before the name is asked (its problem shows in the form): false stops. */
  beforeSave: () => boolean;
  /** Saves the form's values under `name` (a template of the same name replaced). */
  onSave: (name: string) => Promise<unknown>;
  onDelete: (name: string) => Promise<unknown>;
  /** A request of the form on its way: the menu waits. */
  busy: boolean;
}

const ROW = 'flex h-9 w-full items-center gap-2.5 px-3 text-left text-[13px] transition-colors hover:bg-hover pointer-coarse:h-11';

export function TemplateMenu({ names, onApply, beforeSave, onSave, onDelete, busy }: TemplateActions) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopover(open, close, box);
  // A window closed: the focus back on „Șablon” (the menu item that opened it is gone).
  const back = () => requestAnimationFrame(() => trigger.current?.focus());
  const sorted = sortedTemplates(names.map((name) => ({ name })));
  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        className={clsx('btn gap-1.5', open && 'border-line-strong bg-hover')}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen((o) => !o)}
      >
        Șablon
        <ChevronDown size={14} aria-hidden className={clsx('text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Șabloanele indicatorului"
          className="absolute bottom-full left-0 z-50 mb-1 w-[min(280px,calc(100vw-2.5rem))] rounded-lg border border-line-strong bg-panel-2 py-1.5 shadow-pop"
        >
          <button
            type="button"
            role="menuitem"
            className={ROW}
            onClick={() => {
              setOpen(false);
              if (beforeSave()) setNaming(true);
            }}
          >
            <span className="grid w-4 shrink-0 place-items-center">
              <Plus size={15} aria-hidden className="text-muted" />
            </span>
            Salvează ca șablon…
          </button>
          <div role="separator" className="my-1.5 border-t border-line" />
          {sorted.length === 0 ? (
            <p className="flex h-9 items-center px-3 text-[13px] text-faint pointer-coarse:h-11">Niciun șablon salvat.</p>
          ) : (
            <div className="max-h-[min(50vh,360px)] overflow-y-auto overscroll-contain">
              {sorted.map(({ name }) => (
                <div key={name} className="group flex items-center hover:bg-hover">
                  <button
                    type="button"
                    role="menuitem"
                    className="flex h-9 min-w-0 flex-1 items-center pr-1 pl-[38px] text-left text-[13px] pointer-coarse:h-11"
                    title={name}
                    onClick={() => {
                      setOpen(false);
                      onApply(name);
                    }}
                  >
                    <span className="truncate">{name}</span>
                  </button>
                  <button
                    type="button"
                    className="grid h-9 w-9 shrink-0 place-items-center text-faint transition-colors hover:text-bear pointer-coarse:h-11 pointer-coarse:w-11"
                    aria-label={`Șterge șablonul ${name}`}
                    title="Șterge șablonul"
                    onClick={() => {
                      setOpen(false);
                      setDeleting(name);
                    }}
                  >
                    <X size={15} aria-hidden />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {naming &&
        createPortal(
          <NameDialog
            names={names}
            onSave={onSave}
            onClose={() => {
              setNaming(false);
              back();
            }}
          />,
          overlayRoot(),
        )}
      {deleting !== null &&
        createPortal(
          <DeleteDialog
            name={deleting}
            onDelete={() => onDelete(deleting)}
            onClose={() => {
              setDeleting(null);
              back();
            }}
          />,
          overlayRoot(),
        )}
    </div>
  );
}

/** „Salvează șablonul”: the name, then (the same name as another) the question before replacing it. */
function NameDialog({ names, onSave, onClose }: { names: readonly string[]; onSave: (name: string) => Promise<unknown>; onClose: () => void }) {
  const id = useId();
  const [raw, setRaw] = useState('');
  const [replacing, setReplacing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const name = templateName(raw);
  const existing = names.find((n) => sameTemplateName(n, name)) ?? null;
  useEffect(() => setError(null), [raw]);
  const save = async (asked: boolean) => {
    if (!name) return;
    if (existing && !asked) {
      setReplacing(existing);
      return;
    }
    if (!existing && names.length >= TEMPLATE_MAX) {
      setError(TEMPLATES_FULL);
      return;
    }
    setSaving(true);
    try {
      await onSave(name);
      onClose();
    } catch (err) {
      setReplacing(null);
      setError(errorMessage(err));
      setSaving(false);
    }
  };
  return (
    <Modal title="Salvează șablonul" width={420} onClose={onClose} locked={saving}>
      {replacing ? (
        <div className="flex flex-col gap-3.5 text-[13px]">
          <p>Există deja șablonul „{replacing}”. Îl înlocuiești?</p>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save(true)}>
              Înlocuiește
            </button>
            <button type="button" className="btn" disabled={saving} onClick={() => setReplacing(null)}>
              Renunță
            </button>
          </div>
        </div>
      ) : (
        <form
          noValidate
          className="flex flex-col gap-3.5 text-[13px]"
          onSubmit={(e) => {
            // In a portal, React still bubbles the submit to the settings' form: it must not save that one too.
            e.preventDefault();
            e.stopPropagation();
            void save(false);
          }}
        >
          <label htmlFor={id} className="flex flex-col gap-1.5">
            <span className="text-muted">Nume</span>
            <input id={id} value={raw} maxLength={TEMPLATE_NAME_MAX} autoComplete="off" spellCheck={false} onChange={(e) => setRaw(e.target.value)} className="w-full" />
          </label>
          {error && <p className="text-bear">{error}</p>}
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <button className="btn btn-primary" disabled={!name || saving}>
              Salvează
            </button>
            <button type="button" className="btn" disabled={saving} onClick={onClose}>
              Renunță
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function DeleteDialog({ name, onDelete, onClose }: { name: string; onDelete: () => Promise<unknown>; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Șterge șablonul" width={420} onClose={onClose} locked={busy}>
      <div className="flex flex-col gap-3.5 text-[13px]">
        <p>Ștergi șablonul „{name}”?</p>
        {error && <p className="text-bear">{error}</p>}
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              onDelete()
                .then(onClose)
                .catch((err: unknown) => {
                  setError(errorMessage(err));
                  setBusy(false);
                });
            }}
          >
            Șterge
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Renunță
          </button>
        </div>
      </div>
    </Modal>
  );
}
