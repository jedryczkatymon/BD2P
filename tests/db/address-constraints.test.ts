import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
	type AddressValues,
	addUserPhone,
	DATABASE_URL,
	insertAddress,
	insertPhone,
	insertPublisher,
	insertUser,
	linkPublisherAddress,
	linkUserAddress,
	linkUserPhone,
	pgErrorCode,
	withRollback,
} from "./helpers";

describe.skipIf(!DATABASE_URL)("Adres", () => {
	it("przyjmuje polski adres z numerem lokalu i bez niego", () =>
		withRollback(async (client) => {
			await insertAddress(client, { apartmentNumber: "12" });
			await insertAddress(client, { apartmentNumber: null });
		}));

	it.each(["00950", "0-0950", "ab-cde"])(
		"odrzuca polski kod pocztowy w złym formacie: %s (CHECK)",
		(postalCode) =>
			withRollback(async (client) => {
				const error = await pgErrorCode(client, () =>
					insertAddress(client, { postalCode }),
				);
				expect(error).toBe("23514");
			}),
	);

	it("przyjmuje zagraniczny format kodu dla adresu spoza Polski", () =>
		withRollback(async (client) => {
			await insertAddress(client, {
				countryCode: "GB",
				street: "High Street",
				buildingNumber: "80",
				postalCode: "WC2R 0RL",
				city: "Londyn",
			});
		}));

	it.each<AddressValues>([
		{ street: " " },
		{ buildingNumber: "" },
		{ apartmentNumber: "" },
		{ postalCode: "", countryCode: "GB" },
		{ city: "" },
	])("odrzuca pustą część adresu: %o (CHECK)", (values) =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				insertAddress(client, values),
			);
			expect(error).toBe("23514");
		}),
	);

	it("odrzuca adres z nieznanym krajem (FK)", () =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				client.query(
					`INSERT INTO "Address" (id, street, "buildingNumber", "postalCode", city, "countryCode")
					 VALUES ($1, 'ul. Testowa', '1', '00-001', 'Warszawa', 'ZZ')`,
					[randomUUID()],
				),
			);
			expect(error).toBe("23503");
		}));
});

describe.skipIf(!DATABASE_URL)("Adresy użytkownika i wydawnictwa (M:N)", () => {
	const count = async (
		client: Parameters<Parameters<typeof withRollback>[0]>[0],
		sql: string,
		params: unknown[],
	) => Number((await client.query(sql, params)).rows[0]?.count);

	it("pozwala domownikom współdzielić jeden wiersz adresu", () =>
		withRollback(async (client) => {
			const addressId = await insertAddress(client);
			await insertUser(client, { addressId });
			await insertUser(client, { addressId });
			expect(
				await count(
					client,
					`SELECT count(*) FROM "UserAddress" WHERE "addressId" = $1`,
					[addressId],
				),
			).toBe(2);
		}));

	it("dopuszcza adres zamieszkania i korespondencyjny jednego użytkownika", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			await linkUserAddress(
				client,
				userId,
				await insertAddress(client),
				"CORRESPONDENCE",
			);
		}));

	it("odrzuca drugi adres zamieszkania (MAIN) użytkownika (częściowy UNIQUE)", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			const second = await insertAddress(client);
			const error = await pgErrorCode(client, () =>
				linkUserAddress(client, userId, second, "MAIN"),
			);
			expect(error).toBe("23505");
		}));

	it("odrzuca nieznany typ adresu (enum)", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			const addressId = await insertAddress(client);
			const error = await pgErrorCode(client, () =>
				client.query(
					`INSERT INTO "UserAddress" ("userId", "addressId", type) VALUES ($1, $2, 'OTHER')`,
					[userId, addressId],
				),
			);
			expect(error).toBe("22P02");
		}));

	it("usunięcie użytkownika usuwa jego powiązania z adresami (CASCADE), adres zostaje", () =>
		withRollback(async (client) => {
			const addressId = await insertAddress(client);
			const userId = await insertUser(client, { addressId });
			await client.query(`DELETE FROM "user" WHERE id = $1`, [userId]);
			expect(
				await count(
					client,
					`SELECT count(*) FROM "UserAddress" WHERE "userId" = $1`,
					[userId],
				),
			).toBe(0);
			expect(
				await count(client, `SELECT count(*) FROM "Address" WHERE id = $1`, [
					addressId,
				]),
			).toBe(1);
		}));

	it("blokuje usunięcie adresu używanego przez użytkownika (RESTRICT)", () =>
		withRollback(async (client) => {
			const addressId = await insertAddress(client);
			await insertUser(client, { addressId });
			const error = await pgErrorCode(client, () =>
				client.query(`DELETE FROM "Address" WHERE id = $1`, [addressId]),
			);
			expect(error).toBe("23503");
		}));

	it("dopuszcza wydawnictwo bez adresów oraz z siedzibą i adresem korespondencyjnym", () =>
		withRollback(async (client) => {
			await insertPublisher(client);
			const publisherId = await insertPublisher(client);
			await linkPublisherAddress(
				client,
				publisherId,
				await insertAddress(client, {
					countryCode: "GB",
					postalCode: "WC2R 0RL",
					city: "Londyn",
				}),
				"MAIN",
			);
			await linkPublisherAddress(
				client,
				publisherId,
				await insertAddress(client),
				"CORRESPONDENCE",
			);
		}));

	it("odrzuca drugą siedzibę (MAIN) wydawnictwa (częściowy UNIQUE)", () =>
		withRollback(async (client) => {
			const publisherId = await insertPublisher(client);
			await linkPublisherAddress(
				client,
				publisherId,
				await insertAddress(client),
				"MAIN",
			);
			const second = await insertAddress(client);
			const error = await pgErrorCode(client, () =>
				linkPublisherAddress(client, publisherId, second, "MAIN"),
			);
			expect(error).toBe("23505");
		}));
});

// Numery spoza puli seeda (+48…), bo numer jest unikalny w całej tabeli.
describe.skipIf(!DATABASE_URL)("Telefony użytkownika (M:N)", () => {
	it("pozwala na kilka numerów jednego użytkownika", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			await addUserPhone(client, userId, "+99501100200");
			await addUserPhone(client, userId, "99226000001");
		}));

	it("jeden wiersz numeru łączy dwóch użytkowników (telefon domowy)", () =>
		withRollback(async (client) => {
			const first = await insertUser(client);
			const second = await insertUser(client);
			const phoneId = await addUserPhone(client, first, "+99226000001");
			expect(await addUserPhone(client, second, "+99226000001")).toBe(phoneId);
			const { rows } = await client.query(
				`SELECT count(*) FROM "UserPhone" WHERE "phoneId" = $1`,
				[phoneId],
			);
			expect(Number(rows[0]?.count)).toBe(2);
		}));

	it("odrzuca drugi wiersz z tym samym numerem (UNIQUE)", () =>
		withRollback(async (client) => {
			await insertPhone(client, "+99501100200");
			const error = await pgErrorCode(client, () =>
				client.query(`INSERT INTO "Phone" (id, number) VALUES ($1, $2)`, [
					randomUUID(),
					"+99501100200",
				]),
			);
			expect(error).toBe("23505");
		}));

	it("odrzuca powtórzony numer jednego użytkownika (PK UserPhone)", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			const phoneId = await addUserPhone(client, userId, "+99501100200");
			const error = await pgErrorCode(client, () =>
				linkUserPhone(client, userId, phoneId),
			);
			expect(error).toBe("23505");
		}));

	it.each([
		"",
		"12345",
		"+48 501 100 200",
		"501-100-200",
		"++48501100200",
		"1234567890123456",
	])("odrzuca numer w złym formacie: %j (CHECK)", (number) =>
		withRollback(async (client) => {
			const error = await pgErrorCode(client, () =>
				insertPhone(client, number),
			);
			expect(error).toBe("23514");
		}),
	);

	it("usunięcie użytkownika usuwa jego powiązania, a numer domownika zostaje (CASCADE)", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			const other = await insertUser(client);
			const phoneId = await addUserPhone(client, userId, "+99226000002");
			await linkUserPhone(client, other, phoneId);
			await client.query(`DELETE FROM "user" WHERE id = $1`, [userId]);
			const { rows } = await client.query(
				`SELECT
				   (SELECT count(*) FROM "UserPhone" WHERE "userId" = $1) AS own,
				   (SELECT count(*) FROM "UserPhone" WHERE "phoneId" = $2) AS shared`,
				[userId, phoneId],
			);
			expect(Number(rows[0]?.own)).toBe(0);
			expect(Number(rows[0]?.shared)).toBe(1);
		}));

	it("blokuje usunięcie numeru, który ma użytkownika (RESTRICT)", () =>
		withRollback(async (client) => {
			const userId = await insertUser(client);
			const phoneId = await addUserPhone(client, userId, "+99501100201");
			const error = await pgErrorCode(client, () =>
				client.query(`DELETE FROM "Phone" WHERE id = $1`, [phoneId]),
			);
			expect(error).toBe("23503");
		}));
});
