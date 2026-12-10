import { UnsupportedMediaError } from '../../domain/errors.js';
import type { IDocumentParser } from './parser.interface.js';

export class DocumentParserRegistry {
  constructor(private readonly parsers: IDocumentParser[]) {}

  resolve(mimeType: string): IDocumentParser {
    const parser = this.parsers.find((p) => p.supports(mimeType));
    if (!parser) {
      throw new UnsupportedMediaError(
        `No parser registered for MIME type '${mimeType}'`
      );
    }
    return parser;
  }
}
