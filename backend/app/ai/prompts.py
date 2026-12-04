"""Prompt loader (Req 10.12, 22.9).

Loads the versioned, user-owned template files from ``prompts/<PROMPT_VERSION>/`` and renders them with
Jinja2 in strict mode, so a missing variable raises instead of producing an empty string. This module
never writes to the prompt files.

Files per version: ``system.md``, ``recommend.md``, ``refine.md``, ``params.yaml`` and optional
``fewshot/{drums,bass}.{input,output}.json``. Template variables: ``input_json``, ``schema_hint``,
``max_suggestions``, ``loop_steps``.

The model's input JSON is passed to the template as a plain variable. Jinja does not re-parse variable
values, so user text (such as a refine instruction) can never act as template code.

Templates are loaded once per (directory, version) and cached. The version string is exposed through
``PromptBundle.version`` / ``prompt_version()`` for logs and cache keys.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml
from jinja2 import Environment, StrictUndefined, TemplateError

from app.ai.providers.gemini import PromptRenderer, RenderedPrompt
from app.schemas.ai import LlmInput, LlmOutput

DEFAULT_PROMPT_VERSION = "v1"
# backend/app/ai/prompts.py -> backend/prompts (also /srv/prompts in the Docker image)
DEFAULT_PROMPTS_DIR = Path(__file__).resolve().parents[2] / "prompts"

_VERSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")
_TASKS = ("recommend", "refine")
_FEWSHOT_NAMES = ("drums", "bass")


class PromptError(ValueError):
    """Templates are missing, malformed, or fail to render. The message never contains user data."""


@dataclass(frozen=True)
class PromptParams:
    temperature: float
    top_p: float
    max_output_tokens: int
    response_mime_type: str


@dataclass(frozen=True)
class PromptBundle:
    version: str
    system: str
    templates: dict[str, str]
    params: PromptParams
    fewshot: tuple[tuple[str, str], ...]  # (input_json, output_json), compact


def _strip_docs(node: Any) -> Any:
    """Drop 'title' and 'description' keys from a JSON schema to keep the hint short."""
    if isinstance(node, dict):
        return {k: _strip_docs(v) for k, v in node.items() if k not in ("title", "description")}
    if isinstance(node, list):
        return [_strip_docs(v) for v in node]
    return node


@lru_cache(maxsize=1)
def schema_hint() -> str:
    """Compact JSON Schema of ``LlmOutput`` in wire (camelCase) form."""
    schema = _strip_docs(LlmOutput.model_json_schema(by_alias=True))
    return json.dumps(schema, separators=(",", ":"), sort_keys=True)


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        raise PromptError(f"prompt file not found or unreadable: {path.name}") from None


def _compact_json(text: str, name: str) -> str:
    try:
        return json.dumps(json.loads(text), separators=(",", ":"))
    except ValueError:
        raise PromptError(f"few-shot file is not valid JSON: {name}") from None


def _parse_params(text: str) -> PromptParams:
    try:
        raw = yaml.safe_load(text)
        if not isinstance(raw, dict):
            raise ValueError("params.yaml must be a mapping")
        return PromptParams(
            temperature=float(raw["temperature"]),
            top_p=float(raw["top_p"]),
            max_output_tokens=int(raw["max_output_tokens"]),
            response_mime_type=str(raw.get("response_mime_type", "application/json")),
        )
    except (yaml.YAMLError, KeyError, TypeError, ValueError):
        raise PromptError("params.yaml is invalid") from None


@lru_cache(maxsize=8)
def _load(prompts_dir: str, version: str) -> PromptBundle:
    if not _VERSION_RE.match(version or ""):
        raise PromptError(f"invalid prompt version: {version!r}")
    root = Path(prompts_dir) / version
    if not root.is_dir():
        raise PromptError(f"unknown prompt version {version!r}: no directory {root}")

    system = _read(root / "system.md")
    templates = {task: _read(root / f"{task}.md") for task in _TASKS}
    params = _parse_params(_read(root / "params.yaml"))

    shots: list[tuple[str, str]] = []
    for name in _FEWSHOT_NAMES:
        inp, out = root / "fewshot" / f"{name}.input.json", root / "fewshot" / f"{name}.output.json"
        if inp.is_file() and out.is_file():
            shots.append((_compact_json(_read(inp), inp.name), _compact_json(_read(out), out.name)))
    return PromptBundle(version, system, templates, params, tuple(shots))


def load_prompts(version: str = DEFAULT_PROMPT_VERSION, prompts_dir: str | Path | None = None) -> PromptBundle:
    """Load (once) and return the templates for ``version``. Raises ``PromptError``."""
    return _load(str(prompts_dir or DEFAULT_PROMPTS_DIR), version)


def prompt_version(version: str = DEFAULT_PROMPT_VERSION, prompts_dir: str | Path | None = None) -> str:
    """The version string for logs and cache keys, after checking that it loads."""
    return load_prompts(version, prompts_dir).version


# Strict mode: any undefined variable raises. No autoescape: the text is a prompt, not HTML.
_ENV = Environment(undefined=StrictUndefined, autoescape=False, keep_trailing_newline=False)


def render_template(template: str, **variables: Any) -> str:
    try:
        return _ENV.from_string(template).render(**variables)
    except TemplateError as exc:
        raise PromptError(f"template failed to render: {type(exc).__name__}") from None


def render_prompt(inp: LlmInput, bundle: PromptBundle) -> RenderedPrompt:
    """Render the system text, user text and generation params for one ``LlmInput``."""
    user = render_template(
        bundle.templates[inp.task],
        input_json=inp.model_dump_json(by_alias=True),
        schema_hint=schema_hint(),
        max_suggestions=inp.constraints.max_suggestions,
        loop_steps=inp.constraints.loop_steps,
    )
    if bundle.fewshot:
        blocks = [f"Example input:\n{i}\nExample output:\n{o}" for i, o in bundle.fewshot]
        user = user + "\n\nExamples (for the output style only; they are not part of the song):\n" + "\n\n".join(blocks)
    p = bundle.params
    return RenderedPrompt(
        system=bundle.system,
        user=user,
        temperature=p.temperature,
        top_p=p.top_p,
        max_output_tokens=p.max_output_tokens,
    )


def make_renderer(version: str = DEFAULT_PROMPT_VERSION, prompts_dir: str | Path | None = None) -> PromptRenderer:
    """Load the templates now (so problems surface at start-up) and return a renderer for the provider."""
    bundle = load_prompts(version, prompts_dir)

    def render(inp: LlmInput) -> RenderedPrompt:
        return render_prompt(inp, bundle)

    return render
