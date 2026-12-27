import { useState } from 'react';
import { ImagePickerModal } from './ImagePickerModal';
import {
  assetUrl,
  designSchema,
  kinds,
  spaces,
  surfaces,
  tones,
  type EmailDesign,
  type EmailModule,
  type EmailAsset,
} from '@/lib/campaigns/emailDesign';
import { renderEmailDesign } from '@/lib/campaigns/renderEmailDesign';
import type { CampaignEmailDraft } from '@/lib/campaigns/campaignLandingTypes';

const control = 'block w-full rounded-md border border-gray-300 bg-white p-2 text-sm text-gray-900';
const button =
  'rounded-md border border-gray-300 bg-white px-3 py-2 text-sm hover:bg-brand-50 disabled:opacity-40';
function Select<T extends string | number>({
  label,
  value,
  options,
  set,
}: {
  label: string;
  value: T;
  options: readonly T[];
  set: (v: T) => void;
}) {
  return (
    <label>
      {label}
      <select className={control} value={value} onChange={(e) => set(options[e.target.selectedIndex])}>
        {options.map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
    </label>
  );
}
function AssetButton({ asset, set }: { asset?: EmailAsset; set: (a: EmailAsset) => void }) {
  const [open, show] = useState(false);
  const [error, fail] = useState('');
  return (
    <div>
      <button type="button" className={button} onClick={() => show(true)}>
        {asset?.path ? 'Replace slice' : 'Choose library image'}
      </button>
      {asset?.path && (
        <span className="ml-2 break-all">
          {asset.path} · {asset.width} × {asset.height}
        </span>
      )}
      {error && <p role="alert">{error}</p>}
      {open && (
        <ImagePickerModal
          isOpen
          onClose={() => show(false)}
          accepts={(a) =>
            a.bucket === 'assets' &&
            !!assetUrl(a.path) &&
            a.public_url === assetUrl(a.path) &&
            /^image\/(png|jpeg|gif)$/.test(a.mime_type)
          }
          onSelect={(_, a) => {
            if (!a.width || !a.height) return fail('Wait for the image to load and choose it again.');
            fail('');
            set({ path: a.path, width: a.width, height: a.height });
          }}
        />
      )}
    </div>
  );
}
function fresh(type: EmailModule['type']): EmailModule {
  const base = { id: crypto.randomUUID(), surface: 'theme', top: 0, bottom: 0, inset: 0 } as const;
  switch (type) {
    case 'image':
      return {
        ...base,
        type,
        alt: '',
        transcript: '',
        decorative: false,
        asset: { path: '', width: 0, height: 0 },
      };
    case 'cta':
      return { ...base, type, label: '', href: '', top: 16, bottom: 16 };
    case 'spacer':
      return { ...base, type, height: 24 };
    default:
      return { ...base, type, text: '', inset: 24, top: 16, bottom: 16 };
  }
}

export function EmailDesigner({
  email,
  design: d,
  onChange,
}: {
  email: CampaignEmailDraft;
  design: EmailDesign;
  onChange: (d?: EmailDesign) => void;
}) {
  const [width, size] = useState(600);
  const [view, mode] = useState('Images');
  const result = designSchema.safeParse(d);
  const preview = result.success ? renderEmailDesign(email, view === 'Images off') : null;
  const change = (patch: Partial<EmailDesign>) => onChange({ ...d, ...patch });
  const modules = d.modules;
  function move(i: number, j: number) {
    const next = modules.slice();
    next.splice(j, 0, ...next.splice(i, 1));
    change({ modules: next });
  }
  return (
    <section className="min-w-0 space-y-5 rounded-lg border bg-white p-4 text-sm">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Image design · {email.key}</h2>
        <button
          type="button"
          className={button}
          onClick={() => {
            if (
              !modules.length ||
              window.confirm('Remove this design? The original email copy will stay.')
            )
              onChange();
          }}
        >
          Remove design
        </button>
      </div>
      <p>
        Upload separate JPG, PNG or GIF slices in{' '}
        <a className="underline" href="/admin/assets" target="_blank" rel="noreferrer">
          Assets
        </a>
        . Use public artwork only. Set inset to 0 for full bleed. Keep personal details out of images and
        links.
      </p>
      <p className="text-gray-600">
        The theme controls the header, footer and canvas. Modules inherit the canvas unless overridden.
        Artwork retains its exported colors.
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Select label="Theme" value={d.theme} options={tones} set={(theme) => change({ theme })} />
        {(['outer', 'canvas', 'defaultSurface'] as const).map((k, i) => (
          <Select
            key={k}
            label={['Outer', 'Canvas', 'Modules'][i]}
            value={d[k]}
            options={surfaces}
            set={(v) => change({ [k]: v })}
          />
        ))}
        <Select
          label="Header"
          value={d.header.surface}
          options={surfaces}
          set={(surface) => change({ header: { ...d.header, surface } })}
        />
        <Select
          label="Header inset"
          value={d.header.inset}
          options={spaces}
          set={(inset) => change({ header: { ...d.header, inset } })}
        />
        <Select
          label="Footer"
          value={d.footer.surface}
          options={surfaces}
          set={(surface) => change({ footer: { ...d.footer, surface } })}
        />
      </div>
      <div className="flex flex-wrap gap-4">
        <label>
          <input
            type="checkbox"
            checked={d.header.home}
            onChange={(e) => change({ header: { ...d.header, home: e.target.checked } })}
          />{' '}
          Header homepage link
        </label>
        <label>
          <input
            type="checkbox"
            checked={d.footer.contact}
            onChange={(e) => change({ footer: { ...d.footer, contact: e.target.checked } })}
          />{' '}
          Footer contact
        </label>
      </div>
      {modules.map((m, i) => {
        const patch = (fields: Partial<EmailModule>) =>
          change({
            modules: modules.map((x) => (x.id === m.id ? ({ ...x, ...fields } as EmailModule) : x)),
          });
        return (
          <article key={m.id} className="space-y-3 rounded-lg border border-gray-200 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="mr-auto capitalize">
                {i + 1} · {m.type}
              </strong>
              <button type="button" className={button} disabled={!i} onClick={() => move(i, i - 1)}>
                Up
              </button>
              <button
                type="button"
                className={button}
                disabled={i === modules.length - 1}
                onClick={() => move(i, i + 1)}
              >
                Down
              </button>
              <button
                type="button"
                className={button}
                onClick={() => change({ modules: modules.filter((x) => x.id !== m.id) })}
              >
                Remove
              </button>
            </div>
            {(m.type === 'image' || m.type === 'cta') && (
              <>
                <AssetButton asset={m.asset} set={(asset) => patch({ asset })} />
                {m.type === 'cta' && m.asset && (
                  <button type="button" className={button} onClick={() => patch({ asset: undefined })}>
                    Use native button
                  </button>
                )}
                <p>2× export width · {2 * (600 - 2 * m.inset)} px</p>
              </>
            )}
            {m.type === 'image' && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={m.decorative}
                    disabled={!!(m.alt || m.transcript || m.href)}
                    onChange={(e) => patch({ decorative: e.target.checked })}
                  />{' '}
                  Decorative only (no copy or link)
                </label>
                {!m.decorative && (
                  <>
                    <label className="block">
                      Alt text · describe the action if linked
                      <input
                        className={control}
                        value={m.alt}
                        onChange={(e) => patch({ alt: e.target.value })}
                      />
                    </label>
                    <label className="block">
                      Full slice transcript
                      <textarea
                        className={control}
                        value={m.transcript}
                        onChange={(e) => patch({ transcript: e.target.value })}
                      />
                    </label>
                  </>
                )}
              </>
            )}
            {m.type === 'cta' && (
              <label className="block">
                Action label
                <input
                  className={control}
                  value={m.label}
                  onChange={(e) => patch({ label: e.target.value })}
                />
              </label>
            )}
            {'text' in m && (
              <label className="block">
                Live text
                <textarea
                  className={control}
                  value={m.text}
                  onChange={(e) => patch({ text: e.target.value })}
                />
              </label>
            )}
            {m.type !== 'spacer' && !(m.type === 'image' && m.decorative) && (
              <label className="block">
                Destination {m.type === 'cta' ? '(required)' : '(optional)'}
                <input
                  className={control}
                  placeholder="https://myfinediet.com/"
                  value={m.href ?? ''}
                  onChange={(e) =>
                    patch({ href: e.target.value || (m.type === 'cta' ? '' : undefined) })
                  }
                />
              </label>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Select
                label="Surface"
                value={m.surface}
                options={surfaces}
                set={(surface) => patch({ surface })}
              />
              {(['top', 'bottom'] as const).map((k) => (
                <Select key={k} label={k} value={m[k]} options={spaces} set={(n) => patch({ [k]: n })} />
              ))}
              {m.type === 'spacer' ? (
                <Select
                  label="Height"
                  value={m.height}
                  options={spaces}
                  set={(height) => patch({ height })}
                />
              ) : (
                <Select
                  label="Inset"
                  value={m.inset}
                  options={spaces}
                  set={(inset) => patch({ inset })}
                />
              )}
            </div>
            {!result.success && result.error.issues.some((x) => x.path[1] === i) && (
              <p className="text-red-700" role="alert">
                {m.type === 'image' && !m.asset.path
                  ? 'Choose a JPG, PNG or GIF from Assets.'
                  : result.error.issues.find((x) => x.path[1] === i)?.message}
              </p>
            )}
          </article>
        );
      })}
      <div className="flex flex-wrap gap-2">
        {kinds.map((type) => (
          <button
            type="button"
            key={type}
            className={button}
            disabled={modules.length >= 64}
            onClick={() => change({ modules: [...modules, fresh(type)] })}
          >
            + {type}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-3 border-t pt-4">
        <h3 className="mr-auto font-semibold">Preview · no send</h3>
        <Select<number> label="Width" options={[800, 600, 390, 375, 320]} value={width} set={size} />
        <Select<string>
          label="View"
          options={['Images', 'Images off', 'Plain text']}
          value={view}
          set={mode}
        />
      </div>
      {preview ? (
        <>
          {view === 'Plain text' ? (
            <pre className="whitespace-pre-wrap break-words">{preview.text}</pre>
          ) : (
            <div className="overflow-auto bg-gray-100">
              <iframe
                title="Email preview"
                sandbox=""
                referrerPolicy="no-referrer"
                className="mx-auto block border-0"
                width={width}
                height={680}
                srcDoc={preview.html}
              />
            </div>
          )}
          <details>
            <summary>Held destinations</summary>
            {preview.destinations.map((s, i) => (
              <p className="break-all" key={i}>
                {s}
              </p>
            ))}
          </details>
        </>
      ) : (
        <p>Complete each module to preview this draft.</p>
      )}
    </section>
  );
}
