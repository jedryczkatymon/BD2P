import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { isUniqueViolation } from "~/lib/library-rules";
import {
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
} satisfies Prisma.Work$authorsArgs;

const authorDetailsSelect = {
	orderBy: { authorOrder: "asc" },
	include: {
		author: {
			select: {
				id: true,
				person: { select: personNameSelect },
				birthYear: true,
				country: { select: { code: true, name: true } },
			},
		},
	},
} satisfies Prisma.Work$authorsArgs;

const languageSelect = { select: { code: true, name: true } } as const;

function buildWorkWhere(input: {
	q?: string;
	authorId?: string;
	publisherId?: string;
	genreId?: string;
	languageCode?: string;
	authorCountryCode?: string;
	availableOnly?: boolean;
}): Prisma.WorkWhereInput {
	const where: Prisma.WorkWhereInput = {};
	const and: Prisma.WorkWhereInput[] = [];

	const q = input.q?.trim();
	if (q) {
		const editionOr: Prisma.EditionWhereInput[] = [
			{ isbn: { contains: q, mode: "insensitive" } },
			{
				publisher: {
					name: { contains: q, mode: "insensitive" },
				},
			},
		];
		const or: Prisma.WorkWhereInput[] = [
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
							name: { contains: q, mode: "insensitive" },
						},
					},
				},
			},
		];

		const year = Number(q);
		if (Number.isInteger(year) && year > 0) {
			// Rok powstania bywa przybliżony („ok. 1850”), więc dopasowanie częściowe.
			or.push({ originalYear: { contains: String(year) } });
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

	if (input.authorCountryCode) {
		and.push({
			authors: {
				some: { author: { countryCode: input.authorCountryCode } },
			},
		});
	}

	if (input.availableOnly) {
		// Widok v_work_availability: co najmniej jeden egzemplarz do wypożyczenia.
		and.push({ availability: { is: { isAvailable: true } } });
	}

	if (and.length > 0) {
		where.AND = and;
	}

	return where;
}

/** Liczniki z widoków v_edition_availability / v_work_availability. */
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
		loaned: c.onLoan,
		other: c.unavailable,
		total: c.totalCopies,
	};
}

export const workRouter = createTRPCRouter({
	filterOptions: publicProcedure.query(async ({ ctx }) => {
		const [authors, publishers, genres, countries, languages] =
			await Promise.all([
				ctx.db.author.findMany({
					select: { id: true, person: { select: personNameSelect } },
					orderBy: personNameOrderBy(),
				}),
				ctx.db.publisher.findMany({
					select: { id: true, name: true },
					orderBy: { name: "asc" },
				}),
				ctx.db.genre.findMany({
					select: { id: true, name: true },
					orderBy: { name: "asc" },
				}),
				ctx.db.country.findMany({
					select: { code: true, name: true },
					orderBy: { name: "asc" },
				}),
				ctx.db.language.findMany({
					select: { code: true, name: true },
					orderBy: { name: "asc" },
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
				authorCountryCode: optionalId,
				availableOnly: z.boolean().optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { page, pageSize } = input;
			const skip = (page - 1) * pageSize;
			const where = buildWorkWhere(input);

			const [total, works] = await Promise.all([
				ctx.db.work.count({ where }),
				ctx.db.work.findMany({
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

			const items = works.map((work) => ({
				id: work.id,
				title: work.title,
				originalTitle: work.originalTitle,
				originalYear: work.originalYear,
				authors: work.authors.map((wa) => wa.author),
				editionsCount: work.availability?.editionsCount ?? 0,
				availableCount: work.availability?.available ?? 0,
				totalCopies: work.availability?.totalCopies ?? 0,
			}));

			return { items, total, page, pageSize };
		}),

	byId: publicProcedure
		.input(z.object({ id: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const work = await ctx.db.work.findUnique({
				where: { id: input.id },
				include: {
					authors: authorDetailsSelect,
					originalLanguage: languageSelect,
					availability: true,
					genres: {
						include: {
							genre: { select: { id: true, name: true } },
						},
					},
					editions: {
						orderBy: [{ publicationYear: "desc" }, { isbn: "asc" }],
						include: {
							publisher: {
								select: {
									id: true,
									name: true,
									website: true,
									// Widok v_publisher_seat: miasto i kraj siedziby.
									seat: {
										select: {
											city: true,
											countryCode: true,
											countryName: true,
										},
									},
								},
							},
							language: languageSelect,
							coverType: { select: { id: true, name: true } },
							availability: true,
						},
					},
				},
			});

			if (!work) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono pozycji",
				});
			}

			return {
				id: work.id,
				title: work.title,
				originalTitle: work.originalTitle,
				description: work.description,
				originalYear: work.originalYear,
				originalLanguage: work.originalLanguage,
				authors: work.authors.map((wa) => wa.author),
				genres: work.genres.map((wc) => wc.genre),
				editions: work.editions.map((edition) => ({
					id: edition.id,
					isbn: edition.isbn,
					pageCount: edition.pageCount,
					publicationYear: edition.publicationYear,
					language: edition.language,
					coverType: edition.coverType,
					publisher: {
						id: edition.publisher.id,
						name: edition.publisher.name,
						website: edition.publisher.website,
						address: edition.publisher.seat
							? {
									city: edition.publisher.seat.city,
									country: {
										code: edition.publisher.seat.countryCode,
										name: edition.publisher.seat.countryName,
									},
								}
							: null,
					},
					copiesSummary: summarizeCopies(edition.availability),
				})),
				copiesSummary: summarizeCopies(work.availability),
			};
		}),

	myReservation: protectedProcedure
		.input(z.object({ workId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const reservation = await ctx.db.reservation.findFirst({
				where: {
					workId: input.workId,
					userId: ctx.session.user.id,
					status: "PENDING",
				},
				select: { id: true },
			});
			return reservation;
		}),

	reserve: protectedProcedure
		.input(z.object({ workId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;

			const user = await ctx.db.user.findUniqueOrThrow({
				where: { id: userId },
				select: { isActive: true },
			});

			if (!user.isActive) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Konto jest nieaktywne — nie możesz rezerwować książek",
				});
			}

			// Widok v_work_availability ma wiersz dla każdej istniejącej pozycji.
			const availability = await ctx.db.vWorkAvailability.findUnique({
				where: { workId: input.workId },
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
					workId: input.workId,
					userId,
					status: "PENDING",
				},
				select: { id: true },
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
						workId: input.workId,
						userId,
						status: "PENDING",
					},
					select: { id: true },
				});
			} catch (error) {
				// Wyścig dwóch zgłoszeń — odrzuca je indeks
				// reservation_one_pending_per_user_work w bazie.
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
		.input(z.object({ workId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const reservation = await ctx.db.reservation.findFirst({
				where: {
					workId: input.workId,
					userId: ctx.session.user.id,
					status: "PENDING",
				},
				select: { id: true },
			});

			if (!reservation) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Nie znaleziono aktywnej rezerwacji",
				});
			}

			await ctx.db.reservation.update({
				where: { id: reservation.id },
				data: { status: "CANCELLED", closedAt: new Date() },
			});

			return { ok: true as const };
		}),
});
