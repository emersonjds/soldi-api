import { afterEach, describe, expect, it } from "vitest";

import packageJson from "../../../../../package.json" with { type: "json" };
import { buildApp } from "../../../../app.ts";
import { createDatabase } from "../../../db/client.ts";

const unreachableDatabaseUrl = "postgres://soldi:soldi@127.0.0.1:1/soldi";

describe("openapi", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
  });

  const buildTestApp = async () => {
    const { db, pool } = createDatabase(unreachableDatabaseUrl);
    const app = await buildApp({ db, version: packageJson.version });
    cleanups.push(async () => {
      await app.close();
      await pool.end();
    });
    return app;
  };

  it("serves_the_generated_document_at_api_openapi_json", async () => {
    const response = await (await buildTestApp()).inject({ method: "GET", url: "/api/openapi.json" });
    const document = response.json<{ openapi: string; info: { title: string; version: string }; paths: object }>();
    const paths = Object.keys(document.paths);

    expect(response.statusCode).toBe(200);
    expect(document.openapi).toBe("3.1.0");
    expect(document.info).toEqual({ title: "soldi", version: packageJson.version });
    expect(paths).toContain("/api/health");
    expect(paths.filter((path) => path === "/api/openapi.json" || path.startsWith("/api/docs"))).toEqual([]);
  });

  it("every_signed_in_read_documents_the_read_budgets_429", async () => {
    const response = await (await buildTestApp()).inject({ method: "GET", url: "/api/openapi.json" });
    const { paths } = response.json<{ paths: Record<string, { get?: { responses: object } }> }>();
    const signedInReads = Object.entries(paths).filter(([, { get }]) => get !== undefined && "401" in get.responses);

    expect(signedInReads.length).toBeGreaterThan(10);
    expect(signedInReads.filter(([, { get }]) => !("429" in (get?.responses ?? {}))).map(([path]) => path)).toEqual([]);
  });

  it("names_components_as_the_clients_use_them", async () => {
    const response = await (await buildTestApp()).inject({ method: "GET", url: "/api/openapi.json" });
    const document = response.json<{ components: { schemas: Record<string, object> } }>();

    expect(Object.keys(document.components.schemas).sort()).toEqual([
      "Bill",
      "BillOfMonth",
      "CardFatura",
      "CardNetwork",
      "Category",
      "CategoryGroup",
      "CategoryKind",
      "CategoryPins",
      "CategoryReport",
      "CategoryShare",
      "ChangePassword",
      "Cofrinho",
      "Cofrinhos",
      "ConfirmEmailVerification",
      "ConfirmPasswordReset",
      "Consent",
      "Consents",
      "CreateBill",
      "CreateCategory",
      "CreateTransaction",
      "Currency",
      "DailyEstimateSuggestion",
      "Day",
      "DeleteAccount",
      "DeletedTransactions",
      "FaturaAhead",
      "Feature",
      "FeatureState",
      "FeatureSwitch",
      "FieldError",
      "Forecast",
      "ForecastDay",
      "Health",
      "MonthRange",
      "MonthSavings",
      "MonthView",
      "NextContribution",
      "Onboarding",
      "PayBill",
      "Problem",
      "PublicStats",
      "RepeatEvery",
      "RequestPasswordReset",
      "SavingsMonth",
      "SavingsTarget",
      "SavingsYear",
      "Scope",
      "SetBillMonth",
      "Settings",
      "SignIn",
      "SignUp",
      "Tier",
      "Totals",
      "Transaction",
      "TransactionCount",
      "TransactionSeries",
      "UpdateBill",
      "UpdateCategory",
      "UpdateConsent",
      "UpdateFeature",
      "UpdateMe",
      "UpdateMonthNote",
      "UpdateSettings",
      "UpdateTransaction",
      "User",
      "Withdraw",
      "YearCard",
      "YearGroup",
      "YearMonth",
      "YearReport",
    ]);
  });

  it("serves_swagger_ui_at_api_docs", async () => {
    const app = await buildTestApp();
    const first = await app.inject({ method: "GET", url: "/api/docs" });
    const location = first.headers.location;
    const response = location ? await app.inject({ method: "GET", url: String(location) }) : first;

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
  });
});
