import { z } from "zod";

export const healthResponse = z.object({ status: z.string(), version: z.string() }).meta({ id: "Health" });
