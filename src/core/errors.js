export class AppError extends Error {
  constructor(message, { code = 'APP_ERROR', status = 500, details = null } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message, details = null) {
    super(message, { code: 'VALIDATION_ERROR', status: 400, details });
  }
}

export class SecurityError extends AppError {
  constructor(message, details = null) {
    super(message, { code: 'SECURITY_ERROR', status: 403, details });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Không tìm thấy tài nguyên.', details = null) {
    super(message, { code: 'NOT_FOUND', status: 404, details });
  }
}

export class ProviderUnavailableError extends AppError {
  constructor(message, details = null) {
    super(message, { code: 'PROVIDER_UNAVAILABLE', status: 503, details });
  }
}

export class CancelledError extends AppError {
  constructor(message = 'Luồng phát đã dừng theo yêu cầu.') {
    super(message, { code: 'CANCELLED', status: 499 });
  }
}

export class StorageLimitError extends AppError {
  constructor(message, details = null) {
    super(message, { code: 'STORAGE_LOW', status: 507, details });
  }
}
