# Baza danych książek — system wypożyczeń bibliotecznych

Referencja modelu danych, logiki biznesowej i funkcji aplikacji BD2P oraz instrukcja uruchomienia (T3 Stack: Next.js, TypeScript, Tailwind, tRPC, Prisma, PostgreSQL, Better Auth, Biome, pnpm).

Nazwy modeli i pól w schemacie są po angielsku ([prisma/schema.prisma](prisma/schema.prisma)). Ten dokument opisuje, jak encje się łączą, jakie reguły obowiązują w systemie i co oferuje aplikacja.

## Uruchomienie

Wersja wdrożona jest dostępna w przeglądarce: [https://bd2p.vercel.app/](https://bd2p.vercel.app/).

Wymagania (lokalnie): Node.js, pnpm, Docker (opcjonalnie — skrypt `start-database.sh` uruchamia Postgresa).

1. Skopiuj env: `cp .env.example .env` i ustaw:
   - `DATABASE_URL` — połączenie z PostgreSQL,
   - `BETTER_AUTH_SECRET` — sekret Better Auth (np. `openssl rand -base64 32`),
   - `BETTER_AUTH_URL` — adres aplikacji (lokalnie `http://localhost:3000`).
2. Uruchom Postgres (np. `./start-database.sh` albo własna instancja).
3. Zainstaluj zależności: `pnpm install`
4. Zsynchronizuj schemat: `pnpm db:push` (tworzy tabele i wszystkie indeksy ze schematu — także trigramowe GIN i częściowe; wymaga rozszerzenia `pg_trgm`, dostępnego w obrazie `postgres` — a potem nakłada trigger i CHECK z [prisma/sql/constraints.sql](prisma/sql/constraints.sql)). Projekt nie używa migracji Prisma (brak katalogu `prisma/migrations`) — schemat to `db:push`, a ograniczenia SQL można nałożyć osobno przez `pnpm db:constraints`.
5. Wypełnij dane testowe: `pnpm db:seed` (skrypt [prisma/seed.ts](prisma/seed.ts))
6. Dev server: `pnpm dev` → [http://localhost:3000](http://localhost:3000)

Auth: **Better Auth** z **email + hasło** (`emailAndPassword`). Endpointy pod `/api/auth/*`. Hasła są w tabeli `account` (`Account.password`), nie w `User`.

Przydatne skrypty: `pnpm check` (Biome), `pnpm typecheck`, `pnpm db:studio`, `pnpm db:seed`, `pnpm db:constraints`, `pnpm test`, `pnpm sprawozdanie` (zob. [Sprawozdanie](#sprawozdanie)).

## Seed bazy (`pnpm db:seed`)

Skrypt [prisma/seed.ts](prisma/seed.ts) wypełnia bazę danymi testowymi. Konfiguracja komendy: `migrations.seed` w [prisma.config.ts](prisma.config.ts) (`tsx prisma/seed.ts`).

### Uruchomienie

1. Postgres działa i w `.env` jest ustawione `DATABASE_URL`.
2. Schemat zsynchronizowany: `pnpm db:push` (jeśli jeszcze nie).
3. Seed: `pnpm db:seed`.

> **Uwaga: seed usuwa wszystkie dane.** Przed wstawieniem danych testowych czyści tabele użytkowników, kont, sesji, katalogu, wypożyczeń i rezerwacji — także konta zarejestrowane ręcznie. Nie uruchamiaj go na bazie produkcyjnej ani na takiej, której danych chcesz zachować.

Seed jest **powtarzalny**: każde uruchomienie czyści dane i wstawia je od nowa (wynik za każdym razem ten sam zestaw danych testowych). Na początku nakłada też ograniczenia z [prisma/sql/constraints.sql](prisma/sql/constraints.sql).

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
| Book             | 2000 (unikalne ISBN-13)                                                                                                         |
| Copy             | 1–4 na książkę (~3500–5000; typowo ~5000), unikalne `inventoryNo`                                                           |
| Loan             | historia + aktywne: termin 14 dni; zwroty na czas / po terminie; aktywne w tym przeterminowane; max 5 aktywnych na `MEMBER` |
| Reservation      | 60 (`PENDING` / `FULFILLED` / `CANCELLED`)                                                                                  |

Dodatkowe reguły w seedzie: książki mają 1–3 autorów i 1–2 gatunki; ok. 15% lat powstania jest przybliżonych (`ok. 1850`, `XIX w.`); ISBN-y to poprawne ISBN-13 (prefiks 978, cyfra kontrolna); typy okładek: miękka, twarda, zintegrowana, spiralna; każdy użytkownik ma adres zamieszkania (`MAIN`), ok. 10% czytelników współdzieli go z domownikiem (jeden wiersz `Address`, M:N), ok. 15% ma też adres korespondencyjny; użytkownicy mają 1–3 telefony (`Phone` przez `UserPhone`, M:N), a domownicy ze wspólnym adresem dzielą też telefon stacjonarny; większość wydawnictw ma siedzibę (`MAIN`, zagraniczne z lokalnym formatem kodu), część także adres korespondencyjny; wypożyczone egzemplarze zachowują status `AVAILABLE` (wypożyczenie wynika z `Loan`); mała frakcja egzemplarzy ma status `LOST` lub `MAINTENANCE`.

## Testy

Testy automatyczne działają na [Vitest](https://vitest.dev/): `pnpm test` (jednorazowy przebieg).

- **Jednostkowe** (`tests/unit`, bez bazy): walidacja PESEL (`src/lib/pesel.ts`), budowanie adresów i parametrów katalogu oraz panelu bibliotekarza (`src/lib/catalog-query.ts`, `src/lib/librarian-query.ts`), reguły wypożyczeń i parsowanie autorów (`src/lib/library-rules.ts`: termin 14 dni, limit 5, blokada przy przeterminowanych i nieaktywnym koncie, rozpoznawanie naruszeń unikalności).
- **Integracyjne bazy** (`tests/db`): sprawdzają ograniczenia bazy — jedno aktywne wypożyczenie na egzemplarz (indeks częściowy), CHECK `dueAt > loanedAt`, triggery statusu egzemplarza (brak aktywnego wypożyczenia egzemplarza `LOST` / `MAINTENANCE`, brak zmiany na `LOST` / `MAINTENANCE` w trakcie wypożyczenia) oraz `NOT NULL`, CHECK i unikalność PESEL; [tests/db/indexes.test.ts](tests/db/indexes.test.ts) sprawdza obecność indeksów trigramowych i częściowych, jedną oczekującą rezerwację na czytelnika i pozycję oraz unikalną kolejność autorów.

Testy bazy wymagają `DATABASE_URL` i zsynchronizowanego schematu (`pnpm db:push`); bez `DATABASE_URL` są pomijane. Przed ich uruchomieniem `tests/db/global-setup.ts` nakłada ograniczenia SQL (idempotentnie). Każdy test działa w transakcji, która jest zawsze wycofywana i tworzy własne dane, więc nie zmienia zawartości bazy — mimo to nie uruchamiaj ich na bazie produkcyjnej.

## Sprawozdanie

Sprawozdanie to jeden plik [sprawozdanie.tex](sprawozdanie.tex) (Overleaf, LuaLaTeX) — na Overleafie wystarczy wkleić go jako `main.tex`. Wszystkie rysunki są narysowane w TikZ bezpośrednio w dokumencie (otoczenia `figure`), bez osobnych plików PDF. Wspólne kolory, makra tabel (`\entity`, `\centity`), znaczniki liczności i pola schematów (`\navbox`) są w preambule, w bloku „Style rysunków (TikZ)”.

Lokalna kompilacja (tylko Docker; obraz TeX Live budowany przy pierwszym uruchomieniu): `pnpm sprawozdanie` → `build/sprawozdanie.pdf`.

## Wdrożenie (Vercel / produkcja)

Aplikacja działa na Vercel ([https://bd2p.vercel.app/](https://bd2p.vercel.app/)). Build to `next build`, a `postinstall` generuje klienta Prisma (`prisma generate`). **Vercel nie zmienia schematu ani nie nakłada ograniczeń SQL** — trzeba to zrobić ręcznie na bazie produkcyjnej.

1. Na Vercel ustaw zmienne środowiskowe: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (adres wdrożonej aplikacji).
2. Zsynchronizuj schemat i ograniczenia z lokalnej maszyny, wskazując bazę produkcyjną:
   ```bash
   DATABASE_URL="<produkcyjny connection string>" pnpm db:push
   ```
   `db:push` zawiera krok `db:constraints` (partial unique index, trigger `Copy.status`, CHECK na wypożyczenia i PESEL). Jeśli zmieniasz tylko ograniczenia SQL, wystarczy `DATABASE_URL="<…>" pnpm db:constraints` (można uruchamiać wielokrotnie).
3. Uwaga: kolumna `User.pesel` jest wymagana. Jeśli w bazie produkcyjnej są konta z `pesel IS NULL` lub PESEL w złym formacie, `db:push` / `db:constraints` zakończą się błędem — najpierw uzupełnij lub usuń takie konta.
4. **Nie uruchamiaj `pnpm db:seed` na produkcji** — usuwa wszystkie dane.
5. Zmiana z wydzieleniem adresu (`Address`), słownikiem typów okładek, tekstowym `Work.originalYear`, trzyliterowymi kodami języków i CHECK na ISBN-13 jest destrukcyjna dla starych danych — `prisma db push` nie przeniesie adresów ani nie przemapuje kodów. Na bazie z danymi testowymi najprościej: `pnpm prisma db push --force-reset && pnpm db:constraints && pnpm db:seed`.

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
| `librarian` | wypożyczenia (`createLoan`, `returnLoan`, `listActiveLoans`, `listLoanHistory`), rezerwacje (`listActiveReservations`, `listReservationHistory`, `fulfillReservation`, `cancelReservation`), książki i egzemplarze (`listBooks`, `getBookWithCopies`, `createBook`, `updateBook`, `deleteBook`, `addCopy`, `updateCopyStatus`, `deleteCopy`), gatunki (`listGenres`, `createGenre`, `renameGenre`, `deleteGenre`), użytkownicy (`listUsers`, `createMember`, `setUserActive`, `findMemberByEmail`) | tylko `LIBRARIAN`     |

Typy procedur w [src/server/api/trpc.ts](src/server/api/trpc.ts):

- `publicProcedure` — bez wymaganej sesji,
- `protectedProcedure` — wymaga sesji (`UNAUTHORIZED` w przeciwnym razie),
- `librarianProcedure` — wymaga sesji i `role === "LIBRARIAN"` (`FORBIDDEN` w przeciwnym razie).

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

System obsługuje katalog biblioteczny oraz wypożyczenia. Kluczowe założenie modelowe: **rozdzielamy wydanie bibliograficzne (`Book`) od fizycznego egzemplarza (`Copy`)**. Wypożycza się egzemplarz, nie „książkę” jako opis.

## Diagram ERD

```mermaid
erDiagram
    Person ||--o| User : is
    Person ||--o| Author : is
    User ||--o{ Loan : borrows
    User ||--o{ Reservation : places
    Book ||--o{ Copy : has
    Book ||--o{ BookAuthor : has
    Book ||--o{ BookGenre : has
    Book ||--o{ Reservation : reserved
    Author ||--o{ BookAuthor : writes
    Genre ||--o{ BookGenre : tags
    Publisher ||--o{ Book : publishes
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
        enum type
    }
    PublisherAddress {
        enum type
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
        enum role
        boolean isActive
    }
    Book {
        string id
        string title
        string isbn
        int pageCount
        int publicationYear
    }
    Copy {
        string id
        string inventoryNo
        enum status
    }
    Loan {
        string id
        datetime loanedAt
        datetime dueAt
        datetime returnedAt
    }
    Reservation {
        string id
        enum status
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
| `Author`       | Autor publikacji: osoba (`personId` — imię, nazwisko), opcjonalnie kraj pochodzenia (`countryCode`) i rok urodzenia. Edycja w zakładce „Autorzy i wydawnictwa”. |
| `Publisher`    | Wydawnictwo: unikalna nazwa, opcjonalnie adresy (`PublisherAddress`, z krajem), e-mail i strona www.                                       |
| `Country`      | Słownik krajów; PK to kod ISO 3166-1 alpha-2 (np. `PL`).                                                                                   |
| `Language`     | Słownik języków; PK to trzyliterowy kod ISO 639-2 (np. `pol`, `cat`). Używany przez `Work.originalLanguageCode` i `Edition.languageCode`. |
| `CoverType`    | Słownik typów okładek (twarda, miękka, …) zarządzany przez bibliotekarza; `Edition.coverTypeId`.                                           |
| `Genre`     | Gatunek literacki (słownik katalogowy).                                                                                                            |
| `Book`         | Opis wydania: tytuł, ISBN-13, liczba stron, rok, wydawnictwo. **Nie** reprezentuje fizycznej sztuki na półce.                             |
| `BookAuthor`   | Tabela łącząca książkę z autorami (M:N) oraz kolejność autorstwa (`authorOrder`).                                                          |
| `BookGenre` | Tabela łącząca książkę z gatunkami (M:N).                                                                                                |
| `Copy`         | Fizyczny egzemplarz danej książki: numer inwentarzowy i stan techniczny (`AVAILABLE`, `LOST`, `MAINTENANCE`); wypożyczenie wynika z `Loan`. |
| `Loan`         | Wypożyczenie egzemplarza przez użytkownika: data wypożyczenia, termin zwrotu, opcjonalna data zwrotu.                                      |
| `Reservation`  | Rezerwacja **wydania** (`Book`), gdy brak wolnego egzemplarza.                                                                             |

Liczba dostępnych sztuk **nie** jest osobną kolumną — wyznacza ją widok `v_work_availability` (egzemplarze `AVAILABLE` bez aktywnego wypożyczenia, na podstawie `v_copy_state`).

### Ważne zmiany w schemacie

- Rola `ADMIN` zastąpiona przez `LIBRARIAN` (`enum Role { LIBRARIAN, MEMBER }`).
- Imię i nazwisko są w tabeli `Person`, wskazywanej przez `User.personId` i `Author.personId` (obowiązkowe, unikalne). `personId` jest w `additionalFields` Better Auth z `input: false`; wiersz `Person` tworzy `librarian.createMember` przed kontem.
- `User.name` (wymagane przez Better Auth) jest polem pochodnym: `person.firstName + " " + person.lastName`, aktualizowanym przy edycji profilu.
- `User.pesel` jest obowiązkowy (`String @unique`, wcześniej opcjonalny) i niezmienny po utworzeniu konta.
- Pola `role` i `isActive` nie są ustawiane przy zakładaniu konta (`input: false`); domyślnie `MEMBER` i `true`.

## Relacje

### 1:N (jeden do wielu)

- `Publisher` **→** `Book` — jedno wydawnictwo ma wiele wydań.
- `Book` **→** `Copy` — jedno wydanie ma wiele egzemplarzy fizycznych.
- `Book` **→** `Reservation` — wiele rezerwacji na to samo wydanie (sortowane wg `createdAt`, bez wymuszonej kolejności realizacji).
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
- `Reservation` łączy `User` **+** `Book` — rezerwacja dotyczy wydania (rezerwacja czeka na *jakikolwiek* wolny egzemplarz).

```
Publisher ──< Book >── Copy >── Loan >── User
              |  |                ^
              |  +── Reservation ─┘
              +── BookAuthor >── Author
              +── BookGenre >── Genre
```

## Logika biznesowa

Reguły egzekwowane w aplikacji (głównie w [src/server/api/routers/librarian.ts](src/server/api/routers/librarian.ts) i [src/server/api/routers/book.ts](src/server/api/routers/book.ts)) i częściowo w Postgresie — patrz sekcja na końcu.

### Wypożyczenia (`Loan`)

1. Wypożycza się wyłącznie `Copy`, nigdy bezpośrednio `Book`. Bibliotekarz wskazuje egzemplarz przez ID lub numer inwentarzowy, a czytelnika przez ID lub e-mail.
2. Aktywne wypożyczenie: `returnedAt IS NULL`.
3. Na dany `Copy` może istnieć **co najwyżej jedno aktywne** wypożyczenie (egzekwowane także w bazie przez partial unique index).
4. Użytkownik może mieć **maksymalnie 5 aktywnych** wypożyczeń.
5. Jeśli użytkownik ma przynajmniej jedno przeterminowane wypożyczenie (`dueAt < now()` i `returnedAt IS NULL`), **nie może** brać kolejnych.
6. Użytkownik z `isActive = false` nie może wypożyczać ani rezerwować.
7. Termin zwrotu: **14 dni** od wypożyczenia (`dueAt`).
8. Przy wypożyczeniu ewentualna aktywna rezerwacja (`PENDING`) tego czytelnika na tę książkę → `FULFILLED` (w jednej transakcji z utworzeniem `Loan`). Status `Copy` się nie zmienia — fakt wypożyczenia jest zapisany tylko w `Loan`.
9. Przy zwrocie (`returnLoan`) ustawiane jest wyłącznie `returnedAt`.
10. Wypożyczać można tylko egzemplarz ze statusem `AVAILABLE` i bez aktywnego wypożyczenia (`LOANABLE_COPY_WHERE` w [src/lib/library-rules.ts](src/lib/library-rules.ts)); status pilnuje też trigger w bazie.

### Rezerwacje (`Reservation`)

1. Rezerwacja dotyczy `Book` (wydania), nie konkretnego `Copy`.
2. Rezerwację można utworzyć **tylko**, gdy dla danej książki nie ma żadnego dostępnego `Copy` (status `AVAILABLE` i brak aktywnego wypożyczenia).
3. Użytkownik może mieć **co najwyżej jedną** rezerwację ze statusem `PENDING` na daną książkę.
4. Statusy: `PENDING` → `FULFILLED` (czytelnik wypożyczył zarezerwowaną książkę) lub `CANCELLED`. Czytelnik może anulować własną rezerwację; bibliotekarz anuluje dowolną aktywną.
5. Realizacja (`fulfillReservation`): bibliotekarz — jeśli jest wolny egzemplarz (wybierany wg najniższego `inventoryNo`) — tworzy wypożyczenie dla autora rezerwacji (z tymi samymi regułami co zwykłe wypożyczenie) i ustawia status `FULFILLED`, wszystko w jednej transakcji.
6. **Brak wymuszonej kolejności (FIFO).** Lista aktywnych rezerwacji jest sortowana od najstarszej, ale system nie blokuje realizacji młodszej rezerwacji przed starszą — kolejność pilnuje bibliotekarz. Zwrot książki nie uruchamia automatycznie żadnej rezerwacji ani powiadomienia.
7. **Wypożyczenie zamyka rezerwację.** Każde wypożyczenie egzemplarza książki przez czytelnika z aktywną rezerwacją tej książki — zarówno przez `createLoan`, jak i `fulfillReservation` — automatycznie ustawia tę rezerwację na `FULFILLED`. Wypożyczenie przez innego czytelnika jej nie zmienia.

### Egzemplarze (`Copy`)

1. Nowy egzemplarz ma status `AVAILABLE` i unikalny `inventoryNo`.
2. Status (`AVAILABLE`, `LOST`, `MAINTENANCE`) opisuje stan techniczny i zmienia go tylko bibliotekarz; „wypożyczony” nie jest statusem, lecz wynika z aktywnego `Loan`.
3. Nie można zmienić statusu wypożyczonego egzemplarza — najpierw trzeba zarejestrować zwrot (pilnuje też trigger w bazie).
4. Egzemplarza z historią wypożyczeń nie można usunąć — zamiast tego ustawia się `LOST`.

### Książki i gatunki

1. `isbn` książki jest unikalny (przy tworzeniu i edycji).
2. Autorzy podawani są tekstem `Nazwisko Imię, Nazwisko Imię, …` (maks. 20); wydawnictwo podawane nazwą. Brakujące rekordy `Author` / `Publisher` są tworzone automatycznie (dopasowanie bez rozróżniania wielkości liter). Kolejność autorów zapisywana w `authorOrder`.
3. Usunięcie książki jest możliwe tylko, gdy nie ma żadnych egzemplarzy ani aktywnych rezerwacji.
4. Nazwa gatunku jest unikalna (bez rozróżniania wielkości liter); gatunek przypisany do książek można przemianować, ale nie usunąć.

### Użytkownicy

1. Bibliotekarz może blokować / odblokowywać (`isActive`) tylko konta `MEMBER` i nie może zmienić statusu własnego konta.
2. Lista użytkowników (tylko bibliotekarz) pokazuje m.in. PESEL oraz liczbę aktywnych i przeterminowanych wypożyczeń; wyszukiwarka filtruje po imieniu, nazwisku, e-mailu, telefonach, PESEL i adresach.
3. Czytelnik może edytować tylko imię, nazwisko, telefony i adresy; PESEL, rola i e-mail są tylko do odczytu.
4. **PESEL jest wymagany przy zakładaniu konta** (dokładnie 11 cyfr, unikalny — weryfikowane w `databaseHooks.user.create.before` w [src/server/better-auth/config.ts](src/server/better-auth/config.ts) oraz w formularzu bibliotekarza). Po utworzeniu konta nie można go zmienić: `updateProfile` go nie przyjmuje, a hook `databaseHooks.user.update.before` odrzuca zmianę przez Better Auth. Walidacja obejmuje format, nie sumę kontrolną.
5. Kolumna `User.pesel` w schemacie jest wymagana i unikalna (`String @unique`), a baza dodatkowo pilnuje formatu przez CHECK `user_pesel_format` (dokładnie 11 cyfr).

### Integralność katalogu

- `isbn` książki jest unikalny.
- `inventoryNo` egzemplarza jest unikalny w całej bibliotece.
- `email` i `pesel` użytkownika są unikalne.
- Usunięcie `Book` nie usuwa automatycznie historii w sposób niekontrolowany: `Copy` ma `onDelete: Restrict` względem książki (najpierw trzeba obsłużyć egzemplarze); tabele łączące autorów/gatunków kasują się kaskadowo.

## Role aplikacji

| Rola        | Uprawnienia                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LIBRARIAN` | Zarządzanie książkami, egzemplarzami i gatunkami (autorzy i wydawnictwa dodawani przy zapisie książki); wypożyczenia i zwroty; realizacja / anulowanie rezerwacji; blokowanie kont czytelników; lista przeterminowanych wypożyczeń. |
| `MEMBER`    | Przeglądanie katalogu (wyszukiwanie, filtry); własne wypożyczenia i historia; składanie / anulowanie rezerwacji; edycja własnego profilu (bez zmiany roli).                                                    |

## Mechanizmy na poziomie bazy

Wszystkie indeksy są zadeklarowane w [prisma/schema.prisma](prisma/schema.prisma) — także trigramowe GIN i częściowe, dzięki funkcjom preview `postgresqlExtensions` (rozszerzenie `pg_trgm`) i `partialIndexes` (parametr `where`). Prisma nie wyraża natomiast CHECK, triggerów, widoków i ról, dlatego są zapisane w idempotentnych plikach [prisma/sql/](prisma/sql) (`constraints.sql`, `drop-views.sql`, `views.sql`, `roles.sql`) i nakładane w tej kolejności, w jednej transakcji, przez [prisma/apply-constraints.ts](prisma/apply-constraints.ts). Uruchamiają się automatycznie po `pnpm db:push` (który najpierw usuwa widoki: `apply-constraints.ts --drop-views`, bo `db push` nie zmieni kolumny używanej przez widok) i na początku `pnpm db:seed`; ręcznie: `pnpm db:constraints` (bezpieczne do wielokrotnego uruchamiania).

Zaimplementowane:

- [x] **Partial unique index** `loan_one_active_per_copy` (schemat, model `Loan`) — jeden aktywny `Loan` (`returnedAt IS NULL`) na egzemplarz. Chroni przed wyścigiem dwóch równoległych wypożyczeń; aplikacja zamienia naruszenie na komunikat „Egzemplarz ma już aktywne wypożyczenie”.
- [x] **Trigger** `loan_copy_must_be_available` — odrzuca aktywne wypożyczenie egzemplarza o statusie innym niż `AVAILABLE`.
- [x] **Trigger** `copy_status_not_while_loaned` — odrzuca zmianę statusu na `LOST` / `MAINTENANCE` egzemplarza z aktywnym wypożyczeniem.
- [x] **CHECK** `loan_due_after_loaned` — `dueAt > loanedAt`.
- [x] **CHECK** `user_pesel_format` — PESEL to dokładnie 11 cyfr (kolumna jest też `NOT NULL` i unikalna).
- [x] **CHECK** `phone_number_format` — numer telefonu: opcjonalny `+` i 6–15 cyfr.
- [x] **Partial unique indexes** `user_address_one_main`, `publisher_address_one_main` — najwyżej jeden adres `MAIN` na użytkownika / wydawnictwo.
- [x] **Duplikaty aktywnych wypożyczeń** — jeśli w bazie już są, skrypt wypisze `copyId` do poprawienia.
- [x] **Indeksy B-tree w schemacie** (`@@index`) — każda kolumna FK (także `Session` / `Account` / `Verification`), indeksy złożone pod sortowanie list (np. `Edition(workId, publicationYear DESC, isbn)`, `Copy(editionId, inventoryNo)`, `Author` / `user` po nazwisku), pokrywające indeksy tabel łączących oraz unikalna kolejność autorów `WorkAuthor(workId, authorOrder)`.
- [x] **Indeksy trigramowe GIN** (`pg_trgm`, `@@index(..., type: Gin)`) — 18 kolumn przeszukiwanych przez `contains` / `ILIKE '%…%'`: dane czytelnika i adresu, autor, wydawnictwo, gatunek, tytuł, ISBN, numer inwentarzowy.
- [x] **Partial unique index** `reservation_one_pending_per_user_work` — najwyżej jedna rezerwacja `PENDING` czytelnika na pozycję (aplikacja zamienia naruszenie na „Masz już aktywną rezerwację tej pozycji”).
- [x] **Indeksy częściowe** list aktywnych / archiwalnych wypożyczeń i rezerwacji (`loan_active_due`, `loan_active_user_due`, `loan_history_*`, `reservation_pending_*`, `reservation_history_closed`) oraz `copy_available_edition` (`status = 'AVAILABLE'`).

- [x] **Widoki SQL** ([prisma/sql/views.sql](prisma/sql/views.sql)) w trzech warstwach — każda reguła pochodna ma jedną definicję w bazie:
  - *bazowe*: `v_copy_state` (stan `AVAILABLE` / `ON_LOAN` / `LOST` / `MAINTENANCE`, `is_loanable`), `v_loan_state` (`is_active`, `is_overdue`, `days_overdue`), `v_reservation_state` (`queue_position`), `v_publisher_seat`;
  - *agregujące*: `v_edition_availability`, `v_work_availability`, `v_user_loan_stats` (`can_borrow` = WF-16), `v_author_stats`, `v_publisher_stats`;
  - *prezentacyjne według odbiorcy*: gość — `v_public_catalog`, `v_public_edition` (bez numerów inwentarzowych i danych osobowych); czytelnik — `v_member_loans`, `v_member_reservations`; bibliotekarz — `v_loan_details`, `v_overdue_loans`, `v_reservation_details`, `v_user_overview`.
  
  Aplikacja czyta widoki przez bloki `view` w schemacie Prisma (preview `views`) z relacjami do modeli, np. `Work.availability`, `Copy.state`, `User.loanStats`.
- [x] **Role PostgreSQL** ([prisma/sql/roles.sql](prisma/sql/roles.sql)) `library_public` ⊂ `library_member` ⊂ `library_librarian` — `SELECT` tylko na widokach odpowiedniej warstwy (gość dodatkowo na słownikach), bez dostępu do tabel. Na serwerze bez `CREATEROLE` (Prisma Postgres) konfiguracja ról jest pomijana z komunikatem.

## Pliki

- [prisma/schema.prisma](prisma/schema.prisma) — model Prisma (Better Auth + katalog biblioteczny).
- [prisma/seed.ts](prisma/seed.ts) — dane testowe (`pnpm db:seed`).
- [prisma/sql/constraints.sql](prisma/sql/constraints.sql) — ograniczenia w SQL (CHECK, trigger).
- [prisma/sql/views.sql](prisma/sql/views.sql), [prisma/sql/drop-views.sql](prisma/sql/drop-views.sql) — widoki SQL (`v_*`).
- [prisma/sql/roles.sql](prisma/sql/roles.sql) — role PostgreSQL i uprawnienia do widoków.
- [prisma/apply-constraints.ts](prisma/apply-constraints.ts) — skrypt nakładający ograniczenia, widoki i role (`pnpm db:constraints`).
- [src/lib](src/lib) — czyste funkcje współdzielone z testami: `pesel.ts`, `library-rules.ts`, `loan-limits.ts`, `catalog-query.ts`, `librarian-query.ts`.
- [tests](tests) i [vitest.config.ts](vitest.config.ts) — testy jednostkowe (`tests/unit`) i integracyjne bazy (`tests/db`), `pnpm test`.
- [src/app](src/app) — strony Next.js (`/`, `/books/[id]`, `/login`, `/account`, `/librarian`).
- [src/components](src/components) — komponenty UI (katalog, formularze, tabele panelu bibliotekarza).
- [src/server/api/routers](src/server/api/routers) — routery tRPC: `book`, `user`, `librarian`.
- [src/server/better-auth/config.ts](src/server/better-auth/config.ts) — konfiguracja Better Auth (pola dodatkowe użytkownika).
- [sprawozdanie.tex](sprawozdanie.tex) — sprawozdanie kursowe.
- Ten plik — opis relacji, reguł biznesowych, funkcji aplikacji i instrukcja uruchomienia.
