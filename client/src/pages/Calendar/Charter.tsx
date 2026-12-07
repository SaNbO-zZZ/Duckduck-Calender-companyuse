import { displayText } from '../../lib/display-text';
import { normalizeCharterMarkdown } from '../../../../shared/charter-markdown';
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import Markdown from 'react-markdown';
import gfm from 'remark-gfm';
import axios from 'axios';
import { ArrowLeft, BookOpen, Check, Pin, RefreshCw, Search } from 'lucide-react';
import { burst, explain, useResource, useUser } from '../../lib/client';
import { Particles } from './scene/Particles';

type Chapter = {
  slug: string;
  title: string;
  category: string;
  markdown_content: string;
  summary: string;
  version: string;
  duck_sticker_id: string;
  is_pinned: boolean;
};
type Handbook = { docs: Chapter[]; version: string; read: number; total: number; acknowledged: boolean };
type Timing = { id: string; seq: number[]; dur: number[] };
let timing: Promise<Timing[]> | undefined;

export function OriginalDuckSprite({ id, size = 64 }: { id: string; size?: number }) {
  const [frame, setFrame] = useState(0),
    ref = useRef<HTMLSpanElement>(null),
    reduce = useReducedMotion();
  useEffect(() => {
    setFrame(0);
    if (reduce) return;
    let active = true,
      timer: number,
      observer: IntersectionObserver;
    timing ??= axios
      .get<Timing[]>('/assets/duck-original-24/design-manifest.json')
      .then((r) => r.data)
      .catch((e) => {
        timing = undefined;
        throw e;
      });
    timing
      .then((rows) => {
        const spec = rows.find((r) => r.id === id);
        if (!active || !spec || !ref.current) return;
        const play = (i: number) => {
          if (!active) return;
          setFrame(spec.seq[i]);
          if (i + 1 < spec.seq.length) timer = window.setTimeout(() => play(i + 1), spec.dur[i]);
        };
        observer = new IntersectionObserver((entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            observer.disconnect();
            play(0);
          }
        });
        observer.observe(ref.current);
      })
      .catch(() => {});
    return () => {
      active = false;
      clearTimeout(timer);
      observer?.disconnect();
    };
  }, [id, reduce]);
  return (
    <span
      ref={ref}
      role="img"
      aria-label="原创动态鸭"
      className="original-duck"
      style={
        {
          '--duck-size': size + 'px',
          backgroundImage: 'url(/assets/duck-original-24/' + id + '/sheet-transparent.png)',
          backgroundPosition: (frame % 2) * 100 + '% ' + Math.floor(frame / 2) * 100 + '%',
        } as React.CSSProperties
      }
    />
  );
}

// Walk Markdown AST text/html nodes to clean external text and convert safe <br> markers to line breaks.
function cleanHandbookText() {
  type Node = { type: string; value?: string; children?: Node[]; alt?: string };
  function clean(node: Node) {
    if (node.alt) node.alt = displayText(node.alt);
    if (!node.children) return;
    const next: Node[] = [];
    for (const child of node.children) {
      if (child.type === 'html' && child.value && /^<br\s*\/?>$/i.test(child.value.trim())) {
        next.push({ type: 'break' });
        continue;
      }
      if (child.type === 'text' && child.value) {
        const parts = child.value.split(/<br\s*\/?>/i);
        if (parts.length > 1) {
          parts.forEach((part, idx) => {
            if (part) next.push({ type: 'text', value: displayText(part) });
            if (idx < parts.length - 1) next.push({ type: 'break' });
          });
          continue;
        }
        child.value = displayText(child.value);
      }
      clean(child);
      next.push(child);
    }
    node.children = next;
  }
  return clean;
}

export default function Charter() {
  const user = useUser(),
    [rev, refresh] = useState(0),
    { data, error } = useResource<Handbook>('/api/charter', rev);
  const [search, setSearch] = useState(''),
    [category, setCategory] = useState('全部'),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [justRead, setRead] = useState(''),
    reduce = useReducedMotion();

  const docs = (data?.docs || []).map((c, idx) => {
    const title = displayText(c.title);
    const rawCategory = displayText(c.category);
    const resolvedCategory = rawCategory === '章节' ? title : rawCategory;
    const chapterIndex = String(idx + 1).padStart(2, '0');
    const eyebrow =
      rawCategory === '章节' || rawCategory === title ? '第 ' + chapterIndex + ' 章' : rawCategory;
    const body = normalizeCharterMarkdown(c.markdown_content, title);
    return {
      ...c,
      title,
      category: resolvedCategory,
      eyebrow,
      chapterIndex,
      body,
    };
  });

  const queryText = search.trim().toLowerCase();
  const matches = docs.filter(
    (c) =>
      (category === '全部' || c.category === category) &&
      (c.title + '\n' + c.body).toLowerCase().includes(queryText),
  );

  async function action(name: string, body: object = {}) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await axios.post('/api/charter?action=' + name, body);
      if (name === 'ack') {
        setRead(data.version);
        burst();
      } else setMessage(name === 'sync' ? '已与飞书原文同步。' : '章节设置已保存。');
      refresh((r) => r + 1);
    } catch (e) {
      setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  }

  const ack = !!data?.version && (data.acknowledged || justRead === data.version);
  const progressPct = data?.total ? Math.min(100, Math.round(((data.read || 0) / data.total) * 100)) : 0;

  return (
    <main className="handbook">
      <Particles night={false} />
      <div className="book-shell">
        <header className="book-nav">
          <Link to="/">
            <ArrowLeft size={16} />
            返回日历
          </Link>
          {user.role === 'admin' && (
            <button type="button" disabled={busy} onClick={() => action('sync')}>
              <RefreshCw size={15} />
              从飞书文档同步
            </button>
          )}
        </header>
        <section className="book-cover">
          <div className="book-cover-copy">
            <span className="section-label">
              <BookOpen size={16} />
              团队手册
            </span>
            <h1>鸭鸭公约</h1>
            <p>{data?.version ? '飞书修订 ' + Number(data.version.slice(1)) : '公约同步中'}</p>
          </div>
          <OriginalDuckSprite id="01" size={108} />
          <div className="read-progress">
            <span>全员阅读进度</span>
            <strong>
              {data?.read ?? 0} / {data?.total ?? 0}
            </strong>
            <div
              className="read-progress-track"
              role="progressbar"
              aria-label="全员阅读进度"
              aria-valuenow={data?.read ?? 0}
              aria-valuemin={0}
              aria-valuemax={data?.total || 1}
            >
              <span className="read-progress-fill" style={{ width: progressPct + '%' }} />
            </div>
          </div>
        </section>
        {message && (
          <p className="book-feedback" role="status">
            {message}
          </p>
        )}
        {error && (
          <p className="book-feedback book-feedback-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => refresh((r) => r + 1)}>
              重试
            </button>
          </p>
        )}
        <div className="book-layout">
          <aside className="card book-toc" aria-label="章节目录">
            <h2>章节目录</h2>
            <nav className="book-toc-list">
              {matches.map((c) => (
                <a key={c.slug} href={'#' + c.slug}>
                  <span className="toc-index">{c.chapterIndex}</span>
                  <span>{c.title}</span>
                </a>
              ))}
            </nav>
          </aside>
          <section className="book-main">
            <label className="book-search">
              <Search size={17} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索公约条款"
                aria-label="搜索公约条款"
              />
            </label>
            <div className="filters" role="group" aria-label="章节筛选">
              {['全部', ...new Set(docs.map((c) => c.category))].map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={category === v}
                  onClick={() => setCategory(v)}
                >
                  {v}
                </button>
              ))}
            </div>
            {matches.map((c, i) => (
              <motion.article
                id={c.slug}
                key={c.slug}
                className="chapter card"
                initial={{ opacity: 1, y: reduce ? 0 : 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.24, delay: Math.min(i, 3) * 0.04 }}
              >
                <div className="chapter-heading">
                  <div className="chapter-heading-text">
                    <span className="chapter-eyebrow">{c.eyebrow}</span>
                    <h2>{c.title}</h2>
                  </div>
                  <OriginalDuckSprite id={c.duck_sticker_id || '01'} />
                </div>
                {c.is_pinned && (
                  <div className="highlight">
                    <Pin size={15} />
                    鸭鸭划重点
                  </div>
                )}
                <div className="chapter-body">
                  <Markdown
                    remarkPlugins={[gfm, cleanHandbookText]}
                    components={{
                      table: ({ children, ...props }) => (
                        <div className="chapter-table-wrap">
                          <table {...props}>{children}</table>
                        </div>
                      ),
                      a: ({ href, children, ...props }) => (
                        <a href={href} target="_blank" rel="noreferrer" {...props}>
                          {children}
                        </a>
                      ),
                    }}
                  >
                    {c.body}
                  </Markdown>
                </div>
                {user.role === 'admin' && (
                  <details>
                    <summary>章节设置</summary>
                    <div className="chapter-settings-row">
                      <label>
                        配图
                        <select
                          value={c.duck_sticker_id}
                          disabled={busy}
                          onChange={(e) =>
                            action('edit', {
                              slug: c.slug,
                              duck_sticker_id: e.target.value,
                              is_pinned: c.is_pinned,
                            })
                          }
                        >
                          {Array.from({ length: 24 }, (_, idx) => String(idx + 1).padStart(2, '0')).map(
                            (id) => (
                              <option key={id}>{id}</option>
                            ),
                          )}
                        </select>
                      </label>
                      <label className="chapter-pin-toggle">
                        <input
                          type="checkbox"
                          checked={c.is_pinned}
                          disabled={busy}
                          onChange={(e) =>
                            action('edit', {
                              slug: c.slug,
                              duck_sticker_id: c.duck_sticker_id,
                              is_pinned: e.target.checked,
                            })
                          }
                        />
                        <span>标为重点条款</span>
                      </label>
                    </div>
                  </details>
                )}
              </motion.article>
            ))}
            {data && !matches.length && (
              <p className="card book-empty">{docs.length ? '没有匹配条款。' : '暂无已同步的章节。'}</p>
            )}
            {data?.version && (
              <section className="card read-card">
                {ack ? (
                  <motion.strong
                    className="stamp"
                    initial={justRead === data.version && !reduce ? { scale: 2.2, rotate: -18 } : false}
                    animate={{ scale: 1, rotate: -6 }}
                    transition={{ type: 'spring', stiffness: 260, damping: 20 }}
                  >
                    鸭鸭已阅
                  </motion.strong>
                ) : (
                  <>
                    <p className="read-card-hint">阅读完以上全部章节后，点击确认完成本期已阅记录。</p>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => action('ack', { version: data.version })}
                    >
                      <Check size={18} />
                      我已认真读完并同意
                    </button>
                  </>
                )}
              </section>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
