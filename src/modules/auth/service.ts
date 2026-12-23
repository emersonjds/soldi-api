import type { FastifyBaseLogger } from "fastify";

import type { CurrentUser } from "../../shared/auth/auth.ts";
import type { Database, Executor } from "../../shared/db/client.ts";
import { AppError, toAppError, trim } from "../../shared/http/problem.ts";
import { type Limiter, spendsVerificationMail } from "../../shared/limits/limits.ts";
import { type Mailer, sendEmailVerification, sendPasswordReset, sendWelcome } from "../../shared/mail/mail.ts";
import {
  checkName,
  checkPassword,
  displayName,
  dummyPasswordHash,
  emailAlreadyVerified,
  hashPassword,
  hashToken,
  invalidResetLink,
  invalidVerificationLink,
  newResetToken,
  newSecret,
  normalizeEmail,
  SESSION_DAYS,
  verifyPassword,
  wrongPassword,
} from "./domain.ts";
import * as repository from "./repository.ts";
import type {
  ChangePassword,
  ConfirmEmailVerification,
  ConfirmPasswordReset,
  DeleteAccount,
  SignIn,
  SignUp,
  UpdateMe,
  User,
} from "./schemas.ts";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

type SignedIn = { user: User; session: string };

const sessionEnd = (): Date => new Date(Date.now() + SESSION_DAYS * ONE_DAY_MS);

const emailTaken = (error: unknown): AppError => {
  const appError = toAppError(error);
  return appError.problem.status === 409
    ? AppError.conflict("email-taken", "An account with this email already exists.")
    : appError;
};

export const signUp = async (db: Database, input: SignUp): Promise<SignedIn & { verificationToken: string }> => {
  const email = normalizeEmail(input.email);
  const name = displayName(input.name, email);
  checkPassword(input.password);
  const passwordHash = await hashPassword(input.password);
  const verificationToken = newResetToken();
  return db.transaction(async (transaction) => {
    const user = await repository.insertUser(transaction, email, name, passwordHash).catch((error: unknown) => {
      throw emailTaken(error);
    });
    await repository.insertDefaultSettings(transaction, user.id);
    await repository.insertDefaultCategories(transaction, user.id);
    await repository.insertEmailVerification(transaction, user.id, hashToken(verificationToken));
    const session = newSecret();
    await repository.insertSession(transaction, user.id, hashToken(session), sessionEnd());
    return { user, session, verificationToken };
  });
};

/** After the response. */
export const mailWelcome = async (
  limiter: Limiter,
  mailer: Mailer,
  publicUrl: string,
  log: FastifyBaseLogger,
  email: string,
  verificationToken: string,
): Promise<void> => {
  if (!spendsVerificationMail(limiter, email)) return;
  const link = `${publicUrl}/verificar-email#token=${verificationToken}`;
  await sendWelcome(mailer, log, email, link).catch((error: unknown) => {
    throw AppError.internal("mail", error);
  });
};

/** Unknown e-mail and wrong password give the same error after the same argon2 work. */
export const signIn = async (db: Database, input: SignIn): Promise<SignedIn> => {
  const found = await repository.findUserByEmail(db, trim(input.email).toLowerCase());
  const passwordMatches = await verifyPassword(input.password, found?.passwordHash ?? dummyPasswordHash());
  if (found === undefined || !passwordMatches) throw AppError.invalidCredentials();
  await repository.deleteExpiredSessions(db, found.user.id);
  const session = newSecret();
  const { user, passwordHash } = found;
  if (!(await repository.insertSessionIfHash(db, user.id, hashToken(session), sessionEnd(), passwordHash))) {
    throw AppError.invalidCredentials();
  }
  return { user, session };
};

export const deviceIsTrusted = (db: Database, email: string, token: string): Promise<boolean> =>
  repository.deviceIsTrusted(db, email, hashToken(token));

export const trustDevice = async (db: Executor, userId: string): Promise<string> => {
  const token = newSecret();
  await repository.insertTrustedDevice(db, userId, hashToken(token));
  return token;
};

export const signOut = (db: Database, user: CurrentUser): Promise<void> => repository.deleteSession(db, user);

export const signOutEverywhere = (db: Database, user: CurrentUser): Promise<void> =>
  db.transaction(async (transaction) => {
    await repository.deleteAllSessions(transaction, user.id);
    await repository.deleteTrustedDevices(transaction, user.id);
  });

export const updateMe = (db: Database, user: CurrentUser, input: UpdateMe): Promise<User> =>
  repository.updateName(db, user.id, checkName(input.name));

/** The new token trusts the device that changed it; every other one is forgotten. */
export const changePassword = async (db: Database, user: CurrentUser, input: ChangePassword): Promise<string> => {
  checkPassword(input.new_password);
  const storedHash = await repository.findPasswordHash(db, user.id);
  if (!(await verifyPassword(input.current_password, storedHash ?? dummyPasswordHash()))) throw wrongPassword();
  const passwordHash = await hashPassword(input.new_password);
  return db.transaction(async (transaction) => {
    if (!(await repository.updatePasswordHash(transaction, user.id, storedHash, passwordHash))) throw wrongPassword();
    await repository.deleteOtherSessions(transaction, user);
    await repository.deletePasswordResets(transaction, user.id);
    await repository.deleteTrustedDevices(transaction, user.id);
    return trustDevice(transaction, user.id);
  });
};

export const deleteAccount = async (db: Database, user: CurrentUser, input: DeleteAccount): Promise<void> => {
  const storedHash = await repository.findPasswordHash(db, user.id);
  if (!(await verifyPassword(input.password, storedHash ?? dummyPasswordHash()))) throw wrongPassword();
  if (!(await repository.deleteUser(db, user.id, storedHash))) throw wrongPassword();
};

/** After the response: a link issued in the last 15 minutes stays the only one, so an account gets at most 4 mails an hour. */
export const requestPasswordReset = async (
  db: Database,
  mailer: Mailer,
  publicUrl: string,
  log: FastifyBaseLogger,
  input: string,
): Promise<void> => {
  let email: string;
  try {
    email = normalizeEmail(input);
  } catch {
    return;
  }
  const issued = await db.transaction(async (transaction) => {
    const found = await repository.findUserByEmail(transaction, email);
    if (found === undefined) return undefined;
    await repository.lockPasswordResets(transaction, found.user.id);
    if (await repository.hasRecentPasswordReset(transaction, found.user.id)) return undefined;
    const token = newResetToken();
    await repository.deletePasswordResets(transaction, found.user.id);
    await repository.insertPasswordReset(transaction, found.user.id, hashToken(token));
    return { user: found.user, token };
  });
  if (issued === undefined) return;
  const link = `${publicUrl}/redefinir-senha#token=${issued.token}`;
  await sendPasswordReset(mailer, log, issued.user.email, link).catch((error: unknown) => {
    throw AppError.internal("mail", error);
  });
};

/** The new token trusts the device that followed the link; every other one is forgotten. */
export const confirmPasswordReset = async (db: Database, input: ConfirmPasswordReset): Promise<string> => {
  checkPassword(input.new_password);
  const tokenHash = hashToken(input.token);
  if (!(await repository.passwordResetIsLive(db, tokenHash))) throw invalidResetLink();
  const passwordHash = await hashPassword(input.new_password);
  return db.transaction(async (transaction) => {
    const userId = await repository.takePasswordReset(transaction, tokenHash);
    if (userId === undefined) throw invalidResetLink();
    await repository.setPasswordHash(transaction, userId, passwordHash);
    await repository.markEmailVerified(transaction, userId);
    await repository.deleteAllSessions(transaction, userId);
    await repository.deletePasswordResets(transaction, userId);
    await repository.deleteEmailVerifications(transaction, userId);
    await repository.deleteTrustedDevices(transaction, userId);
    return trustDevice(transaction, userId);
  });
};

/** Runs before the request is answered, so an already verified e-mail gets the 422. */
export const checkUnverified = async (db: Database, user: CurrentUser): Promise<void> => {
  if (await repository.emailVerified(db, user.id)) throw emailAlreadyVerified();
};

/** After the response; a skipped mail leaves the last link live. */
export const requestEmailVerification = async (
  db: Database,
  limiter: Limiter,
  mailer: Mailer,
  publicUrl: string,
  log: FastifyBaseLogger,
  user: CurrentUser,
): Promise<void> => {
  const { email } = await repository.findUser(db, user.id);
  if (!spendsVerificationMail(limiter, email)) return;
  const token = newResetToken();
  await db.transaction(async (transaction) => {
    await repository.lockEmailVerifications(transaction, user.id);
    await repository.deleteEmailVerifications(transaction, user.id);
    await repository.insertEmailVerification(transaction, user.id, hashToken(token));
  });
  const link = `${publicUrl}/verificar-email#token=${token}`;
  await sendEmailVerification(mailer, log, email, link).catch((error: unknown) => {
    throw AppError.internal("mail", error);
  });
};

/** Signs nobody in and ends no session. */
export const confirmEmailVerification = (db: Database, input: ConfirmEmailVerification): Promise<void> =>
  db.transaction(async (transaction) => {
    const userId = await repository.takeEmailVerification(transaction, hashToken(input.token));
    if (userId === undefined) throw invalidVerificationLink();
    await repository.markEmailVerified(transaction, userId);
    await repository.deleteEmailVerifications(transaction, userId);
  });

export const me = (db: Database, user: CurrentUser): Promise<User> => repository.findUser(db, user.id);

export const markTourSeen = (db: Database, user: CurrentUser): Promise<void> => repository.markTourSeen(db, user.id);
