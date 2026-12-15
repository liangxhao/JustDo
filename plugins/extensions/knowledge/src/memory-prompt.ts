import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";

type Prompt = NonNullable<
  Parameters<OpenClawPluginApi["registerMemoryCapability"]>[0]["promptBuilder"]
>;

/** Point to the tools and skills for this turn without loading their workflows. */
export const buildKnowledgeMemoryPrompt: Prompt = ({
  availableTools: tools,
  citationsMode,
  projectKey,
}) => {
  const record = tools.has("knowledge_record");
  const search = tools.has("knowledge_grep")
    ? "search with `knowledge_grep`"
    : tools.has("knowledge_lookup")
      ? "look up exact IDs, titles, or aliases with `knowledge_lookup`"
      : "";
  const read = [search, record ? "read records with `knowledge_record`" : ""].filter(Boolean);
  const recall = tools.has("knowledge_recall");
  if (read.length === 0 && !recall) {
    return [];
  }
  const lines: string[] = [];
  if (read.length > 0) {
    lines.push(
      `When saved facts or prior work matter, ${read.join(" and ")}. See the knowledge-recall skill.`,
    );
    if (citationsMode === "off") {
      lines.push("Omit Knowledge citations unless requested.");
    }
  }

  if (tools.has("knowledge_remember")) {
    lines.push(
      "Before replying, use `knowledge_remember` for new lasting decisions, preferences, constraints, commitments, outcomes, and explicit remember requests. See knowledge-capture. Skip progress, guesses, secrets, and excluded material.",
    );
    if (
      typeof projectKey === "string" &&
      projectKey &&
      !projectKey.startsWith("path:") &&
      !/[\r\n<>`]/.test(projectKey)
    ) {
      lines.push(`Use \`${projectKey}\` as the subject only for claims about this repository.`);
    }
  } else if (
    record &&
    search &&
    tools.has("knowledge_save_page") &&
    tools.has("knowledge_status") &&
    tools.has("knowledge_ontology")
  ) {
    lines.push("For durable page updates, follow the knowledge-capture skill.");
  }

  if (tools.has("knowledge_correct") || tools.has("knowledge_supersede")) {
    lines.push("Follow the knowledge-correct skill for changes to existing claims.");
  }
  if (recall) {
    lines.push("Use `knowledge_recall` only when the owner requests automatic recall.");
  }
  return [...lines, ""];
};
