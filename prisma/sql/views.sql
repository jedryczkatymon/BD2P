-- Widoki bazy danych systemu bibliotecznego.
-- Plik jest idempotentny: drop-views.sql usuwa wcześniej wszystkie widoki v_*,
-- a ten plik tworzy je od nowa (`pnpm db:constraints`).
--
-- Podział na trzy warstwy; widok korzysta wyłącznie z tabel i widoków warstw
-- niższych (wyjątek: v_overdue_loans zawęża v_loan_details tego samego odbiorcy).
--   1. Widoki bazowe       — jedno źródło reguł pochodnych (dostępność egzemplarza,
--                            aktywne i przeterminowane wypożyczenie, kolejka
--                            rezerwacji, siedziba wydawnictwa).
--   2. Widoki agregujące   — liczniki egzemplarzy, wypożyczeń i powiązań.
--   3. Widoki prezentacyjne — dane gotowe do wyświetlenia, podzielone według
--                            odbiorcy (gość, czytelnik, bibliotekarz); to one
--                            otrzymują uprawnienia ról PostgreSQL (roles.sql).
--
-- Wszystkie widoki są zwykłe (niezmaterializowane): dostępność i przeterminowanie
-- muszą być aktualne w chwili zapytania. PostgreSQL wkleja definicję widoku do
-- zapytania, więc warunki nałożone na widok korzystają z indeksów tabel.
--
-- Kolumny DateTime Prisma to `timestamp without time zone` z czasem UTC, dlatego
-- bieżący czas porównywany jest jako (now() AT TIME ZONE 'UTC').
-- Liczniki są rzutowane na int (count() zwraca bigint).
-- LEFT JOIN po kluczu głównym przy kluczu obcym NOT NULL daje ten sam wynik co
-- JOIN, a pozwala planiście pominąć złączenie, gdy zapytanie nie używa jego kolumn.

-- ===========================================================================
-- Warstwa 1. Widoki bazowe
-- ===========================================================================

-- Stan egzemplarza (WF-16, WF-30). Wypożyczenie nie jest statusem egzemplarza:
-- wynika z istnienia aktywnego wypożyczenia (najwyżej jedno — indeks
-- loan_one_active_per_copy, więc widok ma jeden wiersz na egzemplarz).
CREATE VIEW v_copy_state AS
SELECT
  c."id"           AS copy_id,
  c."editionId"    AS edition_id,
  e."workId"       AS work_id,
  c."inventoryNo"  AS inventory_no,
  c."status"       AS status,
  c."createdAt"    AS created_at,
  l."id"           AS active_loan_id,
  l."userId"       AS active_loan_user_id,
  l."dueAt"        AS due_at,
  CASE WHEN l."id" IS NOT NULL THEN 'ON_LOAN' ELSE c."status"::text END AS state,
  (c."status" = 'AVAILABLE' AND l."id" IS NULL) AS is_loanable
FROM "Copy" c
LEFT JOIN "Edition" e ON e."id" = c."editionId"
LEFT JOIN "Loan" l ON l."copyId" = c."id" AND l."returnedAt" IS NULL;

COMMENT ON VIEW v_copy_state IS
  'Warstwa 1. Stan egzemplarza: AVAILABLE | ON_LOAN | LOST | MAINTENANCE; '
  'is_loanable = status AVAILABLE i brak aktywnego wypożyczenia (WF-16, WF-30).';

-- Wypożyczenie z regułami pochodnymi (WF-16, WF-21): aktywne <=> brak daty
-- zwrotu, przeterminowane <=> aktywne i termin zwrotu minął.
CREATE VIEW v_loan_state AS
SELECT
  l."id"          AS loan_id,
  l."copyId"      AS copy_id,
  c."inventoryNo" AS inventory_no,
  c."editionId"   AS edition_id,
  e."workId"      AS work_id,
  l."userId"      AS user_id,
  l."loanedAt"    AS loaned_at,
  l."dueAt"       AS due_at,
  l."returnedAt"  AS returned_at,
  (l."returnedAt" IS NULL) AS is_active,
  (l."returnedAt" IS NULL AND l."dueAt" < (now() AT TIME ZONE 'UTC')) AS is_overdue,
  -- Liczba rozpoczętych dób po terminie (0, gdy nieprzeterminowane).
  CASE
    WHEN l."returnedAt" IS NULL AND l."dueAt" < (now() AT TIME ZONE 'UTC')
    THEN ceil(extract(epoch FROM ((now() AT TIME ZONE 'UTC') - l."dueAt")) / 86400)::int
    ELSE 0
  END AS days_overdue
FROM "Loan" l
LEFT JOIN "Copy" c ON c."id" = l."copyId"
LEFT JOIN "Edition" e ON e."id" = c."editionId";

COMMENT ON VIEW v_loan_state IS
  'Warstwa 1. Wypożyczenie z flagami is_active, is_overdue i liczbą dób po terminie (WF-16, WF-21).';

-- Rezerwacja z pozycją w kolejce (WF-13, WF-14). Kolejność: data utworzenia,
-- przy remisie identyfikator. Podzapytanie skorelowane zamiast funkcji okna,
-- aby filtr nałożony na widok (np. user_id) nie wymuszał liczenia całej tabeli.
CREATE VIEW v_reservation_state AS
SELECT
  r."id"        AS reservation_id,
  r."workId"    AS work_id,
  r."userId"    AS user_id,
  r."status"    AS status,
  r."createdAt" AS created_at,
  r."closedAt"  AS closed_at,
  (r."status" = 'PENDING') AS is_pending,
  CASE WHEN r."status" = 'PENDING' THEN (
    SELECT count(*)::int
    FROM "Reservation" q
    WHERE q."workId" = r."workId"
      AND q."status" = 'PENDING'
      AND (q."createdAt", q."id") <= (r."createdAt", r."id")
  ) END AS queue_position
FROM "Reservation" r;

COMMENT ON VIEW v_reservation_state IS
  'Warstwa 1. Rezerwacja z pozycją w kolejce oczekujących na daną pozycję (WF-13, WF-14).';

-- Siedziba wydawnictwa = adres typu MAIN (najwyżej jeden: publisher_address_one_main).
CREATE VIEW v_publisher_seat AS
SELECT
  pa."publisherId"   AS publisher_id,
  a."id"             AS address_id,
  a."street"         AS street,
  a."buildingNumber" AS building_number,
  a."apartmentNumber" AS apartment_number,
  a."postalCode"     AS postal_code,
  a."city"           AS city,
  a."countryCode"    AS country_code,
  co."name"          AS country_name
FROM "PublisherAddress" pa
JOIN "Address" a ON a."id" = pa."addressId"
JOIN "Country" co ON co."code" = a."countryCode"
WHERE pa."type" = 'MAIN';

COMMENT ON VIEW v_publisher_seat IS
  'Warstwa 1. Siedziba wydawnictwa (adres MAIN) z nazwą kraju (WF-05, WF-28).';

-- ===========================================================================
-- Warstwa 2. Widoki agregujące
-- ===========================================================================

-- Dostępność wydania (WF-05). Grupowanie także po work_id pozwala przenieść
-- warunek na work_id do wnętrza widoku.
CREATE VIEW v_edition_availability AS
SELECT
  e."id"     AS edition_id,
  e."workId" AS work_id,
  count(cs.copy_id)::int                                          AS total_copies,
  count(*) FILTER (WHERE cs.is_loanable)::int                     AS available,
  count(*) FILTER (WHERE cs.state = 'ON_LOAN')::int               AS on_loan,
  count(*) FILTER (WHERE cs.state IN ('LOST', 'MAINTENANCE'))::int AS unavailable
FROM "Edition" e
LEFT JOIN v_copy_state cs ON cs.edition_id = e."id"
GROUP BY e."id", e."workId";

COMMENT ON VIEW v_edition_availability IS
  'Warstwa 2. Liczba egzemplarzy wydania: wszystkich, dostępnych, wypożyczonych i niesprawnych (WF-05).';

-- Dostępność pozycji ze wszystkich wydań (WF-01, WF-03, WF-05, WF-11).
-- Liczona bezpośrednio z v_copy_state (bez agregatu w agregacie), aby warunek
-- na work_id korzystał z indeksów.
CREATE VIEW v_work_availability AS
SELECT
  w."id" AS work_id,
  count(DISTINCT e."id")::int                                     AS editions_count,
  count(cs.copy_id)::int                                          AS total_copies,
  count(*) FILTER (WHERE cs.is_loanable)::int                     AS available,
  count(*) FILTER (WHERE cs.state = 'ON_LOAN')::int               AS on_loan,
  count(*) FILTER (WHERE cs.state IN ('LOST', 'MAINTENANCE'))::int AS unavailable,
  coalesce(bool_or(cs.is_loanable), false)                        AS is_available
FROM "Work" w
LEFT JOIN "Edition" e ON e."workId" = w."id"
LEFT JOIN v_copy_state cs ON cs.edition_id = e."id"
GROUP BY w."id";

COMMENT ON VIEW v_work_availability IS
  'Warstwa 2. Dostępność pozycji ze wszystkich wydań; rezerwacja możliwa tylko przy available = 0 '
  '(WF-01, WF-03, WF-05, WF-11).';

-- Liczniki wypożyczeń i rezerwacji użytkownika oraz warunek wypożyczenia (WF-16, WF-36).
-- Limit 5 aktywnych wypożyczeń = MAX_ACTIVE_LOANS w src/lib/loan-limits.ts
-- (zgodność sprawdza tests/db/views.test.ts).
CREATE VIEW v_user_loan_stats AS
SELECT
  u."id"       AS user_id,
  u."isActive" AS is_active,
  loans.active_loans,
  loans.overdue_loans,
  res.pending_reservations,
  (u."isActive" AND loans.overdue_loans = 0 AND loans.active_loans < 5) AS can_borrow
FROM "user" u
CROSS JOIN LATERAL (
  SELECT
    count(*) FILTER (WHERE ls.is_active)::int  AS active_loans,
    count(*) FILTER (WHERE ls.is_overdue)::int AS overdue_loans
  FROM v_loan_state ls
  WHERE ls.user_id = u."id" AND ls.is_active
) loans
CROSS JOIN LATERAL (
  SELECT count(*)::int AS pending_reservations
  FROM "Reservation" r
  WHERE r."userId" = u."id" AND r."status" = 'PENDING'
) res;

COMMENT ON VIEW v_user_loan_stats IS
  'Warstwa 2. Aktywne i przeterminowane wypożyczenia, oczekujące rezerwacje; '
  'can_borrow = konto aktywne, brak przeterminowanych, mniej niż 5 aktywnych (WF-16, WF-36).';

CREATE VIEW v_author_stats AS
SELECT
  a."id" AS author_id,
  (SELECT count(*)::int FROM "WorkAuthor" wa WHERE wa."authorId" = a."id") AS works_count
FROM "Author" a;

COMMENT ON VIEW v_author_stats IS
  'Warstwa 2. Liczba pozycji autora; autora z works_count > 0 nie można usunąć (WF-26).';

CREATE VIEW v_publisher_stats AS
SELECT
  p."id" AS publisher_id,
  (SELECT count(*)::int FROM "Edition" e WHERE e."publisherId" = p."id") AS editions_count,
  (SELECT count(*)::int
     FROM "Edition" e JOIN "Copy" c ON c."editionId" = e."id"
     WHERE e."publisherId" = p."id") AS copies_count
FROM "Publisher" p;

COMMENT ON VIEW v_publisher_stats IS
  'Warstwa 2. Liczba wydań i egzemplarzy wydawnictwa; wydawnictwa z wydaniami nie można usunąć (WF-28).';

-- ===========================================================================
-- Warstwa 3a. Widoki publiczne (gość, rola library_public)
-- Nie zawierają numerów inwentarzowych ani danych osób wypożyczających (WF-05).
-- ===========================================================================

CREATE VIEW v_public_catalog AS
SELECT
  w."id"                   AS work_id,
  w."title"                AS title,
  w."originalTitle"        AS original_title,
  w."originalYear"         AS original_year,
  w."description"          AS description,
  w."originalLanguageCode" AS original_language_code,
  lang."name"              AS original_language_name,
  (SELECT string_agg(p."firstName" || ' ' || p."lastName", ', ' ORDER BY wa."authorOrder")
     FROM "WorkAuthor" wa
     JOIN "Author" a ON a."id" = wa."authorId"
     JOIN "Person" p ON p."id" = a."personId"
     WHERE wa."workId" = w."id") AS authors,
  (SELECT string_agg(g."name", ', ' ORDER BY g."name")
     FROM "WorkGenre" wg
     JOIN "Genre" g ON g."id" = wg."genreId"
     WHERE wg."workId" = w."id") AS genres,
  av.editions_count,
  av.total_copies,
  av.available,
  av.on_loan,
  av.unavailable,
  av.is_available
FROM "Work" w
JOIN "Language" lang ON lang."code" = w."originalLanguageCode"
JOIN v_work_availability av ON av.work_id = w."id";

COMMENT ON VIEW v_public_catalog IS
  'Warstwa 3, gość. Pozycja katalogu z autorami, gatunkami i dostępnością (WF-01, WF-04, WF-05).';

CREATE VIEW v_public_edition AS
SELECT
  e."id"              AS edition_id,
  e."workId"          AS work_id,
  e."isbn"            AS isbn,
  e."publicationYear" AS publication_year,
  e."pageCount"       AS page_count,
  e."languageCode"    AS language_code,
  lang."name"         AS language_name,
  ct."name"           AS cover_type_name,
  pub."id"            AS publisher_id,
  pub."name"          AS publisher_name,
  pub."website"       AS publisher_website,
  seat.city           AS seat_city,
  seat.country_code   AS seat_country_code,
  seat.country_name   AS seat_country_name,
  ea.total_copies,
  ea.available,
  ea.on_loan,
  ea.unavailable
FROM "Edition" e
JOIN "Language" lang ON lang."code" = e."languageCode"
JOIN "CoverType" ct ON ct."id" = e."coverTypeId"
JOIN "Publisher" pub ON pub."id" = e."publisherId"
LEFT JOIN v_publisher_seat seat ON seat.publisher_id = pub."id"
JOIN v_edition_availability ea ON ea.edition_id = e."id";

COMMENT ON VIEW v_public_edition IS
  'Warstwa 3, gość. Wydanie z wydawnictwem, jego siedzibą i dostępnością egzemplarzy (WF-05).';

-- ===========================================================================
-- Warstwa 3b. Widoki czytelnika (rola library_member)
-- Zawierają user_id; aplikacja zawęża je do użytkownika wskazanego przez sesję.
-- ===========================================================================

CREATE VIEW v_member_loans AS
SELECT
  ls.loan_id,
  ls.user_id,
  ls.work_id,
  w."title" AS title,
  ls.inventory_no,
  ls.loaned_at,
  ls.due_at,
  ls.returned_at,
  ls.is_active,
  ls.is_overdue,
  ls.days_overdue
FROM v_loan_state ls
JOIN "Work" w ON w."id" = ls.work_id;

COMMENT ON VIEW v_member_loans IS
  'Warstwa 3, czytelnik. Własne wypożyczenia aktywne i zakończone (WF-09).';

CREATE VIEW v_member_reservations AS
SELECT
  rs.reservation_id,
  rs.user_id,
  rs.work_id,
  w."title" AS title,
  rs.status,
  rs.created_at,
  rs.closed_at,
  rs.is_pending,
  rs.queue_position
FROM v_reservation_state rs
JOIN "Work" w ON w."id" = rs.work_id;

COMMENT ON VIEW v_member_reservations IS
  'Warstwa 3, czytelnik. Własne rezerwacje z pozycją w kolejce (WF-09, WF-12).';

-- ===========================================================================
-- Warstwa 3c. Widoki bibliotekarza (rola library_librarian)
-- ===========================================================================

CREATE VIEW v_loan_details AS
SELECT
  ls.loan_id,
  ls.copy_id,
  ls.inventory_no,
  ls.edition_id,
  e."isbn"      AS isbn,
  ls.work_id,
  w."title"     AS title,
  ls.user_id,
  u."email"     AS user_email,
  p."firstName" AS user_first_name,
  p."lastName"  AS user_last_name,
  ls.loaned_at,
  ls.due_at,
  ls.returned_at,
  ls.is_active,
  ls.is_overdue,
  ls.days_overdue
FROM v_loan_state ls
JOIN "Edition" e ON e."id" = ls.edition_id
JOIN "Work" w ON w."id" = ls.work_id
JOIN "user" u ON u."id" = ls.user_id
JOIN "Person" p ON p."id" = u."personId";

COMMENT ON VIEW v_loan_details IS
  'Warstwa 3, bibliotekarz. Wypożyczenia z danymi czytelnika, egzemplarza i pozycji (WF-19, WF-20).';

CREATE VIEW v_overdue_loans AS
SELECT
  ld.*,
  (SELECT string_agg(ph."number", ', ' ORDER BY ph."number")
     FROM "UserPhone" up JOIN "Phone" ph ON ph."id" = up."phoneId"
     WHERE up."userId" = ld.user_id) AS user_phones
FROM v_loan_details ld
WHERE ld.is_overdue;

COMMENT ON VIEW v_overdue_loans IS
  'Warstwa 3, bibliotekarz. Aktywne wypożyczenia po terminie z telefonami czytelnika (WF-21).';

CREATE VIEW v_reservation_details AS
SELECT
  rs.reservation_id,
  rs.work_id,
  w."title"     AS title,
  rs.user_id,
  u."email"     AS user_email,
  p."firstName" AS user_first_name,
  p."lastName"  AS user_last_name,
  rs.status,
  rs.created_at,
  rs.closed_at,
  rs.is_pending,
  rs.queue_position,
  (rs.is_pending AND EXISTS (
    SELECT 1 FROM v_copy_state cs
    WHERE cs.work_id = rs.work_id AND cs.is_loanable
  )) AS ready_to_fulfill
FROM v_reservation_state rs
JOIN "Work" w ON w."id" = rs.work_id
JOIN "user" u ON u."id" = rs.user_id
JOIN "Person" p ON p."id" = u."personId";

COMMENT ON VIEW v_reservation_details IS
  'Warstwa 3, bibliotekarz. Rezerwacje z czytelnikiem, kolejką i gotowością do realizacji (WF-13, WF-14).';

CREATE VIEW v_user_overview AS
SELECT
  u."id"        AS user_id,
  p."firstName" AS first_name,
  p."lastName"  AS last_name,
  u."email"     AS email,
  u."pesel"     AS pesel,
  u."role"      AS role,
  u."isActive"  AS is_active,
  u."createdAt" AS created_at,
  (SELECT string_agg(ph."number", ', ' ORDER BY ph."number")
     FROM "UserPhone" up JOIN "Phone" ph ON ph."id" = up."phoneId"
     WHERE up."userId" = u."id") AS phones,
  (SELECT a."street" || ' ' || a."buildingNumber"
          || coalesce('/' || a."apartmentNumber", '')
          || ', ' || a."postalCode" || ' ' || a."city"
     FROM "UserAddress" ua JOIN "Address" a ON a."id" = ua."addressId"
     WHERE ua."userId" = u."id" AND ua."type" = 'MAIN') AS main_address,
  (SELECT count(*)::int FROM "UserAddress" ua
     WHERE ua."userId" = u."id" AND ua."type" <> 'MAIN') AS other_addresses_count,
  st.active_loans,
  st.overdue_loans,
  st.pending_reservations,
  st.can_borrow
FROM "user" u
JOIN "Person" p ON p."id" = u."personId"
JOIN v_user_loan_stats st ON st.user_id = u."id";

COMMENT ON VIEW v_user_overview IS
  'Warstwa 3, bibliotekarz. Konto z danymi kontaktowymi, adresem zamieszkania i licznikami (WF-36).';
