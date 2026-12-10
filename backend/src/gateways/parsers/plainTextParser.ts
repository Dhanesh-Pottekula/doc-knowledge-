import type {
  IDocumentParser,
  ParsedBlock,
  ParsedDocument,
} from './parser.interface.js';

function isMarkdownTableSeparator(line: string): boolean {
  return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

export class PlainTextParser implements IDocumentParser {
  supports(mimeType: string): boolean {
    return mimeType === 'text/plain' || mimeType === 'text/markdown';
  }

  async parse(buffer: Buffer): Promise<ParsedDocument> {
    const raw = buffer.toString('utf-8').replace(/\r\n/g, '\n');
    const lines = raw.split('\n');

    const blocks: ParsedBlock[] = [];
    let sectionStack: Array<{ level: number; title: string }> = [];
    let tableCount = 0;
    let cursor = 0;

    let i = 0;
    while (i < lines.length) {
      const line = lines[i] ?? '';
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // Heading
      const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        const level = headingMatch[1]!.length;
        const title = headingMatch[2]!.trim();
        sectionStack = sectionStack.filter((s) => s.level < level);
        sectionStack.push({ level, title });
        const sectionPath = sectionStack.map((s) => s.title).join(' > ');
        blocks.push({
          block_type: 'heading',
          page_start: 1,
          page_end: 1,
          section_path: sectionPath,
          char_start: cursor,
          char_end: cursor + title.length,
          text: title,
        });
        cursor += title.length + 2;
        i += 1;
        continue;
      }

      // Markdown table
      const nextLine = lines[i + 1] ?? '';
      if (trimmed.includes('|') && isMarkdownTableSeparator(nextLine)) {
        const headers = parseTableRow(trimmed);
        const rows: string[][] = [];
        const rawTableLines = [trimmed, nextLine.trim()];
        i += 2;
        while (i < lines.length && (lines[i] ?? '').trim().includes('|')) {
          const rowLine = (lines[i] ?? '').trim();
          rawTableLines.push(rowLine);
          rows.push(parseTableRow(rowLine));
          i += 1;
        }
        const gfm = rawTableLines.join('\n');
        const sectionPath = sectionStack.map((s) => s.title).join(' > ');
        tableCount += 1;
        blocks.push({
          block_type: 'table',
          page_start: 1,
          page_end: 1,
          section_path: sectionPath,
          char_start: cursor,
          char_end: cursor + gfm.length,
          text: gfm,
          table_headers: headers,
          table_rows: rows,
        });
        cursor += gfm.length + 2;
        continue;
      }

      // Accumulate paragraph or list lines until blank line / heading / table
      const paraLines: string[] = [];
      const isList = /^([-*+]|\d+[.)])\s+/.test(trimmed);
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        if (!cur) break;
        if (/^#{1,6}\s+/.test(cur)) break;
        if (
          cur.includes('|') &&
          isMarkdownTableSeparator(lines[i + 1] ?? '')
        ) {
          break;
        }
        paraLines.push(cur);
        i += 1;
      }

      const text = paraLines.join('\n').trim();
      if (text) {
        const sectionPath = sectionStack.map((s) => s.title).join(' > ');
        blocks.push({
          block_type: isList ? 'list' : 'paragraph',
          page_start: 1,
          page_end: 1,
          section_path: sectionPath,
          char_start: cursor,
          char_end: cursor + text.length,
          text,
        });
        cursor += text.length + 2;
      }
    }

    return {
      page_count: 1,
      table_count: tableCount,
      unreadable_pages: [],
      is_fully_scanned: blocks.length === 0,
      hidden_text_pages: [],
      blocks,
    };
  }
}
