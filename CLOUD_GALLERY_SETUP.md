# Enable DropMesh cloud gallery

This feature is deliberately disabled until a dedicated Supabase project is connected. Do not use a paid plan.

1. Create a free organization and free project. Use a dedicated project rather than one with existing customer data.
2. Run the SQL migration `supabase/migrations/20261203_cloud_gallery.sql` in the SQL editor. Review any other storage policies: permissive policies can combine, so do not add public access.
3. Disable public user sign-ups and email/password recovery for these synthetic aliases where supported. The server creates confirmed synthetic email accounts using the admin API; no real mail is sent. Ensure the email/password provider is enabled and test whether the provider accepts the synthetic .invalid alias in the target project.
4. Configure Vercel production environment variables: VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (public legacy anon JWT); SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (server-only legacy service role JWT). Never put service role in VITE_ variables or commit it to GitHub. Redeploy.
5. Test creating a gallery with username 1234 and generated code, opening in a second browser, uploading non-sensitive test images, viewing/downloading and deleting. Test cross-user isolation with a different account before real use.

Security model: generated 128-bit random code, domain-separated auth password and AES-GCM encryption key, encrypted object names and media; Supabase Auth issues user-scoped token. No persistent client session or recovery. Access tokens expire; leaving clears UI/key and attempts local sign-out. Existing downloaded copies cannot be revoked. Free plan storage is shared. 25 MiB per file bucket cap; client UI limits each gallery to 100 MiB and 200 entries, not a server-enforced per-user quota. Registration cap 50 reservations (including failed creates); public registration can be abused/blocked and should be restricted before public rollout. No admin cleanup automation or rate-limited registration beyond this cap. SQL/RLS and provider operations are untested until a project is connected. Do not transfer sensitive files. Existing local vault stays available.

Production project provisioned in Mumbai. Registration uses Supabase Edge Function `gallery-create`, not Vercel API; only the public URL and legacy anon key are needed in Vercel. Service-role key remains inside Supabase. Validate end-to-end before use.

Registration function v2 retains gateway JWT verification and exact allowed web origins. It no longer compares a potentially rewritten gateway API-key header with the runtime legacy key. Public keys are not secret credentials. Registration and cross-device media operations still require browser validation.
