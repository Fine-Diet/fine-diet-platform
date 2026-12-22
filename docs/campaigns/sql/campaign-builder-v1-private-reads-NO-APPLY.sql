-- NO-APPLY. Review separately for isolated staging. Requires site_content RLS.
-- The ordinary published-row policy would expose the raw module payload even
-- with the public route disabled. Only the server should read campaign data.
-- Do not couple this policy's lifetime to the temporary RPCs.
CREATE POLICY campaign_builder_server_reads ON public.site_content
  AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (
    key NOT LIKE 'campaign:landing:%'
    AND key NOT LIKE 'composition:campaign:%'
    AND key NOT LIKE 'campaign:emails:%'
  );

-- Rollback only with publication disabled, both RPCs removed, and zero
-- published rows in these three namespaces. Never remove on routine RPC rollback.
-- DROP POLICY campaign_builder_server_reads ON public.site_content;
