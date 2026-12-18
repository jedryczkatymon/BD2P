import { randomUUID } from "node:crypto";

import type pg from "pg";
import { describe, expect, it } from "vitest";

import { MAX_ACTIVE_LOANS } from "~/lib/loan-limits";
import {
	addUserPhone,
	DATABASE_URL,
	insertCopies,
	insertLoan,
	insertUser,
	pgErrorCode,
	withRollback,
} from "./helpers";

async function one<T extends pg.QueryResultRow>(
	client: pg.Client,
	sql: string,
	params: unknown[],
): Promise<T> {
	const { rows } = await client.query<T>(sql, params);
	const row = rows[0];
	if (!row) throw new Error(`Brak wiersza: ${sql}`);
	return row;
}

async function workIdOf(client: pg.Client, copyId: string): Promise<string> {
	const row = await one<{ book_id: string }>(
		client,
		`SELECT e.book_id FROM copy c JOIN edition e ON e.id = c.edition_id WHERE c.copy_id = $1`,
		[copyId],
	);
	return row.book_id;
}

/** Wypożyczenie przeterminowane o 3 doby. */
const OVERDUE = { startOffsetDays: -20, dueOffsetDays: -3 } as const;

describe.skipIf(!DATABASE_URL)("widoki bazy danych", () => {
	it("v_copy_state wyznacza stan egzemplarza i możliwość wypożyczenia", async () => {
		await withRollback(async (client) => {
			const userId = await insertUser(client);
			const [available, onLoan] = await insertCopies(client, 2);
			const [lost] = await insertCopies(client, 1, "LOST");
			const [maintenance] = await insertCopies(client, 1, "MAINTENANCE");
			if (!available || !onLoan || !lost || !maintenance) throw new Error();
			const loanId = await insertLoan(client, onLoan, userId);

			const { rows } = await client.query<{
				copy_id: string;
				state: string;
				is_loanable: boolean;
				active_loan_id: string | null;
			}>(
				`SELECT copy_id, state, is_loanable, active_loan_id
				 FROM v_copy_state WHERE copy_id = ANY($1)`,
				[[available, onLoan, lost, maintenance]],
			);
			const byId = new Map(rows.map((r) => [r.copy_id, r]));

			expect(byId.get(available)).toMatchObject({
				state: "AVAILABLE",
				is_loanable: true,
				active_loan_id: null,
			});
			expect(byId.get(onLoan)).toMatchObject({
				state: "ON_LOAN",
				is_loanable: false,
				active_loan_id: loanId,
			});
			expect(byId.get(lost)).toMatchObject({
				state: "LOST",
				is_loanable: false,
			});
			expect(byId.get(maintenance)).toMatchObject({
				state: "MAINTENANCE",
				is_loanable: false,
			});
		});
	});

	it("zwrot przywraca dostępność egzemplarza", async () => {
		await withRollback(async (client) => {
			const userId = await insertUser(client);
			const [copyId] = await insertCopies(client, 1);
			if (!copyId) throw new Error();
			await insertLoan(client, copyId, userId, { returnDate: "now" });

			const row = await one<{ state: string; is_loanable: boolean }>(
				client,
				`SELECT state, is_loanable FROM v_copy_state WHERE copy_id = $1`,
				[copyId],
			);
			expect(row).toEqual({ state: "AVAILABLE", is_loanable: true });
		});
	});

	it("v_edition_availability i v_book_availability liczą egzemplarze według stanu", async () => {
		await withRollback(async (client) => {
			const userId = await insertUser(client);
			const [a, b, c] = await insertCopies(client, 3);
			if (!a || !b || !c) throw new Error();
			await insertLoan(client, b, userId);
			await client.query(
				`UPDATE copy SET status_technical_id = 'LOST' WHERE copy_id = $1`,
				[c],
			);
			const workId = await workIdOf(client, a);

			const edition = await one(
				client,
				`SELECT total_copies, available, on_loan, unavailable
				 FROM v_edition_availability WHERE book_id = $1`,
				[workId],
			);
			expect(edition).toEqual({
				total_copies: 3,
				available: 1,
				on_loan: 1,
				unavailable: 1,
			});

			const work = await one(
				client,
				`SELECT editions_count, total_copies, available, on_loan, unavailable, is_available
				 FROM v_book_availability WHERE book_id = $1`,
				[workId],
			);
			expect(work).toEqual({
				editions_count: 1,
				total_copies: 3,
				available: 1,
				on_loan: 1,
				unavailable: 1,
				is_available: true,
			});
		});
	});

	it("pozycja bez wydań ma zerowe liczniki i jest niedostępna", async () => {
		await withRollback(async (client) => {
			const [copyId] = await insertCopies(client, 1);
			if (!copyId) throw new Error();
			const workId = randomUUID();
			await client.query(
				`INSERT INTO book (id, title, original_language_code) VALUES ($1, 'Bez wydań', 'pol')`,
				[workId],
			);

			const row = await one(
				client,
				`SELECT editions_count, total_copies, available, is_available
				 FROM v_book_availability WHERE book_id = $1`,
				[workId],
			);
			expect(row).toEqual({
				editions_count: 0,
				total_copies: 0,
				available: 0,
				is_available: false,
			});
		});
	});

	it("v_loan_state oznacza wypożyczenia przeterminowane", async () => {
		await withRollback(async (client) => {
			const userId = await insertUser(client);
			const [onTime, late, returned] = await insertCopies(client, 3);
			if (!onTime || !late || !returned) throw new Error();
			const onTimeId = await insertLoan(client, onTime, userId);
			const lateId = await insertLoan(client, late, userId, OVERDUE);
			// 71 godzin po terminie = 3 rozpoczęte doby (jawnie, bo dueAt ma precyzję ms).
			await client.query(
				`UPDATE loan SET due_date = (now() AT TIME ZONE 'UTC') - interval '71 hours'
				 WHERE loan_id = $1`,
				[lateId],
			);
			const returnedId = await insertLoan(client, returned, userId, {
				...OVERDUE,
				returnDate: "now",
			});

			const { rows } = await client.query<{
				loan_id: string;
				is_active: boolean;
				is_overdue: boolean;
				days_overdue: number;
			}>(
				`SELECT loan_id, is_active, is_overdue, days_overdue
				 FROM v_loan_state WHERE user_id = $1`,
				[userId],
			);
			const byId = new Map(rows.map((r) => [r.loan_id, r]));

			expect(byId.get(onTimeId)).toMatchObject({
				is_active: true,
				is_overdue: false,
				days_overdue: 0,
			});
			expect(byId.get(lateId)).toMatchObject({
				is_active: true,
				is_overdue: true,
				days_overdue: 3,
			});
			expect(byId.get(returnedId)).toMatchObject({
				is_active: false,
				is_overdue: false,
				days_overdue: 0,
			});

			const overdue = await client.query(
				`SELECT loan_id FROM v_overdue_loans WHERE user_id = $1`,
				[userId],
			);
			expect(overdue.rows).toEqual([{ loan_id: lateId }]);
		});
	});

	it("v_user_loan_stats: can_borrow blokuje limit i przeterminowanie", async () => {
		await withRollback(async (client) => {
			const atLimit = await insertUser(client);
			const withOverdue = await insertUser(client);
			const belowLimit = await insertUser(client);

			const copies = await insertCopies(client, MAX_ACTIVE_LOANS + 2);
			const [first, second, ...rest] = copies;
			if (!first || !second) throw new Error();
			for (const copyId of rest) {
				await insertLoan(client, copyId, atLimit);
			}
			await insertLoan(client, first, withOverdue, OVERDUE);
			await insertLoan(client, second, belowLimit);

			const { rows } = await client.query<{
				user_id: string;
				active_loans: number;
				overdue_loans: number;
				can_borrow: boolean;
			}>(
				`SELECT user_id, active_loans, overdue_loans, can_borrow
				 FROM v_user_loan_stats WHERE user_id = ANY($1)`,
				[[atLimit, withOverdue, belowLimit]],
			);
			const byId = new Map(rows.map((r) => [r.user_id, r]));

			expect(byId.get(atLimit)).toMatchObject({
				active_loans: MAX_ACTIVE_LOANS,
				overdue_loans: 0,
				can_borrow: false,
			});
			expect(byId.get(withOverdue)).toMatchObject({
				active_loans: 1,
				overdue_loans: 1,
				can_borrow: false,
			});
			expect(byId.get(belowLimit)).toMatchObject({
				active_loans: 1,
				can_borrow: true,
			});

			await client.query(
				`UPDATE "user" SET active = false WHERE user_id = $1`,
				[belowLimit],
			);
			const inactive = await one<{ can_borrow: boolean }>(
				client,
				`SELECT can_borrow FROM v_user_loan_stats WHERE user_id = $1`,
				[belowLimit],
			);
			expect(inactive.can_borrow).toBe(false);
		});
	});

	it("limit wypożyczeń w widoku jest zgodny z MAX_ACTIVE_LOANS", async () => {
		await withRollback(async (client) => {
			const { rows } = await client.query<{ definition: string }>(
				`SELECT pg_get_viewdef('v_user_loan_stats'::regclass) AS definition`,
			);
			expect(rows[0]?.definition).toContain(
				`active_loans < ${MAX_ACTIVE_LOANS}`,
			);
		});
	});

	it("v_reservation_details numeruje kolejkę i wskazuje gotowość do realizacji", async () => {
		await withRollback(async (client) => {
			const firstUser = await insertUser(client);
			const secondUser = await insertUser(client);
			const borrower = await insertUser(client);
			const [copyId] = await insertCopies(client, 1);
			if (!copyId) throw new Error();
			const workId = await workIdOf(client, copyId);
			await insertLoan(client, copyId, borrower);

			const firstId = randomUUID();
			const secondId = randomUUID();
			await client.query(
				`INSERT INTO reservation (reservation_id, book_id, user_id, created_at)
				 VALUES ($1, $3, $4, (now() AT TIME ZONE 'UTC') - interval '2 hours'),
				        ($2, $3, $5, (now() AT TIME ZONE 'UTC') - interval '1 hour')`,
				[firstId, secondId, workId, firstUser, secondUser],
			);

			const queue = await client.query(
				`SELECT reservation_id, queue_position, ready_to_fulfill
				 FROM v_reservation_details WHERE book_id = $1 ORDER BY queue_position`,
				[workId],
			);
			expect(queue.rows).toEqual([
				{ reservation_id: firstId, queue_position: 1, ready_to_fulfill: false },
				{
					reservation_id: secondId,
					queue_position: 2,
					ready_to_fulfill: false,
				},
			]);

			// Zwrot egzemplarza: rezerwacje stają się gotowe do realizacji.
			await client.query(
				`UPDATE loan SET return_date = now() AT TIME ZONE 'UTC' WHERE copy_id = $1`,
				[copyId],
			);
			// Anulowanie pierwszej: druga przesuwa się na początek kolejki.
			await client.query(
				`UPDATE reservation SET status_id = 'CANCELLED' WHERE reservation_id = $1`,
				[firstId],
			);

			const after = await client.query(
				`SELECT reservation_id, queue_position, ready_to_fulfill
				 FROM v_reservation_details
				 WHERE book_id = $1
				 ORDER BY reservation_id = $2 DESC`,
				[workId, firstId],
			);
			expect(after.rows).toEqual([
				{
					reservation_id: firstId,
					queue_position: null,
					ready_to_fulfill: false,
				},
				{ reservation_id: secondId, queue_position: 1, ready_to_fulfill: true },
			]);
		});
	});

	it("v_user_overview łączy dane kontaktowe i liczniki", async () => {
		await withRollback(async (client) => {
			const userId = await insertUser(client);
			await addUserPhone(client, userId, "+99600100200");
			await addUserPhone(client, userId, "+99500100200");
			const [copyId] = await insertCopies(client, 1);
			if (!copyId) throw new Error();
			await insertLoan(client, copyId, userId, OVERDUE);

			const row = await one(
				client,
				`SELECT phones, main_address IS NOT NULL AS has_main_address,
				        other_addresses_count, active_loans, overdue_loans, can_borrow
				 FROM v_user_overview WHERE user_id = $1`,
				[userId],
			);
			expect(row).toEqual({
				phones: "+99500100200, +99600100200",
				has_main_address: true,
				other_addresses_count: 0,
				active_loans: 1,
				overdue_loans: 1,
				can_borrow: false,
			});
		});
	});

	it("widoki publiczne nie ujawniają danych osobowych ani numerów inwentarzowych", async () => {
		await withRollback(async (client) => {
			const { rows } = await client.query<{ column_name: string }>(
				`SELECT column_name FROM information_schema.columns
				 WHERE table_schema = 'public'
				   AND table_name IN ('v_public_catalog', 'v_public_edition')`,
			);
			const columns = rows.map((r) => r.column_name);
			expect(columns.length).toBeGreaterThan(0);
			for (const forbidden of [
				"inventory_number",
				"user_id",
				"user_email",
				"email",
				"pesel",
				"active_loan_id",
			]) {
				expect(columns).not.toContain(forbidden);
			}
		});
	});

	it("v_public_catalog podaje autorów w kolejności autorstwa", async () => {
		await withRollback(async (client) => {
			const [copyId] = await insertCopies(client, 1);
			if (!copyId) throw new Error();
			const workId = await workIdOf(client, copyId);
			for (const [order, [first, last]] of [
				[2, ["Jan", "Drugi"]],
				[1, ["Anna", "Pierwsza"]],
			] as const) {
				const personId = randomUUID();
				const authorId = randomUUID();
				await client.query(
					`INSERT INTO person (id, first_name, last_name) VALUES ($1, $2, $3)`,
					[personId, first, last],
				);
				await client.query(
					`INSERT INTO author (id, person_id) VALUES ($1, $2)`,
					[authorId, personId],
				);
				await client.query(
					`INSERT INTO book_author (id, book_id, author_id, author_order)
					 VALUES ($1, $2, $3, $4)`,
					[randomUUID(), workId, authorId, order],
				);
			}

			const row = await one(
				client,
				`SELECT authors, available, total_copies FROM v_public_catalog WHERE book_id = $1`,
				[workId],
			);
			expect(row).toEqual({
				authors: "Anna Pierwsza, Jan Drugi",
				available: 1,
				total_copies: 1,
			});
		});
	});
});

/** Role library_* istnieją tylko na serwerze, który pozwala na CREATE ROLE (roles.sql). */
async function rolesConfigured(): Promise<boolean> {
	if (!DATABASE_URL) return false;
	let configured = false;
	await withRollback(async (client) => {
		const { rows } = await client.query(
			`SELECT 1 FROM pg_roles WHERE rolname = 'library_librarian'`,
		);
		configured = rows.length > 0;
	});
	return configured;
}

const hasRoles = await rolesConfigured();

describe.skipIf(!hasRoles)("role PostgreSQL i uprawnienia do widoków", () => {
	it("gość czyta widoki publiczne, ale nie tabele z danymi", async () => {
		await withRollback(async (client) => {
			await client.query("SET LOCAL ROLE library_public");
			await client.query("SELECT * FROM v_public_catalog LIMIT 1");
			await client.query("SELECT * FROM v_public_edition LIMIT 1");
			await client.query(`SELECT * FROM genre LIMIT 1`);

			expect(
				await pgErrorCode(client, () =>
					client.query(`SELECT * FROM "user" LIMIT 1`),
				),
			).toBe("42501");
			expect(
				await pgErrorCode(client, () =>
					client.query(`SELECT * FROM copy LIMIT 1`),
				),
			).toBe("42501");
			expect(
				await pgErrorCode(client, () =>
					client.query("SELECT * FROM v_member_loans LIMIT 1"),
				),
			).toBe("42501");
		});
	});

	it("czytelnik dziedziczy widoki publiczne i ma dostęp do własnych widoków", async () => {
		await withRollback(async (client) => {
			await client.query("SET LOCAL ROLE library_member");
			await client.query("SELECT * FROM v_public_catalog LIMIT 1");
			await client.query("SELECT * FROM v_member_loans LIMIT 1");
			await client.query("SELECT * FROM v_member_reservations LIMIT 1");

			expect(
				await pgErrorCode(client, () =>
					client.query("SELECT * FROM v_user_overview LIMIT 1"),
				),
			).toBe("42501");
		});
	});

	it("bibliotekarz czyta widoki panelu, ale nie tabele bazowe", async () => {
		await withRollback(async (client) => {
			await client.query("SET LOCAL ROLE library_librarian");
			for (const view of [
				"v_loan_details",
				"v_overdue_loans",
				"v_reservation_details",
				"v_user_overview",
				"v_book_availability",
				"v_copy_state",
				"v_member_loans",
				"v_public_catalog",
			]) {
				await client.query(`SELECT * FROM ${view} LIMIT 1`);
			}

			expect(
				await pgErrorCode(client, () =>
					client.query(`SELECT * FROM loan LIMIT 1`),
				),
			).toBe("42501");
		});
	});
});
