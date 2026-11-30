import Document, { Head, Html, Main, NextScript } from 'next/document';

import { ADAPTIVE_FAVICON_BOOT_SCRIPT, BROWSER_FAVICON } from '@/lib/config/favicons';

export default class FineDietDocument extends Document {
  render() {
    return (
      <Html lang="en">
        <Head>
          <link
            rel="icon"
            href={BROWSER_FAVICON.adaptiveSvg}
            type="image/svg+xml"
            sizes="any"
          />
        </Head>
        <body>
          <script dangerouslySetInnerHTML={{ __html: ADAPTIVE_FAVICON_BOOT_SCRIPT }} />
          <Main />
          <NextScript />
        </body>
      </Html>
    );
  }
}
