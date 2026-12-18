import type { Prisma } from "../../../generated/prisma/client";

/**
 * Imiona i nazwisko są w tabeli person (wspólnej dla użytkownika, autora
 * i tłumacza). Wybór danych osoby: `person: { select: personNameSelect }`.
 */
export const personNameSelect = {
	firstName: true,
	middleName: true,
	lastName: true,
} satisfies Prisma.PersonSelect;

/** „Imię [Drugie imię] Nazwisko”. */
export function formatPersonName(person: {
	firstName: string;
	middleName?: string | null;
	lastName: string;
}): string {
	return [person.firstName, person.middleName, person.lastName]
		.filter(Boolean)
		.join(" ");
}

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
