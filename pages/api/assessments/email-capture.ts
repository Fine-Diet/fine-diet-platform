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

    // Get existing submission to merge metadata
    const { data: existingSubmission, error: fetchError } = await supabaseAdmin
      .from('assessment_submissions')
      .select('metadata, session_id, assessment_type, assessment_version, user_id, email')
      .eq('id', submissionId)
      .single();

    if (fetchError) {
      console.error('Error fetching existing submission:', fetchError);
      return res.status(500).json({
        success: false,
        error: `Database error: ${fetchError.message}`,
      });
    }

    // Bind the requested address to the exact result session. A caller cannot
    // use an unrelated submission UUID with a different session/type/version.
    if (
      existingSubmission.session_id !== payload.sessionId ||
      existingSubmission.assessment_type !== payload.assessmentType ||
      existingSubmission.assessment_version !== assessmentVersion
    ) {
      return res.status(404).json({ success: false, error: 'Assessment submission not found.' });
    }

    const boundEmail = typeof existingSubmission.email === 'string'
      ? existingSubmission.email.trim().toLowerCase()
      : '';
    if (boundEmail && boundEmail !== normalizedEmail) {
      return res.status(409).json({
        success: false,
        error: 'A different recipient is already bound to this submission.',
      });
    }

    const { data: existingOutbox, error: existingOutboxError } = await supabaseAdmin
      .from('webhook_outbox')
      .select('status, payload, provider_message_id')
      .eq('submission_id', submissionId)
      .eq('target', ASSESSMENT_RESULTS_TARGET)
      .maybeSingle();
    if (existingOutboxError) {
      return res.status(503).json({ success: false, error: 'Secure email delivery is temporarily unavailable.' });
    }
    if (existingOutbox) {
      const queuedEmail = typeof existingOutbox.payload?.email === 'string'
        ? existingOutbox.payload.email.trim().toLowerCase()
        : '';
      if (queuedEmail !== normalizedEmail) {
        return res.status(409).json({
          success: false,
          error: 'A different recipient is already bound to this submission.',
        });
      }
      // Duplicate request: keep the original row, receipt, and created time.
      return res.status(200).json({ success: true });
    }

    // Merge metadata (don't null it)
    const existingMetadata = existingSubmission?.metadata || {};
    const mergedMetadata = { ...existingMetadata };

    // Update submission with email and merged metadata
    const { error: updateError } = await supabaseAdmin
      .from('assessment_submissions')
      .update({
        email: normalizedEmail,
        metadata: mergedMetadata,
      })
      .eq('id', submissionId)
      .eq('session_id', payload.sessionId)
      .eq('assessment_type', payload.assessmentType)
      .eq('assessment_version', assessmentVersion);

    if (updateError) {
      console.error('Error updating assessment submission:', updateError);
      return res.status(500).json({
        success: false,
        error: `Database error: ${updateError.message}`,
      });
    }

    // Persist only. The server-owned dispatcher sends this later. The public
    // request must not call Resend or the unpublished legacy workflow.
    const message = buildAssessmentResultsNotification({ submissionId, email: normalizedEmail });
    const now = new Date().toISOString();
    const { error: outboxError } = await supabaseAdmin
      .from('webhook_outbox')
      .insert({
        submission_id: submissionId,
        target: ASSESSMENT_RESULTS_TARGET,
        webhook_url: message.webhookUrl,
        payload: message.payload,
        status: 'pending',
        attempts: 0,
        last_attempt_at: now,
      });
    if (outboxError && outboxError.code !== '23505') {
      console.error('Error inserting assessment results outbox row:', outboxError);
      return res.status(503).json({ success: false, error: 'Secure email delivery is temporarily unavailable.' });
    }
    // A concurrent duplicate owns the original row. Do not reset its status or receipt.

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

