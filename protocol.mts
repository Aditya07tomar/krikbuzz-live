import { z } from 'zod';

const email = z.string().trim().min(3).max(254);
const password = z.string().min(1).max(160);
const name = z.string().trim().min(1).max(40);
const code = z.string().regex(/^\d{6}$/);
const empty = z.strictObject({});

export const matchId = z.string().regex(/^espn-\d{1,12}-\d{1,12}$/);
export const realWebSocket = z.strictObject({
  matchId,
  since: z.string().regex(/^\d+$/).refine(value => Number.isSafeInteger(Number(value))).optional()
});
export const actionSchemas = {
  signup: z.strictObject({ email, password, name: name.optional(), username: name.optional() })
    .refine(data => Boolean(data.name ?? data.username)),
  login: z.strictObject({ email, password }),
  'resend-otp': z.strictObject({ email }),
  'password-reset': z.strictObject({ email }),
  'verify-otp': z.strictObject({ email, code }),
  'reset-password': z.strictObject({ email, code, password }),
  refresh: empty,
  logout: empty,
  predictions: z.strictObject({ innings: z.number().int().positive(), over: z.number().int().positive(), bucket: z.enum(['0-5','6-10','11+']) }),
  chat: z.strictObject({ text: z.string().trim().min(1).max(300) }),
  ask: z.strictObject({ question: z.string().trim().min(2).max(250) }),
  reactions: z.strictObject({ emoji: z.enum(['🔥','🏏','🤯','👏']) }),
  activity: z.strictObject({ matchId, token: z.string().regex(/^[\da-f]+$/i).min(16).max(512) })
} as const;

export function validFields(action: string, input: unknown): boolean {
  if (!Object.hasOwn(actionSchemas, action)) return false;
  return actionSchemas[action as keyof typeof actionSchemas].safeParse(input).success;
}

export const productionSettings = z.object({
  FRONTEND_URL: z.url().refine(value => {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  }),
  OTP_SECRET: z.string().min(32).refine(value => new Set(value).size >= 12),
  RESEND_API_KEY: z.string().min(10).optional(),
  BREVO_API_KEY: z.string().min(10).optional(),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.string().regex(/^\d{1,5}$/).optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  OTP_FROM: z.string().min(5).max(254).optional(),
  EMAIL_SIGNUP_DISABLED: z.enum(['0','1']).optional(),
  REVIEWER_EMAIL: z.email().optional(),
  REVIEWER_PASSWORD: z.string().min(14).max(160).optional(),
  REDIS_URL: z.url().refine(value => /^rediss?:\/\//.test(value)),
  DB_PATH: z.string().min(1).refine(value => value !== ':memory:').optional(),
  DATABASE_URL: z.url().refine(value => /^postgres(?:ql)?:\/\//.test(value)).optional(),
  ENABLE_DEMO: z.string().optional().refine(value => value !== '1')
}).refine(env => Boolean(env.DATABASE_URL || env.DB_PATH), { path: ['DATABASE_URL'], message: 'Configure durable storage.' })
  .refine(env => env.EMAIL_SIGNUP_DISABLED === '1' ? Boolean(env.REVIEWER_EMAIL && env.REVIEWER_PASSWORD) :
    Boolean(env.OTP_FROM && (env.RESEND_API_KEY || env.BREVO_API_KEY || env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD)),
    { path: ['OTP_FROM'], message: 'Configure a mail transport or explicitly configure a reviewer deployment.' });
