import { z } from 'zod';

export const tones = ['light', 'dark'] as const;
export const surfaces = ['theme', ...tones] as const;
export const spaces = [0, 8, 16, 24, 32, 48] as const;
export const kinds = ['image', 'cta', 'announcement', 'disclosure', 'spacer'] as const;
export const spacing = z.union([
  z.literal(0),
  z.literal(8),
  z.literal(16),
  z.literal(24),
  z.literal(32),
  z.literal(48),
]);
// Six-digit RGB only; never accept CSS expressions, URLs, alpha, or arbitrary markup.
export type HexColor = `#${string}`;
export const hexColor = z.custom<HexColor>(
  (value) => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value),
  'Enter a six-digit hex color, e.g. #F3F3EA',
);
export const themeColor = z.union([z.enum(tones), hexColor]);
export const surface = z.union([z.enum(surfaces), hexColor]);
export type EmailTheme = z.infer<typeof themeColor>;
export type EmailSurface = z.infer<typeof surface>;
const copy = z.string().trim().min(1, 'Enter meaningful copy').max(4000);
// Store a bucket-relative key only. Never let a draft select a host or include query tokens.
export const assetPath = z
  .string()
  .max(512)
  .regex(/^(?:[a-zA-Z0-9_-]+\/)+[\w-][\w.-]*\.(?:png|jpe?g|gif)$/i);
export function assetUrl(path: string) {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (
    !base ||
    !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(base) ||
    !assetPath.safeParse(path).success
  )
    return '';
  return base.replace(/\/$/, '') + '/storage/v1/object/public/assets/' + path;
}
const dimension = z.number().int().min(2).max(30000);
export const asset = z.object({ path: assetPath, width: dimension, height: dimension }).strict();
export type EmailAsset = z.infer<typeof asset>;
// Preserve the exact destination (including query parameters and fragments).
// Proofs hold destinations; this validator never fetches any URL.
export const link = z.string().max(4096).refine(value => {
  if (!/^https:\/\/[^/?#]+/i.test(value) || /[\s\u0000-\u001f\u007f<>"'\\]/u.test(value)) return false;
  const authority = value.slice(8).split(/[/?#]/, 1)[0];
  if (authority.includes('@')) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !!parsed.hostname && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}, 'Enter a valid HTTPS URL, without credentials. Tracking parameters are allowed.');
const base = {
  id: z.string().regex(/^[\w-]{1,80}$/),
  surface,
  top: spacing,
  bottom: spacing,
  inset: spacing,
};
const moduleSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...base,
      type: z.literal('image'),
      asset,
      alt: z.string().trim().max(300),
      decorative: z.boolean(),
      transcript: z.string().trim().max(6000),
      href: link.optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('cta'),
      asset: asset.optional(),
      label: copy.max(150),
      href: link,
    })
    .strict(),
  z.object({ ...base, type: z.literal('announcement'), text: copy, href: link.optional() }).strict(),
  z.object({ ...base, type: z.literal('disclosure'), text: copy, href: link.optional() }).strict(),
  z.object({ ...base, type: z.literal('spacer'), height: spacing }).strict(),
]);
export type EmailModule = z.infer<typeof moduleSchema>;
// Keep previous header settings readable for existing V1 drafts. The first slice now owns branding.
export const designSchema = z
  .object({
    version: z.literal(1),
    mode: z.literal('full-image'),
    theme: themeColor,
    outer: surface,
    canvas: surface,
    defaultSurface: surface,
    header: z.object({ surface, inset: spacing, home: z.boolean() }).strict(),
    footer: z.object({ surface, contact: z.boolean() }).strict(),
    modules: z.array(moduleSchema).max(64),
  })
  .strict()
  .superRefine(({ modules }, ctx) => {
    const ids = new Set<string>();
    modules.forEach((m, i) => {
      const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['modules', i], message });
      if (ids.has(m.id)) issue('Duplicate module ID');
      ids.add(m.id);
      if (m.type === 'image') {
        if (m.decorative && (m.href || m.alt || m.transcript))
          issue('Decorative images must be unlinked and silent');
        if (!m.decorative && (!m.alt || !m.transcript))
          issue('Add action or image alt text and an equivalent transcript');
      }
    });
  });
export type EmailDesign = z.infer<typeof designSchema>;
export function newDesign(): EmailDesign {
  return {
    version: 1,
    mode: 'full-image',
    theme: 'light',
    outer: 'theme',
    canvas: 'theme',
    defaultSurface: 'theme',
    header: { surface: 'theme', home: false, inset: 0 },
    footer: { surface: 'theme', contact: true },
    modules: [],
  };
}
