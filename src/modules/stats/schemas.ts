import { z } from "zod";

export const publicStatsResponse = z.object({ people: z.int().nonnegative() }).meta({ id: "PublicStats" });
