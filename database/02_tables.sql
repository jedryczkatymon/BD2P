-- =============================================================================
-- 02_tables.sql — tabele, klucze i ograniczenia integralności
-- =============================================================================
-- Implementacja modelu fizycznego (sprawozdanie, rys. 3): 24 tabele modelu
-- oraz trzy tabele techniczne biblioteki uwierzytelniania Better Auth
-- (session, account, verification). Każda tabela definiuje klucz główny,
-- klucze obce z akcją referencyjną, NOT NULL, UNIQUE i CHECK.
--
-- Identyfikatory tekstowe mają wartość domyślną gen_random_uuid()::text,
-- a daty zdarzeń — bieżący czas UTC (kolumny TIMESTAMP(3) bez strefy
-- czasowej przechowują czas UTC).
-- Tabele są tworzone w kolejności zależności kluczy obcych.

-- -----------------------------------------------------------------------------
-- Słowniki
-- -----------------------------------------------------------------------------

-- Kraje: kod ISO 3166-1 alfa-2 (np. PL).
CREATE TABLE country (
  id                VARCHAR(2)   PRIMARY KEY,
  full_country_name VARCHAR(100) NOT NULL UNIQUE,
  CONSTRAINT country_code_format CHECK (id ~ '^[A-Z]{2}$')
);

-- Języki: kod ISO 639-2, trzy litery (np. pol).
CREATE TABLE language (
  code          VARCHAR(3)   PRIMARY KEY,
  language_name VARCHAR(100) NOT NULL UNIQUE,
  CONSTRAINT language_code_format CHECK (code ~ '^[a-z]{3}$')
);

-- Typy okładek (twarda, miękka, ...), zarządzane przez bibliotekarza.
CREATE TABLE cover (
  id         TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  cover_type VARCHAR(50) NOT NULL UNIQUE,
  CONSTRAINT cover_type_not_blank CHECK (btrim(cover_type) <> '')
);

CREATE TABLE genre (
  id         TEXT         PRIMARY KEY DEFAULT gen_random_uuid()::text,
  genre_name VARCHAR(100) NOT NULL UNIQUE,
  CONSTRAINT genre_name_not_blank CHECK (btrim(genre_name) <> '')
);

-- Role użytkowników biblioteki (LIBRARIAN, MEMBER) — 04_dictionaries.sql.
CREATE TABLE role (
  role_id   TEXT        PRIMARY KEY,
  role_name VARCHAR(50) NOT NULL UNIQUE
);

-- Statusy rezerwacji (PENDING, FULFILLED, CANCELLED) — 04_dictionaries.sql.
CREATE TABLE status (
  status_id   TEXT        PRIMARY KEY,
  status_name VARCHAR(30) NOT NULL UNIQUE
);

-- Stany techniczne egzemplarza (AVAILABLE, LOST, MAINTENANCE);
-- allows_loan określa, czy stan dopuszcza wypożyczenie.
CREATE TABLE tech_status (
  id          TEXT        PRIMARY KEY,
  copy_state  VARCHAR(30) NOT NULL UNIQUE,
  allows_loan BOOLEAN     NOT NULL
);

-- -----------------------------------------------------------------------------
-- Osoby i dane kontaktowe
-- -----------------------------------------------------------------------------

-- Osoba: uogólnienie użytkownika, autora i tłumacza.
CREATE TABLE person (
  id          TEXT         PRIMARY KEY DEFAULT gen_random_uuid()::text,
  first_name  VARCHAR(100) NOT NULL,
  middle_name VARCHAR(100),
  last_name   VARCHAR(100) NOT NULL,
  CONSTRAINT person_names_not_blank CHECK (
    btrim(first_name) <> ''
    AND btrim(last_name) <> ''
    AND (middle_name IS NULL OR btrim(middle_name) <> '')
  )
);

-- Adres; polski kod pocztowy 00-000 wymagany tylko dla adresów w Polsce.
CREATE TABLE address (
  id               TEXT         PRIMARY KEY DEFAULT gen_random_uuid()::text,
  street           VARCHAR(200) NOT NULL,
  building_number  VARCHAR(10)  NOT NULL,
  apartment_number VARCHAR(10),
  postal_code      VARCHAR(20)  NOT NULL,
  city             VARCHAR(100) NOT NULL,
  country_id       VARCHAR(2)   NOT NULL
    REFERENCES country (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT address_postal_code_format
    CHECK (country_id <> 'PL' OR postal_code ~ '^[0-9]{2}-[0-9]{3}$'),
  CONSTRAINT address_parts_not_blank CHECK (
    btrim(street) <> ''
    AND btrim(building_number) <> ''
    AND btrim(postal_code) <> ''
    AND btrim(city) <> ''
    AND (apartment_number IS NULL OR btrim(apartment_number) <> '')
  )
);

-- Numer telefonu zapisany raz (znormalizowany: opcjonalny "+" i 6–15 cyfr);
-- użytkownicy wskazują go przez user_phone.
CREATE TABLE phone (
  id     TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  number VARCHAR(16) NOT NULL UNIQUE,
  CONSTRAINT phone_number_format CHECK (number ~ '^\+?[0-9]{6,15}$')
);

-- -----------------------------------------------------------------------------
-- Użytkownicy
-- -----------------------------------------------------------------------------

-- Konto użytkownika biblioteki. PESEL ma typ VARCHAR(11) zamiast CHAR(11)
-- z modelu: CHECK wymusza dokładnie 11 cyfr, więc zbiór wartości jest ten
-- sam, a operator ILIKE na kolumnie varchar korzysta z indeksu trigramowego
-- (dla typu char wymagałby rzutowania w zapytaniu).
-- Kolumny name, email_verified, image,
-- created_at i updated_at są wymagane przez Better Auth; name jest polem
-- pochodnym (imię i nazwisko z person) aktualizowanym przez aplikację.
CREATE TABLE "user" (
  user_id        TEXT         PRIMARY KEY DEFAULT gen_random_uuid()::text,
  person_id      TEXT         NOT NULL UNIQUE
    REFERENCES person (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  email          VARCHAR(254) NOT NULL UNIQUE,
  pesel          VARCHAR(11)  NOT NULL UNIQUE,
  role_id        TEXT         NOT NULL DEFAULT 'MEMBER'
    REFERENCES role (role_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  active         BOOLEAN      NOT NULL DEFAULT true,
  name           VARCHAR(201) NOT NULL,
  email_verified BOOLEAN      NOT NULL DEFAULT false,
  image          TEXT,
  created_at     TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  updated_at     TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT user_pesel_format CHECK (pesel ~ '^[0-9]{11}$')
);

-- Związek użytkownik–adres (M:N) z typem adresu.
CREATE TABLE user_address (
  user_id      TEXT        NOT NULL
    REFERENCES "user" (user_id) ON UPDATE CASCADE ON DELETE CASCADE,
  address_id   TEXT        NOT NULL
    REFERENCES address (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  address_type VARCHAR(20) NOT NULL,
  PRIMARY KEY (user_id, address_id),
  CONSTRAINT user_address_type_domain
    CHECK (address_type IN ('MAIN', 'CORRESPONDENCE'))
);

-- Związek użytkownik–telefon (M:N).
CREATE TABLE user_phone (
  user_id  TEXT NOT NULL
    REFERENCES "user" (user_id) ON UPDATE CASCADE ON DELETE CASCADE,
  phone_id TEXT NOT NULL
    REFERENCES phone (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  PRIMARY KEY (user_id, phone_id)
);

-- -----------------------------------------------------------------------------
-- Katalog
-- -----------------------------------------------------------------------------

CREATE TABLE publisher (
  id             TEXT         PRIMARY KEY DEFAULT gen_random_uuid()::text,
  publisher_name VARCHAR(200) NOT NULL UNIQUE,
  website        VARCHAR(300),
  email          VARCHAR(254),
  CONSTRAINT publisher_name_not_blank CHECK (btrim(publisher_name) <> ''),
  CONSTRAINT publisher_email_format
    CHECK (email IS NULL OR email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  CONSTRAINT publisher_website_format
    CHECK (website IS NULL OR website ~ '^https?://')
);

-- Związek wydawnictwo–adres (M:N) z typem adresu (siedziba / korespondencyjny).
CREATE TABLE publisher_address (
  publisher_id TEXT        NOT NULL
    REFERENCES publisher (id) ON UPDATE CASCADE ON DELETE CASCADE,
  address_id   TEXT        NOT NULL
    REFERENCES address (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  address_type VARCHAR(20) NOT NULL,
  PRIMARY KEY (publisher_id, address_id),
  CONSTRAINT publisher_address_type_domain
    CHECK (address_type IN ('MAIN', 'CORRESPONDENCE'))
);

CREATE TABLE author (
  id         TEXT       PRIMARY KEY DEFAULT gen_random_uuid()::text,
  person_id  TEXT       NOT NULL UNIQUE
    REFERENCES person (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  birth_year INTEGER,
  country_id VARCHAR(2)
    REFERENCES country (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT author_birth_year_range
    CHECK (birth_year IS NULL OR birth_year BETWEEN -3000 AND 2100)
);

-- Utwór (pozycja katalogu) niezależny od konkretnego wydania.
-- original_publish_date może być przybliżone („ok. 1850”, „XIX w.”).
CREATE TABLE book (
  id                     TEXT         PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title                  VARCHAR(500) NOT NULL,
  original_title         VARCHAR(500),
  description            TEXT,
  original_language_code VARCHAR(3)   NOT NULL
    REFERENCES language (code) ON UPDATE CASCADE ON DELETE RESTRICT,
  original_publish_date  VARCHAR(30),
  country_origin_id      VARCHAR(2)
    REFERENCES country (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT book_title_not_blank CHECK (btrim(title) <> ''),
  CONSTRAINT book_original_publish_date_format
    CHECK (original_publish_date IS NULL OR btrim(original_publish_date) <> '')
);

-- Autorstwo (M:N) z kolejnością autorów. Unikalność kolejności jest
-- odroczona do końca transakcji, co pozwala zmienić kolejność autorów.
CREATE TABLE book_author (
  id           TEXT    PRIMARY KEY DEFAULT gen_random_uuid()::text,
  book_id      TEXT    NOT NULL
    REFERENCES book (id) ON UPDATE CASCADE ON DELETE CASCADE,
  author_id    TEXT    NOT NULL
    REFERENCES author (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  author_order INTEGER NOT NULL,
  CONSTRAINT book_author_book_id_author_id_key UNIQUE (book_id, author_id),
  CONSTRAINT book_author_book_id_author_order_key UNIQUE (book_id, author_order)
    DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT book_author_order_positive CHECK (author_order > 0)
);

CREATE TABLE book_genre (
  book_id  TEXT NOT NULL
    REFERENCES book (id) ON UPDATE CASCADE ON DELETE CASCADE,
  genre_id TEXT NOT NULL
    REFERENCES genre (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  PRIMARY KEY (book_id, genre_id)
);

-- Gatunki, w których pisze autor (M:N).
CREATE TABLE author_genre (
  author_id TEXT NOT NULL
    REFERENCES author (id) ON UPDATE CASCADE ON DELETE CASCADE,
  genre_id  TEXT NOT NULL
    REFERENCES genre (id) ON UPDATE CASCADE ON DELETE CASCADE,
  PRIMARY KEY (author_id, genre_id)
);

-- Wydanie utworu; tłumacz jest opcjonalną osobą.
CREATE TABLE edition (
  id               TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  book_id          TEXT        NOT NULL
    REFERENCES book (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  isbn             VARCHAR(13) NOT NULL UNIQUE,
  page_count       INTEGER     NOT NULL,
  publication_year INTEGER     NOT NULL,
  cover_type_id    TEXT        NOT NULL
    REFERENCES cover (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  language_code    VARCHAR(3)  NOT NULL
    REFERENCES language (code) ON UPDATE CASCADE ON DELETE RESTRICT,
  publisher_id     TEXT        NOT NULL
    REFERENCES publisher (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  translator_id    TEXT
    REFERENCES person (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  -- ISBN-13: 13 cyfr z prefiksem 978/979; cyfrę kontrolną sprawdza aplikacja.
  CONSTRAINT edition_isbn_format CHECK (isbn ~ '^97[89][0-9]{10}$'),
  CONSTRAINT edition_page_count_positive CHECK (page_count > 0)
);

-- Fizyczny egzemplarz. Wypożyczenie nie jest stanem technicznym: wynika
-- z istnienia aktywnego wypożyczenia (loan.return_date IS NULL).
CREATE TABLE copy (
  copy_id             TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  edition_id          TEXT        NOT NULL
    REFERENCES edition (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  inventory_number    VARCHAR(50) NOT NULL UNIQUE,
  status_technical_id TEXT        NOT NULL DEFAULT 'AVAILABLE'
    REFERENCES tech_status (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT copy_inventory_number_not_blank CHECK (btrim(inventory_number) <> '')
);

-- -----------------------------------------------------------------------------
-- Obieg zbiorów
-- -----------------------------------------------------------------------------

-- Rezerwacja utworu. Status nowej rezerwacji nadaje wyzwalacz
-- (05_triggers.sql). Para (reservation_id, user_id) jest celem złożonego
-- klucza obcego z loan.
CREATE TABLE reservation (
  reservation_id TEXT         PRIMARY KEY DEFAULT gen_random_uuid()::text,
  book_id        TEXT         NOT NULL
    REFERENCES book (id) ON UPDATE CASCADE ON DELETE CASCADE,
  user_id        TEXT         NOT NULL
    REFERENCES "user" (user_id) ON UPDATE CASCADE ON DELETE CASCADE,
  created_at     TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  closed_at      TIMESTAMP(3),
  status_id      TEXT         NOT NULL
    REFERENCES status (status_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT reservation_reservation_id_user_id_key UNIQUE (reservation_id, user_id),
  -- Data zamknięcia <=> status inny niż oczekujący.
  CONSTRAINT reservation_closed_at_matches_status
    CHECK ((status_id = 'PENDING') = (closed_at IS NULL)),
  CONSTRAINT reservation_closed_after_created
    CHECK (closed_at IS NULL OR closed_at >= created_at)
);

-- Wypożyczenie egzemplarza; aktywne <=> return_date IS NULL.
-- reservation_id (opcjonalny, unikalny) wskazuje rezerwację zrealizowaną tym
-- wypożyczeniem; złożony klucz obcy (reservation_id, user_id) gwarantuje,
-- że jest to rezerwacja tego samego użytkownika.
CREATE TABLE loan (
  loan_id        TEXT         PRIMARY KEY DEFAULT gen_random_uuid()::text,
  reservation_id TEXT         UNIQUE,
  user_id        TEXT         NOT NULL
    REFERENCES "user" (user_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  copy_id        TEXT         NOT NULL
    REFERENCES copy (copy_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  start_date     TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  due_date       TIMESTAMP(3) NOT NULL,
  return_date    TIMESTAMP(3),
  CONSTRAINT loan_reservation_user_fkey
    FOREIGN KEY (reservation_id, user_id)
    REFERENCES reservation (reservation_id, user_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  -- Przy powyższym kluczu obcym reservation_id wyznacza user_id, więc ta
  -- unikalność jest równoważna UNIQUE (reservation_id). Jawnie zadeklarowana
  -- para kolumn klucza obcego pozwala odczytać związek rezerwacja–wypożyczenie
  -- jako 1:1 (0..1) także narzędziom introspekcji (Prisma).
  CONSTRAINT loan_reservation_id_user_id_key UNIQUE (reservation_id, user_id),
  CONSTRAINT loan_due_after_loaned CHECK (due_date > start_date),
  CONSTRAINT loan_returned_after_loaned
    CHECK (return_date IS NULL OR return_date >= start_date)
);

-- -----------------------------------------------------------------------------
-- Tabele techniczne Better Auth (sesje, konta logowania, tokeny)
-- -----------------------------------------------------------------------------

CREATE TABLE session (
  id         TEXT         PRIMARY KEY,
  expires_at TIMESTAMP(3) NOT NULL,
  token      TEXT         NOT NULL UNIQUE,
  created_at TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  ip_address TEXT,
  user_agent TEXT,
  user_id    TEXT         NOT NULL
    REFERENCES "user" (user_id) ON UPDATE CASCADE ON DELETE CASCADE
);

CREATE TABLE account (
  id                       TEXT         PRIMARY KEY,
  account_id               TEXT         NOT NULL,
  provider_id              TEXT         NOT NULL,
  user_id                  TEXT         NOT NULL
    REFERENCES "user" (user_id) ON UPDATE CASCADE ON DELETE CASCADE,
  access_token             TEXT,
  refresh_token            TEXT,
  id_token                 TEXT,
  access_token_expires_at  TIMESTAMP(3),
  refresh_token_expires_at TIMESTAMP(3),
  scope                    TEXT,
  password                 TEXT,
  created_at               TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  updated_at               TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
);

CREATE TABLE verification (
  id         TEXT         PRIMARY KEY,
  identifier TEXT         NOT NULL,
  value      TEXT         NOT NULL,
  expires_at TIMESTAMP(3) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
);
