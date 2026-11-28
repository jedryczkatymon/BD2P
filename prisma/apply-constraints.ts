import "dotenv/config";

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const SQL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "sql");

/** Kolejność ma znaczenie: widoki tworzone od nowa, role nadają prawa do widoków. */
const APPLY_FILES = [
	"constraints.sql",
	"drop-views.sql",
	"views.sql",
	"roles.sql",
] as const;
const DROP_VIEWS_FILES = ["drop-views.sql"] as const;

/**
 * Nakłada na bazę elementy, których Prisma nie wyraża w schemacie: CHECK,
 * wyzwalacze, widoki i role PostgreSQL. Indeksy są w schema.prisma.
 * Operacja jest idempotentna i wykonywana w jednej transakcji.
 *
 * `dropViewsOnly` usuwa same widoki — przed `prisma db push`, który nie może
 * zmienić kolumny używanej przez widok.
 */
export async function applyConstraints(
	connectionString = process.env.DATABASE_URL,
	{ dropViewsOnly = false }: { dropViewsOnly?: boolean } = {},
) {
	if (!connectionString) {
		throw new Error("DATABASE_URL is required to apply DB constraints");
	}

	const files = dropViewsOnly ? DROP_VIEWS_FILES : APPLY_FILES;
	const scripts = await Promise.all(
		files.map((file) => readFile(path.join(SQL_DIR, file), "utf8")),
	);
	const client = new pg.Client({ connectionString });
	// Komunikaty DROP ... IF EXISTS („…, skipping”) i DROP ... CASCADE są pomijane jako szum.
	client.on("notice", (notice) => {
		if (
			notice.message &&
			!notice.message.endsWith(", skipping") &&
			!notice.message.startsWith("drop cascades to")
		) {
			console.log(`NOTICE: ${notice.message}`);
		}
	});
	await client.connect();

	try {
		await client.query("BEGIN");
		for (const sql of scripts) {
			await client.query(sql);
		}
		await client.query("COMMIT");
		console.log(
			dropViewsOnly
				? "DB views dropped."
				: "DB constraints, views and roles applied (CHECK, trigger, views, roles).",
		);
	} catch (error) {
		await client.query("ROLLBACK").catch(() => undefined);

		// 23505 = unique_violation (np. duplikaty aktywnych wypożyczeń).
		if ((error as { code?: string }).code === "23505") {
			const duplicates = await client
				.query<{ copyId: string; count: string }>(
					`SELECT "copyId", count(*)::text AS count
					 FROM "Loan"
					 WHERE "returnedAt" IS NULL
					 GROUP BY "copyId"
					 HAVING count(*) > 1`,
				)
				.catch(() => undefined);
			if (duplicates && duplicates.rows.length > 0) {
				console.error(
					"Egzemplarze z więcej niż jednym aktywnym wypożyczeniem (popraw dane i uruchom ponownie):",
				);
				for (const row of duplicates.rows) {
					console.error(`  copyId=${row.copyId} aktywnych=${row.count}`);
				}
			}
		}
		throw error;
	} finally {
		await client.end();
	}
}

const isMain =
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
	applyConstraints(process.env.DATABASE_URL, {
		dropViewsOnly: process.argv.includes("--drop-views"),
	}).catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
