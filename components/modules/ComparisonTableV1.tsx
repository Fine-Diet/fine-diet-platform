/**
 * Module: comparison.table.v1
 *
 * Two-column "us vs. them" comparison table. Author-driven editorial content —
 * no catalogue, offer, or entitlement coupling.
 *
 * Mirrors the code-owned CategoryComparison section so a composition can
 * reproduce it at parity. Presentational only (no hooks) — safe for SSR and
 * direct unit-test rendering.
 */

import type { ComparisonTableV1Content } from '@/lib/modules/types';

interface Props {
  content: ComparisonTableV1Content;
  darkestSurface?: boolean;
}

export function ComparisonTableV1({ content, darkestSurface = false }: Props) {
  if (content.rows.length === 0) return null;

  const tone = darkestSurface ? 'text-white' : 'text-brand-900';
  const secondary = darkestSurface ? 'text-white/60' : 'text-brand-900/45';
  const border = darkestSurface ? 'border-white/20' : 'border-brand-900/20';

  return (
    <section className={`px-6 py-16 sm:py-20 ${darkestSurface ? 'bg-neutral-950' : 'bg-brand-50'}`}>
      <div className="mx-auto max-w-3xl">
        <h2 className={`max-w-3xl text-3xl font-semibold leading-tight antialiased sm:text-4xl ${tone}`}>
          {content.heading}
        </h2>
        <div className="mt-10">
          <div className={`grid grid-cols-2 gap-6 border-b pb-4 text-base font-semibold uppercase tracking-[0.04em] ${border} ${tone}`}>
            <span>{content.columns.left}</span>
            <span className="text-right">{content.columns.right}</span>
          </div>
          <div>
            {content.rows.map((row, index) => (
              <div
                key={row.label ?? `${row.left}-${index}`}
                className={`border-b py-5 ${border}`}
              >
                {row.label && (
                  <p className={`mb-2 text-xs font-semibold uppercase tracking-[0.04em] ${secondary}`}>
                    {row.label}
                  </p>
                )}
                <div className={`grid grid-cols-2 gap-6 text-base font-light leading-5 ${tone}`}>
                  <p className="text-left">{row.left}</p>
                  <p className="text-right">{row.right}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
