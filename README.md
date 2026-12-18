# Baza danych książek — system wypożyczeń bibliotecznych

Referencja modelu danych, logiki biznesowej i funkcji aplikacji BD2P oraz instrukcja uruchomienia (T3 Stack: Next.js, TypeScript, Tailwind, tRPC, Prisma, PostgreSQL, Better Auth, Biome, pnpm).

Projekt realizuje podejście **database first**: strukturę bazy (tabele, klucze, CHECK, indeksy, wyzwalacze, widoki, role) definiują wyłącznie skrypty SQL w katalogu [database/](database), zgodne z modelem fizycznym ze sprawozdania (nazwy tabel i kolumn w snake_case: `book`, `copy.inventory_number`, `loan.start_date` …). Plik [prisma/schema.prisma](prisma/schema.prisma) jest **generowany z istniejącej bazy** (`prisma db pull`), a Prisma Client służy tylko jako typowany klient zapytań. Nazwy w kliencie odpowiadają modelowi fizycznemu 1:1: model to nazwa tabeli lub widoku w PascalCase (`book` → `Book`, `v_member_loans` → `VMemberLoans`), pole to nazwa kolumny w camelCase (`loan.start_date` → `Loan.startDate`, `copy.inventory_number` → `Copy.inventoryNumber`); zapisują to `@@map` / `@map`, które introspekcja zachowuje (zob. [Zmiana struktury bazy](#zmiana-struktury-bazy-database-first)).

Ten dokument opisuje, jak encje się łączą, jakie reguły obowiązują w systemie i co oferuje aplikacja.

## Uruchomienie

Wersja wdrożona jest dostępna w przeglądarce: [https://bd2p.vercel.app/](https://bd2p.vercel.app/).

Wymagania (lokalnie): Node.js, pnpm, Docker (opcjonalnie — skrypt `start-database.sh` uruchamia Postgresa).

1. Skopiuj env: `cp .env.example .env` i ustaw:
   - `DATABASE_URL` — połączenie z PostgreSQL,
   - `BETTER_AUTH_SECRET` — sekret Better Auth (np. `openssl rand -base64 32`),
   - `BETTER_AUTH_URL` — adres aplikacji (lokalnie `http://localhost:3000`).
2. Uruchom Postgres (np. `./start-database.sh` albo własna instancja).
3. Zainstaluj zależności: `pnpm install`
4. Utwórz bazę ze skryptów SQL: `pnpm db:create` ([database/apply.ts](database/apply.ts) wykonuje pliki `database/NN_*.sql` w kolejności nazw, w jednej transakcji; wymaga rozszerzenia `pg_trgm`, dostępnego w obrazie `postgres`). **Usuwa wszystkie istniejące obiekty projektu wraz z danymi** (`00_drop.sql`). Odpowiednik bez Node.js:
   ```bash
   for f in database/0*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f "$f"; done
   ```
5. Wygeneruj klienta Prisma: `pnpm prisma generate` (robi to też `postinstall`; `schema.prisma` jest w repozytorium, więc `db:pull` nie jest potrzebny przy samym uruchomieniu).
6. Wypełnij dane testowe: `pnpm db:seed` (skrypt [prisma/seed.ts](prisma/seed.ts)). Kroki 4 i 6 łączy `pnpm db:reset`.
7. Dev server: `pnpm dev` → [http://localhost:3000](http://localhost:3000)

### Zmiana struktury bazy (database first)

1. Zmień odpowiedni plik w [database/](database) (np. kolumnę w `02_tables.sql`, indeks w `03_indexes.sql`).
2. `pnpm db:create` — odtworzenie bazy z SQL (dane trzeba potem wstawić ponownie: `pnpm db:seed`).
3. `pnpm db:pull` — introspekcja: `prisma db pull` nadpisuje `schema.prisma` na podstawie bazy, [database/prisma-postpull.ts](database/prisma-postpull.ts) poprawia znany błąd introspekcji (jednokolumnowy częściowy indeks unikalny, np. `loan_one_active_per_copy`, Prisma zapisuje jako `@unique` pola i zamienia relację 1:N na 1:1 — skrypt przenosi go do `@@unique(..., where:)` i przywraca listę po drugiej stronie relacji), a potem `prisma format` i `prisma generate`.
4. Nowa tabela lub kolumna dostaje w `schema.prisma` nazwę według reguły: **model = PascalCase(nazwa tabeli / widoku), pole = camelCase(nazwa kolumny)** (`@@map` / `@map`). Jedyny wyjątek to `User.id` (kolumna `user_id`), bo Better Auth wymaga pola `id`. Pole relacji (niebędące kolumną) nazywa się jak powiązany model (`Edition.book`, `Reservation.status`, `Book.editions`). Kolumny widoków wzięte wprost z tabeli mają nazwę jak w tabeli (`inventory_number`, `start_date`, `status_id`); własne nazwy mają tylko kolumny wyliczane (`is_overdue`, `queue_position`) i prefiksowane dla rozróżnienia (`user_email`, `publisher_name`). Introspekcja zwraca nowe kolumny w snake_case — trzeba je raz przemianować (i dodać relacje widoków), potem kolejny `db pull` te nazwy zachowuje. Regułę sprawdza test [tests/unit/prisma-naming.test.ts](tests/unit/prisma-naming.test.ts).

Projekt nie używa `prisma db push` ani migracji Prisma — jedynym źródłem struktury są pliki SQL.

Auth: **Better Auth** z **email + hasło** (`emailAndPassword`). Endpointy pod `/api/auth/*`. Hasła są w tabeli `account` (`Account.password`), nie w `User`.

Przydatne skrypty: `pnpm check` (Biome), `pnpm typecheck`, `pnpm db:create`, `pnpm db:pull`, `pnpm db:seed`, `pnpm db:reset`, `pnpm db:studio`, `pnpm test`, `pnpm bench:db` + `pnpm bench:loans` (pomiar indeksów `loan`), `pnpm sprawozdanie` (zob. [Sprawozdanie](#sprawozdanie)).

## Seed bazy (`pnpm db:seed`)

Skrypt [prisma/seed.ts](prisma/seed.ts) wypełnia bazę danymi testowymi. Konfiguracja komendy: `migrations.seed` w [prisma.config.ts](prisma.config.ts) (`tsx prisma/seed.ts`).

### Uruchomienie

1. Postgres działa i w `.env` jest ustawione `DATABASE_URL`.
2. Struktura utworzona: `pnpm db:create` (jeśli jeszcze nie; seed sprawdza, czy tabela `book` istnieje).
3. Seed: `pnpm db:seed`.

> **Uwaga: seed usuwa wszystkie dane.** Przed wstawieniem danych testowych czyści tabele użytkowników, kont, sesji, katalogu, wypożyczeń i rezerwacji — także konta zarejestrowane ręcznie. Nie uruchamiaj go na bazie produkcyjnej ani na takiej, której danych chcesz zachować.

Seed jest **powtarzalny**: każde uruchomienie czyści dane (`TRUNCATE` tabel z danymi; stałe słowniki `role`, `status`, `tech_status` z `04_dictionaries.sql` zostają) i wstawia je od nowa (wynik za każdym razem ten sam zestaw danych testowych). Seed nie zmienia struktury bazy.

### Konta testowe

Hasło wszystkich kont: `12341234` (hash Better Auth w `Account.password`).

| Rola        | E-mail                                                   | Liczba |
| ----------- | -------------------------------------------------------- | ------ |
| `LIBRARIAN` | `bibliotekarz1@example.com`, `bibliotekarz2@example.com` | 2      |
| `MEMBER`    | `czytelnik1@example.com` … `czytelnik250@example.com`    | 250    |

### Ilości i zawartość

| Encja            | Ilość / zakres                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| User `LIBRARIAN` | 2                                                                                                                           |
| User `MEMBER`    | 250                                                                                                                         |
| Author           | 400                                                                                                                         |
| Publisher        | 50                                                                                                                          |
| Genre         | 20                                                                                                                          |
| Book             | 800 dzieł                                                                                                                       |
| Edition          | 1–4 na dzieło (~2000, unikalne ISBN-13)                                                                                         |
| Copy             | 1–4 na wydanie (~5000), unikalne `inventoryNumber`                                                                              |
| Loan             | historia + aktywne: termin 14 dni; zwroty na czas / po terminie; aktywne w tym przeterminowane; max 5 aktywnych na `MEMBER` |
| Reservation      | 60 (`PENDING` / `FULFILLED` / `CANCELLED`); każda zrealizowana ma wypożyczenie z `loan.reservation_id` (`closed_at` = `start_date`) |

Dodatkowe reguły w seedzie: książki mają 1–3 autorów i 1–2 gatunki; ok. 15% lat powstania jest przybliżonych (`ok. 1850`, `XIX w.`); ISBN-y to poprawne ISBN-13 (prefiks 978, cyfra kontrolna); typy okładek: miękka, twarda, zintegrowana, spiralna; każdy użytkownik ma adres zamieszkania (`MAIN`), ok. 10% czytelników współdzieli go z domownikiem (jeden wiersz `Address`, M:N), ok. 15% ma też adres korespondencyjny; użytkownicy mają 1–3 telefony (`Phone` przez `UserPhone`, M:N), a domownicy ze wspólnym adresem dzielą też telefon stacjonarny; większość wydawnictw ma siedzibę (`MAIN`, zagraniczne z lokalnym formatem kodu), część także adres korespondencyjny; wypożyczone egzemplarze zachowują status `AVAILABLE` (wypożyczenie wynika z `Loan`); mała frakcja egzemplarzy ma status `LOST` lub `MAINTENANCE`; ok. 10% osób ma drugie imię (`middle_name`), większość wydań tłumaczonych ma tłumacza (`edition.translator_id`), a ok. 60% pozycji kraj pochodzenia (`book.country_origin_id`, od kraju pierwszego autora).

## Testy

Testy automatyczne działają na [Vitest](https://vitest.dev/): `pnpm test` (jednorazowy przebieg).

- **Jednostkowe** (`tests/unit`, bez bazy): walidacja PESEL (`src/lib/pesel.ts`), budowanie adresów i parametrów katalogu oraz panelu bibliotekarza (`src/lib/catalog-query.ts`, `src/lib/librarian-query.ts`), reguły wypożyczeń i parsowanie autorów (`src/lib/library-rules.ts`: termin 14 dni, limit 5, blokada przy przeterminowanych i nieaktywnym koncie, rozpoznawanie naruszeń unikalności). Test [tests/unit/prisma-naming.test.ts](tests/unit/prisma-naming.test.ts) pilnuje reguły nazw w `schema.prisma` (model = PascalCase tabeli, pole = camelCase kolumny).
- **Integracyjne bazy** (`tests/db`, surowy SQL na nazwach z modelu fizycznego): jedno aktywne wypożyczenie na egzemplarz (indeks częściowy), CHECK dat wypożyczenia, wyzwalacze stanu technicznego (brak wypożyczenia egzemplarza o `tech_status.allows_loan = false`, brak zmiany stanu w trakcie wypożyczenia), `NOT NULL`, CHECK i unikalność PESEL, ograniczenia adresów, telefonów i katalogu (ISBN-13, kody krajów i języków), widoki `v_*`; [tests/db/indexes.test.ts](tests/db/indexes.test.ts) — indeksy trigramowe i częściowe, jedna oczekująca rezerwacja na czytelnika i pozycję, unikalna kolejność autorów; [tests/db/reservation-triggers.test.ts](tests/db/reservation-triggers.test.ts) — cykl życia rezerwacji (domyślny `PENDING`, dozwolone przejścia, niezmienność stanów końcowych, `closed_at`), realizacja przez `loan.reservation_id`, złożony FK `(reservation_id, user_id)`, zgodność utworu egzemplarza z rezerwacją i blokada zmiany / usunięcia powiązania.
- **API** (`tests/api`, 48 testów): wywołują wszystkie 48 procedur tRPC przez `createCaller` z sesją bibliotekarza, czytelnika lub bez sesji — kontrola uprawnień (`UNAUTHORIZED` / `FORBIDDEN`), katalog i jego administracja, wypożyczenia, zwroty i rezerwacje, konta czytelników i profil. `access.test.ts` porównuje procedury routera z listą `COVERED_PROCEDURES`, więc nowa procedura bez testu nie przejdzie. Procedury zatwierdzają własne transakcje, dlatego testy API działają **tylko na bazie lokalnej** (host `localhost` / `127.0.0.1`, inaczej są pomijane), oznaczają swoje dane losowym znacznikiem i usuwają je w `afterAll`.

Testy bazy wymagają `DATABASE_URL` i bazy utworzonej przez `pnpm db:create`; bez `DATABASE_URL` są pomijane. `tests/db/global-setup.ts` tylko sprawdza, czy struktura istnieje — niczego nie zmienia. Każdy test działa w transakcji, która jest zawsze wycofywana i tworzy własne dane, więc nie zmienia zawartości bazy — mimo to nie uruchamiaj ich na bazie produkcyjnej.

## Sprawozdanie

Sprawozdanie to jeden plik [sprawozdanie.tex](sprawozdanie.tex) (Overleaf, LuaLaTeX) — na Overleafie wystarczy wkleić go jako `main.tex`. Wszystkie rysunki są narysowane w TikZ bezpośrednio w dokumencie (otoczenia `figure`), bez osobnych plików PDF. Wspólne kolory, makra tabel (`\entity`, `\centity`), znaczniki liczności i pola schematów (`\navbox`) są w preambule, w bloku „Style rysunków (TikZ)”.

Lokalna kompilacja (tylko Docker; obraz TeX Live budowany przy pierwszym uruchomieniu): `pnpm sprawozdanie` → `build/sprawozdanie.pdf`.

## Wdrożenie (Vercel / produkcja)

Aplikacja działa na Vercel ([https://bd2p.vercel.app/](https://bd2p.vercel.app/)). Build to `next build`, a `postinstall` generuje klienta Prisma (`prisma generate`) z zapisanego w repozytorium `schema.prisma`. **Vercel nie tworzy ani nie zmienia struktury bazy** — trzeba to zrobić ręcznie na bazie produkcyjnej.

1. Na Vercel ustaw zmienne środowiskowe: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (adres wdrożonej aplikacji).
2. Utwórz strukturę z lokalnej maszyny, wskazując bazę produkcyjną:
   ```bash
   DATABASE_URL="<produkcyjny connection string>" pnpm db:create
   ```
   **`db:create` usuwa wszystkie obiekty projektu i dane** (`00_drop.sql`). Na bazie z danymi testowymi można od razu wstawić dane: `DATABASE_URL="<…>" pnpm db:reset`. Prisma Postgres nie daje uprawnienia `CREATEROLE`, więc `07_roles.sql` pomija tam tworzenie ról (z komunikatem).
3. Przejście ze starego schematu (code first, tabele `"Work"`, `"Loan"` …, enumy) na model z `database/` jest destrukcyjne — `00_drop.sql` usuwa także stare tabele i typy enum, danych się nie przenosi.
4. **Nie uruchamiaj `pnpm db:seed` na produkcji z prawdziwymi danymi** — usuwa wszystkie dane.

## Funkcje aplikacji

### Mapa stron

| Ścieżka        | Dostęp               | Opis                                                                                                                                                                              |
| -------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`            | publiczny            | Katalog książek: wyszukiwanie (tytuł, ISBN, autor, wydawnictwo, gatunek, rok), filtry (autor, wydawnictwo, gatunek, tylko dostępne), paginacja 50 / 100 / 200 na stronę.       |
| `/books/[id]`  | publiczny            | Szczegóły książki, liczba egzemplarzy (dostępne / wypożyczone / inne). Zalogowany czytelnik może złożyć lub anulować rezerwację.                                                  |
| `/login`       | niezalogowany        | Logowanie (email + hasło) na konto założone przez bibliotekarza. Zalogowanego przekierowuje na `/account`.                                                                                                            |
| `/account`     | zalogowany           | Profil (edycja imienia, nazwiska, telefonów i adresów; e-mail i rola tylko do odczytu), aktywne wypożyczenia, historia (ostatnie 50), aktywne rezerwacje.                                    |
| `/librarian`   | tylko `LIBRARIAN`    | Panel bibliotekarza z zakładkami: **Aktywne** (wypożyczenia z filtrem przeterminowanych, rezerwacje), **Archiwum** (historia wypożyczeń i rezerwacji), **Księgozbiór** (książki, egzemplarze, gatunki), **Użytkownicy** (zakładanie kont czytelników, blokowanie). Pozostali są przekierowywani na `/login` lub `/`. |

Wyszukiwanie i paginacja w obu widokach (katalog, panel) są oparte o parametry URL ([src/lib/catalog-query.ts](src/lib/catalog-query.ts), [src/lib/librarian-query.ts](src/lib/librarian-query.ts)).

### API (tRPC)

Routery zarejestrowane w [src/server/api/root.ts](src/server/api/root.ts):

| Router      | Procedury                                                                                                                                                                                                                                                                                                  | Dostęp                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `book`      | `list`, `byId`, `filterOptions`                                                                                                                                                                                                                                                                            | publiczny             |
| `book`      | `reserve`, `cancelReservation`, `myReservation`                                                                                                                                                                                                                                                            | zalogowany            |
| `user`      | `me`, `updateProfile`                                                                                                                                                                                                                                                                                      | zalogowany            |
| `librarian` | wypożyczenia (`createLoan`, `returnLoan`, `listActiveLoans`, `listLoanHistory`), rezerwacje (`listActiveReservations`, `listReservationHistory`, `fulfillReservation`, `cancelReservation`), książki (`listBooks`, `getBook`, `createBook`, `updateBook`, `deleteBook`), wydania i egzemplarze (`getEditionWithCopies`, `createEdition`, `updateEdition`, `deleteEdition`, `addCopy`, `updateCopyStatus`, `deleteCopy`), gatunki (`listGenres`, `createGenre`, `renameGenre`, `deleteGenre`), okładki (`listCovers`, `createCover`, `renameCover`, `deleteCover`), autorzy (`listAuthors`, `createAuthor`, `updateAuthor`, `deleteAuthor`), wydawnictwa (`listPublishers`, `createPublisher`, `updatePublisher`, `deletePublisher`), użytkownicy (`listUsers`, `createMember`, `setUserActive`, `findMemberByEmail`) | tylko `LIBRARIAN`     |

Typy procedur w [src/server/api/trpc.ts](src/server/api/trpc.ts):

- `publicProcedure` — bez wymaganej sesji,
- `protectedProcedure` — wymaga sesji (`UNAUTHORIZED` w przeciwnym razie),
- `librarianProcedure` — wymaga sesji i `roleId === "LIBRARIAN"` (`FORBIDDEN` w przeciwnym razie).

## Ograniczenia i brakujące funkcje

Świadomie nie zaimplementowano (lub nie dokończono):

- **Reset hasła** — nie ma procedury „zapomniałem hasła”; hasło nie może być odzyskane przez użytkownika.
- **Samodzielna rejestracja** — wyłączona (`emailAndPassword.disableSignUp`); konto czytelnika zakłada bibliotekarz w zakładce „Użytkownicy” (`librarian.createMember`), podając dane i hasło początkowe.
- **Weryfikacja e-maila** — zakładanie konta nie wymaga potwierdzenia adresu (`emailVerified` nie jest sprawdzane).
- **Słowniki krajów i języków** — `Country` i `Language` wypełnia seed; aplikacja nie ma ekranu ich edycji.
- **Kolejność rezerwacji (FIFO)** — nie jest wymuszana; bibliotekarz sam wybiera rezerwację do realizacji, a zwrot książki nie uruchamia automatycznie żadnej rezerwacji.
- **Suma kontrolna PESEL** — sprawdzany jest tylko format (11 cyfr), nie poprawność sumy kontrolnej ani data urodzenia.
- **RLS** — widoki czytelnika (`v_member_*`) nie zawężają wierszy do zalogowanej osoby; robi to aplikacja według sesji. Role PostgreSQL `library_*` wymagają `CREATEROLE` (na Prisma Postgres są pomijane) — patrz „Mechanizmy na poziomie bazy”.
## Cel systemu

System obsługuje katalog biblioteczny oraz wypożyczenia. Kluczowe założenie modelowe: **rozdzielamy dzieło (`Book`), jego wydanie bibliograficzne (`Edition`, z ISBN) i fizyczny egzemplarz (`Copy`)**. Wypożycza się egzemplarz, nie „książkę” jako opis; rezerwuje się dzieło (dowolne wydanie).

## Diagram ERD

```mermaid
erDiagram
    Person ||--o| User : is
    Person ||--o| Author : is
    User ||--o{ Loan : borrows
    User ||--o{ Reservation : places
    Book ||--o{ Edition : has
    Edition ||--o{ Copy : has
    Book ||--o{ BookAuthor : has
    Book ||--o{ BookGenre : has
    Book ||--o{ Reservation : reserved
    Author ||--o{ BookAuthor : writes
    Genre ||--o{ BookGenre : tags
    Publisher ||--o{ Edition : publishes
    Copy ||--o{ Loan : loaned_as

    User ||--o{ UserPhone : reachable_at
    Phone ||--|{ UserPhone : of
    User ||--o{ UserAddress : lives_at
    Address ||--o{ UserAddress : of
    Publisher ||--o{ PublisherAddress : located_at
    Address ||--o{ PublisherAddress : of

    Phone {
        string id
        string number
    }
    UserPhone {
        string userId
        string phoneId
    }
    UserAddress {
        string addressType
    }
    PublisherAddress {
        string addressType
    }
    Address {
        string id
        string street
        string buildingNumber
        string postalCode
        string city
    }
    Person {
        string id
        string firstName
        string lastName
    }
    User {
        string id
        string personId
        string email
        string pesel
        string roleId
        boolean active
    }
    Book {
        string id
        string title
        string originalTitle
        string originalPublishDate
    }
    Edition {
        string id
        string bookId
        string isbn
        int pageCount
        int publicationYear
    }
    Copy {
        string copyId
        string editionId
        string inventoryNumber
        string statusTechnicalId
    }
    Loan {
        string loanId
        datetime startDate
        datetime dueDate
        datetime returnDate
    }
    Reservation {
        string reservationId
        string statusId
        datetime createdAt
    }
```

## Encje

| Model          | Znaczenie                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `Person`       | Osoba: imię i nazwisko. Wspólna dla `User` i `Author` (każdy ma własny wiersz, 1:1 przez `personId`); dane imienne nie powtarzają się w kilku tabelach. |
| `User`         | Konto użytkownika biblioteki lub bibliotekarza (Better Auth + pola domenowe: osoba `personId`, PESEL, rola, aktywność). Telefony przez `UserPhone`, adresy przez `UserAddress`. Hasło jest w `Account`. |
| `Address`      | Adres: ulica, nr domu/bloku, opcjonalny nr lokalu, kod pocztowy (`00-000` dla `PL`), miasto, kraj. Powiązany M:N z użytkownikami i wydawnictwami (np. wspólny adres domowników). |
| `UserAddress`  | Tabela łącząca użytkownika z adresem i typem (`MAIN` — zamieszkania, `CORRESPONDENCE`). 1–3 adresy, dokładnie jeden `MAIN` (częściowy indeks unikalny `user_address_one_main` + aplikacja). |
| `PublisherAddress` | Tabela łącząca wydawnictwo z adresem i typem (`MAIN` — siedziba, `CORRESPONDENCE`); przy niepustej liście dokładnie jedna siedziba (`publisher_address_one_main`). |
| `Phone`        | Numer telefonu, znormalizowany (`+` i 6–15 cyfr, CHECK `phone_number_format`) i unikalny w całej tabeli: jeden wiersz na numer. Powiązany M:N z użytkownikami (np. wspólny telefon domowy domowników). |
| `UserPhone`    | Tabela łącząca użytkownika z numerem telefonu (PK `(userId, phoneId)` — numer najwyżej raz u użytkownika). 0–5 numerów na użytkownika; numery bez powiązań aplikacja usuwa. |
| `Author`       | Autor publikacji: osoba (`personId` — imię, nazwisko), opcjonalnie kraj pochodzenia (`countryId`) i rok urodzenia. Edycja w zakładce „Autorzy i wydawnictwa”. |
| `Publisher`    | Wydawnictwo: unikalna nazwa, opcjonalnie adresy (`PublisherAddress`, z krajem), e-mail i strona www.                                       |
| `Country`      | Słownik krajów; PK to kod ISO 3166-1 alpha-2 (np. `PL`).                                                                                   |
| `Language`     | Słownik języków; PK to trzyliterowy kod ISO 639-2 (np. `pol`, `cat`). Używany przez `Book.originalLanguageCode` i `Edition.languageCode`. |
| `Cover`        | Słownik typów okładek (`coverType`: twarda, miękka, …) zarządzany przez bibliotekarza; `Edition.coverTypeId`. |
| `Genre`     | Gatunek literacki (słownik katalogowy).                                                                                                            |
| `Book`         | Dzieło (pozycja katalogu): tytuł, tytuł oryginalny, język i data powstania, kraj pochodzenia. **Nie** reprezentuje fizycznej sztuki na półce. |
| `Edition`      | Wydanie dzieła: ISBN-13, liczba stron, rok wydania, okładka, język, wydawnictwo, opcjonalnie tłumacz. |
| `BookAuthor`   | Tabela łącząca książkę z autorami (M:N) oraz kolejność autorstwa (`authorOrder`).                                                          |
| `BookGenre` | Tabela łącząca książkę z gatunkami (M:N).                                                                                                |
| `Copy`         | Fizyczny egzemplarz danego wydania: numer inwentarzowy i stan techniczny (`AVAILABLE`, `LOST`, `MAINTENANCE`); wypożyczenie wynika z `Loan`. |
| `Loan`         | Wypożyczenie egzemplarza przez użytkownika: data wypożyczenia, termin zwrotu, opcjonalna data zwrotu.                                      |
| `Reservation`  | Rezerwacja **dzieła** (`Book`), gdy brak wolnego egzemplarza żadnego wydania.                                                                             |

Liczba dostępnych sztuk **nie** jest osobną kolumną — wyznacza ją widok `v_book_availability` (egzemplarze o stanie technicznym z `allows_loan = true` bez aktywnego wypożyczenia, na podstawie `v_copy_state`).

### Ważne zmiany w schemacie

- Role, statusy rezerwacji i stany techniczne egzemplarzy to tabele słownikowe (`role`, `status`, `tech_status`) z kodami jako kluczami głównymi (`LIBRARIAN` / `MEMBER`, `PENDING` / `FULFILLED` / `CANCELLED`, `AVAILABLE` / `LOST` / `MAINTENANCE`); w kliencie Prisma kolumny FK to `User.roleId`, `Reservation.statusId`, `Copy.statusTechnicalId` (typ `String`), a pola relacji do słowników to `User.role`, `Reservation.status`, `Copy.techStatus`.
- Imię i nazwisko są w tabeli `Person`, wskazywanej przez `User.personId` i `Author.personId` (obowiązkowe, unikalne). `personId` jest w `additionalFields` Better Auth z `input: false`; wiersz `Person` tworzy `librarian.createMember` przed kontem.
- `User.name` (wymagane przez Better Auth) jest polem pochodnym: `person.firstName + " " + person.lastName`, aktualizowanym przy edycji profilu.
- `User.pesel` jest obowiązkowy (`String @unique`, wcześniej opcjonalny) i niezmienny po utworzeniu konta.
- Pola `roleId` i `active` nie są ustawiane przy zakładaniu konta (`input: false`); domyślnie `MEMBER` i `true`.

## Relacje

### 1:N (jeden do wielu)

- `Publisher` **→** `Edition` — jedno wydawnictwo ma wiele wydań.
- `Book` **→** `Edition` — jedno dzieło ma wiele wydań.
- `Edition` **→** `Copy` — jedno wydanie ma wiele egzemplarzy fizycznych.
- `Book` **→** `Reservation` — wiele rezerwacji na to samo dzieło (sortowane wg `createdAt`, bez wymuszonej kolejności realizacji).
- `User` **→** `Loan` — historia i aktywne wypożyczenia użytkownika.
- `User` **→** `Reservation` — rezerwacje złożone przez użytkownika.
- `Copy` **→** `Loan` — historia wypożyczeń danego egzemplarza (w tym co najwyżej jedno aktywne).

### M:N (wiele do wielu) przez tabele łączące

- `Book` **↔** `Author` przez `BookAuthor`  
  Jedna książka może mieć wielu autorów; jeden autor — wiele książek.  
  `authorOrder` ustala kolejność (1 = autor główny).  
  Ograniczenie: `@@unique([bookId, authorId])` — ten sam autor nie może być dwa razy przypisany do tej samej książki.
- `Book` **↔** `Genre` przez `BookGenre`  
  Książka może należeć do wielu gatunków.  
  Klucz złożony: `@@id([bookId, genreId])`.

### Relacje transakcyjne

- `Loan` łączy `User` **+** `Copy` — wypożyczenie dotyczy egzemplarza.
- `Reservation` łączy `User` **+** `Book` — rezerwacja dotyczy dzieła (rezerwacja czeka na *jakikolwiek* wolny egzemplarz dowolnego wydania).

```
Publisher ──< Edition >── Copy >── Loan >── User
              |  |                ^
              |  +── Reservation ─┘
              +── BookAuthor >── Author
              +── BookGenre >── Genre
```

## Logika biznesowa

Reguły egzekwowane w aplikacji (głównie w [src/server/api/routers/librarian.ts](src/server/api/routers/librarian.ts) i [src/server/api/routers/book.ts](src/server/api/routers/book.ts)) i częściowo w Postgresie — patrz sekcja na końcu.

### Wypożyczenia (`Loan`)

1. Wypożycza się wyłącznie `Copy`, nigdy bezpośrednio `Book`. Bibliotekarz wskazuje egzemplarz przez ID lub numer inwentarzowy, a czytelnika przez ID lub e-mail.
2. Aktywne wypożyczenie: `returnDate IS NULL`.
3. Na dany `Copy` może istnieć **co najwyżej jedno aktywne** wypożyczenie (egzekwowane także w bazie przez partial unique index).
4. Użytkownik może mieć **maksymalnie 5 aktywnych** wypożyczeń.
5. Jeśli użytkownik ma przynajmniej jedno przeterminowane wypożyczenie (`dueDate < now()` i `returnDate IS NULL`), **nie może** brać kolejnych.
6. Użytkownik z `active = false` nie może wypożyczać ani rezerwować.
7. Termin zwrotu: **14 dni** od wypożyczenia (`dueDate`).
8. Przy wypożyczeniu aplikacja szuka aktywnej rezerwacji (`PENDING`) tego czytelnika na tę pozycję i zapisuje jej identyfikator w `loan.reservation_id`; status `FULFILLED` i `closed_at` ustawia wyzwalacz `loan_fulfills_reservation` w tej samej transakcji. Status `Copy` się nie zmienia — fakt wypożyczenia jest zapisany tylko w `Loan`.
9. Przy zwrocie (`returnLoan`) ustawiane jest wyłącznie `returnDate`.
10. Wypożyczać można tylko egzemplarz, którego stan techniczny dopuszcza wypożyczenie (`tech_status.allows_loan`), bez aktywnego wypożyczenia (`v_copy_state.is_loanable`); stan pilnuje też wyzwalacz w bazie.

### Rezerwacje (`Reservation`)

1. Rezerwacja dotyczy `Book` (wydania), nie konkretnego `Copy`.
2. Rezerwację można utworzyć **tylko**, gdy dla danej książki nie ma żadnego dostępnego `Copy` (status `AVAILABLE` i brak aktywnego wypożyczenia).
3. Użytkownik może mieć **co najwyżej jedną** rezerwację ze statusem `PENDING` na daną książkę.
4. Statusy: `PENDING` → `FULFILLED` (czytelnik wypożyczył zarezerwowaną książkę) lub `CANCELLED`. Czytelnik może anulować własną rezerwację; bibliotekarz anuluje dowolną aktywną.
5. Realizacja (`fulfillReservation`): bibliotekarz — jeśli jest wolny egzemplarz (wybierany wg najniższego `inventoryNumber`) — tworzy wypożyczenie dla autora rezerwacji (z tymi samymi regułami co zwykłe wypożyczenie) i ustawia status `FULFILLED`, wszystko w jednej transakcji.
6. **Brak wymuszonej kolejności (FIFO).** Lista aktywnych rezerwacji jest sortowana od najstarszej, ale system nie blokuje realizacji młodszej rezerwacji przed starszą — kolejność pilnuje bibliotekarz. Zwrot książki nie uruchamia automatycznie żadnej rezerwacji ani powiadomienia.
7. **Wypożyczenie zamyka rezerwację.** Każde wypożyczenie egzemplarza książki przez czytelnika z aktywną rezerwacją tej książki — zarówno przez `createLoan`, jak i `fulfillReservation` — automatycznie ustawia tę rezerwację na `FULFILLED`. Wypożyczenie przez innego czytelnika jej nie zmienia.

### Egzemplarze (`Copy`)

1. Nowy egzemplarz ma status `AVAILABLE` i unikalny `inventoryNumber`.
2. Status (`AVAILABLE`, `LOST`, `MAINTENANCE`) opisuje stan techniczny i zmienia go tylko bibliotekarz; „wypożyczony” nie jest statusem, lecz wynika z aktywnego `Loan`.
3. Nie można zmienić statusu wypożyczonego egzemplarza — najpierw trzeba zarejestrować zwrot (pilnuje też trigger w bazie).
4. Egzemplarza z historią wypożyczeń nie można usunąć — zamiast tego ustawia się `LOST`.

### Książki i gatunki

1. `isbn` książki jest unikalny (przy tworzeniu i edycji).
2. Autorzy podawani są tekstem `Nazwisko Imię, Nazwisko Imię, …` (maks. 20); wydawnictwo podawane nazwą. Brakujące rekordy `Author` / `Publisher` są tworzone automatycznie (dopasowanie bez rozróżniania wielkości liter). Kolejność autorów zapisywana w `authorOrder`.
3. Usunięcie książki jest możliwe tylko, gdy nie ma żadnych egzemplarzy ani aktywnych rezerwacji.
4. Nazwa gatunku jest unikalna (bez rozróżniania wielkości liter); gatunek przypisany do książek można przemianować, ale nie usunąć.

### Użytkownicy

1. Bibliotekarz może blokować / odblokowywać (`active`) tylko konta `MEMBER` i nie może zmienić statusu własnego konta.
2. Lista użytkowników (tylko bibliotekarz) pokazuje m.in. PESEL oraz liczbę aktywnych i przeterminowanych wypożyczeń; wyszukiwarka filtruje po imieniu, nazwisku, e-mailu, telefonach, PESEL i adresach.
3. Czytelnik może edytować tylko imię, nazwisko, telefony i adresy; PESEL, rola i e-mail są tylko do odczytu.
4. **PESEL jest wymagany przy zakładaniu konta** (dokładnie 11 cyfr, unikalny — weryfikowane w `databaseHooks.user.create.before` w [src/server/better-auth/config.ts](src/server/better-auth/config.ts) oraz w formularzu bibliotekarza). Po utworzeniu konta nie można go zmienić: `updateProfile` go nie przyjmuje, a hook `databaseHooks.user.update.before` odrzuca zmianę przez Better Auth. Walidacja obejmuje format, nie sumę kontrolną.
5. Kolumna `User.pesel` w schemacie jest wymagana i unikalna (`String @unique`), a baza dodatkowo pilnuje formatu przez CHECK `user_pesel_format` (dokładnie 11 cyfr).

### Integralność katalogu

- `isbn` książki jest unikalny.
- `inventoryNumber` egzemplarza jest unikalny w całej bibliotece.
- `email` i `pesel` użytkownika są unikalne.
- Usunięcie `Book` nie usuwa automatycznie historii w sposób niekontrolowany: `Copy` ma `onDelete: Restrict` względem książki (najpierw trzeba obsłużyć egzemplarze); tabele łączące autorów/gatunków kasują się kaskadowo.

## Role aplikacji

| Rola        | Uprawnienia                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LIBRARIAN` | Zarządzanie książkami, egzemplarzami i gatunkami (autorzy i wydawnictwa dodawani przy zapisie książki); wypożyczenia i zwroty; realizacja / anulowanie rezerwacji; blokowanie kont czytelników; lista przeterminowanych wypożyczeń. |
| `MEMBER`    | Przeglądanie katalogu (wyszukiwanie, filtry); własne wypożyczenia i historia; składanie / anulowanie rezerwacji; edycja własnego profilu (bez zmiany roli).                                                    |

## Mechanizmy na poziomie bazy

Cała struktura jest w plikach [database/](database), wykonywanych przez `pnpm db:create` w kolejności, w jednej transakcji (błąd w dowolnym pliku wycofuje wszystko):

| Plik | Zawartość |
| --- | --- |
| `00_drop.sql` | usuwa widoki, tabele, typy enum i funkcje projektu (także ze starego schematu) |
| `01_extensions.sql` | `pg_trgm` |
| `02_tables.sql` | 24 tabele modelu fizycznego + `session`, `account`, `verification` (Better Auth): PK, FK z `ON DELETE`, `NOT NULL`, `UNIQUE`, CHECK, typy `VARCHAR(n)` |
| `03_indexes.sql` | indeksy B-tree (kolumny FK, filtry, sortowanie), 16 trigramowych GIN, 12 częściowych |
| `04_dictionaries.sql` | stałe wiersze `role`, `status`, `tech_status` |
| `05_triggers.sql` | funkcje PL/pgSQL i 10 wyzwalaczy |
| `06_views.sql` | 17 widoków `v_*` z `COMMENT ON VIEW` |
| `07_roles.sql` | role PostgreSQL i uprawnienia (pomijane bez `CREATEROLE`) |

Zaimplementowane:

- [x] **Złożony FK** `loan (reservation_id, user_id) → reservation (reservation_id, user_id)` — wypożyczenie może realizować tylko rezerwację tego samego czytelnika; `loan.reservation_id` jest `UNIQUE` (jedna rezerwacja → najwyżej jedno wypożyczenie).
- [x] **Partial unique index** `loan_one_active_per_copy` — jeden aktywny `loan` (`return_date IS NULL`) na egzemplarz. Chroni przed wyścigiem dwóch równoległych wypożyczeń; aplikacja zamienia naruszenie na komunikat „Egzemplarz ma już aktywne wypożyczenie”.
- [x] **Wyzwalacze zgodności utworu z rezerwacją** (4): `loan_matches_reservation`, `reservation_book_matches_loan`, `copy_edition_matches_reservation`, `edition_book_matches_reservation` — egzemplarz wypożyczenia z `reservation_id` musi należeć do wydania zarezerwowanej pozycji, także po późniejszej zmianie `book_id` / `edition_id`.
- [x] **Wyzwalacze stanu technicznego** (2): `loan_copy_must_be_available` (aktywne wypożyczenie tylko egzemplarza o `tech_status.allows_loan = true`, z blokadą `FOR SHARE`), `copy_status_not_while_loaned` (brak zmiany stanu na niedopuszczający wypożyczeń w trakcie wypożyczenia).
- [x] **Wyzwalacze cyklu życia rezerwacji** (4): `reservation_initial_status` (nowa rezerwacja zawsze `PENDING`), `reservation_status_transition` (tylko `PENDING` → `CANCELLED` / `FULFILLED`, stany końcowe niezmienne, `FULFILLED` wymaga wypożyczenia, ustawia `closed_at`), `loan_fulfills_reservation` (wypożyczenie z `reservation_id` ustawia `FULFILLED`, `closed_at = start_date`), `loan_reservation_link_immutable` (nie można zmienić ani usunąć powiązania wypożyczenia z rezerwacją).
- [x] **CHECK** — m.in. `loan_due_after_loaned`, `loan_returned_after_loaned`, `reservation` (`closed_at` ustawione wtedy i tylko wtedy, gdy status nie jest `PENDING`), `user_pesel_format` (11 cyfr), `phone_number_format`, format ISBN-13, kodów krajów / języków i kodu pocztowego, typ adresu `MAIN` / `CORRESPONDENCE`.
- [x] **Partial unique indexes** `user_address_one_main`, `publisher_address_one_main` — najwyżej jeden adres `MAIN` na użytkownika / wydawnictwo; `reservation_one_pending_per_user_book` — najwyżej jedna rezerwacja `PENDING` czytelnika na pozycję.
- [x] **Indeksy B-tree** — każda kolumna FK, indeksy złożone pod sortowanie list (np. `edition (book_id, publication_year DESC, isbn)`, `copy (edition_id, inventory_number)`), pokrywające indeksy tabel łączących, unikalna (odroczona) kolejność autorów `book_author (book_id, author_order)`.
- [x] **Indeksy trigramowe GIN** (`gin_trgm_ops`) — kolumny przeszukiwane przez `ILIKE '%…%'`: dane czytelnika i adresu, autor, wydawnictwo, gatunek, tytuł, ISBN, numer inwentarzowy. PESEL ma typ `VARCHAR(11)` (nie `CHAR(11)`), bo `ILIKE` na `bpchar` nie korzysta z indeksu trigramowego.
- [x] **Indeksy częściowe** list aktywnych / archiwalnych wypożyczeń i rezerwacji (`loan_active_due`, `loan_active_user_due`, `loan_history_*`, `reservation_pending_*`, `reservation_history_closed`) oraz `copy_available_edition`.
- [x] **Widoki SQL** (`06_views.sql`) w trzech warstwach — każda reguła pochodna ma jedną definicję w bazie:
  - *bazowe*: `v_copy_state` (stan `ON_LOAN` albo stan techniczny, `is_loanable`), `v_loan_state` (`is_active`, `is_overdue`, `days_overdue`), `v_reservation_state` (`queue_position`), `v_publisher_seat`;
  - *agregujące*: `v_edition_availability`, `v_book_availability`, `v_user_loan_stats` (`can_borrow` = WF-16), `v_author_stats`, `v_publisher_stats`;
  - *prezentacyjne według odbiorcy*: gość — `v_public_catalog`, `v_public_edition` (bez numerów inwentarzowych i danych osobowych); czytelnik — `v_member_loans`, `v_member_reservations`; bibliotekarz — `v_loan_details`, `v_overdue_loans`, `v_reservation_details`, `v_user_overview`.

  Introspekcja tworzy dla widoków bloki `view`; w `schema.prisma` mają one `@unique` i relacje do modeli (np. `Book.availability`, `Copy.state`, `User.loanStats`), które kolejny `db pull` zachowuje.
- [x] **Role PostgreSQL** (`07_roles.sql`) `library_public` ⊂ `library_member` ⊂ `library_librarian` — `SELECT` tylko na widokach odpowiedniej warstwy (gość dodatkowo na słownikach), bez dostępu do tabel. Na serwerze bez `CREATEROLE` (Prisma Postgres) konfiguracja ról jest pomijana z komunikatem.

## Pliki

- [database/](database) — **źródło struktury bazy**: skrypty `00_drop.sql` … `07_roles.sql`, runner [database/apply.ts](database/apply.ts) (`pnpm db:create`) i poprawka introspekcji [database/prisma-postpull.ts](database/prisma-postpull.ts) (część `pnpm db:pull`).
- [prisma/schema.prisma](prisma/schema.prisma) — schemat klienta Prisma **wygenerowany z bazy** (`pnpm db:pull`), z nazwami modeli i pól według reguły PascalCase / camelCase (`@@map` / `@map`), pilnowanej przez [tests/unit/prisma-naming.test.ts](tests/unit/prisma-naming.test.ts).
- [prisma/seed.ts](prisma/seed.ts) — dane testowe (`pnpm db:seed`).
- [scripts/bench/](scripts/bench) — pomiar wpływu indeksów tabeli `loan` (`pnpm bench:db`, `pnpm bench:loans`), wyniki w [bench-results/](bench-results).
- [src/lib](src/lib) — czyste funkcje współdzielone z testami: `pesel.ts`, `library-rules.ts`, `loan-limits.ts`, `catalog-query.ts`, `librarian-query.ts`.
- [tests](tests) i [vitest.config.ts](vitest.config.ts) — testy jednostkowe (`tests/unit`) i integracyjne bazy (`tests/db`), `pnpm test`.
- [src/app](src/app) — strony Next.js (`/`, `/books/[id]`, `/login`, `/account`, `/librarian`).
- [src/components](src/components) — komponenty UI (katalog, formularze, tabele panelu bibliotekarza).
- [src/server/api/routers](src/server/api/routers) — routery tRPC: `book`, `user`, `librarian`.
- [src/server/better-auth/config.ts](src/server/better-auth/config.ts) — konfiguracja Better Auth (pola dodatkowe użytkownika).
- [sprawozdanie.tex](sprawozdanie.tex) — sprawozdanie kursowe.
- Ten plik — opis relacji, reguł biznesowych, funkcji aplikacji i instrukcja uruchomienia.
