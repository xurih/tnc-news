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

    /** Optional multi-provider AI gateway secrets (never commit values). */
    GROQ_API_KEY?: string;
    NVIDIA_API_KEY?: string;
    OPENROUTER_API_KEY?: string;
    GEMINI_API_KEY?: string;

    SITE_PUBLIC_URL: string;
    BRAND_NAME: string;
    BRAND_HANDLE: string;
    BRAND_FOUNDED: string;
  }
}
