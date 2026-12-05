// FD-LAYOUTPROFILES §2–§5: „Profiluri” in the layout's menu (between the layouts and „Sincronizare în aranjare”): the
// profile loaded and whether the charts still show it, „Salvează” and „Salvează ca…”, the account's profiles (loaded
// with a click; renamed with ✎; deleted with ×, after a question); and their windows. A phone loads those of up to 4
// charts only (the user: „3. A”).
import { useEffect, useId, useState } from 'react';
import { clsx } from 'clsx';
import { SquarePen, X } from 'lucide-react';
import { fitsPhone, profileName, PROFILE_MAX, PROFILE_NAME_MAX, PROFILES_FULL, profileTaken, sameProfileName, type ProfileView } from '../../shared/layout-profiles.ts';
import { layoutById } from '../../shared/layouts.ts';
import { errorMessage } from '../api.ts';
import { LayoutIcon } from './LayoutPicker.tsx';
import { Modal } from './Modal.tsx';

export interface ProfileActions {
  /** The account's profiles (sorted); undefined: not read yet. */
  list: ProfileView[] | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  /** The profile loaded on this screen, and whether its charts changed since. */
  current: ProfileView | null;
  modified: boolean;
  /** A phone: up to 4 charts. */
  phone: boolean;
  saveAs: (name: string, replace: boolean) => Promise<void>;
  save: () => Promise<void>;
  rename: (id: number, name: string) => Promise<void>;
  remove: (id: number) => Promise<void>;
  load: (p: ProfileView) => void;
}

/** A window the section asks for (the menu closes for it). */
export type ProfileAsk = { kind: 'saveAs' } | { kind: 'rename'; profile: ProfileView } | { kind: 'delete'; profile: ProfileView } | { kind: 'load'; profile: ProfileView; revert: boolean };

const countOf = (p: ProfileView) => p.layout?.cells.length ?? 0;
const chartsRo = (n: number) => (n === 1 ? 'un grafic' : `${n} grafice`);

export function ProfilesSection({ p, onAsk, onDone }: { p: ProfileActions; onAsk: (a: ProfileAsk) => void; onDone: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = (x: ProfileView) => {
    if (x.id === p.current?.id) {
      if (p.modified) onAsk({ kind: 'load', profile: x, revert: true });
      else onDone();
      return;
    }
    if (p.current && p.modified) {
      onAsk({ kind: 'load', profile: x, revert: false });
      return;
    }
    p.load(x);
    onDone();
  };
  return (
    <div className="mt-2 border-t border-line pt-2">
      <p className="px-1 pb-1 text-[11.5px] font-semibold tracking-wide text-faint uppercase">Profiluri</p>
      <p className="flex min-h-7 items-center gap-1.5 px-1 text-[13px]">
        {p.current ? (
          <>
            <span className="text-muted">Profil:</span>
            <span className="min-w-0 truncate font-semibold text-accent" title={p.current.name}>
              {p.current.name}
            </span>
            {p.modified && <span className="shrink-0 text-faint">· modificat</span>}
          </>
        ) : (
          <span className="text-faint">Niciun profil încărcat</span>
        )}
      </p>
      <div className="grid grid-cols-2 gap-2 px-1 pt-1 pb-2">
        <button
          type="button"
          className="btn"
          disabled={!p.current || !p.modified || saving}
          onClick={() => {
            setSaving(true);
            setError(null);
            p.save()
              .catch((err: unknown) => setError(errorMessage(err)))
              .finally(() => setSaving(false));
          }}
        >
          {saving ? 'Se salvează…' : 'Salvează'}
        </button>
        <button type="button" className="btn" disabled={saving} onClick={() => onAsk({ kind: 'saveAs' })}>
          Salvează ca…
        </button>
      </div>
      {error && <p className="px-1 pb-2 text-[13px] text-bear">{error}</p>}
      {p.list === undefined ? (
        p.error ? (
          <div className="flex items-center justify-between gap-2 px-1 py-1.5 text-[13px]">
            <span className="text-bear">{errorMessage(p.error)}</span>
            <button type="button" className="btn shrink-0" onClick={p.onRetry}>
              Încearcă din nou
            </button>
          </div>
        ) : (
          <p className="flex h-9 items-center px-1 text-[13px] text-faint pointer-coarse:h-11">Se încarcă profilurile…</p>
        )
      ) : p.list.length === 0 ? (
        <p className="flex h-9 items-center px-1 text-[13px] text-faint pointer-coarse:h-11">Niciun profil salvat.</p>
      ) : (
        <ul className="flex flex-col">
          {p.list.map((x) => {
            const n = countOf(x);
            const def = x.layout ? layoutById(x.layout.id) : undefined;
            const tooBig = !!x.layout && p.phone && !fitsPhone(x.layout);
            const off = !x.layout || tooBig;
            const on = x.id === p.current?.id;
            const note = !x.layout ? 'Nu se poate încărca' : tooBig ? `${chartsRo(n)}: doar pe ecrane late` : chartsRo(n);
            return (
              <li key={x.id} className="group flex items-center rounded-md hover:bg-hover">
                <button
                  type="button"
                  disabled={off}
                  aria-current={on ? 'true' : undefined}
                  aria-label={`Încarcă profilul ${x.name}, ${note}`}
                  title={off ? note : `Încarcă „${x.name}”`}
                  className={clsx(
                    'flex min-h-10 min-w-0 flex-1 items-center gap-2.5 px-1 py-1 text-left disabled:cursor-not-allowed disabled:opacity-45 pointer-coarse:min-h-12',
                    on ? 'text-accent' : 'text-text',
                  )}
                  onClick={() => pick(x)}
                >
                  <span className="grid h-6 w-7 shrink-0 place-items-center">{def ? <LayoutIcon node={def.node} /> : null}</span>
                  <span className="flex min-w-0 flex-col">
                    <span className={clsx('truncate text-[13px]', on && 'font-semibold')}>{x.name}</span>
                    <span className="truncate text-[11.5px] text-faint">{note}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-faint transition-colors hover:text-text pointer-coarse:h-11 pointer-coarse:w-11"
                  aria-label={`Redenumește profilul ${x.name}`}
                  title="Redenumește"
                  onClick={() => onAsk({ kind: 'rename', profile: x })}
                >
                  <SquarePen size={15} aria-hidden />
                </button>
                <button
                  type="button"
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-faint transition-colors hover:text-bear pointer-coarse:h-11 pointer-coarse:w-11"
                  aria-label={`Șterge profilul ${x.name}`}
                  title="Șterge"
                  onClick={() => onAsk({ kind: 'delete', profile: x })}
                >
                  <X size={15} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The window the section asked for. */
export function ProfileDialog({ ask, p, onClose }: { ask: ProfileAsk; p: ProfileActions; onClose: () => void }) {
  if (ask.kind === 'saveAs') return <NameDialog title="Salvează profilul" names={(p.list ?? []).map((x) => x.name)} onSave={(name, replace) => p.saveAs(name, replace)} onClose={onClose} />;
  if (ask.kind === 'rename')
    return (
      <NameDialog
        title="Redenumește profilul"
        initial={ask.profile.name}
        names={(p.list ?? []).filter((x) => x.id !== ask.profile.id).map((x) => x.name)}
        rename
        onSave={(name) => p.rename(ask.profile.id, name)}
        onClose={onClose}
      />
    );
  if (ask.kind === 'delete') return <Confirm title="Șterge profilul" text={`Ștergi profilul „${ask.profile.name}”?`} yes="Șterge" danger onYes={() => p.remove(ask.profile.id)} onClose={onClose} />;
  const text = ask.revert
    ? `Revii la profilul „${ask.profile.name}” așa cum e salvat? Schimbările de acum se pierd.`
    : `Schimbările din profilul „${p.current?.name ?? ''}” nu sunt salvate. Încarci „${ask.profile.name}” fără ele?`;
  return (
    <Confirm
      title={ask.revert ? 'Revino la profil' : 'Încarcă profilul'}
      text={text}
      yes={ask.revert ? 'Revino' : 'Încarcă'}
      onYes={async () => {
        p.load(ask.profile);
      }}
      onClose={onClose}
    />
  );
}

/** A profile's name: „Salvează ca…” asks before replacing one of the same name; „Redenumește” never replaces another. */
function NameDialog({
  title,
  initial = '',
  names,
  rename = false,
  onSave,
  onClose,
}: {
  title: string;
  initial?: string;
  names: readonly string[];
  rename?: boolean;
  onSave: (name: string, replace: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const [raw, setRaw] = useState(initial);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const name = profileName(raw);
  const existing = names.find((n) => sameProfileName(n, name)) ?? null;
  useEffect(() => setError(null), [raw]);
  const save = async (asked: boolean) => {
    if (!name) return;
    if (existing && rename) {
      setError(profileTaken(existing));
      return;
    }
    if (existing && !asked) {
      setReplacing(existing);
      return;
    }
    if (!existing && !rename && names.length >= PROFILE_MAX) {
      setError(PROFILES_FULL);
      return;
    }
    setSaving(true);
    try {
      await onSave(name, asked);
      onClose();
    } catch (err) {
      setReplacing(null);
      setError(errorMessage(err));
      setSaving(false);
    }
  };
  return (
    <Modal title={title} width={420} onClose={onClose} locked={saving}>
      {replacing ? (
        <div className="flex flex-col gap-3.5 text-[13px]">
          <p>Există deja profilul „{replacing}”. Îl înlocuiești?</p>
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
            e.preventDefault();
            e.stopPropagation();
            void save(false);
          }}
        >
          <label htmlFor={id} className="flex flex-col gap-1.5">
            <span className="text-muted">Nume</span>
            <input id={id} value={raw} maxLength={PROFILE_NAME_MAX} autoComplete="off" spellCheck={false} onChange={(e) => setRaw(e.target.value)} className="w-full" />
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

function Confirm({ title, text, yes, danger = false, onYes, onClose }: { title: string; text: string; yes: string; danger?: boolean; onYes: () => Promise<void>; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} width={420} onClose={onClose} locked={busy}>
      <div className="flex flex-col gap-3.5 text-[13px]">
        <p>{text}</p>
        {error && <p className="text-bear">{error}</p>}
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button
            type="button"
            className={clsx('btn', danger ? 'btn-danger' : 'btn-primary')}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              onYes()
                .then(onClose)
                .catch((err: unknown) => {
                  setError(errorMessage(err));
                  setBusy(false);
                });
            }}
          >
            {yes}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Renunță
          </button>
        </div>
      </div>
    </Modal>
  );
}
