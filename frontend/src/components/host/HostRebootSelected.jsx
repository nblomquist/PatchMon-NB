import { useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { adminHostsAPI, dashboardAPI } from "../../utils/api";
import ModalPortal from "../ui/ModalPortal";

const BATCH_SIZE = 5;
const errorMessage = (error) =>
	error?.response?.data?.error || error?.message || "Request unavailable";

// Fetch every selected host by ID, including hosts outside the visible page.
// The existing POST still rechecks permissions, connectivity and operation guards.
async function reviewHost(id) {
	try {
		const [hostResponse, statusResponse] = await Promise.all([
			adminHostsAPI.get(id),
			adminHostsAPI.getRebootStatus(id),
		]);
		const host = hostResponse.data;
		const status = statusResponse.data;
		if (
			host?.id !== id ||
			!host.api_id ||
			typeof status?.supported !== "boolean" ||
			typeof status?.patching !== "boolean" ||
			!("request" in status)
		) {
			throw new Error("Incomplete host review; close and try again.");
		}
		const { data: response } = await dashboardAPI.getWsStatusByApiId(
			host.api_id,
		);
		// Unlike host/reboot responses, WebSocket status uses a data envelope.
		const connection = response?.data;
		if (typeof connection?.connected !== "boolean") {
			throw new Error("Connection status unavailable; close and try again.");
		}
		const reason = !connection.connected
			? "Agent offline — waiting for the agent to reconnect."
			: !status.supported
				? "Update this agent to an NB build supporting reboot first."
				: status.patching
					? "A patch run is in progress. Try again when it finishes."
					: status.request &&
							!["failed", "completed"].includes(status.request.status)
						? "A reboot request is already in progress. Check the host before retrying."
						: "";
		return { id, host, ready: !reason, reason };
	} catch (error) {
		return { id, ready: false, reason: errorMessage(error) };
	}
}

export default function HostRebootSelected({ selectedHostIds }) {
	const client = useQueryClient();
	const [session, setSession] = useState(null);
	const [hosts, setHosts] = useState(null);
	const [confirmed, setConfirmed] = useState(false);
	const [stage, setStage] = useState(null);
	const [results, setResults] = useState([]);
	const trigger = useRef(null);
	const cancel = useRef(null);
	const previousStage = useRef(null);
	const generation = useRef(0);
	const submitting = useRef(false);
	useEffect(
		() => () => {
			generation.current += 1;
		},
		[],
	);
	useEffect(() => {
		if (stage) cancel.current?.focus();
		if (stage === null && previousStage.current !== null)
			trigger.current?.focus();
		previousStage.current = stage;
	}, [stage]);
	const close = () => {
		if (submitting.current) return;
		generation.current += 1;
		setStage(null);
	};
	const start = async () => {
		const current = ++generation.current;
		const ids = [...new Set(selectedHostIds)];
		setSession(ids);
		setHosts(null);
		setConfirmed(false);
		setResults([]);
		setStage("review");
		const reviewed = [];
		for (let i = 0; i < ids.length; i += BATCH_SIZE) {
			if (generation.current !== current) return;
			reviewed.push(
				...(await Promise.all(ids.slice(i, i + BATCH_SIZE).map(reviewHost))),
			);
		}
		if (generation.current === current) setHosts(reviewed);
	};
	const ready = (hosts || []).filter((host) => host.ready);
	const skipped = (hosts || []).filter((host) => !host.ready);
	const submit = async () => {
		if (submitting.current || !confirmed || !ready.length) return;
		// Lock synchronously: rapid clicks must never send duplicate POSTs.
		submitting.current = true;
		setStage("submitting");
		const current = generation.current;
		const outcomes = [];
		for (let i = 0; i < ready.length; i += BATCH_SIZE) {
			// Leaving the page cannot cancel sent requests, but stops unsent batches.
			if (generation.current !== current) break;
			const batch = await Promise.all(
				ready.slice(i, i + BATCH_SIZE).map(async ({ id }) => {
					try {
						const { data: request } = await adminHostsAPI.reboot(id);
						client.setQueryData(["host-reboot", id], (old) => ({
							...old,
							request,
						}));
						return { id, sent: true };
					} catch (error) {
						// A transport error may occur after delivery. Never retry here.
						return { id, sent: false, error: errorMessage(error) };
					}
				}),
			);
			outcomes.push(...batch);
			if (generation.current === current) setResults([...outcomes]);
		}
		submitting.current = false;
		if (generation.current === current) setStage("results");
	};
	const sent = results.filter((result) => result.sent).length;
	const resultsById = new Map(results.map((result) => [result.id, result]));
	return (
		<>
			<button
				ref={trigger}
				type="button"
				className="btn-outline flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-xs sm:text-sm"
				disabled={!selectedHostIds.length || stage !== null}
				onClick={start}
			>
				<RotateCcw className="h-4 w-4" />
				Reboot Selected
			</button>
			{stage && (
				<ModalPortal>
					<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
						<section
							role="dialog"
							aria-modal="true"
							aria-labelledby="reboot-selection-title"
							aria-describedby="reboot-selection-warning"
							className="bg-white dark:bg-secondary-800 rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5"
							onKeyDown={(event) => {
								if (event.key === "Escape") {
									close();
									event.stopPropagation();
								}
								if (event.key === "Tab") {
									const items = [
										...event.currentTarget.querySelectorAll(
											"button:not(:disabled), input:not(:disabled), a[href]",
										),
									];
									const first = items[0];
									const last = items.at(-1);
									if (!items.includes(document.activeElement)) {
										event.preventDefault();
										first?.focus();
									}
									if (event.shiftKey && document.activeElement === first) {
										event.preventDefault();
										last?.focus();
									}
									if (!event.shiftKey && document.activeElement === last) {
										event.preventDefault();
										first?.focus();
									}
								}
							}}
						>
							<h2
								id="reboot-selection-title"
								className="text-lg font-semibold text-secondary-900 dark:text-white"
							>
								{stage === "review"
									? "Review selected hosts for reboot"
									: "Reboot request results"}
							</h2>
							<p
								id="reboot-selection-warning"
								className="my-3 text-sm text-secondary-600 dark:text-secondary-300"
							>
								{session.length} explicitly selected host(s). Reboots start
								immediately after confirmation, even when no restart is
								required. Running services and remote sessions will be
								interrupted. There is no rolling-reboot or availability
								guarantee.
							</p>
							{!hosts && <p role="status">Checking selected hosts…</p>}
							{hosts && (
								<>
									<p
										role="status"
										className="text-sm font-medium text-secondary-900 dark:text-white"
									>
										{stage === "review"
											? `${ready.length} ready · ${skipped.length} skipped or blocked`
											: `${sent} request(s) sent · ${results.length - sent} not confirmed · ${ready.length - results.length} remaining · ${skipped.length} skipped`}
									</p>
									<ul className="my-3 divide-y divide-secondary-200 dark:divide-secondary-600">
										{hosts.map(({ id, host, ready, reason }) => {
											const result = resultsById.get(id);
											return (
												<li
													key={id}
													className="py-3 text-sm break-words text-secondary-900 dark:text-white"
												>
													<Link
														className="font-semibold underline"
														to={`/hosts/${id}`}
													>
														{host?.friendly_name || host?.hostname || id}
													</Link>
													{host?.ip && <span className="ml-2">{host.ip}</span>}
													<p className="text-secondary-600 dark:text-secondary-300">
														{!ready
															? reason
															: result
																? result.sent
																	? "Request sent — reboot completion is not confirmed."
																	: `Not confirmed — ${result.error}. Check the host before retrying.`
																: stage === "review"
																	? host.needs_reboot
																		? host.reboot_reason ||
																			"Installed updates require a reboot"
																		: "Ready · Manual reboot — no update requires a restart"
																	: "Requesting…"}
													</p>
												</li>
											);
										})}
									</ul>
									{stage === "review" && (
										<label className="flex gap-2 items-start my-4 text-sm text-secondary-900 dark:text-white">
											<input
												type="checkbox"
												checked={confirmed}
												disabled={!ready.length}
												onChange={(event) => setConfirmed(event.target.checked)}
											/>
											<span>
												I confirm downtime for the {ready.length} ready hosts;
												{` ${skipped.length}`} selected hosts will not be
												rebooted. Accepted requests cannot be undone.
											</span>
										</label>
									)}
								</>
							)}
							{stage !== "review" && (
								<p className="text-sm text-secondary-600 dark:text-secondary-300">
									Sending a request does not mean a reboot completed. Open each
									host to check its live reboot status. Unconfirmed requests are
									not automatically retried.
								</p>
							)}
							<div className="flex flex-wrap justify-end gap-2 mt-5">
								<button
									ref={cancel}
									type="button"
									onClick={close}
									disabled={stage === "submitting"}
									className="btn-outline"
								>
									{stage === "results" ? "Done" : "Cancel"}
								</button>
								{stage !== "results" && (
									<button
										type="button"
										className="btn-warning"
										disabled={!confirmed || !ready.length || stage !== "review"}
										onClick={submit}
									>
										{stage === "submitting"
											? "Requesting…"
											: `Reboot ${ready.length} ready host(s)`}
									</button>
								)}
							</div>
						</section>
					</div>
				</ModalPortal>
			)}
		</>
	);
}
