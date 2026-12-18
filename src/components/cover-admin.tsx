"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "~/trpc/react";

type CoverRow = {
	id: string;
	coverType: string;
	editionsCount: number;
};

type CoverAdminProps = {
	items: CoverRow[];
};

const inputClassName =
	"h-10 w-full rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-900 outline-none focus:border-teal-700";

export function CoverAdmin({ items }: CoverAdminProps) {
	const router = useRouter();
	const [newName, setNewName] = useState("");
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editName, setEditName] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [message, setMessage] = useState<string | null>(null);

	const onError = (err: { message: string }) => {
		setMessage(null);
		setError(err.message);
	};

	const create = api.librarian.createCover.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Dodano typ okładki.");
			setNewName("");
			router.refresh();
		},
		onError,
	});

	const rename = api.librarian.renameCover.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Zmieniono nazwę typu okładki.");
			setEditingId(null);
			router.refresh();
		},
		onError,
	});

	const remove = api.librarian.deleteCover.useMutation({
		onSuccess: () => {
			setError(null);
			setMessage("Usunięto typ okładki.");
			router.refresh();
		},
		onError,
	});

	const busy = create.isPending || rename.isPending || remove.isPending;

	return (
		<div className="mt-3 space-y-4">
			{error ? (
				<p className="text-red-700 text-sm" role="alert">
					{error}
				</p>
			) : null}
			{message ? (
				<p className="text-sm text-teal-800" role="status">
					{message}
				</p>
			) : null}

			<div className="overflow-x-auto border border-stone-200 bg-white">
				<table className="w-full min-w-md text-left text-sm">
					<thead className="border-stone-200 border-b bg-stone-50 text-stone-500 text-xs uppercase tracking-wide">
						<tr>
							<th className="px-3 py-2 font-medium">Nazwa</th>
							<th className="px-3 py-2 font-medium">Wydania</th>
							<th className="px-3 py-2 font-medium">Akcje</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-200">
						{items.map((cover) => (
							<tr key={cover.id}>
								<td className="px-3 py-2">
									{editingId === cover.id ? (
										<input
											className={inputClassName}
											onChange={(e) => setEditName(e.target.value)}
											value={editName}
										/>
									) : (
										<span className="text-stone-900">{cover.coverType}</span>
									)}
								</td>
								<td className="px-3 py-2 text-stone-700">
									{cover.editionsCount}
								</td>
								<td className="px-3 py-2">
									<div className="flex flex-wrap gap-2">
										{editingId === cover.id ? (
											<>
												<button
													className="rounded-md bg-stone-900 px-2.5 py-1 font-medium text-white text-xs transition hover:bg-teal-800 disabled:opacity-50"
													disabled={busy}
													onClick={() =>
														rename.mutate({
															id: cover.id,
															coverType: editName.trim(),
														})
													}
													type="button"
												>
													Zapisz
												</button>
												<button
													className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-stone-800 text-xs transition hover:border-teal-700 hover:text-teal-800"
													onClick={() => setEditingId(null)}
													type="button"
												>
													Anuluj
												</button>
											</>
										) : (
											<>
												<button
													className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-stone-800 text-xs transition hover:border-teal-700 hover:text-teal-800 disabled:opacity-50"
													disabled={busy}
													onClick={() => {
														setEditingId(cover.id);
														setEditName(cover.coverType);
														setError(null);
														setMessage(null);
													}}
													type="button"
												>
													Zmień nazwę
												</button>
												<button
													className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-red-800 text-xs transition hover:border-red-700 disabled:opacity-50"
													disabled={busy}
													onClick={() => {
														if (
															window.confirm(
																`Usunąć typ okładki „${cover.coverType}”?`,
															)
														) {
															remove.mutate({ id: cover.id });
														}
													}}
													type="button"
												>
													Usuń
												</button>
											</>
										)}
									</div>
								</td>
							</tr>
						))}
					</tbody>
				</table>
				{items.length === 0 ? (
					<p className="px-4 py-3 text-sm text-stone-500">
						Brak typów okładek.
					</p>
				) : null}
			</div>

			<form
				className="flex flex-wrap items-end gap-3"
				onSubmit={(event) => {
					event.preventDefault();
					create.mutate({ coverType: newName.trim() });
				}}
			>
				<label className="min-w-56 flex-1">
					<span className="mb-1 block font-medium text-stone-500 text-xs uppercase tracking-wide">
						Nowy typ okładki
					</span>
					<input
						className={inputClassName}
						onChange={(e) => setNewName(e.target.value)}
						required
						value={newName}
					/>
				</label>
				<button
					className="h-10 rounded-md bg-stone-900 px-4 font-medium text-sm text-white transition hover:bg-teal-800 disabled:opacity-50"
					disabled={busy}
					type="submit"
				>
					Dodaj typ okładki
				</button>
			</form>
		</div>
	);
}
