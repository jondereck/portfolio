# Dev log

Session changelog for this repo. **Newest entries first.** Format: date · what · why/impact · key paths.

Only log work that actually landed (commit or verified local change). Do not invent history.

---

## 2026-12-24

- **Velora mobile gallery API** — Added gallery-only Android session routes so the Velora app can reuse Neon Google/OTP, profile permissions, albums, and proxied media without putting database credentials in the APK. Session tables are in a local migration and are not applied to production from this change. `app/api/mobile/*`, `lib/mobile/*`, `app/mobile/*`, `prisma/schema.prisma`, `lib/auth/redirects.js`.

## 2026-11-02

- **Admin media preview modal load** — Opening a photo in `GalleryMediaViewer` no longer uses grid lazy/thumbnail URLs (`loading="lazy"`, Drive `w400` first). `MediaPreview` `detail` mode loads full admin/proxy URL eagerly with skeleton + spinner overlay. `MediaPreview.jsx`, `GalleryMediaViewer.jsx`.
- **Admin media grid thumb loading UX** — `MediaPreview` grid tiles now pulse while Neon/Drive URLs load and show a broken-image fallback after failed load (instead of a blank gray square that looked like “hindi nagloload”). Drive thumb → proxy fallback unchanged. `app/admin/gallery/components/MediaPreview.jsx`.

## 2026-10-31

- **Gallery upload/import “success but not visible”** — After file upload or Drive import, jump Media tab to page 1 / All / clear search (new items sort to the front so later pages hide them). Clear IndexedDB album photo cache before reload. Finish Drive `listFolderMedia` → `{ media, skipped }` wiring (was half-done: selected-ids returned an object while galleryService still iterated it as an array; missing `describeUnreadableDriveFile`). `googleDriveAdapter.ts`, `galleryService.ts`, `useGalleryAdminController.js`, `GalleryMediaPanel.jsx`.

## 2026-10-27

- **Admin login redirect loop fix (Email OTP + Google Auth)** — Two root causes fixed: (1) `response.cookies.set()` in `issueAdminAccessCookie`/`setAdminAccessGrantCookie` wiped existing Neon Auth `Set-Cookie` headers (session + PKCE state cookies lost) → fixed with `preserveAndSetCookie` helper + moved admin cookie minting before Neon header copying in `verify-code`, `google`, and `sign-in`. (2) Google OAuth `callbackURL` lands at `/establish` with a `?neon_auth_session_verifier` param that Neon Auth middleware normally exchanges for a real session token — but this project has no `middleware.ts`, so the callback now sends that verifier through `/get-session`, returns its session cookies to the browser, then makes a clean follow-up `/establish` request before syncing the local account and minting the admin cookie. `lib/server/admin-session.ts`, `app/api/neon/session/verify-code/route.ts`, `app/api/neon/session/google/route.ts`, `app/api/neon/session/sign-in/route.ts`, `app/api/neon/session/establish/route.ts`, `app/admin/login/page.jsx`.

## 2026-10-20

- **Admin login Google spinner** — Google sign-in set `redirecting` and cleared mode, so the Send Code button flashed “Sending code…”. Keep `submittingMode === 'google'` through redirect; primary loader only for send/verify code. `app/admin/login/page.jsx`.
- **Slideshow cross-device sync** — Viewer-session PUT rejected `delayMs: 0` (timer off), so progress stayed in localStorage only; Continue preferred stale per-device cache. Allow `delayMs: 0`, pick newer of server vs local (`pickNewerViewerSession`), re-fetch on Continue / tab focus, and push local-up when local wins. `lib/gallery/viewer-session.ts`, `app/gallery/[slug]/page.jsx`.
- **Unclothy live media refresh** — Album photo reload lived only in `GalleryUnclothySection`, which unmounts when Generate closes after enqueue, so new outputs needed a full page refresh. Move completion refresh into `useGalleryAdminController`; `openTask` awaits `loadPhotos` before opening detail. `useGalleryAdminController.js`, `GalleryMediaPanel.jsx`, `GalleryUnclothySection.jsx`.

## 2026-10-14

- **Admin CRUD busy spinner rule** — AGENTS.md requires spinner beside create/update/delete/save/refresh controls; shared `AdminBusyButton` wired on FormDialog, cert/project Save order, account, role access, site content. `AGENTS.md`, `AdminBusyButton.jsx`, `FormDialog.jsx`.
- **Certificate create “highlighted fields” false alarm** — FormErrorSummary only says “fix highlighted fields” when real `fieldErrors` exist; otherwise shows the server error. Prisma client regenerated (`isFeatured` was missing → silent 500 on create). `FormErrorSummary.jsx`, `api-responses.ts`.
- **Neon storage env for local uploads** — Pulled Neon Object Storage endpoint/bucket (`public-assets`) and wired `AWS_*` + `MEDIA_STORAGE_PROVIDER=neon` into `.env.local`; uploads now resolve to Neon (smoke upload OK). Default provider no longer silent-falls back to Cloudinary. `lib/server/uploads.ts`, `docs/neon-object-storage.md`.
- **Certificate upload drag-and-drop** — Add Certificate dropzone matches `ImageUpload` (drag enter/over/leave/drop + click), accepts image/PDF. `CertificateAssetUpload.jsx`.
- **Admin cert/project list pagination** — Arrange tables for Certificates and Projects paginate Featured/Regular at 10 rows each (Prev / Page x/y / Next); full order still saved for drag-reorder. `AdminListPagination.jsx`, `PortfolioCertificatesArrangeTable.jsx`, `PortfolioProjectsArrangeTable.jsx`.
- **Admin refresh spinner** — Replaced “Refreshing…” button text with shared `AdminRefreshButton` (idle label → spinner only while loading) on portfolio resources, Drive folder picker, and Unclothy status. `components/admin/shared/AdminRefreshButton.jsx`, `PortfolioResourceSection.jsx`, `GalleryDriveFolderPicker.jsx`, `GalleryUnclothySection.jsx`.
- **PDF cert → image for AI + portfolio** — Neon PDF uploads require a page-1 JPEG snapshot (hard fail if render/upload fails). AI extraction uses that JPEG as a data URL (no fetch of storage URLs). Form `image` stays the JPG; original PDF remains open/link fallback. Installed missing `@napi-rs/canvas` / `unpdf` / `pdfjs-dist`. Re-upload existing Neon PDF certs once. `pdf-preview.ts`, `certificates/extract/route.ts`, `certificate-extraction.ts`, `CertificateAssetUpload.jsx`.
- **Neon PDF page snapshot on upload** — Certificate extract now renders PDF page 1 to JPEG (`unpdf` + `@napi-rs/canvas` + `sharp`), uploads it beside the PDF on Neon, and saves that JPG as `image` (link keeps verify URL or original PDF). Re-upload existing Neon PDF certs once for a real card preview. `lib/server/pdf-preview.ts`, `app/api/certificates/extract/route.ts`, `CertificateAssetUpload.jsx`, `next.config.mjs`.
- **Neon PDF certificates preview** — Cards no longer force Neon/raw PDF URLs into `<img>` (broken icon). Show PDF Certificate tile + open via iframe dialog; Cloudinary page JPG preview still used when available. `lib/certificates.ts`, Minimalist/Neo/Immersive/Bento certificate cards.
- **Certificates filter bar responsive** — Category chips stay a single horizontal swipe row on all breakpoints (no tall wrap); Sort stays pinned beside the scroller. `MinimalistEditorialPortfolio.jsx`.
- **Mobile cert preview fuller** — Certificate card media uses wider `aspect-[4/3]` + less nested padding so previews fill the card on mobile without covering text. `MinimalistEditorialPortfolio.jsx`, `Certificates.jsx`.
- **Mobile certificate card overlap** — Image media area now uses contained flex (`shrink-0` + `overflow-hidden` + `min-h-0` / `max-h-full`) so category/title/issuer sit cleanly below the preview on ~375px instead of painting over the image. Same containment on classic cards. `MinimalistEditorialPortfolio.jsx`, `Certificates.jsx`.
- **About deck scroll + swipe-down** — Touch intent lock: scroll up keeps native page scroll; clear swipe down `preventDefault`s and advances cards (~48px). Dots still work. `MinimalistEditorialPortfolio.jsx`.
- **Public certificates sort control** — Portfolio Certificates section has a Sort select (default Featured·arranged, issued/added/title/issuer). Featured stays on top; sort applies inside each group. `MinimalistEditorialPortfolio.jsx`, `Certificates.jsx`, `lib/certificates.ts`.
- **Public certificates Featured first** — Minimalist “Verified work” shows Featured block above paginated regular certs (admin Featured/arrange order). `MinimalistEditorialPortfolio.jsx`.
- **Certificates arrange sort** — Admin arrange lists can Apply sort within Featured/Regular: issued/added newest·oldest, title, issuer, category; then Save order. `PortfolioCertificatesArrangeTable.jsx`.
- **Security Session TTL for Google/Neon** — Session TTL + Force Logout now apply to Google/email/OTP admin logins via shared `admin_session` policy cookie (minted on sign-in / OTP / Google establish grant). Admin pages/APIs require it; login redirect checks `adminAccess`. Hover `?` hints on Security settings fields. `lib/server/admin-session.ts`, `lib/auth/session.ts`, `app/api/neon/session/*`, `SecuritySettingsSection.jsx`, `AdminHint.jsx`.
- **Certificates arrange (Featured/Regular)** — Certificates Administration now mirrors Projects: drag reorder across Featured/Regular, Save order, `isFeatured` + `sortOrder` persisted via `/api/certificates/reorder`. Public classic theme shows Featured on top; all themes sort featured → sortOrder. `PortfolioCertificatesArrangeTable.jsx`, `app/api/certificates/reorder/route.ts`, `prisma/schema.prisma`, `lib/certificates.ts`, `Certificates.jsx`.
- **Neon Object Storage (dual-provider)** — New uploads prefer Neon `public-assets` when `AWS_*` is set; existing Cloudinary gallery URLs stay as-is. Added adapter, presign route, ImageUpload via `/api/upload`, schema `storageProvider`/`storageKey`, cost report + Cloudinary→Neon migrate dry-run script. Provisioned bucket on portfolio production (`aws-us-east-1`). `lib/server/object-storage.ts`, `lib/server/uploads.ts`, `neon.ts`, `docs/neon-object-storage.md`.
- **Storage decision noted** — Phase 2 Cloudinary→Neon migrate deferred: keep legacy Cloudinary media; only new uploads go to Neon. Documented in `docs/neon-object-storage.md`.
- **PWA Quick Access once/day** — Mobile install popup dismisses for the calendar day (`localStorage`); permanently hidden after install / standalone. `PwaInstallPrompt.jsx`.
- **About deck swipe-down only** — Highlight stack advances on swipe down only (no swipe up); idle nudge matches down arrow. `MinimalistEditorialPortfolio.jsx`.

## 2026-10-13

- **Gallery continue cross-device sync** — “Continue where you left off” was effectively device-local: viewer-session API only allowed album owners (`canAccessProfile`), client skipped server PUT without `viewerUserId`, and slideshow debounce cancelled pending saves. Fix: allow authenticated users with a valid share token; bootstrap `userId` from `/api/session/status`; pass `share` + `credentials`; flush pending PUT on effect cleanup / close. `viewer-session/route.ts`, `session/status/route.ts`, `app/gallery/[slug]/page.jsx`.

## 2026-10-06

- **Minimalist Editorial skills grid** — Skills cards use `lg:grid-cols-3` and show `skill.image` icons (initials fallback). `MinimalistEditorialPortfolio.jsx`.
- **Certificate category tags** — Soft pill badge (border + `neutral-100` bg) so category labels are readable on white cards. `MinimalistEditorialPortfolio.jsx`.
- **Certificate dialog a11y** — Added screen-reader `DialogTitle` + `DialogDescription` to certificate preview dialogs (clears Radix warnings). Editorial themes + `Certificates.jsx`.
- **Skills/Certificates reputation copy** — Short supporting lines under section headings. `MinimalistEditorialPortfolio.jsx`.
- **Resume download CTA** — Download Resume on Hero, Skills, and Certificates (uses hero secondary CTA or `/resume.pdf`). `MinimalistEditorialPortfolio.jsx`.
- **Section headline de-dupe** — Skills/Experience/Certificates big titles no longer repeat the eyebrow (e.g. Skills → “Craft & stack.”). `MinimalistEditorialPortfolio.jsx`.
- **Skills resume CTA removed** — Download Resume kept on Hero + Certificates only. `MinimalistEditorialPortfolio.jsx`.
- **About “More about me”** — Links to `#certificates` instead of `#contact`. `MinimalistEditorialPortfolio.jsx`.
- **Portfolio header + tech tags** — Selected Work gets “Portfolio.” + supporting line; project cards show stack pills (up to 5). `MinimalistEditorialPortfolio.jsx`.
- **Portfolio pagination** — Selected Work paginates 6 per page (Previous / page / Next), matching Certificates chrome. `MinimalistEditorialPortfolio.jsx`.
- **Mobile scroll density** — Mobile shows 3 projects/certs per page; tighter section padding, shorter media, clamped copy; hero no longer forces full viewport height on small screens. `MinimalistEditorialPortfolio.jsx`.
- **Certificates resume CTA removed** — Download Resume kept on Hero only. `MinimalistEditorialPortfolio.jsx`.
- **Certificate filters mobile** — Category chips are a single horizontal swipe row on small screens (wrap from `sm` up). `MinimalistEditorialPortfolio.jsx`.
- **Floating social dock** — Hide-on-scroll social rail restored for Minimalist Editorial (desktop left / mobile bottom), styled to match neutral editorial UI; uses contact socials + email + resume. `MinimalistEditorialPortfolio.jsx`.
- **About highlights swipe** — Who I Am / What I Do / Tech Focus cards are a snap carousel on mobile; 3-column grid from `md` up. `MinimalistEditorialPortfolio.jsx`.
- **About highlight stack deck** — Mobile About cards stack with peek + swipe left/right (dots); desktop stays 3-up grid. `MinimalistEditorialPortfolio.jsx`.
- **About deck vertical swipe** — Stack swipes up/down; subtle idle nudge + bounce “Swipe” guide; vertical dots. `MinimalistEditorialPortfolio.jsx`.
- **Project image lightbox** — Project card images open a certificate-style preview dialog. `MinimalistEditorialPortfolio.jsx`.
- **Admin gallery thumb fallback** — When Google Drive public thumbnails fail, MediaPreview falls back to the authenticated admin Drive proxy. `MediaPreview.jsx`.

## 2026-09-12

- **Secure session badge** — Smaller gallery header badge; verifies `/api/session/status` on load/focus/interval and on tap (redirects to login if expired). Green “Secure” when authenticated. `app/gallery/page.jsx`.
- **Cinematic counts + one-card swipe** — Removed Photos/Videos/Audio pills under Open Album. Deck swipe snaps one card per gesture (capped drag + no free fling) so it no longer jumps to the end. Focused deck card selects that album so BG/hero match. Deck cards show subtle shadowed media count only (no duplicate album name). Hero copy crossfades (no `mode="wait"`) + mobile stack without `content-between` so auto-next doesn’t blank the title/Open Album. Long-press hides chrome (BG only); tap/Esc restores. `app/gallery/page.jsx`, `app/gallery/CinematicAlbumDeck.jsx`.
- **Gallery hub + admin Drive traffic** — Album list API returns `mediaCount` (photos/videos/audio) in one DB pass; `/gallery` no longer fetches every album’s full photo list for stats. Admin grid thumbnails use Drive `thumbnail` URLs instead of full-file proxy; cache warm uses public `/api/gallery/.../media` (never admin Drive proxy). `galleryRepository.ts`, `galleryService.ts`, `app/gallery/page.jsx`, `MediaPreview.jsx`, `galleryPhotosCache.js`, `app/gallery/[slug]/page.jsx`.
- **Dev log file** — Changelog lives here instead of inside `AGENTS.md`, so agent rules stay separate from growing session history. `DEV_LOG.md`, `AGENTS.md`.
- **Private gallery UX + Manage accordion** — Compact uses cinematic deck cards (no “Private Collection” / cinematic blurb). Cinematic album strip is a snap deck (active larger, neighbors dimmed). Continue hidden when album empty or no resumable session. Manage albums: accordion sections, Save changes when dirty, profile-link icons auto-detect from pasted URL (no platform dropdown). Drive folder picker ignores Android back / backdrop dismiss — Close only. Mobile cinematic: fixed empty-gap/`scrollIntoView` page jump so album cover bg + hero stay visible. Desktop Quick Switch sidebar search bar. Cinematic autoplay 10s + preload next/prev covers; crossfade bg (no wait) to avoid black flash. `app/gallery/page.jsx`, `app/gallery/[slug]/page.jsx`, `GalleryAlbumsPanel.jsx`, `GalleryAlbumsSidebar.jsx`, `GalleryDriveFolderPicker.jsx`, `lib/gallery-profile-links.js`.
- **Drive import chunking (900+)** — Large folder imports no longer die with “without a final result”: client lists media IDs, imports in batches of 25 with continuous progress, prefers Drive `sha256Checksum` over full-file download, `maxDuration=300` on import. `galleryDriveImportBatch.js`, `media-ids` route, `googleDriveAdapter.ts`, `useGalleryAdminController.js`.
- **Album ZIP download progress** — Download ZIP reuses `GalleryBatchProgressModal` (beforeunload + back-block + Cancel). Live Preparing → per-media counter → Creating ZIP; AbortController stops packing. Client packs via manifest + per-item fetch + JSZip. `lib/gallery-album-zip-client.js`, `app/gallery/[slug]/page.jsx`, download routes.
- **Public gallery cache + pagination** — `/gallery/[slug]` reuses CMS `GalleryMediaGridSkeleton`, IndexedDB photo cache + Cache Storage warm (`galleryPhotosCache`), and Media-library pagination (24/48/72). `app/gallery/[slug]/page.jsx`, `galleryPhotosCache.js`.
- **Gallery Viewing Mode 1:1** — Panel matched to reference: 3 equal action columns, green Continue + outlined New Slideshow / Download ZIP, blue density slider, circular header icons. `app/gallery/[slug]/page.jsx`.
- **Subtle video badge** — Media card “Video” label moved off-center to a small bottom-right chip (NSFW also tightened top-right). `GalleryMediaCard.jsx`.
- **Smaller media select marks** — Selection circle / check on media cards reduced to 20×20 (`h-5 w-5`) so they don’t dominate thumbnails. `GalleryMediaCard.jsx`.
- **Collapsed sidebar mark size** — Collapsed sidebar uses square `/logo192.png` JN mark filling the 40×40 control (wide `/jdn_logo.png` lockup was shrinking via object-contain). `CollapsibleSidebar.jsx`.
- **Mobile arrange select vs drag** — On coarse pointers, card drag is disabled until at least one item is selected; select circle always visible on mobile. Reorder via long-press only after selection. Fixes inability to select for Move. `SortableMediaGrid.jsx`, `GalleryMediaCard.jsx`.
- **Video grid thumbnails restored** — Anti-download change left non-Cloudinary videos as empty dark tiles. Thumbnails now try Cloudinary poster → Drive thumbnail → muted first-frame `<video>` fallback. `MediaPreview.jsx`.
- **Web selection bar** — Desktop selection chrome matches compact floating bar (count badge, “media selected” / “Add to album”, album picker, icon actions, clear). **Set cover (image icon) only when exactly one image is selected** (hidden for multi-select, video, audio). Media + Arrange wired. `GallerySelectionActionsPopup.jsx`, `GalleryMediaPanel.jsx`, `GalleryArrangePanel.jsx`.
- **Admin collapsed sidebar logo** — Collapsed desktop sidebar shows `/jdn_logo.png` (click to expand) instead of hamburger; skeleton matched. `components/admin/navigation/CollapsibleSidebar.jsx`, `AdminSidebarSkeleton.jsx`.
- **Media per-page default 24** — Gallery Media “Per page” default/fallback is 24 (was 48). `modules/gallery/admin/GalleryMediaPanel.jsx`.
- **Single-media download blocked** — Only album ZIP download remains. Per-photo download API returns 403; Download buttons removed from gallery viewer + admin media viewer. Thumbnails avoid `<video src>` (poster/placeholder) to reduce IDM overlays; playback/media proxies use protect attrs + `Content-Disposition: inline`. Key: `app/api/gallery/albums/[id]/photos/[photoId]/download/route.ts`, `lib/media-protect.js`, `MediaPreview.jsx`, `app/gallery/[slug]/page.jsx`, `GalleryMediaViewer.jsx`, Drive/media proxy routes.
- **Earlier same day (Gallery CMS)** — Shared album-sidebar collapse key; Arrange ≈ Media CMS chrome; long-press arrange drag; unsaved-order leave prompt; device photo/media cache; workspace header cleanup; auto first-image album cover.
