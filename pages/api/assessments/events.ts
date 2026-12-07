/**
 * API Route: Batch Insert Assessment Events
 * 
 * POST /api/assessments/events
 * 
 * Responsibilities:
 * - Batch insert analytics events
 * - Best-effort (failures don't block UX)
 * - Non-blocking
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import {
  assessmentEventFailure,
  insertAssessmentEventsAcceptingEitherShape,
} from '@/lib/commercial/assessmentEvents';

interface EventPayload {
  assessmentType: string;
  assessmentVersion: number;
  sessionId: string;
  eventType: string;
  primaryAvatar?: string;
  metadata?: Record<string, unknown>;
}

interface EventsPayload {
  events: EventPayload[];
}

interface EventsResponse {
  success: boolean;
  inserted?: number;
  counted?: boolean;
  error?: string;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<EventsResponse>
) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const payload = req.body as EventsPayload;

    // Validate required fields
    if (!payload.events || !Array.isArray(payload.events) || payload.events.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'events must be a non-empty array',
      });
    }

    // Validate each event
    for (const event of payload.events) {
      if (!event.assessmentType || !event.sessionId || !event.eventType) {
        return res.status(400).json({
          success: false,
          error: 'Each event must have: assessmentType, sessionId, eventType',
        });
      }
    }

    // Accept event_type/metadata or event_name/properties. No schema query.
    const written = await insertAssessmentEventsAcceptingEitherShape(async (rows) => {
      const { data, error } = await supabaseAdmin.from('assessment_events').insert(rows).select('id');
      if (error) return { error: { message: error.message } };
      return { count: data?.length ?? rows.length };
    }, payload.events);

    if (!written.ok) {
      console.error('Error inserting assessment_events:', written.message);
      return res.status(500).json(assessmentEventFailure(written.message));
    }

    return res.status(200).json({
      success: true,
      inserted: written.inserted,
      counted: true,
    });
  } catch (error) {
    console.error('Events insert error:', error);
    return res.status(500).json(
      assessmentEventFailure(error instanceof Error ? error.message : 'Unknown error occurred'),
    );
  }
}

