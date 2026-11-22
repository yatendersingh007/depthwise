import { useMemo, type ReactNode } from "react";
import { parseMarkdown, splitNumbers, type Inline } from "./markdownParser";
import styles from "./ai.module.css";

/** Plain text with its numbers in `.num` (tabular mono), like every other number in the app. */
function prose(text: string, key: number): ReactNode {
  const parts = splitNumbers(text);
  if (parts.length === 1 && !parts[0].num) return text;
  return (
    <span key={key}>
      {parts.map((p, j) =>
        p.num ? (
          <span key={j} className="num">
            {p.v}
          </span>
        ) : (
          p.v
        ),
      )}
    </span>
  );
}

function inline(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case "text":
        return prose(n.v, i);
      case "strong":
        return <strong key={i}>{inline(n.c)}</strong>;
      case "em":
        return <em key={i}>{inline(n.c)}</em>;
      case "code":
        return <code key={i}>{n.v}</code>;
      case "link":
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow">
            {inline(n.c)}
          </a>
        );
    }
  });
}

/** Renders analyst Markdown as React elements (see markdownParser.ts for the supported subset). */
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className={styles.md}>
      {blocks.map((b, i) => {
        switch (b.t) {
          case "p":
            return <p key={i}>{inline(b.c)}</p>;
          case "h": {
            const H = b.level === 1 ? "h3" : b.level === 2 ? "h4" : "h5";
            return <H key={i}>{inline(b.c)}</H>;
          }
          case "ul":
          case "ol": {
            const L = b.t;
            return (
              <L key={i}>
                {b.items.map((item, j) => (
                  <li key={j}>{inline(item)}</li>
                ))}
              </L>
            );
          }
          case "quote":
            return <blockquote key={i}>{inline(b.c)}</blockquote>;
          case "code":
            return (
              <pre key={i}>
                <code>{b.v}</code>
              </pre>
            );
          case "table":
            return (
              <div key={i} className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j}>{inline(c)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, j) => (
                      <tr key={j}>
                        {row.map((c, k) => (
                          <td key={k}>{inline(c)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "hr":
            return <hr key={i} />;
        }
      })}
    </div>
  );
}
