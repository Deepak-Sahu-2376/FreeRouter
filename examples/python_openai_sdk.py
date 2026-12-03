"""
Use the official OpenAI Python SDK with FreeRouter.
Requires: pip install openai
"""

from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:11480/v1",
    api_key="local-browser-bridge",  # Not used; your browser session handles auth
)

stream = client.chat.completions.create(
    model="chatgpt",  # or "claude", "gemini", "deepseek", "perplexity", "consensus"
    messages=[
        {"role": "user", "content": "Give me 3 creative names for a local AI proxy."}
    ],
    stream=True,
)

for chunk in stream:
    delta = chunk.choices[0].delta.content
    if delta:
        print(delta, end="", flush=True)
print()

