-- =============================================================================
-- 05_triggers.sql — funkcje PL/pgSQL i wyzwalacze
-- =============================================================================
-- Reguły, których nie da się wyrazić przez CHECK, klucz obcy ani indeks,
-- bo dotyczą kilku tabel albo przejść między stanami. Dziesięć wyzwalaczy
-- w trzech grupach:
--   A. zgodność utworu z rezerwacją (4),
--   B. stan techniczny egzemplarza (2),
--   C. cykl życia rezerwacji (4).
-- Naruszenie reguły zgłasza błąd SQLSTATE 23514 (check_violation), tak jak
-- naruszenie ograniczenia CHECK; transakcja jest wtedy wycofywana.

-- Identyfikator statusu rezerwacji ustalany po jego unikalnej nazwie.
CREATE FUNCTION reservation_status_id(p_name TEXT) RETURNS TEXT
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_id TEXT;
BEGIN
  SELECT s.status_id INTO v_id FROM status s WHERE s.status_name = p_name;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Brak statusu rezerwacji „%” w słowniku status', p_name;
  END IF;
  RETURN v_id;
END;
$$;

-- =============================================================================
-- A. Zgodność utworu z rezerwacją
-- =============================================================================
-- Wypożyczenie realizujące rezerwację (loan.reservation_id) musi dotyczyć
-- egzemplarza wydania zarezerwowanego utworu. Reguła łączy cztery tabele
-- (loan → copy → edition → book ← reservation), więc pilnują jej wyzwalacze
-- na każdej kolumnie, której zmiana mogłaby ją naruszyć.

-- A1. Nowe wypożyczenie lub zmiana egzemplarza / rezerwacji wypożyczenia.
CREATE FUNCTION check_loan_matches_reservation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_reserved_book TEXT;
  v_copy_book     TEXT;
BEGIN
  IF NEW.reservation_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT r.book_id INTO v_reserved_book
  FROM reservation r
  WHERE r.reservation_id = NEW.reservation_id;

  SELECT e.book_id INTO v_copy_book
  FROM copy c
  JOIN edition e ON e.id = c.edition_id
  WHERE c.copy_id = NEW.copy_id;

  -- Brak rezerwacji lub egzemplarza zgłosi klucz obcy.
  IF v_reserved_book IS DISTINCT FROM v_copy_book
     AND v_reserved_book IS NOT NULL AND v_copy_book IS NOT NULL THEN
    RAISE EXCEPTION 'Egzemplarz % nie należy do utworu zarezerwowanego w rezerwacji %',
      NEW.copy_id, NEW.reservation_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER loan_matches_reservation
  BEFORE INSERT OR UPDATE OF reservation_id, copy_id ON loan
  FOR EACH ROW
  EXECUTE FUNCTION check_loan_matches_reservation();

-- A2. Zmiana utworu rezerwacji zrealizowanej wypożyczeniem.
CREATE FUNCTION check_reservation_book_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM loan l
    JOIN copy c ON c.copy_id = l.copy_id
    JOIN edition e ON e.id = c.edition_id
    WHERE l.reservation_id = NEW.reservation_id
      AND e.book_id <> NEW.book_id
  ) THEN
    RAISE EXCEPTION 'Rezerwacja % została zrealizowana wypożyczeniem innego utworu',
      NEW.reservation_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reservation_book_matches_loan
  BEFORE UPDATE OF book_id ON reservation
  FOR EACH ROW
  WHEN (OLD.book_id IS DISTINCT FROM NEW.book_id)
  EXECUTE FUNCTION check_reservation_book_change();

-- A3. Przeniesienie egzemplarza do innego wydania.
CREATE FUNCTION check_copy_edition_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM loan l
    JOIN reservation r ON r.reservation_id = l.reservation_id
    JOIN edition e ON e.id = NEW.edition_id
    WHERE l.copy_id = NEW.copy_id
      AND r.book_id <> e.book_id
  ) THEN
    RAISE EXCEPTION 'Egzemplarz % realizował rezerwację innego utworu niż wydanie %',
      NEW.copy_id, NEW.edition_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER copy_edition_matches_reservation
  BEFORE UPDATE OF edition_id ON copy
  FOR EACH ROW
  WHEN (OLD.edition_id IS DISTINCT FROM NEW.edition_id)
  EXECUTE FUNCTION check_copy_edition_change();

-- A4. Przypisanie wydania do innego utworu.
CREATE FUNCTION check_edition_book_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM copy c
    JOIN loan l ON l.copy_id = c.copy_id
    JOIN reservation r ON r.reservation_id = l.reservation_id
    WHERE c.edition_id = NEW.id
      AND r.book_id <> NEW.book_id
  ) THEN
    RAISE EXCEPTION 'Egzemplarze wydania % realizowały rezerwacje innego utworu',
      NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER edition_book_matches_reservation
  BEFORE UPDATE OF book_id ON edition
  FOR EACH ROW
  WHEN (OLD.book_id IS DISTINCT FROM NEW.book_id)
  EXECUTE FUNCTION check_edition_book_change();

-- =============================================================================
-- B. Stan techniczny egzemplarza
-- =============================================================================

-- B1. Aktywne wypożyczenie wymaga stanu technicznego z allows_loan = true.
-- FOR SHARE blokuje wiersz egzemplarza do końca transakcji, więc równoległa
-- zmiana stanu technicznego czeka na jej zakończenie. Zakończonych
-- wypożyczeń (historia) reguła nie dotyczy.
CREATE FUNCTION check_copy_loanable() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_allows_loan BOOLEAN;
BEGIN
  IF NEW.return_date IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT ts.allows_loan INTO v_allows_loan
  FROM copy c
  JOIN tech_status ts ON ts.id = c.status_technical_id
  WHERE c.copy_id = NEW.copy_id
  FOR SHARE OF c;

  IF v_allows_loan IS FALSE THEN
    RAISE EXCEPTION 'Stan techniczny egzemplarza % nie dopuszcza wypożyczenia',
      NEW.copy_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER loan_copy_must_be_available
  BEFORE INSERT OR UPDATE OF copy_id, return_date ON loan
  FOR EACH ROW
  EXECUTE FUNCTION check_copy_loanable();

-- B2. Wypożyczonemu egzemplarzowi nie można nadać stanu wykluczającego
-- wypożyczenie (zagubiony, w konserwacji) przed jego zwrotem.
CREATE FUNCTION check_copy_status_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (SELECT ts.allows_loan FROM tech_status ts WHERE ts.id = NEW.status_technical_id)
     AND EXISTS (
       SELECT 1 FROM loan l
       WHERE l.copy_id = NEW.copy_id AND l.return_date IS NULL
     ) THEN
    RAISE EXCEPTION 'Egzemplarz % ma aktywne wypożyczenie', NEW.copy_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER copy_status_not_while_loaned
  BEFORE UPDATE OF status_technical_id ON copy
  FOR EACH ROW
  WHEN (OLD.status_technical_id IS DISTINCT FROM NEW.status_technical_id)
  EXECUTE FUNCTION check_copy_status_change();

-- =============================================================================
-- C. Cykl życia rezerwacji
-- =============================================================================
-- Dozwolone przejścia: oczekująca → anulowana, oczekująca → zrealizowana
-- (tylko przez wypożyczenie wskazujące rezerwację). Statusy końcowe są
-- niezmienne.

-- C1. Nowa rezerwacja ma status oczekujący (nadawany, gdy go nie podano).
CREATE FUNCTION set_reservation_initial_status() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_pending TEXT := reservation_status_id('oczekująca');
BEGIN
  IF NEW.status_id IS NULL THEN
    NEW.status_id := v_pending;
  ELSIF NEW.status_id <> v_pending THEN
    RAISE EXCEPTION 'Nowa rezerwacja musi mieć status oczekujący'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reservation_initial_status
  BEFORE INSERT ON reservation
  FOR EACH ROW
  EXECUTE FUNCTION set_reservation_initial_status();

-- C2. Kontrola zmiany statusu i ustawienie daty zamknięcia.
CREATE FUNCTION check_reservation_status_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_pending   TEXT := reservation_status_id('oczekująca');
  v_fulfilled TEXT := reservation_status_id('zrealizowana');
  v_cancelled TEXT := reservation_status_id('anulowana');
BEGIN
  -- Rezerwacja zamknięta jest niezmienna (status i data zamknięcia).
  IF OLD.status_id <> v_pending THEN
    IF NEW.status_id IS DISTINCT FROM OLD.status_id
       OR NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
      RAISE EXCEPTION 'Rezerwacja % jest zamknięta; jej status nie może być zmieniony',
        OLD.reservation_id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status_id = v_pending THEN
    -- Bez zmiany statusu; spójność closed_at sprawdza CHECK.
    RETURN NEW;
  ELSIF NEW.status_id = v_fulfilled THEN
    IF NOT EXISTS (
      SELECT 1 FROM loan l WHERE l.reservation_id = NEW.reservation_id
    ) THEN
      RAISE EXCEPTION 'Rezerwację % realizuje wyłącznie wypożyczenie, które ją wskazuje',
        NEW.reservation_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status_id <> v_cancelled THEN
    RAISE EXCEPTION 'Niedozwolona zmiana statusu rezerwacji %', NEW.reservation_id
      USING ERRCODE = 'check_violation';
  END IF;

  NEW.closed_at := coalesce(NEW.closed_at, now() AT TIME ZONE 'UTC');
  RETURN NEW;
END;
$$;

CREATE TRIGGER reservation_status_transition
  BEFORE UPDATE OF status_id, closed_at ON reservation
  FOR EACH ROW
  EXECUTE FUNCTION check_reservation_status_change();

-- C3. Wypożyczenie wskazujące rezerwację realizuje ją: rezerwacja musi być
-- oczekująca i otrzymuje status zrealizowany z datą zamknięcia równą dacie
-- wypożyczenia. Wyzwalacz AFTER widzi już wstawiony wiersz loan, którego
-- wymaga kontrola C2.
CREATE FUNCTION fulfill_reservation_on_loan() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE reservation
  SET status_id = reservation_status_id('zrealizowana'),
      closed_at = NEW.start_date
  WHERE reservation_id = NEW.reservation_id
    AND status_id = reservation_status_id('oczekująca');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rezerwacja % nie jest oczekująca', NEW.reservation_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER loan_fulfills_reservation
  AFTER INSERT ON loan
  FOR EACH ROW
  WHEN (NEW.reservation_id IS NOT NULL)
  EXECUTE FUNCTION fulfill_reservation_on_loan();

-- C4. Powiązania wypożyczenia z rezerwacją nie można zmienić ani usunąć
-- wypożyczenia, które zrealizowało rezerwację (status zrealizowany utraciłby
-- uzasadnienie).
CREATE FUNCTION protect_loan_reservation_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.reservation_id IS NOT NULL THEN
      RAISE EXCEPTION 'Wypożyczenia % realizującego rezerwację nie można usunąć',
        OLD.loan_id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.reservation_id IS DISTINCT FROM OLD.reservation_id THEN
    RAISE EXCEPTION 'Powiązania wypożyczenia % z rezerwacją nie można zmienić',
      OLD.loan_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER loan_reservation_link_immutable
  BEFORE UPDATE OF reservation_id OR DELETE ON loan
  FOR EACH ROW
  EXECUTE FUNCTION protect_loan_reservation_link();
