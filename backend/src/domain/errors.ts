export class DomainError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = 'Authentication required', code = 'UNAUTHORIZED') {
    super(401, code, message);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = 'Resource not found', code = 'NOT_FOUND') {
    super(404, code, message);
  }
}

export class ConflictError extends DomainError {
  constructor(
    message: string,
    code = 'CONFLICT',
    details?: Record<string, unknown>
  ) {
    super(409, code, message, details);
  }
}

export class ValidationError extends DomainError {
  constructor(
    message: string,
    code = 'VALIDATION_ERROR',
    details?: Record<string, unknown>
  ) {
    super(400, code, message, details);
  }
}

export class UnsupportedMediaError extends DomainError {
  constructor(message: string, code = 'UNSUPPORTED_FILE_TYPE') {
    super(415, code, message);
  }
}

export class PayloadTooLargeError extends DomainError {
  constructor(message: string, code = 'FILE_TOO_LARGE') {
    super(413, code, message);
  }
}

export class ExternalServiceError extends DomainError {
  constructor(message: string, code = 'EXTERNAL_SERVICE_ERROR') {
    super(502, code, message);
  }
}
