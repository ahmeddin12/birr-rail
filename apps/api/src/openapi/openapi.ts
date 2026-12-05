import { apiErrorBodySchema } from '@birr-rail/shared';
import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  type OpenAPIObject,
  type SchemaObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { z } from 'zod';

export const DOCS_PATH = 'docs';
export const OPENAPI_JSON_PATH = 'docs/openapi.json';

const TITLE = 'Birr Rail API (sandbox)';

const DESCRIPTION = [
  '**Sandbox only.** Birr Rail is a portfolio project. It never holds or moves real money, never',
  'handles card data, and refuses live provider keys. It makes no claim of licensing or',
  'regulatory compliance.',
  '',
  'Amounts are integers in santim (1 birr = 100 santim). Every request that creates something',
  'needs an `Idempotency-Key` header: reuse it when you retry, and the retry returns the first',
  'result instead of creating a second object. Lists are cursor pages, newest first.',
  '',
  'Guides (quickstart, webhooks, idempotency, error codes, testing with the Sandbox provider):',
  'https://github.com/ahmeddin12/birr-rail/tree/main/docs',
].join('\n');

/** Routes anyone may call without an API key. */
const PUBLIC_PATHS = new Set(['/health', '/ready']);

const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;

/**
 * Every operation can fail with the same error body, so it is documented once, as each
 * operation's default response, rather than on every route by hand.
 */
function withErrorsAndAuth(document: OpenAPIObject): OpenAPIObject {
  const errorSchema = z.toJSONSchema(apiErrorBodySchema, { target: 'openapi-3.0' });
  document.components = {
    ...document.components,
    schemas: {
      ...document.components?.schemas,
      // JSON Schema allows true/false as schemas, which OpenAPI 3.0 does not; zod's openapi-3.0
      // target never emits them, so the shapes agree even though the types cannot say so.
      Error: errorSchema as SchemaObject,
    },
  };
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (operation === undefined) continue;
      operation.responses.default ??= {
        description:
          'An error. Branch on error.code, and quote error.request_id when reporting a problem.',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      };
      if (PUBLIC_PATHS.has(path)) operation.security = [];
    }
  }
  return document;
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle(TITLE)
    .setDescription(DESCRIPTION)
    .setVersion('v1')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'API key',
        description: 'An API key: brk_test_…',
      },
      'api_key',
    )
    .addSecurityRequirements('api_key')
    .build();
  return withErrorsAndAuth(SwaggerModule.createDocument(app, config));
}

/**
 * Serves the document at /docs/openapi.json and a browsable version at /docs. Both are public:
 * guards do not run for them, and they show nothing that the source code does not.
 */
export function setUpOpenApi(app: INestApplication): void {
  SwaggerModule.setup(DOCS_PATH, app, () => buildOpenApiDocument(app), {
    jsonDocumentUrl: OPENAPI_JSON_PATH,
    raw: ['json'],
    customSiteTitle: TITLE,
  });
}
