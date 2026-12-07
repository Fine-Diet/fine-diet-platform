export const WORKBOOK_SHA256 = 'd31661f62ad03aa2bdcfaecce96e4c922df015674cff2b46c41c6b39242840b5';
export const WORKBOOK_BYTES = 40225;
export const WORKBOOK_FILE = 'docs/commercial/fine-diet-commercial-planning-workbook.xlsx';

/**
 * The workspace does not link the workbook until an independent review
 * accepts this hash. This pass does not publish a Google Sheet.
 */
export const WORKBOOK_LINK_AUTHORIZED = false;

export const WORKBOOK_LINK_REASON =
  'The file hash is recorded. The workspace link stays off until an independent review accepts it. No Google Sheet has been published.';
