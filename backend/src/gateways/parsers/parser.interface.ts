export type ParsedBlockType = 'heading' | 'paragraph' | 'list' | 'table';

export interface ParsedBlock {
  block_type: ParsedBlockType;
  page_start: number;
  page_end: number;
  section_path: string;
  char_start: number;
  char_end: number;
  text: string;
  table_headers?: string[];
  table_rows?: string[][];
}

export interface ParsedDocument {
  page_count: number;
  table_count: number;
  unreadable_pages: number[];
  is_fully_scanned: boolean;
  hidden_text_pages: number[];
  blocks: ParsedBlock[];
}

export interface IDocumentParser {
  supports(mimeType: string): boolean;
  parse(buffer: Buffer, originalName: string, signal?: AbortSignal): Promise<ParsedDocument>;
}
