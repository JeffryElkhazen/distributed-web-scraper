import { estimateTokens } from '@scraper/llm';
import type { ContentBlock } from '@scraper/shared';

type TableBlock = Extract<ContentBlock, { type: 'table' }>;

function sanitizeCell(cell: string): string {
  return cell.replace(/\s+/g, ' ').replaceAll('|', '\\|').trim();
}

/**
 * Formats a single table row into a normalized Markdown pipe-delimited row.
 */
export function formatMarkdownTableRow(cells: readonly string[]): string {
  return `| ${cells.map(sanitizeCell).join(' | ')} |`;
}

/**
 * Splits a table block strictly on complete row boundaries (NEVER mid-row),
 * repeating the Markdown header + separator on every emitted slice.
 */
export function splitTableBlock(block: TableBlock, maxTokens: number): readonly string[] {
  const headerLines: string[] = [];
  if (block.headers.length > 0) {
    headerLines.push(formatMarkdownTableRow(block.headers));
    headerLines.push(`| ${block.headers.map(() => '---').join(' | ')} |`);
  }

  const headerTokens = headerLines.length > 0 ? estimateTokens(headerLines.join('\n')) : 0;
  const slices: string[] = [];
  let currentRows: string[] = [];
  let currentTokens = headerTokens;

  for (const row of block.rows) {
    const formattedRow = formatMarkdownTableRow(row);
    const rowTokens = estimateTokens(`\n${formattedRow}`);

    if (currentRows.length > 0 && currentTokens + rowTokens > maxTokens) {
      slices.push([...headerLines, ...currentRows].join('\n'));
      currentRows = [formattedRow];
      currentTokens = headerTokens + rowTokens;
    } else {
      currentRows.push(formattedRow);
      currentTokens += rowTokens;
    }
  }

  if (currentRows.length > 0) {
    slices.push([...headerLines, ...currentRows].join('\n'));
  }

  return Object.freeze(slices);
}
