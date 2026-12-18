import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Resposta de agente no chat do Playground, renderizada como Markdown (negrito, listas,
 * títulos, código, tabelas GFM). HTML escrito pelo agente NÃO é interpretado (sem
 * `rehype-raw`): sai escapado, como texto.
 */
const COMPONENTES: Components = {
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  table: ({ node: _node, ...props }) => (
    <div className="pg-md-table">
      <table {...props} />
    </div>
  ),
};

export interface RespostaMarkdownProps {
  texto: string;
  /** Cursor piscando no fim (texto ainda chegando pelo stream). */
  cursor?: boolean;
  className?: string;
}

export function RespostaMarkdown({ texto, cursor = false, className }: RespostaMarkdownProps) {
  return (
    <div className={`pg-agent-text pg-md${className ? ` ${className}` : ""}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTES}>
        {texto}
      </ReactMarkdown>
      {cursor ? <span className="pg-caret" aria-hidden="true" /> : null}
    </div>
  );
}
