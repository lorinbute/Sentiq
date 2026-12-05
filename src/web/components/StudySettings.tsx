// The settings of one standard indicator (FD-INDICATORS §3): the "Intrări" tab with exactly TradingView's inputs (names,
// groups, defaults, limits, lists, tooltips; an input that depends on another greyed out while it does not apply) and the
// "Stil" tab with its lines and horizontal lines. "Salvează" applies and remembers; "Valorile implicite" fills the form.
// FD-INDTEMPLATES: „Șablon ˅” (the account's templates of the indicator) and „Aplică pe toate graficele”.
import { useEffect, useId, useState } from 'react';
import { clsx } from 'clsx';
import type { IndicatorResult, InputConfig, PlotConfig } from 'oakscriptjs';
import type { LineStyleId, Study } from '../../shared/studies.ts';
import { errorMessage } from '../api.ts';
import { SOURCES } from '../indicators/compute.ts';
import type { StudyModule } from '../indicators/catalog.ts';
import type { StudyRuntime } from '../indicators/runtime.ts';
import { hlineDefault, hlineShown, styleFills, styleHlines, stylePlots } from '../indicators/style.ts';
import { INPUT_COLORED, INPUT_LINES, lineInput } from '../indicators/color-links.ts';
import {
  activeIn,
  checkStudyDraft,
  describeStudy,
  groupsOf,
  lineBoxOf,
  plotBoxColor,
  plotShownInForm,
  setFill as fillSetter,
  setHline as hlineSetter,
  setInput as inputSetter,
  setPlot as plotSetter,
  setPlots,
  studyDefaults,
  studyDraftOf,
  studyHostForm,
  studyToSave,
  styleId,
  TF_OPTIONS,
  type StudyDraft,
} from '../indicators/study-form.ts';
import { ColorPicker } from './ColorPicker.tsx';
import { InfoTip } from './InfoTip.tsx';
import { useEmbedded } from '../embed.ts';
import { HostSetters, useHostForm, type HostForm } from '../host-form.ts';
import { templateDeleted, templateSaved, templateWaiting, type StudyTemplate } from '../../shared/indicator-templates.ts';
import { appliedNote, lookOf } from '../chart/apply-all.ts';
import { TemplateMenu } from './TemplateMenu.tsx';

export function StudySettings({
  name,
  mod,
  runtime,
  study,
  result,
  onSave,
  templates,
  onSaveTemplate,
  onDeleteTemplate,
  onApplyAll,
}: {
  name: string;
  mod: StudyModule;
  runtime: StudyRuntime;
  study: Study;
  /** Its current result: the fills it draws now are listed with the declared ones (FD-FILLS). */
  result: IndicatorResult | null;
  onSave: (next: Study) => Promise<unknown>;
  /** FD-INDTEMPLATES: the indicator's templates, as saved. */
  templates: readonly StudyTemplate[];
  /** Saves a template (one of the same name replaced); rejects when the list is full or the server refuses. */
  onSaveTemplate: (t: StudyTemplate) => Promise<unknown>;
  onDeleteTemplate: (name: string) => Promise<unknown>;
  /** „Aplică pe toate graficele” (a chart of the Charts screen): resolves with the charts that have the indicator. */
  onApplyAll?: (next: Study) => Promise<number>;
}) {
  const formId = useId();
  // Sentiq.iOS FD-V3-S19: in the app the form is drawn natively from its description (below), the drawer hidden.
  const embedded = useEmbedded();
  const [tab, setTab] = useState<'inputs' | 'style'>('inputs');
  // FD-COLORUNIFY: in the linked form (a line's colour chosen before in Stil, where it is now its input's).
  const initial = () => studyDraftOf(mod, study);
  const [draft, setDraft] = useState<StudyDraft>(initial);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | { error: unknown }>('idle');
  // FD-INDTEMPLATES: what a template or „Aplică pe toate graficele” did, in place of „Setările au fost salvate.”.
  const [note, setNote] = useState<string | null>(null);
  // FD-INDTEMPLATES §3 (the user: „2. b”): a template's eye and pane height, waiting for „Salvează” (the form has no field
  // for them); null: the copy's own stay.
  const [pending, setPending] = useState<({ template: string } & Pick<Study, 'visible' | 'height'>) | null>(null);
  // A save elsewhere (another tab, the defaults of another instance) resets the form only when the saved values change.
  const savedKey = JSON.stringify([study.uid, study.inputs, study.plots, study.hlines, study.fills]);
  useEffect(() => {
    setDraft(initial());
    setPending(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  const setInput = (id: string, v: unknown) => setDraft(inputSetter(id, v));
  const setPlot = (...a: Parameters<typeof plotSetter>) => setDraft(plotSetter(...a));
  const setHline = (...a: Parameters<typeof hlineSetter>) => setDraft(hlineSetter(...a));
  const setFill = (...a: Parameters<typeof fillSetter>) => setDraft(fillSetter(...a));
  const active = activeIn(runtime.isInputActive, mod, draft);
  /**
   * FD-COLORUNIFY: a line's width and style in its box, written to every plot in `ids` (a colour input that colours
   * several lines sets them all; the box shows the first one's).
   */
  const lineBox = (def: PlotConfig, ids: readonly string[]) => {
    const lb = lineBoxOf(def, draft);
    return {
      ...(lb.lineWidth !== undefined ? { lineWidth: lb.lineWidth, onLineWidth: (w: number) => setDraft(setPlots(ids, { width: w })) } : {}),
      ...(lb.lineStyle !== undefined ? { lineStyle: lb.lineStyle, onLineStyle: (st: LineStyleId) => setDraft(setPlots(ids, { style: st })) } : {}),
    };
  };
  // FIX-INFOTIP: the Pine tooltip behind an (i), on hover and on a click or a tap.
  const tip = (t?: string) => (t ? <InfoTip text={t} /> : null);

  const field = (cfg: InputConfig, inRow: boolean) => {
    const id = `${formId}-${cfg.id}`;
    const v = draft.inputs[cfg.id];
    const off = !active(cfg);
    const label = cfg.title ?? cfg.id;
    if (cfg.type === 'bool') {
      return (
        <label key={cfg.id} htmlFor={id} className={clsx('flex min-w-0 items-center gap-2.5 text-[13px]', off && 'opacity-55')}>
          <input id={id} type="checkbox" checked={Boolean(v)} disabled={off} title={cfg.tooltip} onChange={(e) => setInput(cfg.id, e.target.checked)} />
          <span className="text-muted">{label}</span>
          {tip(cfg.tooltip)}
        </label>
      );
    }
    let control;
    const options = cfg.options?.length ? cfg.options.map((o) => ({ value: o, label: o })) : cfg.type === 'source' ? SOURCES.map((s) => ({ value: s, label: s })) : cfg.type === 'timeframe' ? TF_OPTIONS : null;
    if (cfg.type === 'color') {
      // FD-COLORUNIFY: the colour of whole lines (MA Ribbon) is the same box as theirs in Stil: width and style too.
      const ids = INPUT_LINES[study.id]?.[cfg.id] ?? [];
      const line = ids.length ? mod.plotConfig.find((p) => p.id === ids[0]) : undefined;
      const boxName = label.trim() || line?.title || cfg.inline || cfg.id;
      control = <ColorPicker label={line ? `${boxName}: linie` : boxName} value={String(v ?? '#000000')} onChange={(c) => setInput(cfg.id, c)} {...(line ? lineBox(line, ids) : {})} />;
    } else if (options)
      control = (
        <select id={id} value={String(v ?? '')} disabled={off} title={cfg.tooltip} onChange={(e) => setInput(cfg.id, e.target.value)} className="w-40">
          {/* A saved value no longer in the list stays visible until changed. */}
          {!options.some((o) => o.value === String(v ?? '')) && <option value={String(v ?? '')}>{String(v ?? '')}</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    else if (cfg.type === 'int' || cfg.type === 'float')
      control = (
        <input
          id={id}
          type="number"
          disabled={off}
          title={cfg.tooltip}
          step={cfg.type === 'int' ? 1 : (cfg.step ?? 'any')}
          min={cfg.min}
          max={cfg.max}
          value={typeof v === 'number' && Number.isFinite(v) ? v : ''}
          onChange={(e) => setInput(cfg.id, e.target.value === '' ? NaN : Number(e.target.value))}
          className="w-24 text-right disabled:opacity-60"
        />
      );
    else if (cfg.type === 'text_area')
      control = <textarea id={id} value={String(v ?? '')} disabled={off} maxLength={300} rows={3} onChange={(e) => setInput(cfg.id, e.target.value)} className="w-56" />;
    else if (cfg.type === 'time')
      control = (
        <input
          id={id}
          type="datetime-local"
          disabled={off}
          value={typeof v === 'number' && Number.isFinite(v) ? new Date(v).toISOString().slice(0, 16) : ''}
          onChange={(e) => setInput(cfg.id, e.target.value ? Date.parse(`${e.target.value}Z`) : NaN)}
        />
      );
    else control = <input id={id} value={String(v ?? '')} disabled={off} maxLength={300} title={cfg.tooltip} onChange={(e) => setInput(cfg.id, e.target.value)} className="w-40" spellCheck={false} />;
    return (
      <label key={cfg.id} htmlFor={id} className={clsx('flex items-center gap-3 text-[13px]', !inRow && 'justify-between', off && 'opacity-55')}>
        <span className="inline-flex items-center gap-1.5 text-muted">
          {label}
          {tip(cfg.tooltip)}
        </span>
        {control}
      </label>
    );
  };

  /** The draft checked (its problem shown, on its tab), as it would be saved; null when it cannot be. */
  const checked = (d: StudyDraft = draft): Study | null => {
    const problem = checkStudyDraft(mod, d, activeIn(runtime.isInputActive, mod, d));
    if (problem) {
      setInvalid(problem.invalid);
      setTab(problem.tab);
      return null;
    }
    setInvalid(null);
    const next = studyToSave(study, mod, d);
    if (!pending) return next;
    const { height: _height, ...rest } = next;
    return { ...rest, visible: pending.visible, ...(pending.height !== undefined ? { height: pending.height } : {}) };
  };
  /** Saves `next` with `send`; `done`: the note after (none: „Setările au fost salvate.”). */
  const run = async <T,>(send: () => Promise<T>, done?: (r: T) => string) => {
    setNote(null);
    setStatus('saving');
    try {
      const r = await send();
      setStatus('saved');
      setPending(null);
      if (done) setNote(done(r));
    } catch (error) {
      setStatus({ error });
    }
  };
  const save = async () => {
    const next = checked();
    if (next) await run(() => onSave(next));
  };
  // FD-INDTEMPLATES §3 (the user: „1. la salvează”): the template in the form, its eye and pane height waiting with it;
  // „Salvează” (or „Aplică pe toate graficele”) applies them, with the usual checks.
  const applyTemplate = (name: string) => {
    const t = templates.find((x) => x.name === name);
    if (!t) return;
    setDraft(studyDraftOf(mod, { ...study, inputs: t.inputs, plots: t.plots, hlines: t.hlines, fills: t.fills }));
    setPending({ template: t.name, visible: t.visible, ...(t.height !== undefined ? { height: t.height } : {}) });
    setInvalid(null);
    setStatus('idle');
    setNote(null);
  };
  // FD-INDTEMPLATES §5: on every copy of the indicator on every chart, this one included.
  const applyAll = () => {
    const next = checked();
    if (next && onApplyAll) void run(() => onApplyAll(next), appliedNote);
  };
  const defaults = () => {
    setInvalid(null);
    setDraft(studyDefaults(mod));
    setPending(null);
  };

  const plots = stylePlots(mod);
  const hlines = styleHlines(mod);
  const fills = styleFills(mod, result);

  // Sentiq.iOS FD-V3-S19: the same fields, values and setters as the drawer's, described for the app's native sheet (built
  // only in the app: in a browser the drawer is the form).
  const host = new HostSetters();
  const parts = embedded ? describeStudy({ mod, study, draft, result, active }) : null;
  if (parts) for (const [key, fn] of parts.setters) host.add(key, (v) => setDraft((d) => fn(d, v)));
  const hostForm: HostForm | null = parts
    ? studyHostForm({ uid: study.uid, name, mod, tab, parts, invalid, error: typeof status === 'object' ? errorMessage(status.error) : null, saving: status === 'saving', saved: status === 'saved' })
    : null;
  useHostForm(embedded, hostForm, host, {
    save: () => void save(),
    defaults,
    tab: setTab,
  });

  return (
    <form
      noValidate
      className="flex flex-1 flex-col overflow-y-auto overscroll-contain px-5 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      aria-label={`Setările ${name}`}
    >
      <div className="seg mb-4 self-start" role="tablist" aria-label="Setări">
        {(['inputs', 'style'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t === 'inputs' ? 'Intrări' : 'Stil'}
          </button>
        ))}
      </div>
      {tab === 'inputs' ? (
        mod.inputConfig.length === 0 ? (
          <p className="mb-4 text-[13px] text-faint">Indicatorul nu are intrări.</p>
        ) : (
          <>
            <p className="mb-4 text-[12.5px] text-faint">Aceleași nume, limite și valori implicite ca în TradingView.</p>
            {groupsOf(mod.inputConfig).map((g, gi) => (
              <fieldset key={`${g.title ?? ''}-${gi}`} className="mb-5">
                {g.title && <legend className="mb-2.5 text-[13.5px] font-semibold text-accent">{g.title}</legend>}
                <div className="flex flex-col gap-2.5">
                  {g.rows.map((row) =>
                    row.length > 1 ? (
                      <div key={row[0]?.id} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        {row.map((cfg) => field(cfg, true))}
                      </div>
                    ) : (
                      field(row[0] as InputConfig, false)
                    ),
                  )}
                </div>
              </fieldset>
            ))}
          </>
        )
      ) : (
        <div className="flex flex-col gap-2.5">
          {plots.length === 0 && hlines.length === 0 && fills.length === 0 && <p className="text-[13px] text-faint">Nimic de stilizat.</p>}
          {plots.map((def) => {
            const o = draft.plots[def.id] ?? {};
            const shown = plotShownInForm(def, o, draft.inputs);
            const palette = def.palette?.length ? def.palette : null;
            const title = def.title || def.id;
            // FD-COLORUNIFY: a line whose colour is an input (MA Ribbon) edits that input, as its box in Intrări does.
            const input = lineInput(study.id, def.id);
            const colored = INPUT_COLORED[study.id]?.[def.id];
            let boxes;
            if (input)
              boxes = <ColorPicker label={`${title}: linie`} value={String(draft.inputs[input] ?? def.color ?? '#2962FF')} onChange={(v) => setInput(input, v)} {...lineBox(def, [def.id])} />;
            else if (colored)
              // Coloured from the inputs by a calculation: the box shows those colours and says where they are chosen.
              boxes = (
                <ColorPicker
                  label={`${title}: culori`}
                  value={`linear-gradient(to right, ${colored.inputs.map((i) => String(draft.inputs[i] ?? '#787B86')).join(', ')})`}
                  colorNote={colored.note}
                  {...lineBox(def, [def.id])}
                />
              );
            else
              // FD-STYLEUNIFY: one box per colour, with the line's width (a line, a histogram…) and style (a line); a plot
              // of several colours has one box each, sharing the width and the style. A colour chosen before for the
              // plot's own colour shows in its palette box until that box is used (FD-COLORUNIFY B).
              boxes = (palette ?? [null]).map((c) => (
                <ColorPicker
                  key={c ?? 'color'}
                  label={c ? `${title}: culoarea ${c}` : `${title}: culoare`}
                  value={plotBoxColor(def, o, c)}
                  onChange={(v) => setPlot(def.id, c ? { palette: { ...o.palette, [c]: v } } : { color: v })}
                  {...lineBox(def, [def.id])}
                />
              ));
            return (
              <div key={def.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-[13px]">
                <label className="flex min-w-0 items-center gap-2.5">
                  <input type="checkbox" checked={shown} onChange={(e) => setPlot(def.id, { visible: e.target.checked })} />
                  <span className="text-muted">{title}</span>
                </label>
                <span className="flex flex-wrap items-center gap-2">{boxes}</span>
              </div>
            );
          })}
          {hlines.map((h) => {
            const o = draft.hlines[h.id] ?? {};
            return (
              <div key={h.id} className="flex flex-col gap-2 text-[13px]">
                {/* The name and its level on one line (FD-HLINELEVELS), the look of the line below: the drawer is narrow. */}
                <div className="flex items-center justify-between gap-3">
                  <label className="flex min-w-0 items-center gap-2.5">
                    <input type="checkbox" checked={hlineShown(h, o)} onChange={(e) => setHline(h.id, { visible: e.target.checked })} />
                    <span className="text-muted">{h.title || h.id}</span>
                  </label>
                  <label className="flex shrink-0 items-center gap-2">
                    <span className="text-faint">nivel</span>
                    <input
                      type="number"
                      step="any"
                      aria-label={`${h.title ?? h.id}: nivel`}
                      value={o.price === undefined ? h.price : Number.isFinite(o.price) ? o.price : ''}
                      onChange={(e) => setHline(h.id, { price: e.target.value === '' ? NaN : Number(e.target.value) })}
                      className="num w-[96px] text-right"
                    />
                  </label>
                </div>
                <span className="flex flex-wrap items-center gap-2">
                  <ColorPicker
                    label={`${h.title ?? h.id}: culoare`}
                    value={o.color ?? hlineDefault(mod, h, result)}
                    onChange={(v) => setHline(h.id, { color: v })}
                    lineWidth={o.width ?? h.linewidth ?? 1}
                    onLineWidth={(w) => setHline(h.id, { width: w })}
                    lineStyle={o.style ?? styleId(h.linestyle)}
                    onLineStyle={(st) => setHline(h.id, { style: st })}
                  />
                </span>
              </div>
            );
          })}
          {fills.length > 0 && (
            // FD-FILLS: each fill shown or hidden; a single-coloured one also gets its colour, with its opacity.
            <fieldset className="mt-2 flex flex-col gap-2.5">
              <legend className="mb-2 text-[13px] font-semibold text-accent">Umpleri</legend>
              {fills.map((f) => {
                const o = draft.fills[f.key] ?? {};
                return (
                  <div key={f.key} className="flex items-center justify-between gap-3 text-[13px]">
                    <label className="flex min-w-0 items-center gap-2.5">
                      <input type="checkbox" className="shrink-0" checked={o.visible ?? true} onChange={(e) => setFill(f.key, { visible: e.target.checked })} />
                      <span className="truncate text-muted" title={f.title}>
                        {f.title}
                      </span>
                    </label>
                    {f.color !== null && <ColorPicker label={`${f.title}: culoare`} value={o.color ?? f.color} onChange={(v) => setFill(f.key, { color: v })} />}
                  </div>
                );
              })}
            </fieldset>
          )}
        </div>
      )}
      {invalid && <div className="mt-3 text-[13px] text-bear">{invalid}</div>}
      {typeof status === 'object' && <div className="mt-3 text-[13px] text-bear">{errorMessage(status.error)}</div>}
      <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex flex-col gap-2 border-t border-line bg-panel px-5 py-4">
        {/* FD-INDTEMPLATES: a template waiting for „Salvează”, said right above it in a quiet tone (not a success yet). */}
        {pending && status !== 'saving' && !invalid && status !== 'saved' && <p className="text-[13px] text-muted">{templateWaiting(pending.template)}</p>}
        {/* „Aplicat pe N grafice.”, a template saved or deleted, „Setările au fost salvate.”: in view on a long form too. */}
        {status !== 'saving' && !invalid && (note || status === 'saved') && <p className="text-[13px] text-bull">{note ?? 'Setările au fost salvate.'}</p>}
        {/* FD-INDTEMPLATES: the templates and „Aplică pe toate graficele” above the save. */}
        <div className="flex flex-wrap items-center gap-2">
          <TemplateMenu
            names={templates.map((t) => t.name)}
            busy={status === 'saving'}
            onApply={applyTemplate}
            beforeSave={() => checked() !== null}
            onSave={async (templateName) => {
              const next = checked();
              if (!next) throw new Error('Valorile din formular nu sunt valide.');
              await onSaveTemplate({ name: templateName, ...lookOf(next) });
              setStatus('idle');
              setNote(templateSaved(templateName));
            }}
            onDelete={async (templateName) => {
              await onDeleteTemplate(templateName);
              setStatus('idle');
              setNote(templateDeleted(templateName));
            }}
          />
          {onApplyAll && (
            <button type="button" className="btn" disabled={status === 'saving'} onClick={applyAll}>
              Aplică pe toate graficele
            </button>
          )}
        </div>
        <div className="flex gap-2">
          <button className="btn btn-primary" disabled={status === 'saving'}>
            Salvează
          </button>
          <button type="button" className="btn" onClick={defaults}>
            Valorile implicite
          </button>
        </div>
      </div>
    </form>
  );
}
