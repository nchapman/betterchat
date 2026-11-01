import { z } from 'zod';

const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[a-zA-Z0-9_-]+$/, 'Use letters, numbers, underscores, or hyphens');
const passwordSchema = z.string().min(12).max(256);

export const setupOwnerSchema = z.object({
  setupToken: z.string().min(32).max(256),
  username: usernameSchema,
  displayName: z.string().trim().min(1).max(80),
  password: passwordSchema,
});
export const loginSchema = z.object({
  username: usernameSchema,
  password: z.string().min(1).max(256),
});
export const userSchema = z.object({
  id: z.uuid(),
  username: usernameSchema,
  displayName: z.string(),
  role: z.enum(['owner', 'member']),
  mustChangePassword: z.boolean(),
});
export const authSessionSchema = z.object({
  user: userSchema,
  csrfToken: z.string().min(32),
});
export const authResponseSchema = authSessionSchema.extend({
  sessionToken: z.string().min(32).optional(),
});
export const authStatusSchema = z.object({
  setupRequired: z.boolean(),
});

export type User = z.infer<typeof userSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
