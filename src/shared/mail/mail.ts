import type { FastifyBaseLogger } from "fastify";

export const RESEND_URL = "https://api.resend.com/emails";

export type Message = { to: string; subject: string; text: string; html: string };

export type RecordingMailer = { kind: "recording"; sent: Message[]; tasks: Promise<void>[] };

/** `log` has no `RESEND_API_KEY` (local runs): the link goes to the log, the address does not. */
export type Mailer = { kind: "log" } | { kind: "resend"; apiKey: string; from: string } | RecordingMailer;

export const recordingMailer = (): RecordingMailer => ({ kind: "recording", sent: [], tasks: [] });

export const sentMessages = async (mailer: RecordingMailer): Promise<Message[]> => {
  await Promise.allSettled(mailer.tasks.splice(0));
  return [...mailer.sent];
};

export const track = (mailer: Mailer, task: Promise<void>): void => {
  if (mailer.kind === "recording") mailer.tasks.push(task);
};

/** A hosted run (`PORT` or `RAILWAY_ENVIRONMENT` set) must name its public URL; a local one defaults to `http://localhost:8080`. */
export const publicUrl = (explicit: string | undefined, hosted: boolean): string => {
  const url = explicit?.trim();
  if (url) {
    let end = url.length;
    while (url.charAt(end - 1) === "/") end -= 1;
    return url.slice(0, end);
  }
  if (hosted) throw new Error("SOLDI_PUBLIC_URL is required when PORT or RAILWAY_ENVIRONMENT is set");
  return "http://localhost:8080";
};

/** Fails closed: a blank setting or a missing key outside a local URL stops the server. */
export const mailerFromEnv = (apiKey: string | undefined, from: string | undefined, url: string): Mailer => {
  if (apiKey === undefined) {
    const parsed = URL.parse(url);
    const local = parsed?.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
    if (local) return { kind: "log" };
    throw new Error(`RESEND_API_KEY is required for ${url}`);
  }
  if (!apiKey.trim()) throw new Error("RESEND_API_KEY is blank");
  const sender = from ?? "Soldi <nao-responda@getsoldi.app>";
  if (!sender.trim()) throw new Error("SOLDI_MAIL_FROM is blank");
  return { kind: "resend", apiKey, from: sender };
};

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** No name: the account owner chose it and the address may be someone else's. */
export const passwordReset = (to: string, link: string): Message => {
  const intro = "Recebemos um pedido para redefinir a senha da sua conta no Soldi. Use o link abaixo em até 1 hora:";
  const outro = "Se não foi você, ignore este e-mail; sua senha continua a mesma.";
  const htmlLink = escapeHtml(link);
  return {
    to,
    subject: "Redefinir sua senha do Soldi",
    text: `Olá!\n\n${intro}\n\n${link}\n\n${outro}\n`,
    html: `<p>Olá!</p><p>${intro}</p><p><a href="${htmlLink}">${htmlLink}</a></p><p>${outro}</p>`,
  };
};

/** No name: the account owner chose it and the address may be someone else's. */
export const emailVerification = (to: string, link: string): Message => {
  const intro =
    "Confirme que este e-mail é seu para concluir a verificação da sua conta no Soldi. Use o link abaixo em até 24 horas:";
  const outro = "Se não foi você, ignore este e-mail.";
  const htmlLink = escapeHtml(link);
  return {
    to,
    subject: "Confirme seu e-mail no Soldi",
    text: `Olá!\n\n${intro}\n\n${link}\n\n${outro}\n`,
    html: `<p>Olá!</p><p>${intro}</p><p><a href="${htmlLink}">${htmlLink}</a></p><p>${outro}</p>`,
  };
};

/** Sign-up's only mail; it carries the e-mail verification link. */
export const welcome = (to: string, link: string): Message => {
  const greeting = "Boas-vindas ao Soldi!";
  const intro = "Sua conta foi criada com este e-mail. Para proteger seu acesso, confirme o endereço no botão abaixo.";
  const label = "Confirmar meu e-mail";
  const expiry = "Use o link em até 24 horas.";
  const next = "Depois é só lançar o que entra e o que sai para ver como seu mês vai fechar.";
  const outro = "Se não foi você que criou esta conta, ignore este e-mail.";
  const htmlLink = escapeHtml(link);
  return {
    to,
    subject: "Sua conta no Soldi foi criada",
    text: `${greeting}\n\n${intro}\n\n${label}: ${link}\n\n${expiry}\n\n${next}\n\n${outro}\n`,
    html: `<p>${greeting}</p><p>${intro}</p><p><a href="${htmlLink}">${label}</a></p><p>${expiry}</p><p>${next}</p><p>${outro}</p>`,
  };
};

const deliver = async (
  mailer: Mailer,
  log: FastifyBaseLogger,
  message: Message,
  logMessage: string,
  link: string,
): Promise<void> => {
  if (mailer.kind === "log") {
    log.info({ link }, logMessage);
    return;
  }
  if (mailer.kind === "recording") {
    mailer.sent.push(message);
    return;
  }
  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${mailer.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: mailer.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP status ${response.status} from ${RESEND_URL}`), {
      code: `HTTP_${response.status}`,
    });
  }
};

export const sendPasswordReset = (mailer: Mailer, log: FastifyBaseLogger, to: string, link: string): Promise<void> =>
  deliver(mailer, log, passwordReset(to, link), "password reset link for a user", link);

export const sendEmailVerification = (
  mailer: Mailer,
  log: FastifyBaseLogger,
  to: string,
  link: string,
): Promise<void> => deliver(mailer, log, emailVerification(to, link), "email verification link for a user", link);

export const sendWelcome = (mailer: Mailer, log: FastifyBaseLogger, to: string, link: string): Promise<void> =>
  deliver(mailer, log, welcome(to, link), "welcome link for a user", link);
