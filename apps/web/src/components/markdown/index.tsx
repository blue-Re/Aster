import { Fragment, useMemo, type ReactNode } from 'react';
import { parseMarkdown, type MdBlock } from './parse';

const INLINE_PATTERN =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(~~[^~\n]+~~)|(\*[^*\n]+\*)|(_[^_\n]+_)|(\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\))/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  INLINE_PATTERN.lastIndex = 0;

  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={`${keyPrefix}-t${index}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    const key = `${keyPrefix}-i${index}`;
    index += 1;

    if (token.startsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') || token.startsWith('__')) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith('~~')) {
      nodes.push(<del key={key}>{renderInline(token.slice(2, -2), key)}</del>);
    } else if (token.startsWith('*') || token.startsWith('_')) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), key)}</em>);
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch) {
        nodes.push(
          <a key={key} href={linkMatch[2]} target="_blank" rel="noreferrer noopener">
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(<Fragment key={key}>{token}</Fragment>);
      }
    } else {
      nodes.push(<Fragment key={key}>{token}</Fragment>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`${keyPrefix}-tail`}>{text.slice(lastIndex)}</Fragment>);
  }
  return nodes;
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
