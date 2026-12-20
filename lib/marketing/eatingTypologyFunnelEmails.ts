/**
 * Review-only marketing email content for Eating Typology V1.
 * The rendered HTML/text here is NOT a sendable or published Resend template.
 * All messages require sender/domain, consent and suppression review before activation.
 */
export type FunnelEmailCategory = 'transactional' | 'education' | 'self-guided' | 'guided-care';
export interface FunnelEmailDraft {
  key: string;
  category: FunnelEmailCategory;
  timing: string;
  eligibility: string;
  subject: string;
  preheader: string;
  body: string[];
  ctaLabel: string;
  ctaDestination: string;
}
export const EATING_TYPOLOGY_EMAIL_DRAFTS: readonly FunnelEmailDraft[] = [
  {
    key: 'T0', category: 'transactional', timing: 'When secure results delivery is available',
    eligibility: 'Result ready + verified recipient address. Transactional only; not conditional on marketing opt-in.',
    subject: 'Your Fine Diet assessment is ready',
    preheader: 'Open your private results and the next step you can try.',
    body: [
      'Hi there,',
      'Thanks for taking a few minutes to reflect on your eating habits.',
      'Your Fine Diet assessment result is ready to view. You can revisit the summary and the practical step that comes with it using your secure results link.',
      'If you didn\'t request these results, you can disregard this message.',
      'Fine Diet'
    ],
    ctaLabel: 'Open your private results', ctaDestination: 'Secure authenticated results URL — NOT YET WIRED'
  },
  {
    key: 'E1', category: 'education', timing: 'Day 0 after confirmed opt-in',
    eligibility: 'Confirmed nutrition insights permission, suppression clear, not unsubscribed.',
    subject: 'A small way to learn from your eating habits',
    preheader: 'No perfect routine required.',
    body: [
      'Hi there,',
      'Thanks for inviting Fine Diet into your inbox.',
      'A useful first step with nutrition is often noticing what already happens—before deciding what needs to change. Think of one meal you had this week that felt easy to put together. What made it work: time, ingredients, convenience, company, or something else?',
      'You don\'t need to change that meal. Just notice the conditions that made it possible.',
      'We\'ll share practical ideas for making food choices feel more manageable in everyday life.',
      'Fine Diet'
    ],
    ctaLabel: 'Explore a free resource', ctaDestination: 'Approved free-resource URL pending'
  },
  {
    key: 'E2', category: 'education', timing: 'Day 3',
    eligibility: 'Recheck confirmed nutrition insights consent and global suppression before send.',
    subject: 'The routine that fits beats the perfect routine',
    preheader: 'One practical question for your busiest day.',
    body: [
      'Hi there,',
      'It\'s easy to imagine a food routine that works on an unusually calm day. The more useful question might be: what happens on an ordinary busy one?',
      'Try this: pick a day in the coming week when meals tend to get delayed or improvised. Decide on one simple option you\'d be glad to have available. Afterward, notice whether that choice made the day easier.',
      'The goal isn\'t to follow a strict rule. It\'s to learn what supports your day.',
      'Fine Diet'
    ],
    ctaLabel: 'See more everyday ideas', ctaDestination: 'Approved education URL pending'
  },
  {
    key: 'E3', category: 'education', timing: 'Day 7',
    eligibility: 'Recheck confirmed nutrition insights consent and global suppression before send.',
    subject: 'What did you notice this week?',
    preheader: 'Keep the observation—skip the pressure.',
    body: [
      'Hi there,',
      'Over the last week, did anything surprise you about when you ate, how you chose a meal, or which options felt easiest?',
      'You don\'t need a dramatic change to learn something useful. A small observation can help you choose what to try next.',
      'If you\'d like, keep one note about what worked and one about what made things harder. That\'s a good starting point for a new week.',
      'Fine Diet'
    ],
    ctaLabel: 'Explore a free resource', ctaDestination: 'Approved education URL pending'
  },
  {
    key: 'A1', category: 'self-guided', timing: 'Day 1 after app interest + confirmed offers opt-in',
    eligibility: 'Confirmed program offers consent, explicit app interest, not purchased, suppression clear.',
    subject: 'Prefer to explore nutrition on your own schedule?',
    preheader: 'A look at Fine Diet\'s self-guided experience.',
    body: [
      'Hi there,',
      'If you\'d rather start with your own observations, Fine Diet\'s app is designed to support that kind of exploration.',
      'You can learn from your food habits over time and make room for planning and reflection at a pace that fits real life.',
      'Take a look at how the self-guided experience works and decide whether it\'s right for you.',
      'Fine Diet'
    ],
    ctaLabel: 'Explore the app', ctaDestination: 'Verified app offer URL pending'
  },
  {
    key: 'A2', category: 'self-guided', timing: 'Day 5 after app interest',
    eligibility: 'Recheck program offers consent, purchase state and suppression before send.',
    subject: 'One place to keep your food observations',
    preheader: 'See what the app experience is built to help you do.',
    body: [
      'Hi there,',
      'It can be useful to remember what worked during a busy week—but easy to lose those observations when another week starts.',
      'The Fine Diet app brings your everyday food notes and planning into one experience, so you can look for patterns over time.',
      'Explore the features and current subscription or trial terms before deciding.',
      'Fine Diet'
    ],
    ctaLabel: 'See the app experience', ctaDestination: 'Verified app offer URL pending'
  },
  {
    key: 'C1', category: 'guided-care', timing: 'Day 1 after care interest + confirmed offers opt-in',
    eligibility: 'Confirmed program offers consent, explicit practitioner interest, not purchased, suppression clear.',
    subject: 'What individualized nutrition support looks like',
    preheader: 'See how working with a nutrition professional differs from going it alone.',
    body: [
      'Hi there,',
      'Some people prefer to learn independently. Others want a professional to help them interpret their situation and decide where to start.',
      'Fine Diet\'s practitioner-led care is designed for people who want that more individual approach. You can learn what a program includes, how the process works, and what questions to ask before deciding.',
      'Fine Diet'
    ],
    ctaLabel: 'Explore individualized care', ctaDestination: 'Verified care offer URL pending'
  },
  {
    key: 'C2', category: 'guided-care', timing: 'Day 4 after care interest',
    eligibility: 'Recheck program offers consent, purchase state and suppression before send.',
    subject: 'Questions before choosing nutrition support?',
    preheader: 'Learn the process before you make a decision.',
    body: [
      'Hi there,',
      'Choosing professional nutrition support is a decision worth understanding.',
      'Our care overview explains what to expect, what the program includes, and how suitability is reviewed. If you would rather hear the approach explained, watch the short video. When scheduled, an optional group information Q&A can help with general program questions; personal health questions should be discussed privately with an appropriate professional.',
      'Fine Diet'
    ],
    ctaLabel: 'Watch the care overview', ctaDestination: 'Approved VSL page URL pending'
  },
  {
    key: 'C3', category: 'guided-care', timing: 'Day 8 after care interest',
    eligibility: 'Recheck program offers consent, purchase state and suppression before send.',
    subject: 'Your next step is yours to choose',
    preheader: 'Explore care when it fits—or keep learning for free.',
    body: [
      'Hi there,',
      'You don\'t need to decide on a nutrition program today.',
      'If individualized care feels useful, our program page is there whenever you\'d like to review the details. If not, you can continue learning through Fine Diet\'s free resources.',
      'The next step should fit your goals and your circumstances.',
      'Fine Diet'
    ],
    ctaLabel: 'Review the care program', ctaDestination: 'Verified care offer URL pending'
  },
] as const;
