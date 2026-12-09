import { load } from 'cheerio';

// Keep source structure as text only. Never render employer HTML or execute it.
export function descriptionBlocks(html) {
  let $ = load(String(html || ''));
  const decoded = $.text();
  if (/<\/?(?:p|li|div|br|strong|ul|h[1-6])\b/i.test(decoded))
    $ = load(decoded);
  $('script,style,noscript').remove();
  const blocks = [];
  let buffer = '',
    kind = 'paragraph';
  function flush() {
    for (const line of buffer.split(/\n\s*\n/)) {
      const text = line.replace(/\s+/g, ' ').trim();
      if (text) blocks.push({ id: blocks.length, kind, text });
    }
    buffer = '';
  }
  function visit(node, context = 'paragraph') {
    if (node.type === 'text') {
      buffer += node.data;
      return;
    }
    const tag = node.name;
    if (tag === 'br') {
      flush();
      return;
    }
    const block = /^(p|div|section|article|li|ul|ol|h[1-6])$/.test(tag || '');
    const children = node.children || [];
    if (block) {
      flush();
      const meaningful = children.filter(
        (n) => n.type !== 'text' || n.data.trim(),
      );
      const strongOnly =
        meaningful.length === 1 &&
        ['strong', 'b'].includes(meaningful[0].name) &&
        $(node).text().length < 150;
      kind =
        /^h[1-6]$/.test(tag) || strongOnly
          ? 'heading'
          : tag === 'li'
            ? 'bullet'
            : context;
    }
    const current = kind;
    for (const child of children) visit(child, current);
    if (block) {
      flush();
      kind = context;
    }
  }
  for (const node of $('body').contents().toArray()) visit(node);
  flush();
  return blocks;
}
export function withoutDescriptionLayout(value) {
  const { descriptionBlocks: ignored, ...content } = value;
  return content;
}
