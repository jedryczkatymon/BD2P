-- =============================================================================
-- 04_dictionaries.sql — stałe wartości słowników
-- =============================================================================
-- Wartości, od których zależą reguły bazy (CHECK, indeksy częściowe,
-- wyzwalacze, widoki), są częścią struktury, a nie danych testowych.
-- Kluczem jest stały kod używany przez aplikację, a nazwa — opisem w języku
-- polskim. Wyzwalacze ustalają identyfikatory statusów po ich nazwach.
-- Słowniki krajów, języków, gatunków i typów okładek wypełnia seed.

INSERT INTO role (role_id, role_name) VALUES
  ('LIBRARIAN', 'bibliotekarz'),
  ('MEMBER',    'czytelnik');

INSERT INTO status (status_id, status_name) VALUES
  ('PENDING',   'oczekująca'),
  ('FULFILLED', 'zrealizowana'),
  ('CANCELLED', 'anulowana');

INSERT INTO tech_status (id, copy_state, allows_loan) VALUES
  ('AVAILABLE',   'sprawny',      true),
  ('LOST',        'zagubiony',    false),
  ('MAINTENANCE', 'w konserwacji', false);
