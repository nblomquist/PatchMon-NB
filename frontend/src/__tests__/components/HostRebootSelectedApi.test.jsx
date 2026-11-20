import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import HostRebootSelected from "../../components/host/HostRebootSelected";
import api from "../../utils/api";

const originalAdapter = api.defaults.adapter;
afterEach(() => {
	api.defaults.adapter = originalAdapter;
});

// Exercise the real API helpers and their different wire shapes without a server
// or agent. The adapter cannot deliver a reboot command to any machine.
it("reviews and submits through the existing host, WebSocket and reboot API contracts", async () => {
	const requests = [];
	api.defaults.adapter = async (config) => {
		requests.push([config.method, config.url, config.data]);
		let data;
		switch (`${config.method} ${config.url}`) {
			case "get /hosts/selected":
				data = {
					id: "selected",
					api_id: "api-selected",
					friendly_name: "Selected host",
					needs_reboot: false,
				};
				break;
			case "get /hosts/selected/reboot":
				data = { supported: true, patching: false, request: null };
				break;
			case "get /ws/status/api-selected":
				data = { success: true, data: { connected: true } };
				break;
			case "post /hosts/selected/reboot":
				data = { request_id: "reboot-request", status: "pending" };
				break;
			default:
				throw new Error(`Unexpected API request: ${config.url}`);
		}
		return {
			data,
			status: config.method === "post" ? 202 : 200,
			statusText: "OK",
			headers: {},
			config,
		};
	};
	const client = new QueryClient();
	render(
		<QueryClientProvider client={client}>
			<MemoryRouter>
				<HostRebootSelected selectedHostIds={["selected"]} />
			</MemoryRouter>
		</QueryClientProvider>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Reboot Selected" }));
	await screen.findByText("1 ready · 0 skipped or blocked");
	expect(requests).toHaveLength(3);
	fireEvent.click(screen.getByRole("checkbox"));
	fireEvent.click(
		screen.getByRole("button", { name: "Reboot 1 ready host(s)" }),
	);
	await screen.findByRole("button", { name: "Done" });
	expect(requests).toEqual([
		["get", "/hosts/selected", undefined],
		["get", "/hosts/selected/reboot", undefined],
		["get", "/ws/status/api-selected", undefined],
		["post", "/hosts/selected/reboot", '{"confirmed":true}'],
	]);
	expect(screen.getByRole("status")).toHaveTextContent(
		"1 request(s) sent · 0 not confirmed",
	);
});
