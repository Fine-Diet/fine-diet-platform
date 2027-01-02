import { theme } from '@/styles/theme';
import type { CampaignEmailDraft } from './campaignLandingTypes';
import { assetUrl, designSchema, link, type EmailAsset, type EmailTheme, type EmailSurface } from './emailDesign';

const { brand, neutral, accent } = theme.colors;
const colors = {
  light: { bg: brand[50], outer: neutral[50], ink: brand[400], muted: neutral[600], link: accent[900] },
  dark: { bg: brand[400], outer: neutral[900], ink: brand[50], muted: neutral[50], link: accent[100] },
};
type Palette = { bg: string; outer: string; ink: string; muted: string; link: string };
export function colorPalette(value: EmailTheme): Palette {
  if (value === 'light' || value === 'dark') return colors[value];
  // Validated RGB only. Pick the higher-contrast black/white foreground.
  const channels = [1, 3, 5].map(i => {
    const v = parseInt(value.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  const ink = luminance > 0.179 ? '#000000' : '#FFFFFF';
  return { bg: value, outer: value, ink, muted: ink, link: ink };
}
export const escapeHtml = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const home = 'https://myfinediet.com/';
const table = 'role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"';
// Keep the designer iframe inert. Only an explicitly requested inbox proof uses anchors.
export function emailAnchor(html: string, href: string | undefined, proofLinks: boolean, block = false) {
  if (!proofLinks || !html || !href || !link.safeParse(href).success) return html;
  return '<a href="' + escapeHtml(href) + '" style="display:' + (block ? 'block;line-height:0;font-size:0;' : 'inline-block;') + 'color:inherit;text-decoration:none;border:0">' + html + '</a>';
}
export function renderEmailDesign(email: CampaignEmailDraft, blocked = false, proofLinks = false) {
  const d = designSchema.parse(email.design);
  const palette = (s: EmailSurface, fallback: EmailTheme = d.theme) => colorPalette(s === 'theme' ? fallback : s);
  const canvas = palette(d.canvas);
  const outer = d.outer === 'theme' ? colorPalette(d.theme).outer : palette(d.outer).bg;
  const bodyTone =
    d.defaultSurface === 'theme' ? (d.canvas === 'theme' ? d.theme : d.canvas) : d.defaultSurface;
  const destinations: string[] = [];
  const text: string[] = [];
  function destination(label: string, url?: string) {
    if (url) destinations.push(label + ' — ' + url);
    return label + (url ? '\n' + url : '');
  }
  function row(
    p: typeof canvas,
    content: string,
    top: number,
    bottom: number,
    inset: number,
    style = '',
  ) {
    return `<tr><td align="center" bgcolor="${p.bg}" style="background:${p.bg};color:${p.ink};font:16px/1.5 Arial,sans-serif;overflow-wrap:anywhere;word-break:break-word;padding:${top}px ${inset}px ${bottom}px;${style}">${content}</td></tr>`;
  }
  text.push(...email.body);
  let rows = '';
  for (const m of d.modules) {
    const p = palette(m.surface, bodyTone);
    const add = (s: string, style = '') => {
      rows += row(p, s, m.top, m.bottom, m.inset, style);
    };
    const image = (a: EmailAsset, alt: string, fallback: string, href?: string) => {
      const src = assetUrl(a.path);
      if (blocked || !src) {
        if (fallback) add(emailAnchor(escapeHtml(fallback), href, proofLinks), 'white-space:pre-line');
        return;
      }
      const width = 600 - 2 * m.inset;
      add(
        emailAnchor(`<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" width="${width}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;font:16px/1.5 Arial,sans-serif;color:${p.ink}">`, href, proofLinks, true),
        'font-size:0;line-height:0',
      );
    };
    switch (m.type) {
      case 'image':
        if (!m.decorative)
          text.push(
            destination(m.transcript + (m.href && m.alt !== m.transcript ? '\n' + m.alt : ''), m.href),
          );
        image(
          m.asset,
          m.alt,
          Array.from(new Set([m.alt, m.transcript]))
            .join('\n')
            .trim(),
          m.href,
        );
        break;
      case 'cta':
        text.push(destination(m.label, m.href));
        if (m.asset) image(m.asset, m.label, m.label, m.href);
        else
          add(
            emailAnchor(`<strong style="display:inline-block;box-sizing:border-box;max-width:100%;background:${p.ink};color:${p.bg};padding:14px 24px;border-radius:30px">${escapeHtml(m.label)}</strong>`, m.href, proofLinks),
          );
        break;
      case 'spacer':
        add(`<div style="height:${m.height}px"></div>`, 'font-size:0;line-height:0');
        break;
      default:
        text.push(destination(m.text, m.href));
        add(
          emailAnchor(escapeHtml(m.text), m.href, proofLinks),
          `white-space:pre-line;color:${m.href ? p.link : m.type === 'disclosure' ? p.muted : p.ink};${m.href ? 'text-decoration:underline' : ''}`,
        );
    }
  }
  if (email.ctaLabel || email.ctaDestination)
    text.push([email.ctaLabel, email.ctaDestination].filter(Boolean).join('\n'));
  const footer = palette(d.footer.surface);
  const nav = [
    ['Privacy', home + 'privacy'],
    ['Terms', home + 'terms'],
  ];
  if (d.footer.contact) nav.push(['Contact', 'mailto:hi@myfinediet.com']);
  const hold = 'Mailing address and unsubscribe link pending · sending disabled';
  text.push('Fine Diet', ...nav.map(([label, url]) => destination(label, url)), hold);
  rows += row(
    footer,
    `<strong>Fine Diet</strong><br><span style="color:${footer.link}">${nav.map(([label]) => label).join(' · ')}</span><br><span style="color:${footer.muted}">${hold}</span>`,
    32,
    32,
    24,
    'font-size:14px',
  );
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="referrer" content="no-referrer"><style>html,body{margin:0!important;padding:0!important;width:100%!important}table{border-spacing:0} @media(max-width:620px){.canvas{width:100%!important;max-width:100%!important}}</style></head><body style="margin:0!important;padding:0!important;width:100%!important;background:${outer}"><div style="display:none;max-height:0;max-width:0;font-size:0;line-height:0;overflow:hidden;mso-hide:all">${escapeHtml(email.preheader)}</div><table ${table} bgcolor="${outer}" style="width:100%;margin:0;padding:0;border-spacing:0"><tr><td align="center" style="padding:0;margin:0"><!--[if mso]><table role="presentation" width="600"><tr><td><![endif]--><table ${table} class="canvas" bgcolor="${canvas.bg}" style="width:100%;max-width:600px;table-layout:fixed;margin:0 auto;padding:0;border-spacing:0">${rows}</table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  return { html, text: text.join('\n\n'), destinations };
}
