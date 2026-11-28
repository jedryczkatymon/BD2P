import type { Prisma } from "../../../generated/prisma/client";

/**
 * Imię i nazwisko są w tabeli Person (wspólnej dla User i Author).
 * Wybór danych osoby: `person: { select: personNameSelect }`.
 */
export const personNameSelect = {
	firstName: true,
	lastName: true,
} satisfies Prisma.PersonSelect;

/** Sortowanie po relacji do Person (User, Author): nazwisko, potem imię. */
export function personNameOrderBy() {
	return [
		{ person: { lastName: "asc" as const } },
		{ person: { firstName: "asc" as const } },
	];
}

/** Warunki OR: imię lub nazwisko osoby zawiera `q` (ILIKE, indeksy trigramowe Person). */
export function personNameSearch(q: string) {
	return [
		{ person: { firstName: { contains: q, mode: "insensitive" as const } } },
		{ person: { lastName: { contains: q, mode: "insensitive" as const } } },
	];
}
