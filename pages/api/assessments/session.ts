/**
 * API Route: Update Assessment Session
 * 
 * POST /api/assessments/session
 * 
 * Responsibilities:
 * - Upsert session record (started/progress/abandoned/completed)
 * - Non-blocking, best-effort
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { assessmentSessionRow } from '@/lib/commercial/sourceEventWrite';

export async function upsertAssessmentSession(input: {
  assessmentType: string;
  assessmentVersion: number;
  sessionId: string;
  status: 'started' | 'abandoned' | 'completed';
  lastQuestionIndex: number;
  updatedAt?: string;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const row = assessmentSessionRow(input, input.updatedAt ?? new Date().toISOString());
  const primary = await supabaseAdmin.from('assessment_sessions').upsert(row, {
    onConflict: 'session_id,assessment_type,assessment_version',
  });
  if (!primary.error) return { ok: true };
  // Production uniqueness is the triple. This staging table is unique on session_id only.
  if (!/no unique or exclusion constraint/i.test(primary.error.message)) {
    return { ok: false, message: primary.error.message };
  }
  const staged = await supabaseAdmin.from('assessment_sessions').upsert(row, { onConflict: 'session_id' });
  if (staged.error) return { ok: false, message: staged.error.message };
  return { ok: true };
}

interface SessionPayload {
  assessmentType: string;
  assessmentVersion?: number;
  assessment_version?: number; // Accept both camelCase and snake_case
  sessionId: string;
  status: 'started' | 'abandoned' | 'completed';
  lastQuestionIndex?: number;
}

interface SessionResponse {
  success: boolean;
  assessment_version?: number; // Return version in response for verification
  error?: string;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<SessionResponse>
) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const payload = req.body as SessionPayload;

    // Validate required fields
    if (!payload.assessmentType || !payload.sessionId || !payload.status) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: assessmentType, sessionId, status',
      });
    }

    // Validate status
    const validStatuses = ['started', 'abandoned', 'completed'];
    if (!validStatuses.includes(payload.status)) {
      return res.status(400).json({
        success: false,
        error: `Invalid status. Must be one of: ${validStatuses.join(', ')}`,
      });
    }

    // Normalize version (accept both camelCase and snake_case field names)
    const version = Number(payload.assessment_version ?? payload.assessmentVersion ?? 1);

    const upserted = await upsertAssessmentSession({
      assessmentType: payload.assessmentType,
      assessmentVersion: version,
      sessionId: payload.sessionId,
      status: payload.status,
      lastQuestionIndex: payload.lastQuestionIndex ?? 0,
    });
    if (!upserted.ok) {
      const upsertError = { message: upserted.message };
      console.error('Error upserting assessment_session:', upsertError);
      return res.status(500).json({
        success: false,
        error: `Database error: ${upsertError.message}`,
      });
    }

    // Return version in response for verification
    return res.status(200).json({ success: true, assessment_version: version });
  } catch (error) {
    console.error('Session update error:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    });
  }
}

