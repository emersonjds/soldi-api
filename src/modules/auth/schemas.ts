import { z } from "zod";

export const signUpBody = z.strictObject({
  email: z.string(),
  name: z.string().nullable().optional(),
  password: z.string(),
});

export const signInBody = z.strictObject({ email: z.string(), password: z.string() });

export const updateMeBody = z.strictObject({ name: z.string() });

export const changePasswordBody = z.strictObject({ current_password: z.string(), new_password: z.string() });

export const deleteAccountBody = z.strictObject({ password: z.string() });

export const requestPasswordResetBody = z.strictObject({ email: z.string() });

export const confirmPasswordResetBody = z.strictObject({ token: z.string(), new_password: z.string() });

export const confirmEmailVerificationBody = z.strictObject({ token: z.string() });

export const userResponse = z.object({
  // The Rust contract states the format without a pattern; `z.uuid()` would add one.
  id: z.string().meta({ format: "uuid" }),
  email: z.string(),
  name: z.string(),
  onboarded: z.boolean(),
  tour_seen: z.boolean(),
  email_verified: z.boolean(),
});

export type User = z.infer<typeof userResponse>;

export const noContent = z.null();

/** An empty body; `null` would be serialized for any status but 204. */
export const accepted = z.undefined();

export type SignUp = z.infer<typeof signUpBody>;
export type SignIn = z.infer<typeof signInBody>;
export type UpdateMe = z.infer<typeof updateMeBody>;
export type ChangePassword = z.infer<typeof changePasswordBody>;
export type DeleteAccount = z.infer<typeof deleteAccountBody>;
export type ConfirmPasswordReset = z.infer<typeof confirmPasswordResetBody>;
export type ConfirmEmailVerification = z.infer<typeof confirmEmailVerificationBody>;
