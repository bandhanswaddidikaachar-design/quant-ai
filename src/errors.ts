// ============================================================================
// QuantAI — Typed Error Hierarchy (Zero External Dependencies)
// ============================================================================

export type QuantAiErrorCode =
  | 'INVALID_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_ALREADY_DECIDED'
  | 'SUBAGENT_DEPTH_EXCEEDED'
  | 'SUBAGENT_PRIVILEGE_ESCALATION'
  | 'UPSTREAM_ERROR'
  | 'INTERNAL_ERROR';

export class QuantAiError extends Error {
  public readonly statusCode: number;
  public readonly code: QuantAiErrorCode;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    statusCode: number,
    code: QuantAiErrorCode,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'QuantAiError';
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = Object.freeze({ ...details });
    }
  }
}

export function createQuantAiError(
  message: string,
  statusCode: number,
  code: QuantAiErrorCode,
  details?: Record<string, unknown>,
): QuantAiError {
  return new QuantAiError(message, statusCode, code, details);
}
