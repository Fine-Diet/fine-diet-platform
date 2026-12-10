import { googleFrameDocument } from '@/lib/marketing/companyMeasurementDocument';
import { canRenderGoogle, GA_FRAME_PATH } from '@/lib/marketing/externalConsent';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return googleFrameDocument(canRenderGoogle(request, GA_FRAME_PATH));
}
