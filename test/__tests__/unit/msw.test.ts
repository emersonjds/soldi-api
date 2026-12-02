import { expect, it } from "vitest";

it("fails a request to an unmocked external URL", async () => {
  await expect(fetch("https://example.invalid")).rejects.toMatchObject({
    cause: { message: expect.stringContaining("[MSW]") },
  });
});
