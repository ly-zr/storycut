import { describe, expect, it } from "vitest";
import type { LlmChain } from "../providers/llm";
import { applyVerdicts, cleanClaims, factsHandlers, formatTime, passages, PASSAGE_WORDS_CHARS, selectPassages, tokens, wikidataFacts } from "./facts";

describe("fact checking helpers", () => {
  it("keeps numbers and word stems as tokens", () => {
    expect([...tokens("В 1453 году Константинополь пал, a_b")].sort()).toEqual(["1453", "году", "конста", "пал"].sort());
  });

  it("drops headings and cuts long lines", () => {
    const units = passages("Lead.\n\n== Part ==\n" + Array(300).fill("word").join(" "));
    expect(units[0]).toBe("Lead.");
    expect(units.every((u) => u.length <= PASSAGE_WORDS_CHARS)).toBe(true);
  });

  it("prefers passages sharing numbers", () => {
    const text = "The lead.\nNothing here.\nThe city fell in 1453.\nThe city was big.";
    expect(selectPassages(text, "The city fell in 1453", "")).toBe("The lead.\nThe city fell in 1453.\nThe city was big.");
  });

  it("formats Wikidata dates and numbers", () => {
    const snak = (type: string, value: Record<string, unknown>) => ({ mainsnak: { datavalue: { type, value } } });
    expect(
      wikidataFacts({
        claims: {
          P569: [snak("time", { time: "+1769-08-15T00:00:00Z", precision: 11 })],
          P570: [snak("time", { time: "-0044-03-15T00:00:00Z", precision: 9 })],
          P1082: [snak("quantity", { amount: "+80000" }), { mainsnak: { snaktype: "novalue" } }],
        },
      }),
    ).toEqual(["- date of birth: 1769-08-15", "- date of death: 44 BC", "- population: 80000"]);
    expect(formatTime({ time: "+1500-00-00T00:00:00Z", precision: 7 })).toBe("15th century");
  });

  it("never confirms a claim without evidence", () => {
    const claims = cleanClaims(
      [
        { paragraph: 1, quote: " fell  in 1453 ", claim: "The city fell in 1453.", query: "Fall" },
        { paragraph: "2", claim: "the city fell in 1453." },
        { paragraph: 3, claim: "No such paragraph" },
        { paragraph: 2, claim: "Mehmed was 21.", quote: "21" },
      ],
      ["p1", "p2"],
    );
    expect(claims.map((c) => c.paragraph_id)).toEqual(["p1", "p2"]);
    claims[0]!.page = { wiki: "en", title: "Fall", url: "https://en.wikipedia.org/wiki/Fall", extract: "Fell on 29 May 1453.", entity: null };
    const out = applyVerdicts(claims, [{ claim: 1, status: "Contradicts", found: "29 May", source: 7 }, { claim: 2, status: "confirmed" }], "en");
    expect(out[0]).toMatchObject({ status: "contradicts", found: "29 May", sources: [{ kind: "wikipedia", url: "https://en.wikipedia.org/wiki/Fall" }] });
    expect(out[1]).toMatchObject({ status: "not_found", sources: [] });
  });
});

describe("facts.check", () => {
  it("looks up Wikipedia, then English Wikipedia and Wikidata", async () => {
    const answers = [
      { claims: [{ paragraph: 1, quote: "пал 29 мая 1453 года", claim: "Constantinople fell on 29 May 1453.", query: "Падение", query_en: "Fall of Constantinople" }] },
      { verdicts: [{ claim: 1, status: "confirmed", source: 2 }] },
    ];
    const prompts: string[] = [];
    const chain = {
      generate: async (messages: { content: string }[]) => {
        prompts.push(messages.at(-1)!.content);
        return [JSON.stringify(answers[prompts.length - 1]), "fake"];
      },
    } as unknown as LlmChain;
    const hosts: string[] = [];
    const fetchFn = (async (input: string) => {
      const url = new URL(input);
      hosts.push(url.host);
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
      if (url.host === "ru.wikipedia.org") return json({ batchcomplete: true });
      if (url.host === "en.wikipedia.org") {
        expect(url.searchParams.get("gsrsearch")).toBe("Fall of Constantinople");
        return json({
          query: {
            pages: [
              {
                title: "Fall of Constantinople",
                fullurl: "https://en.wikipedia.org/wiki/Fall_of_Constantinople",
                extract: "The city fell on 29 May 1453.",
                pageprops: { wikibase_item: "Q190029" },
              },
            ],
          },
        });
      }
      return json({
        entities: {
          Q190029: {
            id: "Q190029",
            labels: { ru: { value: "Падение Константинополя" } },
            claims: { P585: [{ mainsnak: { datavalue: { type: "time", value: { time: "+1453-05-29T00:00:00Z", precision: 11 } } } }] },
          },
        },
      });
    }) as unknown as typeof fetch;
    const ctx = {
      params: { language: "ru", topic: { title: "Падение" }, paragraphs: [{ id: "p1", text: "Город пал 29 мая 1453 года." }] },
      signal: new AbortController().signal,
      progress: () => {},
    };
    const result = await factsHandlers(chain, fetchFn)["facts.check"]!(ctx as never);
    expect(hosts).toEqual(["ru.wikipedia.org", "en.wikipedia.org", "www.wikidata.org"]);
    expect(result.claims).toEqual([
      {
        paragraph_id: "p1",
        quote: "пал 29 мая 1453 года",
        claim: "Constantinople fell on 29 May 1453.",
        status: "confirmed",
        found: "",
        sources: [{ kind: "wikidata", title: "Wikidata: Падение Константинополя (Q190029)", url: "https://www.wikidata.org/wiki/Q190029" }],
      },
    ]);
    expect(prompts[1]).toContain("- point in time: 1453-05-29");
  });
});
