import { proofContent } from '../emailProof';
import { createEmptyEmailSequence, campaignEmailSequenceSchema } from '../campaignLandingTypes';
import { newDesign, designSchema, link, type EmailDesign } from '../emailDesign';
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
  { href: 'http://example.com/' },
  { href: 'https://user:password@example.com/' },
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
it('removes client canvas gutters without overriding authored text or image spacing', () => {
  const { html } = renderEmailDesign(email);
  expect(html).toContain('<meta name="x-apple-disable-message-reformatting">');
  expect(html).toContain('html,body{margin:0!important;padding:0!important;width:100%!important}');
  expect(html).toContain('class="canvas"');
  expect(html).toContain('width:100%;max-width:600px;table-layout:fixed;margin:0 auto;padding:0');
  expect(html).toContain('max-width:100%!important');
  expect(html).toContain('padding:0px 0px 0px;font-size:0;line-height:0');
  expect(html).toContain('padding:0px 24px 0px;font-size:0;line-height:0');
  expect(html).toContain('padding:32px 24px 32px;font-size:14px');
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

it('supports custom RGB colors at every active surface without changing existing presets', () => {
  const custom: EmailDesign = {
    ...design, theme: '#123456', outer: '#ABCDEF', canvas: '#FEDCBA',
    defaultSurface: '#102030', footer: { ...design.footer, surface: '#FFFFFF' },
    modules: [{ ...image, surface: '#112233' }, { ...base, id: 'inherit', type: 'spacer', height: 24 }],
  };
  expect(designSchema.parse(custom)).toEqual(custom);
  const { html } = renderEmailDesign({ ...email, design: custom });
  for (const color of ['#ABCDEF', '#FEDCBA', '#102030', '#FFFFFF', '#112233'])
    expect(html).toContain('bgcolor="' + color + '"');
  expect(html).toContain('background:#112233;color:#FFFFFF');
  expect(html).toContain('background:#FFFFFF;color:#000000');
  const inherited = renderEmailDesign({ ...email, design: { ...newDesign(), theme: '#123456', modules: [image] } });
  expect(inherited.html).toContain('bgcolor="#123456"');
  expect(inherited.html).not.toContain('background:undefined');
  expect(designSchema.parse(design)).toEqual(design);
});
it.each(['#123', '#12345678', '#ABCDEX', 'red', '#FFFFFF;url(https://example.com)', '#FFFFFF" onload="alert(1)'])(
  'rejects invalid or injected hex values %s',
  value => {
    for (const field of ['theme', 'outer', 'canvas', 'defaultSurface'])
      expect(designSchema.safeParse({ ...design, [field]: value }).success).toBe(false);
    expect(designSchema.safeParse({ ...design, footer: { ...design.footer, surface: value } }).success).toBe(false);
    expect(designSchema.safeParse({ ...design, modules: [{ ...image, surface: value }] }).success).toBe(false);
  },
);

it.each([
  'https://myfinediet.com/start?utm_source=email&utm_medium=campaign',
  'https://booking.example.com/visit?utm_campaign=a%20b&ref=123#details',
  'https://example.com',
  'https://example.com/?ref=' + 'a'.repeat(800),
])('accepts and preserves HTTPS destinations %s', url => {
  expect(link.parse(url)).toBe(url);
  const updated = designSchema.parse({...design, modules:[{...image,href:url}]});
  const out = renderEmailDesign({...email,design:updated});
  expect(out.destinations).toContain(image.transcript + '\n' + image.alt + ' — ' + url);
  expect(out.html).not.toContain('href=');
});
it.each([
  'http://example.com', '//example.com', '/path', 'javascript:alert(1)',
  'data:text/html,x', 'https://', 'https:///example.com', 'https://@example.com',
  'https://example.com/\npath', 'https://example.com/ "onclick="x',
  'https://example.com\\@other.example', 'https://example.com/?x=' + 'a'.repeat(4096)
])('rejects malformed or non-HTTPS destinations %s', url => {
  expect(link.safeParse(url).success).toBe(false);
});

it('renders real image and CTA anchors only in explicitly requested inbox proofs',()=>{
  const tracked='https://booking.example.com/start?utm_source=email&utm_campaign=launch';
  const updated=designSchema.parse({...design,modules:[{...image,href:tracked},...design.modules.slice(1)]});
  const draft={...email,design:updated};
  const proof=proofContent(draft);
  expect(proof?.html).toMatch(/<a href="https:\/\/booking\.example\.com\/start\?utm_source=email&amp;utm_campaign=launch"[^>]*><img[^>]*><\/a>/);
  expect(proof?.html).toContain('<a href="'+href+'"');
  expect(proof?.html).toContain('padding:0px 0px 0px');
  expect(proof?.text).toContain(tracked);
  expect(renderEmailDesign(draft).html).not.toContain('href=');
  expect(proofContent({...draft,category:'transactional'})).toBeNull();
});
