export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function itemFingerprint(parts: {
  sourceId: string;
  title: string;
  url?: string | null;
  externalId?: string | null;
}): Promise<string> {
  const normalized = [
    parts.sourceId,
    (parts.externalId || '').trim().toLowerCase(),
    (parts.url || '').trim().toLowerCase(),
    parts.title.trim().toLowerCase().replace(/\s+/g, ' '),
  ].join('|');
  return sha256Hex(normalized);
}

export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/[「」『』【】\[\]()（）]/g, '')
    .trim()
    .toLowerCase();
}
