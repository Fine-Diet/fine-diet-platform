export const WORKBOOK_SHA256 = 'd31661f62ad03aa2bdcfaecce96e4c922df015674cff2b46c41c6b39242840b5';
export const WORKBOOK_BYTES = 40225;
export const WORKBOOK_FILE = 'docs/commercial/fine-diet-commercial-planning-workbook.xlsx';

/** Published planning workbook. Not the historical Revenue Strategy sheet. */
export const WORKBOOK_PUBLISHED_TITLE = 'Fine Diet — Commercial Planning & Performance';
export const WORKBOOK_PUBLISHED_URL =
  'https://docs.google.com/spreadsheets/d/1C-11zPr_E81wiD-7Ieg-h0P8Q5vq5Q3RJEkxKk0UobQ/edit';

/** True only for this exact verified URL. A trailing ? or # is a different string. */
export function workbookUrlAuthorized(url: string): boolean {
  return url === WORKBOOK_PUBLISHED_URL;
}

export const WORKBOOK_LINK_AUTHORIZED = workbookUrlAuthorized(WORKBOOK_PUBLISHED_URL);

export const WORKBOOK_LINK_REASON = WORKBOOK_LINK_AUTHORIZED
  ? 'Planning assumptions in the published workbook. They are not actual performance, they are not the historical Revenue Strategy sheet, and they do not write prices back to Stripe.'
  : 'The workspace link stays off because the URL is not the verified planning workbook.';
