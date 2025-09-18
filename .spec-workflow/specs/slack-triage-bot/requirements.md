# Requirements Document

## Introduction

The triage-bot application server ingests Slack requests, consults external Slack and GitHub MCP servers, and returns a first-pass triage summary that guides responders on next steps.

## Alignment with Product Vision

This feature operationalizes the Slack-driven triage experience described in docs/specification.md by automating the initial investigation from the channel where work is requested, adding optional channel scope, and grounding recommendations with GitHub evidence via MCP.

## Requirements

### Requirement 1

**User Story:** As a Slack user submitting a triage request, I want the bot to acknowledge my command and collect the relevant inputs so that I receive a timely, context-aware triage summary in the originating thread.

#### Acceptance Criteria

1. WHEN a slash command, message shortcut, or app mention is received THEN the system SHALL acknowledge within 3 seconds and persist the request context for later processing.
2. IF the slash command payload omits `ref` THEN the system SHALL resolve the repository’s default branch using the provided `repo` value.
3. WHEN the request originated from a message shortcut THEN the system SHALL capture and store the original message text alongside any optional `task_text`.

### Requirement 2

**User Story:** As an on-call engineer relying on the triage bot, I want it to gather the most relevant Slack and GitHub context automatically so that the generated summary references verifiable evidence.

#### Acceptance Criteria

1. WHEN processing begins THEN the system SHALL query the Slack MCP default channel matching the invocation channel before querying any extra channels.
2. IF `extra_channels` are provided THEN the system SHALL search each of those channels in order after the default channel.
3. WHEN accessing GitHub files THEN the system SHALL use the GitHub MCP server with read-only tooling to retrieve file listings and contents for the specified `repo@ref`.

### Requirement 3

**User Story:** As a requester receiving the triage response, I want the output to follow the agreed structure and highlight needed follow-ups so that I can act immediately.

#### Acceptance Criteria

1. WHEN the triage data is compiled THEN the system SHALL produce JSON that satisfies the documented schema (summary, approach, missing, cautions, estimateMinutes, priority, rationale, repoRefs).
2. IF the LLM response violates the schema THEN the system SHALL retry once with structured output enforcement before returning an error to the user.
3. WHEN posting to Slack THEN the system SHALL render the triage content in a Block Kit message within the original thread and include an optional TickTick action button when configuration allows.

### Requirement 4

**User Story:** As a service owner, I want resilient error handling so that users are informed, and operators can diagnose integration issues quickly.

#### Acceptance Criteria

1. WHEN either MCP server returns an error THEN the system SHALL post a Slack message indicating manual follow-up is required and log the MCP URL and HTTP status without storing message bodies.
2. IF an authorization failure occurs with Slack or GitHub MCP THEN the system SHALL provide a Slack checklist of the required tokens and scopes.
3. WHEN triage processing exceeds the predefined time budget THEN the system SHALL send a progress update through `response_url` with the expected completion timing.

## Non-Functional Requirements

### Code Architecture and Modularity
- Single Responsibility Principle: Keep HTTP intake, Slack orchestration, MCP client wrappers, and LLM orchestration in isolated modules.
- Modular Design: Implement reusable utilities for Slack payload parsing, MCP tool invocation, and Block Kit formatting.
- Dependency Management: Encapsulate third-party SDKs behind adapter layers to simplify testing and substitution.
- Clear Interfaces: Define explicit contracts between request ingestion, orchestration workflow, and delivery components.

### Performance
- End-to-end triage turnaround (ack to final response) SHOULD remain under 30 seconds for typical cases.
- MCP tool calls SHOULD be batched or sequenced to minimize redundant queries and token usage.

### Security
- All outbound MCP connections SHALL use TLS and authenticate with least-privilege tokens.
- Sensitive tokens SHALL be sourced from environment variables without logging their values.

### Reliability
- The system SHALL tolerate transient MCP failures by retrying idempotent calls when safe and surfacing recoverable states in logs.
- Request handling SHALL persist enough context to resume processing after transient worker restarts within the Slack 30-minute response window.

### Usability
- Slack responses SHALL be concise, highlighting summary and next actions at the top.
- Error notifications SHALL include actionable guidance for users to rectify configuration issues.
