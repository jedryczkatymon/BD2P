import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { appRouter } from "~/server/api/root";
import {
	COVERED_PROCEDURES,
	callerFor,
	closeConnections,
	expectTrpcError,
	LOCAL_DB,
	type SessionUser,
	seedUser,
} from "./helpers";

const PUBLIC = new Set(["book.filterOptions", "book.list", "book.byId"]);

const allPaths = Object.keys(
	(appRouter._def as unknown as { procedures: Record<string, unknown> })
		.procedures,
).sort();

type AnyProcedure = (input?: unknown) => Promise<unknown>;

/** Wywołanie procedury po pełnej ścieżce, np. "librarian.createLoan". */
function call(user: SessionUser | null, path: string, input: unknown = {}) {
	const [router, name] = path.split(".") as [string, string];
	const caller = callerFor(user) as unknown as Record<
		string,
		Record<string, AnyProcedure>
	>;
	const procedure = caller[router]?.[name];
	if (!procedure) throw new Error(`Brak procedury ${path}`);
	return procedure(input);
}

describe.skipIf(!LOCAL_DB)(
	"kontrola dostępu do procedur tRPC",
	{ timeout: 60_000 },
	() => {
		let member: SessionUser;

		beforeAll(async () => {
			member = await seedUser("czytelnik1@example.com");
		});

		afterAll(closeConnections);

		it("każda procedura routera jest objęta testami API", () => {
			expect(allPaths).toEqual([...COVERED_PROCEDURES].sort());
			expect(allPaths).toHaveLength(48);
		});

		it("niezalogowany: każda procedura chroniona zwraca UNAUTHORIZED", async () => {
			const protectedPaths = allPaths.filter((p) => !PUBLIC.has(p));
			expect(protectedPaths).toHaveLength(45);
			await Promise.all(
				protectedPaths.map((path) =>
					expectTrpcError(call(null, path), "UNAUTHORIZED"),
				),
			);
		});

		it("czytelnik: każda procedura librarian.* zwraca FORBIDDEN", async () => {
			const librarianPaths = allPaths.filter((p) => p.startsWith("librarian."));
			expect(librarianPaths).toHaveLength(40);
			await Promise.all(
				librarianPaths.map((path) =>
					expectTrpcError(
						call(member, path),
						"FORBIDDEN",
						"Dostęp tylko dla bibliotekarza",
					),
				),
			);
		});

		it("niezalogowany ma dostęp do katalogu publicznego", async () => {
			const options = (await call(null, "book.filterOptions")) as {
				languages: unknown[];
			};
			expect(options.languages.length).toBeGreaterThan(0);
			const list = (await call(null, "book.list", {})) as { total: number };
			expect(list.total).toBeGreaterThan(0);
		});
	},
);
