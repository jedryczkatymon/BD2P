"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { api } from "~/trpc/react";

type LanguageOption = { code: string; languageName: string };
type CoverOption = { id: string; coverType: string };

type EditionListItem = {
	id: string;
	isbn: string;
	pageCount: number;
	publicationYear: number;
	language: LanguageOption;
	cover: CoverOption;
	publisher: { id: string; publisherName: string };
	copiesCount: number;
};

type EditionAdminProps = {
	bookId: string;
	editions: EditionListItem[];
	languages: LanguageOption[];
	covers: CoverOption[];
	selectedEditionId?: string;
	/** Called after any change so the parent can refetch the book. */
	onChanged: () => void;
};

const inputClassName =
	"w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 outline-none focus:border-teal-700";
const labelClassName =
	"mb-1 block font-medium text-stone-500 text-xs uppercase tracking-wide";

type EditionFormState = {
	isbn: string;
	pageCount: string;
	publicationYear: string;
	languageCode: string;
	coverTypeId: string;
	publisherName: string;
	/** „Nazwisko Imię”; pusty = brak tłumacza. */
	translatorName: string;
};

const emptyForm = (coverTypeId = ""): EditionFormState => ({
	isbn: "",
	pageCount: "",
	publicationYear: String(new Date().getFullYear()),
	languageCode: "pol",
	coverTypeId,
	publisherName: "",
	translatorName: "",
});

export function EditionAdmin({
	bookId,
	editions,
	languages,
	covers,
	selectedEditionId,
	onChanged,
}: EditionAdminProps) {
	const defaultCoverTypeId = covers[0]?.id;
	const router = useRouter();
	const [mode, setMode] = useState<"create" | "edit">(
		selectedEditionId ? "edit" : "create",
	);
	const [selectedId, setSelectedId] = useState<string | undefined>(
		selectedEditionId,
	);
	const [form, setForm] = useState<EditionFormState>(() =>
		emptyForm(defaultCoverTypeId),
	);
	const [inventoryNumber, setInventoryNumber] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [message, setMessage] = useState<string | null>(null);

	const editionQuery = api.librarian.getEditionWithCopies.useQuery(
		{ id: selectedId ?? "" },
		{ enabled: Boolean(selectedId) },
	);

	useEffect(() => {
		if (!editionQuery.data || mode !== "edit") return;
		const edition = editionQuery.data;
		setForm({
			isbn: edition.isbn,
			pageCount: String(edition.pageCount),
			publicationYear: String(edition.publicationYear),
			languageCode: edition.language.code,
			coverTypeId: edition.cover.id,
			publisherName: edition.publisher.publisherName,
			translatorName: edition.translator
				? `${edition.translator.lastName} ${edition.translator.firstName}`
				: "",
		});
	}, [editionQuery.data, mode]);

	const bookHref = `/librarian?tab=catalog&bookId=${bookId}`;

	const refresh = () => {
		onChanged();
		if (selectedId) void editionQuery.refetch();
	};

	const selectEdition = (id: string | undefined) => {
		setSelectedId(id);
		setMode(id ? "edit" : "create");
		if (!id) setForm(emptyForm(defaultCoverTypeId));
		setMessage(null);
		setError(null);
		router.replace(id ? `${bookHref}&editionId=${id}` : bookHref);
	};

	const createEdition = api.librarian.createEdition.useMutation({
		onSuccess: (edition) => {
			setError(null);
			setMessage("Dodano wydanie.");
			setMode("edit");
			setSelectedId(edition.id);
			router.replace(`${bookHref}&editionId=${edition.id}`);
			onChanged();
		},
		onError: (err) => setError(err.message),
	});

	const updateEdition = api.librarian.updateEdition.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Zapisano zmiany wydania.");
			refresh();
		},
		onError: (err) => setError(err.message),
	});

	const deleteEdition = api.librarian.deleteEdition.useMutation({
		onSuccess: () => {
			selectEdition(undefined);
			setMessage("Usunięto wydanie.");
			onChanged();
		},
		onError: (err) => {
			setMessage(null);
			setError(err.message);
		},
	});

	const addCopy = api.librarian.addCopy.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Dodano egzemplarz.");
			setInventoryNumber("");
			refresh();
		},
		onError: (err) => setError(err.message),
	});

	const updateCopyStatus = api.librarian.updateCopyStatus.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Zaktualizowano status egzemplarza.");
			refresh();
		},
		onError: (err) => setError(err.message),
	});

	const deleteCopy = api.librarian.deleteCopy.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Usunięto egzemplarz.");
			refresh();
		},
		onError: (err) => {
			setMessage(null);
			setError(err.message);
		},
	});

	function parseForm() {
		const pageCount = Number(form.pageCount);
		const publicationYear = Number(form.publicationYear);
		if (!form.isbn.trim()) {
			throw new Error("ISBN jest wymagany");
		}
		if (!form.publisherName.trim()) {
			throw new Error("Podaj wydawnictwo");
		}
		if (!form.languageCode) {
			throw new Error("Wybierz język wydania");
		}
		if (!form.coverTypeId) {
			throw new Error("Wybierz typ okładki");
		}
		if (!Number.isInteger(pageCount) || pageCount < 1) {
			throw new Error("Nieprawidłowa liczba stron");
		}
		if (!Number.isInteger(publicationYear)) {
			throw new Error("Nieprawidłowy rok wydania");
		}
		return {
			isbn: form.isbn.trim(),
			pageCount,
			publicationYear,
			languageCode: form.languageCode,
			coverTypeId: form.coverTypeId,
			publisherName: form.publisherName.trim(),
			translatorName: form.translatorName.trim() || null,
		};
	}

	return (
		<>
			<section className="border-stone-200 border-t pt-6">
				<div className="mb-3 flex flex-wrap items-center gap-3">
					<h2 className="font-medium text-stone-900">
						Wydania ({editions.length})
					</h2>
					{mode === "edit" ? (
						<button
							className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-700 transition hover:border-teal-700 hover:text-teal-800"
							onClick={() => selectEdition(undefined)}
							type="button"
						>
							Nowe wydanie
						</button>
					) : null}
				</div>

				<div className="overflow-x-auto border border-stone-200 bg-white">
					<table className="w-full min-w-xl text-left text-sm">
						<thead className="border-stone-200 border-b bg-stone-50 text-stone-500 text-xs uppercase tracking-wide">
							<tr>
								<th className="px-3 py-2 font-medium">Rok</th>
								<th className="px-3 py-2 font-medium">Wydawca</th>
								<th className="px-3 py-2 font-medium">Język</th>
								<th className="px-3 py-2 font-medium">Okładka</th>
								<th className="px-3 py-2 font-medium">ISBN</th>
								<th className="px-3 py-2 font-medium">Egz.</th>
								<th className="px-3 py-2 font-medium" />
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-200">
							{editions.map((edition) => (
								<tr
									className={
										selectedId === edition.id ? "bg-teal-50/50" : undefined
									}
									key={edition.id}
								>
									<td className="px-3 py-2 text-stone-900">
										{edition.publicationYear}
									</td>
									<td className="px-3 py-2 text-stone-700">
										{edition.publisher.publisherName}
									</td>
									<td className="px-3 py-2 text-stone-700">
										{edition.language.languageName}
									</td>
									<td className="px-3 py-2 text-stone-700">
										{edition.cover.coverType}
									</td>
									<td className="px-3 py-2 font-mono text-stone-700 text-xs">
										{edition.isbn}
									</td>
									<td className="px-3 py-2 text-stone-700">
										{edition.copiesCount}
									</td>
									<td className="px-3 py-2">
										<button
											className="text-teal-800 text-xs hover:underline"
											onClick={() => selectEdition(edition.id)}
											type="button"
										>
											Edytuj
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
					{editions.length === 0 ? (
						<p className="px-4 py-3 text-sm text-stone-500">Brak wydań.</p>
					) : null}
				</div>
			</section>

			<section className="border-stone-200 border-t pt-6">
				<h2 className="mb-4 font-medium text-stone-900">
					{mode === "create" ? "Dodaj wydanie" : "Edytuj wydanie"}
				</h2>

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
								createEdition.mutate({ bookId, ...data });
							} else if (selectedId) {
								updateEdition.mutate({ id: selectedId, ...data });
							}
						} catch (err) {
							setError(err instanceof Error ? err.message : "Błąd formularza");
						}
					}}
				>
					<label className="block">
						<span className={labelClassName}>ISBN-13</span>
						<input
							className={inputClassName}
							inputMode="numeric"
							maxLength={17}
							onChange={(e) => setForm((f) => ({ ...f, isbn: e.target.value }))}
							placeholder="np. 978-83-…"
							required
							value={form.isbn}
						/>
					</label>
					<label className="block">
						<span className={labelClassName}>Wydawnictwo</span>
						<input
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({ ...f, publisherName: e.target.value }))
							}
							required
							value={form.publisherName}
						/>
					</label>
					<label className="block">
						<span className={labelClassName}>Tłumacz</span>
						<input
							className={inputClassName}
							maxLength={201}
							onChange={(e) =>
								setForm((f) => ({ ...f, translatorName: e.target.value }))
							}
							placeholder="Nazwisko Imię (opcjonalnie)"
							value={form.translatorName}
						/>
					</label>
					<label className="block">
						<span className={labelClassName}>Rok wydania</span>
						<input
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({ ...f, publicationYear: e.target.value }))
							}
							required
							type="number"
							value={form.publicationYear}
						/>
					</label>
					<label className="block">
						<span className={labelClassName}>Język wydania</span>
						<select
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({ ...f, languageCode: e.target.value }))
							}
							required
							value={form.languageCode}
						>
							{languages.map((language) => (
								<option key={language.code} value={language.code}>
									{language.languageName}
								</option>
							))}
						</select>
					</label>
					<label className="block">
						<span className={labelClassName}>Typ okładki</span>
						<select
							className={inputClassName}
							onChange={(e) =>
								setForm((f) => ({ ...f, coverTypeId: e.target.value }))
							}
							required
							value={form.coverTypeId}
						>
							{covers.map((cover) => (
								<option key={cover.id} value={cover.id}>
									{cover.coverType}
								</option>
							))}
						</select>
					</label>
					<label className="block">
						<span className={labelClassName}>Liczba stron</span>
						<input
							className={inputClassName}
							min={1}
							onChange={(e) =>
								setForm((f) => ({ ...f, pageCount: e.target.value }))
							}
							required
							type="number"
							value={form.pageCount}
						/>
					</label>

					<div className="sm:col-span-2">
						<button
							className="rounded-md bg-stone-900 px-4 py-2 font-medium text-sm text-white transition hover:bg-teal-800 disabled:opacity-50"
							disabled={createEdition.isPending || updateEdition.isPending}
							type="submit"
						>
							{mode === "create" ? "Dodaj wydanie" : "Zapisz wydanie"}
						</button>
						{selectedId && mode === "edit" ? (
							<button
								className="ml-3 rounded-md border border-stone-300 bg-white px-3 py-2 text-red-800 text-sm transition hover:border-red-700 disabled:opacity-50"
								disabled={deleteEdition.isPending}
								onClick={() => {
									if (
										window.confirm(
											`Usunąć wydanie ISBN ${form.isbn}? Tej operacji nie można cofnąć.`,
										)
									) {
										deleteEdition.mutate({ editionId: selectedId });
									}
								}}
								type="button"
							>
								Usuń wydanie
							</button>
						) : null}
					</div>
				</form>
			</section>

			{mode === "edit" && selectedId ? (
				<section className="border-stone-200 border-t pt-6">
					<h2 className="font-medium text-stone-900">Egzemplarze wydania</h2>
					{editionQuery.isLoading ? (
						<p className="mt-2 text-sm text-stone-500">Ładowanie…</p>
					) : null}
					{editionQuery.data ? (
						<>
							<div className="mt-3 overflow-x-auto border border-stone-200 bg-white">
								<table className="w-full min-w-md text-left text-sm">
									<thead className="border-stone-200 border-b bg-stone-50 text-stone-500 text-xs uppercase tracking-wide">
										<tr>
											<th className="px-3 py-2 font-medium">Nr inwentarzowy</th>
											<th className="px-3 py-2 font-medium">Status</th>
											<th className="px-3 py-2 font-medium">Zmiana statusu</th>
											<th className="px-3 py-2 font-medium" />
										</tr>
									</thead>
									<tbody className="divide-y divide-stone-200">
										{editionQuery.data.copies.map((copy) => (
											<tr key={copy.copyId}>
												<td className="px-3 py-2 font-mono text-stone-800">
													{copy.inventoryNumber}
												</td>
												<td className="px-3 py-2 text-stone-700">
													{copy.statusTechnicalId}
													{copy.onLoan ? (
														<span className="ml-2 text-amber-700 text-xs">
															wypożyczony
														</span>
													) : null}
												</td>
												<td className="px-3 py-2">
													{copy.onLoan ? (
														<span className="text-stone-400 text-xs">
															po zwrocie
														</span>
													) : (
														<select
															className="rounded-md border border-stone-300 bg-white px-2 py-1 text-xs"
															defaultValue={copy.statusTechnicalId}
															disabled={updateCopyStatus.isPending}
															onChange={(e) => {
																const statusTechnicalId = e.target.value as
																	| "AVAILABLE"
																	| "LOST"
																	| "MAINTENANCE";
																if (
																	statusTechnicalId === copy.statusTechnicalId
																) {
																	return;
																}
																updateCopyStatus.mutate({
																	copyId: copy.copyId,
																	statusTechnicalId,
																});
															}}
														>
															<option value="AVAILABLE">AVAILABLE</option>
															<option value="LOST">LOST</option>
															<option value="MAINTENANCE">MAINTENANCE</option>
														</select>
													)}
												</td>
												<td className="px-3 py-2">
													<button
														className="text-red-800 text-xs hover:underline disabled:opacity-50"
														disabled={deleteCopy.isPending}
														onClick={() => {
															if (
																window.confirm(
																	`Usunąć egzemplarz ${copy.inventoryNumber}?`,
																)
															) {
																deleteCopy.mutate({ copyId: copy.copyId });
															}
														}}
														type="button"
													>
														Usuń
													</button>
												</td>
											</tr>
										))}
									</tbody>
								</table>
								{editionQuery.data.copies.length === 0 ? (
									<p className="px-4 py-3 text-sm text-stone-500">
										Brak egzemplarzy.
									</p>
								) : null}
							</div>

							<form
								className="mt-4 flex flex-wrap items-end gap-3"
								onSubmit={(event) => {
									event.preventDefault();
									addCopy.mutate({
										editionId: selectedId,
										inventoryNumber: inventoryNumber.trim(),
									});
								}}
							>
								<label className="min-w-48 flex-1">
									<span className={labelClassName}>Nowy nr inwentarzowy</span>
									<input
										className={inputClassName}
										onChange={(e) => setInventoryNumber(e.target.value)}
										required
										value={inventoryNumber}
									/>
								</label>
								<button
									className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm text-stone-800 transition hover:border-teal-700 hover:text-teal-800 disabled:opacity-50"
									disabled={addCopy.isPending}
									type="submit"
								>
									Dodaj egzemplarz
								</button>
							</form>
						</>
					) : null}
				</section>
			) : null}
		</>
	);
}
