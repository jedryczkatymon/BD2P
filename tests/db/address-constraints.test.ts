import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
	type AddressValues,
	DATABASE_URL,
	insertAddress,
	insertUser,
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

describe.skipIf(!DATABASE_URL)("Adres użytkownika i wydawnictwa", () => {
	it("nie pozwala dwóm użytkownikom dzielić wiersza adresu (UNIQUE)", () =>
		withRollback(async (client) => {
			const addressId = await insertAddress(client);
			await insertUser(client, { addressId });
			const error = await pgErrorCode(client, () =>
				insertUser(client, { addressId }),
			);
			expect(error).toBe("23505");
		}));

	it("wymaga adresu użytkownika (NOT NULL)", () =>
		withRollback(async (client) => {
			const id = randomUUID();
			const error = await pgErrorCode(client, () =>
				client.query(
					`INSERT INTO "user" (id, name, email, "firstName", "lastName", pesel, "updatedAt")
					 VALUES ($1, 'Test Test', $2, 'Test', 'Test', '70000000001', now())`,
					[id, `${id}@test.local`],
				),
			);
			expect(error).toBe("23502");
		}));

	it("dopuszcza wydawnictwo bez adresu i z adresem", () =>
		withRollback(async (client) => {
			const addressId = await insertAddress(client);
			for (const id of [null, addressId]) {
				const publisherId = randomUUID();
				await client.query(
					`INSERT INTO "Publisher" (id, name, "addressId") VALUES ($1, $2, $3)`,
					[publisherId, `Wydawnictwo ${publisherId}`, id],
				);
			}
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
});
