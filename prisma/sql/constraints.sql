-- Ograniczenia integralności, których Prisma nie potrafi wyrazić w schema.prisma
-- (CHECK, wyzwalacze). Wszystkie indeksy, także częściowe i trigramowe,
-- są zadeklarowane w schema.prisma.
-- Plik jest idempotentny: można go uruchamiać wielokrotnie (`pnpm db:constraints`).
-- Uruchamiany automatycznie po `pnpm db:push` oraz na początku `pnpm db:seed`.

-- 1. Usunięcie dawnej synchronizacji Copy.status <-> Loan ------------------
--   Status egzemplarza opisuje tylko stan techniczny; wypożyczenie wynika z Loan.

DROP TRIGGER IF EXISTS loan_sync_copy_status ON "Loan";
DROP FUNCTION IF EXISTS sync_copy_status_on_loan();

-- 2. Co najwyżej jedno aktywne wypożyczenie na egzemplarz --------------------
--   Częściowy indeks unikalny loan_one_active_per_copy: schema.prisma (model Loan).

-- 3. Termin zwrotu musi być po dacie wypożyczenia ---------------------------

ALTER TABLE "Loan" DROP CONSTRAINT IF EXISTS loan_due_after_loaned;
ALTER TABLE "Loan"
  ADD CONSTRAINT loan_due_after_loaned CHECK ("dueAt" > "loanedAt");

-- 3b. PESEL: dokładnie 11 cyfr -----------------------------------------------

ALTER TABLE "user" DROP CONSTRAINT IF EXISTS user_pesel_format;
ALTER TABLE "user"
  ADD CONSTRAINT user_pesel_format CHECK ("pesel" ~ '^[0-9]{11}$');

-- 3c. Słowniki krajów i języków: kody ISO ----------------------------------

ALTER TABLE "Country" DROP CONSTRAINT IF EXISTS country_code_format;
ALTER TABLE "Country"
  ADD CONSTRAINT country_code_format CHECK ("code" ~ '^[A-Z]{2}$');

ALTER TABLE "Language" DROP CONSTRAINT IF EXISTS language_code_format;
ALTER TABLE "Language"
  ADD CONSTRAINT language_code_format CHECK ("code" ~ '^[a-z]{3}$');

-- 3d. Atrybuty autorów i wydawnictw -----------------------------------------

ALTER TABLE "Author" DROP CONSTRAINT IF EXISTS author_birth_year_range;
ALTER TABLE "Author"
  ADD CONSTRAINT author_birth_year_range
  CHECK ("birthYear" IS NULL OR "birthYear" BETWEEN -3000 AND 2100);

ALTER TABLE "Publisher" DROP CONSTRAINT IF EXISTS publisher_email_format;
ALTER TABLE "Publisher"
  ADD CONSTRAINT publisher_email_format
  CHECK ("email" IS NULL OR "email" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');

ALTER TABLE "Publisher" DROP CONSTRAINT IF EXISTS publisher_website_format;
ALTER TABLE "Publisher"
  ADD CONSTRAINT publisher_website_format
  CHECK ("website" IS NULL OR "website" ~ '^https?://');

-- 3e. Adresy: części niepuste, polski kod pocztowy NN-NNN dla PL ------------
--   Wydawnictwo zagraniczne może mieć kod w innym formacie.

ALTER TABLE "Address" DROP CONSTRAINT IF EXISTS address_postal_code_format;
ALTER TABLE "Address"
  ADD CONSTRAINT address_postal_code_format
  CHECK ("countryCode" <> 'PL' OR "postalCode" ~ '^[0-9]{2}-[0-9]{3}$');

ALTER TABLE "Address" DROP CONSTRAINT IF EXISTS address_parts_not_blank;
ALTER TABLE "Address"
  ADD CONSTRAINT address_parts_not_blank
  CHECK (
    btrim("street") <> ''
    AND btrim("buildingNumber") <> ''
    AND btrim("postalCode") <> ''
    AND btrim("city") <> ''
    AND ("apartmentNumber" IS NULL OR btrim("apartmentNumber") <> '')
  );

-- 3e'. Telefony: numer znormalizowany (opcjonalny "+", 6–15 cyfr) ----------
--   Aplikacja usuwa spacje, myślniki i nawiasy przed zapisem (normalizePhone).
--   Numer jest unikalny (jeden wiersz "Phone" na numer, użytkownicy przez "UserPhone").
--   Najwyżej jeden adres MAIN na właściciela wymuszają częściowe indeksy
--   unikalne user_address_one_main i publisher_address_one_main (schema.prisma).

ALTER TABLE "Phone" DROP CONSTRAINT IF EXISTS phone_number_format;
ALTER TABLE "Phone"
  ADD CONSTRAINT phone_number_format
  CHECK ("number" ~ '^\+?[0-9]{6,15}$');

-- 3f. Katalog: ISBN-13 i rok powstania pozycji -------------------------------
--   Cyfrę kontrolną ISBN sprawdza aplikacja; baza wymusza 13 cyfr
--   z prefiksem 978 lub 979.

ALTER TABLE "Edition" DROP CONSTRAINT IF EXISTS edition_isbn_format;
ALTER TABLE "Edition"
  ADD CONSTRAINT edition_isbn_format CHECK ("isbn" ~ '^97[89][0-9]{10}$');

-- Rok może być przybliżony („ok. 1850”, „XIX w.”), więc jest tekstem.
ALTER TABLE "Work" DROP CONSTRAINT IF EXISTS work_original_year_format;
ALTER TABLE "Work"
  ADD CONSTRAINT work_original_year_format
  CHECK (
    "originalYear" IS NULL
    OR (btrim("originalYear") <> '' AND char_length("originalYear") <= 30)
  );

-- 3g. Rezerwacja: data zamknięcia <=> status inny niż PENDING ---------------

ALTER TABLE "Reservation" DROP CONSTRAINT IF EXISTS reservation_closed_at_matches_status;
ALTER TABLE "Reservation"
  ADD CONSTRAINT reservation_closed_at_matches_status
  CHECK (("status" = 'PENDING') = ("closedAt" IS NULL));

ALTER TABLE "Reservation" DROP CONSTRAINT IF EXISTS reservation_closed_after_created;
ALTER TABLE "Reservation"
  ADD CONSTRAINT reservation_closed_after_created
  CHECK ("closedAt" IS NULL OR "closedAt" >= "createdAt");

-- 4. Reguły statusu egzemplarza względem wypożyczeń -------------------------
--   * aktywne wypożyczenie wymaga egzemplarza o statusie AVAILABLE
--     (zagubionego ani konserwowanego nie można wypożyczyć);
--   * egzemplarza z aktywnym wypożyczeniem nie można oznaczyć jako LOST
--     ani MAINTENANCE — najpierw trzeba zarejestrować zwrot.

--   Blokada FOR SHARE wiersza Copy usuwa wyścig z równoległą zmianą statusu:
--   UPDATE "Copy" czeka na zakończenie transakcji wypożyczenia i wtedy jego
--   wyzwalacz widzi już aktywne wypożyczenie (i odwrotnie — INSERT czeka na
--   UPDATE i widzi nowy status).

CREATE OR REPLACE FUNCTION check_copy_loanable() RETURNS trigger AS $$
DECLARE
  copy_status text;
BEGIN
  IF NEW."returnedAt" IS NULL THEN
    SELECT c."status"::text INTO copy_status
    FROM "Copy" c
    WHERE c."id" = NEW."copyId"
    FOR SHARE;
    IF copy_status IS NOT NULL AND copy_status <> 'AVAILABLE' THEN
      RAISE EXCEPTION 'Egzemplarz % nie ma statusu AVAILABLE', NEW."copyId"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS loan_copy_must_be_available ON "Loan";
CREATE TRIGGER loan_copy_must_be_available
  BEFORE INSERT OR UPDATE OF "copyId", "returnedAt" ON "Loan"
  FOR EACH ROW
  EXECUTE FUNCTION check_copy_loanable();

CREATE OR REPLACE FUNCTION check_copy_status_change() RETURNS trigger AS $$
BEGIN
  IF NEW."status" <> 'AVAILABLE' AND EXISTS (
    SELECT 1 FROM "Loan" l
    WHERE l."copyId" = NEW."id" AND l."returnedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'Egzemplarz % ma aktywne wypożyczenie', NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS copy_status_not_while_loaned ON "Copy";
CREATE TRIGGER copy_status_not_while_loaned
  BEFORE UPDATE OF "status" ON "Copy"
  FOR EACH ROW
  EXECUTE FUNCTION check_copy_status_change();
