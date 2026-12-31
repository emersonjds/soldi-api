-- SOL-295: variable contas and cards start settling on the deploy day; earlier months stay unwritten.
UPDATE recurring_bills
SET auto_paid_through = (now() AT TIME ZONE 'America/Sao_Paulo')::date - 1
WHERE variable OR closing_day IS NOT NULL;
