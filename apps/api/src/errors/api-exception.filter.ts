import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { requestIdOf } from '../logging/request-id.js';
import { ApiError, type ApiErrorType, toErrorBody } from './api-error.js';
import { ERROR_REPORTER, type ErrorReporter } from './error-reporter.js';

const GENERIC_SERVER_ERROR =
  'An unexpected error occurred. Quote the request_id when reporting it.';

/** Codes for HTTP errors Nest raises itself, such as an unknown route. Others get http_<status>. */
export const HTTP_STATUS_ERRORS: Partial<Record<number, { type: ApiErrorType; code: string }>> = {
  [HttpStatus.BAD_REQUEST]: { type: 'invalid_request_error', code: 'bad_request' },
  [HttpStatus.UNAUTHORIZED]: { type: 'authentication_error', code: 'unauthorized' },
  [HttpStatus.NOT_FOUND]: { type: 'not_found_error', code: 'not_found' },
  [HttpStatus.PAYLOAD_TOO_LARGE]: { type: 'invalid_request_error', code: 'payload_too_large' },
};

/** Turns every exception into the standard error body. Internal details stay in the logs. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  constructor(@Inject(ERROR_REPORTER) private readonly reporter: ErrorReporter) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const error = toApiError(exception);

    if (error.status >= 500 && !(exception instanceof ApiError)) {
      this.logger.error(exception);
      this.reporter.report(exception);
    }
    for (const [name, value] of Object.entries(error.headers)) {
      response.setHeader(name, value);
    }
    response.status(error.status).json(toErrorBody(error, requestIdOf(request)));
  }
}

function toApiError(exception: unknown): ApiError {
  if (exception instanceof ApiError) {
    return exception;
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const mapped = HTTP_STATUS_ERRORS[status];
    if (status < 500) {
      return new ApiError(
        status,
        mapped?.type ?? 'invalid_request_error',
        mapped?.code ?? `http_${status}`,
        exception.message,
      );
    }
  }
  return new ApiError(500, 'api_error', 'internal_error', GENERIC_SERVER_ERROR);
}
