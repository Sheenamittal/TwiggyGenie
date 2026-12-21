// One error type for the whole backend. REST maps it to an HTTP status,
// MCP maps it to a tool result with isError and a structured body.
export class AppError extends Error {
  code: string;
  status: number;
  hint?: string;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, options: { status?: number; hint?: string; details?: Record<string, unknown> } = {}) {
    super(message);
    this.code = code;
    this.status = options.status ?? 400;
    this.hint = options.hint;
    this.details = options.details;
  }

  toBody() {
    return { error: { code: this.code, message: this.message, hint: this.hint, ...this.details } };
  }
}
