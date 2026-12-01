-- SOL-190 (D57): an archived cofrinho whose deposits and resgates net to zero loses them; a non-zero
-- one, or one holding a payment of an unarchived conta fixa, stays for review.
DELETE FROM transactions t
USING categories c
JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
WHERE c.kind = 'bill' AND c.archived_at IS NOT NULL AND p.is_savings
  AND t.user_id = c.user_id AND (t.category_id = c.id OR t.cofrinho_id = c.id)
  AND (SELECT COALESCE(SUM(CASE WHEN m.category_id = c.id THEN m.amount ELSE -m.amount END), 0)
       FROM transactions m
       WHERE m.user_id = c.user_id AND (m.category_id = c.id OR m.cofrinho_id = c.id)) = 0
  AND NOT EXISTS (SELECT 1 FROM transactions m
                  JOIN recurring_bills b ON b.user_id = m.user_id AND b.id = m.recurring_bill_id
                  WHERE m.user_id = c.user_id AND (m.category_id = c.id OR m.cofrinho_id = c.id)
                    AND b.archived_at IS NULL);
