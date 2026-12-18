import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	callerFor,
	closeConnections,
	expectTrpcError,
	LOCAL_DB,
	memberInput,
	newTag,
	purgeTagged,
	randomIsbn,
	type SessionUser,
	seedUser,
	sql,
} from "./helpers";

const tag = newTag();
const COPIES = 7;

afterAll(async () => {
	if (!LOCAL_DB) return;
	await purgeTagged(tag);
	await closeConnections();
});

describe.skipIf(!LOCAL_DB)(
	"wypożyczenia, zwroty i rezerwacje",
	{ timeout: 60_000 },
	() => {
		let lib: ReturnType<typeof callerFor>;
		let memberA: SessionUser;
		let memberB: SessionUser;
		let emailA: string;
		let bookId: string;
		let emptyBookId: string;
		const copies: { copyId: string; inventoryNumber: string }[] = [];
		const loans: Record<string, string> = {};
		const reservations: Record<string, string> = {};

		const asA = () => callerFor(memberA);
		const asB = () => callerFor(memberB);

		async function setAllCopies(
			statusTechnicalId: "AVAILABLE" | "LOST" | "MAINTENANCE",
		) {
			for (const copy of copies) {
				await lib.librarian.updateCopyStatus({
					copyId: copy.copyId,
					statusTechnicalId,
				});
			}
		}

		async function reservationRow(id: string) {
			const [row] = await sql<{ status_id: string; closed_at: Date | null }>(
				"SELECT status_id, closed_at FROM reservation WHERE reservation_id = $1",
				[id],
			);
			return row;
		}

		beforeAll(async () => {
			lib = callerFor(await seedUser("bibliotekarz1@example.com"));
			const a = memberInput(tag, "a");
			const b = memberInput(tag, "b");
			emailA = a.email;
			const createdA = await lib.librarian.createMember(a);
			const createdB = await lib.librarian.createMember(b);
			memberA = { id: createdA.userId, roleId: "MEMBER" };
			memberB = { id: createdB.userId, roleId: "MEMBER" };

			const [cover] = await lib.librarian.listCovers();
			if (!cover) throw new Error("brak typów okładek w danych testowych");
			const base = {
				originalTitle: null,
				description: null,
				originalPublishDate: null,
				originalLanguageCode: "pol",
				countryOriginId: null,
				authors: "",
				genreIds: [],
			};
			bookId = (
				await lib.librarian.createBook({ ...base, title: `${tag} Obieg` })
			).id;
			emptyBookId = (
				await lib.librarian.createBook({ ...base, title: `${tag} Bez wydań` })
			).id;
			const edition = await lib.librarian.createEdition({
				bookId,
				isbn: randomIsbn(),
				pageCount: 200,
				publicationYear: 2019,
				languageCode: "pol",
				coverTypeId: cover.id,
				publisherName: `${tag} Wydawca`,
				translatorName: null,
			});
			for (let i = 0; i < COPIES; i++) {
				const copy = await lib.librarian.addCopy({
					editionId: edition.id,
					inventoryNumber: `${tag}-${i}`,
				});
				copies.push({
					copyId: copy.copyId,
					inventoryNumber: copy.inventoryNumber,
				});
			}
		}, 60_000);

		const copy = (i: number) => {
			const c = copies[i];
			if (!c) throw new Error(`brak egzemplarza ${i}`);
			return c;
		};

		it("createLoan po e-mailu i numerze inwentarzowym, termin 14 dni", async () => {
			const result = await lib.librarian.createLoan({
				userEmail: emailA,
				inventoryNumber: copy(0).inventoryNumber,
			});
			loans.first = result.loanId;
			const [row] = await sql<{
				reservation_id: string | null;
				user_id: string;
				days: number;
			}>(
				`SELECT reservation_id, user_id,
			        (extract(epoch FROM due_date - start_date) / 86400)::int AS days
			 FROM loan WHERE loan_id = $1`,
				[result.loanId],
			);
			expect(row).toEqual({
				reservation_id: null,
				user_id: memberA.id,
				days: 14,
			});

			const active = await lib.librarian.listActiveLoans({ q: emailA });
			expect(active.items).toHaveLength(1);
			expect(active.items[0]).toMatchObject({
				loanId: result.loanId,
				inventoryNumber: copy(0).inventoryNumber,
				isOverdue: false,
				user: { id: memberA.id, email: emailA },
				book: { id: bookId },
			});
			const edition = await lib.librarian.getEditionWithCopies({
				id: (active.items[0]?.edition.id as string) ?? "",
			});
			expect(
				edition.copies.find((c) => c.copyId === copy(0).copyId)?.onLoan,
			).toBe(true);
		});

		it("wypożyczony egzemplarz: drugie wypożyczenie i zmiana stanu odrzucone", async () => {
			await expectTrpcError(
				lib.librarian.createLoan({
					userId: memberB.id,
					copyId: copy(0).copyId,
				}),
				"BAD_REQUEST",
				"aktywne wypożyczenie",
			);
			await expectTrpcError(
				lib.librarian.updateCopyStatus({
					copyId: copy(0).copyId,
					statusTechnicalId: "LOST",
				}),
				"BAD_REQUEST",
				"zarejestruj zwrot",
			);
		});

		it("egzemplarz w złym stanie technicznym nie jest wypożyczany", async () => {
			await lib.librarian.updateCopyStatus({
				copyId: copy(6).copyId,
				statusTechnicalId: "LOST",
			});
			await expectTrpcError(
				lib.librarian.createLoan({
					userId: memberB.id,
					copyId: copy(6).copyId,
				}),
				"BAD_REQUEST",
				"nie jest dostępny",
			);
			await lib.librarian.updateCopyStatus({
				copyId: copy(6).copyId,
				statusTechnicalId: "AVAILABLE",
			});
		});

		it("createLoan: brak lub błędne dane wejściowe", async () => {
			await expectTrpcError(
				lib.librarian.createLoan({ copyId: copy(1).copyId }),
				"BAD_REQUEST",
				"Podaj identyfikator lub e-mail",
			);
			await expectTrpcError(
				lib.librarian.createLoan({ userId: memberA.id }),
				"BAD_REQUEST",
				"Podaj ID egzemplarza",
			);
			await expectTrpcError(
				lib.librarian.createLoan({
					userEmail: `${tag}nikt@example.test`,
					copyId: copy(1).copyId,
				}),
				"NOT_FOUND",
			);
			await expectTrpcError(
				lib.librarian.createLoan({
					userId: memberA.id,
					inventoryNumber: `${tag}-brak`,
				}),
				"NOT_FOUND",
			);
			await expectTrpcError(
				lib.librarian.createLoan({
					userId: randomUUID(),
					copyId: copy(1).copyId,
				}),
				"NOT_FOUND",
				"czytelnika",
			);
			await expectTrpcError(
				lib.librarian.createLoan({ userId: memberA.id, copyId: randomUUID() }),
				"NOT_FOUND",
				"egzemplarza",
			);
		});

		it("returnLoan: zwrot, ponowny zwrot, historia, blokada usunięcia egzemplarza", async () => {
			await lib.librarian.returnLoan({ loanId: loans.first as string });
			await expectTrpcError(
				lib.librarian.returnLoan({ loanId: loans.first as string }),
				"BAD_REQUEST",
				"już zwrócone",
			);
			await expectTrpcError(
				lib.librarian.returnLoan({ loanId: randomUUID() }),
				"NOT_FOUND",
			);
			const history = await lib.librarian.listLoanHistory({ q: emailA });
			expect(history.items.map((l) => l.loanId)).toContain(loans.first);
			expect(history.items[0]?.returnDate).toBeInstanceOf(Date);
			const active = await lib.librarian.listActiveLoans({ q: emailA });
			expect(active.total).toBe(0);
			await expectTrpcError(
				lib.librarian.deleteCopy({ copyId: copy(0).copyId }),
				"BAD_REQUEST",
				"historię wypożyczeń",
			);
		});

		it("limit pięciu aktywnych wypożyczeń", async () => {
			const ids: string[] = [];
			for (let i = 0; i < 5; i++) {
				ids.push(
					(
						await lib.librarian.createLoan({
							userId: memberA.id,
							copyId: copy(i).copyId,
						})
					).loanId,
				);
			}
			await expectTrpcError(
				lib.librarian.createLoan({
					userId: memberA.id,
					copyId: copy(5).copyId,
				}),
				"BAD_REQUEST",
				"Limit aktywnych wypożyczeń (5)",
			);
			const me = await asA().user.me();
			expect(me.loans).toHaveLength(5);
			for (const id of ids) await lib.librarian.returnLoan({ loanId: id });
			expect((await asA().user.me()).loanHistory.length).toBe(6);
		});

		it("przeterminowane wypożyczenie blokuje kolejne i trafia do filtra", async () => {
			const [row] = await sql<{ loan_id: string }>(
				`INSERT INTO loan (user_id, copy_id, start_date, due_date)
			 VALUES ($1, $2, (now() AT TIME ZONE 'UTC') - interval '30 days',
			                 (now() AT TIME ZONE 'UTC') - interval '16 days')
			 RETURNING loan_id`,
				[memberB.id, copy(5).copyId],
			);
			const overdueId = row?.loan_id as string;
			await expectTrpcError(
				lib.librarian.createLoan({
					userId: memberB.id,
					copyId: copy(6).copyId,
				}),
				"BAD_REQUEST",
				"przeterminowane",
			);
			const overdue = await lib.librarian.listActiveLoans({
				overdueOnly: true,
				q: tag,
			});
			expect(overdue.items.map((l) => l.loanId)).toEqual([overdueId]);
			expect(overdue.items[0]?.isOverdue).toBe(true);
			expect(overdue.overdueTotal).toBeGreaterThanOrEqual(1);
			const me = await asB().user.me();
			expect(me.loans[0]?.isOverdue).toBe(true);
			await lib.librarian.returnLoan({ loanId: overdueId });
		});

		it("nieaktywne konto nie może wypożyczać ani rezerwować", async () => {
			await lib.librarian.setUserActive({
				userId: memberB.id,
				active: false,
			});
			await expectTrpcError(
				lib.librarian.createLoan({
					userId: memberB.id,
					copyId: copy(6).copyId,
				}),
				"FORBIDDEN",
				"nieaktywne",
			);
			await expectTrpcError(
				asB().book.reserve({ bookId: emptyBookId }),
				"FORBIDDEN",
				"nieaktywne",
			);
			await lib.librarian.setUserActive({ userId: memberB.id, active: true });
		});

		it("reserve: tylko przy braku dostępnych egzemplarzy, bez duplikatów", async () => {
			await expectTrpcError(
				asA().book.reserve({ bookId }),
				"BAD_REQUEST",
				"brak dostępnych egzemplarzy",
			);
			await expectTrpcError(
				asA().book.reserve({ bookId: randomUUID() }),
				"NOT_FOUND",
			);

			await setAllCopies("MAINTENANCE");
			const created = await asA().book.reserve({ bookId });
			reservations.a1 = created.reservationId;
			expect(await reservationRow(created.reservationId)).toEqual({
				status_id: "PENDING",
				closed_at: null,
			});
			await expectTrpcError(
				asA().book.reserve({ bookId }),
				"BAD_REQUEST",
				"Masz już aktywną rezerwację",
			);
			expect(await asA().book.myReservation({ bookId })).toEqual({
				reservationId: created.reservationId,
			});
			expect(await asB().book.myReservation({ bookId })).toBeNull();

			reservations.b1 = (await asB().book.reserve({ bookId })).reservationId;
			const queue = await lib.librarian.listActiveReservations({ q: tag });
			expect(
				queue.items.map((r) => [
					r.reservationId,
					r.queuePosition,
					r.readyToFulfill,
				]),
			).toEqual([
				[reservations.a1, 1, false],
				[reservations.b1, 2, false],
			]);
			const me = await asA().user.me();
			expect(me.reservations).toEqual([
				expect.objectContaining({
					reservationId: reservations.a1,
					queuePosition: 1,
				}),
			]);
		});

		it("book.cancelReservation: anulowanie własnej rezerwacji", async () => {
			await asA().book.cancelReservation({ bookId });
			const row = await reservationRow(reservations.a1 as string);
			expect(row?.status_id).toBe("CANCELLED");
			expect(row?.closed_at).toBeInstanceOf(Date);
			await expectTrpcError(
				asA().book.cancelReservation({ bookId }),
				"NOT_FOUND",
			);
			expect(await asA().book.myReservation({ bookId })).toBeNull();
		});

		it("librarian.cancelReservation: anulowanie przez bibliotekarza", async () => {
			const created = await asA().book.reserve({ bookId });
			await lib.librarian.cancelReservation({
				reservationId: created.reservationId,
			});
			expect((await reservationRow(created.reservationId))?.status_id).toBe(
				"CANCELLED",
			);
			await expectTrpcError(
				lib.librarian.cancelReservation({
					reservationId: created.reservationId,
				}),
				"BAD_REQUEST",
				"nie jest aktywna",
			);
			await expectTrpcError(
				lib.librarian.cancelReservation({ reservationId: randomUUID() }),
				"NOT_FOUND",
			);
		});

		it("fulfillReservation: wypożyczenie z reservation_id, status nadaje wyzwalacz", async () => {
			const id = reservations.b1 as string;
			await expectTrpcError(
				lib.librarian.fulfillReservation({ reservationId: id }),
				"BAD_REQUEST",
				"Brak dostępnego egzemplarza",
			);
			await lib.librarian.updateCopyStatus({
				copyId: copy(1).copyId,
				statusTechnicalId: "AVAILABLE",
			});
			const queue = await lib.librarian.listActiveReservations({ q: tag });
			expect(
				queue.items.find((r) => r.reservationId === id)?.readyToFulfill,
			).toBe(true);

			const result = await lib.librarian.fulfillReservation({
				reservationId: id,
			});
			loans.fulfilled = result.loanId;
			const [row] = await sql<{
				reservation_id: string;
				copy_id: string;
				status_id: string;
				same_time: boolean;
			}>(
				`SELECT l.reservation_id, l.copy_id, r.status_id, r.closed_at = l.start_date AS same_time
			 FROM loan l JOIN reservation r ON r.reservation_id = l.reservation_id
			 WHERE l.loan_id = $1`,
				[result.loanId],
			);
			expect(row).toEqual({
				reservation_id: id,
				copy_id: copy(1).copyId,
				status_id: "FULFILLED",
				same_time: true,
			});
			await expectTrpcError(
				lib.librarian.fulfillReservation({ reservationId: id }),
				"BAD_REQUEST",
				"nie jest aktywna",
			);
			await expectTrpcError(
				lib.librarian.fulfillReservation({ reservationId: randomUUID() }),
				"NOT_FOUND",
			);
		});

		it("zwykłe wypożyczenie zarezerwowanej pozycji realizuje rezerwację", async () => {
			const created = await asA().book.reserve({ bookId });
			await lib.librarian.updateCopyStatus({
				copyId: copy(2).copyId,
				statusTechnicalId: "AVAILABLE",
			});
			const loan = await lib.librarian.createLoan({
				userId: memberA.id,
				copyId: copy(2).copyId,
			});
			const [row] = await sql<{ reservation_id: string | null }>(
				"SELECT reservation_id FROM loan WHERE loan_id = $1",
				[loan.loanId],
			);
			expect(row?.reservation_id).toBe(created.reservationId);
			expect((await reservationRow(created.reservationId))?.status_id).toBe(
				"FULFILLED",
			);
			// Zwrot wypożyczenia powiązanego z rezerwacją jest dozwolony.
			await lib.librarian.returnLoan({ loanId: loan.loanId });
			await lib.librarian.returnLoan({ loanId: loans.fulfilled as string });
		});

		it("historia rezerwacji z filtrem statusu", async () => {
			const fulfilled = await lib.librarian.listReservationHistory({
				q: tag,
				statusId: "FULFILLED",
			});
			expect(fulfilled.items).toHaveLength(2);
			expect(fulfilled.items.every((r) => r.statusId === "FULFILLED")).toBe(
				true,
			);
			const cancelled = await lib.librarian.listReservationHistory({
				q: tag,
				statusId: "CANCELLED",
			});
			expect(cancelled.items).toHaveLength(2);
			const all = await lib.librarian.listReservationHistory({ q: tag });
			expect(all.total).toBe(4);
			expect(all.items.every((r) => r.closedAt instanceof Date)).toBe(true);
			const pending = await lib.librarian.listActiveReservations({ q: tag });
			expect(pending.total).toBe(0);
		});

		it("pozycji z oczekującą rezerwacją nie można usunąć", async () => {
			// Pozycja bez wydań nie ma dostępnych egzemplarzy — można ją rezerwować.
			await asA().book.reserve({ bookId: emptyBookId });
			await expectTrpcError(
				lib.librarian.deleteBook({ bookId: emptyBookId }),
				"BAD_REQUEST",
				"aktywne rezerwacje",
			);
			await asA().book.cancelReservation({ bookId: emptyBookId });
			await lib.librarian.deleteBook({ bookId: emptyBookId });
		});
	},
);
