# EduSource Corner — login and administrator update

This is a source update of the supplied project, not a new website. No database migration or new dependency is required. Existing EJS views, chat, listing, boost and admin-detail functionality are retained. Account suspension, reporting, audit logs and other future features are not included in this release.

## Changes
- Login now rejects empty, missing, invalid and incorrect password hashes. It never creates a password during login. Existing valid scrypt hashes remain compatible. Accounts with missing or malformed hashes need an identity-verified password recovery process; do not restore the old login fallback.
- The desktop navigation and mobile-accessible Me page show Admin only for the authenticated, non-simulated accounts listed in ADMIN_USER_IDS. All existing /admin GET and POST routes are guarded by the same rule.
- Admin write forms have a session-bound CSRF token. The server rejects missing or incorrect tokens.
- Signed cookies have a 12-hour expiration, random nonce, and Secure on Render/production; old-format cookies are rejected. All users need to log in again after the update. Logout clears the browser cookie, but the stateless session is not a server-side revocation system.
- The hardcoded DB password fallback was removed. Rotate any previously exposed credentials; removing a value from the current source does not remove it from Git history. Keep environment secrets out of Git.
- Added security tests, .gitignore and a secret-free .env.example.

## Local testing
1. Back up the existing project. Extract the update and copy the source files into your original working folder, or copy your existing private .env into the new folder. Do not share or commit it.
2. Confirm DB_HOST, DB_NAME, DB_USER, DB_PASSWORD and DB_SSL. Keep the existing strong SESSION_SECRET (or generate a new one). Set ADMIN_USER_IDS to the authorized account ID from the local database. Local and cloud IDs may differ.
3. With Node.js installed, run `npm ci`, `npm test`, then `npm start`.
4. Log in with the admin account. Check the header Admin link, Me page, /admin, /admin/students and an existing /admin/listings/:id page. Verify that an ordinary user receives 403 and that anonymous visitors redirect to login. Test with a normal user in an incognito window.
5. Verify ad creation/toggle and listing moderation using disposable test data only, and check that ordinary users cannot submit admin POST requests. Check existing messaging, listing publishing, and sign-up. If a form shows Invalid security token, reload after logging in.

## GitHub and Render
Copy the updated files into your existing cloned repository, preserving .git, .env and any uploads. Review `git status` and `git diff`. Stage only the files named below (not .env or node_modules), commit and push normally. Never force push. On Render, retain the existing database environment variables and strong SESSION_SECRET; verify ADMIN_USER_IDS uses the cloud account ID. Deploy the new commit. Log in again and repeat the admin/ordinary/anonymous tests against the live site.

Files to stage:
```
git add server.js config/db.js routes/marketplace.js lib/security.js views/admin.ejs views/me.ejs views/partials/layout-top.ejs views/partials/Admin package.json tests .gitignore .env.example SECURITY-UPDATE.md
```

## Verification and limitations
The included Node.js tests cover password verification, the actual login handler using stubbed dependencies, allowlist logic, signed session tampering and expiration, malformed cookies, CSRF checks, and admin route registration order. Syntax checks were run on the updated JavaScript. Dependencies could not be installed in the isolated environment; no browser, real MySQL/TiDB or Render integration tests were run. The tests do not constitute a complete security audit; further work should review login throttling, password reset, uploads, CSRF on other routes, and stateless session revocation. No live deployment or database changes were made.
