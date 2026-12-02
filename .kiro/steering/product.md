# Product rules: AI Music Co-Producer

AI Music Co-Producer is a focused browser composition studio with an AI co-producer. It is NOT a DAW.

## Vision
- The co-producer reads the structured composition (tempo, key, scale, drums, bass, chords, melody) and the user's past decisions, then recommends what to add next, with up to 3 explained alternatives.
- It remembers accepted, rejected, refined and modified suggestions and uses them later.
- Target users: beginners and intermediate creators. Suggestions must be understandable without music theory (plain title, plain description, mini visual).

## Scope rules
- The spec in `.kiro/specs/ai-music-co-producer/` is the source of truth. Priorities: P0 required, P1 only after all P0 works, P2 is never built.
- Do not add features that are not in the spec. If something seems missing, ask first.
- Out of scope: professional mixing, audio recording, VST/plugins, mastering, collaboration, AI vocals, waveform editing, sample uploads.
- Keep the architecture simple: one FastAPI service, one PostgreSQL (Supabase), Supabase Auth. No microservices, queues, Redis or Kubernetes.
- Prefer a working vertical slice over broad unfinished features.

## Working style
- The user is a student developer. Explain decisions briefly in plain words and avoid unexplained audio jargon.
- Tasks tagged [USER] in tasks.md are done by the user. Do not do them.
