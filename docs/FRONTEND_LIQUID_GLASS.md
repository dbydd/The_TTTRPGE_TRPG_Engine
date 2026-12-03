# Liquid Glass Frontend — Design Notes & Backend Handoff

Branch: `feat/liquid-glass-ui`

## What changed (frontend only)

| Area | Files |
| --- | --- |
| Design tokens (glass material, spring easings, radii, intensity variants) | `apps/web/src/styles/tokens.css` |
| Glass skin, ambient field, motion, portrait shell | `apps/web/src/styles/liquid-glass.css` (loaded after `workbench.css`) |
| App shell (single mounted layout, floating topbar, liquid dock, portrait action sheet, splash) | `apps/web/src/App.tsx` |
| Ambient backdrop / appearance panel / interaction hooks | `apps/web/src/components/liquid/*` |
| Appearance Model + Repository port | `apps/web/src/models/appearanceRepository.ts` |
| Appearance ViewModel (prefs, layout mode, motion, tab navigation) | `apps/web/src/viewmodels/appearanceViewModel.ts` |
| Tests | `apps/web/src/viewmodels/__tests__/appearance.test.ts` |

### Layout
- **Desktop / landscape**: three floating glass panes over an animated ambient field, floating capsule topbar, gliding role-switch pill.
- **Portrait** (`(max-width: 1023px), (orientation: portrait) and (max-width: 1400px)`): single pane, swipe left/right between 剧场 / 桌边 / 画布 (follow-the-finger rubber band), floating liquid tab dock with gooey indicator, spring bottom-sheets for modals, glass action sheet holding the role switch + roster / assets / export / settings that used to be unreachable on phones.
- Only **one** layout is mounted at a time (previously desktop + mobile trees were both rendered and hidden with CSS).

### Glass implementation rule
Glass hosts (`.pane`, `.topbar`, modal windows…) never carry `backdrop-filter`/`filter`/`opacity` themselves — the refractive layer is painted on `::before` (z-index −1). This matters because legacy panes render `position: fixed` modals/lightboxes internally; a `backdrop-filter` on the pane would make it their containing block and trap them inside the pane. Entrance animations on hosts are transform-only for the same reason; inner content fades separately.

### Appearance options (外观与动效 ✨ button)
- **Scene image backdrop** (`campaign.sceneBackdrop`, shared via `PATCH /api/campaign/backdrop` and AI agent tool `set_scene_backdrop`): pick or upload any image from the campaign asset library (`assets.json`), tune background brightness (`imageOpacity`) & blur (`blurPx`), or clear back to pure ambient backdrop.
- **Foreground glass opacity** (`foregroundOpacity`: `0.12`–`0.95` via `--lg-fg-alpha*`), glass preset (通透 / 标准 / 磨砂 / 实色), ambient palette (深海 / 余烬 / 极光 / 纯暗 — hidden automatically when a scene image is active), motion (跟随系统 / 完整 / 减弱), pointer specular highlight, portrait swipe navigation, haptics.

---

## Backend handoff / contracts

- `PATCH /api/campaign/backdrop` + `set_scene_backdrop` agent tool: implemented server-side (`apps/server/src/services/sceneBackdrop.ts`, `project.json#sceneBackdrop`), synced via WebSocket `campaign_sync`.
- `GET / PUT /api/ui/preferences`: optional per-viewer UI preference storage; the frontend works fully offline via `localStorage` (`createLayeredAppearanceRepository` falls back silently while the endpoint returns 404).

### `GET /api/ui/preferences`
Headers: `X-TTTRPGE-Role: human_pl | human_kp | spectator`

Response `200`:
```json
{
  "preferences": {
    "motion": "system",
    "glass": "regular",
    "foregroundOpacity": 0.48,
    "ambient": "abyss",
    "specular": true,
    "swipeNavigation": true,
    "haptics": true
  }
}
```
Return defaults (or `404`) when nothing is stored.

### `PUT /api/ui/preferences`
Body: `{ "preferences": AppearancePreferences }` → Response `200` echoing the stored object.

Validation (mirror `normalizeAppearance` in `appearanceRepository.ts`):
- `motion ∈ {system, full, reduced}`
- `glass ∈ {clear, regular, frosted, solid}`
- `foregroundOpacity ∈ [0.12, 0.95]`
- `ambient ∈ {aurora, ember, abyss, off}`
- `specular`, `swipeNavigation`, `haptics`: boolean
- Unknown keys ignored; invalid values fall back to defaults.

Suggested storage: `<project-dir>/ui-preferences.json` keyed by role, e.g. `{ "human_pl": {...}, "human_kp": {...} }`. Must not be included in checkpoints/exports as gameplay data (pure UI state).

### Optional: realtime push
If you want cross-device sync, broadcast a WS event `{ "type": "ui_preferences", "role": "...", "preferences": {...} }` and wire it to `AppearanceRepository.subscribe` in a remote repository implementation. Not required.
