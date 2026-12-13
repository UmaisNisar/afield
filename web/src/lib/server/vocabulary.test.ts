import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CATEGORIES, SETTINGS, SOCIAL_MODES, TOPICS_BY_FAMILY } from "@/lib/contracts";
import { repoRoot } from "../../../test/db/loader";

/**
 * M7: the web's copy of the AI vocabulary must equal the enricher's (ingest Vocabulary.cs), or the
 * mapper would drop every label the enricher writes with a topic the web doesn't know.
 */
describe("AI vocabulary matches ingest/Afield.Ingest/Enrichment/Vocabulary.cs", () => {
  const cs = readFileSync(join(repoRoot(), "ingest", "Afield.Ingest", "Enrichment", "Vocabulary.cs"), "utf8");
  const list = (src: string) => [...src.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);

  it("has the same topics under the same families, in order", () => {
    const rows = [...cs.matchAll(/\(EventCategory\.(\w+),\s*\[([^\]]*)\]\)/g)];
    expect(rows).toHaveLength(CATEGORIES.length);
    const kebab = (pascal: string) => pascal.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
    const fromCs = Object.fromEntries(rows.map((r) => [kebab(r[1]!), list(r[2]!)]));
    expect(fromCs).toEqual(TOPICS_BY_FAMILY);
  });

  it("has the same setting and social values", () => {
    expect(list(/Settings = \[([^\]]*)\]/.exec(cs)![1]!)).toEqual([...SETTINGS]);
    expect(list(/SocialModes = \[([^\]]*)\]/.exec(cs)![1]!)).toEqual([...SOCIAL_MODES]);
  });
});
