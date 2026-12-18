import { randomUUID } from "node:crypto";

import { TRPCError } from "@trpc/server";
import pg from "pg";
import { expect } from "vitest";

import { createCaller } from "~/server/api/root";
import { db } from "~/server/db";

/**
 * Testy API wywołują procedury tRPC, które same zatwierdzają transakcje,
 * więc zapisują dane na stałe. Uruchamiamy je wyłącznie na bazie lokalnej
 * (kontener z ./start-database.sh), nigdy na bazie zdalnej/produkcyjnej.
 */
export const LOCAL_DB = (() => {
	const url = process.env.DATABASE_URL;
	if (!url) return false;
	try {
		const host = new URL(url).hostname;
		return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
	} catch {
		return false;
	}
})();

export type Role = "LIBRARIAN" | "MEMBER";
export type SessionUser = { id: string; roleId: Role };
type Ctx = Parameters<typeof createCaller>[0];

/** Caller tRPC z sesją wskazanego użytkownika (null = niezalogowany). */
export function callerFor(user: SessionUser | null) {
	const session = user
		? {
				user: { ...user, email: "", name: "" },
				session: { id: randomUUID(), userId: user.id },
			}
		: null;
	return createCaller({
		db,
		session,
		headers: new Headers(),
	} as unknown as Ctx);
}

/** Oczekuje odrzucenia procedury błędem TRPCError o danym kodzie (i treści). */
export async function expectTrpcError(
	promise: Promise<unknown>,
	code: TRPCError["code"],
	message?: string | RegExp,
) {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error, "procedura powinna zakończyć się błędem").toBeInstanceOf(
		TRPCError,
	);
	expect((error as TRPCError).code).toBe(code);
	if (message) expect((error as TRPCError).message).toMatch(message);
}

let pool: pg.Pool | undefined;

/** Zapytanie SQL do weryfikacji stanu bazy po wywołaniu procedury. */
export async function sql<T extends pg.QueryResultRow = pg.QueryResultRow>(
	text: string,
	params: unknown[] = [],
): Promise<T[]> {
	pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
	const { rows } = await pool.query<T>(text, params);
	return rows;
}

/** Konto z danych testowych (seed) — tylko do odczytu i jako sesja. */
export async function seedUser(email: string): Promise<SessionUser> {
	const [row] = await sql<{ user_id: string; role_id: Role }>(
		`SELECT user_id, role_id FROM "user" WHERE email = $1`,
		[email],
	);
	if (!row) {
		throw new Error(`Brak konta ${email} — uruchom pnpm db:seed`);
	}
	return { id: row.user_id, roleId: row.role_id };
}

/** Unikalny znacznik danych jednego pliku testów (małe litery, bez spacji). */
export function newTag() {
	return `zt${randomUUID().replaceAll("-", "").slice(0, 10)}`;
}

/** Poprawny ISBN-13 (978…) z losowym numerem. */
export function randomIsbn(): string {
	const body = `978${Array.from({ length: 9 }, () =>
		Math.floor(Math.random() * 10),
	).join("")}`;
	const sum = [...body].reduce(
		(acc, digit, i) => acc + Number(digit) * (i % 2 === 0 ? 1 : 3),
		0,
	);
	return `${body}${(10 - (sum % 10)) % 10}`;
}

export function randomPesel(): string {
	return `8${Array.from({ length: 10 }, () => Math.floor(Math.random() * 10)).join("")}`;
}

export function randomPhone(): string {
	return `+48${Array.from({ length: 9 }, () => Math.floor(Math.random() * 10)).join("")}`;
}

export const MAIN_ADDRESS = {
	addressType: "MAIN" as const,
	street: "Testowa",
	buildingNumber: "1",
	apartmentNumber: null,
	postalCode: "50370",
	city: "Wrocław",
};

/** Dane nowego czytelnika dla librarian.createMember. */
export function memberInput(tag: string, suffix: string) {
	return {
		firstName: "Jan",
		middleName: null as string | null,
		lastName: `${tag}${suffix}`,
		email: `${tag}${suffix}@example.test`,
		phones: [randomPhone()],
		pesel: randomPesel(),
		addresses: [MAIN_ADDRESS],
		password: "haslo-testowe-1",
	};
}

/**
 * Usuwa wszystkie dane oznaczone znacznikiem (tytuły, nazwy, nazwiska, e-maile).
 * Wypożyczenie realizujące rezerwację blokuje wyzwalacz
 * loan_reservation_link_immutable, dlatego samo usunięcie wypożyczeń
 * wykonuje się z wyłączonymi wyzwalaczami (session_replication_role = replica,
 * tylko w tej transakcji; wymaga superużytkownika — baza lokalna).
 */
export async function purgeTagged(tag: string) {
	const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
	await client.connect();
	const like = `${tag}%`;
	try {
		await client.query("BEGIN");
		const users = `SELECT user_id FROM "user" WHERE email LIKE $1`;
		const books = `SELECT id FROM book WHERE title LIKE $1`;
		await client.query("SET LOCAL session_replication_role = replica");
		await client.query(
			`DELETE FROM loan WHERE user_id IN (${users})
			   OR copy_id IN (SELECT c.copy_id FROM copy c JOIN edition e ON e.id = c.edition_id WHERE e.book_id IN (${books}))`,
			[like],
		);
		await client.query("SET LOCAL session_replication_role = origin");
		await client.query(
			`DELETE FROM reservation WHERE user_id IN (${users}) OR book_id IN (${books})`,
			[like],
		);
		await client.query(
			`DELETE FROM copy WHERE inventory_number LIKE $1
			   OR edition_id IN (SELECT id FROM edition WHERE book_id IN (${books}))`,
			[like],
		);
		await client.query(`DELETE FROM edition WHERE book_id IN (${books})`, [
			like,
		]);
		await client.query(`DELETE FROM book WHERE title LIKE $1`, [like]);
		const addresses = await client.query<{ id: string }>(
			`SELECT ua.address_id AS id FROM user_address ua WHERE ua.user_id IN (${users})
			 UNION SELECT pa.address_id FROM publisher_address pa JOIN publisher p ON p.id = pa.publisher_id WHERE p.publisher_name LIKE $1`,
			[like],
		);
		const phones = await client.query<{ id: string }>(
			`SELECT phone_id AS id FROM user_phone WHERE user_id IN (${users})`,
			[like],
		);
		await client.query(`DELETE FROM "user" WHERE email LIKE $1`, [like]);
		await client.query(
			`DELETE FROM publisher_address WHERE publisher_id IN (SELECT id FROM publisher WHERE publisher_name LIKE $1)`,
			[like],
		);
		await client.query(`DELETE FROM publisher WHERE publisher_name LIKE $1`, [
			like,
		]);
		await client.query(
			`DELETE FROM address a WHERE a.id = ANY($1)
			   AND NOT EXISTS (SELECT 1 FROM user_address u WHERE u.address_id = a.id)
			   AND NOT EXISTS (SELECT 1 FROM publisher_address p WHERE p.address_id = a.id)`,
			[addresses.rows.map((r) => r.id)],
		);
		await client.query(
			`DELETE FROM phone ph WHERE ph.id = ANY($1)
			   AND NOT EXISTS (SELECT 1 FROM user_phone u WHERE u.phone_id = ph.id)`,
			[phones.rows.map((r) => r.id)],
		);
		const persons = `SELECT id FROM person WHERE last_name LIKE $1 OR first_name LIKE $1`;
		await client.query(
			`DELETE FROM author_genre WHERE author_id IN (SELECT id FROM author WHERE person_id IN (${persons}))`,
			[like],
		);
		await client.query(`DELETE FROM author WHERE person_id IN (${persons})`, [
			like,
		]);
		await client.query(
			`DELETE FROM person WHERE (last_name LIKE $1 OR first_name LIKE $1)
			   AND NOT EXISTS (SELECT 1 FROM "user" u WHERE u.person_id = person.id)
			   AND NOT EXISTS (SELECT 1 FROM edition e WHERE e.translator_id = person.id)`,
			[like],
		);
		await client.query(
			`DELETE FROM book_genre WHERE genre_id IN (SELECT id FROM genre WHERE genre_name LIKE $1)`,
			[like],
		);
		await client.query(`DELETE FROM genre WHERE genre_name LIKE $1`, [like]);
		await client.query(`DELETE FROM cover WHERE cover_type LIKE $1`, [like]);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK").catch(() => undefined);
		throw error;
	} finally {
		await client.end();
	}
}

export async function closeConnections() {
	await pool?.end();
	pool = undefined;
	await db.$disconnect();
}

/**
 * Procedury pokryte testami w tests/api (pełne ścieżki). Test w access.test.ts
 * porównuje tę listę z routerem — nowa procedura bez testu kończy się błędem.
 */
export const COVERED_PROCEDURES = [
	// catalog.test.ts
	"book.filterOptions",
	"book.list",
	"book.byId",
	"librarian.listBooks",
	"librarian.getBook",
	"librarian.getEditionWithCopies",
	"librarian.createBook",
	"librarian.updateBook",
	"librarian.deleteBook",
	"librarian.createEdition",
	"librarian.updateEdition",
	"librarian.deleteEdition",
	"librarian.addCopy",
	"librarian.updateCopyStatus",
	"librarian.deleteCopy",
	"librarian.listGenres",
	"librarian.createGenre",
	"librarian.renameGenre",
	"librarian.deleteGenre",
	"librarian.listCovers",
	"librarian.createCover",
	"librarian.renameCover",
	"librarian.deleteCover",
	"librarian.listAuthors",
	"librarian.createAuthor",
	"librarian.updateAuthor",
	"librarian.deleteAuthor",
	"librarian.listPublishers",
	"librarian.createPublisher",
	"librarian.updatePublisher",
	"librarian.deletePublisher",
	// circulation.test.ts
	"book.myReservation",
	"book.reserve",
	"book.cancelReservation",
	"librarian.listActiveLoans",
	"librarian.listActiveReservations",
	"librarian.listLoanHistory",
	"librarian.listReservationHistory",
	"librarian.returnLoan",
	"librarian.cancelReservation",
	"librarian.fulfillReservation",
	"librarian.createLoan",
	// users.test.ts
	"user.me",
	"user.updateProfile",
	"librarian.listUsers",
	"librarian.setUserActive",
	"librarian.createMember",
	"librarian.findMemberByEmail",
] as const;
