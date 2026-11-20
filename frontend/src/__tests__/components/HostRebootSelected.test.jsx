import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import HostRebootSelected from "../../components/host/HostRebootSelected";
import { adminHostsAPI, dashboardAPI } from "../../utils/api";

vi.mock("../../utils/api", () => ({
	adminHostsAPI: {
		get: vi.fn(),
		getRebootStatus: vi.fn(),
		reboot: vi.fn(),
	},
	dashboardAPI: { getWsStatusByApiId: vi.fn() },
}));

const available = { supported: true, patching: false, request: null };
const host = (id) => ({
	id,
	api_id: `api-${id}`,
	friendly_name: `Host ${id}`,
	ip: "192.0.2.1",
	needs_reboot: false,
});
const deferred = () => {
	let resolve;
	const promise = new Promise((done) => {
		resolve = done;
	});
	return { promise, resolve };
};
const view = (ids = ["off-page", "db"]) => {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const tree = (selectedHostIds) => (
		<QueryClientProvider client={client}>
			<MemoryRouter>
				<HostRebootSelected selectedHostIds={selectedHostIds} />
			</MemoryRouter>
		</QueryClientProvider>
	);
	const rendered = render(tree(ids));
	return {
		...rendered,
		client,
		changeSelection: (next) => rendered.rerender(tree(next)),
	};
};
const open = () =>
	fireEvent.click(screen.getByRole("button", { name: "Reboot Selected" }));
const confirm = () => {
	fireEvent.click(screen.getByRole("checkbox"));
	fireEvent.click(screen.getByRole("button", { name: /Reboot \d+ ready/ }));
};

beforeEach(() => {
	vi.resetAllMocks();
	adminHostsAPI.get.mockImplementation(async (id) => ({ data: host(id) }));
	adminHostsAPI.getRebootStatus.mockResolvedValue({ data: available });
	dashboardAPI.getWsStatusByApiId.mockResolvedValue({
		data: { success: true, data: { connected: true } },
	});
	adminHostsAPI.reboot.mockImplementation(async (id) => ({
		data: { request_id: `request-${id}`, status: "pending" },
	}));
});

describe("Reboot Selected", () => {
	it("reviews explicit off-page IDs, deduplicates and freezes the confirmed selection", async () => {
		const { changeSelection, client } = view(["off-page", "db", "db"]);
		open();
		await screen.findByText("2 ready · 0 skipped or blocked");
		expect(screen.getByText("Host off-page")).toHaveAttribute(
			"href",
			"/hosts/off-page",
		);
		expect(screen.getAllByText(/Manual reboot/)).toHaveLength(2);
		expect(adminHostsAPI.get.mock.calls).toEqual([["off-page"], ["db"]]);
		expect(adminHostsAPI.getRebootStatus.mock.calls).toEqual([
			["off-page"],
			["db"],
		]);
		expect(dashboardAPI.getWsStatusByApiId.mock.calls).toEqual([
			["api-off-page"],
			["api-db"],
		]);
		expect(adminHostsAPI.reboot).not.toHaveBeenCalled();
		expect(
			screen.getByRole("button", { name: "Reboot 2 ready host(s)" }),
		).toBeDisabled();
		changeSelection(["unreviewed"]);
		confirm();
		await screen.findByRole("button", { name: "Done" });
		expect(adminHostsAPI.reboot.mock.calls).toEqual([["off-page"], ["db"]]);
		expect(
			screen.getAllByText(/Request sent — reboot completion/),
		).toHaveLength(2);
		expect(client.getQueryData(["host-reboot", "db"]).request.status).toBe(
			"pending",
		);
	});

	it.each([
		["offline", available, false, /Agent offline/],
		[
			"unsupported",
			{ ...available, supported: false },
			true,
			/Update this agent/,
		],
		[
			"patching",
			{ ...available, patching: true },
			true,
			/A patch run is in progress/,
		],
		...["pending", "accepted", "requested", "unknown"].map((status) => [
			status,
			{ ...available, request: { status } },
			true,
			/A reboot request is already in progress/,
		]),
	])(
		"skips %s hosts without submitting them",
		async (_, status, connected, reason) => {
			adminHostsAPI.getRebootStatus.mockResolvedValue({ data: status });
			dashboardAPI.getWsStatusByApiId.mockResolvedValue({
				data: { success: true, data: { connected } },
			});
			view(["blocked"]);
			open();
			await screen.findByText("0 ready · 1 skipped or blocked");
			expect(screen.getByText(reason)).toBeInTheDocument();
			expect(screen.getByRole("checkbox")).toBeDisabled();
			expect(
				screen.getByRole("button", { name: "Reboot 0 ready host(s)" }),
			).toBeDisabled();
			expect(adminHostsAPI.reboot).not.toHaveBeenCalled();
		},
	);

	it("submits only ready hosts and displays per-host failures without automatic retries", async () => {
		adminHostsAPI.getRebootStatus.mockImplementation(async (id) => ({
			data: { ...available, patching: id === "blocked" },
		}));
		adminHostsAPI.reboot.mockImplementation(async (id) => {
			if (id === "db")
				throw { response: { data: { error: "Delivery not confirmed" } } };
			return { data: { status: "pending" } };
		});
		view(["off-page", "db", "blocked"]);
		open();
		await screen.findByText("2 ready · 1 skipped or blocked");
		confirm();
		await screen.findByRole("button", { name: "Done" });
		expect(screen.getByRole("status")).toHaveTextContent(
			"1 request(s) sent · 1 not confirmed · 0 remaining · 1 skipped",
		);
		expect(
			screen.getByText(/Not confirmed — Delivery not confirmed/),
		).toHaveTextContent("Check the host before retrying");
		expect(adminHostsAPI.reboot.mock.calls).toEqual([["off-page"], ["db"]]);
		expect(
			screen.queryByRole("button", { name: /Reboot \d+ ready/ }),
		).toBeNull();
	});

	it.each([
		"lookup",
		"status",
		"connection",
		"mismatched ID",
		"incomplete status",
		"incomplete connection",
	])("fails closed for a failed or incomplete %s review", async (failure) => {
		if (failure === "lookup")
			adminHostsAPI.get.mockRejectedValue(new Error("Host not found"));
		if (failure === "status")
			adminHostsAPI.getRebootStatus.mockRejectedValue(new Error("Unavailable"));
		if (failure === "connection")
			dashboardAPI.getWsStatusByApiId.mockRejectedValue(new Error("Offline"));
		if (failure === "mismatched ID")
			adminHostsAPI.get.mockResolvedValue({ data: host("other") });
		if (failure === "incomplete status")
			adminHostsAPI.getRebootStatus.mockResolvedValue({
				data: { supported: true },
			});
		if (failure === "incomplete connection")
			dashboardAPI.getWsStatusByApiId.mockResolvedValue({ data: {} });
		view(["db"]);
		open();
		await screen.findByText("0 ready · 1 skipped or blocked");
		expect(screen.getByRole("checkbox")).toBeDisabled();
		expect(adminHostsAPI.reboot).not.toHaveBeenCalled();
	});

	it("disables an empty selection", () => {
		view([]);
		expect(
			screen.getByRole("button", { name: "Reboot Selected" }),
		).toBeDisabled();
	});

	it("cancels safely, restores focus and ignores a stale review", async () => {
		const pending = deferred();
		adminHostsAPI.get.mockReturnValue(pending.promise);
		const { changeSelection } = view(["old"]);
		open();
		expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(
			screen.getByRole("button", { name: "Reboot Selected" }),
		).toHaveFocus();
		changeSelection(["new"]);
		adminHostsAPI.get.mockResolvedValue({ data: host("new") });
		open();
		await screen.findByText("1 ready · 0 skipped or blocked");
		await act(async () => pending.resolve({ data: host("old") }));
		expect(screen.queryByText("Host old")).toBeNull();
		expect(screen.getByText("Host new")).toBeInTheDocument();
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(adminHostsAPI.reboot).not.toHaveBeenCalled();
	});

	it("locks duplicate clicks and closing while requests are being sent", async () => {
		const pending = deferred();
		adminHostsAPI.reboot.mockReturnValue(pending.promise);
		view(["db"]);
		open();
		await screen.findByText("1 ready · 0 skipped or blocked");
		fireEvent.click(screen.getByRole("checkbox"));
		const submit = screen.getByRole("button", {
			name: "Reboot 1 ready host(s)",
		});
		fireEvent.click(submit);
		fireEvent.click(submit);
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(adminHostsAPI.reboot).toHaveBeenCalledExactlyOnceWith("db");
		await act(async () => pending.resolve({ data: { status: "pending" } }));
		await screen.findByRole("button", { name: "Done" });
	});

	it("bounds review and dispatch concurrency to five hosts", async () => {
		const ids = Array.from({ length: 7 }, (_, i) => `host-${i}`);
		const reviewPending = deferred();
		adminHostsAPI.get.mockImplementation(async (id) => {
			await reviewPending.promise;
			return { data: host(id) };
		});
		view(ids);
		open();
		expect(adminHostsAPI.get).toHaveBeenCalledTimes(5);
		await act(async () => reviewPending.resolve());
		await screen.findByText("7 ready · 0 skipped or blocked");
		const sendPending = deferred();
		adminHostsAPI.reboot.mockReturnValue(sendPending.promise);
		confirm();
		expect(adminHostsAPI.reboot).toHaveBeenCalledTimes(5);
		await act(async () => sendPending.resolve({ data: { status: "pending" } }));
		await screen.findByRole("button", { name: "Done" });
		expect(adminHostsAPI.reboot.mock.calls).toEqual(ids.map((id) => [id]));
	});

	it("traps keyboard focus inside the review", async () => {
		view(["db"]);
		open();
		await screen.findByText("1 ready · 0 skipped or blocked");
		const first = screen.getByRole("link", { name: "Host db" });
		const last = screen.getByRole("button", { name: "Cancel" });
		first.focus();
		fireEvent.keyDown(screen.getByRole("dialog"), {
			key: "Tab",
			shiftKey: true,
		});
		expect(last).toHaveFocus();
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Tab" });
		expect(first).toHaveFocus();
		await waitFor(() => expect(adminHostsAPI.reboot).not.toHaveBeenCalled());
	});

	it("stops unsent batches when the selection UI unmounts", async () => {
		const ids = Array.from({ length: 7 }, (_, i) => `host-${i}`);
		const pending = deferred();
		adminHostsAPI.reboot.mockReturnValue(pending.promise);
		const { unmount } = view(ids);
		open();
		await screen.findByText("7 ready · 0 skipped or blocked");
		confirm();
		expect(adminHostsAPI.reboot).toHaveBeenCalledTimes(5);
		unmount();
		await act(async () => pending.resolve({ data: { status: "pending" } }));
		expect(adminHostsAPI.reboot).toHaveBeenCalledTimes(5);
	});
});
