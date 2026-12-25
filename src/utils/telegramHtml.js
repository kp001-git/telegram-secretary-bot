/**
 * Escape HTML special characters for Telegram HTML parse_mode.
 */
export function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Convert common LLM Markdown into Telegram-compatible HTML.
 * Protects fenced code blocks (<pre><code class="language-...">) and inline code (<code>)
 * before escaping and converting bold, italic, strikethrough, headings, and blockquotes.
 */
export function markdownToTelegramHtml(text) {
  if (!text) return '';

  const codeBlocks = [];
  const inlineCodes = [];

  // 1. Protect fenced code blocks FIRST
  let working = String(text).replace(/```(\w+)?\r?\n?([\s\S]*?)```/g, (_, lang, code) => {
    const trimmed = String(code).replace(/\r?\n$/, '');
    const escaped = escapeHtml(trimmed);
    const html = lang
      ? `<pre><code class="language-${escapeHtml(lang)}">${escaped}</code></pre>`
      : `<pre>${escaped}</pre>`;
    const idx = codeBlocks.length;
    codeBlocks.push(html);
    return `\u0000CB_${idx}\u0000`;
  });

  // 2. Protect inline code SECOND
  working = working.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000IC_${idx}\u0000`;
  });

  // 3. Escape remaining plain text
  working = escapeHtml(working);

  // 4. Convert blockquotes (consecutive lines starting with "&gt; ")
  const lines = working.split('\n');
  const outLines = [];
  let quoteBuf = [];

  const flushQuote = () => {
    if (quoteBuf.length > 0) {
      outLines.push(`<blockquote>${quoteBuf.join('\n')}</blockquote>`);
      quoteBuf = [];
    }
  };

  for (const line of lines) {
    if (line.startsWith('&gt; ')) {
      quoteBuf.push(line.slice(5));
    } else if (line === '&gt;') {
      quoteBuf.push('');
    } else {
      flushQuote();
      outLines.push(line);
    }
  }
  flushQuote();
  working = outLines.join('\n');

  // 5. Headings (# Heading / ## Heading -> <b>Heading</b>)
  working = working.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>');

  // 6. Bold (**text**) & Strikethrough (~~text~~)
  working = working.replace(/\*\*([\s\S]+?)\*\*/g, '<b>$1</b>');
  working = working.replace(/~~([\s\S]+?)~~/g, '<s>$1</s>');

  // 7. Italic (*text* or _text_, avoiding snake_case like my_var_name)
  working = working.replace(/(?<!\*)\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?!\*)/g, '<i>$1</i>');
  working = working.replace(/(?<![a-zA-Z0-9_])_([^\s_][^_]*?[^\s_]|[^\s_])_(?![a-zA-Z0-9_])/g, '<i>$1</i>');

  // 8. Restore inline code & fenced code block placeholders
  working = working.replace(/\u0000IC_(\d+)\u0000/g, (_, idx) => inlineCodes[Number(idx)] ?? '');
  working = working.replace(/\u0000CB_(\d+)\u0000/g, (_, idx) => codeBlocks[Number(idx)] ?? '');

  return working;
}
