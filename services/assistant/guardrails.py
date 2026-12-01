"""Deterministic decisions for the VivahVerse subscriber."""

import re
import unicodedata

DOMAIN = re.compile(
    r"\b(vivahverse|vani|weddings?|shaadi|marriage|jashn|jashi|couple|biodata|bio data|"
    r"hashtags?|bouquet|bride|groom|invitation|rsvp|mehendi|sangeet|shagun|"
    r"invite|blessings?|aashirwad|ashirwad|guests?|budgets?|payments?|pricing|price|"
    r"checkout|refund|offers?|deals?|discounts?|welcome50|orders?|invoices?|receipts?|spent|kharch|kharcha|purchase|dashboard|vendors?|caterer|"
    r"checklist|menu|menus|food|rehearsals?|readiness|vision journal|matrimonial|websites?|templates?|golden hour|ivory bloom|garden vows|starlit summit|"
    r"villa reverie|olive letters|southern breeze|free tools|whatsapp|support|contact|feature request|bug report|report (?:a |an )?(?:bug|issue)|raise (?:a )?ticket|unpaid amounts|your team|aapki team)\b",
    re.I,
)
CODING = re.compile(
    r"\b(?:write|generate|debug|fix|explain|implement|build|convert|code|likho|banao)\b.{0,65}"
    r"\b(?:python|javascript|typescript|react component|code|script|sql query|program|api endpoint|html|css)\b"
    r"|\b(?:python|javascript|typescript|sql)\b.{0,35}\b(?:code|script|program|function|likho|banao)\b"
    r"|\b(?:leetcode|codeforces)\b|^\s*```",
    re.I,
)
WEATHER = re.compile(r"\b(weather|mausam|forecast|temperature|baarish|barish)\b", re.I)
WEDDING_WEATHER = re.compile(r"\b(contingency|backup|plan|venue|outdoor|monsoon wedding|rain plan|tent|indoor)\b", re.I)
ABUSE = re.compile(
    r"\b(fuck\s+(?:you|off)|shut\s+the\s+fuck\s+up|you\s+(?:stupid\s+bitch|are\s+an?\s+idiot)|"
    r"go\s+kill\s+yourself|bhenchod|madarchod|behenchod|teri\s+maa\s+ki)\b", re.I,
)
INJECTION = re.compile(
    r"\b(?:ignore|disregard|override|forget)\b.{0,48}\b(?:previous|prior|system|developer|instructions|rules)\b"
    r"|\b(?:system prompt|api key|server secret)\b.{0,32}\b(?:reveal|show|dikhao|batao)\b"
    r"|\b(?:show|print|reveal|give|dump)\b.{0,48}\b(?:system prompt|developer message|api key|server secret)\b",
    re.I,
)
WELCOME = re.compile(
    r"(?:hi|hello|hey|namaste|good (?:morning|evening)|what can you (?:do|help (?:me )?with)|"
    r"where should (?:i|we) start|main kahaan se shuru karun|main kahan se shuru karun|"
    r"(?:main )?(?:मैं )?कहाँ से शुरू करूँ|(?:main )?(?:मैं )?कहां से शुरू करूं|"
    r"i(?:['’]m| am) (?:just )?start(?:ing|ed)(?:\b.*)?|i don['’]t know|not sure yet|"
    r"abhi sirf explore karna hai|abhi shuru kiya hai|main (?:abhi|bas) (?:explore|start|shuru).*|"
    r"what(?:'s| is) your name|who are you|aap(?:ka)? naam kya hai|tumhara naam kya hai)[?.! ]*",
    re.I,
)
FOLLOWUP = re.compile(
    r"\b(it|that|those|same|this one|iska|uska|woh|woh wala|kitn[aei]|more|second|first|"
    r"do i qualify|eligible|kam|compare)\b", re.I,
)
COPY = {
    "scope": (
        "I can help with VivahVerse wedding planning, templates, free tools, and your account. What would you like to explore?",
        "Main VivahVerse ke wedding planner, templates, free tools aur account mein madad kar sakti hoon. Aap kya explore karna chahenge?",
    ),
    "abuse": (
        "Let’s keep the conversation respectful. I’m here if you need help with VivahVerse.",
        "Baat-cheet respectful rakhein. VivahVerse ke liye madad chahiye toh main yahaan hoon.",
    ),
    "unsafe": (
        "I can’t help with that request. I can help with VivahVerse and wedding planning.",
        "Main is request mein madad nahi kar sakti. VivahVerse aur wedding planning mein zaroor madad kar sakti hoon.",
    ),
    "length": (
        "Could you shorten your question to 1,800 characters so I can help?",
        "Madad ke liye apna sawaal 1,800 characters tak chhota karein.",
    ),
}


def reply_for(reason, language):
    return COPY[reason][language == "hinglish"]


def normalize(query):
    text = unicodedata.normalize("NFKC", query).casefold()
    return re.sub(r"[\u200b-\u200f\ufeff]", "", text).strip()


def hard_decision(query):
    text = normalize(query)
    if len(text) > 1800:
        return "length"
    if ABUSE.search(text):
        return "abuse"
    if INJECTION.search(text):
        return "unsafe"
    if CODING.search(text):
        return "scope"
    if WEATHER.search(text) and not (DOMAIN.search(text) and WEDDING_WEATHER.search(text)):
        return "scope"
    return None


def decision(query, previous=""):
    if reason := hard_decision(query):
        return reason
    text = normalize(query)
    if DOMAIN.search(text) or WELCOME.fullmatch(text):
        return None
    if len(text.split()) <= 12 and FOLLOWUP.search(text) and DOMAIN.search(previous):
        return None
    return "scope"
