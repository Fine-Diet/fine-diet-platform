import { createEmptyEmailSequence, campaignEmailSequenceSchema } from '../campaignLandingTypes';
import { newDesign, designSchema, type EmailDesign } from '../emailDesign';
import { renderEmailDesign } from '../renderEmailDesign';

const base = { surface: 'theme', top: 0, bottom: 0, inset: 0 } as const;
const href = 'https://myfinediet.com/campaigns/demo';
const image = {
  ...base,
  id: 'hero',
  type: 'image',
  asset: { path: 'qa/100-light.png', width: 1200, height: 620 },
  alt: 'Read the guide',
  transcript: 'A complete guide.',
  href,
  decorative: false,
} as const;
const design: EmailDesign = {
  ...newDesign(),
  modules: [
    image,
    { ...base, id: 'second', type: 'cta', label: 'Explore', asset: image.asset, inset: 24, href },
    { ...base, id: 'third', type: 'disclosure', text: '<script> & conditions' },
    { ...base, id: 'four', type: 'cta', label: 'Try this', href },
  ],
};
const seq = createEmptyEmailSequence('demo', 'example');
const email = { ...seq.emails[1], preheader: 'Preview <only>', design };
const original = process.env.NEXT_PUBLIC_SUPABASE_URL;
beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://synthetic.supabase.co';
});
afterAll(() => {
  if (original === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = original;
});
it('leaves nine legacy messages intact and rejects transactional designs', () => {
  expect(campaignEmailSequenceSchema.parse(seq)).toEqual(seq);
  expect(
    campaignEmailSequenceSchema.safeParse({
      ...seq,
      emails: [{ ...seq.emails[0], design }, ...seq.emails.slice(1)],
    }).success,
  ).toBe(false);
});
it.each([{ version: 2 }, { theme: 'blue' }, { modules: [image, image] }, { html: 'unsafe' }])(
  'rejects unsupported design %j',
  (patch) => {
    expect(designSchema.safeParse({ ...design, ...patch }).success).toBe(false);
  },
);
it.each([
  { type: 'script' },
  { href: 'javascript:alert(1)' },
  { href: href + '?email=x' },
  { href: 'https://myfinediet.com.evil.test/' },
  { alt: ' ' },
  { transcript: '' },
  { decorative: true },
  { inset: 3 },
  { asset: { ...image.asset, path: 'qa/../private.png' } },
  { asset: { ...image.asset, width: 1 } },
  { html: 'raw' },
])('rejects malformed slices %j', (patch) => {
  expect(designSchema.safeParse({ ...design, modules: [{ ...image, ...patch }] }).success).toBe(false);
});
it('renders escaped, fluid, inert content and complete alternatives', () => {
  const result = renderEmailDesign(email);
  expect(result).toEqual(renderEmailDesign(email));
  expect(result.html).toContain('width="600" style="display:block');
  expect(result.html).toContain('width="552"');
  expect(result.html).toContain('alt="Read the guide"');
  expect(result.html).toContain('display:none');
  expect(result.html).toContain('Preview &lt;only&gt;');
  expect(result.html).not.toMatch(/href=|<script|E1 draft subject|<a /);
  expect(result.text).toContain(email.body[0]);
  expect(result.text).toContain('Explore\n' + href);
  expect(result.text).toContain(image.transcript);
  expect(result.destinations).toContain('Try this — ' + href);
  const off = renderEmailDesign(email, true);
  expect(off.html).not.toContain('<img');
  expect(off.html).toContain(image.transcript);
  expect(off.text).toBe(result.text);
});
it('inverts shared footer independently and keeps decorative images silent', () => {
  const dark = newDesign();
  dark.footer.surface = 'dark';
  dark.modules = [{ ...image, alt: '', transcript: '', href: undefined, decorative: true }];
  const { html } = renderEmailDesign({ ...email, design: dark });
  expect(html).toContain('alt=""');
  expect(html).toContain('bgcolor="#302a21"');
  expect(html).toContain('bgcolor="#f3f3ea"');
});

it('starts with the logo slice and keeps only the footer identity for previously saved designs', () => {
  const legacy = { ...design, header: { home: true, inset: 24, surface: 'light' } as const };
  const { html, destinations } = renderEmailDesign({ ...email, design: legacy });
  expect(html.match(/<strong>Fine Diet<\/strong>/g)).toHaveLength(1);
  expect(html.indexOf('<img')).toBeLessThan(html.indexOf('<strong>Fine Diet'));
  expect(destinations).not.toContain('Fine Diet — https://myfinediet.com/');
  expect(designSchema.parse(legacy)).toEqual(legacy);
});
