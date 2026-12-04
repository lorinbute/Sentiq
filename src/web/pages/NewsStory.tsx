// FD-NEWSMAG §5: a story opened in Sentiq (/news/<id>): its category and source, the title, the feed's introduction, the
// metadata line, the large picture, the article's whole text as far as its site gives it (read when it opens), the
// note on whose text it is and „Deschide la sursă”. Wide screens: Sentiment and the other sources in a right column.
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { ArrowLeft, ArrowUpRight, RotateCw, Sparkles } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import type { ArticleDto, NewsItemDto, NewsPage } from '../../shared/api-types.ts';
import { api, ApiError } from '../api.ts';
import { fmtLongDateTime, fmtTime } from '../format.ts';
import { useSettings, useStockSet, useTz } from '../hooks.ts';
import { TopicIcon } from '../components/icons.tsx';
import { CAT_LABEL, NewsMeta, Picture } from '../components/news/NewsTiles.tsx';
import { ScoreWhy } from '../components/ScoreWhy.tsx';
import { ErrorNote, fmtScore, Loading } from '../components/ui.tsx';

/** The site a link is on ("cnbc.com"). */
const siteOf = (url: string | null): string | null => {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};
const isAiEngine = (engine: string) => /^(claude|openai|gemini):/.test(engine);

/** The story as a list already loaded holds it (opened from the list: shown at once). */
function cachedStory(qc: ReturnType<typeof useQueryClient>, id: string): NewsItemDto | undefined {
  for (const [, data] of qc.getQueriesData<InfiniteData<NewsPage> | NewsPage>({ queryKey: ['news'] })) {
    if (!data) continue;
    const pages = 'pages' in data ? data.pages : [data];
    for (const p of pages) for (const it of p.items) if (it.id === id) return it;
  }
  return undefined;
}

/** FD-NEWSMAG §5: the score large, its bar on the −1 … +1 scale, its word. */
function BigScore({ score }: { score: number | null }) {
  if (score === null) return <div className="mt-2.5 text-[20px] font-medium text-muted">în analiză</div>;
  const tone = score > 0.2 ? 'bull' : score < -0.2 ? 'bear' : 'neutral';
  const len = Math.min(50, Math.abs(score) * 50);
  return (
    <>
      <div className="mt-2.5 flex items-end justify-between gap-3">
        <b className={clsx('text-[52px] leading-none font-bold tracking-[-0.02em] tabular-nums max-sm:text-[44px]', tone === 'bull' ? 'text-bull' : tone === 'bear' ? 'text-bear' : 'text-muted')}>{fmtScore(score)}</b>
        <span className={clsx('pb-1.5 text-[14px] font-semibold', tone === 'bull' ? 'text-bull' : tone === 'bear' ? 'text-bear' : 'text-muted')}>{tone === 'bull' ? 'Pozitiv' : tone === 'bear' ? 'Negativ' : 'Neutru'}</span>
      </div>
      <div className="relative mt-3.5 h-1.5 rounded-[3px] bg-[rgb(141_150_168/0.25)] after:absolute after:top-[-3px] after:left-1/2 after:h-3 after:w-px after:bg-line-strong" aria-hidden>
        <i className={clsx('absolute top-0 h-1.5 rounded-[3px]', tone === 'bull' ? 'bg-bull' : tone === 'bear' ? 'bg-bear' : 'bg-muted')} style={{ left: `${score >= 0 ? 50 : 50 - len}%`, width: `max(2px, ${len}%)` }} />
      </div>
      <div className="mt-[7px] flex justify-between text-[11.5px] text-faint">
        <span>−1 negativ</span>
        <span>0</span>
        <span>pozitiv +1</span>
      </div>
    </>
  );
}

/** The Sentiment box: the score, why (open on a wide screen, behind „De ce acest scor?” on a narrow one), „Analizează”. */
function SentimentBox({ item, inline, onAnalyzed }: { item: NewsItemDto; inline: boolean; onAnalyzed: (r: AnalyzeResult) => void }) {
  const settings = useSettings();
  const s = settings.data;
  // FD-AIONE: a story the user's own AI has not scored yet, while their AI scores the news.
  const canAnalyze = !!s && s.ai.scoring && !!s.aiKeys?.[s.ai.provider]?.set && !(item.sentiment && isAiEngine(item.sentiment.engine));
  const analyze = useMutation({ mutationFn: () => api.post<AnalyzeResult>(`/api/news/${encodeURIComponent(item.id)}/analyze`, {}), onSuccess: onAnalyzed });
  const why = item.sentiment
    ? { engine: item.sentiment.engine, meta: item.sentiment.meta, relevance: item.relevance, impact: item.impact, impactSource: item.impactSource, ruleImpact: item.ruleImpact, reason: item.sentiment.reason }
    : null;
  return (
    <div className="panel rounded-[16px] px-5 py-[18px]">
      <h2 className="text-[12px] font-semibold tracking-[0.1em] text-faint uppercase">Sentiment</h2>
      <BigScore score={item.sentiment ? item.sentiment.score : null} />
      {why && <div className={clsx(inline && 'mt-4 border-t border-line pt-3.5', !inline && 'mt-3')}>{inline ? <ScoreWhy why={why} inline /> : <ScoreWhy why={why} />}</div>}
      {canAnalyze && (
        <div className="mt-4">
          <button type="button" className="btn w-full" disabled={analyze.isPending} onClick={() => analyze.mutate()}>
            <Sparkles size={15} aria-hidden className={analyze.isPending ? 'animate-pulse' : undefined} />
            {analyze.isPending ? 'Se analizează…' : 'Analizează'}
          </button>
          {analyze.error && <p className="mt-2 text-[12.5px] text-bear">{analyze.error instanceof ApiError ? analyze.error.message : 'AI-ul nu a răspuns.'}</p>}
        </div>
      )}
    </div>
  );
}

interface AnalyzeResult {
  sentiment: NonNullable<NewsItemDto['sentiment']>;
  impact: number;
  impactSource: 'ai' | 'rules';
}

function RelatedBox({ item, tz }: { item: NewsItemDto; tz: string }) {
  if (item.related.length === 0) return null;
  const n = item.related.length;
  return (
    <div className="panel rounded-[16px] px-5 py-[18px]">
      <h2 className="text-[12px] font-semibold tracking-[0.1em] text-faint uppercase">Aceeași știre în {n === 1 ? 'altă sursă' : `alte ${n} surse`}</h2>
      <ul className="mt-3 flex flex-col gap-3.5">
        {item.related.map((r) => (
          <li key={r.id} className="flex flex-col gap-1">
            {r.url ? (
              <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-[15px] leading-[1.35] font-medium text-text hover:text-accent">
                {r.title}
              </a>
            ) : (
              <span className="text-[15px] leading-[1.35] font-medium">{r.title}</span>
            )}
            <span className="text-[12px] text-faint">
              {r.source} · <span className="tabular-nums">{fmtTime(r.publishedAt, tz)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The article's blocks; consecutive list items in one list. */
function ArticleText({ blocks }: { blocks: ArticleDto['blocks'] }) {
  const out: ReactNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.kind === 'li') {
      const items: string[] = [];
      while (i < blocks.length && blocks[i]!.kind === 'li') items.push(blocks[i++]!.text);
      i--;
      out.push(
        <ul key={i} className="ml-5 list-disc space-y-2 marker:text-faint">
          {items.map((t, k) => (
            <li key={k}>{t}</li>
          ))}
        </ul>,
      );
    } else if (b.kind === 'h') {
      out.push(
        <h2 key={i} className="pt-3 text-[21px] leading-[1.3] font-semibold tracking-[-0.01em] text-text max-sm:text-[19px]">
          {b.text}
        </h2>,
      );
    } else if (b.kind === 'quote') {
      out.push(
        <blockquote key={i} className="border-l-2 border-accent pl-4 text-text/80">
          {b.text}
        </blockquote>,
      );
    } else {
      out.push(<p key={i}>{b.text}</p>);
    }
  }
  return (
    <div className="mt-7 space-y-[18px] text-[18px] leading-[1.7] text-text/90 max-sm:text-[16.5px] max-sm:leading-[1.65] [&>p:first-child]:first-letter:float-left [&>p:first-child]:first-letter:pt-1.5 [&>p:first-child]:first-letter:pr-2.5 [&>p:first-child]:first-letter:text-[60px] [&>p:first-child]:first-letter:leading-[0.9] [&>p:first-child]:first-letter:font-semibold [&>p:first-child]:first-letter:text-accent">
      {out}
    </div>
  );
}

/** Lines standing in for the text while it is read: the page keeps its place. */
function TextSkeleton() {
  return (
    <div className="mt-7 space-y-3.5" aria-label="Se citește textul" role="status">
      {['100%', '96%', '99%', '88%', '0', '100%', '94%', '97%', '62%'].map((w, i) => (w === '0' ? <div key={i} className="h-3" /> : <div key={i} className="h-[14px] animate-pulse rounded bg-panel-3" style={{ width: w }} />))}
    </div>
  );
}

function SourceButton({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="btn shrink-0 max-sm:w-full">
      Deschide la sursă <ArrowUpRight size={15} aria-hidden />
    </a>
  );
}

export default function NewsStoryPage() {
  const { id = '' } = useParams();
  const tz = useTz();
  const stockSet = useStockSet();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const fromList = (location.state as { fromList?: boolean } | null)?.fromList === true;
  const [fresh, setFresh] = useState(0);

  // A story opens at its top, wherever the list was.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [id]);

  const story = useQuery({
    queryKey: ['news-item', id],
    queryFn: () => api.get<NewsItemDto>(`/api/news/${encodeURIComponent(id)}`),
    initialData: () => cachedStory(qc, id),
    staleTime: 60_000,
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 2,
  });
  const item = story.data;
  const article = useQuery({
    queryKey: ['news-article', id, fresh],
    queryFn: () => api.get<ArticleDto>(`/api/news/${encodeURIComponent(id)}/article${fresh ? '?fresh=1' : ''}`),
    enabled: !!item,
    staleTime: 30 * 60_000,
    retry: false,
  });

  const back = () => (fromList ? navigate(-1) : navigate('/news'));
  const backLink = (
    <button type="button" onClick={back} className="mb-5 inline-flex min-h-9 items-center gap-1.5 text-[13.5px] text-muted transition-colors hover:text-accent">
      <ArrowLeft size={15} aria-hidden />
      Știri
    </button>
  );

  if (!item) {
    if (story.isPending) return <Loading />;
    const gone = story.error instanceof ApiError && story.error.status === 404;
    return (
      <div className="mx-auto w-full max-w-[760px]">
        {backLink}
        {gone ? (
          <div className="panel rounded-[16px] p-6">
            <h1 className="text-[22px] font-semibold">Știrea nu mai există</h1>
            <p className="mt-2 text-[14px] text-muted">Sursa ei a fost oprită sau știrea a fost ștearsă.</p>
            <Link to="/news" className="btn mt-5">
              <ArrowLeft size={15} aria-hidden /> Știri
            </Link>
          </div>
        ) : (
          <ErrorNote error={story.error} onRetry={() => story.refetch()} />
        )}
      </div>
    );
  }

  const site = siteOf(item.url);
  const onAnalyzed = (r: AnalyzeResult) => {
    qc.setQueryData<NewsItemDto>(['news-item', id], (cur) => (cur ? { ...cur, sentiment: r.sentiment, impact: r.impact, impactSource: r.impactSource } : cur));
    void qc.invalidateQueries({ queryKey: ['news'] });
  };
  const a = article.data;
  const notFound = article.error instanceof ApiError && article.error.status === 404;
  const state: ArticleDto['state'] | 'loading' | 'error' = !item.url ? 'nolink' : a ? a.state : article.isError ? (notFound ? 'nolink' : 'error') : 'loading';
  const sourceName = item.source.name;

  const note =
    state === 'paywall'
      ? `${sourceName} nu oferă textul articolului fără abonament.`
      : state === 'blocked'
        ? `${sourceName} nu permite citirea automată a articolului.`
        : state === 'unreadable' || state === 'error'
          ? 'Textul articolului nu a putut fi citit.'
          : null;

  return (
    <div className="w-full min-w-0">
      {backLink}
      <div className="grid justify-center gap-14 lg:grid-cols-[minmax(0,760px)_340px]">
        <article className="min-w-0 max-w-[760px]">
          <div className="flex items-center gap-2.5 text-[12px] font-semibold tracking-[0.12em] text-accent uppercase">
            <TopicIcon title={item.title} summary={item.summary} category={item.category} coins={[]} size={15} tinted box={24} />
            {CAT_LABEL[item.category] ?? item.category} · {sourceName}
          </div>
          <h1 className="mt-4 text-[42px] leading-[1.08] font-semibold tracking-[-0.02em] text-pretty max-sm:text-[28px] max-sm:leading-[1.14]">{item.title}</h1>
          {/* FD-NEWSMAG §5: on a narrower screen the score box under the title, its details behind „De ce acest scor?”. */}
          <div className="mt-5 lg:hidden">
            <SentimentBox item={item} inline={false} onAnalyzed={onAnalyzed} />
          </div>
          {item.summary && <p className="mt-4 text-[20px] leading-[1.45] text-text/75 max-sm:text-[17.5px]">{item.summary}</p>}
          <NewsMeta item={item} tz={tz} stocks={stockSet} size={18} date={fmtLongDateTime(item.publishedAt, tz)} className="mt-5 text-[13.5px]">
            {site && item.url && (
              <a href={item.url} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex shrink-0 items-center gap-1 pl-3 text-link max-sm:hidden">
                {site} <ArrowUpRight size={13} aria-hidden />
              </a>
            )}
          </NewsMeta>
          {item.image && (
            <figure className="mt-[22px]">
              <Picture item={item} stocks={stockSet} cover="lg" className="aspect-video rounded-[16px]" />
              <figcaption className="mt-2.5 text-[12.5px] text-faint">Imagine: {sourceName}</figcaption>
            </figure>
          )}

          {state === 'loading' && <TextSkeleton />}
          {state === 'full' && a && <ArticleText blocks={a.blocks} />}
          {note && (
            <div className="panel mt-7 flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-[18px] py-4">
              <p className="min-w-0 flex-1 text-[14px] text-muted">{note}</p>
              <div className="flex gap-2 max-sm:w-full max-sm:flex-col">
                {(state === 'unreadable' || state === 'error') && (
                  <button type="button" className="btn max-sm:w-full" disabled={article.isFetching} onClick={() => setFresh((f) => f + 1)}>
                    <RotateCw size={14} aria-hidden className={article.isFetching ? 'animate-spin' : undefined} /> Reîncearcă
                  </button>
                )}
                {item.url && <SourceButton url={item.url} />}
              </div>
            </div>
          )}
          {state === 'full' && item.url && (
            <div className="mt-[30px] flex flex-wrap items-center justify-between gap-3 border-t border-line pt-[18px] text-[13px] text-faint">
              <span className="min-w-0 flex-1">
                Textul a fost citit de pe {a?.site ?? site} la deschidere. Drepturile aparțin {sourceName}.
              </span>
              <SourceButton url={item.url} />
            </div>
          )}
          {/* A phone: the other sources after the text. */}
          {item.related.length > 0 && (
            <div className="mt-8 lg:hidden">
              <RelatedBox item={item} tz={tz} />
            </div>
          )}
        </article>
        <aside className="flex flex-col gap-4 max-lg:hidden">
          <SentimentBox item={item} inline onAnalyzed={onAnalyzed} />
          <RelatedBox item={item} tz={tz} />
        </aside>
      </div>
    </div>
  );
}
