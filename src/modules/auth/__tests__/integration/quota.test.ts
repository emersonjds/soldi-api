import { describe, expect, it } from "vitest";

import { PASSWORD, useAuthApp } from "../../../../../test/harness.ts";

const { send, anotherUser, signIn } = useAuthApp();

describe("write budget", () => {
  it("sign_out_password_change_and_deletion_skip_the_spent_write_budget", async () => {
    const ana = await anotherUser("ana@example.com");
    const [otherStatus, other] = await signIn("ana@example.com", PASSWORD);
    expect(otherStatus).toBe(200);
    for (let write = 0; write < 120; write += 1) {
      await ana.post("/api/me/tour-seen", {});
    }
    expect((await ana.post("/api/me/tour-seen", {})).status).toBe(429);

    const signedOut = await other.post("/api/auth/sign-out", {});
    expect(signedOut.status, JSON.stringify(signedOut.body)).toBe(204);
    const changed = { current_password: PASSWORD, new_password: "new horse battery" };
    const passwordChanged = await ana.post("/api/me/password", changed);
    expect(passwordChanged.status, JSON.stringify(passwordChanged.body)).toBe(204);
    const signedOutEverywhere = await ana.post("/api/auth/sign-out-everywhere", {});
    expect(signedOutEverywhere.status, JSON.stringify(signedOutEverywhere.body)).toBe(204);
    const [againStatus, again] = await signIn("ana@example.com", "new horse battery");
    expect(againStatus).toBe(200);
    const deleted = await send({
      method: "DELETE",
      url: "/api/me",
      headers: { cookie: again.cookie ?? "" },
      payload: { password: "new horse battery" },
    });
    expect(deleted.statusCode).toBe(204);
  });
});
