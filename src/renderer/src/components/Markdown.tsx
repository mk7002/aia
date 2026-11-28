import { copyText } from '../lib/clipboard';
import { memo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Check, Copy } from 'lucide-react';
import { call } from '../lib/api';

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as { props: { children?: ReactNode } }).props.children);
  return '';
}

function CodeBlock({ children, language }: { children: ReactNode; language: string | null }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await copyText(textOf(children).replace(/\n$/, ''));
    } catch {
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="group relative overflow-hidden rounded-lg border border-line bg-code">
      <div className="flex items-center justify-between border-b border-white/5 px-3 py-1.5 text-[0.75em] text-faint">
        <span className="font-mono">{language ?? 'text'}</span>
        <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-faint hover:bg-white/5 hover:text-fg" aria-label="Copy code">
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-[0.84em] leading-relaxed font-mono text-[#cdd6e4]">{children}</pre>
    </div>
  );
}

const components: Components = {
  pre({ children }) {
    const child = Array.isArray(children) ? children[0] : children;
    const className = (child as { props?: { className?: string } })?.props?.className ?? '';
    const language = /language-([\w+-]+)/.exec(className)?.[1] ?? null;
    return <CodeBlock language={language}>{children}</CodeBlock>;
  },
  a({ href, children }) {
    return (
      <a
        href={href}
        onClick={(e) => {
          e.preventDefault();
          if (href && /^https?:\/\//.test(href)) void call('app:openExternal', { url: href });
        }}
      >
        {children}
      </a>
    );
  },
  img({ alt }) {
    // Remote images are blocked by CSP; show the alt text instead of a broken image.
    return <span className="text-faint">[image: {alt}]</span>;
  },
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-friday">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]} components={components} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  );
});
