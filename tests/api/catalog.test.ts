import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	callerFor,
	closeConnections,
	expectTrpcError,
	LOCAL_DB,
	MAIN_ADDRESS,
	newTag,
	purgeTagged,
	randomIsbn,
	type SessionUser,
	seedUser,
	sql,
} from "./helpers";

const tag = newTag();
const publicApi = callerFor(null);

afterAll(async () => {
	if (!LOCAL_DB) return;
	await purgeTagged(tag);
	await closeConnections();
});

describe.skipIf(!LOCAL_DB)(
	"katalog publiczny (book.*)",
	{ timeout: 60_000 },
	() => {
		it("filterOptions zwraca słowniki do filtrów", async () => {
			const options = await publicApi.book.filterOptions();
			expect(options.authors.length).toBeGreaterThan(0);
			expect(options.publishers.length).toBeGreaterThan(0);
			expect(options.genres.length).toBeGreaterThan(0);
			expect(options.countries.some((c) => c.id === "PL")).toBe(true);
			expect(options.languages.some((l) => l.code === "pol")).toBe(true);
		});

		it("list: stronicowanie i sortowanie po tytule", async () => {
			const [total] = await sql<{ n: number }>(
				"SELECT count(*)::int AS n FROM book",
			);
			const page1 = await publicApi.book.list({ page: 1, pageSize: 50 });
			const page2 = await publicApi.book.list({ page: 2, pageSize: 50 });
			expect(page1.total).toBe(total?.n);
			expect(page1.items).toHaveLength(50);
			// Kolejność według kolacji bazy (ORDER BY title).
			const expected = await sql<{ title: string }>(
				"SELECT title FROM book ORDER BY title LIMIT 50",
			);
			expect(page1.items.map((i) => i.title)).toEqual(
				expected.map((r) => r.title),
			);
			expect(page2.items[0]?.id).not.toBe(page1.items[0]?.id);
			const big = await publicApi.book.list({ page: 1, pageSize: 200 });
			expect(big.items.length).toBe(Math.min(200, page1.total));
		});

		it("list: niedozwolony rozmiar strony jest odrzucany", async () => {
			await expectTrpcError(
				publicApi.book.list({ page: 1, pageSize: 10 as 50 }),
				"BAD_REQUEST",
			);
		});

		it("list: wyszukiwanie tekstowe i filtry", async () => {
			const [book] = await sql<{ id: string; title: string }>(
				"SELECT id, title FROM book ORDER BY title LIMIT 1 OFFSET 10",
			);
			if (!book) throw new Error("brak danych testowych");
			const fragment = book.title.slice(0, Math.min(8, book.title.length));
			const byText = await publicApi.book.list({ q: fragment.toUpperCase() });
			expect(byText.items.map((i) => i.id)).toContain(book.id);

			const options = await publicApi.book.filterOptions();
			const genre = options.genres[0];
			const author = options.authors[0];
			if (!genre || !author) throw new Error("brak danych testowych");

			const byGenre = await publicApi.book.list({
				genreId: genre.id,
				pageSize: 200,
			});
			const [genreCount] = await sql<{ n: number }>(
				"SELECT count(DISTINCT book_id)::int AS n FROM book_genre WHERE genre_id = $1",
				[genre.id],
			);
			expect(byGenre.total).toBe(genreCount?.n);

			const byAuthor = await publicApi.book.list({
				authorId: author.id,
				pageSize: 200,
			});
			for (const item of byAuthor.items) {
				expect(item.authors.map((a) => a.id)).toContain(author.id);
			}

			const byLanguage = await publicApi.book.list({ languageCode: "pol" });
			const [langCount] = await sql<{ n: number }>(
				"SELECT count(DISTINCT book_id)::int AS n FROM edition WHERE language_code = 'pol'",
			);
			expect(byLanguage.total).toBe(langCount?.n);

			const byCountry = await publicApi.book.list({ authorCountryId: "PL" });
			const [countryCount] = await sql<{ n: number }>(
				`SELECT count(DISTINCT ba.book_id)::int AS n FROM book_author ba
			 JOIN author a ON a.id = ba.author_id WHERE a.country_id = 'PL'`,
			);
			expect(byCountry.total).toBe(countryCount?.n);

			const available = await publicApi.book.list({
				availableOnly: true,
				pageSize: 200,
			});
			const [availableCount] = await sql<{ n: number }>(
				"SELECT count(*)::int AS n FROM v_book_availability WHERE is_available",
			);
			expect(available.total).toBe(availableCount?.n);
			for (const item of available.items) {
				expect(item.availableCount).toBeGreaterThan(0);
			}

			const byYear = await publicApi.book.list({ q: "2010" });
			expect(byYear.total).toBeGreaterThan(0);
		});

		it("byId: szczegóły pozycji i liczniki z widoków", async () => {
			const [book] = await sql<{ id: string }>(
				`SELECT b.id FROM book b WHERE EXISTS (SELECT 1 FROM edition e WHERE e.book_id = b.id)
			 ORDER BY b.title LIMIT 1`,
			);
			if (!book) throw new Error("brak danych testowych");
			const details = await publicApi.book.byId({ id: book.id });
			const [counts] = await sql<{ total: number; available: number }>(
				"SELECT total_copies AS total, available FROM v_book_availability WHERE book_id = $1",
				[book.id],
			);
			expect(details.editions.length).toBeGreaterThan(0);
			expect(details.copiesSummary.totalCopies).toBe(counts?.total);
			expect(details.copiesSummary.available).toBe(counts?.available);
			expect(details.originalLanguage?.code).toMatch(/^[a-z]{3}$/);
		});

		it("byId: nieistniejąca pozycja zwraca NOT_FOUND", async () => {
			await expectTrpcError(
				publicApi.book.byId({ id: randomUUID() }),
				"NOT_FOUND",
				"Nie znaleziono pozycji",
			);
		});
	},
);

describe.skipIf(!LOCAL_DB)(
	"zarządzanie katalogiem (librarian.*)",
	{ timeout: 60_000 },
	() => {
		let librarian: SessionUser;
		let api: ReturnType<typeof callerFor>;

		const ids = {
			genre: "",
			cover: "",
			author: "",
			publisher: "",
			book: "",
			edition: "",
			copy1: "",
			copy2: "",
		};
		const publisherName = `${tag} Wydawnictwo`;
		const isbn = randomIsbn();

		beforeAll(async () => {
			librarian = await seedUser("bibliotekarz1@example.com");
			api = callerFor(librarian);
		});

		it("gatunki: utworzenie, duplikat, zmiana nazwy, lista", async () => {
			const genre = await api.librarian.createGenre({
				genreName: `${tag} gatunek`,
			});
			ids.genre = genre.id;
			await expectTrpcError(
				api.librarian.createGenre({ genreName: `${tag} GATUNEK` }),
				"BAD_REQUEST",
				"już istnieje",
			);
			await api.librarian.renameGenre({
				id: genre.id,
				genreName: `${tag} gatunek 2`,
			});
			await expectTrpcError(
				api.librarian.renameGenre({
					id: randomUUID(),
					genreName: `${tag} x`,
				}),
				"NOT_FOUND",
			);
			const genres = await api.librarian.listGenres();
			expect(genres.find((g) => g.id === genre.id)).toEqual({
				id: genre.id,
				genreName: `${tag} gatunek 2`,
				booksCount: 0,
			});
		});

		it("typy okładek: utworzenie, duplikat, zmiana nazwy, lista", async () => {
			const cover = await api.librarian.createCover({
				coverType: `${tag} okł`,
			});
			ids.cover = cover.id;
			await expectTrpcError(
				api.librarian.createCover({ coverType: `${tag} OKŁ` }),
				"BAD_REQUEST",
				"już istnieje",
			);
			await api.librarian.renameCover({
				id: cover.id,
				coverType: `${tag} okładka`,
			});
			const covers = await api.librarian.listCovers();
			expect(covers.find((c) => c.id === cover.id)).toEqual({
				id: cover.id,
				coverType: `${tag} okładka`,
				editionsCount: 0,
			});
		});

		it("autorzy: utworzenie, edycja, wyszukiwanie, nieznany kraj", async () => {
			const author = await api.librarian.createAuthor({
				firstName: "Anna",
				lastName: `${tag}Autorka`,
				countryId: "PL",
				birthYear: 1970,
				genreIds: [ids.genre],
			});
			ids.author = author.id;
			await api.librarian.updateAuthor({
				id: author.id,
				firstName: "Anna",
				lastName: `${tag}Autorka`,
				countryId: "DE",
				birthYear: 1971,
				genreIds: [ids.genre],
			});
			const list = await api.librarian.listAuthors({ q: `${tag}Autorka` });
			expect(list.total).toBe(1);
			expect(list.items[0]).toMatchObject({
				id: author.id,
				birthYear: 1971,
				country: { id: "DE" },
				genres: [{ id: ids.genre }],
				booksCount: 0,
			});
			await expectTrpcError(
				api.librarian.createAuthor({
					firstName: "Jan",
					lastName: `${tag}Bezkraju`,
					countryId: "XX",
					birthYear: null,
					genreIds: [],
				}),
				"BAD_REQUEST",
				"Nieznany kod",
			);
			await expectTrpcError(
				api.librarian.updateAuthor({
					id: randomUUID(),
					firstName: "A",
					lastName: "B",
					countryId: null,
					birthYear: null,
					genreIds: [],
				}),
				"NOT_FOUND",
			);
		});

		it("wydawnictwa: utworzenie z adresem, duplikat, edycja, wyszukiwanie", async () => {
			const publisher = await api.librarian.createPublisher({
				publisherName,
				addresses: [{ ...MAIN_ADDRESS, countryId: "PL" }],
				email: "kontakt@wyd.example",
				website: "https://wyd.example",
			});
			ids.publisher = publisher.id;
			await expectTrpcError(
				api.librarian.createPublisher({
					publisherName: publisherName.toUpperCase(),
					addresses: [],
					email: null,
					website: null,
				}),
				"BAD_REQUEST",
				"już istnieje",
			);
			await expectTrpcError(
				api.librarian.createPublisher({
					publisherName: `${tag} Zła strona`,
					addresses: [],
					email: null,
					website: "wyd.example",
				}),
				"BAD_REQUEST",
			);
			await api.librarian.updatePublisher({
				id: publisher.id,
				publisherName,
				addresses: [
					{ ...MAIN_ADDRESS, countryId: "PL" },
					{
						...MAIN_ADDRESS,
						addressType: "CORRESPONDENCE",
						street: "Pocztowa",
						countryId: "DE",
						postalCode: "10115",
						city: "Berlin",
					},
				],
				email: null,
				website: "https://nowa.example",
			});
			const list = await api.librarian.listPublishers({ q: tag });
			expect(list.total).toBe(1);
			expect(list.items[0]).toMatchObject({
				id: publisher.id,
				email: null,
				website: "https://nowa.example",
				editionsCount: 0,
			});
			expect(list.items[0]?.addresses).toHaveLength(2);
			const byCity = await api.librarian.listPublishers({ q: "Berlin" });
			expect(byCity.items.map((p) => p.id)).toContain(publisher.id);
		});

		it("pozycje: utworzenie z autorami, gatunkiem i krajem pochodzenia", async () => {
			const book = await api.librarian.createBook({
				title: `${tag} Pozycja`,
				originalTitle: "",
				description: "Opis testowy",
				originalPublishDate: "ok. 1850",
				originalLanguageCode: "pol",
				countryOriginId: "PL",
				authors: `${tag}Autorka Anna, ${tag}Nowy Piotr`,
				genreIds: [ids.genre],
			});
			ids.book = book.id;
			const rows = await sql<{
				author_id: string;
				author_order: number;
				country_origin_id: string;
				original_title: string | null;
			}>(
				`SELECT ba.author_id, ba.author_order, b.country_origin_id, b.original_title
			 FROM book b JOIN book_author ba ON ba.book_id = b.id
			 WHERE b.id = $1 ORDER BY ba.author_order`,
				[book.id],
			);
			expect(rows).toHaveLength(2);
			expect(rows[0]?.author_id).toBe(ids.author); // istniejący autor
			expect(rows[0]?.country_origin_id).toBe("PL");
			expect(rows[0]?.original_title).toBeNull(); // pusty tekst → NULL

			const details = await api.librarian.getBook({ id: book.id });
			expect(details.countryOrigin).toEqual({
				id: "PL",
				fullCountryName: expect.any(String),
			});
			expect(details.authors.map((a) => a.person.lastName)).toEqual([
				`${tag}Autorka`,
				`${tag}Nowy`,
			]);
			expect(details.genres).toEqual([
				{ id: ids.genre, genreName: `${tag} gatunek 2` },
			]);
		});

		it("pozycje: walidacja autorów i słowników", async () => {
			const base = {
				title: `${tag} Zła`,
				originalTitle: null,
				description: null,
				originalPublishDate: null,
				originalLanguageCode: "pol",
				countryOriginId: null,
				authors: "",
				genreIds: [],
			};
			await expectTrpcError(
				api.librarian.createBook({ ...base, authors: "Jednowyrazowy" }),
				"BAD_REQUEST",
				"Nazwisko Imię",
			);
			await expectTrpcError(
				api.librarian.createBook({ ...base, originalLanguageCode: "xyz" }),
				"BAD_REQUEST",
				"Nieznany kod",
			);
			await expectTrpcError(
				api.librarian.createBook({ ...base, countryOriginId: "XX" }),
				"BAD_REQUEST",
				"Nieznany kod",
			);
			await expectTrpcError(
				api.librarian.createBook({ ...base, title: "   " }),
				"BAD_REQUEST",
			);
		});

		it("pozycje: edycja zastępuje autorów i kraj, lista bibliotekarza", async () => {
			await api.librarian.updateBook({
				id: ids.book,
				title: `${tag} Pozycja zmieniona`,
				originalTitle: "Original",
				description: null,
				originalPublishDate: "1851",
				originalLanguageCode: "eng",
				countryOriginId: null,
				authors: `${tag}Autorka Anna`,
				genreIds: [ids.genre],
			});
			const details = await api.librarian.getBook({ id: ids.book });
			expect(details.title).toBe(`${tag} Pozycja zmieniona`);
			expect(details.countryOrigin).toBeNull();
			expect(details.originalLanguage.code).toBe("eng");
			expect(details.authors.map((a) => a.id)).toEqual([ids.author]);

			const list = await api.librarian.listBooks({ q: tag });
			expect(list.total).toBe(1);
			expect(list.items[0]).toMatchObject({
				id: ids.book,
				editionsCount: 0,
				copiesCount: 0,
			});
			const byAuthor = await api.librarian.listBooks({ authorId: ids.author });
			expect(byAuthor.items.map((b) => b.id)).toEqual([ids.book]);
			const byGenre = await api.librarian.listBooks({ genreId: ids.genre });
			expect(byGenre.items.map((b) => b.id)).toEqual([ids.book]);

			await expectTrpcError(
				api.librarian.updateBook({
					id: randomUUID(),
					title: "x",
					originalTitle: null,
					description: null,
					originalPublishDate: null,
					originalLanguageCode: "pol",
					countryOriginId: null,
					authors: "",
					genreIds: [],
				}),
				"NOT_FOUND",
			);
			await expectTrpcError(
				api.librarian.getBook({ id: randomUUID() }),
				"NOT_FOUND",
			);
		});

		it("wydania: utworzenie z tłumaczem, duplikat i walidacja ISBN", async () => {
			const edition = await api.librarian.createEdition({
				bookId: ids.book,
				isbn: `${isbn.slice(0, 3)}-${isbn.slice(3)}`, // myślniki są usuwane
				pageCount: 300,
				publicationYear: 2020,
				languageCode: "pol",
				coverTypeId: ids.cover,
				publisherName: publisherName.toLowerCase(), // istniejące wydawnictwo
				translatorName: `${tag}Tłumacz Ewa`,
			});
			ids.edition = edition.id;
			const [row] = await sql<{
				isbn: string;
				publisher_id: string;
				first_name: string;
				last_name: string;
			}>(
				`SELECT e.isbn, e.publisher_id, p.first_name, p.last_name
			 FROM edition e JOIN person p ON p.id = e.translator_id WHERE e.id = $1`,
				[edition.id],
			);
			expect(row).toEqual({
				isbn,
				publisher_id: ids.publisher,
				first_name: "Ewa",
				last_name: `${tag}Tłumacz`,
			});

			const valid = {
				bookId: ids.book,
				isbn: randomIsbn(),
				pageCount: 100,
				publicationYear: 2021,
				languageCode: "pol",
				coverTypeId: ids.cover,
				publisherName,
				translatorName: null,
			};
			await expectTrpcError(
				api.librarian.createEdition({ ...valid, isbn }),
				"BAD_REQUEST",
				"już istnieje",
			);
			await expectTrpcError(
				api.librarian.createEdition({ ...valid, isbn: "9781234567890" }),
				"BAD_REQUEST",
			);
			await expectTrpcError(
				api.librarian.createEdition({ ...valid, languageCode: "xyz" }),
				"BAD_REQUEST",
				"Nieznany kod",
			);
			await expectTrpcError(
				api.librarian.createEdition({ ...valid, coverTypeId: randomUUID() }),
				"BAD_REQUEST",
				"Nieznany kod",
			);
			await expectTrpcError(
				api.librarian.createEdition({
					...valid,
					translatorName: "Kowalski Jan, Nowak Anna",
				}),
				"BAD_REQUEST",
				"jednego tłumacza",
			);
			await expectTrpcError(
				api.librarian.createEdition({ ...valid, bookId: randomUUID() }),
				"NOT_FOUND",
			);
		});

		it("egzemplarze: dodanie, duplikat numeru, podgląd wydania", async () => {
			const copy1 = await api.librarian.addCopy({
				editionId: ids.edition,
				inventoryNumber: `${tag}-1`,
			});
			const copy2 = await api.librarian.addCopy({
				editionId: ids.edition,
				inventoryNumber: `${tag}-2`,
			});
			ids.copy1 = copy1.copyId;
			ids.copy2 = copy2.copyId;
			expect(copy1.statusTechnicalId).toBe("AVAILABLE");
			await expectTrpcError(
				api.librarian.addCopy({
					editionId: ids.edition,
					inventoryNumber: `${tag}-1`,
				}),
				"BAD_REQUEST",
				"zajęty",
			);
			await expectTrpcError(
				api.librarian.addCopy({
					editionId: randomUUID(),
					inventoryNumber: `${tag}-9`,
				}),
				"NOT_FOUND",
			);

			const edition = await api.librarian.getEditionWithCopies({
				id: ids.edition,
			});
			expect(edition.bookId).toBe(ids.book);
			expect(edition.translator).toEqual({
				firstName: "Ewa",
				middleName: null,
				lastName: `${tag}Tłumacz`,
			});
			expect(edition.copies).toEqual([
				{
					copyId: copy1.copyId,
					inventoryNumber: `${tag}-1`,
					statusTechnicalId: "AVAILABLE",
					onLoan: false,
				},
				{
					copyId: copy2.copyId,
					inventoryNumber: `${tag}-2`,
					statusTechnicalId: "AVAILABLE",
					onLoan: false,
				},
			]);
			await expectTrpcError(
				api.librarian.getEditionWithCopies({ id: randomUUID() }),
				"NOT_FOUND",
			);
		});

		it("katalog publiczny widzi nową pozycję z tłumaczem i dostępnością", async () => {
			const list = await publicApi.book.list({ q: tag });
			expect(list.total).toBe(1);
			expect(list.items[0]).toMatchObject({
				id: ids.book,
				editionsCount: 1,
				availableCount: 2,
				totalCopies: 2,
			});
			const details = await publicApi.book.byId({ id: ids.book });
			expect(details.editions[0]?.translator).toBe(`Ewa ${tag}Tłumacz`);
			expect(details.editions[0]?.publisher.address?.city).toBe("Wrocław");
			expect(details.copiesSummary).toEqual({
				available: 2,
				onLoan: 0,
				unavailable: 0,
				totalCopies: 2,
			});
			const byIsbn = await publicApi.book.list({ q: isbn.slice(-8) });
			expect(byIsbn.items.map((i) => i.id)).toContain(ids.book);
		});

		it("stan techniczny egzemplarza wpływa na dostępność", async () => {
			await api.librarian.updateCopyStatus({
				copyId: ids.copy1,
				statusTechnicalId: "LOST",
			});
			await api.librarian.updateCopyStatus({
				copyId: ids.copy2,
				statusTechnicalId: "MAINTENANCE",
			});
			const available = await publicApi.book.list({
				q: tag,
				availableOnly: true,
			});
			expect(available.total).toBe(0);
			const details = await publicApi.book.byId({ id: ids.book });
			expect(details.copiesSummary).toEqual({
				available: 0,
				onLoan: 0,
				unavailable: 2,
				totalCopies: 2,
			});
			await api.librarian.updateCopyStatus({
				copyId: ids.copy2,
				statusTechnicalId: "AVAILABLE",
			});
			const again = await publicApi.book.list({ q: tag, availableOnly: true });
			expect(again.total).toBe(1);
			await expectTrpcError(
				api.librarian.updateCopyStatus({
					copyId: randomUUID(),
					statusTechnicalId: "LOST",
				}),
				"NOT_FOUND",
			);
		});

		it("wydania: edycja usuwa tłumacza i zmienia dane", async () => {
			await api.librarian.updateEdition({
				id: ids.edition,
				isbn,
				pageCount: 320,
				publicationYear: 2021,
				languageCode: "eng",
				coverTypeId: ids.cover,
				publisherName,
				translatorName: "",
			});
			const [row] = await sql<{
				page_count: number;
				translator_id: string | null;
			}>("SELECT page_count, translator_id FROM edition WHERE id = $1", [
				ids.edition,
			]);
			expect(row).toEqual({ page_count: 320, translator_id: null });
			await expectTrpcError(
				api.librarian.updateEdition({
					id: randomUUID(),
					isbn: randomIsbn(),
					pageCount: 1,
					publicationYear: 2000,
					languageCode: "pol",
					coverTypeId: ids.cover,
					publisherName,
					translatorName: null,
				}),
				"NOT_FOUND",
			);
		});

		it("usuwanie obiektów w użyciu jest odrzucane", async () => {
			await expectTrpcError(
				api.librarian.deleteBook({ bookId: ids.book }),
				"BAD_REQUEST",
				"wydania",
			);
			await expectTrpcError(
				api.librarian.deleteEdition({ editionId: ids.edition }),
				"BAD_REQUEST",
				"egzemplarze",
			);
			await expectTrpcError(
				api.librarian.deleteGenre({ id: ids.genre }),
				"BAD_REQUEST",
				"przypisany",
			);
			await expectTrpcError(
				api.librarian.deleteAuthor({ id: ids.author }),
				"BAD_REQUEST",
				"przypisany",
			);
			await expectTrpcError(
				api.librarian.deleteCover({ id: ids.cover }),
				"BAD_REQUEST",
				"wydań",
			);
			await expectTrpcError(
				api.librarian.deletePublisher({ id: ids.publisher }),
				"BAD_REQUEST",
				"wydań",
			);
		});

		it("usuwanie od egzemplarzy do słowników", async () => {
			await api.librarian.deleteCopy({ copyId: ids.copy1 });
			await api.librarian.deleteCopy({ copyId: ids.copy2 });
			await expectTrpcError(
				api.librarian.deleteCopy({ copyId: ids.copy1 }),
				"NOT_FOUND",
			);
			await api.librarian.deleteEdition({ editionId: ids.edition });
			await api.librarian.deleteBook({ bookId: ids.book });
			await api.librarian.deleteGenre({ id: ids.genre });
			await api.librarian.deleteCover({ id: ids.cover });
			await api.librarian.deleteAuthor({ id: ids.author });
			await api.librarian.deletePublisher({ id: ids.publisher });

			const [left] = await sql<{ n: number }>(
				`SELECT (SELECT count(*) FROM book WHERE id = $1)
			      + (SELECT count(*) FROM genre WHERE id = $2)
			      + (SELECT count(*) FROM cover WHERE id = $3)
			      + (SELECT count(*) FROM author WHERE id = $4)
			      + (SELECT count(*) FROM publisher WHERE id = $5)
			      + (SELECT count(*) FROM publisher_address WHERE publisher_id = $5) AS n`,
				[ids.book, ids.genre, ids.cover, ids.author, ids.publisher],
			);
			expect(Number(left?.n)).toBe(0);
			// Osoba autora (bez konta) jest usuwana razem z nim.
			const persons = await sql("SELECT 1 FROM person WHERE last_name = $1", [
				`${tag}Autorka`,
			]);
			expect(persons).toHaveLength(0);
			await expectTrpcError(
				api.librarian.deleteBook({ bookId: ids.book }),
				"NOT_FOUND",
			);
			await expectTrpcError(
				api.librarian.deleteGenre({ id: ids.genre }),
				"NOT_FOUND",
			);
			await expectTrpcError(
				api.librarian.deleteCover({ id: ids.cover }),
				"NOT_FOUND",
			);
			await expectTrpcError(
				api.librarian.deleteAuthor({ id: ids.author }),
				"NOT_FOUND",
			);
			await expectTrpcError(
				api.librarian.deletePublisher({ id: ids.publisher }),
				"NOT_FOUND",
			);
			await expectTrpcError(
				api.librarian.deleteEdition({ editionId: ids.edition }),
				"NOT_FOUND",
			);
		});
	},
);
