import { randomUUID } from "node:crypto";

import pg from "pg";

export const DATABASE_URL = process.env.DATABASE_URL;

/**
 * Testy bazy działają tylko, gdy ustawiono DATABASE_URL.
 * Każdy test wykonuje się w transakcji, która jest zawsze wycofywana.
 */
export async function withRollback(
	fn: (client: pg.Client) => Promise<void>,
): Promise<void> {
	const client = new pg.Client({ connectionString: DATABASE_URL });
	await client.connect();
	try {
		await client.query("BEGIN");
		await fn(client);
	} finally {
		await client.query("ROLLBACK").catch(() => undefined);
		await client.end();
	}
}

/** Losowy, poprawny formatowo PESEL (11 cyfr), unikalny w obrębie testów. */
export function randomPesel(): string {
	const digits = Array.from({ length: 10 }, () =>
		Math.floor(Math.random() * 10),
	).join("");
	return `7${digits}`;
}

/** Zapewnia wpis słownika krajów (seed może nie być uruchomiony). */
export async function ensureCountry(
	client: pg.Client,
	code = "PL",
	name = "Polska",
): Promise<string> {
	await client.query(
		`INSERT INTO country (id, full_country_name) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
		[code, name],
	);
	return code;
}

export type AddressValues = {
	street?: string;
	buildingNumber?: string;
	apartmentNumber?: string | null;
	postalCode?: string;
	city?: string;
	countryCode?: string;
};

/** Wstawia osobę (imię i nazwisko użytkownika, autora lub tłumacza); zwraca jej ID. */
export async function insertPerson(
	client: pg.Client,
	firstName = "Test",
	lastName = "Testowy",
): Promise<string> {
	const id = randomUUID();
	await client.query(
		`INSERT INTO person (id, first_name, last_name) VALUES ($1, $2, $3)`,
		[id, firstName, lastName],
	);
	return id;
}

/** Wstawia adres (domyślnie polski, poprawny); zwraca jego ID. */
export async function insertAddress(
	client: pg.Client,
	values: AddressValues = {},
): Promise<string> {
	const id = randomUUID();
	const countryCode = values.countryCode ?? "PL";
	await ensureCountry(client, countryCode, `Kraj ${countryCode}`);
	await client.query(
		`INSERT INTO address (id, street, building_number, apartment_number, postal_code, city, country_id)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		[
			id,
			values.street ?? "ul. Testowa",
			values.buildingNumber ?? "1",
			values.apartmentNumber ?? null,
			values.postalCode ?? "00-001",
			values.city ?? "Warszawa",
			countryCode,
		],
	);
	return id;
}

/**
 * Wstawia użytkownika z adresem zamieszkania (MAIN): podanym `addressId`
 * (np. współdzielonym) albo nowym poprawnym adresem.
 */
export async function insertUser(
	client: pg.Client,
	overrides: { pesel?: string | null; addressId?: string } = {},
): Promise<string> {
	const id = randomUUID();
	const pesel = "pesel" in overrides ? overrides.pesel : randomPesel();
	const addressId = overrides.addressId ?? (await insertAddress(client));
	const personId = await insertPerson(client);
	await client.query(
		`INSERT INTO "user" (user_id, name, email, person_id, pesel)
		 VALUES ($1, 'Test Testowy', $2, $3, $4)`,
		[id, `${id}@test.local`, personId, pesel],
	);
	await linkUserAddress(client, id, addressId, "MAIN");
	return id;
}

export type AddressType = "MAIN" | "CORRESPONDENCE";

/** Powiązanie użytkownika z adresem (user_address). */
export async function linkUserAddress(
	client: pg.Client,
	userId: string,
	addressId: string,
	type: AddressType,
): Promise<void> {
	await client.query(
		`INSERT INTO user_address (user_id, address_id, address_type) VALUES ($1, $2, $3)`,
		[userId, addressId, type],
	);
}

/** Wstawia wydawnictwo bez adresów; zwraca jego ID. */
export async function insertPublisher(client: pg.Client): Promise<string> {
	const id = randomUUID();
	await client.query(
		`INSERT INTO publisher (id, publisher_name) VALUES ($1, $2)`,
		[id, `Wydawnictwo ${id}`],
	);
	return id;
}

/** Powiązanie wydawnictwa z adresem (publisher_address). */
export async function linkPublisherAddress(
	client: pg.Client,
	publisherId: string,
	addressId: string,
	type: AddressType,
): Promise<void> {
	await client.query(
		`INSERT INTO publisher_address (publisher_id, address_id, address_type) VALUES ($1, $2, $3)`,
		[publisherId, addressId, type],
	);
}

/**
 * Zwraca ID wiersza phone dla numeru (w postaci znormalizowanej), tworząc go,
 * gdy jeszcze nie istnieje (numer jest unikalny).
 */
export async function insertPhone(
	client: pg.Client,
	number: string,
): Promise<string> {
	const { rows } = await client.query<{ id: string }>(
		`INSERT INTO phone (id, number) VALUES ($1, $2)
		 ON CONFLICT (number) DO UPDATE SET number = EXCLUDED.number
		 RETURNING id`,
		[randomUUID(), number],
	);
	const id = rows[0]?.id;
	if (!id) throw new Error("Nie utworzono telefonu");
	return id;
}

/** Powiązanie użytkownika z telefonem (user_phone). */
export async function linkUserPhone(
	client: pg.Client,
	userId: string,
	phoneId: string,
): Promise<void> {
	await client.query(
		`INSERT INTO user_phone (user_id, phone_id) VALUES ($1, $2)`,
		[userId, phoneId],
	);
}

/** Dodaje użytkownikowi numer telefonu; zwraca ID wiersza phone. */
export async function addUserPhone(
	client: pg.Client,
	userId: string,
	number: string,
): Promise<string> {
	const phoneId = await insertPhone(client, number);
	await linkUserPhone(client, userId, phoneId);
	return phoneId;
}

/** Zapewnia wpis słownika języków (seed może nie być uruchomiony). */
export async function ensureLanguage(
	client: pg.Client,
	code = "pol",
	name = "polski",
): Promise<string> {
	await client.query(
		`INSERT INTO language (code, language_name) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
		[code, name],
	);
	return code;
}

/** Tworzy typ okładki o unikalnej nazwie; zwraca jego ID. */
export async function insertCoverType(client: pg.Client): Promise<string> {
	const id = randomUUID();
	await client.query(`INSERT INTO cover (id, cover_type) VALUES ($1, $2)`, [
		id,
		`Okładka ${id}`,
	]);
	return id;
}

/** 978 + 10 losowych cyfr — format ISBN-13 wymagany przez CHECK (bez cyfry kontrolnej). */
export function randomIsbn(): string {
	const digits = Array.from({ length: 10 }, () =>
		Math.floor(Math.random() * 10),
	).join("");
	return `978${digits}`;
}

/** Tworzy utwór (book); zwraca jego ID. */
export async function insertBook(
	client: pg.Client,
	title = "Pozycja testowa",
): Promise<string> {
	const id = randomUUID();
	await ensureLanguage(client);
	await client.query(
		`INSERT INTO book (id, title, original_language_code) VALUES ($1, $2, 'pol')`,
		[id, title],
	);
	return id;
}

/** Tworzy wydawnictwo i wydanie utworu (nowego, gdy nie podano); zwraca ID wydania. */
export async function insertEdition(
	client: pg.Client,
	bookId?: string,
): Promise<string> {
	const id = randomUUID();
	const book = bookId ?? (await insertBook(client));
	await ensureLanguage(client);
	const coverTypeId = await insertCoverType(client);
	const publisherId = await insertPublisher(client);
	await client.query(
		`INSERT INTO edition (id, book_id, isbn, page_count, publication_year, language_code, cover_type_id, publisher_id)
		 VALUES ($1, $2, $3, 100, 2020, 'pol', $4, $5)`,
		[id, book, randomIsbn(), coverTypeId, publisherId],
	);
	return id;
}

export type TechStatus = "AVAILABLE" | "LOST" | "MAINTENANCE";

/** Dodaje egzemplarze do wydania; zwraca ich ID. */
export async function insertCopiesOfEdition(
	client: pg.Client,
	editionId: string,
	count = 1,
	status: TechStatus = "AVAILABLE",
): Promise<string[]> {
	const ids: string[] = [];
	for (let i = 0; i < count; i++) {
		const id = randomUUID();
		await client.query(
			`INSERT INTO copy (copy_id, edition_id, inventory_number, status_technical_id)
			 VALUES ($1, $2, $3, $4)`,
			[id, editionId, `INV-${id}`, status],
		);
		ids.push(id);
	}
	return ids;
}

/** Tworzy wydawnictwo, utwór, wydanie i egzemplarze; zwraca ID egzemplarzy. */
export async function insertCopies(
	client: pg.Client,
	count = 1,
	status: TechStatus = "AVAILABLE",
): Promise<string[]> {
	const editionId = await insertEdition(client);
	return insertCopiesOfEdition(client, editionId, count, status);
}

/** Utwór, do którego należy egzemplarz. */
export async function bookOfCopy(
	client: pg.Client,
	copyId: string,
): Promise<string> {
	const { rows } = await client.query<{ book_id: string }>(
		`SELECT e.book_id FROM copy c JOIN edition e ON e.id = c.edition_id
		 WHERE c.copy_id = $1`,
		[copyId],
	);
	const bookId = rows[0]?.book_id;
	if (!bookId) throw new Error("Brak egzemplarza");
	return bookId;
}

/** Oczekująca rezerwacja utworu (status nadaje wyzwalacz); zwraca jej ID. */
export async function insertReservation(
	client: pg.Client,
	bookId: string,
	userId: string,
	options: { createdOffsetDays?: number } = {},
): Promise<string> {
	const id = randomUUID();
	await client.query(
		`INSERT INTO reservation (reservation_id, book_id, user_id, created_at)
		 VALUES ($1, $2, $3, (now() AT TIME ZONE 'UTC') + make_interval(days => $4::int))`,
		[id, bookId, userId, options.createdOffsetDays ?? 0],
	);
	return id;
}

type LoanOptions = {
	returnDate?: "now" | null;
	startOffsetDays?: number;
	dueOffsetDays?: number;
	reservationId?: string | null;
};

export async function insertLoan(
	client: pg.Client,
	copyId: string,
	userId: string,
	options: LoanOptions = {},
): Promise<string> {
	const id = randomUUID();
	const {
		returnDate = null,
		startOffsetDays = 0,
		dueOffsetDays = 14,
		reservationId = null,
	} = options;
	await client.query(
		`INSERT INTO loan (loan_id, copy_id, user_id, reservation_id, start_date, due_date, return_date)
		 VALUES ($1, $2, $3, $4,
		   (now() AT TIME ZONE 'UTC') + make_interval(days => $5::int),
		   (now() AT TIME ZONE 'UTC') + make_interval(days => $6::int),
		   CASE WHEN $7::text = 'now' THEN (now() AT TIME ZONE 'UTC') ELSE NULL END)`,
		[
			id,
			copyId,
			userId,
			reservationId,
			startOffsetDays,
			dueOffsetDays,
			returnDate,
		],
	);
	return id;
}

export async function copyStatus(
	client: pg.Client,
	copyId: string,
): Promise<string> {
	const { rows } = await client.query<{ status: string }>(
		`SELECT status_technical_id AS status FROM copy WHERE copy_id = $1`,
		[copyId],
	);
	return rows[0]?.status ?? "";
}

/**
 * Wykonuje zapytanie, które powinno się nie powieść; zwraca kod błędu Postgresa.
 * Używa SAVEPOINT, żeby transakcja testu pozostała użyteczna.
 */
export async function pgErrorCode(
	client: pg.Client,
	run: () => Promise<unknown>,
): Promise<string | undefined> {
	await client.query("SAVEPOINT expect_error");
	try {
		await run();
		await client.query("RELEASE SAVEPOINT expect_error");
		return undefined;
	} catch (error) {
		await client.query("ROLLBACK TO SAVEPOINT expect_error");
		return (error as { code?: string }).code;
	}
}
