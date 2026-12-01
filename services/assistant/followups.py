"""Resolve short replies against the last public choices on this thread."""

import re

COMMUNITY = r"hindu|muslim|sikh|jain|christian|general|generic|community[- ]neutral"
REFERENCE = set("""
    please give take navigate go detail page open the preview of show me tell about more details for can you i see want to
    what does cost how much is in that this it one first second third fourth fifth last 1st 2nd 3rd 4th 5th wala
    wali woh yeh uska iska pehla pehle doosra doosre teesra teesre chautha paanchva dikhao kholo khol mujhe ka ki hai
""".split())
POSITIONS = (("first", "1st", "1", "pehla", "pehle"), ("second", "2nd", "2", "doosra", "doosre"), ("third", "3rd", "3", "teesra", "teesre"), ("fourth", "4th", "4", "chautha"), ("fifth", "5th", "5", "paanchva"))


def public_choices(facts):
    if facts.get("topic") == "offers":
        # Only a public topic label crosses turns. Read personal eligibility fresh.
        return {"topic": "offers"}
    if facts.get("private"):
        return {}
    items = [{"name": c["name"], "id": c["id"], "summary": c.get("summary", "")[:220]} for c in facts.get("cards", [])
             if c.get("demo") or c["id"].startswith("biodata-template:")]
    choices = [o["text"] for o in (facts.get("preference") or {}).get("options", [])]
    choices.extend(s["text"] for s in facts.get("suggestions", []))
    return {"items": items, "choices": choices[:6]} if items or choices else {}


def resolve_reference(query, state, selected=None):
    text = " ".join(re.findall(r"[\w-]+", query.casefold()))
    if state.get("topic") == "offers":
        if re.fullmatch(r"(?:how (?:do|are) (?:those|these|they) (?:compare|different)|compare (?:those|them|these)(?: options)?|inme (?:kya )?farak(?: kya hai)?|dono mein kya farak hai)", text):
            return "lookup", "Compare the public website purchase options"
        if re.fullmatch(r"(?:do i qualify|am i eligible|mere liye kaunsa offer hai)", text):
            return "lookup", "What are the current offers?"
    items, choices = state.get("items", []), state.get("choices", [])
    affirmative = text in ("yes", "haan", "sure", "please do")
    if affirmative and state.get("offer_preview"):
        item = next((item for item in items if item["id"] == selected), None)
        if item:
            return "preview", item
    if affirmative and choices:
        if len(choices) == 1:
            return "lookup", choices[0]
        return "clarify", choices
    for choice in choices:
        if text == choice.casefold() and not items:
            return "lookup", choice
    if not items:
        for index, aliases in enumerate(POSITIONS):
            if index < len(choices) and re.fullmatch(r"(?:the )?(?:" + "|".join(aliases) + r")(?: one| wala)?", text):
                return "lookup", choices[index]
        return None
    if re.fullmatch(r"(?:open|show|preview)(?: the)?(?: preview)?(?: of)?(?: the)? (?:number )?\d+(?: one)?", text):
        digits = re.search(r"\d+", text)[0]
        if len(digits) > 2 or not 1 <= int(digits) <= len(items):
            return "clarify", [c["name"] for c in items]
        return "item", items[int(digits) - 1]
    if items[0]["id"].startswith("biodata-template:"):
        match = re.fullmatch(r"(?:(?:show me|i prefer|mujhe|for) )?(?:the )?(" + COMMUNITY +
                             r")(?: (?:one|ones|wala|wali|designs?|templates?|dikhao))*", text)
        if match:
            return "lookup", "Biodata templates: " + match[1]
    words = set(text.split())
    matches = []
    for item in items:
        names = set(re.findall(r"\w+", item["name"].casefold()))
        shared = words & names
        remainder = " ".join(word for word in text.split() if word not in shared)
        if shared and (not remainder or set(remainder.split()) <= REFERENCE):
            matches.append(item)
    if not matches:
        if not text or not words <= REFERENCE:
            # A descriptive reference ("the one with painted scenery") needs semantic
            # matching. Only the last public catalog options are valid candidates.
            if len(words) <= 22 and re.search(r"\b(?:the one with|one that|which of (?:these|those)|inme se|wala design|wali design)\b", text):
                return "interpret", items
            return None
        positions = [i for i, aliases in enumerate(POSITIONS) if words.intersection(aliases)]
        if "last" in words:
            positions.append(len(items) - 1)
        if positions:
            matches = [items[i] for i in sorted(set(positions)) if i < len(items)]
        else:
            matches = [item for item in items if item["id"] == selected] or items
    if len(matches) != 1:
        return "clarify", [c["name"] for c in matches or items]
    return "item", matches[0]
