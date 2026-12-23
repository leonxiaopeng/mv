import {Fragment, useMemo} from 'react';
import {parseInline, parseMarkdown, type InlineToken} from './markdown';

function renderInline(text: string) {
 return parseInline(text).map((token: InlineToken, index: number) => {
  switch (token.type) {
   case 'code':
    return <code key={index}>{token.text}</code>;
   case 'strong':
    return <strong key={index}>{renderInline(token.text)}</strong>;
   case 'em':
    return <em key={index}>{renderInline(token.text)}</em>;
   case 'link': {
    const external = /^https?:\/\//i.test(token.href);
    return <a key={index} href={token.href} {...(external ? {target: '_blank', rel: 'noreferrer'} : {})}>{renderInline(token.text)}</a>;
   }
   case 'image':
    return <img key={index} src={token.src} alt={token.alt} loading="lazy" style={{maxWidth: '100%', maxHeight: 320, borderRadius: 10, display: 'block'}}/>;
   default:
    return <Fragment key={index}>{token.text}</Fragment>;
  }
 });
}

/** Renders agent text as Markdown-derived React elements; never injects HTML. */
export function RichText({text, className = ''}: {text: string; className?: string}) {
 const blocks = useMemo(() => parseMarkdown(text || ''), [text]);
 if (!blocks.length) return null;
 return <div className={`cw-markdown ${className}`.trim()}>
  {blocks.map((block, index) => {
   if (block.type === 'heading') {
    const Tag = (`h${Math.min(6, Math.max(1, block.level))}`) as any;
    return <Tag key={index}>{renderInline(block.text)}</Tag>;
   }
   if (block.type === 'code') {
    return <pre key={index} className="cw-code-block" data-language={block.language || undefined}><code>{block.text}</code></pre>;
   }
   if (block.type === 'list') {
    const Tag = block.ordered ? 'ol' : 'ul';
    return <Tag key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}</Tag>;
   }
   if (block.type === 'quote') {
    return <blockquote key={index}>{block.lines.map((line, lineIndex) => <Fragment key={lineIndex}>{lineIndex > 0 && <br/>}{renderInline(line)}</Fragment>)}</blockquote>;
   }
   return <p key={index}>{renderInline(block.text)}</p>;
  })}
 </div>;
}
