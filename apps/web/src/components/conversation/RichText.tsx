import {Fragment, useMemo} from 'react';
import {parseInline, parseMarkdown, type InlineToken} from './markdown';

function ArtifactText({text, hrefFor}: {text: string; hrefFor?: (value: string) => string | null}) {
 if (!hrefFor) return <>{text}</>;
 const pattern = /(?:[\w.\-\u4e00-\u9fa5]+\/)*[\w.\-\u4e00-\u9fa5]+\.(?:html|json|md|txt|srt|vtt|mp4|mov|webm|wav|m4a|mp3|png|jpe?g|webp|svg)/g;
 const parts: any[] = [];
 let last = 0;
 for (const match of text.matchAll(pattern)) {
  const start = match.index ?? 0, end = start + match[0].length;
  if (start > last) parts.push(text.slice(last, start));
  const href = hrefFor(match[0]);
  parts.push(href ? <a key={`${start}-${match[0]}`} className="cw-artifact-link" href={href} target="_blank" rel="noreferrer">{match[0]}</a> : match[0]);
  last = end;
 }
 if (last < text.length) parts.push(text.slice(last));
 return <>{parts}</>;
}

function renderInline(text: string, artifactHref?: (value: string) => string | null) {
 return parseInline(text).map((token: InlineToken, index: number) => {
  switch (token.type) {
   case 'code': {
    const href = artifactHref?.(token.text);
    return href ? <a key={index} className="cw-artifact-link" href={href} target="_blank" rel="noreferrer"><code>{token.text}</code></a> : <code key={index}>{token.text}</code>;
   }
   case 'strong':
    return <strong key={index}>{renderInline(token.text, artifactHref)}</strong>;
   case 'em':
    return <em key={index}>{renderInline(token.text, artifactHref)}</em>;
   case 'link': {
    const external = /^https?:\/\//i.test(token.href);
    return <a key={index} href={token.href} {...(external ? {target: '_blank', rel: 'noreferrer'} : {})}>{renderInline(token.text, artifactHref)}</a>;
   }
   case 'image':
    return <img key={index} src={token.src} alt={token.alt} loading="lazy" style={{maxWidth: '100%', maxHeight: 320, borderRadius: 10, display: 'block'}}/>;
   default:
    return <Fragment key={index}><ArtifactText text={token.text} hrefFor={artifactHref}/></Fragment>;
  }
 });
}

/** Renders agent text as Markdown-derived React elements; never injects HTML. */
export function RichText({text, className = '', artifactHref}: {text: string; className?: string; artifactHref?: (value: string) => string | null}) {
 const blocks = useMemo(() => parseMarkdown(text || ''), [text]);
 if (!blocks.length) return null;
 return <div className={`cw-markdown ${className}`.trim()}>
  {blocks.map((block, index) => {
   if (block.type === 'heading') {
    const Tag = (`h${Math.min(6, Math.max(1, block.level))}`) as any;
    return <Tag key={index}>{renderInline(block.text, artifactHref)}</Tag>;
   }
   if (block.type === 'code') {
    return <pre key={index} className="cw-code-block" data-language={block.language || undefined}><code>{block.text}</code></pre>;
   }
   if (block.type === 'list') {
    const Tag = block.ordered ? 'ol' : 'ul';
    return <Tag key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item, artifactHref)}</li>)}</Tag>;
   }
   if (block.type === 'quote') {
    return <blockquote key={index}>{block.lines.map((line, lineIndex) => <Fragment key={lineIndex}>{lineIndex > 0 && <br/>}{renderInline(line, artifactHref)}</Fragment>)}</blockquote>;
   }
   return <p key={index}>{renderInline(block.text, artifactHref)}</p>;
  })}
 </div>;
}
