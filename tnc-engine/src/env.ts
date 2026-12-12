export type Env = Cloudflare.Env;

export function requireSecret(value: string | undefined, name: string): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) {
    throw new EngineError(500, 'missing_secret', `Runtime secret ${name} is not configured.`);
  }
  return trimmed;
}

export class EngineError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'EngineError';
    this.status = status;
    this.code = code;
  }
}

export type ArticleStatus = 'draft' | 'review' | 'published' | 'retracted';

export interface ArticleRecord {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  cover_url: string | null;
  category: string;
  tags_json: string;
  source_name: string | null;
  source_url: string | null;
  author: string;
  status: ArticleStatus;
  pinned: number;
  sensitive: number;
  is_test?: number;
  risk_level?: string;
  pipeline_run_id?: string | null;
  fingerprint?: string | null;
  published_at: string | null;
  source_published_at?: string | null;
  event_id?: string | null;
  verification_status?: string | null;
  cover_license?: string | null;
  created_at: string;
  updated_at: string;
  seo_title: string | null;
  seo_description: string | null;
  og_image: string | null;
}

export interface PublicArticle {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  content?: string;
  image: string | null;
  category: string;
  tags: string[];
  sourceName: string | null;
  sourceUrl: string | null;
  author: string;
  status: ArticleStatus;
  pinned: boolean;
  isTest?: boolean;
  date: string;
  sourcePublishedAt?: string | null;
  verificationStatus?: string | null;
  updatedAt: string;
  url: string;
  seoTitle: string;
  seoDescription: string;
  ogImage: string | null;
}

export type QueueJob =
  | { type: 'threads_publish'; articleId: string; socialPostId: string }
  | { type: 'facebook_publish'; articleId: string; socialPostId: string }
  | { type: 'collect_sources'; mode?: 'live' | 'test' }
  | { type: 'run_pipeline'; mode?: 'live' | 'test' }
  | { type: 'retry_social' }
  | { type: 'seed_covers'; maxStore?: number };
