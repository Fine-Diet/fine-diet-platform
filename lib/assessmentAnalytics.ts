/**
 * Analytics Event Tracking for Assessments
 * 
 * Emits client-side events for tracking assessment behavior
 * Batches events and sends to API endpoint (best-effort, non-blocking)
 */

import type { AssessmentEvent, AssessmentType, AvatarId } from './assessmentTypes';

// ============================================================================
// Event Types
// ============================================================================

export type AssessmentEventType =
  | 'assessment_started'
  | 'assessment_completed'
  | 'assessment_abandoned'
  | 'results_viewed'
  | 'results_scrolled'
  | 'method_vsl_clicked'
  | 'email_captured';

// ============================================================================
// Event Queue
// ============================================================================

interface QueuedEvent {
  assessmentType: AssessmentType;
  assessmentVersion: number;
  sessionId: string;
  eventType: AssessmentEventType;
  primaryAvatar?: AvatarId;
  metadata?: Record<string, unknown>;
}

const eventQueue: QueuedEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const FLUSH_INTERVAL = 2000; // Flush every 2 seconds
const MAX_BATCH_SIZE = 10; // Max events per batch

/**
 * Flush queued events to API (best-effort, non-blocking)
 */
function flushEvents(): void {
  if (eventQueue.length === 0) return;

  const eventsToSend = eventQueue.splice(0, MAX_BATCH_SIZE);

  // Send to API (best-effort, don't await)
  fetch('/api/assessments/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ events: eventsToSend }),
  }).then((response) => {
    if (!response.ok) {
      throw new Error(`Assessment events were not stored (${response.status}).`);
    }
  }).catch((error) => {
    console.error('Error sending events (non-blocking):', error);
    // Re-queue events on failure (up to a limit)
    if (eventQueue.length < 50) {
      eventQueue.unshift(...eventsToSend);
    }
  });
}

/**
 * Schedule event flush
 */
function scheduleFlush(): void {
  if (flushTimer) return;

  flushTimer = setTimeout(() => {
    flushEvents();
    flushTimer = null;

    // Schedule next flush if queue is not empty
    if (eventQueue.length > 0) {
      scheduleFlush();
    }
  }, FLUSH_INTERVAL);
}

// ============================================================================
// Event Emission
// ============================================================================

/**
 * Emit an assessment event
 * Queues event for batch sending (best-effort, non-blocking)
 *
 * Preview events are tagged with `is_preview: true` in their metadata so
 * analytics consumers can filter them out of production metrics.
 */
export function emitAssessmentEvent(
  eventType: AssessmentEventType,
  assessmentType: AssessmentType,
  assessmentVersion: number,
  sessionId: string,
  primaryAvatar?: AvatarId,
  metadata?: Record<string, unknown>,
  isPreview?: boolean
): void {
  const mergedMetadata: Record<string, unknown> = {
    ...(metadata || {}),
    ...(isPreview ? { is_preview: true } : {}),
  };

  const event: AssessmentEvent = {
    event: eventType,
    assessmentType,
    assessmentVersion,
    sessionId,
    primaryAvatar,
    timestamp: Date.now(),
    metadata: mergedMetadata,
  };

  // Log to console in development
  if (process.env.NODE_ENV === 'development') {
    console.log('[Assessment Event]', event);
  }

  // Queue event for batch sending
  eventQueue.push({
    assessmentType,
    assessmentVersion,
    sessionId,
    eventType,
    primaryAvatar,
    metadata: mergedMetadata,
  });

  // Schedule flush if not already scheduled
  scheduleFlush();

  // Flush immediately if queue is full
  if (eventQueue.length >= MAX_BATCH_SIZE) {
    flushEvents();
  }
}

// ============================================================================
// Convenience Functions
// ============================================================================

export function trackAssessmentStarted(
  assessmentType: AssessmentType,
  assessmentVersion: number,
  sessionId: string,
  isPreview?: boolean
): void {
  emitAssessmentEvent('assessment_started', assessmentType, assessmentVersion, sessionId, undefined, undefined, isPreview);
}

export function trackAssessmentCompleted(
  assessmentType: AssessmentType,
  assessmentVersion: number,
  sessionId: string,
  primaryAvatar: AvatarId,
  isPreview?: boolean
): void {
  emitAssessmentEvent('assessment_completed', assessmentType, assessmentVersion, sessionId, primaryAvatar, undefined, isPreview);
}

export function trackAssessmentAbandoned(
  assessmentType: AssessmentType,
  assessmentVersion: number,
  sessionId: string,
  lastQuestionIndex: number,
  isPreview?: boolean
): void {
  emitAssessmentEvent(
    'assessment_abandoned',
    assessmentType,
    assessmentVersion,
    sessionId,
    undefined,
    { lastQuestionIndex },
    isPreview
  );
}

export function trackResultsViewed(
  assessmentType: AssessmentType,
  assessmentVersion: number,
  sessionId: string,
  primaryAvatar: AvatarId
): void {
  emitAssessmentEvent('results_viewed', assessmentType, assessmentVersion, sessionId, primaryAvatar);
}

export function trackResultsScrolled(
  assessmentType: AssessmentType,
  assessmentVersion: number,
  sessionId: string,
  primaryAvatar: AvatarId
): void {
  emitAssessmentEvent('results_scrolled', assessmentType, assessmentVersion, sessionId, primaryAvatar);
}

export function trackMethodVslClicked(
  assessmentType: AssessmentType,
  assessmentVersion: number,
  sessionId: string,
  primaryAvatar: AvatarId,
  vslUrl?: string
): void {
  emitAssessmentEvent(
    'method_vsl_clicked',
    assessmentType,
    assessmentVersion,
    sessionId,
    primaryAvatar,
    { vslUrl }
  );
}

export function trackEmailCaptured(
  assessmentType: AssessmentType,
  assessmentVersion: number,
  sessionId: string,
  primaryAvatar: AvatarId,
  email: string
): void {
  // Extract email domain
  const emailDomain = email.includes('@') ? email.split('@')[1] : null;

  emitAssessmentEvent(
    'email_captured',
    assessmentType,
    assessmentVersion,
    sessionId,
    primaryAvatar,
    {
      email_domain: emailDomain,
      avatar: primaryAvatar,
      placement: 'results_footer',
    }
  );
}

