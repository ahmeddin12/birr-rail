import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ENV } from '../config/env.js';
import { ERROR_REPORTER, type ErrorReporter, createErrorReporter } from './error-reporter.js';

/** The error reporter, one per process: the API and each worker start their own. */
@Global()
@Module({
  providers: [{ provide: ERROR_REPORTER, inject: [ENV], useFactory: createErrorReporter }],
  exports: [ERROR_REPORTER],
})
export class ErrorsModule implements OnApplicationShutdown {
  constructor(@Inject(ERROR_REPORTER) private readonly reporter: ErrorReporter) {}

  onApplicationShutdown(): Promise<void> {
    return this.reporter.flush();
  }
}
