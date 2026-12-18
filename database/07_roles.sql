-- =============================================================================
-- 07_roles.sql — role PostgreSQL odbiorców widoków warstwy 3
-- =============================================================================
-- Hierarchia (dziedziczenie przez członkostwo):
--   library_public    — gość: widoki publiczne katalogu i słowniki;
--   library_member    — czytelnik: + własne wypożyczenia i rezerwacje;
--   library_librarian — bibliotekarz: + widoki panelu oraz warstwy 1 i 2.
-- Role nie mają prawa logowania (NOLOGIN) i żadnych uprawnień do tabel
-- z danymi: odczyt odbywa się wyłącznie przez widoki, które działają z prawami
-- właściciela. Konto aplikacji (właściciel schematu) zachowuje swoje
-- uprawnienia.
--
-- Role są obiektami klastra, a nie bazy, więc 00_drop.sql ich nie usuwa;
-- skrypt tworzy je tylko wtedy, gdy nie istnieją. Serwery zarządzane bez
-- prawa CREATEROLE (np. Prisma Postgres) odrzucają CREATE ROLE kodem 42501 —
-- wtedy konfiguracja ról jest pomijana z komunikatem.

DO $$
BEGIN
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'library_public') THEN
      CREATE ROLE library_public NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'library_member') THEN
      CREATE ROLE library_member NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'library_librarian') THEN
      CREATE ROLE library_librarian NOLOGIN;
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'Pominięto role library_*: brak uprawnienia CREATEROLE (%).', SQLERRM;
    RETURN;
  END;

  IF NOT pg_has_role('library_member', 'library_public', 'MEMBER') THEN
    GRANT library_public TO library_member;
  END IF;
  IF NOT pg_has_role('library_librarian', 'library_member', 'MEMBER') THEN
    GRANT library_member TO library_librarian;
  END IF;

  GRANT USAGE ON SCHEMA public TO library_public;
  REVOKE ALL ON ALL TABLES IN SCHEMA public
    FROM library_public, library_member, library_librarian;

  -- Gość: katalog i słowniki potrzebne do filtrów (WF-01 – WF-05).
  GRANT SELECT ON v_public_catalog, v_public_edition TO library_public;
  GRANT SELECT ON country, language, genre, cover TO library_public;

  -- Czytelnik: własne konto (WF-09). Zawężenie do użytkownika robi aplikacja.
  GRANT SELECT ON v_member_loans, v_member_reservations TO library_member;

  -- Bibliotekarz: panel (WF-13, WF-19 – WF-21, WF-36) i widoki pomocnicze.
  GRANT SELECT ON
    v_loan_details, v_overdue_loans, v_reservation_details, v_user_overview,
    v_edition_availability, v_book_availability, v_user_loan_stats,
    v_author_stats, v_publisher_stats,
    v_copy_state, v_loan_state, v_reservation_state, v_publisher_seat
  TO library_librarian;
END $$;
