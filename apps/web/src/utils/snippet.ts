export interface SnippetSegment {
  readonly text: string;
  readonly highlighted: boolean;
}

/**
 * Safely splits PostgreSQL ts_headline `<mark>...</mark>` snippets into plain
 * React text segments so no arbitrary HTML from crawled pages is ever injected
 * via dangerouslySetInnerHTML (XSS-proof).
 */
export function parseHighlightedSnippet(raw: string): readonly SnippetSegment[] {
  const segments: SnippetSegment[] = [];
  const regex = /<mark>([\s\S]*?)<\/mark>/g;
  let lastIndex = 0;

  for (const match of raw.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      segments.push({ text: raw.slice(lastIndex, start), highlighted: false });
    }
    const inner = match[1] ?? '';
    if (inner.length > 0) {
      segments.push({ text: inner, highlighted: true });
    }
    lastIndex = start + match[0].length;
  }

  if (lastIndex < raw.length) {
    segments.push({ text: raw.slice(lastIndex), highlighted: false });
  }

  return Object.freeze(segments);
}
