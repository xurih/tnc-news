declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    JOB_QUEUE: Queue;
    ASSETS?: Fetcher;
    AI?: Ai;
    MEDIA?: R2Bucket;

    THREADS_ACCESS_TOKEN?: string;
    ENGINE_ADMIN_TOKEN?: string;
    THREADS_USER_ID?: string;

    SITE_PUBLIC_URL: string;
    BRAND_NAME: string;
    BRAND_HANDLE: string;
    BRAND_FOUNDED: string;
  }
}
