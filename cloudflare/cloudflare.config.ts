import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "crystal-coop",
		compatibilityDate: "2026-10-19",
		entrypoint,
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: ["/api/*"],
		},
		exports: {
			SignalingRoom: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			SIGNALING_ROOM: bindings.durableObject({
				worker: "crystal-coop",
				exportName: "SignalingRoom",
			}),
		},
	},
});
