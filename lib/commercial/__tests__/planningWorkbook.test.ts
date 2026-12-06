import { describe, expect, test } from '@jest/globals';

import { buildPlanningWorkbook, planningWorkbookSheets } from '@/lib/commercial/workbook/buildWorkbook';
import { unzipStore } from '@/lib/commercial/workbook/zipStore';

describe('commercial planning workbook', () => {
  test('calculated money cells are formulas gated by invalid assumptions', () => {
    const sheets = planningWorkbookSheets();
    const assumptions = sheets.find((sheet) => sheet.name === 'Assumptions');
    const costs = sheets.find((sheet) => sheet.name === 'Operating costs');
    const actuals = sheets.find((sheet) => sheet.name === 'Actuals');
    const affiliate = sheets.find((sheet) => sheet.name === 'Affiliate economics');
    expect(assumptions?.cells.find((cell) => cell.ref === 'B2')?.formula).toContain('BLOCKED');
    expect(assumptions?.cells.find((cell) => cell.ref === 'C24')?.formula).toBe('IF(B24=FALSE,"OK","BLOCKED")');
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
  });
});
