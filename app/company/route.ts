import { companyDocument } from '@/lib/marketing/companyMeasurementDocument';
import { canRenderGoogle, COMPANY_PATH } from '@/lib/marketing/externalConsent';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return companyDocument(canRenderGoogle(request, COMPANY_PATH));
}
