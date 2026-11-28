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
	role: true,
	isActive: true,
	createdAt: true,
} as const;

/** Wypożyczenie z widoku v_member_loans w kształcie oczekiwanym przez /account. */
function mapLoan(loan: {
	loanId: string;
	loanedAt: Date;
	dueAt: Date;
	returnedAt: Date | null;
	inventoryNo: string;
	workId: string;
	title: string;
}) {
	return {
		id: loan.loanId,
		loanedAt: loan.loanedAt,
		dueAt: loan.dueAt,
		returnedAt: loan.returnedAt,
		inventoryNo: loan.inventoryNo,
		work: { id: loan.workId, title: loan.title },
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
			ctx.db.vMemberLoan.findMany({
				where: { userId, isActive: true },
				orderBy: [{ dueAt: "asc" }, { loanId: "asc" }],
			}),
			ctx.db.vMemberLoan.findMany({
				where: { userId, isActive: false },
				orderBy: [{ returnedAt: "desc" }, { loanId: "asc" }],
				take: 50,
			}),
			ctx.db.vMemberReservation.findMany({
				where: { userId, isPending: true },
				orderBy: [{ createdAt: "asc" }, { reservationId: "asc" }],
			}),
		]);

		return {
			user: { ...user, phones: phoneNumbers(user.phones) },
			loans: loans.map((loan) => ({
				...mapLoan(loan),
				overdue: loan.isOverdue,
			})),
			loanHistory: loanHistory.map(mapLoan),
			reservations: reservations.map((r) => ({
				id: r.reservationId,
				createdAt: r.createdAt,
				queuePosition: r.queuePosition,
				work: { id: r.workId, title: r.title },
			})),
		};
	}),

	updateProfile: protectedProcedure
		.input(
			z.object({
				firstName: requiredNamePart,
				lastName: requiredNamePart,
				phones: phoneListSchema,
				addresses: userAddressListSchema,
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Czytelnicy mają adresy w Polsce.
			const addresses = input.addresses.map((address) => ({
				...address,
				countryCode: "PL",
			}));
			for (const address of addresses) assertAddress(address);
			const userId = ctx.session.user.id;
			return ctx.db.$transaction(async (tx) => {
				await tx.user.update({
					where: { id: userId },
					data: {
						person: {
							update: { firstName: input.firstName, lastName: input.lastName },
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
