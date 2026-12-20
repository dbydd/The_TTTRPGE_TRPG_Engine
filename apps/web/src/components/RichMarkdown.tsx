import React, { useEffect, useId, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import DOMPurify from 'dompurify';
import { Check, Code2, Copy, Eye, ImageOff, Maximize2, X } from 'lucide-react';
import type { AssetItem } from '../types/trpg';
import {
  isSvgCodeBlock,
  preprocessRichMarkdown,
  resolveMarkdownImageUrl,
} from '../viewmodels/markdownUtils';

export interface RichMarkdownProps {
  content: string;
  variant?: 'stage' | 'table';
  stripLegacyProtocolTags?: boolean;
  assets?: AssetItem[];
  className?: string;
}

const MATH_FENCE_RE = /(^|\n)(```[\s\S]*?\n```|~~~[\s\S]*?\n~~~)(?=\n|$)/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const MATH_SYNTAX_RE = /\$\$|\$[^$\n]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/;

function hasMathExpression(text: string): boolean {
  if (!text || (!text.includes('$') && !text.includes('\\(') && !text.includes('\\['))) {
    return false;
  }
  const withoutCode = text.replace(MATH_FENCE_RE, '$1').replace(INLINE_CODE_RE, '');
  return MATH_SYNTAX_RE.test(withoutCode);
}

type PluginList = NonNullable<React.ComponentProps<typeof ReactMarkdown>['remarkPlugins']>;

interface MathPluginBundle {
  remarkMath: PluginList[number];
  rehypeKatex: NonNullable<React.ComponentProps<typeof ReactMarkdown>['rehypePlugins']>[number];
}

let cachedMathPlugins: MathPluginBundle | null = null;
let mathPluginsPromise: Promise<MathPluginBundle> | null = null;

function loadMathPlugins(): Promise<MathPluginBundle> {
  if (cachedMathPlugins) return Promise.resolve(cachedMathPlugins);
  if (!mathPluginsPromise) {
    mathPluginsPromise = Promise.all([
      import('remark-math'),
      import('rehype-katex'),
      // @ts-expect-error -- CSS side-effect dynamic import is handled by Vite CSS code splitting
      import('katex/dist/katex.min.css'),
    ]).then(([remarkMathMod, rehypeKatexMod]) => {
      const bundle: MathPluginBundle = {
        remarkMath: remarkMathMod.default,
        rehypeKatex: [rehypeKatexMod.default, { throwOnError: false, strict: false }],
      };
      cachedMathPlugins = bundle;
      return bundle;
    });
  }
  return mathPluginsPromise;
}

let mermaidInitialized = false;
async function renderMermaidSvg(id: string, code: string): Promise<string> {
  const mod = await import('mermaid');
  const mermaid = mod.default;
  if (!mermaidInitialized) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'dark',
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Noto Sans SC', sans-serif",
      themeVariables: {
        darkMode: true,
        background: '#0c1210',
        primaryColor: '#1a2723',
        primaryTextColor: '#edf3ef',
        primaryBorderColor: '#44b5ad',
        lineColor: '#7a948a',
        secondaryColor: '#16201c',
        tertiaryColor: '#1f2b27',
        noteBkgColor: '#1b241f',
        noteTextColor: '#e9c87a',
        noteBorderColor: '#dfa12b',
      },
    });
    mermaidInitialized = true;
  }
  const { svg } = await mermaid.render(id, code.trim());
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['foreignObject'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover'],
  });
}

function sanitizeSvgMarkup(rawSvg: string): string {
  return DOMPurify.sanitize(rawSvg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'onfocus'],
  });
}

const LightboxModal: React.FC<{
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ title, onClose, children }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="rich-md-lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="rich-md-lightbox-card" onClick={(e) => e.stopPropagation()}>
        <div className="rich-md-lightbox-head">
          <span>{title}</span>
          <button type="button" className="btn-text" onClick={onClose} aria-label="关闭大图预览">
            <X size={16} />
          </button>
        </div>
        <div className="rich-md-lightbox-body">{children}</div>
      </div>
    </div>
  );
};

const MermaidDiagramBlock: React.FC<{ code: string }> = ({ code }) => {
  const reactId = useId();
  const safeDomId = useMemo(
    () => `mmd-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`,
    [reactId]
  );
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    let active = true;
    setError('');
    renderMermaidSvg(safeDomId, code)
      .then((out) => {
        if (active) setSvg(out);
      })
      .catch((err) => {
        if (active) {
          setSvg('');
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [code, safeDomId]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="rich-md-embed">
      <div className="rich-md-embed-bar">
        <span className="rich-md-embed-tag">MERMAID 图表</span>
        <div className="rich-md-embed-actions">
          <button
            type="button"
            className="rich-md-tool-btn"
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? <Eye size={12} /> : <Code2 size={12} />}
            {showSource ? '预览' : '源码'}
          </button>
          {svg && !showSource && (
            <button type="button" className="rich-md-tool-btn" onClick={() => setZoomed(true)}>
              <Maximize2 size={12} />
              放大
            </button>
          )}
          <button type="button" className="rich-md-tool-btn" onClick={handleCopy}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>

      {showSource || error ? (
        <>
          {error && <div className="rich-md-embed-err">Mermaid 语法渲染失败：{error}</div>}
          <pre className="rich-md-pre">
            <code>{code}</code>
          </pre>
        </>
      ) : svg ? (
        <div
          className="rich-md-svg-canvas"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="rich-md-embed-loading">正在渲染 Mermaid 图表...</div>
      )}

      {zoomed && svg && (
        <LightboxModal title="Mermaid 图表预览" onClose={() => setZoomed(false)}>
          <div className="rich-md-svg-canvas is-zoomed" dangerouslySetInnerHTML={{ __html: svg }} />
        </LightboxModal>
      )}
    </div>
  );
};

const SvgPreviewBlock: React.FC<{ code: string }> = ({ code }) => {
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const cleanSvg = useMemo(() => sanitizeSvgMarkup(code), [code]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="rich-md-embed">
      <div className="rich-md-embed-bar">
        <span className="rich-md-embed-tag">SVG 矢量图</span>
        <div className="rich-md-embed-actions">
          <button
            type="button"
            className="rich-md-tool-btn"
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? <Eye size={12} /> : <Code2 size={12} />}
            {showSource ? '预览' : '源码'}
          </button>
          {!showSource && cleanSvg && (
            <button type="button" className="rich-md-tool-btn" onClick={() => setZoomed(true)}>
              <Maximize2 size={12} />
              放大
            </button>
          )}
          <button type="button" className="rich-md-tool-btn" onClick={handleCopy}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>

      {showSource || !cleanSvg ? (
        <pre className="rich-md-pre">
          <code>{code}</code>
        </pre>
      ) : (
        <div
          className="rich-md-svg-canvas"
          dangerouslySetInnerHTML={{ __html: cleanSvg }}
        />
      )}

      {zoomed && cleanSvg && (
        <LightboxModal title="SVG 矢量图预览" onClose={() => setZoomed(false)}>
          <div
            className="rich-md-svg-canvas is-zoomed"
            dangerouslySetInnerHTML={{ __html: cleanSvg }}
          />
        </LightboxModal>
      )}
    </div>
  );
};

const CodeSnippetBlock: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="rich-md-code-wrap">
      <div className="rich-md-embed-bar">
        <span className="rich-md-embed-tag">{language || 'code'}</span>
        <button type="button" className="rich-md-tool-btn" onClick={handleCopy}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="rich-md-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
};

const MarkdownImageFigure: React.FC<{
  src?: string;
  alt?: string;
  assets?: AssetItem[];
}> = ({ src, alt, assets }) => {
  const resolved = useMemo(() => resolveMarkdownImageUrl(src, assets), [src, assets]);
  const [failed, setFailed] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  if (!resolved || failed) {
    return (
      <span className="rich-md-img-broken" title={src || ''}>
        <ImageOff size={13} />
        <span>图片无法加载：{alt || src || '未知路径'}</span>
      </span>
    );
  }

  return (
    <>
      <span className="rich-md-img-wrap">
        <img
          className="rich-md-img"
          src={resolved}
          alt={alt || '图片'}
          loading="lazy"
          onClick={() => setZoomed(true)}
          onError={() => setFailed(true)}
        />
        {alt && alt !== resolved && <span className="rich-md-img-caption">{alt}</span>}
      </span>
      {zoomed && (
        <LightboxModal title={alt || '图片预览'} onClose={() => setZoomed(false)}>
          <img className="rich-md-img-zoomed" src={resolved} alt={alt || '图片'} />
        </LightboxModal>
      )}
    </>
  );
};

class MarkdownErrorBoundary extends React.Component<
  { fallbackText: string; children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { fallbackText: string; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: { fallbackText: string }) {
    if (prevProps.fallbackText !== this.props.fallbackText && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{this.props.fallbackText}</p>;
    }
    return this.props.children;
  }
}

const BASE_REMARK_PLUGINS: PluginList = [remarkGfm];
const EMPTY_REHYPE_PLUGINS: NonNullable<React.ComponentProps<typeof ReactMarkdown>['rehypePlugins']> = [];

export const RichMarkdown: React.FC<RichMarkdownProps> = React.memo(
  ({ content, variant = 'table', stripLegacyProtocolTags = false, assets, className = '' }) => {
    const processed = useMemo(
      () => preprocessRichMarkdown(content, { stripLegacyProtocolTags, assets }),
      [content, stripLegacyProtocolTags, assets]
    );

    const needsMath = useMemo(() => hasMathExpression(processed), [processed]);
    const [mathPlugins, setMathPlugins] = useState<MathPluginBundle | null>(() =>
      cachedMathPlugins
    );

    useEffect(() => {
      if (!needsMath || mathPlugins) return;
      let active = true;
      loadMathPlugins()
        .then((bundle) => {
          if (active) setMathPlugins(bundle);
        })
        .catch(() => {
          // Gracefully degrade to plain markdown without math if async chunk fails to load
        });
      return () => {
        active = false;
      };
    }, [needsMath, mathPlugins]);

    const remarkPlugins = useMemo<PluginList>(
      () => (needsMath && mathPlugins ? [remarkGfm, mathPlugins.remarkMath] : BASE_REMARK_PLUGINS),
      [needsMath, mathPlugins]
    );

    const rehypePlugins = useMemo<NonNullable<React.ComponentProps<typeof ReactMarkdown>['rehypePlugins']>>(
      () => (needsMath && mathPlugins ? [mathPlugins.rehypeKatex] : EMPTY_REHYPE_PLUGINS),
      [needsMath, mathPlugins]
    );

    return (
      <MarkdownErrorBoundary fallbackText={content}>
        <div className={`rich-md is-${variant} ${className}`.trim()}>
          <ReactMarkdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            components={{
              a: ({ href, children }) => (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rich-md-link"
                >
                  {children}
                </a>
              ),
              img: ({ src, alt }) => (
                <MarkdownImageFigure src={src} alt={alt} assets={assets} />
              ),
              pre: ({ children }) => <>{children}</>,
              code: ({ className: codeClass, children }) => {
                const rawCode = String(children ?? '').replace(/\n$/, '');
                const langMatch = /language-([^\s]+)/.exec(codeClass || '');
                const lang = langMatch?.[1]?.toLowerCase() || '';
                const isBlock = Boolean(langMatch) || rawCode.includes('\n');

                if (!isBlock) {
                  return <code className="rich-md-inline-code">{children}</code>;
                }
                if (lang === 'mermaid') {
                  return <MermaidDiagramBlock code={rawCode} />;
                }
                if (isSvgCodeBlock(lang, rawCode)) {
                  return <SvgPreviewBlock code={rawCode} />;
                }
                return <CodeSnippetBlock language={lang} code={rawCode} />;
              },
              table: ({ children }) => (
                <div className="rich-md-table-wrap">
                  <table className="rich-md-table">{children}</table>
                </div>
              ),
            }}
          >
            {processed}
          </ReactMarkdown>
        </div>
      </MarkdownErrorBoundary>
    );
  }
);

RichMarkdown.displayName = 'RichMarkdown';
