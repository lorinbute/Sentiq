// "Cum s-a calculat?" (FD-INDEXWHY): today's index step by step, with the numbers of now: the news counted, how each
// weighs, the weighted mean, the pull towards neutral, the 0–100 scale; by category, by source, and item by item.
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import type { MarketPart, TodayExplain } from '../../shared/api-types.ts';
import { api } from '../api.ts';
import { confidenceLabel, fmtNum, fmtTime, indexLabel, indexTone } from '../format.ts';
import { useTz } from '../hooks.ts';
import { Modal } from './Modal.tsx';
import { ScoreWhy } from './ScoreWhy.tsx';
import { PremiumBadge } from './IndicatorPicker.tsx';
import { fmtPoints } from '../why-text.ts';
import { coinsMean, marketLine, marketMoves, marketRarity, marketShown, marketWhen, normalDay, partShown, sharePct, signedPct, underPeak, withinNormal } from '../market-text.ts';
import { ErrorNote, fmtScore, Loading } from './ui.tsx';

const CAT: Record<string, string> = { crypto: 'Crypto', stocks: 'Acțiuni', macro: 'Macro', geopolitics: 'Geopolitică' };
const FLAG: Record<string, string> = { sponsored: 'sponsorizat', speculative: 'speculativ', recap: 'rezumat' };
/** FIX-SENTWEIGHT: the themes that weigh more. */
const THEME: Record<string, string> = { energy: 'energie', ai: 'AI' };
const PAGE = 20;
const SCORE_TEXT = (s: number) => (s > 0.2 ? 'text-bull' : s < -0.2 ? 'text-bear' : 'text-muted');
/** The index's colours as on the card (neutral in the text colour). */
const TONE = { bull: 'text-bull', bear: 'text-bear', neutral: 'text-text' } as const;

/** A signed number in the page's style ("+0,231", "−0,05", "0"). */
const signed = (v: number, digits = 3) => {
  const s = fmtNum(Math.abs(v), digits, digits);
  return Number(Math.abs(v).toFixed(digits)) === 0 ? fmtNum(0, digits, digits) : `${v > 0 ? '+' : '−'}${s}`;
};
const pct = (v: number) => `${fmtNum(v * 100, 1)}%`;
// The index itself as on the card ("52.0"); every other number in the page's (Romanian) style.
const n2 = (v: number) => fmtNum(v, 2);

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[26px_minmax(0,1fr)] gap-x-2.5">
      <span className="num mt-px grid size-[22px] place-items-center rounded-full bg-panel-3 text-[12px] text-muted">{n}</span>
      <div className="flex min-w-0 flex-col gap-1">
        <h4 className="text-[13.5px] font-semibold">{title}</h4>
        <div className="text-[13px] text-muted">{children}</div>
      </div>
    </li>
  );
}

function Formula({ children }: { children: ReactNode }) {
  // Not `.num` (it never wraps): a formula longer than a phone is wide goes on to the next line.
  return <div className="w-fit max-w-full rounded-lg bg-panel-2 px-3 py-1.5 font-mono text-[12.5px] break-words text-text tabular-nums">{children}</div>;
}

/** FD-WHYPLAIN §2: the day in words, before the formulas. */
function Summary({ e }: { e: TodayExplain }) {
  const c = e.counts;
  const n = c.positive + c.neutral + c.negative;
  if (n === 0) {
    // FIX-MARKETFIRST: no news yet: the index is the markets' reactions (50 without them).
    const markets = [e.crypto, e.market].filter(marketShown);
    return (
      <section aria-labelledby="ix-short" className="flex flex-col gap-1.5">
        <h3 id="ix-short" className="panel-title">Pe scurt</h3>
        {markets.length ? (
          <ul className="flex list-disc flex-col gap-1 pl-5 text-[13.5px] text-muted">
            <li>Încă nicio știre azi: indicele ({e.total.index.toFixed(1)}) vine din reacția piețelor.</li>
            {markets.map((m) => (
              <li key={m.area}>{marketLine(m, e.tz, e.asOf)}</li>
            ))}
          </ul>
        ) : e.news?.prior !== null && e.news?.prior !== undefined ? (
          // FIX-CARRY: no news yet: the index where the day before left it.
          <p className="text-[13.5px] text-muted">Încă nicio știre azi: indicele ({e.total.index.toFixed(1)}) e cel de ieri, până la primele știri.</p>
        ) : (
          <p className="text-[13.5px] text-muted">Încă nu sunt știri analizate azi: indicele stă la 50.</p>
        )}
      </section>
    );
  }
  const heaviest = e.items[0];
  const mover = [...e.items].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))[0];
  const most = [...e.sources].sort((a, b) => b.count - a.count)[0];
  const mostCut = most ? most.weight < most.base * (1 - 1e-9) : false;
  const t = e.total;
  return (
    <section aria-labelledby="ix-short" className="flex flex-col gap-1.5">
      <h3 id="ix-short" className="panel-title">Pe scurt</h3>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-[13.5px] text-muted">
        <li>
          Azi intră în calcul <span className="text-text">{n}</span> {n === 1 ? 'știre' : 'știri'}: <span className="text-bull">{c.positive} pozitive</span>, {c.neutral} neutre ({pct(c.neutral / n)}),{' '}
          <span className="text-bear">{c.negative} negative</span>.
          {c.neutral / n >= 0.5 && ` Neutrele (scor între ${signed(-e.rules.labelT, 1)} și ${signed(e.rules.labelT, 1)}) trag media spre 0, deci indicele spre 50.`}
        </li>
        {heaviest && (
          <li>
            O știre obișnuită are {pct(1 / n)} din pondere; cea mai grea, {pct(heaviest.share)} („{heaviest.title}”).
          </li>
        )}
        {mover && (
          <li>
            Cea mai mare mișcare dată de o singură știre{e.rest.count > 0 ? ` (dintre cele ${e.items.length} mai grele)` : ''}: <span className="text-text">{fmtPoints(mover.effect)}</span> („{mover.title}”). Restul mută indicele cu și mai puțin.
          </li>
        )}
        {most && (
          <li>
            Cele mai multe știri vin de la {most.name}: {most.count}, cu {pct(t.weight > 0 ? most.weight / t.weight : 0)} din pondere{mostCut ? `, tăiată de plafonul de ${pct(e.params.sourceCap)}` : ''}.
          </li>
        )}
        {[e.crypto, e.market].filter(marketShown).map((m) =>
          withinNormal(m) ? (
            <li key={m.area}>
              {marketWhen(m, e.tz, e.asOf)}: {marketMoves(m)}, {marketRarity(m)}: reacția pieței nu contează.
            </li>
          ) : (
            <li key={m.area}>
              {marketWhen(m, e.tz, e.asOf)}: {marketMoves(m)}, {marketRarity(m)}. Reacția pieței intră la {m.area === 'crypto' ? 'Crypto' : 'Acțiuni'} cu {sharePct(m.share)} din scorul lor și{' '}
              {sharePct(m.dayShare)} din ziua întreagă.
            </li>
          ),
        )}
        <li>
          Media ponderată a scorurilor{e.market || e.crypto ? ', cu reacția piețelor,' : ''} iese {signed(t.raw)}, deci indicele {t.index.toFixed(1)}: {indexLabel(t.index).toLowerCase()}.
        </li>
      </ul>
    </section>
  );
}

/** FD-MARKETMOVE: the reaction of a part, if it has one. */
const marketOf = (e: TodayExplain, c: string): MarketPart | null => (c === 'stocks' ? e.market : c === 'crypto' ? e.crypto : null) ?? null;

/** FD-MARKETMOVE: one market's reaction, step by step (step 4). */
function MarketBlock({ m, e }: { m: MarketPart; e: TodayExplain }) {
  const p = e.params;
  const r = e.rules;
  const part = m.area === 'crypto' ? 'Crypto' : 'Acțiuni';
  const partNews = e.breakdown[m.area].weight - m.weight;
  return (
    <div className="mt-3 flex flex-col gap-1">
      <h5 className="text-[13px] font-semibold text-text">{part}</h5>
      {m.area === 'crypto' ? (
        <>
          {/* FIX-CRYPTOMOVE: the coins, their mean against a normal day of ±3%, what goes beyond it. */}
          <p>
            {marketWhen(m, e.tz, e.asOf)}, {m.from === 'lists' ? 'monedele din listele tale' : 'BTC și ETH'}:{' '}
            {m.indices.map((i) => `${i.name} ${signedPct(i.changePct)}${i.dayPct !== undefined && Math.abs(i.dayPct - i.changePct) > 0.005 ? ` (de la vârful ultimelor 7 zile; în 24 h ${signedPct(i.dayPct)})` : ''}`).join('; ')}. O zi obișnuită:{' '}
            {normalDay(m)}.
          </p>
          <Formula>
            m = media mișcărilor ÷ {normalDay(m).slice(1)} = {signedPct(coinsMean(m))} ÷ {normalDay(m).slice(1)} = {signed(m.move, 2)} zile obișnuite
          </Formula>
          <Formula>
            peste prag = |m| − {fmtNum(m.threshold, 0)}, cel puțin 0 = {signed(m.excess, 2)}
          </Formula>
          <Formula>
            scor = tanh({signed(m.excess, 2)} ÷ {fmtNum(r.market.scale, 0)}) = {signed(m.sentiment)} <span className="text-faint">(singură, reacția ar da {m.value.toFixed(1)})</span>
          </Formula>
          <Formula>
            cota = |{n2(m.excess)}| ÷ (|{n2(m.excess)}| + {fmtNum(r.market.strength, 1)}) × prospețime {n2(m.decay)} = {n2(m.strength)} × {n2(m.decay)} = {n2(m.share)}
          </Formula>
        </>
      ) : (
        <>
          <p>
            {marketWhen(m, e.tz, e.asOf)}:{' '}
            {m.indices
              .map((i) => `${i.name} ${signedPct(i.changePct)}${underPeak(i) ? ` (jumătate ziua, ${signedPct(i.dayPct ?? i.changePct)} de la închiderea anterioară, jumătate ${signedPct(i.peakPct ?? i.changePct)} de la vârful ultimelor 7 zile)` : ''} (o zi obișnuită: ±${fmtNum(i.typicalPct, 2, 2)}%)`)
              .join('; ')}
            .
          </p>
          <Formula>
            m = media({m.indices.map((i) => signed(i.z, 2)).join('; ')}) = {signed(m.move, 2)} zile obișnuite
          </Formula>
          <Formula>
            scor = tanh({signed(m.move, 2)} ÷ {fmtNum(r.market.scale, 0)}) = {signed(m.sentiment)} <span className="text-faint">(singură, reacția ar da {m.value.toFixed(1)})</span>
          </Formula>
          <Formula>
            cota = |m| ÷ (|m| + {fmtNum(r.market.strength, 1)}) × prospețime {n2(m.decay)} = {n2(m.strength)} × {n2(m.decay)} = {n2(m.share)}
          </Formula>
        </>
      )}
      <p>
        {m.area === 'crypto' ? 'Piața crypto nu se închide: prospețimea e 1.' : m.live ? 'Ședința e în curs: prospețimea e 1.' : 'Ședința s-a închis: reacția rămâne întreagă până la ședința următoare (prospețimea 1).'} Reacția intră ca o știre în plus la {part},
        cu ponderea care îi dă cota ei din scorul lor:
      </p>
      <Formula>
        pondere = {n2(m.share)} ÷ (1 − {n2(m.share)}) × {partNews < p.shrinkK ? `max(${n2(partNews)}, ${fmtNum(p.shrinkK, 2)})` : n2(partNews)} = {n2(m.weight)}
      </Formula>
      <p>
        {part}: {m.newsCount === 0 ? 'încă nicio știre azi, deci partea e reacția pieței' : `din știri singure ${m.news.toFixed(1)}, cu reacția pieței`} {e.breakdown[m.area].index.toFixed(1)}; în ziua
        întreagă, piața are {sharePct(m.dayShare)}.
      </p>
    </div>
  );
}

function Body({ e, tz }: { e: TodayExplain; tz: string }) {
  const [shown, setShown] = useState(PAGE);
  const p = e.params;
  const r = e.rules;
  const t = e.total;
  const scored = e.counts.positive + e.counts.neutral + e.counts.negative;
  const all = scored + e.counts.pending + e.counts.excluded;
  const capped = e.sources.filter((s) => s.weight < s.base * (1 - 1e-9));
  const list = e.items.slice(0, shown);
  // What the list does not show: past the page, and past the hundred the server sends.
  const hidden = e.items.slice(shown);
  const restCount = hidden.length + e.rest.count;
  const restShare = hidden.reduce((a, it) => a + it.share, 0) + e.rest.share;
  const restContribution = hidden.reduce((a, it) => a + it.contribution, 0) + e.rest.contribution;
  const conf = { low: 'mică', medium: 'medie', high: 'mare' }[t.confidence];
  // FD-MARKETMOVE: the news' own mean (step 3), then the markets' reactions (step 4) when there is one.
  const news = e.news ?? { raw: t.raw, weight: t.weight, shrunk: t.shrunk };
  // FIX-NEWSSHRINK: an older server's answer has no news' pull of its own (then the total was pulled).
  const newsShrunk = e.news?.shrunk ?? (news.weight > 0 ? (news.raw * news.weight) / (news.weight + p.shrinkK) : 0);
  const markets = [e.crypto, e.market].filter((x): x is MarketPart => Boolean(x));
  const n = markets.length ? 1 : 0;
  // FIX-CARRY: the news pulled towards the day before's (raw scale), or towards neutral without one.
  const prior = e.news?.prior ?? null;
  const paren = (v: number) => (v < 0 ? `(${signed(v)})` : signed(v));
  const newsPull =
    news.weight > 0
      ? prior !== null
        ? `(${signed(news.raw)} × ${n2(news.weight)} + ${paren(prior)} × ${fmtNum(p.shrinkK, 2)}) ÷ (${n2(news.weight)} + ${fmtNum(p.shrinkK, 2)}) = ${signed(newsShrunk)}`
        : `${signed(news.raw)} × ${n2(news.weight)} ÷ (${n2(news.weight)} + ${fmtNum(p.shrinkK, 2)}) = ${signed(newsShrunk)}`
      : prior !== null
        ? `nicio știre azi: ca ieri, ${signed(newsShrunk)}`
        : `nicio știre azi: ${signed(newsShrunk)}`;
  const priorValue = prior !== null ? 50 + 50 * Math.tanh(p.gamma * prior) : null;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-1">
        <span className={clsx('num-display text-[44px] leading-none font-semibold', TONE[indexTone(t.index)])}>{t.index.toFixed(1)}</span>
        <div className="flex flex-col pb-0.5">
          <span className="text-[17px] font-semibold">{indexLabel(t.index)}</span>
          <span className="text-[12.5px] text-faint">
            {confidenceLabel[t.confidence]}; azi, până la <span className="num">{fmtTime(e.asOf, tz)}</span>
          </span>
        </div>
      </div>

      <Summary e={e} />

      <section aria-labelledby="ix-steps" className="flex flex-col gap-3">
        <h3 id="ix-steps" className="panel-title">Pașii</h3>
        <ol className="flex flex-col gap-4">
          <Step n={1} title="Știrile zilei">
            {all === 0 ? (
              <p>Încă nu sunt știri azi (de la 00:00, în fusul tău).</p>
            ) : (
              <>
                <p>
                  {all} {all === 1 ? 'știre publicată' : 'știri publicate'} azi, de la 00:00 până acum (în fusul tău):
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  <li>
                    <span className="text-text">{scored}</span> intră în calcul: <span className="text-bull">{e.counts.positive} pozitive</span> (peste {signed(r.labelT, 1)}),{' '}
                    {e.counts.neutral} neutre, <span className="text-bear">{e.counts.negative} negative</span> (sub {signed(-r.labelT, 1)});
                  </li>
                  <li>{e.counts.excluded} nu țin de piețe (relevanță 0) și nu intră;</li>
                  <li>{e.counts.pending} nu au încă scor: intră când îl primesc.</li>
                </ul>
              </>
            )}
          </Step>
          <Step n={2} title="Ponderea fiecărei știri">
            <Formula>pondere = relevanță × importanță × greutatea sursei × factor × temă × prospețime × poveste × plafon</Formula>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
              <li>
                <span className="text-text">relevanța:</span> 1 la crypto; la acțiuni și macro 1 cu termeni de piață, altfel 0,8; la geopolitică 0,8 când e legată de piețe, de energie sau de AI,
                altfel 0;
              </li>
              <li>
                <span className="text-text">importanța</span> 1–3: a AI-ului, unde a dat una; altfel din cuvinte-cheie (3: Fed, dobânzi, inflație, război, tarife, hack, faliment…; 2: ETF, randamente, dolar,
                BTC / ETH…; 1,5: alte monede din top 10; 1: restul). Energia și AI-ul au cel puțin 2, iar 3 la o mișcare mare (sell-off, criză, CEO înlocuit, restricții la cipuri…);
              </li>
              <li>
                <span className="text-text">greutatea sursei:</span> din Setări → Admin → Surse;
              </li>
              <li>
                <span className="text-text">factorul:</span> sponsorizat {fmtNum(r.spec.sponsored, 1)}; speculativ sau rezumat {fmtNum(r.spec.speculative, 1)}; altfel 1;
              </li>
              <li>
                <span className="text-text">tema:</span> o știre despre energie (petrol, combustibili, gaz, electricitate, prețurile și producția energiei) sau despre AI cântărește × {fmtNum(r.theme, 1)}; altfel 1;
              </li>
              <li>
                <span className="text-text">prospețimea:</span> se înjumătățește la fiecare {fmtNum(p.halfLifeH, 1)} ore;
              </li>
              <li>
                <span className="text-text">povestea:</span> o știre preluată de n surse cântărește, toate la un loc, 1 + {fmtNum(p.clusterBoost, 2)} · log₂ n, împărțit între ele;
              </li>
              <li>
                <span className="text-text">plafonul sursei:</span> cu cel puțin 4 surse, niciuna nu trece de {pct(p.sourceCap)} din total.{' '}
                {!e.capActive
                  ? 'Azi nu se aplică (sub 4 surse).'
                  : capped.length === 0
                    ? `Azi nicio sursă nu a trecut de ${pct(p.sourceCap)}.`
                    : `Azi a tăiat: ${capped.map((s) => `${s.name} (pondere ${n2(s.base)} → ${n2(s.weight)})`).join(', ')}. Când una e tăiată, totalul scade, iar partea celorlalte crește.`}
              </li>
            </ul>
          </Step>
          <Step n={3} title="Media ponderată a scorurilor">
            <Formula>
              Σ(pondere × scor) ÷ Σ pondere = {signed(news.raw)} <span className="text-faint">(Σ pondere = {n2(news.weight)})</span>
            </Formula>
          </Step>
          {markets.length > 0 && (
            <Step n={4} title="Reacția piețelor">
              <p>
                <span className="text-text">De ce:</span> știrile despre acțiuni și crypto sunt mai ales despre companii și proiecte (rezultate, ratinguri, lansări), iar media lor stă aproape de
                neutru chiar și într-o zi de panică. Așa că în scor intră și ce face piața: cât s-a mișcat, față de o zi obișnuită a ei. Cu cât mișcarea e mai rară, cu atât cântărește mai mult: o zi
                liniștită aproape nu contează, o zi de panică trage scorul spre capăt.
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                <li>
                  <span className="text-text">Acțiuni:</span> S&amp;P 500 și Nasdaq 100, de la închiderea anterioară. Ședința stă în umbra zilelor dinainte: când vârful ultimelor 7 zile (maximele
                  ședințelor sau, la o deschidere în scădere, închiderea dinaintea lor) e peste închiderea anterioară, contează jumătate mișcarea zilei și jumătate mișcarea de la vârf. Așa, o revenire mică după o
                  scădere rămâne jos, iar una mare aduce scorul spre neutru. După închidere reacția rămâne întreagă până la ședința următoare: cât bursa e închisă, piața e unde s-a închis.
                </li>
                <li>
                  <span className="text-text">Crypto:</span> {e.crypto?.from === 'lists' ? 'monedele crypto din listele tale de urmărire, fiecare la fel' : 'BTC și ETH (monedele crypto din listele tale de urmărire, când ai altele)'}, în ultimele 24 de
                  ore (piața nu se închide): o mișcare contează cât timp e în aceste 24 de ore. Ziua stă în umbra zilelor dinainte: mișcarea unei monede se măsoară de la cel mai mare
                  dintre prețul ei de acum 24 de ore și vârful ei din ultimele 7 zile, așa că o revenire contează abia după ce recuperează scăderea (−50%, apoi +5%, rămâne −47,5%).
                </li>
                <li>
                  <span className="text-text">O zi obișnuită:</span> la acțiuni, mișcarea mediană a fiecărui indice din ultimele {r.market.sessions} de zile de tranzacționare; la crypto, ±
                  {fmtNum(r.market.cryptoNormalPct, 2)}% pentru orice monedă, iar până la ea mișcarea nu contează deloc (contează doar ce trece de ea).
                </li>
              </ul>
              {markets.map((m) => (
                <MarketBlock key={m.area} m={m} e={e} />
              ))}
              <p className="mt-2">Ziua întreagă le ia cu aceleași ponderi, alături de toate știrile:</p>
              <Formula>
                ({signed(news.raw)} × {n2(news.weight)}
                {markets.map((m) => ` + ${m.sentiment < 0 ? `(${signed(m.sentiment)})` : signed(m.sentiment)} × ${n2(m.weight)}`).join('')}) ÷ ({n2(news.weight)}
                {markets.map((m) => ` + ${n2(m.weight)}`).join('')}) = {signed(t.raw)} <span className="text-faint">(Σ pondere = {n2(t.weight)})</span>
              </Formula>
            </Step>
          )}
          <Step n={4 + n} title={priorValue !== null ? 'Spre ziua de ieri când sunt puține știri' : 'Spre neutru când sunt puține știri'}>
            {priorValue !== null && (
              // FIX-CARRY: the day starts where the day before left it.
              <p>
                Ziua pornește de unde a lăsat-o ieri: știrile de azi se trag spre ce spuneau știrile de ieri ({signed(prior as number)}, adică {priorValue.toFixed(1)}), cu atât mai puțin cu cât sunt mai
                multe. Fără nicio știre azi, rămâne cel de ieri.
              </p>
            )}
            {markets.length > 0 ? (
              <>
                {/* FIX-NEWSSHRINK: only the news are pulled by how few they are; a price is not. */}
                <p>Doar știrile se trag{priorValue !== null ? '' : ' spre neutru'}, după cât de puține sunt; reacția piețelor e un preț, nu se trage:</p>
                <Formula>știrile: {newsPull}</Formula>
                <Formula>
                  cu piețele: ({n2(news.weight)} × {newsShrunk < 0 ? `(${signed(newsShrunk)})` : signed(newsShrunk)}
                  {markets.map((m) => ` + ${n2(m.weight)} × ${m.sentiment < 0 ? `(${signed(m.sentiment)})` : signed(m.sentiment)}`).join('')}) ÷ ({n2(news.weight)}
                  {markets.map((m) => ` + ${n2(m.weight)}`).join('')}) = {signed(t.shrunk)}
                </Formula>
              </>
            ) : (
              <Formula>{newsPull}</Formula>
            )}
          </Step>
          <Step n={5 + n} title="Pe scala 0–100">
            <Formula>
              50 + 50 · tanh({fmtNum(p.gamma, 2)} × {signed(t.shrunk)}) = {t.index.toFixed(1)}
            </Formula>
          </Step>
          <Step n={6 + n} title="Încrederea">
            <p>
              Σ pondere {n2(t.weight)}: <span className="text-text">{conf}</span> (sub {fmtNum(r.confidence.medium, 0)} mică, sub {fmtNum(r.confidence.high, 0)} medie, altfel mare).
            </p>
          </Step>
        </ol>
      </section>

      <section aria-labelledby="ix-cats" className="flex flex-col gap-2">
        <h3 id="ix-cats" className="panel-title">Pe categorii</h3>
        <p className="text-[12.5px] text-faint">Fiecare categorie, la fel, doar din știrile ei (cu plafonul ei){markets.length ? '; la Acțiuni și la Crypto, și reacția pieței' : ''}.</p>
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(['stocks', 'crypto', 'macro', 'geopolitics'] as const).map((c) => {
            const b = e.breakdown[c];
            return (
              <li key={c} className="flex items-baseline justify-between gap-3 rounded-xl border border-line-soft bg-panel-2 px-3.5 py-2.5 text-[13px]">
                <span className="min-w-0">
                  <span className="font-semibold">{CAT[c]}</span>
                  <span className="text-faint">
                    {' '}
                    · {b.count} știri{b.count ? ` · Σ pondere ${n2(b.weight)} · media ${signed(b.raw)}` : ''}
                    {b.prior !== undefined ? (b.count || b.market ? ` · pornește de la ${b.prior.toFixed(1)} (ieri)` : ' · ca ieri') : ''}
                    {marketOf(e, c)
                      ? withinNormal(marketOf(e, c) as MarketPart)
                        ? ' · reacția pieței nu contează (o zi obișnuită)'
                        : ` · cu reacția pieței (${sharePct((marketOf(e, c) as MarketPart).share)})${b.count ? `; din știri singure ${(marketOf(e, c) as MarketPart).news.toFixed(1)}` : ''}`
                      : ''}
                  </span>
                </span>
                <span className={clsx('num shrink-0 font-semibold', partShown(b) ? TONE[indexTone(b.index)] : 'text-faint')}>{partShown(b) ? b.index.toFixed(1) : '—'}</span>
              </li>
            );
          })}
        </ul>
      </section>

      {e.sources.length > 0 && (
        <section aria-labelledby="ix-sources" className="flex flex-col gap-2">
          <h3 id="ix-sources" className="panel-title">Pe surse</h3>
          <p className="text-[12.5px] text-faint">Ponderea fiecărei surse (tăiată de plafon, unde e cazul) și partea ei din total.</p>
          <ul className="flex flex-col divide-y divide-line-soft text-[13px]">
            {e.sources.map((s) => {
              const after = t.weight > 0 ? s.weight / t.weight : 0;
              const cut = s.weight < s.base * (1 - 1e-9);
              return (
                <li key={s.id} className="flex items-baseline justify-between gap-3 py-1.5">
                  <span className="min-w-0 truncate">
                    {s.name}{' '}
                    <span className="text-faint">
                      · {s.count} știri · greutate {n2(s.sourceWeight)}
                    </span>
                  </span>
                  <span className="num shrink-0 text-muted">
                    {cut && <span className="text-faint line-through">{n2(s.base)}</span>} <span className={cut ? 'text-warn' : undefined}>{n2(s.weight)}</span> · {pct(after)}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section aria-labelledby="ix-items" className="flex flex-col gap-2">
        <h3 id="ix-items" className="panel-title">Știrile, de la cea care a cântărit cel mai mult</h3>
        {e.items.length === 0 ? (
          <p className="text-[13px] text-faint">Încă nu sunt știri analizate azi.</p>
        ) : (
          <>
            <p className="text-[12.5px] text-faint">Contribuția = pondere × scor ÷ Σ pondere; adunate, dau media de la pasul 3.</p>
            <ol className="flex flex-col divide-y divide-line-soft">
              {list.map((it) => {
                const terms = [
                  `relevanță ${n2(it.relevance)}`,
                  `importanță ${n2(it.impact)}${it.why ? (it.why.impactSource === 'ai' ? ' (AI)' : ' (cuvinte-cheie)') : ''}`,
                  `sursă ${n2(it.sourceWeight)}`,
                  ...(it.spec !== 1 ? [`factor ${n2(it.spec)} (${it.flags.map((f) => FLAG[f]).filter(Boolean).join(', ')})`] : []),
                  ...(it.theme !== 1 ? [`temă ${n2(it.theme)} (${it.flags.map((f) => THEME[f]).filter(Boolean).join(', ')})`] : []),
                  `prospețime ${n2(it.decay)}`,
                  ...(it.clusterN > 1 ? [`poveste ${n2(it.cluster)} (${it.clusterN} surse)`] : []),
                  ...(it.cap < 1 ? [`plafon ${n2(it.cap)}`] : []),
                ];
                return (
                  <li key={it.id} className="grid grid-cols-[46px_minmax(0,1fr)] gap-x-2.5 py-2.5 text-[13px] leading-snug">
                    <span className={clsx('num', SCORE_TEXT(it.sentiment))}>{fmtScore(it.sentiment)}</span>
                    <div className="flex min-w-0 flex-col gap-1">
                      {it.url ? (
                        <a href={it.url} target="_blank" rel="noopener noreferrer" className="line-clamp-2 text-text">
                          {it.title}
                        </a>
                      ) : (
                        <span className="line-clamp-2">{it.title}</span>
                      )}
                      <span className="text-[12px] text-faint">
                        {it.source} · {CAT[it.category] ?? it.category} · <span className="num">{fmtTime(it.publishedAt, tz)}</span>
                      </span>
                      <span className="font-mono text-[12px] break-words text-muted tabular-nums">
                        {terms.join(' × ')} = pondere <span className="text-text">{n2(it.weight)}</span>
                      </span>
                      <span className="text-[12px] text-muted">
                        {pct(it.share)} din total · contribuție <span className={clsx('num', SCORE_TEXT(it.sentiment))}>{signed(it.contribution)}</span> · fără ea:{' '}
                        <span className="num">{(Math.round(it.without * 10) / 10).toFixed(1)}</span> (<span className={clsx('num', it.effect > 0.005 ? 'text-bull' : it.effect < -0.005 ? 'text-bear' : undefined)}>{fmtPoints(it.effect)}</span>)
                      </span>
                      {it.why && <ScoreWhy why={it.why} />}
                    </div>
                  </li>
                );
              })}
            </ol>
            {shown < e.items.length && (
              <button type="button" className="btn self-start" onClick={() => setShown((s) => s + PAGE)}>
                Arată încă {Math.min(PAGE, e.items.length - shown)}
              </button>
            )}
            {restCount > 0 && (
              <p className="text-[13px] text-muted">
                {restCount === 1 ? 'Cealaltă știre' : `Celelalte ${restCount} știri`}: {pct(restShare)} din pondere, contribuție {signed(restContribution)} la medie.
              </p>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="ix-params" className="flex flex-col gap-2">
        <h3 id="ix-params" className="panel-title">Parametrii</h3>
        <ul className="grid grid-cols-1 gap-x-6 gap-y-0.5 text-[12.5px] text-muted sm:grid-cols-2">
          <li>prospețimea: jumătate la {fmtNum(p.halfLifeH, 1)} ore</li>
          <li>spre ziua de ieri (fără ea, spre neutru): + {fmtNum(p.shrinkK, 2)} la Σ pondere</li>
          <li>panta scalei: {fmtNum(p.gamma, 2)}</li>
          <li>plafonul sursei: {pct(p.sourceCap)}, de la 4 surse</li>
          <li>povestea: + {fmtNum(p.clusterBoost, 2)} · log₂ n</li>
          <li>
            pozitiv / negativ: peste {signed(r.labelT, 1)} / sub {signed(-r.labelT, 1)}
          </li>
          <li>
            încrederea: {fmtNum(r.confidence.medium, 0)} / {fmtNum(r.confidence.high, 0)}
          </li>
          <li>
            factori: sponsorizat {fmtNum(r.spec.sponsored, 1)}, speculativ / rezumat {fmtNum(r.spec.speculative, 1)}; tema energie / AI × {fmtNum(r.theme, 1)}
          </li>
          {r.market && (
            <li>
              reacția piețelor: acțiuni (S&amp;P 500 și Nasdaq 100) cu ziua obișnuită din {r.market.sessions} de zile, jumătate ziua și jumătate de la vârful ultimelor 7 zile când e mai sus; crypto (monedele din listele tale, altfel BTC și ETH) cu ziua obișnuită ±
              {fmtNum(r.market.cryptoNormalPct, 2)}%, fără efect până la ea, de la vârful ultimelor 7 zile când e mai sus; scor tanh(m ÷ {fmtNum(r.market.scale, 0)}); cota |m| ÷ (|m| + {fmtNum(r.market.strength, 1)})
            </li>
          )}
        </ul>
        <p className="text-[12.5px] text-faint">Din aplicație se schimbă greutatea surselor (Setări → Admin → Surse); restul, din cod.</p>
      </section>
    </div>
  );
}

export function IndexExplain({ onClose }: { onClose: () => void }) {
  const tz = useTz();
  // Fetched when opened (never in the background): the numbers of that moment; "Recalculează" takes new ones.
  const q = useQuery({ queryKey: ['sentiment', 'explain'], queryFn: () => api.get<TodayExplain>('/api/sentiment/today/explain'), staleTime: 0, gcTime: 0, refetchOnWindowFocus: false });
  return (
    <Modal
      // A premium feature (FD-WHYPLAIN §2): the same tag as Slingshot and LMA.
      title={
        <span className="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1">
          Cum s-a calculat sentimentul zilei <PremiumBadge />
        </span>
      }
      onClose={onClose}
      width={980}
      headerExtra={
        q.data ? (
          <button type="button" className="btn" onClick={() => q.refetch()} disabled={q.isFetching}>
            {q.isFetching ? 'Se calculează…' : 'Recalculează'}
          </button>
        ) : null
      }
    >
      {q.data ? (
        <>
          {/* A failed "Recalculează": the numbers shown stay those of before, and it says so. */}
          {q.isError && <p className="mb-4 text-[12.5px] text-bear">Recalcularea a eșuat; se arată calculul de dinainte.</p>}
          <Body e={q.data} tz={tz} />
        </>
      ) : q.isError ? (
        <ErrorNote error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <Loading />
      )}
    </Modal>
  );
}
