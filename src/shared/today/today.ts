const saoPauloDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" });

/** The `YYYY-MM-DD` calendar day in São Paulo at an instant. */
export const saoPauloDate = (at: Date): string => saoPauloDay.format(at);

/** A real `YYYY-MM-DD` calendar day. */
export const isCalendarDate = (value: string | undefined): boolean => {
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
};

const fakeToday = (value: string | undefined): string | undefined => (isCalendarDate(value) ? value : undefined);

/** The calendar day in São Paulo (D13); with `SOLDI_TEST_CLOCK=1`, `SOLDI_TODAY` when it is a valid date (SOL-187). */
export const todaySaoPaulo = (): string =>
  (process.env.SOLDI_TEST_CLOCK === "1" ? fakeToday(process.env.SOLDI_TODAY) : undefined) ?? saoPauloDate(new Date());
