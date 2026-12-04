---
inclusion: fileMatch
fileMatchPattern: 'backend/prompts/**'
---

# Prompt files are owned by the user

The files under `backend/prompts/` (system prompt, templates, parameters, few-shot examples) belong to the user.

- The agent may draft prompt files when the user asks; the user reviews and approves. Do not change prompt wording otherwise without the user's OK.
- You may explain how the prompt input and output schemas work, and propose wording changes in chat.
- Code that loads or renders templates (`ai/prompts.py`) is fine to implement. It must not change the template text.
- The input and output schemas (`LlmInput`, `LlmOutput`) are the contract. If a prompt idea needs a schema change, ask the user first.
