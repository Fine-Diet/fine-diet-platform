/** @jest-environment jsdom */
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot, type Root } from 'react-dom/client';
import { PricingOptions } from '../PricingOptions';
import type { DisplayCard } from '../PricingCard';
import { AccessCodeGateV1 } from '@/components/modules/AccessCodeGateV1';
import { LeadWaitlistCaptureV1 } from '@/components/modules/LeadWaitlistCaptureV1';
import {
  createAccessCodeGateStarterContent,
  createLeadWaitlistCaptureStarterContent,
} from '@/lib/startPages/startRuntimeModules';
import { leadWaitlistCaptureV1Schema, accessCodeGateV1Schema } from '@/lib/modules/schema';

jest.mock('next/link', () => ({ __esModule: true, default: 'a' }));
function option(key: string, title: string, featured = false): DisplayCard {
  return {
    offerKey: 'sample',
    priceOptionKey: key,
    behavior: { isFeatured: featured },
    zones: {
      title,
      primaryPrice: key === 'year' ? '$90' : '$10',
      billingQualifier: 'billed by ' + key,
      billingDisclosure: 'renews by ' + key,
      finePrint: 'terms for ' + key,
      ctaLabel: 'Choose ' + key,
    },
  };
}

let container: HTMLDivElement;
let root: Root;
const originalFetch = global.fetch;
const request = jest.fn();

beforeEach(() => {
  Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  global.fetch = request.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  global.fetch = originalFetch;
});

function input(selector: string, value: string) {
  const field = container.querySelector<HTMLInputElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submit() {
  await act(async () => { container.querySelector<HTMLButtonElement>('button[type=submit]')!.click(); });
}

it('starts with the recommendation, keeps both desktop purchases active and changes mobile terms and destination together', () => {
  const cards = [option('month', 'Monthly'), option('year', 'Annual', true)];
  act(() => root.render(<PricingOptions cards={cards} gridClass="md:grid-cols-2" />));
  const [mobile, desktop] = Array.from(container.firstElementChild!.children);
  const plans = mobile.querySelectorAll('input');
  expect(plans[1].checked).toBe(true);
  expect(mobile.querySelector('a')!.href).toContain('price_option=year');
  expect(desktop.querySelectorAll('a')).toHaveLength(2);
  expect(desktop.querySelectorAll('a')[1].classList.contains('bg-neutral-900')).toBe(true);
  act(() => plans[0].click());
  expect(mobile.textContent).toContain('renews by month');
  expect(mobile.textContent).not.toContain('terms for year');
  expect(mobile.textContent).toContain('$10');
  expect(mobile.querySelector('a')!.getAttribute('href')).toBe('/buy/sample?price_option=month&placement=start-plan&source=start');
  expect(mobile.textContent).toContain('terms for month');
  expect(mobile.textContent!.indexOf('Choose month')).toBeLessThan(mobile.textContent!.indexOf('terms for month'));
});

it('offers two rates for one plan and updates the selected disclosure and payment link', () => {
  const cards = [option('month', 'Complete'), option('year', 'Complete')];
  act(() => root.render(<PricingOptions cards={cards} gridClass="" />));
  const mobile = container.firstElementChild!.firstElementChild!;
  expect(mobile.querySelectorAll('fieldset')).toHaveLength(1);
  expect(mobile.querySelector('legend')!.textContent).toBe('Payment options');
  act(() => mobile.querySelectorAll('input')[1].click());
  expect(mobile.textContent).toContain('renews by year');
  expect(mobile.textContent).not.toContain('renews by month');
  expect(mobile.querySelector('a')!.href).toContain('price_option=year');
});

it('skips disabled recommendations and omits disabled checkout links even when all options are unavailable', () => {
  const unavailable = option('year', 'Annual', true);
  unavailable.behavior.isDisabled = true;
  act(() => root.render(<PricingOptions cards={[unavailable, option('month', 'Monthly')]} gridClass="" />));
  expect(container.querySelector('input')!.disabled).toBe(true);
  expect(container.querySelector('a')!.href).toContain('price_option=month');
  act(() => root.render(<PricingOptions cards={[unavailable]} gridClass="" />));
  expect(container.querySelector('a')).toBeNull();
});

describe('Waitlist', () => {
  const originalKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  beforeEach(() => {
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = 'test-key';
    Object.assign(window, {
      turnstile: {
        render: (_node: HTMLElement, options: { callback: (value: string) => void }) => {
          options.callback('test-token');
          return 'test-widget';
        },
        remove: jest.fn(),
        reset: jest.fn(),
      },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(window, 'turnstile');
    if (originalKey === undefined) delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    else process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = originalKey;
  });

  it('keeps the waitlist anchor without a rail, validates SMS opt-in and submits a combined name', async () => {
    const content = leadWaitlistCaptureV1Schema.parse({
      ...createLeadWaitlistCaptureStarterContent('simple'), railEnabled: false,
    });
    await act(async () => { root.render(<LeadWaitlistCaptureV1 content={content} />); });
    expect(container.querySelector('#waitlist')).toBeTruthy();
    expect(container.querySelector('[aria-hidden=true]')).toBeNull();
    input('[autocomplete=given-name]', ' Avery ');
    input('[autocomplete=family-name]', 'Test');
    input('[type=email]', 'avery@example.com');
    act(() => container.querySelector<HTMLInputElement>('[type=checkbox]')!.click());
    await submit();
    expect(container.querySelector('[role=alert]')!.textContent).toMatch(/phone number/);
    expect(request).not.toHaveBeenCalled();
    input('[type=tel]', '2025550110');
    request.mockResolvedValueOnce({ ok: true });
    await submit();
    expect(request.mock.calls[0][0]).toBe('/api/people/waitlist');
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({
      name: 'Avery Test', smsOptIn: true, smsConsentText: content.smsConsentLabel,
    });
    expect(container.querySelector('#waitlist')!.textContent).toContain(content.successTitle);
  });
});

it('retains the access rail and requires email for a private offer before verification', async () => {
  const content = accessCodeGateV1Schema.parse(createAccessCodeGateStarterContent('private_offer'));
  act(() => root.render(<AccessCodeGateV1 content={content} />));
  expect(container.querySelector('#access-code [aria-hidden=true]')!.textContent).toContain(content.railText);
  input('[type=text]', ' demo ');
  await submit();
  expect(request).not.toHaveBeenCalled();
  expect(container.querySelector('[role=alert]')!.textContent).toMatch(/email/);
  input('[type=email]', 'avery@example.com');
  request.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, status: 'valid' }) });
  await submit();
  expect(request.mock.calls[0][0]).toBe('/api/access-codes/verify');
  expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ code: 'DEMO', email: 'avery@example.com' });
  expect(container.querySelector('#access-code a')!.getAttribute('href')).toBe('#pricing');
});
