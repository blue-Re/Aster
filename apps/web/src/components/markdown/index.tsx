import { Fragment, useMemo, type ReactNode } from 'react';
import { parseInline, type InlineToken } from './inline';
import { parseMarkdown, type MdBlock } from './parse';

function renderInlineTokens(tokens: InlineToken[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-i${index}`;
    if (token.type === 'code') return <code key={key}>{token.text}</code>;
    if (token.type === 'strong') {
      return <strong key={key}>{renderInlineTokens(token.children, key)}</strong>;
    }
    if (token.type === 'strike') {
      return <del key={key}>{renderInlineTokens(token.children, key)}</del>;
    }
    if (token.type === 'emphasis') {
      return <em key={key}>{renderInlineTokens(token.children, key)}</em>;
    }
    if (token.type === 'link') {
      return (
        <a key={key} href={token.href} target="_blank" rel="noreferrer noopener">
          {token.text}
        </a>
      );
    }
    return <Fragment key={key}>{token.text}</Fragment>;
  });
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  return renderInlineTokens(parseInline(text), keyPrefix);
}

function renderLines(text: string, keyPrefix: string): ReactNode[] {
  const lines = text.split('\n');
  const nodes: ReactNode[] = [];
  lines.forEach((line, index) => {
    if (index > 0) nodes.push(<br key={`${keyPrefix}-br${index}`} />);
    nodes.push(<Fragment key={`${keyPrefix}-l${index}`}>{renderInline(line, `${keyPrefix}-l${index}`)}</Fragment>);
  });
  return nodes;
}

function renderBlock(block: MdBlock, index: number): ReactNode {
  const key = `b${index}`;
  switch (block.type) {
    case 'code':
      return (
        <div className="md-code" key={key}>
          {block.lang ? <div className="md-code-lang">{block.lang}</div> : null}
          <pre>
            <code>{block.content}</code>
          </pre>
        </div>
      );
    case 'heading': {
      const level = Math.min(6, Math.max(1, block.level));
      const Tag = (`h${Math.min(4, level + 1)}`) as 'h2' | 'h3' | 'h4';
      return (
        <Tag key={key} className="md-heading">
          {renderInline(block.text, key)}
        </Tag>
      );
    }
    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      return (
        <ListTag key={key} className="md-list">
          {block.items.map((item, itemIndex) => (
            <li key={`${key}-${itemIndex}`}>{renderLines(item, `${key}-${itemIndex}`)}</li>
          ))}
        </ListTag>
      );
    }
    case 'blockquote':
      return (
        <blockquote key={key} className="md-quote">
          {renderLines(block.text, key)}
        </blockquote>
      );
    case 'hr':
      return <hr key={key} className="md-hr" />;
    case 'paragraph':
    default:
      return (
        <p key={key} className="md-paragraph">
          {renderLines(block.text, key)}
        </p>
      );
  }
}

/**
 * 安全的自有 Markdown 渲染器：解析成 React 元素，不使用 dangerouslySetInnerHTML。
 * 链接只允许 http/https。
 */
export function Markdown({ source }: { source: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return <div className="md-body">{blocks.map((block, index) => renderBlock(block, index))}</div>;
}
