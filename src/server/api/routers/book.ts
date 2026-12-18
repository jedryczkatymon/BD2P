import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { isUniqueViolation } from "~/lib/library-rules";
import {
	formatPersonName,
	personNameOrderBy,
	personNameSearch,
	personNameSelect,
} from "~/server/api/person";
import {
	createTRPCRouter,
	protectedProcedure,
	publicProcedure,
} from "~/server/api/trpc";
import type { Prisma } from "../../../../generated/prisma/client";

const pageSizeSchema = z.union([z.literal(50), z.literal(100), z.literal(200)]);

const optionalId = z
	.string()
	.trim()
	.optional()
	.transform((value) => (value ? value : undefined));

const authorSelect = {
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

const authorDetailsSelect = {
	orderBy: { authorOrder: "asc" },
	include: {
		author: {
			select: {
				id: true,
				person: { select: personNameSelect },
				birthYear: true,
				country: { select: { id: true, fullCountryName: true } },
			},
		},
	},
} satisfies Prisma.Book$authorsArgs;

const languageSelect = { select: { code: true, languageName: true } } as const;

function buildBookWhere(input: {
	q?: string;
	authorId?: string;
	publisherId?: string;
	genreId?: string;
	languageCode?: string;
	authorCountryId?: string;
	availableOnly?: boolean;
}): Prisma.BookWhereInput {
	const where: Prisma.BookWhereInput = {};
	const and: Prisma.BookWhereInput[] = [];

	const q = input.q?.trim();
	if (q) {
		const editionOr: Prisma.EditionWhereInput[] = [
			{ isbn: { contains: q, mode: "insensitive" } },
			{
				publisher: {
					publisherName: { contains: q, mode: "insensitive" },
				},
			},
		];
		const or: Prisma.BookWhereInput[] = [
			{ title: { contains: q, mode: "insensitive" } },
			{ originalTitle: { contains: q, mode: "insensitive" } },
			{
				authors: {
					some: {
						author: { OR: personNameSearch(q) },
					},
				},
			},
			{
				genres: {
					some: {
						genre: {
							genreName: { contains: q, mode: "insensitive" },
						},
					},
				},
			},
		];

		const year = Number(q);
		if (Number.isInteger(year) && year > 0) {
			// Rok powstania bywa przybliżony („ok. 1850”), więc dopasowanie częściowe.
			or.push({ originalPublishDate: { contains: String(year) } });
			editionOr.push({ publicationYear: year });
		}

		or.push({ editions: { some: { OR: editionOr } } });
		and.push({ OR: or });
	}

	if (input.authorId) {
		and.push({
			authors: { some: { authorId: input.authorId } },
		});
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

	if (input.languageCode) {
		and.push({
			editions: { some: { languageCode: input.languageCode } },
		});
	}

	if (input.authorCountryId) {
		and.push({
			authors: {
				some: { author: { countryId: input.authorCountryId } },
			},
		});
	}

	if (input.availableOnly) {
		// Widok v_book_availability: co najmniej jeden egzemplarz do wypożyczenia.
		and.push({ availability: { is: { isAvailable: true } } });
	}

	if (and.length > 0) {
		where.AND = and;
	}

	return where;
}

/** Liczniki z widoków v_edition_availability / v_book_availability. */
type AvailabilityCounts = {
	totalCopies: number;
	available: number;
	onLoan: number;
	unavailable: number;
};

const EMPTY_AVAILABILITY: AvailabilityCounts = {
	totalCopies: 0,
	available: 0,
	onLoan: 0,
	unavailable: 0,
};

function summarizeCopies(counts: AvailabilityCounts | null) {
	const c = counts ?? EMPTY_AVAILABILITY;
	return {
		available: c.available,
		onLoan: c.onLoan,
		unavailable: c.unavailable,
		totalCopies: c.totalCopies,
	};
}

export const bookRouter = createTRPCRouter({
	filterOptions: publicProcedure.query(async ({ ctx }) => {
		const [authors, publishers, genres, countries, languages] =
			await Promise.all([
				ctx.db.author.findMany({
					select: { id: true, person: { select: personNameSelect } },
					orderBy: personNameOrderBy(),
				}),
				ctx.db.publisher.findMany({
					select: { id: true, publisherName: true },
					orderBy: { publisherName: "asc" },
				}),
				ctx.db.genre.findMany({
					select: { id: true, genreName: true },
					orderBy: { genreName: "asc" },
				}),
				ctx.db.country.findMany({
					select: { id: true, fullCountryName: true },
					orderBy: { fullCountryName: "asc" },
				}),
				ctx.db.language.findMany({
					select: { code: true, languageName: true },
					orderBy: { languageName: "asc" },
				}),
			]);

		return { authors, publishers, genres, countries, languages };
	}),

	list: publicProcedure
		.input(
			z.object({
				page: z.number().int().min(1).default(1),
				pageSize: pageSizeSchema.default(50),
				q: z.string().trim().max(200).optional(),
				authorId: optionalId,
				publisherId: optionalId,
				genreId: optionalId,
				languageCode: optionalId,
				authorCountryId: optionalId,
				availableOnly: z.boolean().optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { page, pageSize } = input;
			const skip = (page - 1) * pageSize;
			const where = buildBookWhere(input);

			const [total, books] = await Promise.all([
				ctx.db.book.count({ where }),
				ctx.db.book.findMany({
					where,
					skip,
					take: pageSize,
					orderBy: { title: "asc" },
					include: {
						authors: authorSelect,
						availability: true,
					},
				}),
			]);

			const items = books.map((book) => ({
				id: book.id,
				title: book.title,
				originalTitle: book.originalTitle,
				originalPublishDate: book.originalPublishDate,
				authors: book.authors.map((ba) => ba.author),
				editionsCount: book.availability?.editionsCount ?? 0,
				availableCount: book.availability?.available ?? 0,
				totalCopies: book.availability?.totalCopies ?? 0,
			}));

			return { items, total, page, pageSize };
		}),

	byId: publicProcedure
		.input(z.object({ id: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const book = await ctx.db.book.findUnique({
				where: { id: input.id },
				include: {
					authors: authorDetailsSelect,
					originalLanguage: languageSelect,
					countryOrigin: { select: { id: true, fullCountryName: true } },
					availability: true,
					genres: {
						include: {
							genre: { select: { id: true, genreName: true } },
						},
					},
					editions: {
						orderBy: [{ publicationYear: "desc" }, { isbn: "asc" }],
						include: {
							publisher: {
								select: {
									id: true,
									publisherName: true,
									website: true,
									// Widok v_publisher_seat: miasto i kraj siedziby.
									seat: {
										select: {
											city: true,
											countryId: true,
											fullCountryName: true,
										},
									},
								},
							},
							language: languageSelect,
							cover: { select: { id: true, coverType: true } },
							translator: {
								select: { firstName: true, middleName: true, lastName: true },
							},
							availability: true,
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
					translator: edition.translator
						? formatPersonName(edition.translator)
						: null,
					publisher: {
						id: edition.publisher.id,
						publisherName: edition.publisher.publisherName,
						website: edition.publisher.website,
						address: edition.publisher.seat
							? {
									city: edition.publisher.seat.city,
									country: {
										id: edition.publisher.seat.countryId,
										fullCountryName: edition.publisher.seat.fullCountryName,
									},
								}
							: null,
					},
					copiesSummary: summarizeCopies(edition.availability),
				})),
				copiesSummary: summarizeCopies(book.availability),
			};
		}),

	myReservation: protectedProcedure
		.input(z.object({ bookId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const reservation = await ctx.db.reservation.findFirst({
				where: {
					bookId: input.bookId,
					userId: ctx.session.user.id,
					statusId: "PENDING",
				},
				select: { reservationId: true },
			});
			return reservation;
		}),

	reserve: protectedProcedure
		.input(z.object({ bookId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;

			const user = await ctx.db.user.findUniqueOrThrow({
				where: { id: userId },
				select: { active: true },
			});

			if (!user.active) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Konto jest nieaktywne — nie możesz rezerwować książek",
				});
			}

			// Widok v_book_availability ma wiersz dla każdej istniejącej pozycji.
			const availability = await ctx.db.vBookAvailability.findUnique({
				where: { bookId: input.bookId },
				select: { available: true },
			});

			if (!availability) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono pozycji",
				});
			}

			if (availability.available > 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Rezerwacja możliwa tylko, gdy brak dostępnych egzemplarzy",
				});
			}

			const existing = await ctx.db.reservation.findFirst({
				where: {
					bookId: input.bookId,
					userId,
					statusId: "PENDING",
				},
				select: { reservationId: true },
			});

			if (existing) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Masz już aktywną rezerwację tej pozycji",
				});
			}

			try {
				return await ctx.db.reservation.create({
					data: {
						bookId: input.bookId,
						userId,
						statusId: "PENDING",
					},
					select: { reservationId: true },
				});
			} catch (error) {
				// Wyścig dwóch zgłoszeń — odrzuca je indeks
				// reservation_one_pending_per_user_book w bazie.
				if (isUniqueViolation(error)) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Masz już aktywną rezerwację tej pozycji",
					});
				}
				throw error;
			}
		}),

	cancelReservation: protectedProcedure
		.input(z.object({ bookId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const reservation = await ctx.db.reservation.findFirst({
				where: {
					bookId: input.bookId,
					userId: ctx.session.user.id,
					statusId: "PENDING",
				},
				select: { reservationId: true },
			});

			if (!reservation) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono aktywnej rezerwacji",
				});
			}

			await ctx.db.reservation.update({
				where: { reservationId: reservation.reservationId },
				data: { statusId: "CANCELLED", closedAt: new Date() },
			});

			return { ok: true as const };
		}),
});
