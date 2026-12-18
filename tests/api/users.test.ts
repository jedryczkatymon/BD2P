import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "~/server/better-auth";
import {
	callerFor,
	closeConnections,
	expectTrpcError,
	LOCAL_DB,
	MAIN_ADDRESS,
	memberInput,
	newTag,
	purgeTagged,
	randomPhone,
	type SessionUser,
	seedUser,
	sql,
} from "./helpers";

const tag = newTag();

afterAll(async () => {
	if (!LOCAL_DB) return;
	await purgeTagged(tag);
	await closeConnections();
});

describe.skipIf(!LOCAL_DB)(
	"konta i profil użytkownika",
	{ timeout: 60_000 },
	() => {
		let librarian: SessionUser;
		let lib: ReturnType<typeof callerFor>;
		let member: SessionUser;
		const input = memberInput(tag, "m");
		const city = `${tag}Miasto`;
		const pesel = `9${Date.now().toString().slice(-10)}`;
		const phones = [randomPhone(), randomPhone()];

		beforeAll(async () => {
			librarian = await seedUser("bibliotekarz1@example.com");
			lib = callerFor(librarian);
		});

		it("createMember: konto z drugim imieniem, adresami i telefonami", async () => {
			const result = await lib.librarian.createMember({
				...input,
				middleName: "Maria",
				email: input.email.toUpperCase(),
				pesel: `${pesel.slice(0, 5)} ${pesel.slice(5)}`,
				phones: [
					phones[0]?.replace(/(\d{3})(?=\d)/g, "$1 ") ?? "",
					phones[1] ?? "",
					phones[1] ?? "",
				],
				addresses: [
					{ ...MAIN_ADDRESS, city },
					{
						addressType: "CORRESPONDENCE",
						street: "Listowa",
						buildingNumber: "5A",
						apartmentNumber: "12",
						postalCode: "00-950",
						city: "Warszawa",
					},
				],
			});
			member = { id: result.userId, roleId: "MEMBER" };

			const [user] = await sql<{
				email: string;
				pesel: string;
				role_id: string;
				active: boolean;
				name: string;
				middle_name: string | null;
			}>(
				`SELECT u.email, u.pesel, u.role_id, u.active, u.name, p.middle_name
			 FROM "user" u JOIN person p ON p.id = u.person_id WHERE u.user_id = $1`,
				[member.id],
			);
			expect(user).toEqual({
				email: input.email, // zapisany małymi literami
				pesel, // bez spacji
				role_id: "MEMBER",
				active: true,
				name: `Jan ${input.lastName}`,
				middle_name: "Maria",
			});
			const addresses = await sql<{
				address_type: string;
				postal_code: string;
				country_id: string;
			}>(
				`SELECT ua.address_type, a.postal_code, a.country_id FROM user_address ua
			 JOIN address a ON a.id = ua.address_id WHERE ua.user_id = $1 ORDER BY ua.address_type`,
				[member.id],
			);
			expect(addresses).toEqual([
				{
					address_type: "CORRESPONDENCE",
					postal_code: "00-950",
					country_id: "PL",
				},
				{ address_type: "MAIN", postal_code: "50-370", country_id: "PL" },
			]);
			const savedPhones = await sql<{ number: string }>(
				`SELECT ph.number FROM user_phone up JOIN phone ph ON ph.id = up.phone_id
			 WHERE up.user_id = $1 ORDER BY ph.number`,
				[member.id],
			);
			expect(savedPhones.map((p) => p.number)).toEqual([...phones].sort());
			const accounts = await sql<{
				provider_id: string;
				has_password: boolean;
			}>(
				"SELECT provider_id, password IS NOT NULL AS has_password FROM account WHERE user_id = $1",
				[member.id],
			);
			expect(accounts).toEqual([
				{ provider_id: "credential", has_password: true },
			]);
		});

		it("nowy czytelnik może zalogować się hasłem początkowym", async () => {
			const result = await auth.api.signInEmail({
				body: { email: input.email, password: input.password },
			});
			expect(result.user.id).toBe(member.id);
			expect(result.token).toBeTruthy();
			await expect(
				auth.api.signInEmail({
					body: { email: input.email, password: "zle-haslo-123" },
				}),
			).rejects.toThrow();
			await sql("DELETE FROM session WHERE user_id = $1", [member.id]);
		});

		it("createMember: duplikaty i niepoprawne dane są odrzucane", async () => {
			await expectTrpcError(
				lib.librarian.createMember({
					...memberInput(tag, "d1"),
					email: input.email,
				}),
				"BAD_REQUEST",
				"e-mail już istnieje",
			);
			await expectTrpcError(
				lib.librarian.createMember({ ...memberInput(tag, "d2"), pesel }),
				"BAD_REQUEST",
				"PESEL już istnieje",
			);
			// Odrzucone konto nie zostawia osoby (mechanizm kompensacyjny).
			const orphans = await sql("SELECT 1 FROM person WHERE last_name = $1", [
				`${tag}d2`,
			]);
			expect(orphans).toHaveLength(0);

			const bad = memberInput(tag, "x");
			await expectTrpcError(
				lib.librarian.createMember({ ...bad, pesel: "1234" }),
				"BAD_REQUEST",
				"11 cyfr",
			);
			await expectTrpcError(
				lib.librarian.createMember({
					...bad,
					addresses: [{ ...MAIN_ADDRESS, postalCode: "5037" }],
				}),
				"BAD_REQUEST",
				"00-000",
			);
			await expectTrpcError(
				lib.librarian.createMember({ ...bad, addresses: [] }),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				lib.librarian.createMember({
					...bad,
					addresses: [MAIN_ADDRESS, MAIN_ADDRESS],
				}),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				lib.librarian.createMember({
					...bad,
					phones: Array.from({ length: 6 }, () => randomPhone()),
				}),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				lib.librarian.createMember({ ...bad, phones: ["12-34"] }),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				lib.librarian.createMember({ ...bad, password: "krótkie" }),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				lib.librarian.createMember({ ...bad, email: "to-nie-email" }),
				"BAD_REQUEST",
			);
			const created = await sql(`SELECT 1 FROM "user" WHERE email LIKE $1`, [
				`${tag}%`,
			]);
			expect(created).toHaveLength(1);
		});

		it("findMemberByEmail", async () => {
			const found = await lib.librarian.findMemberByEmail({
				email: input.email,
			});
			expect(found).toMatchObject({
				id: member.id,
				email: input.email,
				active: true,
				roleId: "MEMBER",
				person: {
					firstName: "Jan",
					middleName: "Maria",
					lastName: input.lastName,
				},
			});
			expect(
				await lib.librarian.findMemberByEmail({
					email: `${tag}brak@example.test`,
				}),
			).toBeNull();
		});

		it("listUsers: wyszukiwanie po nazwisku, PESEL, telefonie i mieście", async () => {
			for (const q of [
				input.lastName,
				pesel.slice(2, 9),
				phones[1]?.slice(4) ?? "",
				city,
			]) {
				const list = await lib.librarian.listUsers({ q });
				expect(
					list.items.map((u) => u.id),
					`q=${q}`,
				).toContain(member.id);
			}
			const list = await lib.librarian.listUsers({ q: input.lastName });
			expect(list.currentUserId).toBe(librarian.id);
			expect(list.items[0]).toMatchObject({
				id: member.id,
				roleId: "MEMBER",
				active: true,
				activeLoans: 0,
				overdueLoans: 0,
			});
			expect(list.items[0]?.phones).toEqual(
				[...phones].sort().map((number) => ({ number })),
			);
			const all = await lib.librarian.listUsers({ page: 1, pageSize: 50 });
			const [count] = await sql<{ n: number }>(
				`SELECT count(*)::int AS n FROM "user"`,
			);
			expect(all.total).toBe(count?.n);
			expect(all.items).toHaveLength(Math.min(50, count?.n ?? 0));
		});

		it("setUserActive: blokada czytelnika i odmowy", async () => {
			await lib.librarian.setUserActive({ userId: member.id, active: false });
			let [row] = await sql<{ active: boolean }>(
				`SELECT active FROM "user" WHERE user_id = $1`,
				[member.id],
			);
			expect(row?.active).toBe(false);
			await lib.librarian.setUserActive({ userId: member.id, active: true });
			[row] = await sql<{ active: boolean }>(
				`SELECT active FROM "user" WHERE user_id = $1`,
				[member.id],
			);
			expect(row?.active).toBe(true);

			await expectTrpcError(
				lib.librarian.setUserActive({ userId: librarian.id, active: false }),
				"BAD_REQUEST",
				"własnego konta",
			);
			const other = await seedUser("bibliotekarz2@example.com");
			await expectTrpcError(
				lib.librarian.setUserActive({ userId: other.id, active: false }),
				"BAD_REQUEST",
				"tylko konta czytelników",
			);
			await expectTrpcError(
				lib.librarian.setUserActive({ userId: randomUUID(), active: false }),
				"NOT_FOUND",
			);
		});

		it("user.me: profil, adresy, telefony i puste zestawienia", async () => {
			const me = await callerFor(member).user.me();
			expect(me.user).toMatchObject({
				id: member.id,
				email: input.email,
				pesel,
				roleId: "MEMBER",
				active: true,
				person: {
					firstName: "Jan",
					middleName: "Maria",
					lastName: input.lastName,
				},
			});
			expect(me.user.addresses.map((a) => a.addressType)).toEqual([
				"MAIN",
				"CORRESPONDENCE",
			]);
			expect(me.user.phones).toEqual(
				[...phones].sort().map((number) => ({ number })),
			);
			expect(me.loans).toEqual([]);
			expect(me.loanHistory).toEqual([]);
			expect(me.reservations).toEqual([]);

			const seeded = await seedUser("czytelnik1@example.com");
			const seededMe = await callerFor(seeded).user.me();
			expect(seededMe.user.id).toBe(seeded.id);
		});

		it("user.updateProfile: imiona, telefony i adresy; rola i PESEL bez zmian", async () => {
			const newPhone = randomPhone();
			const updated = await callerFor(member).user.updateProfile({
				firstName: "Janusz",
				middleName: "",
				lastName: input.lastName,
				phones: [newPhone],
				addresses: [{ ...MAIN_ADDRESS, street: "Nowa", city }],
				// Pola spoza schematu są ignorowane.
				...({
					roleId: "LIBRARIAN",
					pesel: "00000000000",
					active: false,
				} as object),
			});
			expect(updated).toMatchObject({
				id: member.id,
				roleId: "MEMBER",
				active: true,
				pesel,
				person: {
					firstName: "Janusz",
					middleName: null,
					lastName: input.lastName,
				},
			});
			const [row] = await sql<{ name: string }>(
				`SELECT name FROM "user" WHERE user_id = $1`,
				[member.id],
			);
			expect(row?.name).toBe(`Janusz ${input.lastName}`);
			const links = await sql<{ address_type: string; street: string }>(
				`SELECT ua.address_type, a.street FROM user_address ua JOIN address a ON a.id = ua.address_id
			 WHERE ua.user_id = $1`,
				[member.id],
			);
			expect(links).toEqual([{ address_type: "MAIN", street: "Nowa" }]);
			// Adres korespondencyjny bez powiązań został usunięty.
			const orphan = await sql(
				`SELECT 1 FROM address a WHERE a.street = 'Listowa' AND a.city = 'Warszawa'
			   AND NOT EXISTS (SELECT 1 FROM user_address u WHERE u.address_id = a.id)
			   AND NOT EXISTS (SELECT 1 FROM publisher_address p WHERE p.address_id = a.id)`,
			);
			expect(orphan).toHaveLength(0);
			const userPhones = await sql<{ number: string }>(
				`SELECT ph.number FROM user_phone up JOIN phone ph ON ph.id = up.phone_id WHERE up.user_id = $1`,
				[member.id],
			);
			expect(userPhones.map((p) => p.number)).toEqual([newPhone]);
		});

		it("user.updateProfile: niepoprawne dane są odrzucane", async () => {
			const api = callerFor(member);
			const base = {
				firstName: "Jan",
				middleName: null,
				lastName: input.lastName,
				phones: [],
				addresses: [MAIN_ADDRESS],
			};
			await expectTrpcError(
				api.user.updateProfile({ ...base, addresses: [] }),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				api.user.updateProfile({
					...base,
					addresses: [{ ...MAIN_ADDRESS, addressType: "CORRESPONDENCE" }],
				}),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				api.user.updateProfile({
					...base,
					addresses: [{ ...MAIN_ADDRESS, postalCode: "ABCDE" }],
				}),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				api.user.updateProfile({ ...base, firstName: " " }),
				"BAD_REQUEST",
			);
		});
	},
);
