-- =============================================================================
-- 06_views.sql — widoki
-- =============================================================================
-- Trzy warstwy; widok korzysta wyłącznie z tabel i widoków warstw niższych
-- (wyjątek: v_overdue_loans zawęża v_loan_details tego samego odbiorcy).
--   1. Widoki bazowe        — jedno źródło reguł pochodnych (dostępność
--                             egzemplarza, aktywne i przeterminowane
--                             wypożyczenie, kolejka rezerwacji, siedziba
--                             wydawnictwa).
--   2. Widoki agregujące    — liczniki egzemplarzy, wypożyczeń i powiązań.
--   3. Widoki prezentacyjne — dane gotowe do wyświetlenia, podzielone według
--                             odbiorcy (gość, czytelnik, bibliotekarz); to one
--                             otrzymują uprawnienia ról PostgreSQL (07_roles.sql).
--
-- Wszystkie widoki są zwykłe (niezmaterializowane): dostępność i
-- przeterminowanie muszą być aktualne w chwili zapytania. PostgreSQL wkleja
-- definicję widoku do zapytania, więc warunki nałożone na widok korzystają
-- z indeksów tabel.
--
-- Kolumna przejęta wprost z tabeli ma w widoku tę samą nazwę co w tabeli
-- (np. inventory_number, start_date, status_id); własne nazwy mają tylko
-- kolumny wyliczane (is_overdue, queue_position, …) oraz kolumny z prefiksem
-- rozróżniającym źródło (user_email, seat_city, publisher_name).
--
-- Kolumny TIMESTAMP(3) przechowują czas UTC, dlatego bieżący czas porównywany
-- jest jako (now() AT TIME ZONE 'UTC'). Liczniki są rzutowane na int
-- (count() zwraca bigint). LEFT JOIN po kluczu głównym przy kluczu obcym
-- NOT NULL daje ten sam wynik co JOIN, a pozwala planiście pominąć złączenie,
-- gdy zapytanie nie używa jego kolumn.

-- =============================================================================
-- Warstwa 1. Widoki bazowe
-- =============================================================================

-- Stan egzemplarza (WF-16, WF-30). Wypożyczenie nie jest stanem technicznym:
-- wynika z istnienia aktywnego wypożyczenia (najwyżej jedno — indeks
-- loan_one_active_per_copy, więc widok ma jeden wiersz na egzemplarz).
CREATE VIEW v_copy_state AS
SELECT
  c.copy_id,
  c.edition_id,
  e.book_id,
  c.inventory_number,
  c.status_technical_id,
  l.loan_id             AS active_loan_id,
  l.user_id             AS active_loan_user_id,
  l.due_date,
  CASE WHEN l.loan_id IS NOT NULL THEN 'ON_LOAN' ELSE c.status_technical_id END AS state,
  (ts.allows_loan AND l.loan_id IS NULL) AS is_loanable
FROM copy c
LEFT JOIN edition e ON e.id = c.edition_id
LEFT JOIN tech_status ts ON ts.id = c.status_technical_id
LEFT JOIN loan l ON l.copy_id = c.copy_id AND l.return_date IS NULL;

COMMENT ON VIEW v_copy_state IS
  'Warstwa 1. Stan egzemplarza: ON_LOAN albo stan techniczny (AVAILABLE | LOST | MAINTENANCE); '
  'is_loanable = tech_status.allows_loan i brak aktywnego wypożyczenia (WF-16, WF-30).';

-- Wypożyczenie z regułami pochodnymi (WF-16, WF-21): aktywne <=> brak daty
-- zwrotu, przeterminowane <=> aktywne i termin zwrotu minął.
CREATE VIEW v_loan_state AS
SELECT
  l.loan_id,
  l.copy_id,
  c.inventory_number,
  c.edition_id,
  e.book_id,
  l.user_id,
  l.reservation_id,
  l.start_date,
  l.due_date,
  l.return_date,
  (l.return_date IS NULL) AS is_active,
  (l.return_date IS NULL AND l.due_date < (now() AT TIME ZONE 'UTC')) AS is_overdue,
  -- Liczba rozpoczętych dób po terminie (0, gdy nieprzeterminowane).
  CASE
    WHEN l.return_date IS NULL AND l.due_date < (now() AT TIME ZONE 'UTC')
    THEN ceil(extract(epoch FROM ((now() AT TIME ZONE 'UTC') - l.due_date)) / 86400)::int
    ELSE 0
  END AS days_overdue
FROM loan l
LEFT JOIN copy c ON c.copy_id = l.copy_id
LEFT JOIN edition e ON e.id = c.edition_id;

COMMENT ON VIEW v_loan_state IS
  'Warstwa 1. Wypożyczenie z flagami is_active, is_overdue i liczbą dób po terminie (WF-16, WF-21).';

-- Rezerwacja z pozycją w kolejce (WF-13, WF-14). Kolejność: data utworzenia,
-- przy remisie identyfikator. Podzapytanie skorelowane zamiast funkcji okna,
-- aby filtr nałożony na widok (np. user_id) nie wymuszał liczenia całej tabeli.
CREATE VIEW v_reservation_state AS
SELECT
  r.reservation_id,
  r.book_id,
  r.user_id,
  r.status_id,
  r.created_at,
  r.closed_at,
  (r.status_id = 'PENDING') AS is_pending,
  CASE WHEN r.status_id = 'PENDING' THEN (
    SELECT count(*)::int
    FROM reservation q
    WHERE q.book_id = r.book_id
      AND q.status_id = 'PENDING'
      AND (q.created_at, q.reservation_id) <= (r.created_at, r.reservation_id)
  ) END AS queue_position
FROM reservation r;

COMMENT ON VIEW v_reservation_state IS
  'Warstwa 1. Rezerwacja z pozycją w kolejce oczekujących na dany utwór (WF-13, WF-14).';

-- Siedziba wydawnictwa = adres typu MAIN (najwyżej jeden: publisher_address_one_main).
CREATE VIEW v_publisher_seat AS
SELECT
  pa.publisher_id,
  a.id                 AS address_id,
  a.street,
  a.building_number,
  a.apartment_number,
  a.postal_code,
  a.city,
  a.country_id,
  co.full_country_name
FROM publisher_address pa
JOIN address a ON a.id = pa.address_id
JOIN country co ON co.id = a.country_id
WHERE pa.address_type = 'MAIN';

COMMENT ON VIEW v_publisher_seat IS
  'Warstwa 1. Siedziba wydawnictwa (adres MAIN) z nazwą kraju (WF-05, WF-28).';

-- =============================================================================
-- Warstwa 2. Widoki agregujące
-- =============================================================================

-- Dostępność wydania (WF-05). Grupowanie także po book_id pozwala przenieść
-- warunek na book_id do wnętrza widoku. Egzemplarz niesprawny = niewypożyczony,
-- a jego stan techniczny nie dopuszcza wypożyczenia.
CREATE VIEW v_edition_availability AS
SELECT
  e.id      AS edition_id,
  e.book_id,
  count(cs.copy_id)::int                                                 AS total_copies,
  count(*) FILTER (WHERE cs.is_loanable)::int                            AS available,
  count(*) FILTER (WHERE cs.state = 'ON_LOAN')::int                      AS on_loan,
  count(*) FILTER (WHERE cs.state <> 'ON_LOAN' AND NOT cs.is_loanable)::int AS unavailable
FROM edition e
LEFT JOIN v_copy_state cs ON cs.edition_id = e.id
GROUP BY e.id, e.book_id;

COMMENT ON VIEW v_edition_availability IS
  'Warstwa 2. Liczba egzemplarzy wydania: wszystkich, dostępnych, wypożyczonych i niesprawnych (WF-05).';

-- Dostępność utworu ze wszystkich wydań (WF-01, WF-03, WF-05, WF-11).
-- Liczona bezpośrednio z v_copy_state (bez agregatu w agregacie), aby warunek
-- na book_id korzystał z indeksów.
CREATE VIEW v_book_availability AS
SELECT
  b.id AS book_id,
  count(DISTINCT e.id)::int                                              AS editions_count,
  count(cs.copy_id)::int                                                 AS total_copies,
  count(*) FILTER (WHERE cs.is_loanable)::int                            AS available,
  count(*) FILTER (WHERE cs.state = 'ON_LOAN')::int                      AS on_loan,
  count(*) FILTER (WHERE cs.state <> 'ON_LOAN' AND NOT cs.is_loanable)::int AS unavailable,
  coalesce(bool_or(cs.is_loanable), false)                               AS is_available
FROM book b
LEFT JOIN edition e ON e.book_id = b.id
LEFT JOIN v_copy_state cs ON cs.edition_id = e.id
GROUP BY b.id;

COMMENT ON VIEW v_book_availability IS
  'Warstwa 2. Dostępność utworu ze wszystkich wydań; rezerwacja możliwa tylko przy available = 0 '
  '(WF-01, WF-03, WF-05, WF-11).';

-- Liczniki wypożyczeń i rezerwacji użytkownika oraz warunek wypożyczenia
-- (WF-16, WF-36). Limit 5 aktywnych wypożyczeń = MAX_ACTIVE_LOANS
-- w src/lib/loan-limits.ts (zgodność sprawdza tests/db/views.test.ts).
CREATE VIEW v_user_loan_stats AS
SELECT
  u.user_id,
  u.active,
  loans.active_loans,
  loans.overdue_loans,
  res.pending_reservations,
  (u.active AND loans.overdue_loans = 0 AND loans.active_loans < 5) AS can_borrow
FROM "user" u
CROSS JOIN LATERAL (
  SELECT
    count(*) FILTER (WHERE ls.is_active)::int  AS active_loans,
    count(*) FILTER (WHERE ls.is_overdue)::int AS overdue_loans
  FROM v_loan_state ls
  WHERE ls.user_id = u.user_id AND ls.is_active
) loans
CROSS JOIN LATERAL (
  SELECT count(*)::int AS pending_reservations
  FROM reservation r
  WHERE r.user_id = u.user_id AND r.status_id = 'PENDING'
) res;

COMMENT ON VIEW v_user_loan_stats IS
  'Warstwa 2. Aktywne i przeterminowane wypożyczenia, oczekujące rezerwacje; '
  'can_borrow = konto aktywne, brak przeterminowanych, mniej niż 5 aktywnych (WF-16, WF-36).';

CREATE VIEW v_author_stats AS
SELECT
  a.id AS author_id,
  (SELECT count(*)::int FROM book_author ba WHERE ba.author_id = a.id) AS books_count
FROM author a;

COMMENT ON VIEW v_author_stats IS
  'Warstwa 2. Liczba utworów autora; autora z books_count > 0 nie można usunąć (WF-26).';

CREATE VIEW v_publisher_stats AS
SELECT
  p.id AS publisher_id,
  (SELECT count(*)::int FROM edition e WHERE e.publisher_id = p.id) AS editions_count,
  (SELECT count(*)::int
     FROM edition e JOIN copy c ON c.edition_id = e.id
     WHERE e.publisher_id = p.id) AS copies_count
FROM publisher p;

COMMENT ON VIEW v_publisher_stats IS
  'Warstwa 2. Liczba wydań i egzemplarzy wydawnictwa; wydawnictwa z wydaniami nie można usunąć (WF-28).';

-- =============================================================================
-- Warstwa 3a. Widoki publiczne (gość, rola library_public)
-- Nie zawierają numerów inwentarzowych ani danych osób wypożyczających (WF-05).
-- =============================================================================

CREATE VIEW v_public_catalog AS
SELECT
  b.id                     AS book_id,
  b.title,
  b.original_title,
  b.original_publish_date,
  b.description,
  b.original_language_code,
  lang.language_name       AS original_language_name,
  b.country_origin_id,
  (SELECT string_agg(concat_ws(' ', p.first_name, p.middle_name, p.last_name), ', '
                     ORDER BY ba.author_order)
     FROM book_author ba
     JOIN author a ON a.id = ba.author_id
     JOIN person p ON p.id = a.person_id
     WHERE ba.book_id = b.id) AS authors,
  (SELECT string_agg(g.genre_name, ', ' ORDER BY g.genre_name)
     FROM book_genre bg
     JOIN genre g ON g.id = bg.genre_id
     WHERE bg.book_id = b.id) AS genres,
  av.editions_count,
  av.total_copies,
  av.available,
  av.on_loan,
  av.unavailable,
  av.is_available
FROM book b
JOIN language lang ON lang.code = b.original_language_code
JOIN v_book_availability av ON av.book_id = b.id;

COMMENT ON VIEW v_public_catalog IS
  'Warstwa 3, gość. Utwór z autorami, gatunkami i dostępnością (WF-01, WF-04, WF-05).';

CREATE VIEW v_public_edition AS
SELECT
  e.id               AS edition_id,
  e.book_id,
  e.isbn,
  e.publication_year,
  e.page_count,
  e.language_code,
  lang.language_name,
  ct.cover_type,
  concat_ws(' ', tr.first_name, tr.middle_name, tr.last_name) AS translator_name,
  pub.id             AS publisher_id,
  pub.publisher_name,
  pub.website        AS publisher_website,
  seat.city          AS seat_city,
  seat.country_id         AS seat_country_id,
  seat.full_country_name  AS seat_country_name,
  ea.total_copies,
  ea.available,
  ea.on_loan,
  ea.unavailable
FROM edition e
JOIN language lang ON lang.code = e.language_code
JOIN cover ct ON ct.id = e.cover_type_id
JOIN publisher pub ON pub.id = e.publisher_id
LEFT JOIN person tr ON tr.id = e.translator_id
LEFT JOIN v_publisher_seat seat ON seat.publisher_id = pub.id
JOIN v_edition_availability ea ON ea.edition_id = e.id;

COMMENT ON VIEW v_public_edition IS
  'Warstwa 3, gość. Wydanie z tłumaczem, wydawnictwem, jego siedzibą i dostępnością egzemplarzy (WF-05).';

-- =============================================================================
-- Warstwa 3b. Widoki czytelnika (rola library_member)
-- Zawierają user_id; aplikacja zawęża je do użytkownika wskazanego przez sesję.
-- =============================================================================

CREATE VIEW v_member_loans AS
SELECT
  ls.loan_id,
  ls.user_id,
  ls.book_id,
  b.title,
  ls.inventory_number,
  ls.start_date,
  ls.due_date,
  ls.return_date,
  ls.is_active,
  ls.is_overdue,
  ls.days_overdue
FROM v_loan_state ls
JOIN book b ON b.id = ls.book_id;

COMMENT ON VIEW v_member_loans IS
  'Warstwa 3, czytelnik. Własne wypożyczenia aktywne i zakończone (WF-09).';

CREATE VIEW v_member_reservations AS
SELECT
  rs.reservation_id,
  rs.user_id,
  rs.book_id,
  b.title,
  rs.status_id,
  rs.created_at,
  rs.closed_at,
  rs.is_pending,
  rs.queue_position
FROM v_reservation_state rs
JOIN book b ON b.id = rs.book_id;

COMMENT ON VIEW v_member_reservations IS
  'Warstwa 3, czytelnik. Własne rezerwacje z pozycją w kolejce (WF-09, WF-12).';

-- =============================================================================
-- Warstwa 3c. Widoki bibliotekarza (rola library_librarian)
-- =============================================================================

CREATE VIEW v_loan_details AS
SELECT
  ls.loan_id,
  ls.copy_id,
  ls.inventory_number,
  ls.edition_id,
  e.isbn,
  ls.book_id,
  b.title,
  ls.user_id,
  u.email      AS user_email,
  p.first_name AS user_first_name,
  p.last_name  AS user_last_name,
  ls.reservation_id,
  ls.start_date,
  ls.due_date,
  ls.return_date,
  ls.is_active,
  ls.is_overdue,
  ls.days_overdue
FROM v_loan_state ls
JOIN edition e ON e.id = ls.edition_id
JOIN book b ON b.id = ls.book_id
JOIN "user" u ON u.user_id = ls.user_id
JOIN person p ON p.id = u.person_id;

COMMENT ON VIEW v_loan_details IS
  'Warstwa 3, bibliotekarz. Wypożyczenia z danymi czytelnika, egzemplarza i utworu (WF-19, WF-20).';

CREATE VIEW v_overdue_loans AS
SELECT
  ld.*,
  (SELECT string_agg(ph.number, ', ' ORDER BY ph.number)
     FROM user_phone up JOIN phone ph ON ph.id = up.phone_id
     WHERE up.user_id = ld.user_id) AS user_phones
FROM v_loan_details ld
WHERE ld.is_overdue;

COMMENT ON VIEW v_overdue_loans IS
  'Warstwa 3, bibliotekarz. Aktywne wypożyczenia po terminie z telefonami czytelnika (WF-21).';

CREATE VIEW v_reservation_details AS
SELECT
  rs.reservation_id,
  rs.book_id,
  b.title,
  rs.user_id,
  u.email      AS user_email,
  p.first_name AS user_first_name,
  p.last_name  AS user_last_name,
  rs.status_id,
  rs.created_at,
  rs.closed_at,
  rs.is_pending,
  rs.queue_position,
  (rs.is_pending AND EXISTS (
    SELECT 1 FROM v_copy_state cs
    WHERE cs.book_id = rs.book_id AND cs.is_loanable
  )) AS ready_to_fulfill
FROM v_reservation_state rs
JOIN book b ON b.id = rs.book_id
JOIN "user" u ON u.user_id = rs.user_id
JOIN person p ON p.id = u.person_id;

COMMENT ON VIEW v_reservation_details IS
  'Warstwa 3, bibliotekarz. Rezerwacje z czytelnikiem, kolejką i gotowością do realizacji (WF-13, WF-14).';

CREATE VIEW v_user_overview AS
SELECT
  u.user_id,
  p.first_name,
  p.middle_name,
  p.last_name,
  u.email,
  u.pesel,
  u.role_id,
  u.active,
  u.created_at,
  (SELECT string_agg(ph.number, ', ' ORDER BY ph.number)
     FROM user_phone up JOIN phone ph ON ph.id = up.phone_id
     WHERE up.user_id = u.user_id) AS phones,
  (SELECT a.street || ' ' || a.building_number
          || coalesce('/' || a.apartment_number, '')
          || ', ' || a.postal_code || ' ' || a.city
     FROM user_address ua JOIN address a ON a.id = ua.address_id
     WHERE ua.user_id = u.user_id AND ua.address_type = 'MAIN') AS main_address,
  (SELECT count(*)::int FROM user_address ua
     WHERE ua.user_id = u.user_id AND ua.address_type <> 'MAIN') AS other_addresses_count,
  st.active_loans,
  st.overdue_loans,
  st.pending_reservations,
  st.can_borrow
FROM "user" u
JOIN person p ON p.id = u.person_id
JOIN v_user_loan_stats st ON st.user_id = u.user_id;

COMMENT ON VIEW v_user_overview IS
  'Warstwa 3, bibliotekarz. Konto z danymi kontaktowymi, adresem zamieszkania i licznikami (WF-36).';
