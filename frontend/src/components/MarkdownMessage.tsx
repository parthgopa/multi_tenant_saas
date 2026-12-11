import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface Props {
  content: string;
  compact?: boolean;
}

export function MarkdownMessage({ content, compact = false }: Props) {
  const baseText = compact ? 'text-xs leading-relaxed' : 'text-sm leading-relaxed';

  return (
    <div className={`${baseText} space-y-2 break-words text-inherit`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="text-base font-bold text-slate-900">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-sm font-bold text-slate-900">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
              {children}
            </h3>
          ),
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc space-y-1 pl-4">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1 pl-4">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-bold text-slate-900">{children}</strong>
          ),
          em: ({ children }) => <em className="italic">{children}</em>,
          code: ({ className, children }) => {
            const isBlock = Boolean(className);
            if (isBlock) {
              return (
                <code className="block overflow-x-auto rounded-lg bg-slate-900 p-2.5 font-mono text-[11px] text-emerald-300">
                  {children}
                </code>
              );
            }
            return (
              <code className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-800">
                {children}
              </code>
            );
          },
          pre: ({ children }) => <pre className="my-1.5">{children}</pre>,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-indigo-400 pl-3 text-slate-600 italic">
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-slate-100 font-semibold text-slate-700">
              {children}
            </thead>
          ),
          th: ({ children }) => <th className="px-2.5 py-1.5">{children}</th>,
          td: ({ children }) => (
            <td className="border-t border-slate-100 px-2.5 py-1.5">{children}</td>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-indigo-600 underline hover:text-indigo-800"
            >
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
