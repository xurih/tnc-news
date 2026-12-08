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
