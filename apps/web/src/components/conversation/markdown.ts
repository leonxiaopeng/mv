// Lightweight, HTML-free Markdown parser: produces tokens the React layer
// renders as elements, so agent text can never inject markup.

export type MdBlock =
 | {type: 'heading'; level: number; text: string}
 | {type: 'paragraph'; text: string}
 | {type: 'code'; language: string; text: string}
 | {type: 'list'; ordered: boolean; items: string[]}
 | {type: 'quote'; lines: string[]};

export type InlineToken =
 | {type: 'text'; text: string}
 | {type: 'code'; text: string}
 | {type: 'strong'; text: string}
 | {type: 'em'; text: string}
 | {type: 'link'; href: string; text: string}
 | {type: 'image'; src: string; alt: string};

export function safeUrl(value: string): string | null {
 const url = String(value || '').trim();
 if (!url) return null;
 if (/^(https?:\/\/|\/|#)/i.test(url)) return url;
 return null;
}

export function parseInline(text: string): InlineToken[] {
 const tokens: InlineToken[] = [];
 const source = String(text || '');
 let buffer = '';
 let index = 0;
 const flush = () => {
  if (buffer) {
   tokens.push({type: 'text', text: buffer});
   buffer = '';
  }
 };
 while (index < source.length) {
  const rest = source.slice(index);
  let match: RegExpMatchArray | null;
  if ((match = rest.match(/^`([^`\n]+)`/))) {
   flush();
   tokens.push({type: 'code', text: match[1]});
   index += match[0].length;
   continue;
  }
  if ((match = rest.match(/^!\[([^\]]*)\]\(([^)\s]+)\)/))) {
   const src = safeUrl(match[2]);
   if (src) {
    flush();
    tokens.push({type: 'image', src, alt: match[1]});
    index += match[0].length;
    continue;
   }
  }
  if ((match = rest.match(/^\[([^\]]+)\]\(([^)\s]+)\)/))) {
   const href = safeUrl(match[2]);
   if (href) {
    flush();
    tokens.push({type: 'link', href, text: match[1]});
    index += match[0].length;
    continue;
   }
  }
  if ((match = rest.match(/^\*\*([^*\n]+)\*\*/))) {
   flush();
   tokens.push({type: 'strong', text: match[1]});
   index += match[0].length;
   continue;
  }
  if ((match = rest.match(/^\*([^*\n]+)\*/))) {
   flush();
   tokens.push({type: 'em', text: match[1]});
   index += match[0].length;
   continue;
  }
  buffer += source[index];
  index += 1;
 }
 flush();
 return tokens;
}

export function parseMarkdown(source: string): MdBlock[] {
 const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
 const blocks: MdBlock[] = [];
 let i = 0;
 while (i < lines.length) {
  const line = lines[i];
  if (!line.trim()) {
   i++;
   continue;
  }
  const fence = line.match(/^\s*```(\S*)\s*$/);
  if (fence) {
   const language = fence[1] || '';
   const body: string[] = [];
   i++;
   while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
    body.push(lines[i]);
    i++;
   }
   if (i < lines.length) i++;
   blocks.push({type: 'code', language, text: body.join('\n')});
   continue;
  }
  const heading = line.match(/^(#{1,6})\s+(.*)$/);
  if (heading) {
   blocks.push({type: 'heading', level: heading[1].length, text: heading[2].trim()});
   i++;
   continue;
  }
  if (/^\s*>\s?/.test(line)) {
   const quote: string[] = [];
   while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
    quote.push(lines[i].replace(/^\s*>\s?/, ''));
    i++;
   }
   blocks.push({type: 'quote', lines: quote});
   continue;
  }
  if (/^\s*(?:[-*+])\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
   const ordered = /^\s*\d+\.\s+/.test(line);
   const items: string[] = [];
   while (i < lines.length && lines[i].trim() && (ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/).test(lines[i])) {
    items.push(lines[i].replace(ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/, ''));
    i++;
   }
   blocks.push({type: 'list', ordered, items});
   continue;
  }
  const paragraph: string[] = [];
  while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>|[-*+]\s|\d+\.\s)/.test(lines[i])) {
   paragraph.push(lines[i]);
   i++;
  }
  if (paragraph.length) blocks.push({type: 'paragraph', text: paragraph.join('\n')});
  else {
   blocks.push({type: 'paragraph', text: line});
   i++;
  }
 }
 return blocks;
}
