import { randomUUID } from "node:crypto";

import type pg from "pg";
import { describe, expect, it } from "vitest";

import {
	bookOfCopy,
	DATABASE_URL,
	insertBook,
	insertCopies,
	insertCopiesOfEdition,
	insertEdition,
	insertLoan,
	insertReservation,
	insertUser,
	pgErrorCode,
	withRollback,
} from "./helpers";

type ReservationRow = {
	status_id: string;
	closed_at: Date | null;
	created_at: Date;
};

async function reservationRow(
	client: pg.Client,
	reservationId: string,
): Promise<ReservationRow> {
	const { rows } = await client.query<ReservationRow>(
		`SELECT status_id, closed_at, created_at FROM reservation WHERE reservation_id = $1`,
		[reservationId],
	);
	const row = rows[0];
	if (!row) throw new Error("Brak rezerwacji");
	return row;
}

/** Czytelnik z oczekującą rezerwacją utworu, do którego należy egzemplarz. */
async function reservedCopy(client: pg.Client) {
	const [copyId] = await insertCopies(client);
	if (!copyId) throw new Error("Brak egzemplarza");
	const userId = await insertUser(client);
	const bookId = await bookOfCopy(client, copyId);
	const reservationId = await insertReservation(client, bookId, userId, {
		createdOffsetDays: -1,
	});
	return { copyId, userId, bookId, reservationId };
}

const setStatus = (client: pg.Client, reservationId: string, status: string) =>
	client.query(
		`UPDATE reservation SET status_id = $2 WHERE reservation_id = $1`,
		[reservationId, status],
	);

describe.skipIf(!DATABASE_URL)("cykl życia rezerwacji (wyzwalacze)", () => {
	it("nowa rezerwacja bez statusu otrzymuje status oczekujący", () =>
		withRollback(async (client) => {
			const { reservationId } = await reservedCopy(client);
			const row = await reservationRow(client, reservationId);
			expect(row.status_id).toBe("PENDING");
			expect(row.closed_at).toBeNull();
		}));

	it.each(["FULFILLED", "CANCELLED"])(
		"odrzuca nową rezerwację o statusie %s",
		(status) =>
			withRollback(async (client) => {
				const userId = await insertUser(client);
				const bookId = await insertBook(client);
				const code = await pgErrorCode(client, () =>
					client.query(
						`INSERT INTO reservation (book_id, user_id, status_id) VALUES ($1, $2, $3)`,
						[bookId, userId, status],
					),
				);
				expect(code).toBe("23514");
			}),
	);

	it("anulowanie ustawia datę zamknięcia", () =>
		withRollback(async (client) => {
			const { reservationId } = await reservedCopy(client);
			await setStatus(client, reservationId, "CANCELLED");
			const row = await reservationRow(client, reservationId);
			expect(row.status_id).toBe("CANCELLED");
			expect(row.closed_at).not.toBeNull();
		}));

	it("status końcowy nie może być zmieniony", () =>
		withRollback(async (client) => {
			const { reservationId } = await reservedCopy(client);
			await setStatus(client, reservationId, "CANCELLED");

			for (const status of ["PENDING", "FULFILLED"]) {
				expect(
					await pgErrorCode(client, () =>
						setStatus(client, reservationId, status),
					),
				).toBe("23514");
			}
			expect(
				await pgErrorCode(client, () =>
					client.query(
						`UPDATE reservation SET closed_at = closed_at + interval '1 day'
						 WHERE reservation_id = $1`,
						[reservationId],
					),
				),
			).toBe("23514");
		}));

	it("nie pozwala oznaczyć rezerwacji jako zrealizowanej bez wypożyczenia", () =>
		withRollback(async (client) => {
			const { reservationId } = await reservedCopy(client);
			expect(
				await pgErrorCode(client, () =>
					setStatus(client, reservationId, "FULFILLED"),
				),
			).toBe("23514");
		}));
});

describe.skipIf(!DATABASE_URL)("realizacja rezerwacji wypożyczeniem", () => {
	it("wypożyczenie wskazujące rezerwację realizuje ją z datą wypożyczenia", () =>
		withRollback(async (client) => {
			const { copyId, userId, reservationId } = await reservedCopy(client);
			const loanId = await insertLoan(client, copyId, userId, {
				reservationId,
			});

			const row = await reservationRow(client, reservationId);
			const { rows } = await client.query<{ start_date: Date }>(
				`SELECT start_date FROM loan WHERE loan_id = $1`,
				[loanId],
			);
			expect(row.status_id).toBe("FULFILLED");
			expect(row.closed_at).toEqual(rows[0]?.start_date);
		}));

	it("odrzuca wypożyczenie z rezerwacją innego czytelnika (złożony FK)", () =>
		withRollback(async (client) => {
			const { copyId, reservationId } = await reservedCopy(client);
			const otherUser = await insertUser(client);
			expect(
				await pgErrorCode(client, () =>
					insertLoan(client, copyId, otherUser, { reservationId }),
				),
			).toBe("23503");
		}));

	it("odrzuca wypożyczenie egzemplarza innego utworu niż zarezerwowany", () =>
		withRollback(async (client) => {
			const { userId, reservationId } = await reservedCopy(client);
			const [otherCopy] = await insertCopies(client);
			if (!otherCopy) throw new Error("Brak egzemplarza");
			expect(
				await pgErrorCode(client, () =>
					insertLoan(client, otherCopy, userId, { reservationId }),
				),
			).toBe("23514");
		}));

	it("odrzuca wypożyczenie dla rezerwacji anulowanej", () =>
		withRollback(async (client) => {
			const { copyId, userId, reservationId } = await reservedCopy(client);
			await setStatus(client, reservationId, "CANCELLED");
			expect(
				await pgErrorCode(client, () =>
					insertLoan(client, copyId, userId, { reservationId }),
				),
			).toBe("23514");
		}));

	it("rezerwację realizuje najwyżej jedno wypożyczenie (UNIQUE)", () =>
		withRollback(async (client) => {
			const { copyId, userId, bookId, reservationId } =
				await reservedCopy(client);
			await insertLoan(client, copyId, userId, {
				reservationId,
				returnDate: "now",
			});
			const editionId = await insertEdition(client, bookId);
			const [secondCopy] = await insertCopiesOfEdition(client, editionId);
			if (!secondCopy) throw new Error("Brak egzemplarza");
			expect(
				await pgErrorCode(client, () =>
					insertLoan(client, secondCopy, userId, { reservationId }),
				),
			).toBe("23505");
		}));

	it("nie pozwala zmienić powiązania ani usunąć wypożyczenia realizującego rezerwację", () =>
		withRollback(async (client) => {
			const { copyId, userId, reservationId } = await reservedCopy(client);
			const loanId = await insertLoan(client, copyId, userId, {
				reservationId,
			});

			expect(
				await pgErrorCode(client, () =>
					client.query(
						`UPDATE loan SET reservation_id = NULL WHERE loan_id = $1`,
						[loanId],
					),
				),
			).toBe("23514");
			expect(
				await pgErrorCode(client, () =>
					client.query(`DELETE FROM loan WHERE loan_id = $1`, [loanId]),
				),
			).toBe("23514");
		}));

	it("wypożyczenie bez rezerwacji można usunąć", () =>
		withRollback(async (client) => {
			const [copyId] = await insertCopies(client);
			if (!copyId) throw new Error("Brak egzemplarza");
			const userId = await insertUser(client);
			const loanId = await insertLoan(client, copyId, userId);
			expect(
				await pgErrorCode(client, () =>
					client.query(`DELETE FROM loan WHERE loan_id = $1`, [loanId]),
				),
			).toBeUndefined();
		}));
});

describe.skipIf(!DATABASE_URL)(
	"zgodność utworu przy zmianach katalogu (wyzwalacze)",
	() => {
		/** Zrealizowana rezerwacja: wypożyczenie egzemplarza zarezerwowanego utworu. */
		async function fulfilled(client: pg.Client) {
			const data = await reservedCopy(client);
			await insertLoan(client, data.copyId, data.userId, {
				reservationId: data.reservationId,
			});
			const otherBook = await insertBook(client, "Inny utwór");
			return { ...data, otherBook };
		}

		it("blokuje zmianę utworu zrealizowanej rezerwacji", () =>
			withRollback(async (client) => {
				const { reservationId, otherBook } = await fulfilled(client);
				expect(
					await pgErrorCode(client, () =>
						client.query(
							`UPDATE reservation SET book_id = $2 WHERE reservation_id = $1`,
							[reservationId, otherBook],
						),
					),
				).toBe("23514");
			}));

		it("blokuje przeniesienie egzemplarza do wydania innego utworu", () =>
			withRollback(async (client) => {
				const { copyId, otherBook } = await fulfilled(client);
				const otherEdition = await insertEdition(client, otherBook);
				expect(
					await pgErrorCode(client, () =>
						client.query(`UPDATE copy SET edition_id = $2 WHERE copy_id = $1`, [
							copyId,
							otherEdition,
						]),
					),
				).toBe("23514");
			}));

		it("blokuje przypisanie wydania do innego utworu", () =>
			withRollback(async (client) => {
				const { copyId, otherBook } = await fulfilled(client);
				expect(
					await pgErrorCode(client, () =>
						client.query(
							`UPDATE edition SET book_id = $2
							 WHERE id = (SELECT edition_id FROM copy WHERE copy_id = $1)`,
							[copyId, otherBook],
						),
					),
				).toBe("23514");
			}));

		it("dopuszcza zmianę wydania egzemplarza w obrębie tego samego utworu", () =>
			withRollback(async (client) => {
				const { copyId, bookId } = await fulfilled(client);
				const sameBookEdition = await insertEdition(client, bookId);
				expect(
					await pgErrorCode(client, () =>
						client.query(`UPDATE copy SET edition_id = $2 WHERE copy_id = $1`, [
							copyId,
							sameBookEdition,
						]),
					),
				).toBeUndefined();
			}));
	},
);

describe.skipIf(!DATABASE_URL)("stan techniczny egzemplarza (słownik)", () => {
	it("o dopuszczalności wypożyczenia decyduje tech_status.allows_loan", () =>
		withRollback(async (client) => {
			const state = `TEST_${randomUUID().slice(0, 8)}`;
			await client.query(
				`INSERT INTO tech_status (id, copy_state, allows_loan) VALUES ($1, $2, true)`,
				[state, `stan ${state}`],
			);
			const [copyId] = await insertCopies(client);
			if (!copyId) throw new Error("Brak egzemplarza");
			await client.query(
				`UPDATE copy SET status_technical_id = $2 WHERE copy_id = $1`,
				[copyId, state],
			);
			const userId = await insertUser(client);
			expect(
				await pgErrorCode(client, () => insertLoan(client, copyId, userId)),
			).toBeUndefined();
		}));
});
