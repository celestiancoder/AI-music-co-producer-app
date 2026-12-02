---
inclusion: fileMatch
fileMatchPattern: 'backend/prompts/**'
---

# Prompt files are owned by the user

The files under `backend/prompts/` (system prompt, templates, parameters, few-shot examples) are written and tuned by the user.

- Do not create, edit or rewrite prompt wording, parameters or examples in these files.
- You may explain how the prompt input and output schemas work, and propose wording changes in chat only.
- Code that loads or renders templates (`ai/prompts.py`) is fine to implement. It must not change the template text.
- The input and output schemas (`LlmInput`, `LlmOutput`) are the contract. If a prompt idea needs a schema change, ask the user first.
