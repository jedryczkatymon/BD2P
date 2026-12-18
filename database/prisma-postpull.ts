import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Poprawki schematu Prisma po introspekcji (`prisma db pull`), uruchamiane
 * w `pnpm db:pull`. Nie zmieniają struktury bazy — tylko jej odczyt przez
 * Prisma:
 *
 * 1. Unikalny indeks częściowy na jednej kolumnie (np. loan_one_active_per_copy:
 *    UNIQUE (copy_id) WHERE return_date IS NULL) introspekcja zapisuje jako
 *    `@unique(where: ...)` przy polu i błędnie uznaje związek za 1:1
 *    (Copy.loans: Loan?). W bazie związek jest 1:N — unikalność dotyczy tylko
 *    wierszy spełniających warunek. Skrypt przenosi indeks do `@@unique` bloku
 *    i przywraca polu odwrotnemu relacji typ listy.
 * 2. Introspekcja usuwa komentarze `//` z początku pliku; skrypt dodaje nagłówek.
 */

const SCHEMA_PATH = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
	"prisma",
	"schema.prisma",
);

const HEADER = `// =============================================================================
// Schemat Prisma GENEROWANY z istniejącej bazy (database first).
// Źródłem struktury są skrypty SQL w database/*.sql (pnpm db:create).
// Po zmianie SQL: pnpm db:create && pnpm db:pull
//   (prisma db pull + database/prisma-postpull.ts + prisma generate).
// Nie edytuj tu struktury (tabel, kolumn, typów, indeksów) — zmiany nie trafią
// do bazy. Nazwy są jednoznacznie wyprowadzone z bazy: model = nazwa tabeli
// lub widoku w PascalCase (@@map), pole = nazwa kolumny w camelCase (@map);
// jedyny wyjątek to User.id (kolumna user_id), bo Better Auth wymaga pola id.
// Regułę sprawdza tests/unit/prisma-naming.test.ts. Ręcznie utrzymywane są
// nazwy pól relacji oraz klucze (@unique), wymagalność i relacje widoków —
// introspekcja je zachowuje.
// =============================================================================
`;

type Block = { kind: string; name: string; start: number; end: number };

function findBlocks(lines: string[]): Block[] {
	const blocks: Block[] = [];
	let current: Omit<Block, "end"> | null = null;
	lines.forEach((line, index) => {
		const open = /^(model|view)\s+(\w+)\s*\{/.exec(line);
		if (open?.[1] && open[2]) {
			current = { kind: open[1], name: open[2], start: index };
		} else if (current && /^\}/.test(line)) {
			blocks.push({ ...current, end: index });
			current = null;
		}
	});
	return blocks;
}

export function fixPartialUniqueRelations(schema: string): string {
	const lines = schema.split("\n");
	const partialUnique = /\s@unique\((map: "[^"]+", where: raw\(".*?"\))\)/;

	for (const block of findBlocks(lines)) {
		for (let i = block.start + 1; i < block.end; i++) {
			const line = lines[i] ?? "";
			const match = partialUnique.exec(line);
			const field = /^\s+(\w+)\s/.exec(line)?.[1];
			if (!match?.[1] || !field) continue;

			// 1. Indeks częściowy: z pola do bloku.
			lines[i] = line.replace(match[0], "");
			const closing = block.end;
			lines.splice(closing, 0, `  @@unique([${field}], ${match[1]})`);
			block.end++;

			// 2. Relacja zdefiniowana na tym polu i model, do którego prowadzi.
			const relation = lines
				.slice(block.start + 1, block.end)
				.map((l) => /^\s+\w+\s+(\w+)\??\s+@relation\(fields: \[(\w+)\]/.exec(l))
				.find((m) => m?.[2] === field);
			const target = relation?.[1];
			if (!target) continue;

			// 3. Pole odwrotne w modelu docelowym: `X?` -> `X[]`.
			const targetBlock = findBlocks(lines).find((b) => b.name === target);
			if (!targetBlock) continue;
			const backRelation = new RegExp(`^(\\s+\\w+\\s+)${block.name}\\?(\\s|$)`);
			const candidates: number[] = [];
			for (let j = targetBlock.start + 1; j < targetBlock.end; j++) {
				if (backRelation.test(lines[j] ?? "")) candidates.push(j);
			}
			if (candidates.length !== 1) {
				throw new Error(
					`Nie można jednoznacznie wskazać pola odwrotnego ${target} -> ${block.name}`,
				);
			}
			const index = candidates[0] as number;
			lines[index] = (lines[index] ?? "").replace(
				backRelation,
				(_, head: string, tail: string) => `${head}${block.name}[]${tail}`,
			);
		}
	}
	return lines.join("\n");
}

export async function postPull(file = SCHEMA_PATH) {
	const original = await readFile(file, "utf8");
	let schema = fixPartialUniqueRelations(original);
	if (!schema.startsWith(HEADER)) {
		schema = `${HEADER}\n${schema.trimStart()}`;
	}
	if (schema !== original) {
		await writeFile(file, schema);
	}
	console.log("schema.prisma: poprawki po introspekcji zastosowane.");
}

const isMain =
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
	postPull().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
