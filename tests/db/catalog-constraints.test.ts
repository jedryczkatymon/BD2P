import { randomUUID } from "node:crypto";

import type pg from "pg";
import { describe, expect, it } from "vitest";

import {
	DATABASE_URL,
	ensureLanguage,
	insertCoverType,
	insertPerson,
	pgErrorCode,
	randomIsbn,
	withRollback,
} from "./helpers";

async function insertAuthor(
	client: pg.Client,
	values: { countryCode?: string | null; birthYear?: number | null } = {},
) {
	await client.query(
		`INSERT INTO author (id, person_id, country_id, birth_year)
		 VALUES ($1, $2, $3, $4)`,
		[
			randomUUID(),
			await insertPerson(client, "Jan"),
			values.countryCode ?? null,
			values.birthYear ?? null,
		],
	);
}

async function insertPublisher(
	client: pg.Client,
	values: { email?: string | null; website?: string | null } = {},
) {
	const id = randomUUID();
	await client.query(
		`INSERT INTO publisher (id, publisher_name, email, website)
		 VALUES ($1, $2, $3, $4)`,
		[id, `Wydawnictwo ${id}`, values.email ?? null, values.website ?? null],
	);
}

async function insertWork(
	client: pg.Client,
	values: { originalYear?: string | null } = {},
): Promise<string> {
	const id = randomUUID();
	await ensureLanguage(client);
	await client.query(
		`INSERT INTO book (id, title, original_publish_date, original_language_code)
		 VALUES ($1, 'Pozycja', $2, 'pol')`,
		[id, values.originalYear ?? null],
	);
	return id;
}

async function insertEdition(
	client: pg.Client,
	values: { isbn?: string; coverTypeId?: string } = {},
) {
	const workId = await insertWork(client);
	const publisherId = randomUUID();
	await client.query(
		`INSERT INTO publisher (id, publisher_name) VALUES ($1, $2)`,
		[publisherId, `Wydawnictwo ${publisherId}`],
	);
	const coverTypeId = values.coverTypeId ?? (await insertCoverType(client));
	await client.query(
		`INSERT INTO edition (id, book_id, isbn, page_count, publication_year, language_code, cover_type_id, publisher_id)
		 VALUES ($1, $2, $3, 100, 2020, 'pol', $4, $5)`,
		[
			randomUUID(),
			workId,
			values.isbn ?? randomIsbn(),
			coverTypeId,
			publisherId,
		],
	);
}

describe.skipIf(!DATABASE_URL)("Słowniki krajów i języków", () => {
	// 23514 — CHECK formatu, 22001 — wartość dłuższa niż VARCHAR(n).
	it.each([
		["pl", "23514"],
		["P1", "23514"],
		["POL", "22001"],
	])("odrzuca niepoprawny kod kraju: %s (%s)", (code, expected) =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				client.query(
					`INSERT INTO country (id, full_country_name) VALUES ($1, $2)`,
					[code, `Kraj ${code}`],
				),
			);
			expect(error).toBe(expected);
		}),
	);

	it("przyjmuje trzyliterowy kod języka (ISO 639-2)", () =>
		withRollback(async (client) => {
			await ensureLanguage(client, "cat", "kataloński");
		}));

	it.each([
		["pl", "23514"],
		["POL", "23514"],
		["p1l", "23514"],
		["pols", "22001"],
	])("odrzuca niepoprawny kod języka: %s (%s)", (code, expected) =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				client.query(
					`INSERT INTO language (code, language_name) VALUES ($1, $2)`,
					[code, `Język ${code}`],
				),
			);
			expect(error).toBe(expected);
		}),
	);

	it("odrzuca pozycję z nieznanym językiem oryginału (FK)", () =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				client.query(
					`INSERT INTO book (id, title, original_language_code)
					 VALUES ($1, 'Pozycja', 'zzz')`,
					[randomUUID()],
				),
			);
			expect(error).toBe("23503");
		}));

	it("blokuje usunięcie używanego języka (RESTRICT)", () =>
		withRollback(async (client) => {
			await ensureLanguage(client);
			await client.query(
				`INSERT INTO book (id, title, original_language_code)
				 VALUES ($1, 'Pozycja', 'pol')`,
				[randomUUID()],
			);
			const error = await pgErrorCode(client, () =>
				client.query(`DELETE FROM language WHERE code = 'pol'`),
			);
			expect(error).toBe("23503");
		}));

	it("odrzuca autora z nieznanym krajem (FK)", () =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				insertAuthor(client, { countryCode: "ZZ" }),
			);
			expect(error).toBe("23503");
		}));
});

describe.skipIf(!DATABASE_URL)("Atrybuty autorów i wydawnictw", () => {
	it("przyjmuje autora bez kraju i roku urodzenia", () =>
		withRollback(async (client) => {
			await expect(insertAuthor(client)).resolves.toBeUndefined();
		}));

	it.each([-3001, 2101])(
		"odrzuca rok urodzenia spoza zakresu: %i (CHECK)",
		(birthYear) =>
			withRollback(async (client) => {
				const error = await pgErrorCode(client, () =>
					insertAuthor(client, { birthYear }),
				);
				expect(error).toBe("23514");
			}),
	);

	it("przyjmuje poprawny e-mail i adres www wydawnictwa", () =>
		withRollback(async (client) => {
			await expect(
				insertPublisher(client, {
					email: "kontakt@wydawnictwo.example",
					website: "https://www.wydawnictwo.example",
				}),
			).resolves.toBeUndefined();
		}));

	it.each(["brak-malpy", "a@b", "a b@c.pl"])(
		"odrzuca niepoprawny e-mail: %s (CHECK)",
		(email) =>
			withRollback(async (client) => {
				const error = await pgErrorCode(client, () =>
					insertPublisher(client, { email }),
				);
				expect(error).toBe("23514");
			}),
	);

	it.each(["www.wydawnictwo.pl", "ftp://wydawnictwo.pl"])(
		"odrzuca adres www bez http(s): %s (CHECK)",
		(website) =>
			withRollback(async (client) => {
				const error = await pgErrorCode(client, () =>
					insertPublisher(client, { website }),
				);
				expect(error).toBe("23514");
			}),
	);
});

describe.skipIf(!DATABASE_URL)("Pozycje i wydania", () => {
	it.each(["1834", "ok. 1850", "XIX w.", null])(
		"przyjmuje rok powstania: %s",
		(originalYear) =>
			withRollback(async (client) => {
				await insertWork(client, { originalYear });
			}),
	);

	it.each([
		["", "23514"],
		["   ", "23514"],
		["x".repeat(31), "22001"],
	])(
		"odrzuca pusty lub za długi rok powstania: %j (%s)",
		(originalYear, expected) =>
			withRollback(async (client) => {
				const error = await pgErrorCode(client, () =>
					insertWork(client, { originalYear }),
				);
				expect(error).toBe(expected);
			}),
	);

	it.each(["9780306406157", "9791034302109"])(
		"przyjmuje ISBN-13 z prefiksem 978 lub 979: %s",
		(isbn) =>
			withRollback(async (client) => {
				await insertEdition(client, { isbn });
			}),
	);

	it.each([
		["978030640615", "23514"],
		["978030640615X", "23514"],
		["5901234123457", "23514"],
		["97803064061570", "22001"],
		["978-0306406157", "22001"],
	])("odrzuca niepoprawny ISBN-13: %s (%s)", (isbn, expected) =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				insertEdition(client, { isbn }),
			);
			expect(error).toBe(expected);
		}),
	);

	it("odrzuca wydanie z nieznanym typem okładki (FK)", () =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				insertEdition(client, { coverTypeId: randomUUID() }),
			);
			expect(error).toBe("23503");
		}));

	it("blokuje usunięcie używanego typu okładki (RESTRICT)", () =>
		withRollback(async (client) => {
			const coverTypeId = await insertCoverType(client);
			await insertEdition(client, { coverTypeId });
			const error = await pgErrorCode(client, () =>
				client.query(`DELETE FROM cover WHERE id = $1`, [coverTypeId]),
			);
			expect(error).toBe("23503");
		}));
});

describe.skipIf(!DATABASE_URL)("Powiązania autorów i gatunków", () => {
	async function insertGenre(client: pg.Client): Promise<string> {
		const id = randomUUID();
		await client.query(`INSERT INTO genre (id, genre_name) VALUES ($1, $2)`, [
			id,
			`Gatunek ${id}`,
		]);
		return id;
	}

	async function insertAuthorId(client: pg.Client): Promise<string> {
		const id = randomUUID();
		await client.query(`INSERT INTO author (id, person_id) VALUES ($1, $2)`, [
			id,
			await insertPerson(client, "Jan"),
		]);
		return id;
	}

	it("blokuje usunięcie gatunku przypisanego do pozycji (RESTRICT)", () =>
		withRollback(async (client) => {
			const genreId = await insertGenre(client);
			const workId = await insertWork(client);
			await client.query(
				`INSERT INTO book_genre (book_id, genre_id) VALUES ($1, $2)`,
				[workId, genreId],
			);
			const error = await pgErrorCode(client, () =>
				client.query(`DELETE FROM genre WHERE id = $1`, [genreId]),
			);
			expect(error).toBe("23503");
		}));

	it("usuwa powiązania gatunku z autorami razem z gatunkiem (CASCADE)", () =>
		withRollback(async (client) => {
			const genreId = await insertGenre(client);
			const authorId = await insertAuthorId(client);
			await client.query(
				`INSERT INTO author_genre (author_id, genre_id) VALUES ($1, $2)`,
				[authorId, genreId],
			);
			await client.query(`DELETE FROM genre WHERE id = $1`, [genreId]);
			const { rowCount } = await client.query(
				`SELECT 1 FROM author_genre WHERE author_id = $1`,
				[authorId],
			);
			expect(rowCount).toBe(0);
		}));

	it("blokuje usunięcie autora przypisanego do pozycji (RESTRICT)", () =>
		withRollback(async (client) => {
			const authorId = await insertAuthorId(client);
			const workId = await insertWork(client);
			await client.query(
				`INSERT INTO book_author (id, book_id, author_id, author_order)
				 VALUES ($1, $2, $3, 1)`,
				[randomUUID(), workId, authorId],
			);
			const error = await pgErrorCode(client, () =>
				client.query(`DELETE FROM author WHERE id = $1`, [authorId]),
			);
			expect(error).toBe("23503");
		}));
});
