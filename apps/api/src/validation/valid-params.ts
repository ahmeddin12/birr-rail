import { Body, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ZodValidationPipe } from './zod-validation.pipe.js';

// One schema per parameter, used twice: the pipe validates against it, and the OpenAPI document
// shows it. So the document cannot describe a request the API would reject, or the reverse.

/** The request body, parsed with schema. */
export const ValidBody = (schema: z.ZodType): ParameterDecorator =>
  Body({ schema, pipes: [new ZodValidationPipe(schema)] });

/** The query string, parsed with schema. */
export const ValidQuery = (schema: z.ZodType): ParameterDecorator =>
  Query({ schema, pipes: [new ZodValidationPipe(schema)] });
