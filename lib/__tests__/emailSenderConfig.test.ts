import { getEmailSender } from '../emailSenderConfig';

describe('email sender separation configuration', () => {
  const prior = { ...process.env };
  afterEach(() => {
    for (const key of ['RESEND_MARKETING_FROM', 'RESEND_MARKETING_REPLY_TO', 'RESEND_TRANSACTIONAL_FROM', 'RESEND_TRANSACTIONAL_REPLY_TO']) {
      if (prior[key] === undefined) delete process.env[key];
      else process.env[key] = prior[key];
    }
  });

  it('preserves current defaults unless separately authorized sender settings are configured', () => {
    delete process.env.RESEND_MARKETING_FROM;
    delete process.env.RESEND_TRANSACTIONAL_FROM;
    expect(getEmailSender('marketing').from).toBe('Fine Diet <hi@myfinediet.com>');
    process.env.RESEND_MARKETING_FROM = 'Fine Diet News <news@news.myfinediet.com>';
    process.env.RESEND_TRANSACTIONAL_FROM = 'Fine Diet Notices <notify@notify.myfinediet.com>';
    expect(getEmailSender('marketing').from).toContain('news.myfinediet.com');
    expect(getEmailSender('transactional').from).toContain('notify.myfinediet.com');
  });
});
