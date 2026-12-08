declare namespace Cloudflare {
  interface Env {
    /** Threads long-lived user access token (Runtime Secret). */
    THREADS_ACCESS_TOKEN?: string;
    /** Bearer token required by /v1/threads/* routes (Runtime Secret). */
    ENGINE_ADMIN_TOKEN?: string;
    /** Optional Threads user id override; otherwise resolved via /me. */
    THREADS_USER_ID?: string;
  }
}
