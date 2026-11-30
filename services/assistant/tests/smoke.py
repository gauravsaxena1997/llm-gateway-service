import asyncio
import json
import os
import sys

import httpx

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from conversation import encoded, signed

URL = os.environ.get("ASSISTANT_SMOKE_URL", "http://127.0.0.1:4212")
SECRET = os.environ["ASSISTANT_SMOKE_SECRET"]
START_CHAT = {
    "type": "threads.create",
    "params": {"input": {"content": [{"type": "input_text", "text": "Where should I start?"}],
                        "attachments": [], "inference_options": {}}},
}


async def post(http, path, payload, number=1, app="VIVAHVERSE", language="en"):
    body = encoded({"guest": f"{number:032x}", "language": language, "origin": "http://127.0.0.1:4210", "address": f"{number:064x}", "payload": payload})
    return await http.post(URL + path, content=body, headers=signed("assistant", app, SECRET, path, body))


async def main():
    async with httpx.AsyncClient(timeout=45.0) as http:
        assert (await http.post(URL + "/chat", json={})).status_code == 401
        chat = await post(http, "/chat", START_CHAT)
        assert chat.status_code == 200, chat.text
        events = [json.loads(line[6:]) for line in chat.text.splitlines() if line.startswith("data: ")]
        assert not any(event["type"] == "error" for event in events), events
        thread = next(event["thread"]["id"] for event in events if event["type"] == "thread.created")
        assert any(event["type"] == "thread.item.done" for event in events)
        read = {"type": "threads.get_by_id", "params": {"thread_id": thread}}
        assert (await post(http, "/chat", read)).status_code == 200
        assert (await post(http, "/chat", read, 2)).status_code == 404
        assert (await post(http, "/chat", read, 1, "PORTFOLIO")).status_code == 404
        assert (await post(http, "/chat", {"type": "attachments.create", "params": {}})).status_code == 400

        async def one_voice(index):
            return await post(http, "/voice", {"sdp": "v=0"}, index, language="hinglish")

        voices = await asyncio.gather(*(one_voice(index) for index in range(10, 20)))
        accepted = [(i + 10, response.json()["sessionId"]) for i, response in enumerate(voices) if response.status_code == 200]
        assert len(accepted) == 5 and sum(r.status_code == 429 for r in voices) == 5, [r.text for r in voices]
        index, session = accepted[0]
        assert (await post(http, "/voice/control", {"sessionId": session, "operation": "poll"}, 2)).json()["closed"]
        assert (await post(http, "/voice/control", {"sessionId": session, "operation": "poll"}, index, "PORTFOLIO")).json()["closed"]
        destination = None
        for _ in range(8):
            result = await post(http, "/voice/control", {"sessionId": session, "operation": "poll"}, index, language="hinglish")
            assert result.status_code == 200, result.text
            destination = result.json().get("destination")
            if destination:
                break
            await asyncio.sleep(.15)
        assert destination == "/wedding-website/templates/golden-hour", destination
        async def legacy_inference():
            secret = os.getenv("ASSISTANT_SMOKE_GATEWAY_SECRET")
            if secret is None:
                return
            path = "/v1/infer"
            body = encoded({"provider": "ollama", "messages": [{"role": "user", "content": "Fixture hashtag"}]})
            response = await http.post("http://127.0.0.1:4211" + path, content=body,
                headers=signed("gw", "ASSISTANT", secret, path, body))
            assert response.status_code == 200, response.text
            assert response.json()["output"]["text"] == "fixture legacy text"

        results = await asyncio.gather(*(post(http, "/chat", START_CHAT, i) for i in range(100, 120)), legacy_inference())
        burst = results[:-1]
        assert sum(r.status_code == 200 for r in burst) == 10 and sum(r.status_code == 429 for r in burst) == 10
        assert (await post(http, "/voice/control", {"sessionId": session, "operation": "close"}, index)).status_code == 200
        # The abandoned sessions must also close when the browser stops polling.
        await asyncio.sleep(26)
        for owner, voice_id in accepted:
            result = await post(http, "/voice/control", {"sessionId": voice_id, "operation": "poll"}, owner)
            assert result.json()["closed"], result.text
        mock = os.getenv("ASSISTANT_MOCK_STATE_URL")
        if mock:
            assert (await http.get(mock)).json()["sidebands"] == 0
        assert (await post(http, "/clear", {})).status_code == 200
        assert (await post(http, "/chat", read)).status_code == 404
        print("PASS chat stream, ownership, uploads off, voice delegation/navigation, 5/10 concurrency and 2x burst, disconnect cleanup, clear, gateway legacy inference")


if __name__ == "__main__":
    asyncio.run(main())
