-- Usuwa wszystkie widoki aplikacji (v_*) ze schematu public.
-- Uruchamiany przed views.sql (widoki są tworzone od nowa, bo CREATE OR REPLACE
-- VIEW nie pozwala zmienić listy kolumn) oraz przed `prisma db push`
-- (`apply-constraints.ts --drop-views`): PostgreSQL nie pozwala zmienić typu
-- ani usunąć kolumny, od której zależy widok.

DO $$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT viewname FROM pg_views
    WHERE schemaname = 'public' AND viewname LIKE 'v\_%'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS public.%I CASCADE', v.viewname);
  END LOOP;
END $$;
