import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ConfirmEmailPage from '@/app/email/confirm/page';
import { TurnstileField } from '../TurnstileField';

describe('email security accessibility contracts', () => {
  it('exposes challenge state with an accessible group/status name', () => {
    const originalKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    const html = renderToStaticMarkup(<TurnstileField action="email_newsletter" onToken={() => undefined} />);
    if (originalKey !== undefined) process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = originalKey;
    expect(html).toContain('role="status"');
    expect(html).toContain('Security verification is temporarily unavailable.');
  });

  it('announces confirmation progress/result updates to assistive technology', () => {
    const html = renderToStaticMarkup(<ConfirmEmailPage />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
  });

  it('keeps consent errors live-announced in the newsletter form', async () => {
    const source = await import('fs').then(({ readFileSync }) => readFileSync('components/newsletter/FinePrintForm.tsx', 'utf8'));
    expect(source).toMatch(/role="alert"[^>]*aria-live="assertive"/);
    expect(source).toMatch(/role="status"[^>]*aria-live="polite"/);
  });
});
