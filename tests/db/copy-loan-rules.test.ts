import pg from "pg";

import { describe, expect, it } from "vitest";

import {
	copyStatus,
	DATABASE_URL,
	insertCopies,
	insertLoan,
	insertUser,
	pgErrorCode,
	withRollback,
} from "./helpers";

describe.skipIf(!DATABASE_URL)("status egzemplarza a wypożyczenia", () => {
	it("wypożyczenie i zwrot nie zmieniają statusu AVAILABLE", () =>
		withRollback(async (client) => {
			const [copyId] = await insertCopies(client);
			const user = await insertUser(client);
			if (!copyId) throw new Error("brak egzemplarza");

			const loanId = await insertLoan(client, copyId, user);
			expect(await copyStatus(client, copyId)).toBe("AVAILABLE");

			await client.query(
				`UPDATE loan SET return_date = now() AT TIME ZONE 'UTC' WHERE loan_id = $1`,
				[loanId],
			);
			expect(await copyStatus(client, copyId)).toBe("AVAILABLE");
		}));

	it.each(["LOST", "MAINTENANCE"] as const)(
		"odrzuca aktywne wypożyczenie egzemplarza %s",
		(status) =>
			withRollback(async (client) => {
				const [copyId] = await insertCopies(client, 1, status);
				const user = await insertUser(client);
				if (!copyId) throw new Error("brak egzemplarza");

				const code = await pgErrorCode(client, () =>
					insertLoan(client, copyId, user),
				);
				expect(code).toBe("23514");
			}),
	);

	it("dopuszcza zakończone wypożyczenie egzemplarza LOST (historia)", () =>
		withRollback(async (client) => {
			const [copyId] = await insertCopies(client, 1, "LOST");
			const user = await insertUser(client);
			if (!copyId) throw new Error("brak egzemplarza");

			const code = await pgErrorCode(client, () =>
				insertLoan(client, copyId, user, {
					returnDate: "now",
					startOffsetDays: -5,
					dueOffsetDays: 9,
				}),
			);
			expect(code).toBeUndefined();
		}));

	it("blokuje oznaczenie wypożyczonego egzemplarza jako LOST do czasu zwrotu", () =>
		withRollback(async (client) => {
			const [copyId] = await insertCopies(client);
			const user = await insertUser(client);
			if (!copyId) throw new Error("brak egzemplarza");

			const loanId = await insertLoan(client, copyId, user);
			const setLost = () =>
				client.query(
					`UPDATE copy SET status_technical_id = 'LOST' WHERE copy_id = $1`,
					[copyId],
				);

			expect(await pgErrorCode(client, setLost)).toBe("23514");

			await client.query(
				`UPDATE loan SET return_date = now() AT TIME ZONE 'UTC' WHERE loan_id = $1`,
				[loanId],
			);
			expect(await pgErrorCode(client, setLost)).toBeUndefined();
			expect(await copyStatus(client, copyId)).toBe("LOST");
		}));
});

describe.skipIf(!DATABASE_URL)(
	"równoległe wypożyczenie i zmiana statusu",
	() => {
		/**
		 * Dwa połączenia: A wstawia aktywne wypożyczenie (blokada FOR SHARE wiersza
		 * copy w wyzwalaczu), B próbuje oznaczyć egzemplarz jako LOST. B musi
		 * poczekać na A i po zatwierdzeniu A zostać odrzucone przez wyzwalacz.
		 * Dane pomocnicze są zatwierdzane, więc test sam je sprząta.
		 */
		it("nie dopuszcza egzemplarza LOST z aktywnym wypożyczeniem", async () => {
			const setup = new pg.Client({ connectionString: DATABASE_URL });
			const a = new pg.Client({ connectionString: DATABASE_URL });
			const b = new pg.Client({ connectionString: DATABASE_URL });
			await Promise.all([setup.connect(), a.connect(), b.connect()]);
			let copyId: string | undefined;
			let userId: string | undefined;
			try {
				await setup.query("BEGIN");
				[copyId] = await insertCopies(setup);
				userId = await insertUser(setup);
				await setup.query("COMMIT");
				if (!copyId || !userId) throw new Error("brak danych testowych");

				await a.query("BEGIN");
				await insertLoan(a, copyId, userId);

				await b.query("BEGIN");
				const update = b
					.query(
						`UPDATE copy SET status_technical_id = 'LOST' WHERE copy_id = $1`,
						[copyId],
					)
					.then(
						() => undefined,
						(error: { code?: string }) => error.code,
					);
				// Daj B czas, by zablokowało się na wierszu copy.
				await new Promise((resolve) => setTimeout(resolve, 200));
				await a.query("COMMIT");

				expect(await update).toBe("23514");
				await b.query("ROLLBACK");
				expect(await copyStatus(setup, copyId)).toBe("AVAILABLE");
			} finally {
				await a.query("ROLLBACK").catch(() => undefined);
				await b.query("ROLLBACK").catch(() => undefined);
				if (copyId && userId) {
					await cleanup(setup, copyId, userId);
				}
				await Promise.all([setup.end(), a.end(), b.end()]);
			}
		});
	},
);

async function cleanup(client: pg.Client, copyId: string, userId: string) {
	const { rows } = await client.query<{
		edition_id: string;
		book_id: string;
		publisher_id: string;
		cover_type_id: string;
	}>(
		`SELECT e.id AS edition_id, e.book_id, e.publisher_id, e.cover_type_id
		 FROM copy c JOIN edition e ON e.id = c.edition_id WHERE c.copy_id = $1`,
		[copyId],
	);
	const { rows: userRows } = await client.query<{ person_id: string }>(
		`SELECT person_id FROM "user" WHERE user_id = $1`,
		[userId],
	);
	const { rows: addressRows } = await client.query<{ address_id: string }>(
		`SELECT address_id FROM user_address WHERE user_id = $1`,
		[userId],
	);
	await client.query(`DELETE FROM loan WHERE copy_id = $1`, [copyId]);
	await client.query(`DELETE FROM copy WHERE copy_id = $1`, [copyId]);
	const edition = rows[0];
	if (edition) {
		await client.query(`DELETE FROM edition WHERE id = $1`, [
			edition.edition_id,
		]);
		await client.query(`DELETE FROM book WHERE id = $1`, [edition.book_id]);
		await client.query(`DELETE FROM publisher WHERE id = $1`, [
			edition.publisher_id,
		]);
		await client.query(`DELETE FROM cover WHERE id = $1`, [
			edition.cover_type_id,
		]);
	}
	await client.query(`DELETE FROM "user" WHERE user_id = $1`, [userId]);
	for (const { address_id } of addressRows) {
		await client.query(`DELETE FROM address WHERE id = $1`, [address_id]);
	}
	const person = userRows[0];
	if (person) {
		await client.query(`DELETE FROM person WHERE id = $1`, [person.person_id]);
	}
}
