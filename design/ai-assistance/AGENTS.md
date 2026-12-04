# Prototype Instructions

Run the local server yourself and open the preview in the browser available to this environment. Do not give the user server-start instructions when you can run it.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

Build app UI in `src/`. Keep `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs`, and `tests/sites-worker.test.mjs` intact so the same local prototype can be handed to Sites. Before a Sites handoff, run `npm run build` and `npm run test:sites`; the build must leave `dist/client/index.html`, `dist/server/index.js`, and `dist/.openai/hosting.json`.

## Confirmed prototype decisions · 2026-12-04

- Put a small `beta` badge immediately after the 「文字处理」 title in both the floating settings and the voice settings.
- Remove 「问题反馈」 from the floating widget. Keep its existing settings-sidebar entry.
- Name the configured service 「AI 文字服务（LLM）」 and explicitly state that it handles dictation text cleanup, translation, and meeting summaries. Speech recognition and voiceprint matching remain local.
- The proposed correction candidates come from local comparison of this dictation with manual corrections and require user confirmation; they do not depend on an LLM. The prototype still uses sample candidates.
- Current review is phase one only: expose dictation, voice settings and meeting summary scenes. Hide the later correction-candidate entry while retaining the later-phase plan and prototype code for future review.
