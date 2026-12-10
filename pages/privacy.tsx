import { ExternalMeasurementSettings } from '@/components/analytics/ExternalMeasurementSettings';
import { LegalPageLayout, type LegalSection } from '@/components/legal/LegalPageLayout';

const SECTIONS: LegalSection[] = [
  {
    heading: 'Information We Collect',
    body: [
      'We collect information you provide when you use our website, digital programs, subscription services, practitioner offerings, web application, or otherwise interact with us.',
      'This may include account details, contact information, purchase and payment-related information, intake responses, journal entries, preferences, goals, and other information you choose to provide through the Services.',
      'We may also collect technical and usage information automatically, such as device information, browser information, pages visited, and interactions with our Services.',
    ],
  },
  {
    heading: 'How We Use Your Information',
    body: [
      'We use your information to provide, operate, personalize, and improve the Services; process payments; manage accounts; communicate with you; provide customer support; and maintain the safety and security of our platform.',
      'We may also use information to understand how visitors and customers use Fine Diet™, improve our offerings, and comply with legal obligations.',
    ],
  },
  {
    heading: 'How We Share Information',
    body: [
      'We may share information with trusted service providers who help us operate the Services, including payment processors, hosting providers, analytics tools, email platforms, and client-management systems.',
      'We may also share information when required by law, to protect our rights, or in connection with a business transfer.',
      'We do not sell your personal information.',
    ],
  },
  {
    heading: 'Optional site measurement',
    body: [
      'On myfinediet.com you can choose whether Fine Diet measures how the public site is used. Accept and Decline are offered together. You can change that choice later from the measurement control on the site. Decline, or changing an earlier Accept to Decline, stops new measurement and clears the measurement identifiers in your browser. Records already collected are not removed by that change. They stay until the retention check described below.',
      'A browser Global Privacy Control signal is treated as Decline, including when the request asks to accept.',
      'The site remembers either choice for up to 180 days in a cookie your browser page can read. If you accept, Fine Diet then uses two other identifiers that only the server sets: a random journey identifier kept for up to 30 days, and a random session identifier kept for 30 minutes. Those two identifiers are not readable by the page.',
      'The measurement records store categories: the kind of page, a landing key, a source category, a channel, a campaign key, and an allowlisted action key. A connection to an assessment session or a checkout session is stored only as a one-way hash of that identifier. These measurement records do not include your IP address, browser or device string, the raw page address, query text, referring address, campaign text, name, email, account identifier, or assessment answers or scores.',
      'Raw measurement records are not removed at the moment they reach 90 days. A daily check, using Chicago time, can remove a record once it dates from before the start of the Chicago day 90 days earlier. A journey that started before that cutoff is removed together with its later measurement events. Removed records are counted into separate aggregate totals. The measurement report reads the remaining raw records, not those aggregate totals. After raw records are removed, that report marks the period incomplete. A count from an incomplete period is not a full result.',
      'This section describes only that optional measurement. It does not describe other records, service logs, or providers mentioned elsewhere in this policy.',
    ],
  },
  {
    heading: 'External measurement',
    body: [
      'Google Analytics is optional. When available, it runs only on our company information page after you allow it in External measurement settings. The visit event contains a fixed page address and title. Google also receives browser and connection data needed to deliver the service, such as IP address and browser information. Google Analytics is configured for audience measurement with advertising features off.',
      'Fine Diet’s first-party measurement, Google Analytics, and advertising measurement have independent choices. External preferences can be changed below and are remembered for up to 180 days. A browser Global Privacy Control signal keeps external measurement off. Declining or withdrawing stops new collection, and previously collected information remains subject to the applicable retention settings.',
      'Website advertising measurement is off. Fine Diet uses aggregate advertising reports from Google and Meta. Fine Diet keeps assessment, health, account, checkout, and payment activity out of website tracking sent to those providers.',
    ],
  },
  {
    heading: 'Data Retention and Security',
    body: [
      'We retain information for as long as reasonably necessary to provide the Services, comply with legal obligations, resolve disputes, and enforce our agreements.',
      'We use reasonable administrative, technical, and organizational safeguards to protect your information.',
      'However, no method of transmission or storage is 100% secure. By using our Services, you acknowledge this risk.',
    ],
  },
  {
    heading: 'Children’s Privacy',
    body: [
      'Our Services are not intended for children under 16.',
      'Users aged 16–17 may participate with parental consent for practitioner services. We do not knowingly collect data from children under 16.',
    ],
  },
  {
    heading: 'Your Rights',
    body: [
      'Depending on where you live, you may have rights to access, correct, delete, or restrict the use of your personal information.',
      'You may also unsubscribe from marketing communications by following the instructions in those messages or by contacting us.',
    ],
  },
  {
    heading: 'Third-Party Links',
    body: [
      'Our site may contain links to external websites.',
      'We are not responsible for their content or privacy practices.',
    ],
  },
  {
    heading: 'International Users',
    body: [
      'If you access our Services from outside the United States, you consent to data transfer to U.S.-based servers.',
    ],
  },
  {
    heading: 'Changes to This Policy',
    body: [
      'We may update this Privacy Policy at any time.',
      'The updated version will replace prior versions upon posting.',
    ],
  },
];

export default function PrivacyPolicyPage() {
  return (
    <LegalPageLayout
      title="Privacy Policy"
      effectiveDate="12/8/2026"
      metaDescription="How Fine Diet collects, uses, stores, shares, and protects your information."
      summary="Your privacy is important to us. This Privacy Policy explains how Raire Label, Inc., doing business as Fine Diet™ (“Company,” “we,” “us,” or “our”), collects, uses, stores, and protects your information when you use our Services. By using our Services, you consent to the practices described in this Policy."
      sections={SECTIONS}
    >
      <ExternalMeasurementSettings />
    </LegalPageLayout>
  );
}
