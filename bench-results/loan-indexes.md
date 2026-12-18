# Test wydajnościowy indeksów tabeli wypożyczeń (Loan)

Wygenerowane przez `pnpm bench:loans` (scripts/bench/loan-indexes.ts).

## Środowisko

- **Data:** 2026-12-17 19:47
- **PostgreSQL:** PostgreSQL 17.11 (Debian 17.11-1.pgdg13+2) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit
- **CPU:** 13th Gen Intel(R) Core(TM) i5-1335U (12 wątków)
- **RAM:** 15 GB
- **shared_buffers:** 128MB
- **work_mem:** 4MB
- **max_parallel_workers_per_gather:** 2

## Dane

- Wypożyczenia: 1 000 000
- Aktywne: 30 000
- Aktywne przeterminowane: 15 114
- Zwrócone po terminie: 330 145
- Czytelnicy: 50 000
- Egzemplarze: 149 814

## Ładowanie 1 000 000 wierszy (INSERT … SELECT)

| Wariant | Mediana [s] | Przebiegi [s] | WAL [MB] | vs bez indeksów |
|---|---:|---:|---:|---:|
| bez indeksów | 0,650 | 0,683 / 0,640 / 0,650 | 130 | 1× |
| tylko PK | 3,41 | 3,49 / 3,37 / 3,41 | 243 | 5,24× |
| PK + 8 indeksów | 16,2 | 16,3 / 16,2 / 15,9 | 720 | 24,9× |

Wczytanie do tabeli bez indeksów, a potem budowa PK i 8 indeksów: 0,646 s + 5,25 s = 5,90 s.

| Indeks | Czas budowy [s] |
|---|---:|
| loan_pkey (PRIMARY KEY) | 0,946 |
| loan_one_active_per_copy | 0,083 |
| loan_user_id_idx | 1,15 |
| loan_copy_id_idx | 1,31 |
| loan_due_date_idx | 0,176 |
| loan_active_due | 0,065 |
| loan_active_user_due | 0,086 |
| loan_history_returned | 0,225 |
| loan_history_user_returned | 1,22 |

## Rozmiar na dysku

| Wariant | Tabela [MB] | Indeksy [MB] | Razem [MB] |
|---|---:|---:|---:|
| bez indeksów | 104 | 0 | 104 |
| tylko PK | 104 | 61,6 | 166 |
| PK + 8 indeksów | 104 | 186 | 290 |

## Odczyty (mediana z 15 przebiegów po 3 rozgrzewkowych) [ms]

| | Zapytanie | Wiersze | bez indeksów | tylko PK | PK + 8 indeksów | Przyspieszenie | Plan (PK + 8 indeksów) |
|---|---|---:|---:|---:|---:|---:|---|
| R1 | Wypożyczenie po loan_id | 1 | 37,1 | 0,756 | 0,757 | 49× | Index Scan (loan_pkey) |
| R2 | Aktywne wypożyczenia czytelnika wg terminu | 1 | 34,5 | 35,7 | 0,583 | 59,3× | Index Scan (loan_active_user_due) |
| R3 | Historia czytelnika (strona 20 wierszy) | 18 | 44,3 | 44,2 | 1,21 | 36,5× | Bitmap Heap Scan + Bitmap Index Scan (loan_history_user_returned) |
| R4 | Aktywne wypożyczenie egzemplarza | 1 | 36,5 | 38,5 | 0,877 | 41,6× | Index Scan (loan_one_active_per_copy) |
| R5 | Lista aktywnych wg terminu (LIMIT 20) | 20 | 36,1 | 36,7 | 0,546 | 66× | Index Scan (loan_active_due) |
| R6 | Liczba przeterminowanych | 1 | 35,6 | 36,1 | 2,50 | 14,3× | Index Only Scan (loan_active_due) |
| R7 | Archiwum wg daty zwrotu (LIMIT 20) | 20 | 49,5 | 51,4 | 0,626 | 79,2× | Index Scan (loan_history_returned) |
| R8 | Terminy zwrotu w ciągu jednego dnia | 472 | 36,0 | 36,1 | 3,98 | 9,03× | Index Scan (loan_due_date_idx) |
| R9 | Liczba wypożyczeń w miesiącach (cała tabela) | 71 | 143 | 144 | 150 | 0,952× | Seq Scan |

Plany pozostałych wariantów:

- R1: bez indeksów — Parallel Seq Scan; tylko PK — Index Scan (loan_pk_pkey)
- R2: bez indeksów — Parallel Seq Scan; tylko PK — Parallel Seq Scan
- R3: bez indeksów — Parallel Seq Scan; tylko PK — Parallel Seq Scan
- R4: bez indeksów — Parallel Seq Scan; tylko PK — Parallel Seq Scan
- R5: bez indeksów — Parallel Seq Scan; tylko PK — Parallel Seq Scan
- R6: bez indeksów — Parallel Seq Scan; tylko PK — Parallel Seq Scan
- R7: bez indeksów — Parallel Seq Scan; tylko PK — Parallel Seq Scan
- R8: bez indeksów — Parallel Seq Scan; tylko PK — Parallel Seq Scan
- R9: bez indeksów — Seq Scan; tylko PK — Seq Scan

p95 [ms], czas wykonania na serwerze i liczba odczytanych stron 8 kB (EXPLAIN ANALYZE, BUFFERS):

| | p95 bez ind. | p95 PK | p95 pełne | serwer bez ind. | serwer PK | serwer pełne | strony bez ind. | strony PK | strony pełne |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| R1 | 39,7 | 1,13 | 0,922 | 38,9 | 0,036 | 0,030 | 13304 | 4 | 4 |
| R2 | 41,5 | 39,8 | 1,03 | 32,8 | 39,6 | 0,021 | 13304 | 13304 | 2 |
| R3 | 60,8 | 49,4 | 1,38 | 42,2 | 38,9 | 0,053 | 13376 | 13376 | 23 |
| R4 | 41,3 | 44,1 | 1,03 | 35,2 | 41,3 | 0,042 | 13304 | 13304 | 3 |
| R5 | 42,1 | 41,9 | 1,03 | 32,4 | 37,4 | 0,034 | 13376 | 13376 | 3 |
| R6 | 52,0 | 42,9 | 2,82 | 37,2 | 36,5 | 1,41 | 13304 | 13304 | 44 |
| R7 | 56,0 | 54,4 | 1,11 | 61,3 | 59,5 | 0,028 | 13376 | 13376 | 21 |
| R8 | 46,3 | 44,0 | 5,58 | 34,2 | 36,9 | 0,419 | 13376 | 13376 | 11 |
| R9 | 156 | 152 | 164 | 220 | 228 | 227 | 13304 | 13304 | 13304 |

## Zapisy na tabeli z 1 mln wierszy [ms na operację]

Czas każdej operacji mierzony na serwerze (`clock_timestamp()` w funkcji `bench.run_ops`), w transakcji wycofywanej po przebiegu; mediana ze wszystkich przebiegów (w nawiasie średnia).

| | Operacja | Operacji × przebiegów | bez indeksów | tylko PK | PK + 8 indeksów | pełne / tylko PK | pełne / bez indeksów |
|---|---|---:|---:|---:|---:|---:|---:|
| W1 | INSERT nowego wypożyczenia | 300 × 3 | 0,030 (0,038) | 0,021 (0,029) | 0,059 (0,070) | 2,81× | 1,97× |
| W2 | UPDATE: zwrot (return_date) po loan_id | 300 × 3 | 36,3 (36,9) | 0,027 (0,035) | 0,062 (0,086) | 2,30× | 0,002× |
| W3 | UPDATE: przedłużenie terminu (due_date) po loan_id | 300 × 3 | 38,5 (38,8) | 0,025 (0,045) | 0,089 (0,117) | 3,56× | 0,002× |
| W4 | DELETE po loan_id | 300 × 3 | 38,1 (38,9) | 0,022 (0,034) | 0,049 (0,044) | 2,23× | 0,001× |
| W5 | Masowy zwrot wszystkich aktywnych (30 000 wierszy) | 1 × 3 | 91,5 (87,9) | 251 (247) | 751 (790) | 2,99× | 8,20× |
