import type { MemoryPromptSectionBuilder } from "openclaw/plugin-sdk/memory-host-core";
import { truncateUtf16Safe } from "openclaw/plugin-sdk/text-utility-runtime";
import { compareWikiClaimSummaries } from "./claim-health.js";
import {
  loadMemoryWikiCompiledCache,
  type MemoryWikiCompiledCacheSnapshot,
  type MemoryWikiCompiledDigestClaim,
  type MemoryWikiCompiledDigestPage,
} from "./compiled-cache.js";
import type { MemoryWikiConfigResolver, ResolvedMemoryWikiConfig } from "./config.js";

const DIGEST_MAX_PAGES = 4;
const DIGEST_MAX_CLAIMS_PER_PAGE = 2;
const DIGEST_MAX_PAGE_TITLE_CHARS = 160;
const DIGEST_MAX_CLAIM_CHARS = 700;
const DIGEST_MAX_PROMPT_CHARS = 2_800;

function rankPromptDigestPage(page: MemoryWikiCompiledDigestPage): number {
  return (
    (page.contradictions?.length ?? 0) * 6 +
    (page.questions?.length ?? 0) * 4 +
    Math.min(page.claimCount ?? 0, 6) * 2 +
    Math.min(page.topClaims?.length ?? 0, 3)
  );
}

function formatPromptClaim(claim: MemoryWikiCompiledDigestClaim): string {
  const qualifiers = [
    claim.status?.trim() ? `status ${claim.status.trim()}` : null,
    claim.confidence !== undefined ? `confidence ${claim.confidence.toFixed(2)}` : null,
    claim.freshnessLevel?.trim() ? `freshness ${claim.freshnessLevel.trim()}` : null,
  ].filter(Boolean);
  if (qualifiers.length === 0) {
    return claim.text;
  }
  return `${claim.text} (${qualifiers.join(", ")})`;
}

function buildDigestPromptSection(
  digest: MemoryWikiCompiledCacheSnapshot["digest"] | undefined,
): string[] {
  if (!digest?.pages?.length) {
    return [];
  }

  const selectedPages = digest.pages
    .filter(
      (page) =>
        (page.claimCount ?? 0) > 0 ||
        (page.questions?.length ?? 0) > 0 ||
        (page.contradictions?.length ?? 0) > 0,
    )
    .toSorted((left, right) => {
      const leftScore = rankPromptDigestPage(left);
      const rightScore = rankPromptDigestPage(right);
      if (leftScore !== rightScore) {
        return rightScore - leftScore;
      }
      return left.title.localeCompare(right.title);
    })
    .slice(0, DIGEST_MAX_PAGES);

  if (selectedPages.length === 0) {
    return [];
  }

  const lines = [
    "## Compiled Wiki Snapshot",
    `Compiled wiki currently tracks ${digest.claimCount ?? 0} claims across ${selectedPages.length} high-signal pages.`,
  ];
  lines.push(`Contradiction clusters: ${digest.contradictionCount}.`);
  for (const page of selectedPages) {
    const details = [
      page.kind,
      `${page.claimCount} claims`,
      (page.questions?.length ?? 0) > 0 ? `${page.questions?.length} open questions` : null,
      (page.contradictions?.length ?? 0) > 0
        ? `${page.contradictions?.length} contradiction notes`
        : null,
    ].filter(Boolean);
    lines.push(
      `- ${truncateUtf16Safe(page.title, DIGEST_MAX_PAGE_TITLE_CHARS)}: ${details.join(", ")}`,
    );
    for (const claim of (page.topClaims ?? [])
      .toSorted(compareWikiClaimSummaries)
      .slice(0, DIGEST_MAX_CLAIMS_PER_PAGE)) {
      lines.push(`  - ${truncateUtf16Safe(formatPromptClaim(claim), DIGEST_MAX_CLAIM_CHARS)}`);
    }
  }
  lines.push("");
  return truncateUtf16Safe(lines.join("\n"), DIGEST_MAX_PROMPT_CHARS).split("\n");
}

function buildWikiToolGuidance(availableTools: Set<string>): string[] {
  const hasWikiSearch = availableTools.has("wiki_search");
  const hasWikiGet = availableTools.has("wiki_get");
  const guidance = [
    availableTools.has("memory_search")
      ? "Prefer `memory_search` with `corpus=all` for one recall pass across durable memory and the compiled wiki when both are relevant."
      : "",
    availableTools.has("memory_get")
      ? "For a known path, get an excerpt with `memory_get` and `corpus=wiki` or `corpus=all`."
      : "",
    hasWikiSearch && hasWikiGet
      ? "For wiki-specific ranking or provenance, use `wiki_search` then `wiki_get` for the exact page or imported memory file."
      : hasWikiSearch
        ? "Use `wiki_search` before answering from stored knowledge when you want wiki-specific ranking or provenance details."
        : hasWikiGet
          ? "Use `wiki_get` to inspect specific wiki pages or imported memory files by path/id."
          : "",
    availableTools.has("wiki_apply")
      ? "Use `wiki_apply` for narrow synthesis filing and metadata repair instead of rewriting managed markdown blocks by hand."
      : "",
    availableTools.has("wiki_lint")
      ? "After meaningful wiki updates, run `wiki_lint` before trusting the vault."
      : "",
  ].filter(Boolean);
  return guidance.length > 0
    ? [
        "## Compiled Wiki",
        "Consult the wiki for durable project notes, syntheses, entities, or source-backed facts.",
        ...guidance,
        "",
      ]
    : [];
}

export function createWikiPromptSectionBuilder(): MemoryPromptSectionBuilder {
  return ({ availableTools }) => buildWikiToolGuidance(availableTools);
}

export function createWikiPromptSectionPreparer(params: {
  config: ResolvedMemoryWikiConfig;
  resolveConfig: MemoryWikiConfigResolver;
}) {
  return async ({ agentId }: Parameters<MemoryPromptSectionBuilder>[0]) => {
    // Context-free preparation must not choose or disclose another agent's vault.
    if (params.config.vault.scope === "agent" && !agentId) {
      return [];
    }
    const config = params.resolveConfig(agentId);
    if (!config.context.includeCompiledDigestPrompt) {
      return [];
    }
    const snapshot = await loadMemoryWikiCompiledCache(config);
    return buildDigestPromptSection(snapshot?.digest);
  };
}
