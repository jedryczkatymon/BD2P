-- =============================================================================
-- 00_drop.sql — usunięcie wszystkich obiektów schematu public
-- =============================================================================
-- Baza jest tworzona od zera z plików 01–07 (database first), dlatego przed
-- utworzeniem struktury usuwane są wszystkie widoki, tabele, typy i funkcje
-- schematu public. Obiekty należące do rozszerzeń (np. funkcje pg_trgm)
-- zostają. Plik można uruchomić także na pustej bazie.
--
-- UWAGA: usuwa wszystkie dane. Na bazie z danymi rzeczywistymi wykonuje się
-- kopię zapasową (pg_dump) przed uruchomieniem `pnpm db:create`.

DO $$
DECLARE
  obj record;
BEGIN
  -- Widoki (przed tabelami, od których zależą).
  FOR obj IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.objid = c.oid AND d.deptype = 'e'
      )
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS public.%I CASCADE', obj.relname);
  END LOOP;

  -- Tabele (CASCADE usuwa klucze obce, indeksy i wyzwalacze).
  FOR obj IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', obj.tablename);
  END LOOP;

  -- Typy wyliczeniowe (pozostałość wcześniejszych wersji schematu).
  FOR obj IN
    SELECT t.typname
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typtype = 'e'
  LOOP
    EXECUTE format('DROP TYPE IF EXISTS public.%I CASCADE', obj.typname);
  END LOOP;

  -- Funkcje projektu (bez funkcji rozszerzeń).
  FOR obj IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.objid = p.oid AND d.deptype = 'e'
      )
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', obj.signature);
  END LOOP;
END $$;
