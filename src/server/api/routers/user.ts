import { z } from "zod";

import {
	assertAddress,
	ownerAddressesSelect,
	phoneListSchema,
	phoneNumbers,
	replaceUserAddresses,
	replaceUserPhones,
	userAddressListSchema,
	userPhonesSelect,
} from "~/server/api/address";
import { personNameSelect } from "~/server/api/person";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";

const requiredNamePart = z.string().trim().min(1).max(100);

const profileSelect = {
	id: true,
	email: true,
	person: { select: personNameSelect },
	phones: userPhonesSelect,
	pesel: true,
	addresses: ownerAddressesSelect,
	roleId: true,
	active: true,
	createdAt: true,
} as const;

/** Wypożyczenie z widoku v_member_loans w kształcie oczekiwanym przez /account. */
function mapLoan(loan: {
	loanId: string;
	startDate: Date;
	dueDate: Date;
	returnDate: Date | null;
	inventoryNumber: string;
	bookId: string;
	title: string;
}) {
	return {
		loanId: loan.loanId,
		startDate: loan.startDate,
		dueDate: loan.dueDate,
		returnDate: loan.returnDate,
		inventoryNumber: loan.inventoryNumber,
		book: { id: loan.bookId, title: loan.title },
	};
}

function derivedDisplayName(firstName: string, lastName: string) {
	return `${firstName} ${lastName}`.trim();
}

export const userRouter = createTRPCRouter({
	me: protectedProcedure.query(async ({ ctx }) => {
		const userId = ctx.session.user.id;

		const user = await ctx.db.user.findUniqueOrThrow({
			where: { id: userId },
			select: profileSelect,
		});

		// Widoki czytelnika zawężone do użytkownika wskazanego przez sesję.
		const [loans, loanHistory, reservations] = await Promise.all([
			ctx.db.vMemberLoans.findMany({
				where: { userId, isActive: true },
				orderBy: [{ dueDate: "asc" }, { loanId: "asc" }],
			}),
			ctx.db.vMemberLoans.findMany({
				where: { userId, isActive: false },
				orderBy: [{ returnDate: "desc" }, { loanId: "asc" }],
				take: 50,
			}),
			ctx.db.vMemberReservations.findMany({
				where: { userId, isPending: true },
				orderBy: [{ createdAt: "asc" }, { reservationId: "asc" }],
			}),
		]);

		return {
			user: { ...user, phones: phoneNumbers(user.phones) },
			loans: loans.map((loan) => ({
				...mapLoan(loan),
				isOverdue: loan.isOverdue,
			})),
			loanHistory: loanHistory.map(mapLoan),
			reservations: reservations.map((r) => ({
				reservationId: r.reservationId,
				createdAt: r.createdAt,
				queuePosition: r.queuePosition,
				book: { id: r.bookId, title: r.title },
			})),
		};
	}),

	updateProfile: protectedProcedure
		.input(
			z.object({
				firstName: requiredNamePart,
				/** Drugie imię (person.middle_name); pusty tekst = brak. */
				middleName: z
					.string()
					.trim()
					.max(100)
					.nullable()
					.default(null)
					.transform((value) => (value ? value : null)),
				lastName: requiredNamePart,
				phones: phoneListSchema,
				addresses: userAddressListSchema,
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Czytelnicy mają adresy w Polsce.
			const addresses = input.addresses.map((address) => ({
				...address,
				countryId: "PL",
			}));
			for (const address of addresses) assertAddress(address);
			const userId = ctx.session.user.id;
			return ctx.db.$transaction(async (tx) => {
				await tx.user.update({
					where: { id: userId },
					data: {
						person: {
							update: {
								firstName: input.firstName,
								middleName: input.middleName,
								lastName: input.lastName,
							},
						},
						name: derivedDisplayName(input.firstName, input.lastName),
					},
				});
				await replaceUserPhones(tx, userId, input.phones);
				await replaceUserAddresses(tx, userId, addresses);
				return tx.user.findUniqueOrThrow({
					where: { id: userId },
					select: profileSelect,
				});
			});
		}),
});
