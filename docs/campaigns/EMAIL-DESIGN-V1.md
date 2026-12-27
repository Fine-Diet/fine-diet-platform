# Campaign email design V1

The existing editor at `/admin/campaign-landings/[landingSlug]/emails` owns the nine drafts. On a synthetic campaign select E1 and **Create image design**. T0 and transactional categories remain text-only. Removing a design preserves the original fields. The save button writes the complete sequence through the existing role, optimistic concurrency and audit checks. No migration or activation change is needed.

## Creative handoff

Use a 600 CSS px logical document with separate 2× exports. For a 24 px inset on each side export 1104 px. Use 1200 px for full bleed. Keep internal margins in the artwork and separation between slices in the composer. Avoid adding the same spacing twice. Use 0, 8, 16, 24, 32 or 48 px. An inverted HTML surface cannot recolor artwork.

| Proposed raster style | Logical px | Export px |
| --- | ---: | ---: |
| Eina03 Bold display | 64 | 128 |
| Eina03 Bold heading | 44 | 88 |
| Eina03 Bold subheading | 36 | 72 |
| Eina03 Regular body | 30 | 60 |
| Eina03 Bold action | 28 | 56 |
| Eina03 Regular caption | 24 | 48 |

The repository includes Eina03 in public/fonts. Validate these starting sizes, tracking, line breaks and safe margins on the smallest preview before producing a PSD master. Live preview text uses Arial with a sans-serif fallback.

| Preset | Outer | Canvas | Text | Muted | Link |
| --- | --- | --- | --- | --- | --- |
| Light | neutral 50 | brand 50 | brand 400 | neutral 600 | accent 900 |
| Dark | neutral 900 | brand 400 | brand 50 | neutral 50 | accent 100 |

The renderer reads styles/theme.ts. Buttons reverse ink and background. The header and footer use a live Fine Diet name with independent surface controls. Check the outer gutter at 800 px.

Upload optimized JPG, PNG or GIF to Assets, using paths such as `campaigns/demo/e1/01-hero-light-v1.jpg`. Use simple folder names with letters, digits, hyphens or underscores. Keep a static first frame for motion. Use only public artwork with no personal data. Store the bucket path and native dimensions. Review the action alt text, transcript and destination for each slice. Only silent, unlinked art can be decorative. Use live disclosures. Public first-party HTTPS paths are held as metadata. Check the plain-text preview for duplicate prose when the original body and transcripts overlap.

## Architecture and QA

The optional design contains strict versioned fields, mandatory header and footer slots and an ordered module array. Add future hybrid modules to the same schema, controls, renderer and tests. The preview uses escaped table markup in a sandboxed frame. Images off simulates fallback copy. Email clients may handle actual blocking differently.

Run from the repository root using installed development dependencies.

```sh
npx jest --runInBand lib/campaigns test/pages-api/admin/campaign-landings lib/modules components/modules __tests__/pages/campaigns
node scripts/campaigns/emailDesignPreview.cjs
```

Set CHROMIUM_PATH for a local Chromium executable if needed. The browser harness bundles the editor with server imports stubbed, intercepts all page requests and uses generated art. It checks selection, ordering, theme controls, a mock save, blocked images and the plain text. At 800, 600, 390, 375 and 320 px it checks image width, overflow and zero active links for both flush and inset slices.

## Release boundaries

Keep automatic deployment disabled for this branch. Follow the campaign isolation checklist before staging. Verify real asset selection and audited persistence on a synthetic staging draft. No production CMS edits, assessment work, publication, send, checkout or outbox calls are part of authoring. Before delivery, separately verify sender and postal address, approved social destinations, signed unsubscribe and preferences, consent, suppression, approved links and real client rendering. This preview deliberately provides no delivery HTML links or recipient tokens.
