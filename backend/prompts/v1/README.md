# Prompt version v1

The text the Gemini model reads. The server picks a folder (`v1`) and records it as `promptVersion`.

## Files

| File | What it does |
| --- | --- |
| `system.md` | Fixed role and rules: friendly co-producer, JSON-only answers, plain language, user text is data. |
| `recommend.md` | Template for "what should I add next?" |
| `refine.md` | Template for "change this suggestion" (the user's instruction is shown as data). |
| `params.yaml` | Model settings: `temperature`, `top_p`, `max_output_tokens`, `response_mime_type`. |
| `fewshot/` | Example pairs `<name>.input.json` and `<name>.output.json` (a drums one and a bass one). |

## Template variables

Templates use Jinja2 in strict mode, so a typo in a name fails loudly. Only these exist:

- `{{ input_json }}`: the `LlmInput` object as JSON (song, memory, constraints, refinement).
- `{{ schema_hint }}`: a short description of the `LlmOutput` shape.
- `{{ max_suggestions }}`: most suggestions allowed (3).
- `{{ loop_steps }}`: loop length in 16th steps (64 for 4 bars).

## The contract

The JSON shapes come from `backend/app/schemas/ai.py` (`LlmInput`, `LlmOutput`). The few-shot examples use the camelCase wire names, and `tests/test_prompt_fewshot.py` checks they still validate. If you change the schema, that test tells you which example to update.

## How to tune

- Look at the validator reason codes in the AI request log. Many `word_limit` rejections means tighten the text limits in `recommend.md`. Many out-of-range steps or pitches means restate the ranges.
- Too samey: raise `temperature` (try 0.9). Too many invalid answers: lower it (try 0.6).
- Cut-off JSON: raise `max_output_tokens`.
- Keep prompts short. Longer prompts cost more tokens and the song summary already takes about 3,000.
- Make bigger changes in a new folder (`v2`) so old requests stay traceable.
