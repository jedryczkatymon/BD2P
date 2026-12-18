import "dotenv/config";
import { defineConfig } from "prisma/config";

// Database first: the structure is created only by database/*.sql
// (`pnpm db:create`); prisma/schema.prisma is generated from the database by
// `pnpm db:pull` (introspection). Prisma never changes the database structure
// (no `db push`, no migrations).
// Placeholder is enough for `prisma generate` (e.g. Vercel postinstall).
// Real connection string is required at runtime, for `db:pull` and `db:seed`.
const databaseUrl =
	process.env.DATABASE_URL ??
	"postgresql://postgres:postgres@localhost:5432/postgres";

export default defineConfig({
	schema: "prisma/schema.prisma",
	migrations: {
		seed: "tsx prisma/seed.ts",
	},
	datasource: {
		url: databaseUrl,
	},
});
