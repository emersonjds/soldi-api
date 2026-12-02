import { sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";

type CofrinhoDay = { cofrinho: string; date: string; amount: string };

/** D58: per cofrinho of the user, archived ones included, the net of its deposits and resgates on each day. */
export const cofrinhoDays = async (
  db: Executor,
  userId: string,
  opening: string,
  today: string,
): Promise<CofrinhoDay[]> => {
  const { rows } = await db.execute<CofrinhoDay>(sql`
    WITH cofrinhos AS (
      SELECT c.id FROM categories c
      LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
      WHERE c.user_id = ${userId} AND c.kind = 'bill'
        AND (c.is_savings OR COALESCE(p.is_savings, false)))
    SELECT m.cofrinho, m.date::text AS date, SUM(m.amount)::text AS amount
    FROM (SELECT category_id AS cofrinho, date, amount FROM transactions
          WHERE user_id = ${userId} AND date BETWEEN ${opening} AND ${today}
            AND category_id IN (SELECT id FROM cofrinhos)
          UNION ALL
          SELECT cofrinho_id, date, -amount FROM transactions
          WHERE user_id = ${userId} AND date BETWEEN ${opening} AND ${today}
            AND cofrinho_id IN (SELECT id FROM cofrinhos)) m
    GROUP BY 1, 2`);
  return rows;
};
