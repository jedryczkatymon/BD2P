import { randomUUID } from "node:crypto";

import type pg from "pg";
import { describe, expect, it } from "vitest";

import {
	DATABASE_URL,
	ensureLanguage,
	insertAddress,
	insertPerson,
	insertUser as insertUserWithAddress,
	pgErrorCode,
	withRollback,
} from "./helpers";

/*
 * Własne wpisy słowników (zamiast wspólnych "PL" / "pol"): na pustej bazie
 * równoległe pliki testów wstawiają te same niezatwierdzone wiersze słowników
 * i mogłyby się wzajemnie zakleszczyć.
 */
const TEST_COUNTRY = "XI";
const TEST_LANGUAGE = "xix";

async function insertUser(client: pg.Client): Promise<string> {
	const addressId = await insertAddress(client, {
		countryCode: TEST_COUNTRY,
		postalCode: "X-1",
	});
	return insertUserWithAddress(client, { addressId });
}

/** Indeksy trigramowe i częściowe zdefiniowane w database/03_indexes.sql. */
const EXPECTED_INDEXES = [
	"user_email_trgm",
	"user_name_trgm",
	"user_pesel_trgm",
	"phone_number_trgm",
	"user_address_one_main",
	"publisher_address_one_main",
	"address_street_trgm",
	"address_city_trgm",
	"address_postal_code_trgm",
	"person_first_name_trgm",
	"person_last_name_trgm",
	"publisher_name_trgm",
	"genre_name_trgm",
	"book_title_trgm",
	"book_original_title_trgm",
	"book_original_publish_date_trgm",
	"edition_isbn_trgm",
	"copy_inventory_number_trgm",
	"loan_one_active_per_copy",
	"reservation_one_pending_per_user_book",
	"reservation_pending_created",
	"reservation_pending_user_created",
	"reservation_history_closed",
	"loan_active_due",
	"loan_active_user_due",
	"loan_history_returned",
	"loan_history_user_returned",
	"copy_available_edition",
];

async function insertWork(client: pg.Client): Promise<string> {
	const id = randomUUID();
	await ensureLanguage(client, TEST_LANGUAGE, "język testowy (indeksy)");
	await client.query(
		`INSERT INTO book (id, title, original_language_code)
		 VALUES ($1, 'Pozycja testowa', $2)`,
		[id, TEST_LANGUAGE],
	);
	return id;
}

async function insertReservation(
	client: pg.Client,
	userId: string,
	workId: string,
): Promise<string> {
	const id = randomUUID();
	await client.query(
		`INSERT INTO reservation (reservation_id, book_id, user_id)
		 VALUES ($1, $2, $3)`,
		[id, workId, userId],
	);
	return id;
}

describe.skipIf(!DATABASE_URL)("indeksy bazy danych", () => {
	it("zakłada indeksy trigramowe i częściowe ze schematu", () =>
		withRollback(async (client) => {
			const { rows } = await client.query<{ indexname: string }>(
				`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`,
			);
			const existing = new Set(rows.map((r) => r.indexname));
			const missing = EXPECTED_INDEXES.filter((name) => !existing.has(name));
			expect(missing).toEqual([]);
		}));

	it("odrzuca drugą oczekującą rezerwację tej samej pozycji przez czytelnika", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			const workId = await insertWork(client);
			await insertReservation(client, userId, workId);

			const code = await pgErrorCode(client, () =>
				insertReservation(client, userId, workId),
			);
			expect(code).toBe("23505");
		}));

	it("pozwala na nową rezerwację po zamknięciu poprzedniej", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			const workId = await insertWork(client);
			const first = await insertReservation(client, userId, workId);
			await client.query(
				`UPDATE reservation SET status_id = 'CANCELLED' WHERE reservation_id = $1`,
				[first],
			);

			const code = await pgErrorCode(client, () =>
				insertReservation(client, userId, workId),
			);
			expect(code).toBeUndefined();
		}));

	it("pozwala różnym czytelnikom rezerwować tę samą pozycję", () =>
		withRollback(async (client) => {
			const userA = await insertUser(client);
			const userB = await insertUser(client);
			const workId = await insertWork(client);
			await insertReservation(client, userA, workId);

			const code = await pgErrorCode(client, () =>
				insertReservation(client, userB, workId),
			);
			expect(code).toBeUndefined();
		}));

	it("odrzuca powtórzoną kolejność autora w obrębie pozycji (sprawdzenie odroczone)", () =>
		withRollback(async (client) => {
			const workId = await insertWork(client);
			const authorIds = [randomUUID(), randomUUID()];
			for (const authorId of authorIds) {
				await client.query(
					`INSERT INTO author (id, person_id) VALUES ($1, $2)`,
					[authorId, await insertPerson(client, "Jan")],
				);
			}
			await client.query(
				`INSERT INTO book_author (id, book_id, author_id, author_order) VALUES ($1, $2, $3, 1)`,
				[randomUUID(), workId, authorIds[0]],
			);

			// Ograniczenie jest DEFERRABLE INITIALLY DEFERRED: duplikat przechodzi
			// do końca transakcji (zamiana kolejności autorów), a odrzuca go
			// sprawdzenie ograniczeń — tu wymuszone przez SET CONSTRAINTS.
			const code = await pgErrorCode(client, async () => {
				await client.query(
					`INSERT INTO book_author (id, book_id, author_id, author_order) VALUES ($1, $2, $3, 1)`,
					[randomUUID(), workId, authorIds[1]],
				);
				await client.query(
					"SET CONSTRAINTS book_author_book_id_author_order_key IMMEDIATE",
				);
			});
			expect(code).toBe("23505");
		}));
});
