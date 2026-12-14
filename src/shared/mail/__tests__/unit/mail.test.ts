import Fastify from "fastify";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../../../../test/msw.ts";
import {
  emailVerification,
  type Mailer,
  mailerFromEnv,
  passwordReset,
  publicUrl,
  RESEND_URL,
  recordingMailer,
  sendEmailVerification,
  sendPasswordReset,
  sendWelcome,
  sentMessages,
  track,
  welcome,
} from "../../mail.ts";

const capturedLog = () => {
  const lines: string[] = [];
  const app = Fastify({ logger: { stream: { write: (line: string) => lines.push(line) } } });
  return { log: app.log, text: () => lines.join("") };
};

const LOG_MAILER: Mailer = { kind: "log" };

describe("mail", () => {
  it("the_reset_message_carries_the_link_and_escapes_the_name_in_html", () => {
    const link = "https://getsoldi.app/redefinir-senha?token=abc";

    const message = passwordReset("ana@example.com", '<Ana & "Bia">', link);

    expect(message.to).toBe("ana@example.com");
    expect(message.subject).toBe("Redefinir sua senha do Soldi");
    expect(message.text).toBe(
      'Olá, <Ana & "Bia">.\n\n' +
        "Recebemos um pedido para redefinir a senha da sua conta no Soldi. Use o link abaixo em até 1 hora:\n\n" +
        "https://getsoldi.app/redefinir-senha?token=abc\n\n" +
        "Se não foi você, ignore este e-mail; sua senha continua a mesma.\n",
    );
    expect(message.html).toContain("Olá, &lt;Ana &amp; &quot;Bia&quot;&gt;.");
    expect(message.html).toContain(`<a href="${link}">${link}</a>`);
    expect(message.html).not.toContain("<Ana");
  });

  it("the_verification_message_carries_the_escaped_link_and_no_name", () => {
    const link = "https://getsoldi.app/verificar-email#token=abc&x";

    const message = emailVerification("ana@example.com", link);

    expect(message.to).toBe("ana@example.com");
    expect(message.subject).toBe("Confirme seu e-mail no Soldi");
    expect(message.text).toBe(
      "Olá!\n\n" +
        "Confirme que este e-mail é seu para concluir a verificação da sua conta no Soldi. Use o link abaixo em até 24 horas:\n\n" +
        "https://getsoldi.app/verificar-email#token=abc&x\n\n" +
        "Se não foi você, ignore este e-mail.\n",
    );
    expect(message.html.startsWith("<p>Olá!</p>")).toBe(true);
    const htmlLink = "https://getsoldi.app/verificar-email#token=abc&amp;x";
    expect(message.html).toContain(`<a href="${htmlLink}">${htmlLink}</a>`);
  });

  it("the_welcome_message_carries_the_escaped_confirmation_link_and_no_name", () => {
    const link = "https://getsoldi.app/verificar-email#token=abc&x";

    const message = welcome("ana@example.com", link);

    expect(message.to).toBe("ana@example.com");
    expect(message.subject).toBe("Sua conta no Soldi foi criada");
    expect(message.text).toBe(
      "Boas-vindas ao Soldi!\n\n" +
        "Sua conta foi criada com este e-mail. Para proteger seu acesso, confirme o endereço no botão abaixo.\n\n" +
        "Confirmar meu e-mail: https://getsoldi.app/verificar-email#token=abc&x\n\n" +
        "Use o link em até 24 horas.\n\n" +
        "Depois é só lançar o que entra e o que sai para ver como seu mês vai fechar.\n\n" +
        "Se não foi você que criou esta conta, ignore este e-mail.\n",
    );
    const htmlLink = "https://getsoldi.app/verificar-email#token=abc&amp;x";
    expect(message.html).toBe(
      "<p>Boas-vindas ao Soldi!</p>" +
        "<p>Sua conta foi criada com este e-mail. Para proteger seu acesso, confirme o endereço no botão abaixo.</p>" +
        `<p><a href="${htmlLink}">Confirmar meu e-mail</a></p>` +
        "<p>Use o link em até 24 horas.</p>" +
        "<p>Depois é só lançar o que entra e o que sai para ver como seu mês vai fechar.</p>" +
        "<p>Se não foi você que criou esta conta, ignore este e-mail.</p>",
    );
  });

  it("without_a_key_the_welcome_link_goes_to_the_log_without_the_address", async () => {
    const { log, text } = capturedLog();

    await sendWelcome(LOG_MAILER, log, "ana@example.com", "http://x/verificar-email#token=t");

    expect(text()).toContain("welcome link for a user");
    expect(text()).toContain("http://x/verificar-email#token=t");
    expect(text()).not.toContain("ana@example.com");
  });

  it("without_a_key_the_verification_link_goes_to_the_log_without_the_address", async () => {
    const { log, text } = capturedLog();

    await sendEmailVerification(LOG_MAILER, log, "ana@example.com", "http://x/verificar-email#token=t");

    expect(text()).toContain("email verification link for a user");
    expect(text()).toContain("http://x/verificar-email#token=t");
    expect(text()).not.toContain("ana@example.com");
  });

  it("without_a_key_the_link_goes_to_the_log_without_the_address", async () => {
    const { log, text } = capturedLog();

    await sendPasswordReset(LOG_MAILER, log, "ana@example.com", "Ana", "http://x/redefinir-senha?token=t");

    expect(text()).toContain("password reset link for a user");
    expect(text()).toContain("http://x/redefinir-senha?token=t");
    expect(text()).not.toContain("ana@example.com");
  });

  it("the_resend_request_posts_json_with_the_bearer_key", async () => {
    const requests: Request[] = [];
    server.use(
      http.post(RESEND_URL, ({ request }) => {
        requests.push(request);
        return HttpResponse.json({ id: "sent" });
      }),
    );
    const message = passwordReset("ana@example.com", "Ana", "http://x/y");
    const mailer: Mailer = { kind: "resend", apiKey: "re_key", from: "Soldi <a@b.c>" };

    await sendPasswordReset(mailer, capturedLog().log, "ana@example.com", "Ana", "http://x/y");

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("https://api.resend.com/emails");
    expect(request?.headers.get("authorization")).toBe("Bearer re_key");
    expect(request?.headers.get("content-type")).toBe("application/json");
    expect(await request?.json()).toEqual({
      from: "Soldi <a@b.c>",
      to: "ana@example.com",
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  });

  it("a_resend_answer_out_of_the_2xx_range_fails_the_delivery", async () => {
    server.use(http.post(RESEND_URL, () => new HttpResponse(null, { status: 422 })));
    const mailer: Mailer = { kind: "resend", apiKey: "re_key", from: "Soldi <a@b.c>" };

    await expect(sendEmailVerification(mailer, capturedLog().log, "ana@example.com", "http://x")).rejects.toThrow(
      "422",
    );
  });

  it("a_resend_mailer_builds", () => {
    expect(mailerFromEnv("re_key", "Soldi <a@b.c>", "http://localhost:8080")).toMatchObject({ kind: "resend" });
  });

  it("a_key_sends_through_resend_with_the_default_or_given_sender", () => {
    const url = "https://getsoldi.app";
    expect(mailerFromEnv("re_key", undefined, url)).toEqual({
      kind: "resend",
      apiKey: "re_key",
      from: "Soldi <nao-responda@getsoldi.app>",
    });
    expect(mailerFromEnv("re_key", "Soldi <a@b.c>", url)).toEqual({
      kind: "resend",
      apiKey: "re_key",
      from: "Soldi <a@b.c>",
    });
  });

  it("a_blank_key_or_sender_refuses_to_start", () => {
    const cases: [string, string | undefined][] = [
      [" ", undefined],
      ["", undefined],
      ["re_key", ""],
      ["re_key", " \t"],
    ];
    for (const [key, from] of cases) {
      expect(() => mailerFromEnv(key, from, "http://localhost:8080"), `${key} ${from}`).toThrow();
    }
  });

  it("no_key_logs_only_on_a_local_url", () => {
    for (const url of ["http://localhost:8080", "http://127.0.0.1:3000"]) {
      expect(mailerFromEnv(undefined, undefined, url), url).toEqual({ kind: "log" });
    }
    for (const url of [
      "https://getsoldi.app",
      "http://getsoldi.app",
      "https://localhost",
      "http://localhost.evil.tld",
      "http://127.0.0.1.evil.tld",
      "http://localhost@evil.tld",
      "http://localhostevil.tld",
      "not a url",
    ]) {
      expect(() => mailerFromEnv(undefined, undefined, url), url).toThrow(`RESEND_API_KEY is required for ${url}`);
    }
  });

  it("a_local_run_defaults_the_public_url_and_a_hosted_one_must_name_it", () => {
    expect(publicUrl(undefined, false)).toBe("http://localhost:8080");
    const required = "SOLDI_PUBLIC_URL is required when PORT or RAILWAY_ENVIRONMENT is set";
    expect(() => publicUrl(undefined, true)).toThrow(required);
    expect(() => publicUrl(" ", true)).toThrow(required);
    expect(publicUrl("https://getsoldi.app/", true)).toBe("https://getsoldi.app");
    expect(publicUrl("http://localhost:3000", false)).toBe("http://localhost:3000");
  });

  it("the_recording_mailer_waits_for_tracked_tasks_before_answering", async () => {
    const mailer = recordingMailer();
    const { log } = capturedLog();
    track(
      mailer,
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        await sendPasswordReset(mailer, log, "ana@example.com", "Ana", "http://x");
      })(),
    );
    track(LOG_MAILER, Promise.resolve());

    const sent = await sentMessages(mailer);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("ana@example.com");
  });
});
