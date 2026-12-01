const saoPauloDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" });

/** The `YYYY-MM-DD` calendar day in São Paulo at an instant. */
export const saoPauloDate = (at: Date): string => saoPauloDay.format(at);

const fakeToday = (value: string | undefined): string | undefined => {
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value ? value : undefined;
};

/** The calendar day in São Paulo (D13); `SOLDI_TODAY` when it is a valid date (SOL-187). */
export const todaySaoPaulo = (): string => fakeToday(process.env.SOLDI_TODAY) ?? saoPauloDate(new Date());
