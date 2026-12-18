"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { EditionAdmin } from "~/components/edition-admin";
import { api } from "~/trpc/react";

type AuthorOption = {
	id: string;
	person: { firstName: string; lastName: string };
};
type GenreOption = { id: string; genreName: string };
type CoverOption = { id: string; coverType: string };
type LanguageOption = { code: string; languageName: string };
type CountryOption = { id: string; fullCountryName: string };

type BookListItem = {
	id: string;
	title: string;
	originalTitle: string | null;
	originalPublishDate: string | null;
	originalLanguage: LanguageOption;
	authors: AuthorOption[];
	editionsCount: number;
	copiesCount: number;
};

type CatalogAdminProps = {
	books: BookListItem[];
	genres: GenreOption[];
	languages: LanguageOption[];
	countries: CountryOption[];
	covers: CoverOption[];
	selectedBookId?: string;
	selectedEditionId?: string;
	/** Rendered directly under the books table (e.g. pagination). */
	tableFooter?: ReactNode;
};

const inputClassName =
	"w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 outline-none focus:border-teal-700";
const labelClassName =
	"mb-1 block font-medium text-stone-500 text-xs uppercase tracking-wide";

type BookFormState = {
	title: string;
	originalTitle: string;
	description: string;
	originalPublishDate: string;
	originalLanguageCode: string;
	/** Kod kraju pochodzenia; pusty = nieznany. */
	countryOriginId: string;
	authorsText: string;
	genreIds: string[];
};

const emptyForm = (): BookFormState => ({
	title: "",
	originalTitle: "",
	description: "",
	originalPublishDate: "",
	originalLanguageCode: "pol",
	countryOriginId: "",
	authorsText: "",
	genreIds: [],
});

export function CatalogAdmin({
	books,
	genres,
	languages,
	countries,
	covers,
	selectedBookId,
	selectedEditionId,
	tableFooter,
}: CatalogAdminProps) {
	const router = useRouter();
	const [mode, setMode] = useState<"create" | "edit">(
		selectedBookId ? "edit" : "create",
	);
	const [selectedId, setSelectedId] = useState<string | undefined>(
		selectedBookId,
	);
	const [form, setForm] = useState<BookFormState>(() => emptyForm());
	const [error, setError] = useState<string | null>(null);
	const [message, setMessage] = useState<string | null>(null);
	const formSectionRef = useRef<HTMLElement>(null);

	const bookQuery = api.librarian.getBook.useQuery(
		{ id: selectedId ?? "" },
		{ enabled: Boolean(selectedId) },
	);

	useEffect(() => {
		if (!bookQuery.data || mode !== "edit") return;
		const book = bookQuery.data;
		setForm({
			title: book.title,
			originalTitle: book.originalTitle ?? "",
			description: book.description ?? "",
			originalPublishDate: book.originalPublishDate ?? "",
			originalLanguageCode: book.originalLanguage.code,
			countryOriginId: book.countryOrigin?.id ?? "",
			authorsText: book.authors
				.map((a) => `${a.person.lastName} ${a.person.firstName}`)
				.join(", "),
			genreIds: book.genres.map((g) => g.id),
		});
	}, [bookQuery.data, mode]);

	const refresh = () => {
		router.refresh();
		void bookQuery.refetch();
	};

	const createBook = api.librarian.createBook.useMutation({
		onSuccess: (book) => {
			setError(null);
			setMessage("Dodano pozycję. Dodaj teraz jej wydanie.");
			setMode("edit");
			setSelectedId(book.id);
			router.replace(`/librarian?tab=catalog&bookId=${book.id}`);
			refresh();
		},
		onError: (err) => setError(err.message),
	});

	const updateBook = api.librarian.updateBook.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Zapisano zmiany pozycji.");
			refresh();
		},
		onError: (err) => setError(err.message),
	});

	const deleteBook = api.librarian.deleteBook.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Usunięto pozycję.");
			setMode("create");
			setSelectedId(undefined);
			setForm(emptyForm());
			router.replace("/librarian?tab=catalog");
			router.refresh();
		},
		onError: (err) => {
			setMessage(null);
			setError(err.message);
		},
	});

	function parseForm() {
		if (!form.title.trim()) {
			throw new Error("Tytuł jest wymagany");
		}
		if (!form.originalLanguageCode) {
			throw new Error("Wybierz język oryginału");
		}
		return {
			title: form.title.trim(),
			originalTitle: form.originalTitle.trim() || null,
			description: form.description.trim() || null,
			originalPublishDate: form.originalPublishDate.trim() || null,
			originalLanguageCode: form.originalLanguageCode,
			countryOriginId: form.countryOriginId || null,
			authors: form.authorsText.trim(),
			genreIds: form.genreIds,
		};
	}

	function toggleId(list: string[], id: string) {
		return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
	}

	return (
		<div className="mt-4 space-y-8">
			<div className="overflow-x-auto border border-stone-200 bg-white">
				<table className="w-full min-w-160 text-left text-sm">
					<thead className="border-stone-200 border-b bg-stone-50 text-stone-500 text-xs uppercase tracking-wide">
						<tr>
							<th className="px-3 py-2 font-medium">Tytuł</th>
							<th className="px-3 py-2 font-medium">Język</th>
							<th className="px-3 py-2 font-medium">Wydania</th>
							<th className="px-3 py-2 font-medium">Egz.</th>
							<th className="px-3 py-2 font-medium" />
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-200">
						{books.map((book) => (
							<tr
								className={selectedId === book.id ? "bg-teal-50/50" : undefined}
								key={book.id}
							>
								<td className="px-3 py-2">
									<p className="font-medium text-stone-900">{book.title}</p>
									{book.originalTitle ? (
										<p className="text-stone-500 text-xs italic">
											{book.originalTitle}
										</p>
									) : null}
									<p className="text-stone-500 text-xs">
										{book.authors.length > 0
											? book.authors
													.map(
														(a) => `${a.person.lastName} ${a.person.firstName}`,
													)
													.join(", ")
											: "Autor nieznany"}
										{book.originalPublishDate !== null
											? ` · ${book.originalPublishDate}`
											: ""}
									</p>
								</td>
								<td className="px-3 py-2 text-stone-700">
									{book.originalLanguage.languageName}
								</td>
								<td className="px-3 py-2 text-stone-700">
									{book.editionsCount}
								</td>
								<td className="px-3 py-2 text-stone-700">{book.copiesCount}</td>
								<td className="px-3 py-2">
									<button
										className="text-teal-800 text-xs hover:underline"
										onClick={() => {
											setMode("edit");
											setSelectedId(book.id);
											setMessage(null);
											setError(null);
											router.replace(
												`/librarian?tab=catalog&bookId=${book.id}`,
											);
											// The form sits below a long table.
											formSectionRef.current?.scrollIntoView({
												behavior: "smooth",
												block: "start",
											});
										}}
										type="button"
									>
										Edytuj
									</button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
				{books.length === 0 ? (
					<p className="px-4 py-3 text-sm text-stone-500">Brak pozycji.</p>
				) : null}
			</div>

			{tableFooter ? <div className="mt-4">{tableFooter}</div> : null}

			<section className="border-stone-200 border-t pt-6" ref={formSectionRef}>
				<div className="mb-4 flex flex-wrap items-center gap-3">
					<h2 className="font-medium text-stone-900">
						{mode === "create" ? "Dodaj pozycję" : "Edytuj pozycję"}
					</h2>
					{mode === "edit" ? (
						<button
							className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-700 transition hover:border-teal-700 hover:text-teal-800"
							onClick={() => {
								setMode("create");
								setSelectedId(undefined);
								setForm(emptyForm());
								setMessage(null);
								setError(null);
								router.replace("/librarian?tab=catalog");
							}}
							type="button"
						>
							Nowa pozycja
						</button>
					) : null}
				</div>

				{error ? (
					<p className="mb-3 text-red-700 text-sm" role="alert">
						{error}
					</p>
				) : null}
				{message ? (
					<p className="mb-3 text-sm text-teal-800" role="status">
						{message}
					</p>
				) : null}

				<form
					className="grid gap-3 sm:grid-cols-2"
					onSubmit={(event) => {
						event.preventDefault();
						try {
							const data = parseForm();
							setMessage(null);
							if (mode === "create") {
								createBook.mutate(data);
							} else if (selectedId) {
								updateBook.mutate({ id: selectedId, ...data });
							}
						} catch (err) {
							setError(err instanceof Error ? err.message : "Błąd formularza");
						}
					}}
				>
					<label className="block sm:col-span-2">
						<span className={labelClassName}>Tytuł</span>
						<input
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({ ...f, title: e.target.value }))
							}
							required
							value={form.title}
						/>
					</label>
					<label className="block sm:col-span-2">
						<span className={labelClassName}>Tytuł oryginału</span>
						<input
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({ ...f, originalTitle: e.target.value }))
							}
							placeholder="opcjonalnie, gdy różni się od tytułu"
							value={form.originalTitle}
						/>
					</label>
					<label className="block">
						<span className={labelClassName}>Rok powstania</span>
						<input
							className={inputClassName}
							maxLength={30}
							onChange={(e) =>
								setForm((f) => ({ ...f, originalPublishDate: e.target.value }))
							}
							placeholder="np. 1834 lub ok. 1850"
							type="text"
							value={form.originalPublishDate}
						/>
					</label>
					<label className="block">
						<span className={labelClassName}>Język oryginału</span>
						<select
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({
									...f,
									originalLanguageCode: e.target.value,
								}))
							}
							required
							value={form.originalLanguageCode}
						>
							{languages.map((language) => (
								<option key={language.code} value={language.code}>
									{language.languageName}
								</option>
							))}
						</select>
					</label>
					<label className="block">
						<span className={labelClassName}>Kraj pochodzenia</span>
						<select
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({ ...f, countryOriginId: e.target.value }))
							}
							value={form.countryOriginId}
						>
							<option value="">nieznany</option>
							{countries.map((country) => (
								<option key={country.id} value={country.id}>
									{country.fullCountryName}
								</option>
							))}
						</select>
					</label>

					<label className="block sm:col-span-2">
						<span className={labelClassName}>Opis</span>
						<textarea
							className={inputClassName}
							maxLength={5000}
							onChange={(e) =>
								setForm((f) => ({ ...f, description: e.target.value }))
							}
							placeholder="opcjonalnie"
							rows={4}
							value={form.description}
						/>
					</label>

					<label className="block sm:col-span-2">
						<span className={labelClassName}>Autorzy</span>
						<input
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({ ...f, authorsText: e.target.value }))
							}
							placeholder="Kowalski Jan, Nowak Anna"
							value={form.authorsText}
						/>
						<span className="mt-1 block text-stone-500 text-xs">
							Format: Nazwisko Imię, kolejni autorzy po przecinku; puste pole —
							autor nieznany
						</span>
					</label>

					<fieldset className="sm:col-span-2">
						<legend className={labelClassName}>Gatunki</legend>
						<div className="mt-1 flex flex-wrap gap-3">
							{genres.map((genre) => (
								<label
									className="flex items-center gap-2 text-sm text-stone-800"
									key={genre.id}
								>
									<input
										checked={form.genreIds.includes(genre.id)}
										onChange={() =>
											setForm((f) => ({
												...f,
												genreIds: toggleId(f.genreIds, genre.id),
											}))
										}
										type="checkbox"
									/>
									{genre.genreName}
								</label>
							))}
						</div>
					</fieldset>

					<div className="sm:col-span-2">
						<button
							className="rounded-md bg-stone-900 px-4 py-2 font-medium text-sm text-white transition hover:bg-teal-800 disabled:opacity-50"
							disabled={createBook.isPending || updateBook.isPending}
							type="submit"
						>
							{mode === "create" ? "Dodaj pozycję" : "Zapisz zmiany"}
						</button>
						{selectedId && mode === "edit" ? (
							<>
								<Link
									className="ml-3 text-sm text-teal-800 hover:underline"
									href={`/books/${selectedId}`}
								>
									Podgląd publiczny
								</Link>
								<button
									className="ml-3 rounded-md border border-stone-300 bg-white px-3 py-2 text-red-800 text-sm transition hover:border-red-700 disabled:opacity-50"
									disabled={deleteBook.isPending}
									onClick={() => {
										if (
											window.confirm(
												`Usunąć pozycję „${form.title}”? Tej operacji nie można cofnąć.`,
											)
										) {
											deleteBook.mutate({ bookId: selectedId });
										}
									}}
									type="button"
								>
									Usuń pozycję
								</button>
							</>
						) : null}
					</div>
				</form>
			</section>

			{mode === "edit" && selectedId ? (
				bookQuery.data ? (
					<EditionAdmin
						bookId={selectedId}
						covers={covers}
						editions={bookQuery.data.editions}
						key={selectedId}
						languages={languages}
						onChanged={refresh}
						selectedEditionId={
							selectedId === selectedBookId ? selectedEditionId : undefined
						}
					/>
				) : bookQuery.isLoading ? (
					<p className="text-sm text-stone-500">Ładowanie…</p>
				) : null
			) : null}
		</div>
	);
}
