import pg from "pg";

/**
 * Testy bazy nie zmieniają jej struktury: wymagają bazy utworzonej skryptami
 * database/*.sql (`pnpm db:create`). Każdy test działa w wycofywanej transakcji.
 */
export default async function setup() {
	if (!process.env.DATABASE_URL) return;
	const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
	await client.connect();
	try {
		const { rows } = await client.query<{ book: string | null }>(
			"SELECT to_regclass('public.book')::text AS book",
		);
		if (!rows[0]?.book) {
			throw new Error(
				"Brak struktury bazy. Najpierw uruchom `pnpm db:create` (database/*.sql).",
			);
		}
	} finally {
		await client.end();
	}
}
