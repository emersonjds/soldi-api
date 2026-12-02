export const pendingOperations: ReadonlySet<string> = new Set([
  "GET /api/cofrinhos",
  "GET /api/cofrinhos/{category_id}/movements",
  "GET /api/forecast",
  "GET /api/months/{month}",
  "GET /api/months/{month}/faturas/{card_id}",
  "GET /api/reports/categories",
  "GET /api/reports/savings",
  "GET /api/reports/year",
  "POST /api/cofrinhos/{category_id}/withdraw",
  "POST /api/onboarding",
  "PUT /api/months/{month}/note",
]);
