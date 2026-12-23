const saoPauloDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" });

export const saoPauloDate = (at: Date): string => saoPauloDay.format(at);

export const isCalendarDate = (value: string | undefined): boolean => {
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
};

export const PLANNABLE_DATE = "must be a YYYY-MM-DD date from 2000 to 2100";

/** From 2000 to 2100, the years an entry can be dated in. */
export const isPlannableDate = (value: string): boolean =>
  isCalendarDate(value) && value >= "2000-01-01" && value <= "2100-12-31";

const fakeToday = (value: string | undefined): string | undefined => (isCalendarDate(value) ? value : undefined);

/** The calendar day in São Paulo (D13); with `SOLDI_TEST_CLOCK=1`, `SOLDI_TODAY` when it is a valid date (SOL-187). */
export const todaySaoPaulo = (): string =>
  (process.env.SOLDI_TEST_CLOCK === "1" ? fakeToday(process.env.SOLDI_TODAY) : undefined) ?? saoPauloDate(new Date());
