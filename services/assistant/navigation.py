"""Conversational next steps for actions the browser has completed."""

from urllib.parse import urlsplit

OUTCOMES = {
    "page": {"arrived", "failed"},
    "section": {"arrived", "failed"},
    "support": {"support-draft", "contact-draft", "failed"},
    "preview": {"opened", "blocked", "shown"},
    "preview_inline": {"shown"},
    "invite": {"opened", "blocked", "failed"},
    "whatsapp": {"opened", "blocked"},
    "call": {"dialer"},
}

# Each localized chip sends a normal question so it also works when typed.
NEXT_STEPS = {
    "biodata": (
        ("The biodata generator is open. You can start adding your details. Want help picking a design?",
         "Biodata generator khul gaya hai. Aap details bharna shuru kar sakte hain. Design chunne mein madad chahiye?"),
        ("Which biodata template would suit me?", "Mere liye kaunsa biodata template sahi hai?"),
    ),
    "planner": (
        ("The wedding planner is open. Want a quick look at what Jashn can help you organise?",
         "Wedding planner khul gaya hai. Dekhein Jashn se aap kya-kya organise kar sakte hain?"),
        ("What’s included in Jashn?", "Jashn mein kya milta hai?"),
    ),
    "jashn-inclusions": (
        ("I’ve opened the Jashn features on the pricing page. Want to see how the budget tracker works?",
         "Jashn pricing page par features khol diye hain. Budget tracker kaise kaam karta hai, dekhein?"),
        ("How does Jashn’s budget tracker work?", "Jashn ka budget tracker kaise kaam karta hai?"),
    ),
    "website": (
        ("The wedding website page is open. Want help finding a design that fits your wedding?",
         "Wedding website page khul gaya hai. Shaadi ke liye sahi design dhoondhne mein madad chahiye?"),
        ("Which wedding website template suits me?", "Mere liye kaunsa wedding website template sahi rahega?"),
    ),
    "readiness": (
        ("The Marriage Readiness Hub is open. Want to choose between the Readiness Check and the Vision Journal?",
         "Marriage Readiness Hub khul gaya hai. Kahan se shuru karein, ismein madad chahiye?"),
        ("What can I do in the Marriage Readiness Hub?", "Marriage Readiness Hub mein kya kar sakte hain?"),
    ),
    "preview": (
        ("I opened the preview in a new tab. We can keep chatting here. Want help comparing wedding website designs?",
         "Maine preview naye tab mein khol diya hai. Yahin se chat jaari rakh sakte hain. Doosre website designs compare karein?"),
        ("Compare wedding website templates", "Wedding website templates compare karein"),
    ),
    "contact": (
        ("The Contact page is open. Would you like to draft a support request?",
         "Contact page khul gaya hai. Support request likhne mein madad chahiye?"),
        ("Help me draft a support request", "Support request ka draft banayein"),
    ),
}


def navigation_reply(mode, outcome, destination, hi):
    if outcome == "shown":
        return ("Sample invitation isi tab mein khul gaya hai." if hi else "The sample invitation is open in this tab."), None
    if outcome == "failed":
        return ("Page abhi nahi khul saka. Dobara try karein." if hi else "I couldn’t open that page. You can try again."), None
    if outcome == "blocked":
        return ("Naya tab block ho gaya. Pop-ups allow karke dobara try karein." if hi
                else "Your browser blocked the new tab. Allow pop-ups and try again."), None
    if outcome == "support-draft":
        return ("Support draft khul gaya hai. Details check karein, zaroorat ho toh screenshots add karein, phir send karein." if hi
                else "Your support draft is open. Review the details, add any screenshots that would help, and send it when you’re ready."), None
    if outcome == "contact-draft":
        return ("Contact form khul gaya hai. Apna naam, email aur draft check karke bhej sakte hain." if hi
                else "The contact form is open. Add your name and email, then review the draft before sending."), None
    if mode in ("whatsapp", "call"):
        if mode == "call":
            return ("Phone app mein number kholne ki request bhej di hai. Call aap confirm kar sakte hain." if hi
                    else "I handed the number to your phone app. You can place the call from there."), None
        return ("WhatsApp naye tab mein khul gaya hai. Message aap jab chahein bhej sakte hain." if hi
                else "WhatsApp opened in a new tab. Send a message whenever you’re ready."), None
    if mode == "invite":
        return ("Maine invitation naye tab mein khol diya hai." if hi else "I opened your invitation in a new tab."), None

    target = urlsplit(destination)
    path = target.path
    if path == "/pricing" and target.fragment == "included":
        message, question = NEXT_STEPS["jashn-inclusions"]
        return message[hi], question[hi]
    if path == "/pricing":
        return ("Jashn ki pricing khul gayi hai." if hi else "You’re on the Jashn pricing page."), None
    if path.startswith("/wedding-website/templates/"):
        return ("Template details khul gayi hain." if hi else "The template details are open. You can preview how the invitation looks from there."), None
    if path.startswith("/biodata-templates/"):
        return ("Design ki details khul gayi hain." if hi else "The biodata design is open. You can review the layout before adding your details."), None
    if path.startswith("/marriage-readiness-hub/"):
        return ("Tool khul gaya hai. Jab ready hon tab shuru karein." if hi else "The tool is open. You can start whenever you’re ready."), None
    topic = "preview" if mode == "preview" else next(
        (name for prefix, name in (
            ("/biodata-", "biodata"),
            ("/wedding-planner", "planner"),
            ("/pricing", "planner"),
            ("/wedding-website", "website"),
            ("/marriage-readiness-hub", "readiness"),
            ("/contact", "contact"),
        ) if path.startswith(prefix)),
        None,
    )
    if topic:
        message, question = NEXT_STEPS[topic]
        if topic == "biodata" and path != "/biodata-generator":
            message = (
                "The biodata designs are open. Want help narrowing down the options?",
                "Biodata designs khul gaye hain. Design chunne mein madad chahiye?",
            )
        return message[hi], question[hi]
    return ("Page khul gaya hai." if hi else "That page is open."), None
