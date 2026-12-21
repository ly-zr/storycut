"""Step 4: fact checking of the script against Wikipedia and Wikidata (ADR 0056).

The interface submits `facts.check` with the paragraphs of one chapter. The job:
1. asks the text model for the checkable claims (dates, numbers, names, events), each with
   its words in the script and the Wikipedia article to look it up in;
2. fetches the article (Wikipedia of the script language, else English Wikipedia) and the
   Wikidata item behind it; free APIs without a key;
3. keeps the passages of the article that share words and numbers with the claim, and the
   dates and numbers of the Wikidata item;
4. asks the text model to judge every claim only by that evidence: confirmed, not found or
   contradicts (with what the source says instead), and which source decides it.

Jobs return results; the interface writes the claims into project.facts. The web engine
mirrors this module in app/src/web/pipeline/facts.ts; prompts and evidence texts are kept
identical by engine/tests/fixtures/prompt_cases.json.
"""

from __future__ import annotations

import math
import re
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..prompts import render
from ..providers.llm import LlmChain
from ..providers.llm.structured import generate_structured
from ..providers.media import USER_AGENT
from .writing import Topic, language_name, messages, topic_block

MAX_CLAIMS = 12
MAX_PARAGRAPHS = 60
MAX_PARAGRAPH_CHARS = 6000
MAX_QUOTE = 160
MAX_CLAIM = 300
MAX_FOUND = 400
PASSAGE_WORDS_CHARS = 700
EVIDENCE_CHARS = 2500
WIKIDATA_VALUES = 3

Status = Literal["confirmed", "not_found", "contradicts"]
STATUSES: tuple[str, ...] = ("confirmed", "not_found", "contradicts")

# Dates and numbers of a Wikidata item worth checking a documentary against.
WIKIDATA_PROPERTIES: dict[str, str] = {
    "P569": "date of birth",
    "P570": "date of death",
    "P571": "inception",
    "P576": "dissolved or abolished",
    "P580": "start time",
    "P582": "end time",
    "P585": "point in time",
    "P577": "publication date",
    "P1619": "date of official opening",
    "P606": "first flight",
    "P729": "service entry",
    "P730": "service retirement",
    "P1082": "population",
    "P2046": "area",
    "P2043": "length",
    "P2044": "elevation above sea level",
    "P2048": "height",
    "P1120": "number of deaths",
    "P1339": "number of injured",
    "P1590": "number of casualties",
    "P1098": "number of speakers",
}
UNITS = {
    "Q712226": "km²",
    "Q11573": "m",
    "Q828224": "km",
    "Q25343": "m²",
    "Q35852": "ha",
}
_WORD = re.compile(r"[^\W_]+")
_DIGIT = re.compile(r"\d")
_TIME = re.compile(r"^([+-])0*(\d+)-(\d\d)-(\d\d)T")


# -- params and answers ---------------------------------------------------------------------
class ParagraphText(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    text: str = Field(min_length=1, max_length=MAX_PARAGRAPH_CHARS)


class CheckParams(BaseModel):
    model_config = ConfigDict(extra="ignore")
    language: str = "en"
    topic: dict[str, Any] = Field(default_factory=lambda: {"title": "(untitled)"})
    title: str = ""
    chapter_title: str = ""
    paragraphs: list[ParagraphText] = Field(min_length=1, max_length=MAX_PARAGRAPHS)


class ExtractAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")
    claims: list[Any] = Field(default_factory=list)


class VerifyAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")
    verdicts: list[Any] = Field(default_factory=list)


# -- text helpers (same results as the web engine) ------------------------------------------
def clean(value: Any) -> str:
    return " ".join(str(value if value is not None else "").split())


def _number(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return 0


def tokens(text: str) -> set[str]:
    """Words for matching a claim with a passage: numbers whole, words by their first 6
    letters (so that inflected forms of Russian or German words still match)."""
    out: set[str] = set()
    for word in _WORD.findall(text.lower()):
        if _DIGIT.search(word):
            out.add(word)
        elif len(word) >= 3:
            out.add(word[:6])
    return out


def passages(extract: str) -> list[str]:
    """Paragraphs of an article without section headings, long ones cut at word ends."""
    out: list[str] = []
    for line in extract.split("\n"):
        line = clean(line)
        if not line or line.startswith("="):
            continue
        part = ""
        for word in line.split(" "):
            if part and len(part) + 1 + len(word) > PASSAGE_WORDS_CHARS:
                out.append(part)
                part = word
            else:
                part = f"{part} {word}" if part else word
        if part:
            out.append(part)
    return out


def select_passages(extract: str, claim: str, quote: str) -> str:
    """The lead of the article and the passages sharing most words with the claim, in
    article order, within EVIDENCE_CHARS."""
    units = passages(extract)
    if not units:
        return ""
    wanted = tokens(f"{claim} {quote}")
    scored: list[tuple[int, int]] = []
    for index, unit in enumerate(units):
        if index == 0:
            continue
        shared = wanted & tokens(unit)
        score = sum(3 if _DIGIT.search(t) else 1 for t in shared)
        if score > 0:
            scored.append((score, index))
    scored.sort(key=lambda item: (-item[0], item[1]))
    chosen = {0}
    total = len(units[0])
    for _score, index in scored:
        if total + len(units[index]) > EVIDENCE_CHARS:
            continue
        chosen.add(index)
        total += len(units[index])
    return "\n".join(units[i] for i in sorted(chosen))


def format_time(value: dict[str, Any]) -> str:
    match = _TIME.match(str(value.get("time", "")))
    if not match:
        return ""
    sign, year_text, month, day = match.groups()
    year = int(year_text)
    precision = _number(value.get("precision"))
    era = " BC" if sign == "-" else ""
    if precision >= 11:
        return f"{year}-{month}-{day}{era}"
    if precision == 10:
        return f"{year}-{month}{era}"
    if precision == 9:
        return f"{year}{era}"
    if precision == 8:
        return f"{year}s{era}"
    if precision == 7:
        return f"{math.ceil(year / 100)}th century{era}"
    return ""


def format_quantity(value: dict[str, Any]) -> str:
    amount = str(value.get("amount", "")).lstrip("+")
    if not amount:
        return ""
    unit = str(value.get("unit", "")).rsplit("/", 1)[-1]
    return f"{amount} {UNITS[unit]}" if unit in UNITS else amount


def wikidata_facts(entity: dict[str, Any]) -> list[str]:
    """Lines "- label: value; value" for the dates and numbers of a Wikidata item."""
    claims = entity.get("claims")
    if not isinstance(claims, dict):
        return []
    lines: list[str] = []
    for prop, label in WIKIDATA_PROPERTIES.items():
        values: list[str] = []
        statements = claims.get(prop)
        for statement in statements if isinstance(statements, list) else []:
            snak = statement.get("mainsnak", {}) if isinstance(statement, dict) else {}
            data = snak.get("datavalue", {}) if isinstance(snak, dict) else {}
            if not isinstance(data, dict) or not isinstance(data.get("value"), dict):
                continue
            if data.get("type") == "time":
                text = format_time(data["value"])
            elif data.get("type") == "quantity":
                text = format_quantity(data["value"])
            else:
                text = ""
            if text and text not in values:
                values.append(text)
            if len(values) >= WIKIDATA_VALUES:
                break
        if values:
            lines.append(f"- {label}: " + "; ".join(values))
    return lines


def entity_label(entity: dict[str, Any], language: str) -> str:
    labels = entity.get("labels")
    if not isinstance(labels, dict):
        return ""
    for code in (language, "en"):
        item = labels.get(code)
        if isinstance(item, dict) and item.get("value"):
            return str(item["value"])
    return ""


def wikipedia_url(language: str, title: str) -> str:
    return f"https://{language}.wikipedia.org/wiki/" + title.replace(" ", "_")


def wikidata_url(qid: str) -> str:
    return f"https://www.wikidata.org/wiki/{qid}"


def evidence_items(claim: dict[str, Any], language: str) -> list[dict[str, Any]]:
    """The evidence of one claim: its article passages and its Wikidata facts, each with the
    source it comes from. `claim["page"]` is the page found for it (or None)."""
    page = claim.get("page")
    if not isinstance(page, dict):
        return []
    items: list[dict[str, Any]] = []
    text = select_passages(str(page.get("extract", "")), claim["claim"], claim["quote"])
    wiki = str(page.get("wiki", language))
    if text:
        items.append(
            {
                "kind": "wikipedia",
                "title": f"Wikipedia ({wiki}): {page['title']}",
                "url": str(page.get("url") or wikipedia_url(wiki, str(page["title"]))),
                "text": text,
            }
        )
    entity = page.get("entity")
    if isinstance(entity, dict) and entity.get("id"):
        facts = wikidata_facts(entity)
        if facts:
            label = entity_label(entity, language) or str(page["title"])
            items.append(
                {
                    "kind": "wikidata",
                    "title": f"Wikidata: {label} ({entity['id']})",
                    "url": wikidata_url(str(entity["id"])),
                    "text": "\n".join(facts),
                }
            )
    return items


# -- prompts --------------------------------------------------------------------------------
def extract_prompt(params: dict[str, Any]) -> str:
    p = CheckParams(**params)
    paragraphs = "\n".join(f"{i + 1}. {clean(item.text)}" for i, item in enumerate(p.paragraphs))
    return render(
        "facts_extract",
        topic=topic_block(Topic(**p.topic)),
        title=clean(p.title) or "(untitled)",
        chapter_title=clean(p.chapter_title),
        count=len(p.paragraphs),
        paragraphs=paragraphs,
        max_claims=MAX_CLAIMS,
        language_name=language_name(p.language),
    )


def verify_prompt(language: str, claims: list[dict[str, Any]]) -> str:
    blocks: list[str] = []
    for number, claim in enumerate(claims, start=1):
        lines = [f"Claim {number}: {claim['claim']}", f'Said in the video: "{claim["quote"]}"']
        items = evidence_items(claim, language)
        if not items:
            lines.append("Evidence: none found.")
        else:
            lines.append("Evidence:")
            for index, item in enumerate(items, start=1):
                lines.append(f"[{index}] {item['title']}\n{item['text']}")
        blocks.append("\n".join(lines))
    return render("facts_verify", claims="\n\n".join(blocks), language_name=language_name(language))


def clean_claims(items: list[Any], paragraph_ids: list[str]) -> list[dict[str, Any]]:
    """Valid claims from the model, at most MAX_CLAIMS, each once."""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        number = _number(item.get("paragraph"))
        claim = clean(item.get("claim"))[:MAX_CLAIM]
        if not 1 <= number <= len(paragraph_ids) or not claim or claim.lower() in seen:
            continue
        seen.add(claim.lower())
        out.append(
            {
                "paragraph_id": paragraph_ids[number - 1],
                "quote": clean(item.get("quote"))[:MAX_QUOTE],
                "claim": claim,
                "query": clean(item.get("query"))[:200],
                "query_en": clean(item.get("query_en"))[:200],
            }
        )
        if len(out) >= MAX_CLAIMS:
            break
    return out


def apply_verdicts(
    claims: list[dict[str, Any]], verdicts: list[Any], language: str
) -> list[dict[str, Any]]:
    """The checked claims: status, what the source says instead, and the deciding source."""
    by_number: dict[int, dict[str, Any]] = {}
    for item in verdicts:
        if isinstance(item, dict):
            number = _number(item.get("claim"))
            if 1 <= number <= len(claims) and number not in by_number:
                by_number[number] = item
    out: list[dict[str, Any]] = []
    for number, claim in enumerate(claims, start=1):
        items = evidence_items(claim, language)
        verdict = by_number.get(number, {})
        status = clean(verdict.get("status")).lower().replace(" ", "_")
        if status not in STATUSES or not items:
            status = "not_found"
        sources: list[dict[str, str]] = []
        if status != "not_found":
            index = _number(verdict.get("source"))
            item = items[index - 1] if 1 <= index <= len(items) else items[0]
            sources.append({"kind": item["kind"], "title": item["title"], "url": item["url"]})
        out.append(
            {
                "paragraph_id": claim["paragraph_id"],
                "quote": claim["quote"],
                "claim": claim["claim"],
                "status": status,
                "found": clean(verdict.get("found"))[:MAX_FOUND] if status == "contradicts" else "",
                "sources": sources,
            }
        )
    return out


# -- Wikipedia and Wikidata -----------------------------------------------------------------
def page_query(wiki: str, query: str) -> tuple[str, dict[str, str]]:
    return f"https://{wiki}.wikipedia.org/w/api.php", {
        "action": "query",
        "format": "json",
        "formatversion": "2",
        "origin": "*",
        "redirects": "1",
        "generator": "search",
        "gsrsearch": query,
        "gsrlimit": "1",
        "prop": "extracts|pageprops|info",
        "inprop": "url",
        "explaintext": "1",
        "exsectionformat": "wiki",
        "ppprop": "wikibase_item",
    }


def entities_query(ids: list[str], language: str) -> tuple[str, dict[str, str]]:
    return "https://www.wikidata.org/w/api.php", {
        "action": "wbgetentities",
        "format": "json",
        "origin": "*",
        "ids": "|".join(ids),
        "props": "claims|labels",
        "languages": language if language == "en" else f"{language}|en",
    }


def page_of(wiki: str, data: Any) -> dict[str, Any] | None:
    pages = data.get("query", {}).get("pages") if isinstance(data, dict) else None
    if not isinstance(pages, list) or not pages or not isinstance(pages[0], dict):
        return None
    page = pages[0]
    if page.get("missing") or not page.get("title"):
        return None
    props = page.get("pageprops")
    return {
        "wiki": wiki,
        "title": str(page["title"]),
        "url": str(page.get("fullurl") or wikipedia_url(wiki, str(page["title"]))),
        "extract": str(page.get("extract", "")),
        "qid": str(props.get("wikibase_item", "")) if isinstance(props, dict) else "",
    }


class Encyclopedia:
    """Wikipedia pages and Wikidata items for the claims of one job, each fetched once."""

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http
        self._pages: dict[tuple[str, str], dict[str, Any] | None] = {}

    async def _get(self, url: str, params: dict[str, str]) -> Any:
        try:
            response = await self._http.get(
                url, params=params, headers={"User-Agent": USER_AGENT}, timeout=30
            )
        except httpx.HTTPError as exc:
            raise RuntimeError(f"{url.split('/')[2]} is unreachable: {type(exc).__name__}") from exc
        if response.status_code != 200:
            raise RuntimeError(f"{url.split('/')[2]} answered {response.status_code}")
        try:
            return response.json()
        except ValueError as exc:
            raise RuntimeError(f"{url.split('/')[2]} answered not JSON") from exc

    async def page(self, wiki: str, query: str) -> dict[str, Any] | None:
        key = (wiki, query.lower())
        if key not in self._pages:
            self._pages[key] = page_of(wiki, await self._get(*page_query(wiki, query)))
        return self._pages[key]

    async def find(self, claim: dict[str, Any], language: str) -> dict[str, Any] | None:
        tries = [(language, claim["query"])]
        if language != "en":
            tries.append(("en", claim["query_en"]))
        for wiki, query in tries:
            if query:
                page = await self.page(wiki, query)
                if page:
                    return page
        return None

    async def entities(self, ids: list[str], language: str) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        for start in range(0, len(ids), 50):
            data = await self._get(*entities_query(ids[start : start + 50], language))
            entities = data.get("entities") if isinstance(data, dict) else None
            for qid, entity in (entities or {}).items():
                if isinstance(entity, dict) and "missing" not in entity:
                    out[qid] = entity
        return out


async def gather_evidence(
    encyclopedia: Encyclopedia, claims: list[dict[str, Any]], language: str, ctx: JobContext
) -> None:
    """Puts the page found for every claim (with its Wikidata item) into claim["page"]."""
    for index, claim in enumerate(claims):
        ctx.check_cancelled()
        ctx.progress(0.25 + 0.5 * index / len(claims), f"looking up claim {index + 1}")
        claim["page"] = await encyclopedia.find(claim, language)
    ids = sorted({c["page"]["qid"] for c in claims if c["page"] and c["page"]["qid"]})
    entities = await encyclopedia.entities(ids, language) if ids else {}
    for claim in claims:
        if claim["page"]:
            claim["page"]["entity"] = entities.get(claim["page"]["qid"])


# -- job handler ----------------------------------------------------------------------------
def make_handlers(chain: LlmChain, http: httpx.AsyncClient) -> dict[str, Any]:
    async def check(ctx: JobContext) -> dict[str, Any]:
        params = CheckParams(**ctx.params)
        ctx.progress(0.05, f"finding claims in {len(params.paragraphs)} paragraph(s)")
        answer, provider = await generate_structured(
            chain,
            messages(params.language, extract_prompt(ctx.params)),
            ExtractAnswer,
            temperature=0.2,
            max_tokens=4096,
        )
        claims = clean_claims(
            answer.claims,  # type: ignore[attr-defined]
            [p.id for p in params.paragraphs],
        )
        if not claims:
            return {"claims": [], "provider": provider}
        await gather_evidence(Encyclopedia(http), claims, params.language, ctx)
        verdicts: list[Any] = []
        if any(evidence_items(c, params.language) for c in claims):
            ctx.check_cancelled()
            ctx.progress(0.8, f"checking {len(claims)} claim(s)")
            judged, provider = await generate_structured(
                chain,
                messages(params.language, verify_prompt(params.language, claims)),
                VerifyAnswer,
                temperature=0.1,
                max_tokens=4096,
            )
            verdicts = judged.verdicts  # type: ignore[attr-defined]
        return {"claims": apply_verdicts(claims, verdicts, params.language), "provider": provider}

    return {"facts.check": check}


def register_facts(queue: JobQueue, chain: LlmChain, http: httpx.AsyncClient) -> None:
    # Online APIs do the work: a network job.
    for kind, handler in make_handlers(chain, http).items():
        queue.register(kind, handler, JobPool.CPU)
