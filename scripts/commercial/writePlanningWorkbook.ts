import fs from 'fs';
import path from 'path';

import { buildPlanningWorkbook, WORKBOOK_FILE_NAME } from '@/lib/commercial/workbook/buildWorkbook';

const target = path.join(process.cwd(), 'docs', 'commercial', WORKBOOK_FILE_NAME);
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, buildPlanningWorkbook());
process.stdout.write(`${target}\n`);
