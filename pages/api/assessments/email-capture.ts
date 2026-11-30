/**
 * API Route: Email Capture for Assessment
 * 
 * POST /api/assessments/email-capture
 * 
 * Responsibilities:
 * - Update assessment_submission with email
 * - Merge metadata (don't null it)
 * - Enqueue webhook_outbox for n8n email capture
 * - Leave the durable outbox row pending for the bounded server-owned dispatcher
 * 
 * Input: { sessionId, assessmentType, assessmentVersion, email, primaryAvatar?, submissionId? }
 * 
 * Route: pages/api/assessments/email-capture.ts (Pages Router)
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { checkPublicAcquisitionRateLimit, isTrustedAcquisitionIngress, verifyTurnstileToken } from '@/lib/security/publicAcquisition';
import { ASSESSMENT_RESULTS_TARGET, buildAssessmentResultsNotification } from '@/lib/serverOwnedEmail';

export const config = { api: { bodyParser: { sizeLimit: '32kb' } } };

interface EmailCapturePayload {
  sessionId: string;
  assessmentType: string;
  assessmentVersion: number;
  email: string;
  levelId?: string;
  resultsVersion?: string;
  submissionId?: string;
  emailType?: string; // Optional: 'method_link' or other types for n8n routing
  turnstileToken?: string;
}

interface EmailCaptureResponse {
  success: boolean;
  error?: string;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<EmailCaptureResponse>
) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const payload = req.body as EmailCapturePayload;

    const headerBag = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headerBag.set(name, value);
      else if (Array.isArray(value)) headerBag.set(name, value.join(', '));
    }
    const ingress = isTrustedAcquisitionIngress(headerBag);
    if (!ingress.ok) {
      return res.status(ingress.reason === 'not_configured' ? 503 : 403).json({
        success: false,
        error: 'Secure email delivery is temporarily unavailable.',
      });
    }

    // Validate required fields
    if (
      typeof payload.sessionId !== 'string' || payload.sessionId.length > 200 ||
      typeof payload.assessmentType !== 'string' || payload.assessmentType.length > 120 ||
      !Number.isInteger(payload.assessmentVersion) || payload.assessmentVersion < 1 ||
      typeof payload.email !== 'string' || payload.email.length > 320
    ) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: sessionId, assessmentType, assessmentVersion, email',
      });
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(payload.email.trim())) {
      return res.status(400).json({
        success: false,
        error: 'Invalid email format',
      });
    }

    const limit = checkPublicAcquisitionRateLimit({ headers: headerBag }, payload.email, Date.now(), true);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      return res.status(429).json({ success: false, error: 'Too many requests. Please try again shortly.' });
    }

    const challenge = await verifyTurnstileToken(payload.turnstileToken, 'assessment_email_capture');
    if (!challenge.ok) {
      const status = challenge.reason === 'not_configured' || challenge.reason === 'unavailable' ? 503 : 400;
      return res.status(status).json({
        success: false,
        error: status === 503 ? 'Secure email delivery is temporarily unavailable.' : 'Please complete the security check.',
      });
    }

    const normalizedEmail = payload.email.trim().toLowerCase();
    const assessmentVersion = payload.assessmentVersion || 1;

    let submissionId: string;

    // If submissionId is provided, use it; otherwise find latest submission
    if (payload.submissionId) {
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(payload.submissionId)) {
        return res.status(400).json({ success: false, error: 'Invalid submission.' });
      }
      submissionId = payload.submissionId;
    } else {
      // Find latest assessment_submissions row for session_id + type + version
      const { data: submissions, error: findError } = await supabaseAdmin
        .from('assessment_submissions')
        .select('id')
        .eq('session_id', payload.sessionId)
        .eq('assessment_type', payload.assessmentType)
        .eq('assessment_version', assessmentVersion)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (findError) {
        console.error('Error finding assessment submission:', findError);
        return res.status(500).json({
          success: false,
          error: `Database error: ${findError.message}`,
        });
      }

      if (!submissions) {
        return res.status(404).json({
          success: false,
          error: 'Assessment submission not found',
        });
      }

      submissionId = submissions.id;
    }

    // One transaction binds the recipient and creates the queue row. A conflicting
    // concurrent request cannot overwrite the first recipient or its receipt.
    const message = buildAssessmentResultsNotification({ submissionId, email: normalizedEmail });
    const { data: enqueued, error: enqueueError } = await supabaseAdmin.rpc('enqueue_server_owned_assessment_results', {
      p_submission_id: submissionId,
      p_session_id: payload.sessionId,
      p_assessment_type: payload.assessmentType,
      p_assessment_version: assessmentVersion,
      p_email: normalizedEmail,
      p_payload: message.payload,
    });
    if (enqueueError) {
      return res.status(503).json({ success: false, error: 'Secure email delivery is temporarily unavailable.' });
    }
    if (enqueued === 'not_found') {
      return res.status(404).json({ success: false, error: 'Assessment submission not found.' });
    }
    if (enqueued === 'conflict') {
      return res.status(409).json({ success: false, error: 'A different recipient is already bound to this submission.' });
    }
    if (enqueued !== 'queued' && enqueued !== 'duplicate') {
      return res.status(503).json({ success: false, error: 'Secure email delivery is temporarily unavailable.' });
    }

    // Return success once the durable transport request is queued.
    return res.status(200).json({
      success: true,
    });
  } catch (error) {
    console.error('Email capture error:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    });
  }
}

