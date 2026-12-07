import { zipStore } from '@/lib/commercial/workbook/zipStore';

/**
 * Google Sheets / Excel workbook. Every calculated money cell is a formula.
 * Invalid percentage or policy assumptions set Assumptions!B2 to BLOCKED and
 * blank the calculated sheets. Actuals are the words "not measured" and do
 * not reference the plan.
 */

export const WORKBOOK_FILE_NAME = 'fine-diet-commercial-planning-workbook.xlsx';

interface Cell {
  ref: string;
  text?: string;
  number?: number;
  bool?: boolean;
  formula?: string;
}

interface Sheet {
  name: string;
  cells: Cell[];
  validations?: Validation[];
}

interface Validation {
  ref: string;
  kind: 'rate' | 'start-month' | 'discount';
}

const GATE = 'Assumptions!B2="BLOCKED"';

function blank(formula: string): string {
  return `IF(${GATE},"",${formula})`;
}

export function planningWorkbookSheets(): Sheet[] {
  const rateCheck = (cell: string) =>
    `IFERROR(IF(OR(NOT(ISNUMBER(${cell})),${cell}<0,${cell}>1),"BLOCKED","OK"),"BLOCKED")`;
  const moneyCheck = (cell: string) =>
    `IFERROR(IF(OR(NOT(ISNUMBER(${cell})),${cell}<0),"BLOCKED","OK"),"BLOCKED")`;
  const discountCheck =
    'IFERROR(IF(OR(NOT(ISNUMBER(B8)),B8<0),"BLOCKED",IF(AND(B3*B4*B5>0,ROUND(B8*100,0)>ROUND(B6*100,0)),"BLOCKED",IF(AND(B3*B4*(1-B5)>0,ROUND(B8*100,0)>ROUND(B7*100,0)),"BLOCKED","OK"))),"BLOCKED")';
  const allowanceCheck = (expression: string) =>
    `IFERROR(IF(OR(NOT(ISNUMBER(B26)),ROUND((${expression})*100,0)>ROUND(B26*100,0)),"BLOCKED","OK"),"BLOCKED")`;

  const assumptions: Sheet = {
    name: 'Assumptions',
    cells: [
      { ref: 'A1', text: 'Fine Diet commercial planning assumptions' },
      { ref: 'A2', text: 'Calculation gate' },
      {
        ref: 'B2',
        formula: 'IFERROR(IF(COUNTIF(C3:C30,"OK")=28,"OK","BLOCKED"),"BLOCKED")',
      },
      { ref: 'A3', text: 'Trials' },
      { ref: 'B3', number: 100 },
      { ref: 'C3', formula: moneyCheck('B3') },
      { ref: 'A4', text: 'Trial to paid (0 to 1)' },
      { ref: 'B4', number: 0.35 },
      { ref: 'C4', formula: rateCheck('B4') },
      { ref: 'A5', text: 'Annual share (0 to 1)' },
      { ref: 'B5', number: 0.6 },
      { ref: 'C5', formula: rateCheck('B5') },
      { ref: 'A6', text: 'Annual prepaid price' },
      { ref: 'B6', number: 79.99 },
      { ref: 'C6', formula: moneyCheck('B6') },
      { ref: 'A7', text: 'Quarterly prepaid price' },
      { ref: 'B7', number: 29.99 },
      { ref: 'C7', formula: moneyCheck('B7') },
      { ref: 'A8', text: 'Discount per payer (dollars, once, not above the first charge)' },
      { ref: 'B8', number: 0 },
      { ref: 'C8', formula: discountCheck },
      { ref: 'A9', text: 'Processing rate (assumption)' },
      { ref: 'B9', number: 0.036 },
      { ref: 'C9', formula: rateCheck('B9') },
      { ref: 'A10', text: 'Processing fixed fee (assumption)' },
      { ref: 'B10', number: 0.3 },
      { ref: 'C10', formula: moneyCheck('B10') },
      { ref: 'A11', text: 'Refund reserve rate (assumption)' },
      { ref: 'B11', number: 0.03 },
      { ref: 'C11', formula: rateCheck('B11') },
      { ref: 'A12', text: 'Annual delivery (assumption)' },
      { ref: 'B12', number: 30 },
      { ref: 'C12', formula: moneyCheck('B12') },
      { ref: 'A13', text: 'Quarterly delivery (assumption)' },
      { ref: 'B13', number: 7.5 },
      { ref: 'C13', formula: moneyCheck('B13') },
      { ref: 'A14', text: 'Trial expense each (assumption)' },
      { ref: 'B14', number: 1 },
      { ref: 'C14', formula: moneyCheck('B14') },
      { ref: 'A15', text: 'Standard annual commission' },
      { ref: 'B15', number: 12 },
      { ref: 'C15', formula: moneyCheck('B15') },
      { ref: 'A16', text: 'Quarterly stage-one commission' },
      { ref: 'B16', number: 6 },
      { ref: 'C16', formula: moneyCheck('B16') },
      { ref: 'A17', text: 'Quarterly stage-two commission' },
      { ref: 'B17', number: 6 },
      { ref: 'C17', formula: moneyCheck('B17') },
      { ref: 'A18', text: 'First quarterly renewal rate' },
      { ref: 'B18', number: 0.6 },
      { ref: 'C18', formula: rateCheck('B18') },
      { ref: 'A19', text: 'Annual renewal rate (planning)' },
      { ref: 'B19', number: 0.6 },
      { ref: 'C19', formula: rateCheck('B19') },
      { ref: 'A20', text: 'Organic labor (assumption)' },
      { ref: 'B20', number: 0 },
      { ref: 'C20', formula: moneyCheck('B20') },
      { ref: 'A21', text: 'Allocated overhead (not in contribution)' },
      { ref: 'B21', number: 0 },
      { ref: 'C21', formula: moneyCheck('B21') },
      { ref: 'A22', text: 'Payout fee assumption' },
      { ref: 'B22', number: 0 },
      { ref: 'C22', formula: moneyCheck('B22') },
      { ref: 'A23', text: '21-Day Baseline included in paid subscription' },
      { ref: 'B23', bool: true },
      { ref: 'C23', formula: 'IFERROR(IF(B23=TRUE,"OK","BLOCKED"),"BLOCKED")' },
      { ref: 'A24', text: '21-Day Baseline included in free trial' },
      { ref: 'B24', bool: false },
      { ref: 'C24', formula: 'IFERROR(IF(B24=FALSE,"OK","BLOCKED"),"BLOCKED")' },
      { ref: 'A25', text: 'Quarterly is a prepaid renewing term' },
      { ref: 'B25', bool: true },
      { ref: 'C25', formula: 'IFERROR(IF(B25=TRUE,"OK","BLOCKED"),"BLOCKED")' },
      { ref: 'A26', text: 'Acquisition allowance ceiling' },
      { ref: 'B26', number: 24 },
      { ref: 'C26', formula: moneyCheck('B26') },
      { ref: 'A27', text: 'Paid ads (excluded from contribution)' },
      { ref: 'B27', number: 0 },
      { ref: 'C27', formula: moneyCheck('B27') },
      { ref: 'A28', text: 'Cohort start month (0 through 11, 0 is the first month of the planning year)' },
      { ref: 'B28', number: 0 },
      {
        ref: 'C28',
        formula: 'IFERROR(IF(OR(NOT(ISNUMBER(B28)),B28<>INT(B28),B28<0,B28>11),"BLOCKED","OK"),"BLOCKED")',
      },
      { ref: 'A29', text: 'Annual acquisition allowance (discount plus annual commission)' },
      { ref: 'B29', formula: 'B8+B15' },
      { ref: 'C29', formula: allowanceCheck('B8+B15') },
      { ref: 'A30', text: 'Quarterly acquisition allowance (discount plus both stages)' },
      { ref: 'B30', formula: 'B8+B16+B17' },
      { ref: 'C30', formula: allowanceCheck('B8+B16+B17') },
      {
        ref: 'A32',
        text: 'Rates must be 0 to 1. Typing 35 instead of 35% stores 35 and blocks the workbook. A discount above a cohort\'s first charge, or an allowance above the ceiling, blocks the workbook. Delivery, fees, and reserve are historical assumptions, not verified rates. Do not copy these cells into Stripe.',
      },
    ],
    validations: [
      { ref: 'B4', kind: 'rate' },
      { ref: 'B5', kind: 'rate' },
      { ref: 'B8', kind: 'discount' },
      { ref: 'B9', kind: 'rate' },
      { ref: 'B11', kind: 'rate' },
      { ref: 'B18', kind: 'rate' },
      { ref: 'B19', kind: 'rate' },
      { ref: 'B28', kind: 'start-month' },
    ],
  };

  const offer: Sheet = {
    name: 'Offer economics',
    cells: [
      { ref: 'A1', text: 'First paid period. Expected units, not a headcount promise.' },
      { ref: 'A3', text: 'Payers' },
      { ref: 'B3', formula: blank('Assumptions!B3*Assumptions!B4') },
      { ref: 'A4', text: 'Annual units' },
      { ref: 'B4', formula: blank('B3*Assumptions!B5') },
      { ref: 'A5', text: 'Quarterly units' },
      { ref: 'B5', formula: blank('B3-B4') },
      { ref: 'A6', text: 'List cash' },
      { ref: 'B6', formula: blank('B4*Assumptions!B6+B5*Assumptions!B7') },
      { ref: 'A7', text: 'Discount (removed from cash once)' },
      { ref: 'B7', formula: blank('B3*Assumptions!B8') },
      { ref: 'A8', text: 'Net cash' },
      { ref: 'B8', formula: blank('B6-B7') },
      {
        ref: 'A10',
        text: 'The 21-Day Baseline is not a trial cost. It is included with the paid term and excluded from the trial.',
      },
    ],
  };

  const affiliate: Sheet = {
    name: 'Affiliate economics',
    cells: [
      { ref: 'A1', text: 'Planning allowances. Not amounts owed. Affiliate Payout owns the ledger.' },
      { ref: 'A3', text: 'Stage-one commission' },
      { ref: 'B3', formula: blank("'Offer economics'!B4*Assumptions!B15+'Offer economics'!B5*Assumptions!B16") },
      { ref: 'A4', text: 'Stage-two allowance on the first quarterly renewal only' },
      { ref: 'B4', formula: blank("'Offer economics'!B5*Assumptions!B18*Assumptions!B17") },
      { ref: 'A5', text: 'Third and later commission' },
      { ref: 'B5', formula: blank('0') },
      { ref: 'A6', text: 'Annual acquisition allowance' },
      { ref: 'B6', formula: blank('Assumptions!B8+Assumptions!B15') },
      { ref: 'A7', text: 'Quarterly acquisition allowance, both stages' },
      { ref: 'B7', formula: blank('Assumptions!B8+Assumptions!B16+Assumptions!B17') },
      { ref: 'A8', text: 'Annual ceiling check' },
      { ref: 'B8', formula: `IF(${GATE},"",IF(B6>Assumptions!B26,"OVER CEILING","WITHIN CEILING"))` },
      { ref: 'A9', text: 'Quarterly ceiling check' },
      { ref: 'B9', formula: `IF(${GATE},"",IF(B7>Assumptions!B26,"OVER CEILING","WITHIN CEILING"))` },
      { ref: 'A11', text: 'Amount owed' },
      { ref: 'B11', text: '' },
      { ref: 'C11', text: 'Blank on purpose. This is not a ledger balance and there is no pay action.' },
    ],
  };

  const renewals: Sheet = {
    name: 'Subscription renewals',
    cells: [
      { ref: 'A1', text: 'Quarterly renews every three months as a prepaid subscription. It is not an installment and it is not four payments that create an annual contract.' },
      { ref: 'A3', text: 'Four-quarter price comparison (not the annual price)' },
      { ref: 'B3', formula: blank('Assumptions!B7*4') },
      { ref: 'A4', text: 'First renewal units' },
      { ref: 'B4', formula: blank("'Offer economics'!B5*Assumptions!B18") },
      { ref: 'A5', text: 'First renewal cash' },
      { ref: 'B5', formula: blank('B4*Assumptions!B7') },
      { ref: 'A6', text: 'Stage-two commission on that first renewal' },
      { ref: 'B6', formula: blank("'Affiliate economics'!B4") },
      { ref: 'A7', text: 'Commission on later renewals' },
      { ref: 'B7', formula: blank('0') },
      { ref: 'A8', text: 'Second renewal units' },
      { ref: 'B8', formula: blank('B4*Assumptions!B18') },
      { ref: 'A9', text: 'Second renewal cash' },
      { ref: 'B9', formula: blank('B8*Assumptions!B7') },
      { ref: 'A10', text: 'Third renewal units' },
      { ref: 'B10', formula: blank('B8*Assumptions!B18') },
      { ref: 'A11', text: 'Third renewal cash' },
      { ref: 'B11', formula: blank('B10*Assumptions!B7') },
      {
        ref: 'A13',
        text: 'Each row is one quarterly renewal cohort. The charge month is the cohort start plus three months times the renewal index. Cash is counted entirely in the planning year of the charge date. A prepaid term that runs across 1 January is not split.',
      },
      { ref: 'A14', text: 'Renewal index' },
      { ref: 'C14', text: 'Charge month' },
      { ref: 'D14', text: 'Planning year of the charge' },
      { ref: 'E14', text: 'Units' },
      { ref: 'F14', text: 'Cash' },
      { ref: 'G14', text: 'Billing period across a calendar boundary' },
      ...quarterlyChargeRows(),
    ],
  };

  const costs: Sheet = {
    name: 'Operating costs',
    cells: [
      { ref: 'A1', text: 'Processing and reserve use net cash, the amount charged. With a zero discount that equals list cash.' },
      { ref: 'A3', text: 'Processing' },
      { ref: 'B3', formula: blank("'Offer economics'!B8*Assumptions!B9+'Offer economics'!B3*Assumptions!B10") },
      { ref: 'A4', text: 'Refund reserve' },
      { ref: 'B4', formula: blank("'Offer economics'!B8*Assumptions!B11") },
      { ref: 'A5', text: 'Paid-term delivery (includes the baseline benefit, not the trial)' },
      { ref: 'B5', formula: blank("'Offer economics'!B4*Assumptions!B12+'Offer economics'!B5*Assumptions!B13") },
      { ref: 'A6', text: 'Trial expense' },
      { ref: 'B6', formula: blank('Assumptions!B3*Assumptions!B14') },
      { ref: 'A7', text: 'Stage-one commission' },
      { ref: 'B7', formula: blank("'Affiliate economics'!B3") },
      { ref: 'A8', text: 'Organic labor' },
      { ref: 'B8', formula: blank('Assumptions!B20') },
      { ref: 'A9', text: 'Payout fee assumption' },
      { ref: 'B9', formula: blank('Assumptions!B22') },
      { ref: 'A10', text: 'Contribution' },
      { ref: 'B10', formula: blank("'Offer economics'!B8-B3-B4-B5-B6-B7-B8-B9") },
      { ref: 'A11', text: 'Overhead, excluded from contribution' },
      { ref: 'B11', formula: blank('Assumptions!B21') },
      { ref: 'A12', text: 'Paid ads, excluded from contribution' },
      { ref: 'B12', formula: blank('Assumptions!B27') },
      { ref: 'A13', text: 'Company operating margin' },
      { ref: 'B13', text: 'Not calculated. 40% is a company target, not contribution divided by cash.' },
    ],
  };

  const quarterly: Sheet = {
    name: 'Quarterly plan',
    cells: [
      { ref: 'A1', text: 'Quarter' },
      { ref: 'B1', text: 'Cash' },
      { ref: 'C1', text: 'Commission allowance' },
      { ref: 'A2', text: 'Q1 acquisition' },
      { ref: 'B2', formula: blank("'Offer economics'!B8") },
      { ref: 'C2', formula: blank("'Affiliate economics'!B3") },
      { ref: 'A3', text: 'Q2 first quarterly renewal' },
      { ref: 'B3', formula: blank("'Subscription renewals'!B5") },
      { ref: 'C3', formula: blank("'Subscription renewals'!B6") },
      { ref: 'A4', text: 'Q3 later quarterly renewal' },
      { ref: 'B4', formula: blank("'Subscription renewals'!B9") },
      { ref: 'C4', formula: blank('0') },
      { ref: 'A5', text: 'Q4 later quarterly renewal' },
      { ref: 'B5', formula: blank("'Subscription renewals'!B11") },
      { ref: 'C5', formula: blank('0') },
      { ref: 'A6', text: 'First four billing events (not the calendar-year total)' },
      { ref: 'B6', formula: blank('B2+B3+B4+B5') },
      { ref: 'C6', formula: blank('C2+C3+C4+C5') },
    ],
  };

  const annual: Sheet = {
    name: 'Annual plan',
    cells: [
      { ref: 'A1', text: 'Year 1 cash (acquisition plus quarterly renewals charged in year 1)' },
      {
        ref: 'B1',
        formula: blank(
          "'Offer economics'!B8+SUMIF('Subscription renewals'!D15:D21,1,'Subscription renewals'!F15:F21)",
        ),
      },
      { ref: 'A2', text: 'Year 1 commission allowance (acquisition, plus stage two when that renewal is charged in year 1)' },
      {
        ref: 'B2',
        formula: blank(
          "'Affiliate economics'!B3+IF('Subscription renewals'!D15=1,'Subscription renewals'!B6,0)",
        ),
      },
      { ref: 'A3', text: 'Year 2 annual renewal cash (no further annual commission)' },
      { ref: 'B3', formula: blank("'Offer economics'!B4*Assumptions!B19*Assumptions!B6") },
      { ref: 'A4', text: 'Year 2 quarterly renewal cash (every charge dated in year 2)' },
      {
        ref: 'B4',
        formula: blank("SUMIF('Subscription renewals'!D15:D21,2,'Subscription renewals'!F15:F21)"),
      },
      { ref: 'A5', text: 'Year 2 commission (stage two when the first renewal is charged in year 2)' },
      {
        ref: 'B5',
        formula: blank("IF('Subscription renewals'!D15=2,'Subscription renewals'!B6,0)"),
      },
      {
        ref: 'A7',
        text: 'Annual buyers do not pay again in year 1. A later annual renewal is not a second commission.',
      },
    ],
  };

  const actuals: Sheet = {
    name: 'Actuals',
    cells: [
      { ref: 'A1', text: 'Metric' },
      { ref: 'B1', text: 'Actual' },
      { ref: 'C1', text: 'Source' },
      { ref: 'A2', text: 'Collected cash' },
      { ref: 'B2', text: 'not measured' },
      { ref: 'C2', text: 'No amount ledger is connected. Do not paste plan formulas here.' },
      { ref: 'A3', text: 'Trial to paid' },
      { ref: 'B3', text: 'not measured' },
      { ref: 'C3', text: 'No trial object is joined to a charge.' },
      { ref: 'A4', text: 'Annual share' },
      { ref: 'B4', text: 'not measured' },
      { ref: 'C4', text: 'Nutrition OS prices are accepted strategy and are not live.' },
      { ref: 'A5', text: 'Renewal rate' },
      { ref: 'B5', text: 'not measured' },
      { ref: 'C5', text: 'Renewal facts are not stored.' },
      { ref: 'A6', text: 'Commission owed' },
      { ref: 'B6', text: 'not measured' },
      { ref: 'C6', text: 'Affiliate Payout ledger is the only source.' },
      { ref: 'A7', text: 'Operating margin' },
      { ref: 'B7', text: 'not measured' },
      { ref: 'C7', text: '40% is a target, not a result.' },
    ],
  };

  const performance: Sheet = {
    name: 'Performance',
    cells: [
      { ref: 'A1', text: 'Target' },
      { ref: 'B1', text: 'Target value' },
      { ref: 'C1', text: 'Actual' },
      { ref: 'A2', text: 'Paying customers' },
      { ref: 'B2', text: '100 to 300' },
      { ref: 'C2', text: 'not measured' },
      { ref: 'A3', text: 'Trial to paid' },
      { ref: 'B3', text: '30% to 40%' },
      { ref: 'C3', text: 'not measured' },
      { ref: 'A4', text: 'Annual share' },
      { ref: 'B4', text: 'At least 60%' },
      { ref: 'C4', text: 'not measured' },
      { ref: 'A5', text: 'First quarterly renewal' },
      { ref: 'B5', text: 'At least 60%' },
      { ref: 'C5', text: 'not measured' },
      { ref: 'A6', text: 'Refund rate' },
      { ref: 'B6', text: 'Below 5%' },
      { ref: 'C6', text: 'not measured' },
      { ref: 'A7', text: 'Company operating margin' },
      { ref: 'B7', text: '40%' },
      { ref: 'C7', text: 'not measured' },
      { ref: 'A9', text: 'Actuals are not formulas pointing at the plan. A target is not a forecast and not a result.' },
    ],
  };

  const home: Sheet = {
    name: 'Home',
    cells: [
      { ref: 'A1', text: 'Fine Diet commercial planning workbook' },
      { ref: 'A2', text: 'Open this file in Google Sheets. Edit the green inputs on Assumptions. Every other money cell is a formula.' },
      { ref: 'A3', text: 'This is a new workbook. Do not edit the historical Revenue Strategy sheet.' },
      { ref: 'A4', text: 'These figures are planning math. They are not an instruction to change Stripe and they are not actuals.' },
      { ref: 'A5', formula: 'IF(Assumptions!B2="BLOCKED","BLOCKED: invalid assumptions. Calculated sheets are blank.","Assumptions are valid. Figures are planning math, not actuals.")' },
      { ref: 'A6', text: 'Reporting zone: America/Chicago.' },
      { ref: 'A7', text: 'Accepted Nutrition OS prices: $79.99 annual prepaid and $29.99 quarterly prepaid. Quarterly renews every three months. Both include a 14-day trial. Standalone monthly is held.' },
      { ref: 'A8', text: 'The full 21-Day Baseline is a paid membership benefit. It is excluded from the free trial and included in the paid subscription.' },
      { ref: 'A9', text: 'Affiliate Payout owns qualification, the ledger, payout execution, and reconciliation. Amounts owed stay blank here.' },
      { ref: 'A10', text: 'Sheets: Assumptions, Offer economics, Affiliate economics, Subscription renewals, Operating costs, Quarterly plan, Annual plan, Actuals, Performance.' },
      { ref: 'A11', text: 'Commercial viability' },
      { ref: 'A12', text: 'First-transaction contribution' },
      {
        ref: 'B12',
        formula: 'IF(Assumptions!B2="BLOCKED","BLOCKED",IF(\'Operating costs\'!B10>0,"positive","not positive"))',
      },
      { ref: 'A13', text: 'Discount against the first charge' },
      { ref: 'B13', formula: 'IF(Assumptions!C8="OK","within the first charge","BLOCKED")' },
      { ref: 'A14', text: 'Acquisition allowance' },
      { ref: 'B14', formula: 'IF(AND(Assumptions!C29="OK",Assumptions!C30="OK"),"within the accepted ceiling","BLOCKED")' },
      { ref: 'A15', text: 'Viability' },
      {
        ref: 'B15',
        formula: 'IF(AND(B12="positive",B13="within the first charge",B14="within the accepted ceiling"),"viable","not viable")',
      },
    ],
  };

  return [home, assumptions, offer, affiliate, renewals, costs, quarterly, annual, actuals, performance];
}

function quarterlyChargeRows(): Cell[] {
  const rows: Cell[] = [];
  for (let index = 1; index <= 7; index += 1) {
    const row = 14 + index;
    rows.push(
      { ref: `A${row}`, number: index },
      { ref: `C${row}`, formula: blank(`Assumptions!$B$28+3*A${row}`) },
      { ref: `D${row}`, formula: blank(`IF(C${row}<12,1,IF(C${row}<24,2,3))`) },
      { ref: `E${row}`, formula: blank(`'Offer economics'!$B$5*POWER(Assumptions!$B$18,A${row})`) },
      { ref: `F${row}`, formula: blank(`E${row}*Assumptions!$B$7`) },
      {
        ref: `G${row}`,
        formula: blank(`IF(INT(C${row}/12)<>INT((C${row}+2)/12),"CROSSES","SAME YEAR")`),
      },
    );
  }
  return rows;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function columnIndex(cell: string): number {
  const letters = cell.match(/[A-Z]+/)?.[0] ?? 'A';
  let index = 0;
  for (let position = 0; position < letters.length; position += 1) {
    index = index * 26 + (letters.charCodeAt(position) - 64);
  }
  return index;
}

function renderValidation(validation: Validation): string {
  if (validation.kind === 'start-month') {
    return `<dataValidation type="whole" operator="between" allowBlank="false" showErrorMessage="1" errorTitle="Invalid start month" error="Enter a whole month from 0 through 11. 0 is the first month of the planning year." sqref="${validation.ref}"><formula1>0</formula1><formula2>11</formula2></dataValidation>`;
  }
  if (validation.kind === 'discount') {
    const formula = xmlEscape(
      'AND(ISNUMBER(B8),B8>=0,OR(B3*B4*B5<=0,ROUND(B8*100,0)<=ROUND(B6*100,0)),OR(B3*B4*(1-B5)<=0,ROUND(B8*100,0)<=ROUND(B7*100,0)),ROUND((B8+B15)*100,0)<=ROUND(B26*100,0),ROUND((B8+B16+B17)*100,0)<=ROUND(B26*100,0))',
    );
    return `<dataValidation type="custom" allowBlank="false" showErrorMessage="1" errorTitle="Invalid discount" error="The discount must be zero or more, must not exceed a cohort's first charge, and must fit the acquisition allowance ceiling." sqref="${validation.ref}"><formula1>${formula}</formula1></dataValidation>`;
  }
  return `<dataValidation type="decimal" operator="between" allowBlank="false" showErrorMessage="1" errorTitle="Invalid percentage" error="Enter a value from 0 to 1. Values outside that range block every calculated sheet." sqref="${validation.ref}"><formula1>0</formula1><formula2>1</formula2></dataValidation>`;
}

function sheetXml(sheet: Sheet): string {
  const rows = new Map<number, Cell[]>();
  for (const cell of sheet.cells) {
    const rowNumber = Number(cell.ref.replace(/[A-Z]/g, ''));
    const list = rows.get(rowNumber) ?? [];
    list.push(cell);
    rows.set(rowNumber, list);
  }
  const rowXml = Array.from(rows.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([rowNumber, cells]) => {
      const ordered = [...cells].sort((a, b) => columnIndex(a.ref) - columnIndex(b.ref));
      const cellXml = ordered.map(renderCell).join('');
      return `<row r="${rowNumber}">${cellXml}</row>`;
    })
    .join('');
  const validationXml = sheet.validations
    ? `<dataValidations count="${sheet.validations.length}">${sheet.validations.map(renderValidation).join('')}</dataValidations>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXml}</sheetData>
  ${validationXml}
</worksheet>`;
}

function renderCell(cell: Cell): string {
  if (cell.formula) {
    return `<c r="${cell.ref}"><f>${xmlEscape(cell.formula)}</f></c>`;
  }
  if (cell.bool != null) {
    return `<c r="${cell.ref}" t="b"><v>${cell.bool ? 1 : 0}</v></c>`;
  }
  if (cell.number != null) {
    return `<c r="${cell.ref}"><v>${cell.number}</v></c>`;
  }
  return `<c r="${cell.ref}" t="inlineStr"><is><t>${xmlEscape(cell.text ?? '')}</t></is></c>`;
}

export function buildPlanningWorkbook(): Buffer {
  const sheets = planningWorkbookSheets();
  const files = [
    {
      name: '[Content_Types].xml',
      data: Buffer.from(contentTypes(sheets.length), 'utf8'),
    },
    {
      name: '_rels/.rels',
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
        'utf8',
      ),
    },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml(sheets), 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels(sheets.length), 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml(), 'utf8') },
    ...sheets.map((sheet, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: Buffer.from(sheetXml(sheet), 'utf8'),
    })),
  ];
  return zipStore(files);
}

function contentTypes(count: number): string {
  const overrides = [
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`,
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`,
    ...Array.from({ length: count }, (_, index) =>
      `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    ),
  ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${overrides.join('\n  ')}
</Types>`;
}

function workbookXml(sheets: Sheet[]): string {
  const items = sheets
    .map(
      (sheet, index) =>
        `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${items}</sheets>
  <calcPr calcMode="auto" fullCalcOnLoad="1"/>
</workbook>`;
}

function workbookRels(count: number): string {
  const items = [
    ...Array.from(
      { length: count },
      (_, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    ),
    `<Relationship Id="rId${count + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${items.join('\n  ')}
</Relationships>`;
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`;
}
