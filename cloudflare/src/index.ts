import { DurableObject, env } from "cloudflare:workers";

type Role = "host" | "guest";

const CORS_HEADERS: Record<string, string> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type",
};

function sanitizeRoomCode(raw: string | null): string | null {
	if (!raw) return null;
	const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
	if (cleaned.length < 3 || cleaned.length > 24) return null;
	return cleaned;
}

export class SignalingRoom extends DurableObject {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);

		if (url.pathname === "/status") {
			const hostOnline = this.ctx.getWebSockets("host").length > 0;
			const guestOnline = this.ctx.getWebSockets("guest").length > 0;
			return Response.json(
				{ hostOnline, guestOnline },
				{ headers: CORS_HEADERS },
			);
		}

		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
			return new Response("Expected WebSocket upgrade", {
				status: 426,
				headers: CORS_HEADERS,
			});
		}

		const roleParam = url.searchParams.get("role");
		if (roleParam !== "host" && roleParam !== "guest") {
			return new Response("Invalid role; expected host or guest", {
				status: 400,
				headers: CORS_HEADERS,
			});
		}

		const role: Role = roleParam;
		const otherRole: Role = role === "host" ? "guest" : "host";

		// Replace any stale socket with the same role
		for (const existing of this.ctx.getWebSockets(role)) {
			try {
				existing.send(
					JSON.stringify({
						type: "replaced",
						reason: "Another connection took this role",
					}),
				);
				existing.close(1000, "Replaced");
			} catch {
				// Ignore already-closed sockets
			}
		}

		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);

		this.ctx.acceptWebSocket(server, [role]);

		const otherPeers = this.ctx.getWebSockets(otherRole);
		const peerPresent = otherPeers.length > 0;

		server.send(
			JSON.stringify({
				type: "welcome",
				role,
				peerPresent,
			}),
		);

		for (const peer of otherPeers) {
			try {
				peer.send(JSON.stringify({ type: "peer-joined", role }));
			} catch {
				// Ignore broken peer sockets
			}
		}

		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
		const tags = this.ctx.getTags(ws);
		const role = tags[0] === "host" ? "host" : "guest";
		const targetRole: Role = role === "host" ? "guest" : "host";

		// Zero-copy binary relay path
		if (typeof message !== "string") {
			for (const peer of this.ctx.getWebSockets(targetRole)) {
				try {
					peer.send(message);
				} catch {
					// Ignore closed sockets
				}
			}
			return;
		}

		// Fast-path ping check without parsing large world frames when unnecessary
		if (message.charCodeAt(0) === 123 && message.length < 96 && message.includes('"ping"')) {
			try {
				const parsed = JSON.parse(message) as { type?: string; ts?: number };
				if (parsed.type === "ping") {
					ws.send(JSON.stringify({ type: "pong", ts: parsed.ts ?? Date.now() }));
					return;
				}
			} catch {
				return;
			}
		}

		for (const peer of this.ctx.getWebSockets(targetRole)) {
			try {
				peer.send(message);
			} catch {
				// Ignore closed sockets
			}
		}
	}

	webSocketClose(ws: WebSocket): void {
		this.notifyPeerLeft(ws);
	}

	webSocketError(ws: WebSocket): void {
		this.notifyPeerLeft(ws);
	}

	private notifyPeerLeft(ws: WebSocket): void {
		const tags = this.ctx.getTags(ws);
		const role = tags[0] === "host" ? "host" : "guest";
		const targetRole: Role = role === "host" ? "guest" : "host";

		// Only notify if no other active socket holds this role
		const remainingSameRole = this.ctx
			.getWebSockets(role)
			.filter((s) => s !== ws);
		if (remainingSameRole.length > 0) return;

		for (const peer of this.ctx.getWebSockets(targetRole)) {
			try {
				peer.send(JSON.stringify({ type: "peer-left", role }));
			} catch {
				// Ignore
			}
		}
	}
}

export default {
	async fetch(request: Request): Promise<Response> {
		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: CORS_HEADERS });
		}

		const url = new URL(request.url);

		if (url.pathname === "/api/health") {
			return Response.json(
				{ ok: true, service: "crystal-coop", version: "3.7.1" },
				{ headers: CORS_HEADERS },
			);
		}

		if (url.pathname === "/api/ws") {
			const room = sanitizeRoomCode(url.searchParams.get("room"));
			if (!room) {
				return new Response("Missing or invalid room code", {
					status: 400,
					headers: CORS_HEADERS,
				});
			}
			const stub = env.SIGNALING_ROOM.getByName(room);
			return stub.fetch(request);
		}

		if (url.pathname === "/api/room") {
			const room = sanitizeRoomCode(url.searchParams.get("room"));
			if (!room) {
				return Response.json(
					{ error: "Missing or invalid room code" },
					{ status: 400, headers: CORS_HEADERS },
				);
			}
			const stub = env.SIGNALING_ROOM.getByName(room);
			return stub.fetch(new Request("https://room.internal/status"));
		}

		return new Response("Not Found", { status: 404, headers: CORS_HEADERS });
	},
} satisfies ExportedHandler;
