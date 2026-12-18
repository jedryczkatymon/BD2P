-- =============================================================================
-- 03_indexes.sql — indeksy
-- =============================================================================
-- Klucze główne i ograniczenia UNIQUE z 02_tables.sql tworzą indeksy
-- automatycznie. Ten plik dodaje:
--   1. indeksy B-tree kolumn kluczy obcych (PostgreSQL nie tworzy ich sam)
--      oraz indeksy filtrów i sortowania,
--   2. indeksy trigramowe GIN (pg_trgm) dla wyszukiwania fragmentu tekstu,
--   3. indeksy częściowe, w tym cztery unikalne pełniące rolę ograniczeń.
-- Każdy indeks odpowiada konkretnemu zapytaniu aplikacji.

-- -----------------------------------------------------------------------------
-- 1. Indeksy B-tree
-- -----------------------------------------------------------------------------

-- Osoby: listy czytelników i autorów w kolejności nazwisk.
CREATE INDEX person_last_name_first_name_idx ON person (last_name, first_name);

-- Użytkownicy: klucz obcy roli.
CREATE INDEX user_role_id_idx ON "user" (role_id);

-- Better Auth: sesje, konta logowania i tokeny.
CREATE INDEX session_user_id_idx ON session (user_id);
CREATE INDEX session_expires_at_idx ON session (expires_at);
CREATE INDEX account_user_id_idx ON account (user_id);
CREATE INDEX account_provider_id_account_id_idx ON account (provider_id, account_id);
CREATE INDEX verification_identifier_idx ON verification (identifier);
CREATE INDEX verification_expires_at_idx ON verification (expires_at);

-- Utwory: sortowanie i stronicowanie katalogu, klucze obce słowników.
CREATE INDEX book_title_idx ON book (title);
CREATE INDEX book_original_language_code_idx ON book (original_language_code);
CREATE INDEX book_country_origin_id_idx ON book (country_origin_id);

-- Autorzy i adresy: klucze obce słownika krajów (filtr kraju autora).
CREATE INDEX author_country_id_idx ON author (country_id);
CREATE INDEX address_country_id_idx ON address (country_id);

-- Drugi kierunek związków M:N (pierwszy obsługuje klucz główny);
-- sprawdzenie, czy adres lub numer jest jeszcze używany.
CREATE INDEX user_address_address_id_idx ON user_address (address_id);
CREATE INDEX publisher_address_address_id_idx ON publisher_address (address_id);
CREATE INDEX user_phone_phone_id_idx ON user_phone (phone_id);

-- Indeksy pokrywające drugiego kierunku związków z gatunkami i autorami.
CREATE INDEX book_author_author_id_book_id_idx ON book_author (author_id, book_id);
CREATE INDEX book_genre_genre_id_book_id_idx ON book_genre (genre_id, book_id);
CREATE INDEX author_genre_genre_id_author_id_idx ON author_genre (genre_id, author_id);

-- Wydania: lista wydań utworu w kolejności wyświetlania (najnowsze najpierw),
-- filtry katalogu i klucze obce.
CREATE INDEX edition_book_id_publication_year_isbn_idx
  ON edition (book_id, publication_year DESC, isbn);
CREATE INDEX edition_publisher_id_idx ON edition (publisher_id);
CREATE INDEX edition_language_code_idx ON edition (language_code);
CREATE INDEX edition_cover_type_id_idx ON edition (cover_type_id);
CREATE INDEX edition_translator_id_idx ON edition (translator_id);
CREATE INDEX edition_publication_year_idx ON edition (publication_year);

-- Egzemplarze wydania według numeru inwentarzowego; stan techniczny.
CREATE INDEX copy_edition_id_inventory_number_idx ON copy (edition_id, inventory_number);
CREATE INDEX copy_status_technical_id_idx ON copy (status_technical_id);

-- Wypożyczenia: klucze obce i warunki zakresowe według terminu zwrotu.
CREATE INDEX loan_user_id_idx ON loan (user_id);
CREATE INDEX loan_copy_id_idx ON loan (copy_id);
CREATE INDEX loan_due_date_idx ON loan (due_date);

-- Rezerwacje utworu i użytkownika o określonym statusie.
CREATE INDEX reservation_book_id_status_id_idx ON reservation (book_id, status_id);
CREATE INDEX reservation_user_id_status_id_idx ON reservation (user_id, status_id);
CREATE INDEX reservation_status_id_idx ON reservation (status_id);

-- -----------------------------------------------------------------------------
-- 2. Indeksy trigramowe GIN (ILIKE '%fragment%')
-- -----------------------------------------------------------------------------

CREATE INDEX user_email_trgm ON "user" USING gin (email gin_trgm_ops);
CREATE INDEX user_name_trgm ON "user" USING gin (name gin_trgm_ops);
CREATE INDEX user_pesel_trgm ON "user" USING gin (pesel gin_trgm_ops);
CREATE INDEX phone_number_trgm ON phone USING gin (number gin_trgm_ops);
CREATE INDEX address_street_trgm ON address USING gin (street gin_trgm_ops);
CREATE INDEX address_city_trgm ON address USING gin (city gin_trgm_ops);
CREATE INDEX address_postal_code_trgm ON address USING gin (postal_code gin_trgm_ops);
CREATE INDEX person_first_name_trgm ON person USING gin (first_name gin_trgm_ops);
CREATE INDEX person_last_name_trgm ON person USING gin (last_name gin_trgm_ops);
CREATE INDEX publisher_name_trgm ON publisher USING gin (publisher_name gin_trgm_ops);
CREATE INDEX genre_name_trgm ON genre USING gin (genre_name gin_trgm_ops);
CREATE INDEX book_title_trgm ON book USING gin (title gin_trgm_ops);
CREATE INDEX book_original_title_trgm ON book USING gin (original_title gin_trgm_ops);
CREATE INDEX book_original_publish_date_trgm ON book USING gin (original_publish_date gin_trgm_ops);
CREATE INDEX edition_isbn_trgm ON edition USING gin (isbn gin_trgm_ops);
CREATE INDEX copy_inventory_number_trgm ON copy USING gin (inventory_number gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- 3. Indeksy częściowe
-- -----------------------------------------------------------------------------

-- Najwyżej jedno aktywne wypożyczenie egzemplarza (dowolnie wiele zakończonych).
CREATE UNIQUE INDEX loan_one_active_per_copy
  ON loan (copy_id) WHERE return_date IS NULL;
-- Lista aktywnych wypożyczeń według terminu, liczba przeterminowanych.
CREATE INDEX loan_active_due
  ON loan (due_date) WHERE return_date IS NULL;
-- Limit i przeterminowane wypożyczenia czytelnika.
CREATE INDEX loan_active_user_due
  ON loan (user_id, due_date) WHERE return_date IS NULL;
-- Archiwum wypożyczeń.
CREATE INDEX loan_history_returned
  ON loan (return_date DESC) WHERE return_date IS NOT NULL;
-- Historia wypożyczeń na koncie czytelnika.
CREATE INDEX loan_history_user_returned
  ON loan (user_id, return_date DESC) WHERE return_date IS NOT NULL;

-- Najwyżej jedna oczekująca rezerwacja utworu przez użytkownika.
CREATE UNIQUE INDEX reservation_one_pending_per_user_book
  ON reservation (user_id, book_id) WHERE status_id = 'PENDING';
-- Kolejka oczekujących rezerwacji.
CREATE INDEX reservation_pending_created
  ON reservation (created_at) WHERE status_id = 'PENDING';
-- Oczekujące rezerwacje na koncie czytelnika.
CREATE INDEX reservation_pending_user_created
  ON reservation (user_id, created_at) WHERE status_id = 'PENDING';
-- Archiwum rezerwacji.
CREATE INDEX reservation_history_closed
  ON reservation (closed_at DESC) WHERE status_id <> 'PENDING';

-- Sprawne egzemplarze wydania: filtr „tylko dostępne”, realizacja rezerwacji.
CREATE INDEX copy_available_edition
  ON copy (edition_id) WHERE status_technical_id = 'AVAILABLE';

-- Najwyżej jeden adres zamieszkania użytkownika i jedna siedziba wydawnictwa.
CREATE UNIQUE INDEX user_address_one_main
  ON user_address (user_id) WHERE address_type = 'MAIN';
CREATE UNIQUE INDEX publisher_address_one_main
  ON publisher_address (publisher_id) WHERE address_type = 'MAIN';
