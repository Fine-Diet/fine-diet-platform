import { useId, useState } from 'react';
import PricingCard, { Rate, type DisplayCard } from './PricingCard';

function preferred(cards: DisplayCard[]) {
  return cards.find(c => !c.behavior.isDisabled && c.behavior.isFeatured)
    ?? cards.find(c => !c.behavior.isDisabled)
    ?? cards[0];
}

function keyOf(card: DisplayCard) {
  return JSON.stringify([card.offerKey, card.priceOptionKey]);
}

/** One checkout destination per card. Only the mobile view groups rates under
 * the same plan title within an offer. Never derive the buy link from copy. */
export function PricingOptions({ cards, gridClass }: { cards: DisplayCard[]; gridClass: string }) {
  const [selection, setSelection] = useState<string>();
  const id = useId();
  if (!cards.length) return null;

  const byPlan = new Map<string, DisplayCard[]>();
  for (const card of cards) {
    const plan = JSON.stringify([card.offerKey, card.zones.title.trim()]);
    const rates = byPlan.get(plan) ?? [];
    rates.push(card);
    byPlan.set(plan, rates);
  }
  const plans = Array.from(byPlan.values());
  const featured = preferred(cards);
  const selected = cards.find(c => keyOf(c) === selection && !c.behavior.isDisabled) ?? featured;
  const rates = plans.find(group => group.includes(selected))!;

  return (
    <div className="rounded-2xl border border-neutral-900/30 px-3.5 pb-5 pt-4 text-neutral-900 [overflow-wrap:anywhere] md:rounded-none md:border-0 md:p-0">
      <div className="md:hidden">
        {selected.zones.eyebrow?.trim() && (
          <p className="mb-1.5 px-1 text-sm font-light text-neutral-500">{selected.zones.eyebrow}</p>
        )}
        {plans.length > 1 ? (
          <fieldset className="flex min-w-0 flex-wrap rounded-[1.5rem] bg-neutral-900/[0.07] p-1">
            <legend className="sr-only">Choose a plan</legend>
            {plans.map(group => {
              const plan = preferred(group);
              return (
                <label key={keyOf(plan)} className="flex min-w-0 flex-[1_1_4.5rem]">
                  <input
                    className="peer sr-only"
                    type="radio"
                    name={id + '-plan'}
                    checked={group === rates}
                    disabled={plan.behavior.isDisabled}
                    onChange={() => setSelection(keyOf(plan))}
                  />
                  <span className="flex min-h-10 w-full cursor-pointer items-center justify-center rounded-full px-2 py-1 text-center text-lg font-semibold leading-5 text-neutral-500 peer-checked:bg-white peer-checked:text-neutral-900 peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-neutral-900 peer-disabled:cursor-not-allowed peer-disabled:opacity-60">
                    {plan.zones.title}
                  </span>
                </label>
              );
            })}
          </fieldset>
        ) : (
          <h3 className="text-xl font-semibold">{selected.zones.title}</h3>
        )}
        <PricingCard card={selected} variant="compact">
          {rates.length > 1 && (
            <fieldset className="mt-4 grid min-w-0 grid-cols-2 gap-1.5">
              <legend className="sr-only">Payment options</legend>
              {rates.map(rate => (
                <label key={keyOf(rate)} className="flex">
                  <input
                    className="peer sr-only"
                    type="radio"
                    name={id + '-rate'}
                    checked={rate === selected}
                    disabled={rate.behavior.isDisabled}
                    onChange={() => setSelection(keyOf(rate))}
                  />
                  <span className="w-full cursor-pointer rounded-2xl border border-neutral-900/30 px-3 py-2.5 peer-checked:border-neutral-900 peer-checked:bg-white peer-focus-visible:ring-2 peer-focus-visible:ring-neutral-900 peer-disabled:cursor-not-allowed peer-disabled:opacity-60">
                    <Rate card={rate} />
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </PricingCard>
      </div>
      <div className={`hidden gap-6 md:grid ${gridClass}`}>
        {cards.map(card => (
          <PricingCard
            key={keyOf(card)}
            card={card}
            variant="light"
            highlight={card === featured && (cards.length === 1 || !!card.behavior.isFeatured)}
          />
        ))}
      </div>
    </div>
  );
}
