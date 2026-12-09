/** Parse common RSS/HTML datetime strings into ISO-8601 (UTC). Returns null if unparsable. */
export function parseSourcePublishedAt(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;

  // RFC 2822 / RSS pubDate
  const rfc = Date.parse(text);
  if (!Number.isNaN(rfc)) {
    return new Date(rfc).toISOString();
  }

  // 2024-12-08 14:30:00 / 2024/12/08 14:30 / 2024.12.08
  const m1 = text.match(
    /(\d{4})[./\-](\d{1,2})[./\-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  );
  if (m1) {
    const iso = `${m1[1]}-${pad(m1[2])}-${pad(m1[3])}T${pad(m1[4] || '0')}:${pad(m1[5] || '0')}:${pad(m1[6] || '0')}+08:00`;
    const t = Date.parse(iso);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }

  // 113年12月8日 (ROC calendar)
  const roc = text.match(/(\d{2,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (roc) {
    const year = Number(roc[1]) + 1911;
    const iso = `${year}-${pad(roc[2])}-${pad(roc[3])}T00:00:00+08:00`;
    const t = Date.parse(iso);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }

  // 12月8日（assume current year, Asia/Taipei）
  const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (md) {
    const year = new Date().getFullYear();
    const iso = `${year}-${pad(md[1])}-${pad(md[2])}T00:00:00+08:00`;
    const t = Date.parse(iso);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }

  return null;
}

function pad(n: string | number): string {
  return String(n).padStart(2, '0');
}

export function hoursSince(iso: string | null | undefined, now = Date.now()): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return (now - t) / 3_600_000;
}

export function isStale(
  publishedAt: string | null | undefined,
  maxAgeHours: number,
  now = Date.now(),
): boolean {
  const age = hoursSince(publishedAt, now);
  if (age === null) return false;
  return age > maxAgeHours;
}
