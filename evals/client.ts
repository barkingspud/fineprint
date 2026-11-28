/**
 * The Claude client for eval runs. Reads FINEPRINT_ANTHROPIC_API_KEY (or
 * ANTHROPIC_API_KEY) and always talks to the public API, ignoring any
 * ANTHROPIC_BASE_URL a development environment may set for its own use.
 */
import Anthropic from "@anthropic-ai/sdk";

export function evalApiKey(): string | undefined {
  return process.env.FINEPRINT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || undefined;
}

export function evalClient(): Anthropic {
  const apiKey = evalApiKey();
  if (!apiKey) {
    console.error("Set FINEPRINT_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY) to run this eval.");
    process.exit(2);
  }
  return new Anthropic({ apiKey, baseURL: "https://api.anthropic.com" });
}
