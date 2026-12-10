import { ExternalServiceError, ValidationError } from '../../domain/errors.js';
import type { IDocumentParser, ParsedDocument } from './parser.interface.js';

export class SidecarPdfParser implements IDocumentParser {
  constructor(
    private readonly sidecarUrl: string,
    private readonly timeoutMs = 60000
  ) {}

  supports(mimeType: string): boolean {
    return mimeType === 'application/pdf';
  }

  async parse(
    buffer: Buffer,
    originalName: string,
    signal?: AbortSignal
  ): Promise<ParsedDocument> {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(buffer)], { type: 'application/pdf' });
    form.append('file', blob, originalName);

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), this.timeoutMs);

    const onParentAbort = () => timeoutController.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const response = await fetch(`${this.sidecarUrl}/parse`, {
        method: 'POST',
        body: form,
        signal: timeoutController.signal,
      });

      if (response.status === 422) {
        const body = (await response.json().catch(() => ({}))) as {
          detail?: string;
        };
        throw new ValidationError(
          body.detail ?? 'Unable to parse PDF (encrypted or corrupted)',
          'UNPARSEABLE_PDF'
        );
      }

      if (!response.ok) {
        throw new ExternalServiceError(
          `PDF parser sidecar failed with status ${response.status}`
        );
      }

      return (await response.json()) as ParsedDocument;
    } catch (err) {
      if (err instanceof ValidationError || err instanceof ExternalServiceError) {
        throw err;
      }
      if (signal?.aborted) {
        throw new Error('PDF parsing aborted');
      }
      throw new ExternalServiceError(
        `PDF parser sidecar error: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }
}
