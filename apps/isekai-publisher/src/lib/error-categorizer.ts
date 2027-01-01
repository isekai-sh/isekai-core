/**
 * Error Categorization System
 *
 * Intelligently categorizes errors and determines retry strategies.
 * This enables smart error handling with appropriate retry behavior for each error type.
 */

export enum ErrorCategory {
  RATE_LIMIT = 'RATE_LIMIT', // 429 - Delayed by the rate limiter
  AUTH_ERROR = 'AUTH_ERROR', // 401, 403 - Refresh token, then retry
  NETWORK_ERROR = 'NETWORK_ERROR', // Timeout, connection errors
  VALIDATION_ERROR = 'VALIDATION_ERROR', // 400 - No retry, move to DLQ
  SERVER_ERROR = 'SERVER_ERROR', // 500-504 - Retry with backoff
  TOKEN_EXPIRED = 'TOKEN_EXPIRED', // Access token refresh needed
  REFRESH_TOKEN_EXPIRED = 'REFRESH_TOKEN_EXPIRED', // Refresh token expired, user must re-auth
  QUOTA_EXCEEDED = 'QUOTA_EXCEEDED', // API quota exhausted
  UNKNOWN = 'UNKNOWN', // Unknown error - conservative retry
}

export interface RetryStrategy {
  shouldRetry: boolean;
  maxAttempts: number;
  backoffMs: number[];
  requiresTokenRefresh: boolean;
}

export interface ErrorContext {
  category: ErrorCategory;
  message: string;
  status?: number;
  retryAfter?: string;
  headers?: Record<string, string>;
  stack?: string;
  timestamp: Date;
}

export interface CategorizedError {
  category: ErrorCategory;
  isRetryable: boolean;
  retryStrategy: RetryStrategy;
  errorContext: ErrorContext;
}

/**
 * Waits between tries when DeviantArt or the network is down: 38 minutes in total,
 * at least 30 after jitter, because shorter outages used to cost real posts.
 */
export const OUTAGE_BACKOFF_MS = [1, 2, 5, 10, 20].map((minutes) => minutes * 60_000);

/** Codes of a request that got no answer, from Node, undici and the token manager. */
const NETWORK_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
  'TOKEN_REFRESH_BUSY',
  'TOKEN_REFRESH_NETWORK_ERROR',
]);

/**
 * Error Categorizer
 *
 * Analyzes errors and provides intelligent retry strategies
 */
export class ErrorCategorizer {
  /**
   * Instance method for categorizing errors
   * Delegates to static method for backward compatibility
   */
  categorize(error: any): CategorizedError {
    return ErrorCategorizer.categorize(error);
  }

  /**
   * Categorize an error and determine retry strategy
   */
  static categorize(error: any): CategorizedError {
    const category = this.determineCategory(error);
    const retryStrategy = this.getRetryStrategy(category);
    const errorContext = this.buildErrorContext(error, category);

    return {
      category,
      isRetryable: retryStrategy.shouldRetry,
      retryStrategy,
      errorContext,
    };
  }

  /**
   * Determine error category from error details
   */
  private static determineCategory(error: any): ErrorCategory {
    if (!error) return ErrorCategory.UNKNOWN;

    // Check for custom error code for refresh token expired
    if (error.code === 'REFRESH_TOKEN_EXPIRED') {
      return ErrorCategory.REFRESH_TOKEN_EXPIRED;
    }

    // Check status code first
    const status = error.status || error.statusCode;

    if (status === 429) {
      return ErrorCategory.RATE_LIMIT;
    }

    if (status === 401) {
      // Check if token expired specifically
      const message = error.message?.toLowerCase() || '';
      if (
        message.includes('refresh token') &&
        (message.includes('expired') || message.includes('invalid'))
      ) {
        return ErrorCategory.REFRESH_TOKEN_EXPIRED;
      }
      if (
        message.includes('token') &&
        (message.includes('expired') || message.includes('invalid'))
      ) {
        return ErrorCategory.TOKEN_EXPIRED;
      }
      return ErrorCategory.AUTH_ERROR;
    }

    if (status === 403) {
      return ErrorCategory.AUTH_ERROR;
    }

    if (status === 400) {
      return ErrorCategory.VALIDATION_ERROR;
    }

    if (status >= 500 && status < 600) {
      return ErrorCategory.SERVER_ERROR;
    }

    // A failed fetch is a TypeError whose reason is only in its cause
    if (NETWORK_ERROR_CODES.has(error.code) || NETWORK_ERROR_CODES.has(error.cause?.code)) {
      return ErrorCategory.NETWORK_ERROR;
    }

    // Check error message patterns
    const message = error.message?.toLowerCase() || '';

    if (message.includes('rate limit') || message.includes('too many requests')) {
      return ErrorCategory.RATE_LIMIT;
    }

    if (message.includes('quota') && message.includes('exceeded')) {
      return ErrorCategory.QUOTA_EXCEEDED;
    }

    if (
      message.includes('refresh token') &&
      (message.includes('expired') || message.includes('invalid'))
    ) {
      return ErrorCategory.REFRESH_TOKEN_EXPIRED;
    }

    if (message.includes('token') && (message.includes('expired') || message.includes('invalid'))) {
      return ErrorCategory.TOKEN_EXPIRED;
    }

    // Network errors
    if (
      message.includes('timeout') ||
      message.includes('econnreset') ||
      message.includes('econnrefused') ||
      message.includes('network') ||
      message.includes('fetch failed')
    ) {
      return ErrorCategory.NETWORK_ERROR;
    }

    // Validation errors
    if (
      message.includes('validation') ||
      message.includes('invalid') ||
      message.includes('required')
    ) {
      return ErrorCategory.VALIDATION_ERROR;
    }

    // Authentication errors
    if (
      message.includes('authentication') ||
      message.includes('unauthorized') ||
      message.includes('forbidden')
    ) {
      return ErrorCategory.AUTH_ERROR;
    }

    return ErrorCategory.UNKNOWN;
  }

  /**
   * Get retry strategy for a given error category
   */
  private static getRetryStrategy(category: ErrorCategory): RetryStrategy {
    switch (category) {
      // Never reaches these numbers in the publisher: a rate limit delays the job
      // for as long as the rate limiter says and uses no attempt.
      case ErrorCategory.RATE_LIMIT:
        return {
          shouldRetry: true,
          maxAttempts: 7,
          backoffMs: [5000, 10000, 20000, 40000, 80000, 160000, 300000], // Up to 5 minutes
          requiresTokenRefresh: false,
        };

      case ErrorCategory.AUTH_ERROR:
        return {
          shouldRetry: true,
          maxAttempts: 3,
          backoffMs: [2000, 5000, 10000],
          requiresTokenRefresh: false, // Will be handled by refresh logic
        };

      case ErrorCategory.TOKEN_EXPIRED:
        return {
          shouldRetry: true,
          maxAttempts: 2,
          backoffMs: [1000, 3000],
          requiresTokenRefresh: true,
        };

      case ErrorCategory.REFRESH_TOKEN_EXPIRED:
        return {
          shouldRetry: false, // Cannot retry - user must re-authenticate
          maxAttempts: 0,
          backoffMs: [],
          requiresTokenRefresh: false,
        };

      case ErrorCategory.NETWORK_ERROR:
        return {
          shouldRetry: true,
          maxAttempts: OUTAGE_BACKOFF_MS.length + 1,
          backoffMs: OUTAGE_BACKOFF_MS,
          requiresTokenRefresh: false,
        };

      case ErrorCategory.SERVER_ERROR:
        return {
          shouldRetry: true,
          maxAttempts: OUTAGE_BACKOFF_MS.length + 1,
          backoffMs: OUTAGE_BACKOFF_MS,
          requiresTokenRefresh: false,
        };

      case ErrorCategory.QUOTA_EXCEEDED:
        return {
          shouldRetry: true,
          maxAttempts: 3,
          backoffMs: [60000, 120000, 180000], // 1, 2, 3 minutes
          requiresTokenRefresh: false,
        };

      case ErrorCategory.VALIDATION_ERROR:
        return {
          shouldRetry: false,
          maxAttempts: 0,
          backoffMs: [],
          requiresTokenRefresh: false,
        };

      case ErrorCategory.UNKNOWN:
        return {
          shouldRetry: true,
          maxAttempts: 3,
          backoffMs: [5000, 15000, 30000],
          requiresTokenRefresh: false,
        };

      default:
        return {
          shouldRetry: false,
          maxAttempts: 0,
          backoffMs: [],
          requiresTokenRefresh: false,
        };
    }
  }

  /**
   * Build error context for logging and debugging
   */
  private static buildErrorContext(error: any, category: ErrorCategory): ErrorContext {
    return {
      category,
      message: error.message || 'Unknown error',
      status: error.status || error.statusCode,
      retryAfter: error.retryAfter,
      headers: error.headers,
      stack: error.stack,
      timestamp: new Date(),
    };
  }

  /**
   * Check if error should be retried based on attempt number
   */
  static shouldRetry(categorized: CategorizedError, attemptNumber: number): boolean {
    if (!categorized.isRetryable) {
      return false;
    }

    return attemptNumber < categorized.retryStrategy.maxAttempts;
  }

  /**
   * Get backoff delay for a specific attempt
   */
  static getBackoffDelay(categorized: CategorizedError, attemptNumber: number): number {
    const { backoffMs } = categorized.retryStrategy;

    if (attemptNumber >= backoffMs.length) {
      // Use last delay if we've exceeded defined backoffs
      return backoffMs[backoffMs.length - 1] || 60000;
    }

    return backoffMs[attemptNumber] || 5000;
  }

  /**
   * Add jitter to a delay to prevent thundering herd
   *
   * @param delayMs - Base delay in milliseconds
   * @param jitterPercent - Jitter as percentage (default 20%)
   */
  static addJitter(delayMs: number, jitterPercent: number = 20): number {
    const jitter = delayMs * (jitterPercent / 100) * (Math.random() * 2 - 1);
    return Math.max(1000, Math.round(delayMs + jitter));
  }

  /**
   * Format error for logging
   */
  static formatError(categorized: CategorizedError): string {
    const { category, errorContext } = categorized;
    const parts = [`[${category}]`, errorContext.message];

    if (errorContext.status) {
      parts.push(`(HTTP ${errorContext.status})`);
    }

    if (errorContext.retryAfter) {
      parts.push(`- Retry after: ${errorContext.retryAfter}`);
    }

    return parts.join(' ');
  }
}
