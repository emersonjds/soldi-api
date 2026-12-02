import type { CurrentUser } from "../../shared/auth/auth.ts";
import type { Database, Executor } from "../../shared/db/client.ts";
import { AppError, toAppError } from "../../shared/http/problem.ts";
import {
  checkName,
  checkPassword,
  displayName,
  dummyPasswordHash,
  hashPassword,
  hashToken,
  newSecret,
  normalizeEmail,
  SESSION_DAYS,
  trim,
  verifyPassword,
  wrongPassword,
} from "./domain.ts";
import * as repository from "./repository.ts";
import type { ChangePassword, SignIn, SignUp, UpdateMe } from "./schemas.ts";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

type SignedIn = { user: repository.User; session: string };

const startSession = async (db: Executor, userId: string): Promise<string> => {
  const token = newSecret();
  await repository.insertSession(db, userId, hashToken(token), new Date(Date.now() + SESSION_DAYS * ONE_DAY_MS));
  return token;
};

const emailTaken = (error: unknown): AppError => {
  const appError = toAppError(error);
  return appError.problem.status === 409
    ? AppError.conflict("email-taken", "An account with this email already exists.")
    : appError;
};

/** Creates the user and signs them in; settings and default categories come in the same transaction. */
export const signUp = async (db: Database, input: SignUp): Promise<SignedIn> => {
  const email = normalizeEmail(input.email);
  const name = displayName(input.name, email);
  checkPassword(input.password);
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (transaction) => {
    const user = await repository.insertUser(transaction, email, name, passwordHash).catch((error: unknown) => {
      throw emailTaken(error);
    });
    await repository.insertDefaultSettings(transaction, user.id);
    await repository.insertDefaultCategories(transaction, user.id);
    return { user, session: await startSession(transaction, user.id) };
  });
};

/** Unknown e-mail and wrong password give the same error after the same argon2 work. */
export const signIn = async (db: Database, input: SignIn): Promise<SignedIn> => {
  const found = await repository.findUserByEmail(db, trim(input.email).toLowerCase());
  const passwordMatches = await verifyPassword(input.password, found?.passwordHash ?? dummyPasswordHash());
  if (found === undefined || !passwordMatches) throw AppError.invalidCredentials();
  await repository.deleteExpiredSessions(db, found.user.id);
  return { user: found.user, session: await startSession(db, found.user.id) };
};

/** The device cookie `token` belongs to the account with this (normalized) e-mail. */
export const deviceIsTrusted = (db: Database, email: string, token: string): Promise<boolean> =>
  repository.deviceIsTrusted(db, email, hashToken(token));

/** A new device token for the user; only its hash is stored. */
export const trustDevice = async (db: Database, userId: string): Promise<string> => {
  const token = newSecret();
  await repository.insertTrustedDevice(db, userId, hashToken(token));
  return token;
};

/** Revokes the session that made the request; other devices stay signed in. */
export const signOut = (db: Database, user: CurrentUser): Promise<void> => repository.deleteSession(db, user);

/** Revokes every session of the user, this one included. */
export const signOutEverywhere = (db: Database, user: CurrentUser): Promise<void> =>
  db.transaction(async (transaction) => {
    await repository.deleteAllSessions(transaction, user.id);
    await repository.deleteTrustedDevices(transaction, user.id);
  });

export const updateMe = (db: Database, user: CurrentUser, input: UpdateMe): Promise<repository.User> =>
  repository.updateName(db, user.id, checkName(input.name));

/** Other devices are signed out; the session that made the request stays. */
export const changePassword = async (db: Database, user: CurrentUser, input: ChangePassword): Promise<void> => {
  checkPassword(input.new_password);
  const storedHash = await repository.findPasswordHash(db, user.id);
  if (!(await verifyPassword(input.current_password, storedHash ?? dummyPasswordHash()))) throw wrongPassword();
  const passwordHash = await hashPassword(input.new_password);
  await db.transaction(async (transaction) => {
    if (!(await repository.updatePasswordHash(transaction, user.id, storedHash, passwordHash))) throw wrongPassword();
    await repository.deleteOtherSessions(transaction, user);
    await repository.deletePasswordResets(transaction, user.id);
    await repository.deleteTrustedDevices(transaction, user.id);
  });
};

export const me = (db: Database, user: CurrentUser): Promise<repository.User> => repository.findUser(db, user.id);

export const markTourSeen = (db: Database, user: CurrentUser): Promise<void> => repository.markTourSeen(db, user.id);
