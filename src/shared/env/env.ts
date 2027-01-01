import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(8080),
  SENTRY_DSN: z.string().optional(),
  RAILWAY_ENVIRONMENT_NAME: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  SOLDI_MAIL_FROM: z.string().optional(),
  SOLDI_PUBLIC_URL: z.string().optional(),
  SOLDI_OWNER_EMAIL: z.string().trim().optional(),
});

export type Env = z.infer<typeof envSchema>;

export const parseEnv = (source: NodeJS.ProcessEnv): Env => envSchema.parse(source);
