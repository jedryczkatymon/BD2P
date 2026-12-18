-- =============================================================================
-- 01_extensions.sql — rozszerzenia PostgreSQL
-- =============================================================================
-- pg_trgm: klasa operatorów gin_trgm_ops dla indeksów GIN obsługujących
-- wyszukiwanie fragmentu tekstu (LIKE / ILIKE '%fragment%'), 03_indexes.sql.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
