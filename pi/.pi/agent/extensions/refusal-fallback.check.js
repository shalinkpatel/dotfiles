// Checks refusal-fallback.ts state machine, config parsing, and threshold logic.
// Run: node refusal-fallback.check.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	STATE_ENTRY_TYPE,
	hasVisibleOutput,
	installRefusalFallback,
	isRefusalMessage,
	loadConfig,
	parseModelRef,
} from "./refusal-fallback.ts";

// --- Unit checks for pure helpers ---
assert.deepEqual(parseModelRef("provider/org/model"), { provider: "provider", id: "org/model" });
assert.equal(parseModelRef("no-slash"), undefined);
assert.equal(parseModelRef("/leading"), undefined);
assert.deepEqual(parseModelRef({ provider: "p", id: "m" }), { provider: "p", id: "m" });

const refusalMsg = {
	role: "assistant",
	stopReason: "error",
	errorMessage:
		"API integrators: you can reduce refusals for your users by configuring a fallback model — see https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback",
	content: [{ type: "thinking", thinking: "" }],
};
assert.equal(isRefusalMessage(refusalMsg), true);
assert.equal(hasVisibleOutput(refusalMsg), false);
assert.equal(isRefusalMessage({ role: "assistant", stopReason: "error", rawStopReason: "refusal", content: [] }), true);
assert.equal(isRefusalMessage({ role: "assistant", stopReason: "error", errorMessage: "ECONNREFUSED", content: [] }), false);
assert.equal(isRefusalMessage({ role: "assistant", stopReason: "stop", errorMessage: "refusals-and-fallback", content: [] }), false);
assert.equal(hasVisibleOutput({ content: [{ type: "text", text: "partial answer" }] }), true);
assert.equal(hasVisibleOutput({ content: [{ type: "toolCall", name: "bash" }] }), true);

// --- Config loading (file + env override + disable) ---
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "refusal-fallback-check-"));
const cfgFile = path.join(tmpDir, "refusal-fallback.json");
fs.writeFileSync(cfgFile, JSON.stringify({ fallback: "prov/fallback-a", stickyAfter: 5 }));
assert.deepEqual(loadConfig({ PI_REFUSAL_FALLBACK_CONFIG: cfgFile }), {
	fallbacks: [{ provider: "prov", id: "fallback-a" }],
	stickyAfter: 5,
});
assert.deepEqual(
	loadConfig({
		PI_REFUSAL_FALLBACK_CONFIG: cfgFile,
		PI_REFUSAL_FALLBACK_MODEL: "p1/m1, p2/org/m2",
		PI_REFUSAL_FALLBACK_THRESHOLD: "3",
	}),
	{
		fallbacks: [
			{ provider: "p1", id: "m1" },
			{ provider: "p2", id: "org/m2" },
		],
		stickyAfter: 3,
	},
);
assert.deepEqual(
	loadConfig({ PI_REFUSAL_FALLBACK_CONFIG: cfgFile, PI_REFUSAL_FALLBACK_MODEL: "" }),
	{ fallbacks: [], stickyAfter: 5 },
);
fs.rmSync(tmpDir, { recursive: true, force: true });

// --- State machine: refusals 1..4 restore original model; refusal 5 stays on fallback ---
function makeHarness(stickyAfter = 5) {
	const primary = { provider: "prov", id: "primary-model", name: "Primary" };
	const fallback = { provider: "prov", id: "fallback-model", name: "Fallback" };
	const handlers = new Map();
	const branch = [];
	const notifications = [];
	let currentModel = primary;
	let currentThinking = "high";

	const pi = {
		on(name, fn) {
			handlers.set(name, fn);
		},
		async setModel(m) {
			currentModel = m;
			await handlers.get("model_select")?.({ model: m }, ctx);
			return true;
		},
		setThinkingLevel(level) {
			currentThinking = level;
		},
	};
	const ctx = {
		get model() {
			return currentModel;
		},
		get thinkingLevel() {
			return currentThinking;
		},
		modelRegistry: {
			find(p, id) {
				if (p === primary.provider && id === primary.id) return primary;
				if (p === fallback.provider && id === fallback.id) return fallback;
				return undefined;
			},
		},
		sessionManager: {
			getBranch() {
				return branch;
			},
		},
		ui: {
			notify(msg, level) {
				notifications.push({ msg, level });
			},
		},
	};

	installRefusalFallback(pi, () => ({
		fallbacks: [{ provider: fallback.provider, id: fallback.id }],
		stickyAfter,
	}));

	async function simulateRefusal(entryId) {
		branch.push({ id: entryId, type: "message", message: refusalMsg });
		const res = await handlers.get("agent_before_settle")(
			{ outcome: "error", entries: [], continue: false },
			ctx,
		);
		if (res?.entries) {
			for (const e of res.entries) branch.push(e);
		}
		return res;
	}

	async function settle() {
		await handlers.get("agent_settled")({ aborted: false }, ctx);
	}

	return {
		primary,
		fallback,
		handlers,
		branch,
		notifications,
		ctx,
		simulateRefusal,
		settle,
		setExternalModel(m) {
			currentModel = m;
			return handlers.get("model_select")?.({ model: m }, ctx);
		},
	};
}

const h = makeHarness(5);
for (let i = 1; i <= 4; i++) {
	const res = await h.simulateRefusal(`err-${i}`);
	assert.equal(res?.continue, true, `refusal ${i} should continue`);
	assert.equal(h.ctx.model, h.fallback, `refusal ${i} should switch to fallback`);
	assert.ok(
		res.entries.some((e) => e.type === "context_edit" && e.targetId === `err-${i}` && e.replacement === null),
		`refusal ${i} should drop failed message`,
	);
	assert.ok(
		res.entries.some((e) => e.type === "custom" && e.customType === STATE_ENTRY_TYPE && e.data.count === i && e.data.sticky === false),
		`refusal ${i} should record non-sticky state`,
	);

	// If fallback itself refuses in the same run, loop guard stops immediately.
	const loopRes = await h.simulateRefusal(`err-${i}-fb`);
	assert.equal(loopRes, undefined, "fallback refusing in the same run must not loop");

	// After run settles, primary model is restored for refusals 1..4.
	await h.settle();
	assert.equal(h.ctx.model, h.primary, `refusal ${i} should restore primary after settle`);
}

// 5th refusal switches to fallback and STAYS on fallback after settle.
const res5 = await h.simulateRefusal("err-5");
assert.equal(res5?.continue, true, "refusal 5 should continue");
assert.equal(h.ctx.model, h.fallback, "refusal 5 should switch to fallback");
assert.ok(
	res5.entries.some((e) => e.type === "custom" && e.customType === STATE_ENTRY_TYPE && e.data.count === 5 && e.data.sticky === true),
	"refusal 5 should record sticky=true",
);
await h.settle();
assert.equal(h.ctx.model, h.fallback, "after 5th refusal, model must stay on fallback");

// Manual model switch after temporary fallback cancels restoration.
const h2 = makeHarness(5);
await h2.simulateRefusal("err-m1");
assert.equal(h2.ctx.model, h2.fallback);
const thirdModel = { provider: "prov", id: "user-choice", name: "UserChoice" };
await h2.setExternalModel(thirdModel);
await h2.settle();
assert.equal(h2.ctx.model, thirdModel, "manual model change must not be overwritten on settle");

// Resuming a session restores refusalCount from branch entries (4 -> next refusal is 5th/sticky).
const h3 = makeHarness(5);
h3.branch.push({ type: "custom", customType: STATE_ENTRY_TYPE, data: { count: 4, sticky: false } });
await h3.handlers.get("session_start")({}, h3.ctx);
const resResume = await h3.simulateRefusal("err-resume");
assert.equal(resResume?.continue, true);
assert.equal(h3.ctx.model, h3.fallback);
await h3.settle();
assert.equal(h3.ctx.model, h3.fallback, "resumed session at count=4 should become sticky on next refusal");

console.log("refusal-fallback: ok");
