import "dotenv/config";

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

/**
 * Tworzy bazę danych od zera z plików database/NN_*.sql (database first).
 * Pliki są wykonywane w kolejności nazw, w jednej transakcji: błąd w dowolnym
 * pliku wycofuje całość. 00_drop.sql usuwa wcześniejszą strukturę RAZEM
 * Z DANYMI, więc skrypt jest powtarzalny.
 *
 * Odpowiednik w psql:
 *   cat database/[0-9]*.sql | psql "$DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction
 */

const SQL_DIR = path.dirname(fileURLToPath(import.meta.url));

export async function listSqlFiles(dir = SQL_DIR): Promise<string[]> {
	const entries = await readdir(dir);
	return entries.filter((name) => /^\d{2}_.+\.sql$/.test(name)).sort();
}

export async function createDatabase(
	connectionString = process.env.DATABASE_URL,
) {
	if (!connectionString) {
		throw new Error("DATABASE_URL is required to create the database");
	}

	const files = await listSqlFiles();
	const scripts = await Promise.all(
		files.map(async (file) => ({
			file,
			sql: await readFile(path.join(SQL_DIR, file), "utf8"),
		})),
	);

	const client = new pg.Client({ connectionString });
	// Komunikaty DROP ... IF EXISTS / CREATE ... IF NOT EXISTS („…, skipping”)
	// i DROP ... CASCADE („drop cascades to …”) są pomijane jako szum.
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

	let current = "";
	try {
		await client.query("BEGIN");
		for (const { file, sql } of scripts) {
			current = file;
			await client.query(sql);
			console.log(`  ✓ ${file}`);
		}
		await client.query("COMMIT");
		console.log(`Database created from ${files.length} SQL files.`);
	} catch (error) {
		await client.query("ROLLBACK").catch(() => undefined);
		console.error(`Error in database/${current}; transaction rolled back.`);
		throw error;
	} finally {
		await client.end();
	}
}

const isMain =
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
	createDatabase().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
