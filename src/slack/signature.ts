import { SlackPayloadParsingError } from "./types";

const SIGNATURE_VERSION = "v0";
const SIGNATURE_HEADER = "x-slack-signature";
const TIMESTAMP_HEADER = "x-slack-request-timestamp";

export interface VerifySlackSignatureOptions {
	headers: Headers;
	body: string;
	signingSecret: string;
	/** Max acceptable drift between header timestamp and now, in seconds */
	toleranceSeconds?: number;
	/** Override for deterministic testing (epoch seconds) */
	nowInSeconds?: number;
}

/**
 * Verifies a Slack request signature using HMAC-SHA256.
 * Returns true when the signature is valid and within the tolerated timestamp window.
 */
export async function verifySlackSignature({
	headers,
	body,
	signingSecret,
	toleranceSeconds = 300,
	nowInSeconds,
}: VerifySlackSignatureOptions): Promise<boolean> {
	if (!signingSecret) {
		throw new SlackPayloadParsingError(
			"Slack signing secret is not configured",
		);
	}

	const timestampRaw = headers.get(TIMESTAMP_HEADER);
	const signatureRaw = headers.get(SIGNATURE_HEADER);

	if (!timestampRaw || !signatureRaw) {
		return false;
	}

	const timestamp = Number(timestampRaw);
	if (!Number.isFinite(timestamp)) {
		return false;
	}

	const currentEpochSeconds = nowInSeconds ?? Math.floor(Date.now() / 1000);
	if (Math.abs(currentEpochSeconds - timestamp) > toleranceSeconds) {
		return false;
	}

	const expectedSignature = await computeSignature(
		body,
		signingSecret,
		timestamp,
	);
	return timingSafeEqual(signatureRaw, expectedSignature);
}

async function computeSignature(
	body: string,
	secret: string,
	timestamp: number,
): Promise<string> {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);

	const baseString = `${SIGNATURE_VERSION}:${timestamp}:${body}`;
	const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(baseString));
	return `${SIGNATURE_VERSION}=${bufferToHex(mac)}`;
}

function bufferToHex(buffer: ArrayBuffer): string {
	return Array.from(new Uint8Array(buffer))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) {
		return false;
	}

	let mismatch = 0;
	for (let i = 0; i < a.length; i += 1) {
		mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}

	return mismatch === 0;
}

export { SIGNATURE_HEADER, TIMESTAMP_HEADER, SIGNATURE_VERSION };
