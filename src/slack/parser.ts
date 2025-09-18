import {
	type SlackInvocationType,
	SlackPayloadParsingError,
	type SlackRequestContext,
} from "./types";

const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";
const JSON_CONTENT_TYPE = "application/json";

interface SlashFormFields {
	[key: string]: string | undefined;
	token?: string;
	team_id?: string;
	team_domain?: string;
	channel_id?: string;
	channel_name?: string;
	user_id?: string;
	user_name?: string;
	command?: string;
	text?: string;
	response_url?: string;
	trigger_id?: string;
	repo?: string;
	ref?: string;
	task_text?: string;
	extra_channels?: string;
	thread_ts?: string;
}

interface SlackShortcutPayload {
	type: string;
	trigger_id?: string;
	callback_id?: string;
	response_url?: string;
	team?: { id?: string };
	user?: { id?: string };
	channel?: { id?: string };
	message?: {
		ts?: string;
		thread_ts?: string;
		text?: string;
		metadata?: Record<string, unknown>;
	};
	state?: Record<string, unknown>;
}

interface SlackAppMentionEventEnvelope {
	type: string;
	team_id?: string;
	event_id?: string;
	event_time?: number;
	event?: {
		type?: string;
		user?: string;
		text?: string;
		ts?: string;
		thread_ts?: string;
		channel?: string;
	};
}

interface ParsedCommandTokens {
	repo?: string;
	ref?: string;
	taskText?: string;
	extraChannels: string[];
}

export function parseSlackRequest(
	rawBody: string,
	contentTypeHeader?: string | null,
): SlackRequestContext {
	if (!rawBody) {
		throw new SlackPayloadParsingError("Slack payload body is empty");
	}

	const contentType = normalizeContentType(contentTypeHeader);
	if (contentType === FORM_CONTENT_TYPE) {
		const fields = parseFormBody(rawBody);
		if (fields.payload) {
			return parseShortcutPayload(JSON.parse(fields.payload));
		}
		return parseSlashCommand(fields as SlashFormFields);
	}

	if (contentType === JSON_CONTENT_TYPE || looksLikeJson(rawBody)) {
		const envelope = JSON.parse(rawBody) as SlackAppMentionEventEnvelope;
		return parseJsonPayload(envelope);
	}

	throw new SlackPayloadParsingError(
		`Unsupported Slack content type: ${contentTypeHeader ?? "unknown"}`,
	);
}

function parseSlashCommand(fields: SlashFormFields): SlackRequestContext {
	const tokens = parseCommandText(fields.text);
	const formExtra = parseExtraChannels(fields.extra_channels);

	const receivedAt = new Date().toISOString();
	const context: SlackRequestContext = {
		id:
			fields.trigger_id ??
			createDeterministicId(
				"slash",
				fields.user_id,
				fields.channel_id,
				receivedAt,
			),
		type: "slash",
		responseUrl: fields.response_url ?? "",
		channelId: fields.channel_id ?? "",
		threadTs: fields.thread_ts || undefined,
		repo: fields.repo ?? tokens.repo,
		ref: fields.ref ?? tokens.ref,
		extraChannels: dedupeStrings([...formExtra, ...tokens.extraChannels]),
		taskText: fields.task_text ?? tokens.taskText ?? coalesceText(fields.text),
		shortcutMessage: undefined,
		mentionText: undefined,
		receivedAt,
		teamId: fields.team_id,
		userId: fields.user_id,
		command: fields.command,
	};

	if (!context.channelId) {
		throw new SlackPayloadParsingError(
			"Slash command payload is missing channel_id",
		);
	}

	return context;
}

function parseShortcutPayload(
	payload: SlackShortcutPayload,
): SlackRequestContext {
	if (!payload || typeof payload !== "object") {
		throw new SlackPayloadParsingError("Slack shortcut payload is malformed");
	}

	if (payload.type !== "message_action" && payload.type !== "shortcut") {
		throw new SlackPayloadParsingError(
			`Unsupported Slack shortcut type: ${payload.type}`,
		);
	}

	const messageText =
		typeof payload.message?.text === "string"
			? payload.message.text
			: undefined;
	const stateValues = parseStateValues(payload.state);
	const stateTokens = parseCommandText(buildStateTokenString(stateValues));
	const messageTokens = parseCommandText(messageText);

	const explicitExtra = findFirstValueByKeys(stateValues, [
		"extra_channels",
		"extra",
		"channels",
	]);
	const extraFromState = parseExtraChannels(explicitExtra);
	const receivedAt = new Date().toISOString();

	const context: SlackRequestContext = {
		id:
			payload.trigger_id ??
			payload.callback_id ??
			createDeterministicId(
				"shortcut",
				payload.user?.id,
				payload.channel?.id,
				receivedAt,
			),
		type: "shortcut",
		responseUrl: payload.response_url ?? "",
		channelId: payload.channel?.id ?? "",
		threadTs: payload.message?.thread_ts ?? payload.message?.ts ?? undefined,
		repo: stateValues.repo ?? stateTokens.repo ?? messageTokens.repo,
		ref: stateValues.ref ?? stateTokens.ref ?? messageTokens.ref,
		extraChannels: dedupeStrings([
			...extraFromState,
			...stateTokens.extraChannels,
			...messageTokens.extraChannels,
		]),
		taskText:
			stateValues.task_text ??
			stateTokens.taskText ??
			messageTokens.taskText ??
			messageText,
		shortcutMessage: messageText,
		mentionText: undefined,
		receivedAt,
		teamId: payload.team?.id,
		userId: payload.user?.id,
		command: undefined,
	};

	if (!context.channelId) {
		throw new SlackPayloadParsingError(
			"Shortcut payload is missing channel information",
		);
	}

	return context;
}

function parseJsonPayload(
	envelope: SlackAppMentionEventEnvelope,
): SlackRequestContext {
	if (envelope.type === "url_verification") {
		throw new SlackPayloadParsingError(
			"URL verification payload cannot be converted to SlackRequestContext",
		);
	}

	const event = envelope.event;
	if (!event || event.type !== "app_mention") {
		throw new SlackPayloadParsingError("Unsupported Slack event payload");
	}

	const tokens = parseCommandText(event.text);
	const receivedAt = new Date().toISOString();

	const context: SlackRequestContext = {
		id:
			envelope.event_id ??
			event.ts ??
			createDeterministicId("mention", event.user, event.channel, receivedAt),
		type: "mention",
		responseUrl: "",
		channelId: event.channel ?? "",
		threadTs: event.thread_ts ?? event.ts ?? undefined,
		repo: tokens.repo,
		ref: tokens.ref,
		extraChannels: tokens.extraChannels,
		taskText: tokens.taskText ?? event.text,
		shortcutMessage: undefined,
		mentionText: event.text,
		receivedAt,
		teamId: envelope.team_id,
		userId: event.user,
		command: undefined,
	};

	if (!context.channelId) {
		throw new SlackPayloadParsingError(
			"App mention payload is missing channel",
		);
	}

	return context;
}

function parseFormBody(body: string): Record<string, string> {
	const params = new URLSearchParams(body);
	const result: Record<string, string> = {};
	for (const [key, value] of params.entries()) {
		result[key] = value;
	}
	return result;
}

function parseCommandText(text?: string): ParsedCommandTokens {
	const tokens: ParsedCommandTokens = { extraChannels: [] };
	if (!text) {
		return tokens;
	}

	let remaining = text;
	const consumed: string[] = [];
	const pattern = /(\b[\w_-]+):((?:"[^"]*")|(?:'[^']*')|(?:<[^>]+>)|(?:\S+))/g;
	let match: RegExpExecArray | null = pattern.exec(text);

	while (match !== null) {
		const [fullMatch, rawKey, rawValue] = match;
		const key = rawKey.toLowerCase();
		const value = stripWrappingQuotes(rawValue);

		switch (key) {
			case "repo":
				tokens.repo = value;
				break;
			case "ref":
				tokens.ref = value;
				break;
			case "extra":
			case "extra_channels":
				tokens.extraChannels.push(...parseExtraChannels(value));
				break;
			case "task":
			case "task_text":
				tokens.taskText = value;
				break;
			default:
				// Unhandled key, leave it in remaining text
				continue;
		}

		consumed.push(fullMatch);
		match = pattern.exec(text);
	}

	if (consumed.length > 0) {
		for (const fragment of consumed) {
			remaining = remaining.replace(fragment, " ");
		}
		remaining = remaining.replace(/\s+/g, " ").trim();
	}

	if (!tokens.taskText && remaining) {
		tokens.taskText = remaining;
	}

	tokens.extraChannels = dedupeStrings(tokens.extraChannels);
	return tokens;
}

function parseExtraChannels(input?: string): string[] {
	if (!input) {
		return [];
	}

	const candidates = input
		.split(/[,\s]+/)
		.map((value) => normalizeChannel(value))
		.filter((value): value is string => Boolean(value));

	return dedupeStrings(candidates);
}

function normalizeChannel(raw: string): string | undefined {
	if (!raw) {
		return undefined;
	}

	let value = raw.trim();
	if (!value) {
		return undefined;
	}

	if (value.startsWith("<#") && value.endsWith(">")) {
		const inner = value.slice(2, -1);
		const pipeIndex = inner.indexOf("|");
		value = pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner;
	}

	return value;
}

function dedupeStrings(values: string[]): string[] {
	return Array.from(new Set(values.filter(Boolean)));
}

function stripWrappingQuotes(value: string): string {
	if (
		(value.startsWith('"') && value.endsWith('"')) ||
		(value.startsWith("'") && value.endsWith("'"))
	) {
		return value.slice(1, -1);
	}
	return value;
}

function normalizeContentType(
	contentTypeHeader?: string | null,
): string | undefined {
	if (!contentTypeHeader) {
		return undefined;
	}

	const [type] = contentTypeHeader.split(";");
	return type.trim().toLowerCase();
}

function looksLikeJson(body: string): boolean {
	const trimmed = body.trim();
	return trimmed.startsWith("{") && trimmed.endsWith("}");
}

function coalesceText(text?: string): string | undefined {
	const value = text?.trim();
	return value ? value : undefined;
}

function parseStateValues(
	state: Record<string, unknown> | undefined,
): Record<string, string> {
	if (!state || typeof state !== "object") {
		return {};
	}

	const values = (state as { values?: Record<string, unknown> }).values;
	if (!values || typeof values !== "object") {
		return {};
	}

	const result: Record<string, string> = {};
	for (const block of Object.values(values)) {
		if (!block || typeof block !== "object") {
			continue;
		}

		for (const action of Object.values(block as Record<string, unknown>)) {
			if (!action || typeof action !== "object") {
				continue;
			}

			const candidate = action as {
				value?: unknown;
				selected_option?: { value?: string };
				selected_options?: Array<{ value?: string }>;
				text?: { text?: string };
				action_id?: string;
				name?: string;
			};

			const key = candidate.action_id ?? candidate.name;

			const value = extractCandidateValue(candidate);
			if (value && key) {
				result[key] = value;
			} else if (value) {
				result.value = value;
			}
		}
	}

	return result;
}

function extractCandidateValue(candidate: {
	value?: unknown;
	selected_option?: { value?: string };
	selected_options?: Array<{ value?: string }>;
	text?: { text?: string };
}): string | undefined {
	if (typeof candidate.value === "string" && candidate.value.trim()) {
		return candidate.value.trim();
	}

	if (candidate.selected_option?.value?.trim()) {
		return candidate.selected_option.value.trim();
	}

	if (candidate.selected_options && candidate.selected_options.length > 0) {
		const joined = candidate.selected_options
			.map((option) => option.value)
			.filter((value): value is string => Boolean(value))
			.join(",");
		if (joined.trim()) {
			return joined.trim();
		}
	}

	if (candidate.text?.text?.trim()) {
		return candidate.text.text.trim();
	}

	return undefined;
}

function buildStateTokenString(values: Record<string, string>): string {
	if (!values || Object.keys(values).length === 0) {
		return "";
	}

	const parts: string[] = [];
	for (const [key, value] of Object.entries(values)) {
		if (!value) {
			continue;
		}

		const normalizedKey = key.toLowerCase();
		if (normalizedKey.includes("repo")) {
			parts.push(`repo:${value}`);
		} else if (normalizedKey === "ref" || normalizedKey.includes("ref")) {
			parts.push(`ref:${value}`);
		} else if (normalizedKey.includes("extra")) {
			parts.push(`extra_channels:${value}`);
		} else if (normalizedKey.includes("task")) {
			parts.push(`task_text:${value}`);
		}
	}

	return parts.join(" ");
}

function createDeterministicId(
	type: SlackInvocationType,
	userId?: string,
	channelId?: string,
	receivedAt?: string,
): string {
	return [
		type,
		userId ?? "anonymous",
		channelId ?? "unknown",
		receivedAt ?? new Date().toISOString(),
	].join(":");
}

function findFirstValueByKeys(
	map: Record<string, string>,
	keys: string[],
): string | undefined {
	for (const key of keys) {
		const direct = map[key];
		if (direct) {
			return direct;
		}
		const matchedEntry = Object.entries(map).find(([k]) =>
			k.toLowerCase().includes(key),
		);
		if (matchedEntry?.[1]) {
			return matchedEntry[1];
		}
	}
	return undefined;
}
