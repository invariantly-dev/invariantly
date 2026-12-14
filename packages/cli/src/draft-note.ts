import { parseDocument } from "yaml";

// `validate` / `check` recognise a draft given as the registry (.ai/specs/2026-12-13-init.md,
// "validate / check recognise a draft"). Pure: reads only the text it is given, never a file (INV-03).

/** First line of a draft written by `invariantly link` (link.ts `draftHeader`, with YAML's `#`). */
const LINK_HEADER = "# Draft test links written by `invariantly link`";
/** First line of a draft written by `invariantly propose` (propose.ts `draftHeader`, with YAML's `#`). */
const PROPOSE_HEADER = "# Draft registry written by `invariantly propose`";

export const LINK_DRAFT_NOTE =
  "This is a link draft from invariantly link, not a registry: restore invariants.yaml (for example from git), then run invariantly apply invariants.links.proposed.yaml.";
export const PROPOSE_DRAFT_NOTE =
  "This file still starts with the propose draft header: review each rule's status, then delete the header lines.";

/**
 * Which draft `text` is, judged by its content only: `link` for a top-level `links` or `no_test_found`
 * key or the link draft header as first line; `propose` for the propose draft header as first line;
 * otherwise nothing (a registry written by `invariantly init` included).
 */
export function draftKind(text: string): "link" | "propose" | undefined {
  const first = (text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "").trimEnd();
  if (first.startsWith(LINK_HEADER) || hasLinkKeys(text)) return "link";
  if (first.startsWith(PROPOSE_HEADER)) return "propose";
  return undefined;
}

function hasLinkKeys(text: string): boolean {
  let data: unknown;
  try {
    data = parseDocument(text).toJS();
  } catch {
    return false;
  }
  return typeof data === "object" && data !== null && !Array.isArray(data) && ("links" in data || "no_test_found" in data);
}
