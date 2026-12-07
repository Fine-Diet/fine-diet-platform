import { describe, expect, test } from '@jest/globals';

import { evaluateWorkbook, SheetError } from '@/lib/commercial/__tests__/sheetEvaluator';
import { buildPlanningWorkbook, planningWorkbookSheets } from '@/lib/commercial/workbook/buildWorkbook';
import { unzipStore } from '@/lib/commercial/workbook/zipStore';

function withAssumption(ref: string, value: number | string) {
  const sheets = structuredClone(planningWorkbookSheets());
  const assumptions = sheets.find((sheet) => sheet.name === 'Assumptions');
  const cell = assumptions?.cells.find((item) => item.ref === ref);
  if (!cell) throw new Error(`Missing ${ref}`);
  delete cell.number;
  delete cell.bool;
  delete cell.text;
  delete cell.formula;
  if (typeof value === 'number') cell.number = value;
  else cell.formula = value;
  return sheets;
}

describe('commercial planning workbook', () => {
  test('calculated money cells are formulas gated by invalid assumptions', () => {
    const sheets = planningWorkbookSheets();
    const assumptions = sheets.find((sheet) => sheet.name === 'Assumptions');
    const costs = sheets.find((sheet) => sheet.name === 'Operating costs');
    const actuals = sheets.find((sheet) => sheet.name === 'Actuals');
    const affiliate = sheets.find((sheet) => sheet.name === 'Affiliate economics');
    expect(assumptions?.cells.find((cell) => cell.ref === 'B2')?.formula).toContain('BLOCKED');
    expect(assumptions?.cells.find((cell) => cell.ref === 'C24')?.formula).toBe(
      'IFERROR(IF(B24=FALSE,"OK","BLOCKED"),"BLOCKED")',
    );
    expect(costs?.cells.find((cell) => cell.ref === 'B10')?.formula).toContain('Assumptions!B2="BLOCKED"');
    expect(actuals?.cells.find((cell) => cell.ref === 'B2')?.text).toBe('not measured');
    expect(actuals?.cells.some((cell) => cell.formula)).toBe(false);
    expect(affiliate?.cells.find((cell) => cell.ref === 'B11')?.text).toBe('');
    const serialized = JSON.stringify(sheets);
    expect(serialized).not.toContain('779.57');
    expect(serialized).not.toContain('2099.65');
  });

  test('the xlsx package contains the formula sheets', () => {
    const files = unzipStore(buildPlanningWorkbook());
    const workbook = files.get('xl/workbook.xml') ?? '';
    expect(workbook).toContain('Offer economics');
    expect(workbook).toContain('Subscription renewals');
    const costs = files.get('xl/worksheets/sheet6.xml') ?? '';
    expect(costs).toContain('Assumptions!B2');
    expect(costs).not.toContain('779.57');
    const annual = files.get('xl/worksheets/sheet8.xml') ?? '';
    expect(annual).toContain('SUMIF');
    expect(annual).not.toContain('B10*Assumptions!B18');
    const assumptions = files.get('xl/worksheets/sheet2.xml') ?? '';
    expect(assumptions).toContain('COUNTIF(C3:C30,&quot;OK&quot;)=28');
    expect(assumptions).toContain('IFERROR');
    expect(assumptions.includes('&lt;')).toBe(true);
    expect((assumptions.match(/<dataValidation /g) ?? []).length).toBe(8);
  });

  test('the workbook file is a spreadsheet package and its formulas match the accepted scenario', () => {
    const buffer = buildPlanningWorkbook();
    expect(buffer.subarray(0, 2).toString('utf8')).toBe('PK');
    const packaged = unzipStore(buffer);
    expect(packaged.get('[Content_Types].xml')).toContain('spreadsheetml.sheet.main+xml');
    expect(packaged.get('xl/workbook.xml')).toContain('Annual plan');
    expect(packaged.get('xl/worksheets/sheet8.xml')).toContain('SUMIF');

    const value = evaluateWorkbook(planningWorkbookSheets());
    expect(value('Assumptions', 'B2')).toBe('OK');
    expect(value('Assumptions', 'B6')).toBe(79.99);
    expect(value('Assumptions', 'B7')).toBe(29.99);
    expect(value('Offer economics', 'B6')).toBeCloseTo(2099.65, 2);
    expect(value('Affiliate economics', 'B3')).toBeCloseTo(336, 2);
    expect(value('Operating costs', 'B10')).toBeCloseTo(779.5731, 3);
    expect(value('Operating costs', 'B10')).toBeGreaterThan(0);
    expect(value('Home', 'B12')).toBe('positive');
    expect(value('Home', 'B13')).toBe('within the first charge');
    expect(value('Home', 'B14')).toBe('within the accepted ceiling');
    expect(value('Home', 'B15')).toBe('viable');
    expect(value('Annual plan', 'B4')).toBeCloseTo(118.404550656, 6);
    expect([18, 19, 20, 21].map((row) => value('Subscription renewals', `C${row}`))).toEqual([12, 15, 18, 21]);
    expect([18, 19, 20, 21].map((row) => value('Subscription renewals', `D${row}`))).toEqual([2, 2, 2, 2]);
    expect(value('Subscription renewals', 'G15')).toBe('SAME YEAR');

    const crossing = evaluateWorkbook(withAssumption('B28', 8));
    expect(crossing('Assumptions', 'B2')).toBe('OK');
    expect(crossing('Subscription renewals', 'C15')).toBe(11);
    expect(crossing('Subscription renewals', 'D15')).toBe(1);
    expect(crossing('Subscription renewals', 'G15')).toBe('CROSSES');
    expect(crossing('Annual plan', 'B4')).not.toBeCloseTo(118.404550656, 1);
    const crossingCash = crossing('Subscription renewals', 'F15');
    expect(typeof crossingCash).toBe('number');
    expect(crossing('Annual plan', 'B1')).toBeCloseTo(
      (crossing('Offer economics', 'B8') as number) + (crossingCash as number),
      6,
    );
    expect(crossing('Annual plan', 'B5')).toBe(0);

    const late = evaluateWorkbook(withAssumption('B28', 9));
    expect(late('Assumptions', 'B2')).toBe('OK');
    expect(late('Subscription renewals', 'D15')).toBe(2);
    expect(late('Annual plan', 'B2')).toBeCloseTo(336, 6);
    expect(late('Annual plan', 'B5')).toBeCloseTo(50.4, 6);

    const sheets = withAssumption('B8', 11.88);
    const stageTwoCell = sheets.find((sheet) => sheet.name === 'Assumptions')?.cells.find((cell) => cell.ref === 'B17');
    if (!stageTwoCell) throw new Error('Missing stage-two commission');
    stageTwoCell.number = 6.12;
    const onCeiling = evaluateWorkbook(sheets);
    expect(onCeiling('Assumptions', 'C30')).toBe('OK');
    expect(onCeiling('Assumptions', 'B2')).toBe('OK');
    expect(onCeiling('Offer economics', 'B6')).toBeCloseTo(2099.65, 2);
    expect(onCeiling('Offer economics', 'B8')).toBeCloseTo(2099.65 - 35 * 11.88, 2);

    const oversized = evaluateWorkbook(withAssumption('B8', 70));
    expect(oversized('Assumptions', 'C8')).toBe('BLOCKED');
    expect(oversized('Assumptions', 'B2')).toBe('BLOCKED');
    expect(oversized('Offer economics', 'B6')).toBe('');
    expect(oversized('Operating costs', 'B10')).toBe('');
    expect(oversized('Home', 'B12')).toBe('BLOCKED');
    expect(oversized('Home', 'B15')).toBe('not viable');

    const allowance = evaluateWorkbook(withAssumption('B8', 20));
    expect(allowance('Assumptions', 'C8')).toBe('OK');
    expect(allowance('Assumptions', 'C29')).toBe('BLOCKED');
    expect(allowance('Assumptions', 'C30')).toBe('BLOCKED');
    expect(allowance('Assumptions', 'B2')).toBe('BLOCKED');
    expect(allowance('Home', 'B14')).toBe('BLOCKED');
    expect(allowance('Home', 'B15')).toBe('not viable');
    expect(allowance('Annual plan', 'B4')).toBe('');

    const broken = evaluateWorkbook(withAssumption('B3', '1/0'));
    expect(broken('Assumptions', 'C3')).toBe('BLOCKED');
    expect(broken('Assumptions', 'C3')).not.toBeInstanceOf(SheetError);
    expect(broken('Assumptions', 'B2')).toBe('BLOCKED');
    expect(broken('Home', 'A5')).toContain('BLOCKED');
  });
});
