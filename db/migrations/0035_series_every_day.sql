-- Allows a daily step (D32): entries that repeat each day, for pay-by-the-day work (pedreiros,
-- diaristas and the like).
ALTER TABLE transactions DROP CONSTRAINT transactions_series_every_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_series_every_check
    CHECK (series_every IN ('month', 'week', 'year', 'day'));
