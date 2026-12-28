// Automatic client-side fallback when a model provider refuses a turn (e.g. an
// Anthropic safety-classifier false positive).
//
// Default behavior:
//   - On refusals 1..(stickyAfter - 1) (default 5): switches to the configured
//     fallback model to complete the refused run, then restores the original
//     model and thinking level once the run settles.
//   - Starting on refusal #stickyAfter (default 5): switches to the fallback
//     model and stays on it for the rest of the session.
//
// Configuration (highest precedence first):
//   1. Env vars:
//        PI_REFUSAL_FALLBACK_MODEL="provider/model-id[,provider2/model-id2]"
//          (set to "" to disable)
//        PI_REFUSAL_FALLBACK_THRESHOLD=5
//   2. JSON file at $PI_REFUSAL_FALLBACK_CONFIG or
//      ${PI_CODING_AGENT_DIR:-~/.pi/agent}/refusal-fallback.json:
//        { "fallback": "provider/model-id", "stickyAfter": 5 }
//      ("fallbacks" array of strings or { provider, id } objects is also accepted)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export const STATE_ENTRY_TYPE = "refusal-fallback-state";
export const DEFAULT_STICKY_AFTER = 5;

const REFUSAL_RE = /refusals-and-fallback|refused to complete the request|Provider stopped with: sensitive/i;

export interface ModelRef {
	provider: string;
	id: string;
}

export interface RefusalFallbackConfig {
	fallbacks: ModelRef[];
	stickyAfter: number;
}

export function modelKey(ref: { provider: string; id: string }): string {
	return `${ref.provider}/${ref.id}`;
}

export function parseModelRef(value: unknown): ModelRef | undefined {
	if (typeof value === "string") {
		const trimmed = value.trim();
		const slash = trimmed.indexOf("/");
		if (slash <= 0 || slash === trimmed.length - 1) return undefined;
		return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) };
	}
	if (value && typeof value === "object") {
		const provider = typeof (value as any).provider === "string" ? (value as any).provider.trim() : "";
		const id = typeof (value as any).id === "string" ? (value as any).id.trim() : "";
		if (provider && id) return { provider, id };
	}
	return undefined;
}

function dedupeRefs(refs: ModelRef[]): ModelRef[] {
	const seen = new Set<string>();
	const out: ModelRef[] = [];
	for (const ref of refs) {
		const key = modelKey(ref);
		if (!seen.has(key)) {
			seen.add(key);
			out.push(ref);
		}
	}
	return out;
}

function parsePositiveInt(value: unknown): number | undefined {
	const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
	return Number.isInteger(n) && n >= 1 ? n : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RefusalFallbackConfig {
	const agentDir = env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
	const configPath = env.PI_REFUSAL_FALLBACK_CONFIG || path.join(agentDir, "refusal-fallback.json");

	let fileData: Record<string, unknown> = {};
	try {
		if (fs.existsSync(configPath)) {
			const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				fileData = parsed as Record<string, unknown>;
			}
		}
	} catch {
		// Malformed config disables fallback rather than breaking ordinary turns.
		return { fallbacks: [], stickyAfter: DEFAULT_STICKY_AFTER };
	}

	let fallbacks: ModelRef[] = [];
	if (env.PI_REFUSAL_FALLBACK_MODEL !== undefined) {
		const raw = env.PI_REFUSAL_FALLBACK_MODEL.trim();
		if (raw !== "") {
			fallbacks = raw.split(",").map(parseModelRef).filter((x): x is ModelRef => x !== undefined);
		}
	} else {
		const list = Array.isArray(fileData.fallbacks)
			? fileData.fallbacks
			: fileData.fallback !== undefined
				? [fileData.fallback]
				: [];
		fallbacks = list.map(parseModelRef).filter((x): x is ModelRef => x !== undefined);
	}

	const stickyAfter =
		parsePositiveInt(env.PI_REFUSAL_FALLBACK_THRESHOLD) ??
		parsePositiveInt(fileData.stickyAfter) ??
		DEFAULT_STICKY_AFTER;

	return { fallbacks: dedupeRefs(fallbacks), stickyAfter };
}

export function isRefusalMessage(message: any): boolean {
	if (!message || message.role !== "assistant" || message.stopReason !== "error") {
		return false;
	}
	if (message.rawStopReason === "refusal") return true;
	return typeof message.errorMessage === "string" && REFUSAL_RE.test(message.errorMessage);
}

/** True if the assistant already emitted visible text or a tool call before refusing. */
export function hasVisibleOutput(message: any): boolean {
	if (!Array.isArray(message?.content)) return false;
	return message.content.some(
		(block: any) =>
			(block?.type === "text" && typeof block.text === "string" && block.text.trim() !== "") ||
			block?.type === "toolCall",
	);
}

export function installRefusalFallback(
	pi: ExtensionAPI,
	getConfig: () => RefusalFallbackConfig = () => loadConfig(),
): void {
	let refusalCount = 0;
	let sticky = false;
	let internalSwitch = false;
	const attemptedInRun = new Set<string>();
	let restoreTarget: { model: any; thinkingLevel: any } | undefined;

	function restoreStateFromBranch(ctx: ExtensionContext): void {
		refusalCount = 0;
		sticky = false;
		restoreTarget = undefined;
		attemptedInRun.clear();
		for (const entry of ctx.sessionManager?.getBranch?.() ?? []) {
			if (entry?.type === "custom" && entry.customType === STATE_ENTRY_TYPE && entry.data) {
				const count = parsePositiveInt((entry.data as any).count) ?? 0;
				refusalCount = count;
				sticky = Boolean((entry.data as any).sticky);
			}
		}
	}

	async function switchModel(model: any, thinkingLevel?: any): Promise<boolean> {
		internalSwitch = true;
		try {
			const ok = await pi.setModel(model);
			if (!ok) return false;
			if (thinkingLevel !== undefined && typeof (pi as any).setThinkingLevel === "function") {
				(pi as any).setThinkingLevel(thinkingLevel);
			}
			return true;
		} catch {
			return false;
		} finally {
			internalSwitch = false;
		}
	}

	pi.on("session_start", (_event, ctx) => {
		restoreStateFromBranch(ctx);
	});

	pi.on("model_select", () => {
		if (internalSwitch) return;
		// Respect manual model changes: do not overwrite the user's new selection.
		restoreTarget = undefined;
		sticky = false;
	});

	pi.on("agent_before_settle", async (event: any, ctx: ExtensionContext) => {
		if (event?.continue || event?.outcome !== "error") return;

		const config = getConfig();
		if (config.fallbacks.length === 0) return;

		const branch = ctx.sessionManager?.getBranch?.() ?? [];
		const lastEntry = [...branch].reverse().find(
			(e: any) => e?.type === "message" && e.message?.role === "assistant",
		);
		if (!lastEntry || !isRefusalMessage(lastEntry.message) || hasVisibleOutput(lastEntry.message)) {
			return;
		}

		const currentModel = ctx.model;
		if (!currentModel) return;
		const currentKey = modelKey(currentModel);
		attemptedInRun.add(currentKey);

		let chosen: any;
		for (const ref of config.fallbacks) {
			const key = modelKey(ref);
			if (key === currentKey || attemptedInRun.has(key)) continue;
			const candidate = ctx.modelRegistry?.find(ref.provider, ref.id);
			if (!candidate) continue;
			attemptedInRun.add(key);
			if (await switchModel(candidate)) {
				chosen = candidate;
				break;
			}
		}
		if (!chosen) return;

		refusalCount += 1;
		const hitSticky = refusalCount >= config.stickyAfter;
		if (hitSticky) {
			sticky = true;
			restoreTarget = undefined;
		} else if (!restoreTarget) {
			restoreTarget = { model: currentModel, thinkingLevel: ctx.thinkingLevel };
		}

		const prevLabel = currentModel.name || currentKey;
		const nextLabel = chosen.name || modelKey(chosen);
		const notice = hitSticky
			? `Refusal ${refusalCount}/${config.stickyAfter} on ${prevLabel} — switching to ${nextLabel} for the rest of this session`
			: `Refusal ${refusalCount}/${config.stickyAfter} on ${prevLabel} — retrying on ${nextLabel} (will restore after this run)`;
		try {
			ctx.ui?.notify?.(notice, "warning");
		} catch {}

		return {
			entries: [
				...(event.entries ?? []),
				{ type: "custom", customType: STATE_ENTRY_TYPE, data: { count: refusalCount, sticky } },
				{ type: "context_edit", targetId: lastEntry.id, replacement: null },
			],
			continue: true,
		};
	});

	pi.on("agent_settled", async () => {
		attemptedInRun.clear();
		if (restoreTarget && !sticky) {
			const target = restoreTarget;
			restoreTarget = undefined;
			await switchModel(target.model, target.thinkingLevel);
		}
	});
}

export default function (pi: ExtensionAPI): void {
	installRefusalFallback(pi);
}
