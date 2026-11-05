import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import type { User } from '../shared/api.js';

/** An error whose message is safe to show to the user. */
export class HttpError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Not found') => new HttpError(404, what);
export const forbidden = (message = 'Not allowed.') =>
  new HttpError(403, message);

/** Hono environment for authenticated routes. */
export interface AppEnv {
  Variables: { user: User };
}

/** Parses a JSON request body, throwing a 400 with the first issue. */
export async function readJson<T extends z.ZodType>(
  context: Context,
  schema: T,
): Promise<z.infer<T>> {
  let body: unknown;
  try {
    body = await context.req.json();
  } catch {
    throw new HttpError(400, 'Expected a JSON body.');
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path.join('.');
    throw new HttpError(
      400,
      field ? `${field}: ${issue?.message}` : (issue?.message ?? 'Invalid'),
    );
  }
  return result.data;
}

export function requireOwner(user: User) {
  if (user.role !== 'owner') throw forbidden('Only the owner can do this.');
}
