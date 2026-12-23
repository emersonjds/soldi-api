import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { jsonRequest, PASSWORD, useApp } from "../../../../../test/harness.ts";
import { WRITES_USER } from "../../../../shared/limits/limits.ts";

const { db, send, anotherUser } = useApp();

const CONSENTS = "/api/me/consents";
const RESEARCH = "/api/me/consents/research";
const NEVER_DECIDED = { research: { granted: false, policy_version: null, decided_at: null } };

const decided = (granted: boolean, policyVersion: string) => ({
  research: {
    granted,
    policy_version: policyVersion,
    decided_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  },
});

const history = async () =>
  (
    await db().execute<{ email: string; purpose: string; granted: boolean; policy_version: string }>(sql`
      SELECT u.email, c.purpose, c.granted, c.policy_version
      FROM consent_events c LEFT JOIN users u ON u.id = c.user_id ORDER BY c.created_at`)
  ).rows;

describe("consent routes", () => {
  it("answers_not_granted_when_never_decided", async () => {
    const user = await anotherUser("ana@example.com");

    expect(await user.get(CONSENTS)).toEqual({ status: 200, body: NEVER_DECIDED });
    expect(await history()).toEqual([]);
  });

  it("keeps_every_decision_and_answers_the_newest", async () => {
    const user = await anotherUser("ana@example.com");
    const decisions = [
      { granted: true, policy_version: "2026-12-23" },
      { granted: false, policy_version: "2026-12-23" },
      { granted: true, policy_version: "2027-02-01" },
      { granted: true, policy_version: "2027-03-01" },
    ];

    for (const decision of decisions) {
      const saved = await user.put(RESEARCH, decision);
      expect(saved).toEqual({ status: 200, body: decided(decision.granted, decision.policy_version) });
      expect(await user.get(CONSENTS)).toEqual(saved);
    }

    expect(await history()).toEqual(
      decisions.map((decision) => ({ email: "ana@example.com", purpose: "research", ...decision })),
    );
  });

  it("records_a_refusal_as_the_first_decision", async () => {
    const user = await anotherUser("ana@example.com");

    const refused = await user.put(RESEARCH, { granted: false, policy_version: "2026-12-23" });

    expect(refused).toEqual({ status: 200, body: decided(false, "2026-12-23") });
    expect(await history()).toHaveLength(1);
  });

  it("writes_nothing_when_the_present_state_is_sent_again", async () => {
    const user = await anotherUser("ana@example.com");
    const first = await user.put(RESEARCH, { granted: true, policy_version: "2026-12-23" });

    expect(await user.put(RESEARCH, { granted: true, policy_version: "2026-12-23" })).toEqual(first);
    expect(await history()).toHaveLength(1);
  });

  it("writes_one_row_for_two_parallel_writes_of_the_same_decision", async () => {
    const user = await anotherUser("ana@example.com");
    const grant = () => user.put(RESEARCH, { granted: true, policy_version: "2026-12-23" });

    const [left, right] = await Promise.all([grant(), grant()]);

    expect(left).toEqual({ status: 200, body: decided(true, "2026-12-23") });
    expect(right).toEqual(left);
    expect(await history()).toHaveLength(1);
  });

  it("dates_a_decision_after_the_one_it_waited_for", async () => {
    const user = await anotherUser("ana@example.com");

    await Promise.all(
      [true, false, true, false, true, false].map((granted) =>
        user.put(RESEARCH, { granted, policy_version: "2026-12-23" }),
      ),
    );

    const recorded = (await history()).map(({ granted }) => granted);
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded.filter((granted, index) => granted === recorded[index - 1])).toEqual([]);
    expect((await user.get(CONSENTS)).body).toEqual(decided(recorded.at(-1) === true, "2026-12-23"));
  });

  it("answers_a_revocation_even_when_the_clock_stepped_back", async () => {
    const user = await anotherUser("ana@example.com");
    await user.put(RESEARCH, { granted: true, policy_version: "2026-12-23" });
    await db().execute(sql`UPDATE consent_events SET created_at = created_at + interval '1 hour'`);

    const revoked = await user.put(RESEARCH, { granted: false, policy_version: "2026-12-23" });

    expect(revoked.body).toEqual(decided(false, "2026-12-23"));
    expect((await history()).map(({ granted }) => granted)).toEqual([true, false]);
  });

  it("keeps_each_users_decision_apart", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await ana.put(RESEARCH, { granted: true, policy_version: "2026-12-23" });

    expect((await bia.get(CONSENTS)).body).toEqual(NEVER_DECIDED);
    await bia.put(RESEARCH, { granted: false, policy_version: "2026-12-23" });

    expect((await ana.get(CONSENTS)).body).toEqual(decided(true, "2026-12-23"));
  });

  it("deletes_the_history_with_the_account", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await ana.put(RESEARCH, { granted: true, policy_version: "2026-12-23" });
    await bia.put(RESEARCH, { granted: true, policy_version: "2026-12-23" });

    const deleted = await send({ ...jsonRequest("/api/me", ana.cookie, { password: PASSWORD }), method: "DELETE" });

    expect(deleted.statusCode).toBe(204);
    expect((await history()).map(({ email }) => email)).toEqual(["bia@example.com"]);
  });

  it("asks_for_a_session", async () => {
    const read = await send({ method: "GET", url: CONSENTS });
    const written = await send({
      method: "PUT",
      url: RESEARCH,
      payload: { granted: true, policy_version: "2026-12-23" },
    });

    expect([read.statusCode, written.statusCode]).toEqual([401, 401]);
  });

  it.each([
    { granted: true },
    { policy_version: "2026-12-23" },
    { granted: "true", policy_version: "2026-12-23" },
    { granted: null, policy_version: "2026-12-23" },
    { granted: true, policy_version: "v1" },
    { granted: true, policy_version: "1999-12-31" },
    { granted: true, policy_version: "2101-01-01" },
    { granted: true, policy_version: "2026-02-30" },
    { granted: true, policy_version: "2026-12-23T00:00:00Z" },
    { granted: true, policy_version: "2026-12-23", purpose: "marketing" },
  ])("refuses_the_body_%j", async (body) => {
    const user = await anotherUser("ana@example.com");

    expect((await user.put(RESEARCH, body)).status).toBe(422);
    expect(await history()).toEqual([]);
  });

  it("spends_the_write_budget", async () => {
    const user = await anotherUser("ana@example.com");
    const statuses: number[] = [];
    for (let attempt = 0; attempt <= WRITES_USER.limit; attempt += 1) {
      statuses.push((await user.put(RESEARCH, {})).status);
    }

    expect(statuses.at(-2)).toBe(422);
    expect(statuses.at(-1)).toBe(429);
    expect((await user.get(CONSENTS)).status).toBe(200);
  });
});
