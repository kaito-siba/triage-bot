export type SlackInvocationType = "slash" | "shortcut" | "mention";

export interface SlackRequestContext {
	/** Unique identifier for the triage request */
	id: string;
	/** Invocation type that triggered the triage */
	type: SlackInvocationType;
	/** response_url provided by Slack (empty when not available, e.g., app mentions) */
	responseUrl: string;
	/** Slack channel identifier where the request originated */
	channelId: string;
	/** Thread timestamp when the request should remain threaded */
	threadTs?: string;
	/** Repository target in "owner/name" format */
	repo?: string;
	/** Git reference (branch or tag). Falls back to default branch downstream. */
	ref?: string;
	/** Additional Slack channels to inspect for context, in invocation order */
	extraChannels: string[];
	/** Optional free-form task description supplied by the user */
	taskText?: string;
	/** Original message text captured when the invocation was a shortcut */
	shortcutMessage?: string;
	/** Full text of an app mention event for downstream prompt construction */
	mentionText?: string;
	/** ISO-8601 timestamp captured when the request was received */
	receivedAt: string;
	/** Slack team identifier */
	teamId?: string;
	/** Slack user identifier for the requester */
	userId?: string;
	/** Slash command emitted for slash invocations (e.g., "/triage") */
	command?: string;
}

export class SlackPayloadParsingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SlackPayloadParsingError";
	}
}
