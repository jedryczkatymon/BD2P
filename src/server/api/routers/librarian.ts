import { TRPCError } from "@trpc/server";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { isValidIsbn13, normalizeIsbn } from "~/lib/isbn";
import type { AuthorName } from "~/lib/library-rules";
import {
	addDays,
	getBorrowBlockReason,
	isForeignKeyViolation,
	isUniqueViolation,
	LOAN_DAYS,
	parseAuthorsText,
} from "~/lib/library-rules";
import { isValidPesel, normalizePesel } from "~/lib/pesel";
import {
	addressSearchWhere,
	assertAddress,
	ownerAddressesSelect,
	phoneListSchema,
	phoneNumbers,
	publisherAddressListSchema,
	replacePublisherAddresses,
	replaceUserAddresses,
	replaceUserPhones,
	userAddressListSchema,
	userPhonesSelect,
} from "~/server/api/address";
import {
	personNameOrderBy,
	personNameSearch,
	personNameSelect,
} from "~/server/api/person";
import { createTRPCRouter, librarianProcedure } from "~/server/api/trpc";
import { auth } from "~/server/better-auth";
import type { Prisma } from "../../../../generated/prisma/client";

const pageSizeSchema = z.union([z.literal(50), z.literal(100), z.literal(200)]);
const optionalQ = z
	.string()
	.trim()
	.max(200)
	.optional()
	.transform((value) => (value ? value : undefined));

const paginationInput = z.object({
	page: z.number().int().min(1).default(1),
	pageSize: pageSizeSchema.default(50),
	q: optionalQ,
});

const copyStatusManual = z.enum(["AVAILABLE", "LOST", "MAINTENANCE"]);

const languageCodeSchema = z
	.string()
	.trim()
	.regex(/^[a-z]{3}$/, "Nieprawidłowy kod języka");
const countryIdSchema = z
	.string()
	.trim()
	.regex(/^[A-Z]{2}$/, "Nieprawidłowy kod kraju");

/** Optional free-text field: empty string is stored as NULL. */
function optionalText(max: number) {
	return z
		.string()
		.trim()
		.max(max)
		.nullable()
		.transform((value) => (value ? value : null));
}

const bookWriteInput = z.object({
	title: z.string().trim().min(1).max(500),
	originalTitle: optionalText(500),
	description: optionalText(5000),
	/** Rok lub przybliżenie, np. „ok. 1850”, „XIX w.”. */
	originalPublishDate: optionalText(30),
	originalLanguageCode: languageCodeSchema,
	/** Kraj pochodzenia utworu (book.country_origin_id), opcjonalny. */
	countryOriginId: countryIdSchema.nullable().default(null),
	authors: z.string().trim().max(1000),
	genreIds: z.array(z.string().min(1)).max(20),
});

const editionWriteInput = z.object({
	isbn: z
		.string()
		.max(32)
		.transform(normalizeIsbn)
		.refine(
			isValidIsbn13,
			"ISBN musi mieć 13 cyfr, prefiks 978 lub 979 i poprawną cyfrę kontrolną",
		),
	pageCount: z.number().int().min(1).max(50_000),
	publicationYear: z.number().int().min(1000).max(2100),
	languageCode: languageCodeSchema,
	coverTypeId: z.string().min(1),
	publisherName: z.string().trim().min(1).max(200),
	/** Tłumacz w formacie „Nazwisko Imię” (edition.translator_id), opcjonalny. */
	translatorName: optionalText(201).default(null),
});

const authorWriteInput = z.object({
	firstName: z.string().trim().min(1).max(100),
	lastName: z.string().trim().min(1).max(100),
	countryId: countryIdSchema.nullable(),
	birthYear: z.number().int().min(-3000).max(2100).nullable(),
	genreIds: z.array(z.string().min(1)).max(20),
});

const publisherWriteInput = z.object({
	publisherName: z.string().trim().min(1).max(200),
	addresses: publisherAddressListSchema,
	email: z
		.string()
		.trim()
		.max(200)
		.nullable()
		.transform((value) => (value ? value : null))
		.pipe(z.string().email("Nieprawidłowy adres e-mail").nullable()),
	website: z
		.string()
		.trim()
		.max(300)
		.nullable()
		.transform((value) => (value ? value : null))
		.pipe(
			z
				.string()
				.regex(/^https?:\/\//, "Adres strony musi zaczynać się od http(s)://")
				.nullable(),
		),
});

async function resolvePublisherId(
	tx: Prisma.TransactionClient,
	name: string,
): Promise<string> {
	const existing = await tx.publisher.findFirst({
		where: { publisherName: { equals: name, mode: "insensitive" } },
		select: { id: true },
	});
	if (existing) return existing.id;

	const created = await tx.publisher.create({
		data: { publisherName: name },
		select: { id: true },
	});
	return created.id;
}

async function resolveAuthorId(
	tx: Prisma.TransactionClient,
	author: AuthorName,
): Promise<string> {
	const existing = await tx.author.findFirst({
		where: {
			person: {
				firstName: { equals: author.firstName, mode: "insensitive" },
				lastName: { equals: author.lastName, mode: "insensitive" },
			},
		},
		select: { id: true },
	});
	if (existing) return existing.id;

	const created = await tx.author.create({
		data: {
			person: {
				create: { firstName: author.firstName, lastName: author.lastName },
			},
		},
		select: { id: true },
	});
	return created.id;
}

/**
 * Tłumacz wydania: istniejąca osoba o tym imieniu i nazwisku (np. autor)
 * albo nowa osoba; pusty tekst oznacza brak tłumacza.
 */
async function resolveTranslatorId(
	tx: Prisma.TransactionClient,
	translatorName: string | null,
): Promise<string | null> {
	if (!translatorName) return null;
	const [translator, ...rest] = parseAuthorsText(translatorName);
	if (!translator || rest.length > 0) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Podaj jednego tłumacza w formacie Nazwisko Imię",
		});
	}
	const existing = await tx.person.findFirst({
		where: {
			firstName: { equals: translator.firstName, mode: "insensitive" },
			lastName: { equals: translator.lastName, mode: "insensitive" },
		},
		orderBy: { id: "asc" },
		select: { id: true },
	});
	if (existing) return existing.id;

	const created = await tx.person.create({
		data: { firstName: translator.firstName, lastName: translator.lastName },
		select: { id: true },
	});
	return created.id;
}

async function resolveAuthorIds(
	tx: Prisma.TransactionClient,
	authorsText: string,
): Promise<string[]> {
	const authorIds: string[] = [];
	for (const author of parseAuthorsText(authorsText)) {
		authorIds.push(await resolveAuthorId(tx, author));
	}
	return authorIds;
}

async function assertIsbnFree(
	db: Prisma.TransactionClient | typeof import("~/server/db").db,
	isbn: string,
	exceptId?: string,
) {
	const conflict = await db.edition.findFirst({
		where: {
			isbn,
			...(exceptId ? { NOT: { id: exceptId } } : {}),
		},
		select: { id: true },
	});
	if (conflict) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Wydanie o tym ISBN już istnieje",
		});
	}
}

/** Maps an FK violation (unknown dictionary entry) to a user-facing error. */
async function withDictionaryCheck<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		if (isForeignKeyViolation(error)) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Nieznany kod kraju, języka lub typ okładki",
			});
		}
		throw error;
	}
}

/**
 * Maps a unique violation of a dictionary name (@unique on name, hit by a
 * concurrent write that passed assert*NameFree) to a user-facing error.
 */
async function withUniqueNameCheck<T>(
	message: string,
	fn: () => Promise<T>,
): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new TRPCError({ code: "BAD_REQUEST", message });
		}
		throw error;
	}
}

const GENRE_NAME_TAKEN = "Gatunek o tej nazwie już istnieje";
const COVER_TYPE_NAME_TAKEN = "Typ okładki o tej nazwie już istnieje";
const PUBLISHER_NAME_TAKEN = "Wydawnictwo o tej nazwie już istnieje";

async function assertPublisherNameFree(
	db: Prisma.TransactionClient | typeof import("~/server/db").db,
	name: string,
	exceptId?: string,
) {
	const existing = await db.publisher.findFirst({
		where: {
			publisherName: { equals: name, mode: "insensitive" },
			...(exceptId ? { NOT: { id: exceptId } } : {}),
		},
		select: { id: true },
	});
	if (existing) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: PUBLISHER_NAME_TAKEN,
		});
	}
}

const languageSelect = { select: { code: true, languageName: true } } as const;
const coverSelect = { select: { id: true, coverType: true } } as const;

const authorInclude = {
	orderBy: { authorOrder: "asc" },
	include: {
		author: {
			select: {
				id: true,
				person: { select: personNameSelect },
			},
		},
	},
} satisfies Prisma.Book$authorsArgs;

function userSearchWhere(q: string): Prisma.UserWhereInput {
	return {
		OR: [
			{ email: { contains: q, mode: "insensitive" } },
			...personNameSearch(q),
			{ name: { contains: q, mode: "insensitive" } },
		],
	};
}

/**
 * Warunki wypożyczenia po stronie czytelnika (WF-16) z widoku v_user_loan_stats:
 * konto aktywne, brak przeterminowanych, mniej niż MAX_ACTIVE_LOANS aktywnych.
 * Komunikat odmowy wybiera getBorrowBlockReason.
 */
async function assertMemberCanBorrow(
	db: Prisma.TransactionClient,
	userId: string,
) {
	const stats = await db.vUserLoanStats.findUnique({
		where: { userId },
		select: { active: true, activeLoans: true, overdueLoans: true },
	});

	if (!stats) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Nie znaleziono czytelnika",
		});
	}

	const block = getBorrowBlockReason({
		active: stats.active,
		activeCount: stats.activeLoans,
		overdueCount: stats.overdueLoans,
	});
	if (block) {
		throw new TRPCError(block);
	}
}

/**
 * Wypożycza egzemplarz czytelnikowi. Jeśli czytelnik ma oczekującą rezerwację
 * utworu (albo wskazano ją jawnie), wypożyczenie zapisuje jej identyfikator
 * w loan.reservation_id; status „zrealizowana” i datę zamknięcia nadaje wtedy
 * wyzwalacz loan_fulfills_reservation (database/05_triggers.sql).
 */
async function createLoanForCopy(
	db: Prisma.TransactionClient,
	params: { copyId: string; userId: string; reservationId?: string },
) {
	await assertMemberCanBorrow(db, params.userId);

	// Widok v_copy_state: stan techniczny i aktywne wypożyczenie w jednym wierszu.
	const copy = await db.vCopyState.findUnique({
		where: { copyId: params.copyId },
		select: {
			copyId: true,
			bookId: true,
			inventoryNumber: true,
			state: true,
			isLoanable: true,
		},
	});

	if (!copy) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Nie znaleziono egzemplarza",
		});
	}

	if (copy.state === "ON_LOAN") {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Egzemplarz ma już aktywne wypożyczenie",
		});
	}

	// Stan techniczny dopuszcza wypożyczenie (tech_status.allows_loan).
	if (!copy.isLoanable) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Egzemplarz nie jest dostępny",
		});
	}

	// Wypożyczenie zarezerwowanego utworu realizuje rezerwację czytelnika.
	const reservation =
		params.reservationId !== undefined
			? { reservationId: params.reservationId }
			: await db.reservation.findFirst({
					where: {
						userId: params.userId,
						bookId: copy.bookId,
						statusId: "PENDING",
					},
					select: { reservationId: true },
				});

	const now = new Date();
	let loan: { loanId: string };
	try {
		loan = await db.loan.create({
			data: {
				copyId: copy.copyId,
				userId: params.userId,
				reservationId: reservation?.reservationId ?? null,
				startDate: now,
				dueDate: addDays(now, LOAN_DAYS),
			},
			select: { loanId: true },
		});
	} catch (error) {
		// Wyścig dwóch wypożyczeń tego samego egzemplarza — odrzuca je indeks
		// loan_one_active_per_copy w bazie.
		if (isUniqueViolation(error)) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Egzemplarz ma już aktywne wypożyczenie",
			});
		}
		throw error;
	}

	return {
		loanId: loan.loanId,
		bookId: copy.bookId,
		inventoryNumber: copy.inventoryNumber,
	};
}

const genreNameSchema = z.string().trim().min(1).max(100);

async function assertGenreNameFree(
	db: Prisma.TransactionClient | typeof import("~/server/db").db,
	name: string,
	exceptId?: string,
) {
	const existing = await db.genre.findFirst({
		where: {
			genreName: { equals: name, mode: "insensitive" },
			...(exceptId ? { NOT: { id: exceptId } } : {}),
		},
		select: { id: true },
	});
	if (existing) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: GENRE_NAME_TAKEN,
		});
	}
}

const coverTypeSchema = z.string().trim().min(1).max(50);

async function assertCoverTypeFree(
	db: Prisma.TransactionClient | typeof import("~/server/db").db,
	name: string,
	exceptId?: string,
) {
	const existing = await db.cover.findFirst({
		where: {
			coverType: { equals: name, mode: "insensitive" },
			...(exceptId ? { NOT: { id: exceptId } } : {}),
		},
		select: { id: true },
	});
	if (existing) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: COVER_TYPE_NAME_TAKEN,
		});
	}
}

/** Wyszukiwanie wypożyczeń w widoku v_loan_details (indeksy trigramowe tabel bazowych). */
function loanDetailsSearchWhere(q: string): Prisma.VLoanDetailsWhereInput[] {
	return [
		{ inventoryNumber: { contains: q, mode: "insensitive" } },
		{ title: { contains: q, mode: "insensitive" } },
		{ isbn: { contains: q, mode: "insensitive" } },
		{ user: userSearchWhere(q) },
	];
}

/** Wyszukiwanie rezerwacji w widoku v_reservation_details. */
function reservationDetailsSearchWhere(
	q: string,
): Prisma.VReservationDetailsWhereInput[] {
	return [
		{ title: { contains: q, mode: "insensitive" } },
		{
			book: {
				editions: { some: { isbn: { contains: q, mode: "insensitive" } } },
			},
		},
		{ user: userSearchWhere(q) },
	];
}

/** Czytelnik w kształcie oczekiwanym przez tabele panelu. */
function detailsUser(row: {
	userId: string;
	userEmail: string;
	userFirstName: string;
	userLastName: string;
}) {
	return {
		id: row.userId,
		email: row.userEmail,
		person: { firstName: row.userFirstName, lastName: row.userLastName },
	};
}

function mapLoanDetails(row: Prisma.VLoanDetailsGetPayload<object>) {
	return {
		loanId: row.loanId,
		startDate: row.startDate,
		dueDate: row.dueDate,
		user: detailsUser(row),
		inventoryNumber: row.inventoryNumber,
		copyId: row.copyId,
		book: { id: row.bookId, title: row.title },
		edition: { id: row.editionId, isbn: row.isbn },
	};
}

export const librarianRouter = createTRPCRouter({
	listActiveLoans: librarianProcedure
		.input(paginationInput.extend({ overdueOnly: z.boolean().optional() }))
		.query(async ({ ctx, input }) => {
			const { page, pageSize, q, overdueOnly } = input;
			const skip = (page - 1) * pageSize;

			// Flagi aktywności i przeterminowania liczy widok v_loan_details.
			const where: Prisma.VLoanDetailsWhereInput = overdueOnly
				? { isOverdue: true }
				: { isActive: true };
			if (q) {
				where.OR = loanDetailsSearchWhere(q);
			}

			const [total, overdueTotal, loans] = await Promise.all([
				ctx.db.vLoanDetails.count({ where }),
				ctx.db.vOverdueLoans.count(),
				ctx.db.vLoanDetails.findMany({
					where,
					skip,
					take: pageSize,
					orderBy: [{ dueDate: "asc" }, { loanId: "asc" }],
				}),
			]);

			return {
				total,
				overdueTotal,
				page,
				pageSize,
				items: loans.map((loan) => ({
					...mapLoanDetails(loan),
					isOverdue: loan.isOverdue,
				})),
			};
		}),

	listActiveReservations: librarianProcedure
		.input(paginationInput)
		.query(async ({ ctx, input }) => {
			const { page, pageSize, q } = input;
			const skip = (page - 1) * pageSize;

			const where: Prisma.VReservationDetailsWhereInput = { isPending: true };
			if (q) {
				where.OR = reservationDetailsSearchWhere(q);
			}

			const [total, reservations] = await Promise.all([
				ctx.db.vReservationDetails.count({ where }),
				ctx.db.vReservationDetails.findMany({
					where,
					skip,
					take: pageSize,
					orderBy: [{ createdAt: "asc" }, { reservationId: "asc" }],
				}),
			]);

			return {
				total,
				page,
				pageSize,
				items: reservations.map((r) => ({
					reservationId: r.reservationId,
					createdAt: r.createdAt,
					queuePosition: r.queuePosition,
					readyToFulfill: r.readyToFulfill,
					user: detailsUser(r),
					book: { id: r.bookId, title: r.title },
				})),
			};
		}),

	listLoanHistory: librarianProcedure
		.input(paginationInput)
		.query(async ({ ctx, input }) => {
			const { page, pageSize, q } = input;
			const skip = (page - 1) * pageSize;

			const where: Prisma.VLoanDetailsWhereInput = { isActive: false };
			if (q) {
				where.OR = loanDetailsSearchWhere(q);
			}

			const [total, loans] = await Promise.all([
				ctx.db.vLoanDetails.count({ where }),
				ctx.db.vLoanDetails.findMany({
					where,
					skip,
					take: pageSize,
					orderBy: [{ returnDate: "desc" }, { loanId: "asc" }],
				}),
			]);

			return {
				total,
				page,
				pageSize,
				items: loans.flatMap((loan) => {
					if (!loan.returnDate) return [];
					return [{ ...mapLoanDetails(loan), returnDate: loan.returnDate }];
				}),
			};
		}),

	listReservationHistory: librarianProcedure
		.input(
			paginationInput.extend({
				statusId: z.enum(["FULFILLED", "CANCELLED"]).optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { page, pageSize, q, statusId } = input;
			const skip = (page - 1) * pageSize;

			const where: Prisma.VReservationDetailsWhereInput = statusId
				? { statusId }
				: { isPending: false };
			if (q) {
				where.OR = reservationDetailsSearchWhere(q);
			}

			const [total, reservations] = await Promise.all([
				ctx.db.vReservationDetails.count({ where }),
				ctx.db.vReservationDetails.findMany({
					where,
					skip,
					take: pageSize,
					orderBy: [{ closedAt: "desc" }, { reservationId: "asc" }],
				}),
			]);

			return {
				total,
				page,
				pageSize,
				items: reservations.map((r) => ({
					reservationId: r.reservationId,
					statusId: r.statusId,
					createdAt: r.createdAt,
					closedAt: r.closedAt,
					user: detailsUser(r),
					book: { id: r.bookId, title: r.title },
				})),
			};
		}),

	listBooks: librarianProcedure
		.input(
			paginationInput.extend({
				authorId: z.string().trim().optional(),
				publisherId: z.string().trim().optional(),
				genreId: z.string().trim().optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { page, pageSize, q } = input;
			const skip = (page - 1) * pageSize;
			const and: Prisma.BookWhereInput[] = [];

			if (q) {
				and.push({
					OR: [
						{ title: { contains: q, mode: "insensitive" } },
						{
							editions: {
								some: {
									OR: [
										{ isbn: { contains: q, mode: "insensitive" } },
										{
											publisher: {
												publisherName: { contains: q, mode: "insensitive" },
											},
										},
									],
								},
							},
						},
					],
				});
			}

			if (input.authorId) {
				and.push({ authors: { some: { authorId: input.authorId } } });
			}
			if (input.publisherId) {
				and.push({
					editions: { some: { publisherId: input.publisherId } },
				});
			}
			if (input.genreId) {
				and.push({
					genres: { some: { genreId: input.genreId } },
				});
			}

			const where: Prisma.BookWhereInput = and.length > 0 ? { AND: and } : {};

			const [total, books] = await Promise.all([
				ctx.db.book.count({ where }),
				ctx.db.book.findMany({
					where,
					skip,
					take: pageSize,
					orderBy: { title: "asc" },
					include: {
						authors: authorInclude,
						originalLanguage: languageSelect,
						editions: {
							select: { _count: { select: { copies: true } } },
						},
					},
				}),
			]);

			return {
				total,
				page,
				pageSize,
				items: books.map((book) => ({
					id: book.id,
					title: book.title,
					originalTitle: book.originalTitle,
					originalPublishDate: book.originalPublishDate,
					originalLanguage: book.originalLanguage,
					authors: book.authors.map((ba) => ba.author),
					editionsCount: book.editions.length,
					copiesCount: book.editions.reduce(
						(sum, e) => sum + e._count.copies,
						0,
					),
				})),
			};
		}),

	getBook: librarianProcedure
		.input(z.object({ id: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const book = await ctx.db.book.findUnique({
				where: { id: input.id },
				include: {
					authors: authorInclude,
					originalLanguage: languageSelect,
					countryOrigin: { select: { id: true, fullCountryName: true } },
					genres: {
						include: {
							genre: { select: { id: true, genreName: true } },
						},
					},
					editions: {
						orderBy: [{ publicationYear: "desc" }, { isbn: "asc" }],
						include: {
							publisher: { select: { id: true, publisherName: true } },
							language: languageSelect,
							cover: coverSelect,
							_count: { select: { copies: true } },
						},
					},
				},
			});

			if (!book) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono pozycji",
				});
			}

			return {
				id: book.id,
				title: book.title,
				originalTitle: book.originalTitle,
				description: book.description,
				originalPublishDate: book.originalPublishDate,
				originalLanguage: book.originalLanguage,
				countryOrigin: book.countryOrigin,
				authors: book.authors.map((ba) => ba.author),
				genres: book.genres.map((bg) => bg.genre),
				editions: book.editions.map((edition) => ({
					id: edition.id,
					isbn: edition.isbn,
					pageCount: edition.pageCount,
					publicationYear: edition.publicationYear,
					language: edition.language,
					cover: edition.cover,
					publisher: edition.publisher,
					copiesCount: edition._count.copies,
				})),
			};
		}),

	getEditionWithCopies: librarianProcedure
		.input(z.object({ id: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const edition = await ctx.db.edition.findUnique({
				where: { id: input.id },
				include: {
					publisher: { select: { id: true, publisherName: true } },
					translator: { select: personNameSelect },
					language: languageSelect,
					cover: coverSelect,
					copies: {
						orderBy: { inventoryNumber: "asc" },
						select: {
							copyId: true,
							inventoryNumber: true,
							statusTechnicalId: true,
							// Widok v_copy_state: czy egzemplarz ma aktywne wypożyczenie.
							state: { select: { state: true } },
						},
					},
				},
			});

			if (!edition) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono wydania",
				});
			}

			return {
				id: edition.id,
				bookId: edition.bookId,
				isbn: edition.isbn,
				pageCount: edition.pageCount,
				publicationYear: edition.publicationYear,
				language: edition.language,
				cover: edition.cover,
				publisher: edition.publisher,
				translator: edition.translator,
				copies: edition.copies.map((copy) => ({
					copyId: copy.copyId,
					inventoryNumber: copy.inventoryNumber,
					statusTechnicalId: copy.statusTechnicalId,
					onLoan: copy.state?.state === "ON_LOAN",
				})),
			};
		}),

	returnLoan: librarianProcedure
		.input(z.object({ loanId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			await ctx.db.$transaction(async (tx) => {
				const loan = await tx.loan.findUnique({
					where: { loanId: input.loanId },
					select: { loanId: true, returnDate: true },
				});

				if (!loan) {
					throw new TRPCError({
						code: "NOT_FOUND",
						message: "Nie znaleziono wypożyczenia",
					});
				}

				if (loan.returnDate) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Wypożyczenie jest już zwrócone",
					});
				}

				// Status egzemplarza się nie zmienia — o dostępności decyduje brak
				// aktywnego wypożyczenia.
				await tx.loan.update({
					where: { loanId: loan.loanId },
					data: { returnDate: new Date() },
				});
			});

			return { ok: true as const };
		}),

	cancelReservation: librarianProcedure
		.input(z.object({ reservationId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const reservation = await ctx.db.reservation.findUnique({
				where: { reservationId: input.reservationId },
				select: { reservationId: true, statusId: true },
			});

			if (!reservation) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono rezerwacji",
				});
			}

			if (reservation.statusId !== "PENDING") {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Rezerwacja nie jest aktywna",
				});
			}

			await ctx.db.reservation.update({
				where: { reservationId: reservation.reservationId },
				data: { statusId: "CANCELLED", closedAt: new Date() },
			});

			return { ok: true as const };
		}),

	fulfillReservation: librarianProcedure
		.input(z.object({ reservationId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			return ctx.db.$transaction(async (tx) => {
				const reservation = await tx.reservation.findUnique({
					where: { reservationId: input.reservationId },
					select: {
						reservationId: true,
						statusId: true,
						bookId: true,
						userId: true,
					},
				});

				if (!reservation) {
					throw new TRPCError({
						code: "NOT_FOUND",
						message: "Nie znaleziono rezerwacji",
					});
				}

				if (reservation.statusId !== "PENDING") {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Rezerwacja nie jest aktywna",
					});
				}

				const availableCopy = await tx.vCopyState.findFirst({
					where: { bookId: reservation.bookId, isLoanable: true },
					select: { copyId: true },
					orderBy: { inventoryNumber: "asc" },
				});

				if (!availableCopy) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Brak dostępnego egzemplarza do realizacji",
					});
				}

				// Wypożyczenie wskazuje rezerwację; status FULFILLED nadaje wyzwalacz.
				const loan = await createLoanForCopy(tx, {
					copyId: availableCopy.copyId,
					userId: reservation.userId,
					reservationId: reservation.reservationId,
				});

				return { ok: true as const, loanId: loan.loanId };
			});
		}),

	createLoan: librarianProcedure
		.input(
			z.object({
				copyId: z.string().min(1).optional(),
				inventoryNumber: z.string().trim().min(1).optional(),
				userId: z.string().min(1).optional(),
				userEmail: z.string().trim().email().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (!input.userId && !input.userEmail) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Podaj identyfikator lub e-mail czytelnika",
				});
			}
			if (!input.copyId && !input.inventoryNumber) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Podaj ID egzemplarza lub numer inwentarzowy",
				});
			}

			let resolvedUserId = input.userId;
			if (!resolvedUserId && input.userEmail) {
				const user = await ctx.db.user.findUnique({
					where: { email: input.userEmail },
					select: { id: true },
				});
				if (!user) {
					throw new TRPCError({
						code: "NOT_FOUND",
						message: "Nie znaleziono czytelnika o podanym e-mailu",
					});
				}
				resolvedUserId = user.id;
			}

			let resolvedCopyId = input.copyId;
			if (!resolvedCopyId && input.inventoryNumber) {
				const copy = await ctx.db.copy.findUnique({
					where: { inventoryNumber: input.inventoryNumber },
					select: { copyId: true },
				});
				if (!copy) {
					throw new TRPCError({
						code: "NOT_FOUND",
						message: "Nie znaleziono egzemplarza o podanym numerze",
					});
				}
				resolvedCopyId = copy.copyId;
			}

			if (!resolvedUserId || !resolvedCopyId) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Brak wymaganych danych wypożyczenia",
				});
			}

			const userId = resolvedUserId;
			const copyId = resolvedCopyId;

			return ctx.db.$transaction(async (tx) => {
				const result = await createLoanForCopy(tx, {
					copyId,
					userId,
				});
				return { ok: true as const, loanId: result.loanId };
			});
		}),

	createBook: librarianProcedure
		.input(bookWriteInput)
		.mutation(async ({ ctx, input }) => {
			return withDictionaryCheck(() =>
				ctx.db.$transaction(async (tx) => {
					const authorIds = await resolveAuthorIds(tx, input.authors);

					return tx.book.create({
						data: {
							title: input.title,
							originalTitle: input.originalTitle,
							description: input.description,
							originalPublishDate: input.originalPublishDate,
							originalLanguageCode: input.originalLanguageCode,
							countryOriginId: input.countryOriginId,
							authors: {
								create: authorIds.map((authorId, index) => ({
									authorId,
									authorOrder: index + 1,
								})),
							},
							genres: {
								create: input.genreIds.map((genreId) => ({
									genreId,
								})),
							},
						},
						select: { id: true },
					});
				}),
			);
		}),

	updateBook: librarianProcedure
		.input(bookWriteInput.extend({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			await withDictionaryCheck(() =>
				ctx.db.$transaction(async (tx) => {
					const book = await tx.book.findUnique({
						where: { id: input.id },
						select: { id: true },
					});
					if (!book) {
						throw new TRPCError({
							code: "NOT_FOUND",
							message: "Nie znaleziono pozycji",
						});
					}

					const authorIds = await resolveAuthorIds(tx, input.authors);

					await tx.bookAuthor.deleteMany({ where: { bookId: input.id } });
					await tx.bookGenre.deleteMany({ where: { bookId: input.id } });

					await tx.book.update({
						where: { id: input.id },
						data: {
							title: input.title,
							originalTitle: input.originalTitle,
							description: input.description,
							originalPublishDate: input.originalPublishDate,
							originalLanguageCode: input.originalLanguageCode,
							countryOriginId: input.countryOriginId,
							authors: {
								create: authorIds.map((authorId, index) => ({
									authorId,
									authorOrder: index + 1,
								})),
							},
							genres: {
								create: input.genreIds.map((genreId) => ({
									genreId,
								})),
							},
						},
					});
				}),
			);

			return { ok: true as const };
		}),

	deleteBook: librarianProcedure
		.input(z.object({ bookId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const book = await ctx.db.book.findUnique({
				where: { id: input.bookId },
				select: {
					id: true,
					_count: { select: { editions: true } },
				},
			});

			if (!book) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono pozycji",
				});
			}

			if (book._count.editions > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Najpierw usuń wszystkie wydania tej pozycji",
				});
			}

			const pending = await ctx.db.reservation.count({
				where: { bookId: book.id, statusId: "PENDING" },
			});
			if (pending > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Pozycja ma aktywne rezerwacje — najpierw je anuluj",
				});
			}

			await ctx.db.book.delete({ where: { id: book.id } });
			return { ok: true as const };
		}),

	createEdition: librarianProcedure
		.input(editionWriteInput.extend({ bookId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const book = await ctx.db.book.findUnique({
				where: { id: input.bookId },
				select: { id: true },
			});
			if (!book) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono pozycji",
				});
			}

			await assertIsbnFree(ctx.db, input.isbn);

			return withDictionaryCheck(() =>
				ctx.db.$transaction(async (tx) => {
					const publisherId = await resolvePublisherId(tx, input.publisherName);
					const translatorId = await resolveTranslatorId(
						tx,
						input.translatorName,
					);

					return tx.edition.create({
						data: {
							bookId: input.bookId,
							isbn: input.isbn,
							pageCount: input.pageCount,
							publicationYear: input.publicationYear,
							languageCode: input.languageCode,
							coverTypeId: input.coverTypeId,
							publisherId,
							translatorId,
						},
						select: { id: true },
					});
				}),
			);
		}),

	updateEdition: librarianProcedure
		.input(editionWriteInput.extend({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			await assertIsbnFree(ctx.db, input.isbn, input.id);

			await withDictionaryCheck(() =>
				ctx.db.$transaction(async (tx) => {
					const edition = await tx.edition.findUnique({
						where: { id: input.id },
						select: { id: true },
					});
					if (!edition) {
						throw new TRPCError({
							code: "NOT_FOUND",
							message: "Nie znaleziono wydania",
						});
					}

					const publisherId = await resolvePublisherId(tx, input.publisherName);
					const translatorId = await resolveTranslatorId(
						tx,
						input.translatorName,
					);

					await tx.edition.update({
						where: { id: input.id },
						data: {
							isbn: input.isbn,
							pageCount: input.pageCount,
							publicationYear: input.publicationYear,
							languageCode: input.languageCode,
							coverTypeId: input.coverTypeId,
							publisherId,
							translatorId,
						},
					});
				}),
			);

			return { ok: true as const };
		}),

	deleteEdition: librarianProcedure
		.input(z.object({ editionId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const edition = await ctx.db.edition.findUnique({
				where: { id: input.editionId },
				select: {
					id: true,
					_count: { select: { copies: true } },
				},
			});

			if (!edition) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono wydania",
				});
			}

			if (edition._count.copies > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Najpierw usuń wszystkie egzemplarze tego wydania",
				});
			}

			await ctx.db.edition.delete({ where: { id: edition.id } });
			return { ok: true as const };
		}),

	addCopy: librarianProcedure
		.input(
			z.object({
				editionId: z.string().min(1),
				inventoryNumber: z.string().trim().min(1).max(64),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const edition = await ctx.db.edition.findUnique({
				where: { id: input.editionId },
				select: { id: true },
			});
			if (!edition) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono wydania",
				});
			}

			const conflict = await ctx.db.copy.findUnique({
				where: { inventoryNumber: input.inventoryNumber },
				select: { copyId: true },
			});
			if (conflict) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Numer inwentarzowy jest już zajęty",
				});
			}

			const copy = await ctx.db.copy.create({
				data: {
					editionId: input.editionId,
					inventoryNumber: input.inventoryNumber,
					statusTechnicalId: "AVAILABLE",
				},
				select: {
					copyId: true,
					inventoryNumber: true,
					statusTechnicalId: true,
				},
			});

			return copy;
		}),

	updateCopyStatus: librarianProcedure
		.input(
			z.object({
				copyId: z.string().min(1),
				statusTechnicalId: copyStatusManual,
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const copy = await ctx.db.vCopyState.findUnique({
				where: { copyId: input.copyId },
				select: { copyId: true, state: true },
			});

			if (!copy) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono egzemplarza",
				});
			}

			if (copy.state === "ON_LOAN") {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						"Nie można zmieniać statusu wypożyczonego egzemplarza — najpierw zarejestruj zwrot",
				});
			}

			await ctx.db.copy.update({
				where: { copyId: copy.copyId },
				data: { statusTechnicalId: input.statusTechnicalId },
			});

			return { ok: true as const };
		}),

	deleteCopy: librarianProcedure
		.input(z.object({ copyId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const copy = await ctx.db.copy.findUnique({
				where: { copyId: input.copyId },
				select: { copyId: true, _count: { select: { loans: true } } },
			});

			if (!copy) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono egzemplarza",
				});
			}

			if (copy._count.loans > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						"Egzemplarz ma historię wypożyczeń — nie można go usunąć. Ustaw status LOST.",
				});
			}

			await ctx.db.copy.delete({ where: { copyId: copy.copyId } });
			return { ok: true as const };
		}),

	listGenres: librarianProcedure.query(async ({ ctx }) => {
		const genres = await ctx.db.genre.findMany({
			orderBy: { genreName: "asc" },
			select: {
				id: true,
				genreName: true,
				_count: { select: { books: true } },
			},
		});
		return genres.map((g) => ({
			id: g.id,
			genreName: g.genreName,
			booksCount: g._count.books,
		}));
	}),

	createGenre: librarianProcedure
		.input(z.object({ genreName: genreNameSchema }))
		.mutation(async ({ ctx, input }) => {
			await assertGenreNameFree(ctx.db, input.genreName);
			return withUniqueNameCheck(GENRE_NAME_TAKEN, () =>
				ctx.db.genre.create({
					data: { genreName: input.genreName },
					select: { id: true, genreName: true },
				}),
			);
		}),

	renameGenre: librarianProcedure
		.input(z.object({ id: z.string().min(1), genreName: genreNameSchema }))
		.mutation(async ({ ctx, input }) => {
			const genre = await ctx.db.genre.findUnique({
				where: { id: input.id },
				select: { id: true },
			});
			if (!genre) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono gatunku",
				});
			}
			await assertGenreNameFree(ctx.db, input.genreName, input.id);
			await withUniqueNameCheck(GENRE_NAME_TAKEN, () =>
				ctx.db.genre.update({
					where: { id: input.id },
					data: { genreName: input.genreName },
				}),
			);
			return { ok: true as const };
		}),

	deleteGenre: librarianProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const genre = await ctx.db.genre.findUnique({
				where: { id: input.id },
				select: { id: true, _count: { select: { books: true } } },
			});
			if (!genre) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono gatunku",
				});
			}
			if (genre._count.books > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `Gatunek jest przypisany do ${genre._count.books} pozycji — nie można go usunąć`,
				});
			}
			// Gdy w międzyczasie gatunek przypisano do pozycji, baza odrzuca
			// usunięcie (BookGenre.genre: onDelete Restrict).
			try {
				await ctx.db.genre.delete({ where: { id: input.id } });
			} catch (error) {
				if (isForeignKeyViolation(error)) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Gatunek jest przypisany do pozycji — nie można go usunąć",
					});
				}
				throw error;
			}
			return { ok: true as const };
		}),

	listCovers: librarianProcedure.query(async ({ ctx }) => {
		const covers = await ctx.db.cover.findMany({
			orderBy: { coverType: "asc" },
			select: {
				id: true,
				coverType: true,
				_count: { select: { editions: true } },
			},
		});
		return covers.map((c) => ({
			id: c.id,
			coverType: c.coverType,
			editionsCount: c._count.editions,
		}));
	}),

	createCover: librarianProcedure
		.input(z.object({ coverType: coverTypeSchema }))
		.mutation(async ({ ctx, input }) => {
			await assertCoverTypeFree(ctx.db, input.coverType);
			return withUniqueNameCheck(COVER_TYPE_NAME_TAKEN, () =>
				ctx.db.cover.create({
					data: { coverType: input.coverType },
					select: { id: true, coverType: true },
				}),
			);
		}),

	renameCover: librarianProcedure
		.input(z.object({ id: z.string().min(1), coverType: coverTypeSchema }))
		.mutation(async ({ ctx, input }) => {
			const cover = await ctx.db.cover.findUnique({
				where: { id: input.id },
				select: { id: true },
			});
			if (!cover) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono typu okładki",
				});
			}
			await assertCoverTypeFree(ctx.db, input.coverType, input.id);
			await withUniqueNameCheck(COVER_TYPE_NAME_TAKEN, () =>
				ctx.db.cover.update({
					where: { id: input.id },
					data: { coverType: input.coverType },
				}),
			);
			return { ok: true as const };
		}),

	deleteCover: librarianProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const cover = await ctx.db.cover.findUnique({
				where: { id: input.id },
				select: { id: true, _count: { select: { editions: true } } },
			});
			if (!cover) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono typu okładki",
				});
			}
			if (cover._count.editions > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `Typ okładki ma ${cover._count.editions} wydań — nie można go usunąć`,
				});
			}
			await ctx.db.cover.delete({ where: { id: input.id } });
			return { ok: true as const };
		}),

	listAuthors: librarianProcedure
		.input(paginationInput)
		.query(async ({ ctx, input }) => {
			const { page, pageSize, q } = input;
			const where: Prisma.AuthorWhereInput = q
				? { OR: personNameSearch(q) }
				: {};

			const [total, authors] = await Promise.all([
				ctx.db.author.count({ where }),
				ctx.db.author.findMany({
					where,
					skip: (page - 1) * pageSize,
					take: pageSize,
					orderBy: personNameOrderBy(),
					include: {
						person: { select: personNameSelect },
						country: { select: { id: true, fullCountryName: true } },
						genres: {
							orderBy: { genre: { genreName: "asc" } },
							select: { genre: { select: { id: true, genreName: true } } },
						},
						_count: { select: { books: true } },
					},
				}),
			]);

			return {
				total,
				page,
				pageSize,
				items: authors.map((a) => ({
					id: a.id,
					person: a.person,
					birthYear: a.birthYear,
					country: a.country,
					genres: a.genres.map((ag) => ag.genre),
					booksCount: a._count.books,
				})),
			};
		}),

	createAuthor: librarianProcedure
		.input(authorWriteInput)
		.mutation(async ({ ctx, input }) => {
			const { genreIds, firstName, lastName, ...data } = input;
			// Imię i nazwisko trafiają do własnego wiersza Person (1:1).
			return withDictionaryCheck(() =>
				ctx.db.$transaction(async (tx) => {
					const person = await tx.person.create({
						data: { firstName, lastName },
						select: { id: true },
					});
					return tx.author.create({
						data: {
							...data,
							personId: person.id,
							genres: { create: genreIds.map((genreId) => ({ genreId })) },
						},
						select: { id: true },
					});
				}),
			);
		}),

	updateAuthor: librarianProcedure
		.input(authorWriteInput.extend({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const { id, genreIds, firstName, lastName, ...data } = input;
			const author = await ctx.db.author.findUnique({
				where: { id },
				select: {
					id: true,
					personId: true,
					person: { select: { user: { select: { id: true } } } },
				},
			});
			if (!author) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono autora",
				});
			}
			await withDictionaryCheck(() =>
				ctx.db.$transaction([
					ctx.db.person.update({
						where: { id: author.personId },
						data: { firstName, lastName },
					}),
					// Osoba może być też użytkownikiem: pole pochodne User.name musi
					// pozostać zgodne z Person.
					...(author.person.user
						? [
								ctx.db.user.update({
									where: { id: author.person.user.id },
									data: { name: `${firstName} ${lastName}`.trim() },
								}),
							]
						: []),
					ctx.db.author.update({
						where: { id },
						data: {
							...data,
							genres: {
								deleteMany: {},
								create: genreIds.map((genreId) => ({ genreId })),
							},
						},
					}),
				]),
			);
			return { ok: true as const };
		}),

	deleteAuthor: librarianProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const author = await ctx.db.author.findUnique({
				where: { id: input.id },
				select: {
					id: true,
					personId: true,
					person: { select: { user: { select: { id: true } } } },
					_count: { select: { books: true } },
				},
			});
			if (!author) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono autora",
				});
			}
			if (author._count.books > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `Autor jest przypisany do ${author._count.books} pozycji — nie można go usunąć`,
				});
			}
			// Osobę usuwamy razem z autorem, chyba że jest też użytkownikiem.
			// Gdy w międzyczasie autora przypisano do pozycji, baza odrzuca
			// usunięcie (BookAuthor.author: onDelete Restrict).
			try {
				await ctx.db.$transaction([
					ctx.db.author.delete({ where: { id: input.id } }),
					...(author.person.user
						? []
						: [ctx.db.person.delete({ where: { id: author.personId } })]),
				]);
			} catch (error) {
				if (isForeignKeyViolation(error)) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Autor jest przypisany do pozycji — nie można go usunąć",
					});
				}
				throw error;
			}
			return { ok: true as const };
		}),

	listPublishers: librarianProcedure
		.input(paginationInput)
		.query(async ({ ctx, input }) => {
			const { page, pageSize, q } = input;
			const where: Prisma.PublisherWhereInput = q
				? {
						OR: [
							{ publisherName: { contains: q, mode: "insensitive" } },
							{ addresses: { some: { address: addressSearchWhere(q) } } },
						],
					}
				: {};

			const [total, publishers] = await Promise.all([
				ctx.db.publisher.count({ where }),
				ctx.db.publisher.findMany({
					where,
					skip: (page - 1) * pageSize,
					take: pageSize,
					orderBy: { publisherName: "asc" },
					include: {
						addresses: ownerAddressesSelect,
						_count: { select: { editions: true } },
					},
				}),
			]);

			return {
				total,
				page,
				pageSize,
				items: publishers.map((p) => ({
					id: p.id,
					publisherName: p.publisherName,
					addresses: p.addresses,
					email: p.email,
					website: p.website,
					editionsCount: p._count.editions,
				})),
			};
		}),

	createPublisher: librarianProcedure
		.input(publisherWriteInput)
		.mutation(async ({ ctx, input }) => {
			const { addresses, ...data } = input;
			for (const address of addresses) assertAddress(address);
			await assertPublisherNameFree(ctx.db, input.publisherName);
			return withUniqueNameCheck(PUBLISHER_NAME_TAKEN, () =>
				withDictionaryCheck(() =>
					ctx.db.$transaction(async (tx) => {
						const publisher = await tx.publisher.create({
							data,
							select: { id: true },
						});
						await replacePublisherAddresses(tx, publisher.id, addresses);
						return publisher;
					}),
				),
			);
		}),

	updatePublisher: librarianProcedure
		.input(publisherWriteInput.extend({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const { id, addresses, ...data } = input;
			const publisher = await ctx.db.publisher.findUnique({
				where: { id },
				select: { id: true },
			});
			if (!publisher) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono wydawnictwa",
				});
			}
			for (const address of addresses) assertAddress(address);
			await assertPublisherNameFree(ctx.db, data.publisherName, id);
			await withUniqueNameCheck(PUBLISHER_NAME_TAKEN, () =>
				withDictionaryCheck(() =>
					ctx.db.$transaction(async (tx) => {
						await tx.publisher.update({ where: { id }, data });
						// Nowa lista adresów; adresy bez powiązań są usuwane.
						await replacePublisherAddresses(tx, id, addresses);
					}),
				),
			);
			return { ok: true as const };
		}),

	deletePublisher: librarianProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const publisher = await ctx.db.publisher.findUnique({
				where: { id: input.id },
				select: {
					id: true,
					_count: { select: { editions: true } },
				},
			});
			if (!publisher) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono wydawnictwa",
				});
			}
			if (publisher._count.editions > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `Wydawnictwo ma ${publisher._count.editions} wydań — nie można go usunąć`,
				});
			}
			await ctx.db.$transaction(async (tx) => {
				// Pusta lista usuwa powiązania i adresy, których nikt inny nie używa.
				await replacePublisherAddresses(tx, input.id, []);
				await tx.publisher.delete({ where: { id: input.id } });
			});
			return { ok: true as const };
		}),

	listUsers: librarianProcedure
		.input(paginationInput)
		.query(async ({ ctx, input }) => {
			const { page, pageSize, q } = input;
			const skip = (page - 1) * pageSize;

			const where: Prisma.UserWhereInput = q
				? {
						OR: [
							...(userSearchWhere(q).OR ?? []),
							{ phones: { some: { phone: { number: { contains: q } } } } },
							{ pesel: { contains: q } },
							{ addresses: { some: { address: addressSearchWhere(q) } } },
						],
					}
				: {};

			const [total, users] = await Promise.all([
				ctx.db.user.count({ where }),
				ctx.db.user.findMany({
					where,
					skip,
					take: pageSize,
					orderBy: personNameOrderBy(),
					select: {
						id: true,
						person: { select: personNameSelect },
						email: true,
						phones: userPhonesSelect,
						pesel: true,
						addresses: ownerAddressesSelect,
						roleId: true,
						active: true,
						createdAt: true,
						// Widok v_user_loan_stats: liczniki aktywnych i przeterminowanych.
						loanStats: { select: { activeLoans: true, overdueLoans: true } },
					},
				}),
			]);

			return {
				total,
				page,
				pageSize,
				currentUserId: ctx.session.user.id,
				items: users.map(({ loanStats, phones, ...u }) => ({
					...u,
					phones: phoneNumbers(phones),
					activeLoans: loanStats?.activeLoans ?? 0,
					overdueLoans: loanStats?.overdueLoans ?? 0,
				})),
			};
		}),

	setUserActive: librarianProcedure
		.input(z.object({ userId: z.string().min(1), active: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			if (input.userId === ctx.session.user.id) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Nie możesz zmienić statusu własnego konta",
				});
			}

			const user = await ctx.db.user.findUnique({
				where: { id: input.userId },
				select: { id: true, roleId: true },
			});
			if (!user) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono użytkownika",
				});
			}
			if (user.roleId !== "MEMBER") {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Można blokować tylko konta czytelników",
				});
			}

			await ctx.db.user.update({
				where: { id: user.id },
				data: { active: input.active },
			});
			return { ok: true as const };
		}),

	createMember: librarianProcedure
		.input(
			z.object({
				firstName: z.string().trim().min(1).max(100),
				middleName: optionalText(100).default(null),
				lastName: z.string().trim().min(1).max(100),
				email: z.string().trim().toLowerCase().email(),
				phones: phoneListSchema,
				pesel: z.string().transform(normalizePesel),
				addresses: userAddressListSchema,
				password: z.string().min(8).max(128),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (!isValidPesel(input.pesel)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "PESEL musi składać się z 11 cyfr",
				});
			}
			// Czytelnicy mają adresy w Polsce.
			const addresses = input.addresses.map((address) => ({
				...address,
				countryId: "PL",
			}));
			for (const address of addresses) assertAddress(address);

			const existing = await ctx.db.user.findUnique({
				where: { email: input.email },
				select: { id: true },
			});
			if (existing) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Konto z tym adresem e-mail już istnieje",
				});
			}

			// Publiczna rejestracja jest wyłączona (disableSignUp), więc konto
			// tworzymy przez wewnętrzny adapter Better Auth — tak jak robi to
			// /sign-up/email. createUser uruchamia databaseHooks (walidacja PESEL).
			const authCtx = await auth.$context;
			const hash = await authCtx.password.hash(input.password);

			// Osoba (imię, nazwisko) jest osobnym wierszem; createUser dostaje jej ID.
			// Adresy i telefony (osobne tabele) zapisujemy po utworzeniu konta.
			const { id: personId } = await ctx.db.person.create({
				data: {
					firstName: input.firstName,
					middleName: input.middleName,
					lastName: input.lastName,
				},
				select: { id: true },
			});
			const removePerson = () =>
				ctx.db.person.delete({ where: { id: personId } });

			let userId: string;
			try {
				const user = await authCtx.internalAdapter.createUser(
					{
						name: `${input.firstName} ${input.lastName}`,
						email: input.email,
						emailVerified: false,
						personId,
						pesel: input.pesel,
					},
					{ method: "email-password" },
				);
				userId = user.id;
			} catch (error) {
				await removePerson();
				if (error instanceof APIError) {
					throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
				}
				if (isUniqueViolation(error)) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message:
							"Konto z tym adresem e-mail lub numerem PESEL już istnieje",
					});
				}
				throw error;
			}

			try {
				await authCtx.internalAdapter.linkAccount({
					userId,
					providerId: "credential",
					accountId: userId,
					password: hash,
				});
				await ctx.db.$transaction(async (tx) => {
					await replaceUserAddresses(tx, userId, addresses);
					await replaceUserPhones(tx, userId, input.phones);
				});
			} catch (error) {
				// Bez konta credential lub adresu konto byłoby niepełne.
				// Usunięcie użytkownika kaskadowo usuwa konto oraz powiązania z adresami i telefonami.
				await ctx.db.user.delete({ where: { id: userId } });
				await removePerson();
				throw error;
			}

			return { ok: true as const, userId };
		}),

	findMemberByEmail: librarianProcedure
		.input(z.object({ email: z.string().trim().email() }))
		.query(async ({ ctx, input }) => {
			const user = await ctx.db.user.findUnique({
				where: { email: input.email },
				select: {
					id: true,
					email: true,
					person: { select: personNameSelect },
					active: true,
					roleId: true,
				},
			});
			return user;
		}),
});
