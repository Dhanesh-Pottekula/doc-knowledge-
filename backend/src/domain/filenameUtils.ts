export function normalizeFilename(filename: string): string {
  return filename.trim().toLowerCase();
}

/**
 * Extracts a canonical stem so renamed versions like "Policy_v2.pdf",
 * "Policy-v3.pdf", or "Policy (1).pdf" map to the same base_stem ("policy").
 */
export function extractBaseStem(filename: string): string {
  const lower = normalizeFilename(filename);
  const withoutExt = lower.replace(/\.[^.]+$/, '');
  const stripped = withoutExt
    // Strip trailing "(1)", "(2)", etc.
    .replace(/\s*\(\d+\)\s*$/, '')
    // Strip trailing "_v2", "-v2", " v2", "_v10", etc.
    .replace(/[\s_-]+v\d+$/i, '')
    // Strip trailing "_final", "-final", "_copy"
    .replace(/[\s_-]+(?:final|copy)$/i, '')
    .trim();

  return stripped || withoutExt || lower;
}
