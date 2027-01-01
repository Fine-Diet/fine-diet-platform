-- Client editors may manage active media as before. Only the server can set
-- retention dates, claim a purge, or edit the path of a trashed asset.
CREATE POLICY media_active_insert_only ON public.media_assets AS RESTRICTIVE
FOR INSERT TO authenticated, anon
WITH CHECK (trashed_at IS NULL AND trashed_by IS NULL AND purge_started_at IS NULL AND purge_checked_at IS NULL AND purge_token IS NULL);
CREATE POLICY media_active_update_only ON public.media_assets AS RESTRICTIVE
FOR UPDATE TO authenticated, anon
USING (trashed_at IS NULL AND purge_started_at IS NULL)
WITH CHECK (trashed_at IS NULL AND trashed_by IS NULL AND purge_started_at IS NULL AND purge_checked_at IS NULL AND purge_token IS NULL);
