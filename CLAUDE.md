# G-CORE — notes for AI agents

Integrated business operations platform for Gruntechnology Corp
(`gruntech.gcore.tech`). Node + Express + TypeScript + Prisma + PostgreSQL API,
React + Vite + TypeScript web app, one database.

## Read first

`docs/BUSINESS-OPERATIONS-MODEL.md` is the specification, not background
reading. Before adding a table, screen, form or workflow, check whether an
existing business entity already carries the concept (model §2.9). The whole
point of this rebuild is that the previous implementation was four apps with
four databases and four copies of "customer".

## The rules that are easy to break

1. **The permission registry drives the menu.** `api/src/permissions/registry.ts`
   generates both the `Permission` rows and the navigation. Adding a screen means
   adding a registry entry — never hard-code a menu item, and never check a
   permission string that the registry does not define. The converse holds
   too (2026-10-10): **never mint an action nothing checks.** A box on Admin ›
   Roles that does nothing is a promise the app does not keep; 109 were
   trimmed (Export on lists anyone may print, Approve where the workflow's
   roles decide, Delete on documents that are cancelled), the presets are
   `OWNED`, `OWNED_KEPT`, `SHARED`, `SHARED_KEPT`, `READ`, `REPORT` and
   `SETTINGS`, and verify-foundation reads the source and fails on a key no
   route or screen checks (the two view keys always count — `canView()`
   puts the screen in the menu with them). **No screen writes with another screen's
   right** (2026-10-18, the owner's call: "check menu of Access, appear all
   needed"): the Calendar is `OWNED` (Create books, Edit Own / Delete the
   activities you are on — booked for, invited or booked by you —
   `mayChangeActivity()` in routes/sales.ts, `activityRights()` on the web;
   Edit All anyone's), Attendance is `SETTINGS` (View All opens the
   register beside the HR dashboard right, Edit All corrects an entry — it
   borrowed Employees › Edit All), and the Service Schedule and Report
   Templates are `SHARED_KEPT` (Create books a call-out / starts or
   duplicates a template, Edit All moves a visit / publishes a version —
   they borrowed Preventive Maintenance › Create). `splitBorrowedRights()`
   (`shared/accessSplit.ts`, the seed, once, `seed.accessSplit20261018`)
   gave the new boxes to every role and ALLOW override holding the
   borrowed right, so nobody lost anything (each split once, by key in
   `done`; Pull-out Slips' View Own / Edit Own followed the same day, to
   whoever held its Create, when anyone was let raise one); verify-foundation leaves that
   file out of the "something checks it" corpus. **Every screen with Edit
   All has View Own and Edit Own** (2026-10-18, the owner's call: "every
   setting on Access should have Edit Own, View Own"): `SHARED`,
   `SHARED_KEPT` and `SETTINGS` carry the pair, and each such entry's `own`
   says what it means there (Admin › Roles shows it on the two boxes) —
   the records one ADDED (`createdById`, new on Item, Warehouse, Position,
   Course, Role, ApprovalWorkflow and the reference lists, filled once from
   each row's CREATED audit row by `backfillOwnAuthors()`,
   `seed.ownAuthorsBackfilled20261018`), one's own employee record, login,
   attendance, pay rate, passport or path, the visits assigned to one, the
   incoming reports one received and outgoing slips one issued, the whole
   shelf to read on Inventory (it is the company's — since 2026-10-22; Edit
   Own places the stock of items one added); a page that keeps no record of anybody's (Company,
   Numbering, PDF Templates, Pipeline Stages, Appearance, HR / Finance
   Settings) opens and saves on either key. System Settings and Document
   Templates have View Own and View All alone: nothing on either ever read
   their Edit All (one is read-only, the other edits under Report
   Templates' rights), so those boxes went rather than gain a twin. ONE rule reads it:
   `shared/ownScope.ts` — `requireView` / `requireEdit` (either key),
   `ownOnly(me, m, s, where, mine)` narrows a list, its summary cards and its
   paper alike, `assertCanView` (someone else's is a 404) and
   `assertCanEdit` — and `mayView` / `mayEdit` / `mayEditPage` in
   `web/src/lib/auth.tsx`; the web `Guard` on a `.view_all` admits the
   matching `.view_own`. Pickers other screens use (`/customers/lookup` …)
   and windows on other screens keep their View All. **Own is never
   self-promotion**: Admin › Users' Edit Own changes one's own plain details
   only (never roles, overrides, Active, Reports to, Supports teams, team,
   number or password); Admin › Roles' Edit Own never changes a role one
   holds; Employees' Edit Own changes one's personal and contact details
   only (`OWN_EDITABLE`), the pay fields only with Pay Rates › Edit Own.
   verify-foundation fails on a screen with `own` whose pair no route or
   screen reads through those helpers. **The permission matrix: View and
   Manage, each Own / Team / All, roles only** (2026-10-19, the owner's
   call: "remove the override permission, instead create a table check box
   for all list of role and permission — Permission View (VIEW OWN / VIEW
   TEAM / VIEW ALL) and PERMISSION CREATE/EDIT (MANAGE OWN / MANAGE TEAM /
   MANAGE ALL)"; his answers: one big matrix, Team = the same team (KAT,
   HIT …), Delete / Approve / Export folded in, overrides dropped). Two
   new actions, `view_team` and `edit_team`, on every preset that has the
   own pair (and CAD J.O., G-OPS purchase requests, service costing,
   People Flow, passports). `shared/permissionLevels.ts` (web copy
   `lib/permissionLevels.ts`, pinned equal) is the ONE translation between
   levels and keys: View Own → `view_own`, Team adds `view_team`, All adds
   `view_all` and `export`; Manage Own → `create`, `edit_own`, `delete`,
   Team adds `edit_team`, All adds `edit_all` and `approve`; a level is
   offered only where the screen has its key (`levelOptions`). A level
   includes the ones under it: `withImpliedLevels()` at resolve (`*_all` ⇒
   `*_team` ⇒ `*_own`) and `impliedBy(key)` for holder queries
   (`/users/lookup?holding=`, the CAD design team, clearance areas).
   **Team is `Employee.industryId`**: `ResolvedUser.teamId` and
   `teamMemberIds` (the active logins on the same team, oneself included;
   a login with no team is a team of one). `ownScope.ts` reads it —
   `viewScope` / `editScope` answer `all | team | own`, `ownOnly`'s `mine`
   may be `(ids) => where` (every call is), `assertCanView` /
   `assertCanEdit` / `mayEdit` take the record's owner, `onMyTeam()` —
   and `canEditRecord` honours `edit_team`; `visibleOwners` /
   `editableOwners` and the quotation / sales order readers sit in
   `shared/team.ts`. "Mine" on a list stays one's own. Left Own-only on
   purpose: leave, overtime, evaluations and clearances (HR-private; the
   approver and direct-report doors stand), and for now the pull-out
   slip's single read and the borrow-slip list. **Admin › Roles opens on
   the matrix** (`pages/admin/PermissionMatrix.tsx`: screens as rows by
   division, roles as columns by level, a View and a Manage select per
   cell; division, roles-shown and screen filters; Save sends every
   changed role to `PUT /roles/matrix` in one transaction, an audit row
   per role, Edit Own's rules as `PUT /roles/:id`); `?view=roles` is the
   role cards, whose editor is the same `LevelsTable` for one role.
   **Per-person overrides are gone**: the panel on Admin › Users and `PUT
   /users/:id/overrides` went, `resolveUser` reads none, and
   `dropOverrides()` (`shared/overridesDrop.ts`, the seed, once,
   `seed.overridesDropped20261019`) deleted every row, audited; the table
   stays, unread. export/import-settings no longer carry them. A verify
   script grants a key through a throwaway role, never an override. The
   rest of the grid is
   deliberate: a dashboard or report is View All and Export, and a document
   that is kept has no Delete — a box there would do nothing. Only three approve rights remain:
   CAD dispatch, progress reports and training certificates. **A cancelled
   document may be deleted** (2026-10-11, the owner's call, reversing the
   trim for five of them): job orders, CAD J.O., projects and expenses
   carry `delete` again (`OWNED`, CAD's list plus `delete`), and budget
   requests and sales orders already did. Each `DELETE /:id` takes ONLY a
   cancelled one (a draft too for the sales order and the budget request),
   the holder of the delete right who raised it or may edit all, refuses
   while money stands behind it (an invoice on the job order; payment
   allocations on the claim or the request; for a project an invoice,
   bill, live PR, live PO, stock issue, claim, advance or a budget request
   past draft — a project's own DRAFT, REJECTED or CANCELLED purchase
   requests and its DRAFT or CANCELLED purchase orders with no live
   incoming report and no bill go WITH it since 2026-10-19, in the same
   transaction, each audited, the owner's call for clearing sample
   projects), runs through `deleteOrRefuse()` in `http/kit.ts` (a foreign key
   that still points at it is a 400, nothing deleted), removes its files
   with `deleteAttachmentsOf()` after the commit, and writes one DELETED
   audit row. On the page it is ⋯ › **Delete**, last and red, asked in
   the confirm bar — the sales order's item, word for word. **A purchase
   order is cancelled and deleted too** (2026-10-19, the owner's call):
   `POST /purchase-orders/:id/cancel { reason }` — its buyer or edit_all,
   a draft or a pending one (withdrawn through `cancelOpenRequest`; an
   issued one is pulled back to draft first, which undoes what issue
   did), `PurchaseOrder.cancelReason` kept — and `DELETE` takes a draft
   or a cancelled one, its buyer or edit_all with the delete right,
   refused while a live incoming report (draft, pending, received) or a
   live supplier bill names it — its CANCELLED incoming reports, which
   posted nothing, go with it, each audited; a cancelled order no longer
   blocks its request's cancel. **An incoming report is deleted too**
   (2026-10-19): Incoming carries `delete` (`[...SHARED_KEPT, 'delete']`);
   `DELETE /receivings/:id` takes a DRAFT or CANCELLED one — neither posted
   anything — its receiver or edit_all with the right, refused while a live
   supplier bill names it; ⋯ › Delete on its page. **So is an outgoing
   slip** (2026-10-19): `POST /stock-issues/:id/cancel { reason }` — whoever
   may change it, a draft or a pending one (withdrawn through
   `cancelOpenRequest`; an issued one is pulled back to draft first),
   `StockIssue.cancelReason` kept — and `DELETE /stock-issues/:id` takes a
   draft or a cancelled one, its files with it; ⋯ › Cancel slip and Delete
   on its page. **And a pull-out slip** (2026-10-19): Pull-out Slips carries
   `delete` (`[...OWNED_KEPT, 'delete']`); `DELETE /pullout-slips/:id` takes
   a draft or a cancelled one — nothing went out on either — its preparer
   or edit_all with the right, its files with it; ⋯ › Delete on its page.
   **And a borrow slip** (2026-10-19): Borrow Slips carries `delete`
   (`[...OWNED_KEPT, 'delete']`); `DELETE /borrow-slips/:id` takes a draft
   or a cancelled request — nothing left the shelf — whoever asked for it or
   the warehouse, with the right; a slip on loan or returned is kept. **A
   supplier's quote on an RFQ is removed** (2026-10-19): `DELETE /rfqs/:id/
   suppliers/:rowId/quote` (`?reason=`, kept on the DELETED audit row) — the
   RFQ's preparer or edit_all while it is open, refused while a live canvass
   compares it; the prices, terms and the paper filed on the row go, the
   supplier stays asked (then droppable on Modify, whose dropped rows now
   take their files too), and the last quote gone puts the RFQ back to
   SENT; "Remove quote" on the supplier's row. **A purchase
   request is cancelled too** (2026-10-11): `POST /purchase-requests/:id/
   cancel { reason }` — its requester or edit_all, a draft, a pending one
   (withdrawn through `cancelOpenRequest`, refused if a decision landed
   first) or an approved one with no PO and no live canvass, releasing the
   budget an approved direct-to-job request committed; the reason goes on
   its notes. Its Delete takes a draft, a rejected or a cancelled one.
   **So is a canvass / RFQ** (2026-10-11; canvass is `OWNED` now):
   `POST /canvasses/:id/cancel { reason }` — its opener or edit_all, an
   OPEN one or an AWARDED one with no live PO from the winner on its
   request (refused naming the order otherwise), claimed on the status it
   read, the reason on its notes; a cancelled canvass no longer blocks the
   request's own cancel, and the request may be canvassed again. `DELETE
   /canvasses/:id` takes only a cancelled one, its supplier rows and quotes
   cascading with it.
2. **Never invent a second approval path.** Every document type routes through
   `api/src/shared/approvals.ts`. Call `submitForApproval(...)`, subscribe with
   `onApprovalSettled(...)`, and when a document moves on before anybody
   decides — superseded, or cancelled — withdraw its request with
   `cancelOpenRequest(documentType, documentId, tx, reason, actorId)` in the
   same transaction, never by writing to `approvalRequest` yourself. Do not
   write per-module routing, notification or history. `act()` claims a request
   with a conditional update, so a decision is never written over a withdrawal
   or over another approver's decision. **Two places reach that one path**
   (2026-10-06): My Work's queue, and the Approval panel on the document
   itself (`DocumentApproval`), where the approval notification lands — it
   offers Approve / Return / Reject only when `GET /approvals/history/…` says
   `canAct` (computed with `approversForStep`, never the requester), and posts
   to the same `POST /approvals/:id/act`. Never add a module's own approve
   route. **An APPROVED document can be pulled back to draft** (2026-10-16,
   the owner's call: "every approval request can be pulled back, even fully
   approved"): `reopenApproved()` in `shared/approvals.ts`, reached by `POST
   /approvals/reopen/:documentType/:documentId { reason }` and the Approval
   panel's "Pull back to draft" (offered when `GET /approvals/history` says
   `canReopen`). Each module registers `onApprovalReopened(type, { may,
   reopen })` beside its settle code: `may` is the preparer or edit_all;
   `reopen` runs in the engine's transaction, refuses with a 400 naming what
   stands on it (an order with goods received, an invoice issued, a
   payment allocated, a project with work on it) or undoes what approval
   did — ledger rows reversed by negative rows, stock returned, the draft
   invoice an invoice request raised deleted, the project a job order built
   deleted while empty — and puts the document back to draft. The request
   closes CANCELLED with `reopenedAt`, `reopenedById`, `reopenReason`
   (its signatures kept), audited, its signers and requester told;
   `DecisionNote` says "Pulled back to draft after approval by …". Every
   routed document type has a handler.
3. **A requester can never approve their own document.** Enforced in `act()`,
   before the eligibility check, and for super admins too. The one thing
   that looks like an exception is not a decision: on a route with
   `preparerSigns` (2026-10-12) the ENGINE signs, at submit, the steps whose
   role the preparer holds — never a button they press (see "The routing
   sheet of 2026-10-12").
4. **Cost posts only when every step has approved.** Overtime is the live
   example: supervisor *and* HR. Subscribe to the settled event; never post on an
   intermediate approval.
5. **Numbers come from `nextNumber(documentType, tx, ctx?)`.** Never format a
   document number by hand. Pass the caller's transaction so a rollback does not
   burn a number, and pass `{ ownerId }` in `ctx` for anything whose pattern may
   carry `{EMP}` (the quotation's does). `ctx` is a `NumberContext`
   (`{ at?, ownerId?, employeeNo? }`), never a bare `Date`.
6. **Every printable document goes through `renderDocument(...)`.** Uniform PDFs
   across all menus is an explicit requirement. A module supplies sections; it
   never draws a letterhead, sign-off block, strapline or page number.
   **One dress for every document** (2026-10-10, the owner's call, closing
   "pattern other PDF output to the quote template" of the day before): the
   house dress (14pt margins, slate head band, the company block in the
   footer, one-line sign-offs) is gone, and `renderDocument` draws the
   quotation template's dress and nothing else, matched to
   `STANDARD_QUOTATION_DESIGN` to the point — 36pt margins; the letterhead
   top-left (the logo, the registered name — else the trading name — in 15pt
   purple capitals, then the address, "Tel No.: … | Fax No.: … | Email: …",
   "Website: www.…", "TIN: … | REG NO: …", a part whose fields are empty
   dropping out of its line); the document's name in 24pt regular purple
   top-right, wrapped in its 185pt box when long, "# number" in bold green
   under it, a 1.5pt green rule; a DETAILS block (Date, Reference, a Revision)
   in bold 9.5 kept to the template's 41pt box, so every document's first
   table starts where the quotation's does; 8.5pt purple capitals for section
   titles and table heads (capitals, one rule UNDER the head), 30pt rows with
   bold titles over #555 descriptions, 9.5pt regular green subheading rows
   (no tint — `shade` is gone; a `table`'s `headingSpan` says how many
   leading columns a subheading spans); a `totals` box 231.8 wide at the
   right, the final row 11pt bold purple over a 2pt rule, every figure drawn
   whole and never wrapped; side-by-side sign-offs (the role in purple
   capitals wrapping to two lines at most, the NAME in bold 10pt, the phone,
   the email, the date or "Pending"; no position — `Signatory.position` is
   not printed) kept to the foot of the last page; the strapline (the tagline
   in green capitals, else the website, never both) over a 0.75pt rule along
   the foot of every page; "Page n of m" bottom-right on a multi-page
   document and a running header from page two. The engine does its own
   line breaking (the designed engine's rule — PDFKit never wraps a cell),
   so a row taller than a page is split under a repeated head, and a section
   title is never left alone at the foot of a page. A table that names no
   `widths` is sized from its content (`autoWidths`: a column's floor is its
   longest word, the room over the floors goes to the columns whose cells run
   longer), and a document with more columns than portrait can hold prints
   whole on landscape pages with `landscape: true` on the spec (the sales
   order's rule) — verify-foundation renders a ten-column list both ways. A
   trailing landscape `gantt` section is an appendix drawn after the
   sign-offs. Every string
   reaches the page through `pdfSafe`; what the dress sets in capitals goes
   through `caps()` (capitals first — 'µ' would otherwise become a Greek
   capital outside WinAnsi). verify-foundation measures the margin, pins the
   60-row fixture at 4 pages, and proves the letterhead, the strapline (and
   its website fallback, the real tagline stashed in a Setting meanwhile), the
   sign-offs, the running header and the continuation start.
   **Give every signatory an `at`**, so a document dates its own sign-offs. For
   anything routed through the approval engine,
   `approvalSlots(documentType, documentId)` returns one slot per step — the
   name, phone and email of whoever signed, or who is assigned — and
   "Pending" prints where nothing has happened, which is the truth, rather
   than borrowing the document's date.
   **Money is `formatMoney`, which prints `PHP 1,562.20`** — the currency code,
   not `₱`. U+20B1 is outside WinAnsiEncoding, so a standard PDF font draws it
   as `±`. Never put a non-Latin-1 character in a PDF without embedding a font.
   `companyCurrency()` (one indexed read per print, never cached) is the code a
   route names in a table head or a total; `statusLabel()` is how an enum
   prints ("Pending approval"); `formatDate` is a record's date ("October 9,
   2026"), `formatShortDate` a list's (MM/DD/YYYY); a quantity is `formatQuantity` ("4,704", "0.5" — thousands separators, three decimals at most, no trailing zeros), on the quotation and sales order papers and in both designed samples.
   **The quotation, the sales order and the costing are designed
   documents** (the costing since 2026-10-13). Each
   layout is DATA — boxes on an A4 page that an administrator places in
   Admin › PDF Templates — and prints through `renderDesigned(design, data)`
   in `shared/pdfDesign.ts`, the same engine's other door. The module still
   draws nothing: `quotationPrintData()` / `salesOrderPrintData()` /
   `costingPaper()` supply fields, rows, totals and signatories; the engine places every box, keeps
   the dated sign-offs, and puts every string through `pdfSafe`. A layout
   carries its `orientation`: the sales order's standard is LANDSCAPE, in the
   quotation template's dress, because the cost and margin columns do not
   fit portrait. The standard layout (`STANDARD_QUOTATION_DESIGN`) is the
   owner's Quotation_Template (36pt margins, purple #5B2A8C heads, green
   #2E9A4B number and subheadings, light #D9D9D9 rules, totals flush right,
   sign-offs side by side, the strapline on every page, a running header
   after page one, no Conforme); table figures are `formatAmount`, because
   the currency is named in the head and the total — the rule every
   document's table follows. See "Quotation PDF template" below.
7. **Record ownership is real.** Use `canEditRecord(user, module, sub, ownerId)`.
   "Only the author can edit the quotation, super admin can edit all."
8. **Audit through `audit(...)`**, and keep `redact()` in front of anything
   holding a password hash or a cost rate.
9. **Every list screen uses `web/src/components/DataList.tsx`.** Same toolbar,
   same scope switch, same export, everywhere. The toolbar has two weights
   (2026-10-08, after SCORO's list of quotes): the screen's `actions`, search,
   Mine/All and one **Filters** button on the left; one **⋯ menu**
   (`components/Menu.tsx`, the board's menu moved there) with Columns, Export
   CSV, Print (`printPath`, sent the list's own query), Save view and Refresh
   on the right. Never put a tool button back on the toolbar line. Filters open
   in a panel and show as removable chips ON the toolbar line, after Filters
   (2026-10-12): the chips are one block that fills what is left of the line
   and wraps inside itself, the search box keeps its 280px, and the ⋯ menu is
   pinned to the line's right end (`.list-lead`, `.list-chips-inline`,
   `.list-toolbar-main`); a filter is a select, a
   `dateRange` (two keys) or a `lookup` (`search` + `describe`).
   **No tab strip and no totals row** (2026-10-08, the owner's call: "remove
   this line in all, not necessary" / "instead it become a summary card at
   the top of list like in SCORO"): what the strip filtered is an ordinary
   Filters select on the same key (`stage`, `status`, `industry`,
   `category`), so every old link still narrows the list, and the endpoint's
   `summary` is drawn as **summary cards** over the table — `summary` on
   `DataList` returns `Stat` tiles (`components/charts.tsx`) into a
   `kpi-grid list-summary`: the count, the sum, the margin, and on the
   quotation list **a card per team** (2026-10-09, the owner's call: "there
   should be 8 cards, separate card by team" — KAT, HIT, UIT, GIB, SIT from
   `summary.teams`, each its value over its count, `teamCards()`; a
   quotation whose owner has no team is said on the Quotations card, never
   a ninth card). Eight across: the list's cards take a smaller figure
   (`.list-summary .kpi-value`, `nowrap`) so a sum never breaks mid-number.
   The leads and sales order lists draw the same cards (a lead's share is
   its estimated value, an order's its booked total): `teamShares()` in
   `shared/team.ts` is the one split, `teamCards()` / `noTeamNote()` in
   `components/charts.tsx` the one drawing, and verify-sales asserts each
   list's shares add up to its own total. A screen that
   learns from the summary (the stage names, the categories on file) still
   takes `onSummary`. Never a totals line, under or over, again.
   `defaultScope` is where the scope switch starts when the URL says
   nothing; the switch is **Mine · Team · All** where `teamScope` is on —
   Team for a viewer whose employee record has a team (`me.user.team`,
   `shared/team.ts`: the Team IS `Employee.industryId`), on the quotation,
   lead and sales order lists, and the API's `?scope=team` falls back to
   Mine for a viewer with none. **A list screen is its title and the list**:
   no paragraph under the title, and the primary button is "+ New …" on
   every one of them (the owner's call, 2026-10-08). **Saved views are the
   person's own, on their ACCOUNT** (2026-10-12, the owner's call: "custom
   column and save so this will be the one who always pops up during viewing
   of list by user"): `SavedFilter` rows through `/api/saved-filters/:listKey`
   (GET answers `mine`; a colleague's view is never theirs to change), each
   holding the search, scope and filters AND the columns it hides
   (`hiddenColumns`, null keeps the person's own), and at most one per person
   per list is the **opening view** (`isDefault`, ★ on its chip; "Open this
   list with it" on Save view, or "Save as my view…" in the Columns panel) —
   making one the opening view clears the other in the same transaction. A
   BARE visit (no `?q=`, `?scope=` or declared filter in the URL —
   `isBareVisit()` / `openingView()` in `lib/listUrl.ts`) opens on it in
   place of `defaultFilters`, and its rows wait for the views so nothing
   flashes; a link that filters is never changed under it. A filter the view
   took from the list's defaults is stored as `@default`
   (`keepDefaults`/`fillDefaults`), so year to date stays year to date next
   January. Views kept in the browser before (`gcore_views_<listKey>`) move
   to the account once, by name. Loose column choices stay per browser in
   localStorage (`gcore_cols_<listKey>`); a view's columns win when it is
   applied. **Mass actions** (`selectable`): tick boxes and a bar over the
   table with Export selected, Print selected (`printPath` with the ticked
   keys as `?ids=` — so a `printPath` endpoint must honour `ids` through
   `idsFilter()` in `api/src/http/kit.ts`, ANDed with its visibility rule,
   at most 500, and `rowKey` must be the record id) and the screen's own
   `bulkActions(ctx)`. A screen's own tools (the customer list's Import) go
   in the ⋯ menu through `menuItems`; a record's paper opens from its row
   through `PdfButton` (`components/ui.tsx`, a `PDF` column at the row's end
   on the quotation and sales order lists — SCORO's icon: the paper without
   opening the record; the click and the keys stop at the cell, so the row
   never opens with it); `onSummary` hands a screen each fetch's
   summary (never set state from inside `summary`, which runs in render). A selection outlives a page change, never a change of
   search, scope or filters; the rules are `pageSelection` / `togglePage` in
   `lib/listUrl.ts`. A ticked row's box never opens the record. **Never a
   bulk delete** — a record is deleted from its own page, with its own
   refusals. **Every chart uses
   `web/src/components/charts.tsx`** — `Stat`, `BarList`, `Funnel`, `Donut`,
   `Meter`, `MiniBar`, `Panel`. There were three hand-rolled bars before that
   file and none of them looked alike. Two rules they hold to: a chart is
   readable without colour (every series carries its own number), and an empty
   series says "nothing yet" rather than drawing a frame that looks like a
   failed load.
9a. **A menu entry must open what its label says.** Both halves of that: the
   path in the registry has to have a route (G-OPS Purchase Requests had none
   and fell through to "No screen at this address"), and the screen has to show what the
   label promises ("Progress & Billing" showed progress reports only). Run the
   label-to-component map before adding a menu entry, not after.
10. **Money is `Decimal` in Prisma**, converted with `Number()` only at the API
    boundary. Never do arithmetic on a float and store it back.
11. **Spacing, type and colour come from tokens in `web/src/styles.css`.** Use
    `var(--s-1..--s-8)` for spacing, `var(--fs-xs..--fs-2xl)` for type. Do not
    write a raw pixel value in an inline `style`; the app carried 537 of them
    across fourteen different margin values, and that is what the tokens exist
    to stop. `--faint` is the *lowest* readable text colour at 4.6:1 — nothing
    dimmer.
12. **One status pill: `StatusBadge` from `components/ui.tsx`.** `statusTone()`
    takes an `extra` map for a module's own statuses. Do not write a tenth local
    `tone()`; there were nine and they had already drifted.
13. **Every interactive thing is reachable from a keyboard.** A `<div onClick>`
    that opens a record is a bug. Use a `<Link>` or a `<button>`, or give it
    `tabIndex` and an Enter/Space handler. `:focus-visible` is global — do not
    remove an outline without replacing it.
14. **The menu is two levels, and both come from `SubmoduleDef.group`** in
    `api/src/permissions/registry.ts`, carried through `menuFor()`. The sidebar
    lists a module's SECTIONS; the section you are in opens its screens on a
    second line across the top. A module whose entries declare no group renders
    flat with no second line. `group` takes no part in permission keys — adding
    or renaming one leaves `allPermissions()` byte-identical. Never hard-code a
    grouping in `Shell.tsx`, and keep a section to roughly six screens: ten on
    one line is what the two levels exist to avoid.
15. **A menu path must be a path the app actually renders.** Three aftermarket
    entries used to `<Navigate>` to `/g-ops/service-reports?kind=…`, a URL the
    registry does not declare — so the menu could highlight nothing, and the
    `?kind=` was never read, leaving all three menus showing every report. One
    screen serving several menu entries takes `initialFilters` on `DataList` and
    keeps each entry's own path.
16. **A DataList's state lives in the URL, and only for keys it declares.**
    `?q=`, `?scope=`, `?page=` and `?<key>=` for every key in the screen's
    `filters` (both keys of a date range) and its `tabs` are read on mount and
    written back with `replace` — the rules are `web/src/lib/listUrl.ts`,
    DOM-free and pinned by verify-foundation; `scope` is written only when it
    differs from `defaultScope`; undeclared keys
    (`new`, `customerId`, `visit`, `tab`…) are left untouched, so a list never
    eats another screen's deep-link parameter. The URL beats `initialFilters`,
    and a value equal to the route's preset is not written, so a preset menu
    entry keeps the path the registry declares (rule 15). The API query still
    says `search=`; only the browser URL says `q=`. A link such as
    `/g-fin/ar?overdue=true` filters only if that DataList **declares**
    `overdue` — link to declared keys only, and when a dashboard tile links to a
    list, the tile's count and the filtered list's total must come from the same
    query (the G-CHAIN "awaiting delivery" tile and `?awaiting=true` are asserted
    equal). A page mounting two DataLists at once passes `urlState={false}` on
    one of them, or they share `?page=`.
    **A default is not a preset** (2026-10-11, the owner's call: "default
    view of quotation, leads, sales order is year to date"):
    `defaultFilters` on DataList fills a BARE visit only — no `?q=` and none
    of the list's filter keys in the URL (`startFilters()` in
    `lib/listUrl.ts`, pinned by verify-foundation) — and is written to the
    URL like any filter the person set, so removing its chip shows
    everything and Back returns to it; a link that filters (a dashboard
    tile, the Forecast's closing dates) is never narrowed by it, so its
    count and the list's total stay one query. The Quotations and Leads
    lists open on `createdFrom` = 1 January of this year, Sales Orders on
    `dateFrom` (`yearStartKey()`), the summary cards and the printed list
    following. A preset (`initialFilters`) stays what a menu entry IS and
    is never written.

17. **Every numeric input is `components/NumberInput.tsx`** (2026-10-06, the
    owner's call) — never `<input type="number">`, never a hand-rolled
    `inputMode` text box. It takes `kind`: `money` / `quantity` / `percent`
    (commas, at least 2 decimals), `count` (commas, whole), `decimal` (commas,
    its own decimals) or `plain` (a year: no commas). It shows the plain number
    while focused, accepts typed commas, refuses a keystroke that cannot be
    part of a number, and hands `onChange` `{ target: { value } }` with the
    commas removed — so a handler written for a number box works unchanged.
    `min`/`max` go through `setCustomValidity`, so `checkValidity()` still
    sees them; the arrows step by `step`. A value is never rounded for
    display (a 3-dp quantity shows its third decimal). The rules are
    `lib/number.ts`, DOM-free and pinned by verify-foundation. `Field` wires
    its label to it because it carries a static `fieldControl`.

18. **The word is "customer", never "client"** (2026-10-08, the owner's call) —
    on every label, column, filter, placeholder, message and PDF heading, in
    every module. Only the leads list's URL key `clientId` keeps the old word,
    because it is a link key, not a label (rule 16). "Client" in a code comment
    about the HTTP client or the Prisma client is a different word and stays.

19. **One button grammar on every screen** (2026-10-09, the owner's call:
    "consider always the uniformity of button location — modify, delete,
    back; if a button is not necessary in a module, remove it").
    - **Back** is drawn by the Shell alone on the first line of every page
      deeper than its menu entry ("← Back to Quotations"). No page draws a
      Back button or a breadcrumb; lineage (the project, the request it came
      from) is a link in the header's `meta` line. A page whose way back is
      elsewhere says so with `useBackLink(to, label)` (`components/
      Navigation.tsx`): an editor goes back to its record, a progress report
      to its project.
    - **Every record page's header is `RecordHeader`**: KIND • NUMBER, the
      status pill, the title, one `meta` line, the amount — and the buttons
      ALWAYS in this order: **[next steps…] [Print] [⋯] [Modify]**. Next
      steps (`actions`) move the record on — exactly one `btn-primary`.
      Print (`print`, the record's `/api/…/pdf`) is one word everywhere.
      The ⋯ menu (`more`) holds the rarer actions and, last and in red
      (`danger`), the destructive ones — Cancel <document>, Mark lost,
      Delete. Modify (`modify`: an editor path or a handler) is always the
      right-most button, and the only entry to the editor.
    - **Nothing destructive happens without asking**, and asking is ONE
      thing: `useConfirm()` (`components/Confirm.tsx`) — a bar under the
      header that says what will happen, takes a reason where the document
      keeps one, and offers "Keep it" and the action; a refusal from the
      server shows in the bar. A ⋯ item with `confirm` opens it; a page
      passes the same `confirm` to `RecordHeader` for its own buttons. Never
      `window.confirm`/`prompt`, a cancel modal or a hand-built confirm bar.
      The Approval panel asks through it too (2026-10-16): Approve takes an
      optional comment, Return and Reject a required one (the requester is
      owed the why), and "Pull back to draft" its reason.
    - **One card head** (2026-10-16, the review): a card's title and its own
      buttons sit in `.card-head` (`styles.css`) — the module copies
      (`del-`, `m-`, `proc-`, `prq-`, `pr-`, `meeting-`, `sales-card-head`)
      are gone, and verify-foundation fails on a `*-card-head` again, on
      `btn-ok`, and on a screen reading the admin-gated `/users?pageSize`
      list (the org chart alone, which needs every Reports to). An
      Active / Inactive pill is `ActiveBadge`, a margin's tone
      `marginTone(pct)` (a percentage: below 0 danger, under 10 warn) —
      both in `components/ui.tsx`.
    - **One gap between blocks** (2026-10-16, the owner's report: "some
      card spacing that aren't uniform"; a crawl measured 110 screens): every
      card, KPI row, toolbar and alert on a page sits `--block-gap` (16) from
      the next. A `.stack` or `.grid` spaces its children itself; a classless
      wrapper `<div>` holding a card or a KPI row now does too (the
      `:has()` rule in `styles.css`, which also names `.forecast` and
      `.costing-page`) — cards had sat flush on the reports, Insights,
      Report Templates and the costing record. Wrap a page's blocks in a
      plain `<div>` or a `.stack`; never space a card with a margin of its
      own. A `.card-button` (a clickable card) is a column from the top.
    - **Every modal footer is `ModalFoot`** (`components/ui.tsx`):
      [Delete] … [Cancel] [Save] — Delete only on a record edited in that
      modal with no page of its own, and it asks in the foot. Titles say
      "New <thing>" (opened by "+ New <thing>") or "Modify <thing> <id>";
      a part of a record (a line, a contact, a location) is "+ Add <part>"
      and is removed with "Remove" in its modal. A modal asks before
      Escape, an outside click or ✕ throws away typed changes, and only the
      top-most modal reacts to Escape.
    - **A page editor** (`/new`, `/:id/edit`) has Save top-right and again
      at its foot, no Back or Cancel of its own, and holds unsaved edits
      with `useUnsavedChanges(dirty)`: every in-app link asks first in one
      leave bar, and the browser asks before the tab closes.
    - **Labels**: "+ New …", "Modify", "Save", "Cancel" (a read-only
      modal: "Close"), "Submit for approval", "Print", "Delete". Never
      btn-ok, never btn-sm in a header. A button that duplicates another
      way to the same place, or leads somewhere that no longer fits, is
      removed — never the only way to perform an action, which moves into
      ⋯ instead.
    - **Two button sizes, one per place** (2026-10-10, the owner's call:
      "make the button sizes uniform in all cards"): the page's `.btn`
      (`--btn-h`, 35 tall, `--fs-base`) on a `.page-head`, a `RecordHeader`,
      a page editor's Save (`.qe-actions`, `.qe-foot`, `.page-foot`), the
      confirm bar and a modal; the card's `.btn-sm` (`--btn-h-sm`, 29 tall,
      `--fs-sm`) everywhere INSIDE a card — its head, its body, its foot
      (`.card-foot`, `.panel-foot`), a table cell, a list toolbar, a
      calendar's own toolbar, the pager. Both are fixed boxes, so a flex
      parent cannot stretch one against a taller sibling and a card's 13pt
      body cannot shrink one; `.btn-icon` is the same box square (the ⋯ in
      a record head is a 35 square). `ExportButton` takes `small` inside a
      card. The clock's `clock-btn` is the one deliberately bigger button;
      the scope-switch pills and the calendar grid's own controls are not
      buttons in this sense.
    - **One table row** (2026-10-10, the owner's call: "make the table row
      spacing uniform in all cards"): every `table.data` row is at least
      `--row-h` (56 — "Table row height" in Modify layout), its cells
      padded 8 × 12 and centred vertically, 13px at 1.4. A line of text, a
      status pill, a `.btn-sm`, a title over its caption or a 38px text box
      all make the same row; before, the same table read 45, 48, 54, 61 or
      65 depending on what the first cell held. A cell whose content really
      runs longer (a description, a stack of three) still grows — that is
      content, not spacing — and a line table whose descriptions run long
      (`.qe-lines`, `.quote-lines`, `.meeting-invitees`)
      keeps `vertical-align: top` by its own rule. The head is 41 on every
      table (the list's tick box is a block, so it no longer takes the
      line's descender room with it); a select pads 9 × 12 so it is the
      text box's 38 and not 40. Never give a module's cells a padding or a
      row height of their own.
    - **One text box** (2026-10-10, the owner's call: "make the form input
      sizes uniform in all cards"): every text box and select is
      `--field-h` tall (38 — "Text box height" in Modify layout) at
      `--fs-md`, padded sideways only, so a date, a time, a search box or a
      select — each with its own idea of content height — is the same box
      as a text box, in a card, a modal, a table cell or a list toolbar
      alike. Before: 38 in most cards, 39 at 14pt in a list's search, 37 at
      12pt in the pager, 36 and 28 in the quotation editor, 40 for a date,
      42 for a time, 11pt on the forecast. A textarea is as tall as its
      rows and takes the same type. The quotation editor's line boxes pad
      8 sideways instead of 12 (the quantity and price boxes are narrow),
      and the Ctrl+K palette's box is deliberately bigger; nothing else
      sets a control's height, padding or type of its own.

20. **One way to pick, one way to state a fact** (2026-10-09, rule 19's
    content half: the editors of every module read alike, not only their
    buttons).
    - **A person** (a login): `components/People.tsx` — `usePeople(holding)`
      / `loadPeople(holding)` is the ONE fetch of `/users/lookup`, cached a
      minute per holding key, so ten forms asking for project managers make
      one request; `PersonSelect` is the one single-person control (a native
      select grouped by department, "— none —" unless required, `current`
      keeping someone on the record who has since left the list, `self`
      marking the viewer's row "(you)"); several people are `PeoplePicker`
      fed by `toPerson()`. Never a hand-written
      `/users/lookup` fetch or a `<select>` of users — verify-foundation reads
      the source and fails on one. `/employees/lookup` (an employee, who may
      have no login) is another list and keeps its own pickers.
    - **A customer**: `CustomerPicker` wherever a form picks one, unless the
      choice is deliberately narrower (a job's customer is its costing's; a
      requestor without `gops.customers.view_all` picks from the job-order or
      CAD form's own options). "Add as a new customer" is offered only to a
      `gops.customers.create` holder and where the form allows it
      (`allowCreate` — not on Modify of a registered machine). The lead form
      keeps its own lookup: its text is the lead's company name, saved
      whether or not a customer is linked.
    - **A supplier** (2026-10-10, the owner's call: "separate Customer to
      Supplier"): `SupplierPicker` (`components/SupplierPicker.tsx`), the
      customer picker's twin on `GET /suppliers/lookup?q=` — the purchase
      order, the canvass's "+ Add supplier" (`exclude` keeps the ones already
      asked off the list), the supplier bill, the item master's preferred
      supplier and "+ New partner › An existing supplier". "Add … as a new
      supplier" files one by name through the ordinary `POST /suppliers` for
      a `gchain.suppliers.create` holder; `disabled` shows a supplier the
      document has decided (an order from an awarded canvass, a bill on an
      order). The quotation editor's provider cell stays its own narrower
      list (`/quotations/providers`, readable by sales without the supplier
      right). The seeded `finance` and `accounting` roles hold
      `gchain.suppliers.view_all`, or the bill form could name nobody.
      **Both pickers say why nothing is listed** — "could not be listed"
      when the lookup failed, "no … matches" once it answered — and offer
      the quick-add only after the lookup has answered for what was typed.
    - **A contact person** (2026-10-12, the owner's call: "allow to add
      contact person; if it's not on the database allow also add"):
      `ContactPicker` (`components/ContactPicker.tsx`) on the quotation
      editor, its Modify page and the sales order editor — the chosen
      customer's contacts as it is typed, and **add "X" as a new contact**
      for a `gops.customers.edit_all` holder, which opens a panel under the
      box (name, position, mobile, email — never a dialog) and files them
      through the ordinary `POST /customers/:id/contacts`. That route
      refuses a name the customer already has (trimmed, single-spaced,
      case-blind; 409), under a lock on the customer's row. Under the box,
      the contact's number and email — what the Attention line prints
      (`Mobile: {{contact.mobile}} | Email: {{contact.email}}` under
      `Attention:` on both standard layouts; `contact.mobile` is the
      mobile, else the phone; a saved layout keeps its own boxes).
      `ContactSelect` is gone.
    - **Every text box of the two editors remembers** (2026-10-12, the
      owner's call: "in all of the input, even description, allow memory
      suggestion of previous input"): `MemoryInput` (`components/
      MemoryInput.tsx`, `multiline` for a textarea, a `fieldControl`) asks
      `GET /quotations/suggest/fields?field=` (brand, productType, subject,
      delivery, paymentTerms, terms, notes, lostReason, description, unit)
      or `GET /sales-orders/suggest/fields?field=` (comment, paymentMethod,
      description, unit) — values only, from documents the caller may
      read, newest first (Brand and Product type alphabetical), each text
      once case- and space-blind, the very text typed never offered back
      (`shared/memory.ts`); an unknown field is a 400. A description under
      the line's brand, product type or part number comes first. Numbers,
      dates, money, PR No. and PO No. never remember. Inside the line
      table a suggestion list opens IN the cell (`.qe-table-wrap
      .lookup-menu`), because the table scrolls sideways and would cut a
      floating one off.
    - **All three are `fieldControl`s**, like `NumberInput`: inside a `Field` the
      label, the hint and the error reach the control, and a control marked
      `required` puts the asterisk on its label.
    - **Read-only facts**: `<dl className="kv">` with dt/dd pairs — the
      quotation page's look: the label in a 10rem column beside its value,
      one size for both, the label told apart by weight, stacked on a phone.
      `.m-details`, `.qd-row`, `.cs-fact`, `.sales-row` and `.act-rows` wrap
      their pairs differently and share the same rules in `styles.css`; no
      new pattern. A section inside a form is headed `.svc-subhead` (or
      `.m-section-head`, the same look).
    - **Forms**: a page editor puts labels BESIDE values (`.qe-rows`, SCORO's
      way); a modal puts them above (`Field`, `.grid-2`) so it stays narrow.
    - **Every record has a page at `/:id`**; a modal is for a form. Payments
      were the last record opened as a modal over their list: `/g-fin/
      payments/:id` (readable with payments, A/R or A/P view rights, as the
      API allows; Mark cleared, and Delete in ⋯ for a delete right), and an
      old `?payment=` link redirects there.

## Purchasing for the office budget (2026-11-27)

Help tickets GT-HT-2026-0043 and 0045 ("please add yearly budget/overheads as
project for admin requests"), the owner's call: a purchase request for an
office budget line. It REVERSES "Purchasing never goes to an office line" for
purchases made FOR the office; goods bought for stock or a project still
never charge one.

- **`PurchaseKind.OFFICE`**: no project, warehouse, sales order or quotation.
  Every LINE names its office budget line
  (`PurchaseRequestItem.officeBudgetLineId`, checked open by
  `checkOfficeLines()` in `shared/officePurchases.ts`; a line already
  carrying a closed one keeps it). Submit refuses a line without one, the
  single-line add route refuses office requests, and a request moved to
  another kind loses its lines' office lines. Services are allowed.
- **The route** is the seeded optional "Purchase Request — office budget
  (superior, finance manager)" (`OFFICE_PURCHASE_OPTION`, picked by
  `stockRequestRoute('OFFICE')`; `standIns`, no `preparerSigns`): the
  requester's superior (else the Finance Manager), then the Finance Manager.
  Switched off, it falls back to the standard route.
- **The order** takes the kind and each line's office line from its request
  line (`fromRequestItem`, `checkPoLines`; a line added on the order takes
  the first request line's). A batch order takes office requests together.
- **The Incoming** receives it for OFFICE USE: no warehouse (`landing`
  null), no new item asked for, nothing shelved, no job cost.
- **The office monitor reads it** (`officePurchaseFigures()`, added in
  `officeFigures()`): a pending request is requested at its declared
  estimate; an approved one is cash out for what is not yet received, at the
  declared estimate; what the Incoming received is actual at the cost it came
  in at. An order line with no request counts at its own price. A supplier
  bill against the order charges no office line, so nothing counts twice.
  `officeDocuments()` lists the requests and orders, `officeLineUse()`
  counts their lines (a line in use is closed, never removed).
- **The web**: the requisition page's Kind "For the office budget (admin
  and overheads)" — an "Office budget line" default above the lines, each
  line's own picker in the Budget line column ("— as above —"), no
  warehouse; the request page names each line's office line; the order and
  the Incoming say it is for the office.
- verify-chain pins it.
- **A purchase order with NO request may be for the office budget too**
  (2026-11-28, the owner's call: "allow allocation for office budget if not
  related to project or quotation or sales order"). `POST /purchase-orders
  { office: true, lines }` — no request, project, warehouse, sales order or
  quotation beside it (a 400), every line naming its `officeBudgetLineId`
  (`checkPoLines` → `checkOfficeLines`); kind OFFICE. `PUT /:id/sheet
  { office: true }` re-targets a standalone draft the same way. Nothing new
  downstream: the Incoming receives it for office use, and
  `officePurchaseFigures()` already reads an order line with no request —
  requested while the order waits for approval, cash out once issued (at its
  price in pesos), actual once received. The order takes the ordinary
  purchase order route. The editor's "For" gains **The office budget (admin
  and overheads)**: an "Office budget line" default with its advice, and each
  line's own picker ("— as above —"); `GET /purchase-orders/:id` sends each
  line's `officeBudgetLine`, which the order page shows in the Budget line
  column. verify-chain pins it (495).

## The reimbursement page's lines, the CEO's own money, and back to draft (2026-11-26)

The owner's five on the reimbursement, and "on return or reject don't make
them start from scratch".

- **Lines**: "+ Add line" always adds one (it used to drop blank lines first,
  so only one blank could stand) and "+ Add 5 lines" five, each taking the
  last line's date; each line has a grip (drag it, or arrow keys on it) and
  ⧉ Duplicate beside ✕ (`ClaimEditor.tsx`). The Company / store, Item and
  Kind boxes are `MemoryInput`s on `GET /expense-claims/suggest/fields?field=
  vendor|description|category` (above `/:id`, the claims the caller may read).
- **The CEO / President's own money document goes to finance alone**:
  `withCeoRule(ctx, requesterId)` in `shared/approvals.ts` sets `ctx.ceoOwn`
  for a money document whose requester holds `ceo`, and `stepApplies` then
  passes over every SUPERVISOR, PROJECT_MANAGER(S) and HR step and every ROLE
  step naming `CEO_PASSES_ROLES` (Team Leader, Technical / Sales / Aftermarket
  Manager, Back Support, Cost Controller, CEO, Executive). His reimbursement,
  budget request and cash advance go Finance Checker › Finance Manager; a
  liquidation Accounting staff › Accounting Manager › Finance Manager. Read at
  route preview, submit, act, history and the paper's slots; a request he
  submitted before waits on a step that no longer applies — Approval Health
  says to pull it back and submit again.
- **Returned or rejected, a reimbursement, cash advance or budget / travel
  request goes back to DRAFT** (`settleExpense`, `settleAdvance`,
  `settleBudgetRequest`), its lines kept and the approver's word on the page
  (`DecisionNote`); only a cancel closes it. REJECTED stays for what was
  closed before.

## The money routes without the CEO (2026-11-26)

The owner's call: "they don't want Carter Gasiong to approve budget request,
particular in BOSS", with the routes his people asked for and his answers
(BOSS staff who report to the CEO go to Dina; Dina's own stay Carter's; the
project's Technical Manager still agrees where a project is charged; the cash
advance takes the reimbursement's route). `shared/moneyRoutes.ts`.

- **The routes** (`workflowSeeds.ts`; the routes before are RETIRED, a
  document pending on one finishes on it). No CEO / President step and no
  amount band on any of them:
  - Budget request: Team Leader › Project budget agreed › Admin Back Support ›
    Cost Controller › Finance Checker › Finance Manager.
  - Reimbursement: Team Leader › Project budget agreed › Cost Controller ›
    Finance Checker › Finance Manager.
  - **Liquidation**: Team Leader › Accounting staff (Accounting Clerk, or
    Accountant) › Accounting Manager › Finance Manager.
  - Cash advance: Team Leader › Cost Controller › Finance Checker › Finance
    Manager.
  - Travel request: its four steps at any amount (the over-₱100,000 CEO
    route retired).
- **A liquidation is still an `expense` claim** (one table, one approval
  panel); its route is the second `expense` workflow, `optionLabel`
  "Liquidation" — the stock request's pattern. `claimRouteOption(claim)`
  gives its id for a claim naming an advance or a budget request; the
  submit, the draft paper's slots and `GET /expense-claims/route`
  (`?liquidation=true` for a new one, the claim editor sends it) pass it.
  Switched off or relabelled, a liquidation takes the reimbursement route.
- **The Finance Checker** (`finance_checker`, rank 4) is the "Erwen" step:
  Finance Clerk has two holders. `applyMoneyRoutes()` (the seed, after the
  chart's roles — which delete any role they do not list on a fresh install)
  makes the role, points every ROLE step named "Finance Checker" with no role
  at it (every deploy), and gives it ONCE to the login named Erwen … Cabal
  (`seed.moneyRoutes20261126`). Admin › Users moves it after that.
- **BOSS staff's money steps never land on the CEO** (`notTheCeo`,
  `bossInsteadOfCeo` in `shared/approvals.ts`, money documents only, a
  document for another team excluded). A requester holding no team-managing
  role (`TEAM_MANAGING_ROLES`: Team Leader, Technical, Sales, Aftermarket
  Manager) whose Team Leader step resolves to CEO holders alone — BOSS sits
  on SIT, whose Team Leader is the CEO, or reports to him directly — goes to
  their "Reports to" when that is not the CEO (a CAD Operator to the Design
  Supervisor), else to the Finance Manager; the same for a step they hold
  themselves that would go up to the CEO (the Cost Controller's own claim,
  the Accounting Manager's own liquidation). With no other Finance Manager —
  Dina's own — it stays the CEO's, whose one Approve also signs her Finance
  Manager step. A Team Leader's own documents (Rene Rose's) still go to the
  CEO.
- verify-finance pins the routes, the liquidation's, the BOSS rule and the
  Cost Controller's own claim (504); verify-delivery the budget request and
  liquidation walks (239).

## The overtime Excel report (2026-11-27)

The owner's question: "where can I extract the overtime in Excel". Overtime ›
⋯ › **Excel report**: `GET /overtime/report` (above `/:id`, the list's own
`overtimeListWhere` and access, not paged, 20,000 at most, audited EXPORTED)
and the .xlsx written in the browser by `lib/spreadsheetWrite.ts`, the
attendance report's way. One row per filing: number, date, employee, team,
stage (the screen's words), planned and actual times and hours, reason,
variance note, project, budget line, the sales order or quotation referenced,
the cost charged (never the rate or premium), filed on, **Authorised by** (the
`overtime_prior` request's signers) and **Approved by** (the
`overtime_request`'s), and when it was charged. The list gained a **Dates**
filter (`from` / `to`), which the report and the paper follow.

## The owner's G-HR batch of 2026-11-13 — push 1

- **Overtime is charged where the SUPERIOR says.** The filing form's project
  and budget line are optional ("the person you report to sets or corrects
  it"); a project named without a budget line goes to Labor (`laborCategoryId()`,
  code LAB). `POST /overtime/:id/allocate { jobId, costCategoryId,
  salesOrderId, quotationId }` — at most one — by `mayAllocateOvertime()`: the
  employee's "Reports to", whoever decides or decided its approval, Edit All
  or a super admin, never the employee alone, not on a cancelled or rejected
  one. `OvertimeRequest.salesOrderId` / `quotationId` are REFERENCE only (only
  a project has a cost ledger); `allocatedById` / `allocatedAt` say who set
  it. On an APPROVED filing the posted cost is reversed by negative INCURRED
  rows and posted again at the new project at the approved `amount`. The
  record's "Charged to" card has the panel (`AllocatePanel`), fed by `GET
  /overtime/allocation-options` (open projects, budget lines, sales orders,
  live quotations; above `/:id`). verify-hr pins it.
- **My attendance issues** (`GET /my-records/issues?days=`, 60 by default,
  120 at most, the caller's own): the daily time record's rule (`dtrDay`)
  over the span — its own day list, `daysOf` stops at 62 — keeping a late
  clock-in, a missed clock-out (an open day before today) and an absence,
  newest first, each with its latest Attendance Correction and the step it
  waits on. The card (`pages/hr/AttendanceIssues.tsx`) sits on Clock In/Out
  and My Records; "Request adjustment" opens `/g-hr/attendance-corrections?new=1&date=`.
  The menu entry reads **Time Appeals** (the key and path unchanged).
- **201 File documents**: attachments on `employee_201` (the employee's id) —
  read and written by `ghr.employees.edit_all` (HR Officer, HR Manager),
  read by the employee's own login (My Records › 201 File), nobody else;
  deleted with the employee. The employee record's **201 File** tab.
- **The charts in G-HR**: `ghr.org_chart` and `ghr.hierarchy_chart`
  (`view_all`), G-HR › People › Organizational Chart / Hierarchy Chart
  (`pages/hr/Charts.tsx`): `OrgChart readOnly` — the slim `GET
  /users/org-chart` (name, title, roles with level, team, picture, "Reports
  to"; no email or right; above `/:id`), cards that open nothing.
  `/roles/chart` takes the chart keys too. `splitBorrowedRights()`
  (`org-charts`) gave both, once, to whoever holds My Records — every employee.
- **Hiring's flow**: `HiringFlow` (Man power request approved › Applicants ›
  Exam › Interview › Contract approved › Signed by both › Hired) on the
  request, the applicant and the contract. The add-applicant form says when
  no request is approved and links to `/g-hr/hiring/mpr?new=1`, which opens
  the form. **"Mark signed" needs the scan signed by both parties** on its
  own card, `employment_contract_signed` (written only while APPROVED by
  whoever may change the contract) — a 400 otherwise; the hire copies it
  into the employee's 201 file (`employee_201`). verify-hr pins both.

## The owner's G-HR batch of 2026-11-13 — push 2: assets on one slip

- **Several assets go out on ONE slip, acknowledged by the holder** (the
  owner's call: "issuance of tools can be list … they have to acknowledge,
  and a PDF document stored on asset management linking to who acknowledged
  it"). `AssetSlip` (numbering `asset_slip`, GT-AIS-2026-0001; the employee,
  the issuer, condition, remarks, `acknowledgedAt` / `acknowledgedById`,
  `pdfAttachmentId`) groups `AssetIssuance` rows by `slipId` — each asset is
  still issued and RETURNED on its own record. `POST /assets/issue-batch {
  employeeId, assetIds, issuedOn?, conditionOut?, remarks? }` (Edit, each
  asset AVAILABLE and the caller's to issue, claimed one by one in one
  transaction; the holder's bell links the slip). `POST
  /assets/slips/:id/acknowledge` — the holder's own login alone, once (a
  conditional claim, a second is a 409); the slip's PDF (`slipPdf()`: every
  asset, Issued by, "Received and acknowledged by" with the date and time as
  the digital signature) is then filed as an attachment on `asset_slip`
  (written by nobody through the generic routes), the issuer told. `GET
  /assets/slips` (HR every slip, else one's own; `?pending=true`), `/:id`,
  `/:id/pdf`, all above `/:id`. The web: "Issue several…" and the bulk
  "Issue the available ones together" on Asset Management
  (`IssueBatchModal`, a searchable `TickPicker` of available assets),
  **Issuance Slips** (`/g-hr/assets/slips`, Awaiting acknowledgement), the
  slip page (`/g-hr/assets/slips/:id`, no Guard — the holder reads it;
  Acknowledge receipt, Print, the filed PDF), and the slip number on the
  asset's history and the employee's Assets tab. verify-hr pins it.

## The owner's G-HR batch of 2026-11-13 — push 3: the Employment Examination online

- **Entrance Exam is "Employment Examination"** (the menu label and the
  pages; the key `ghr.entrance_exams`, the path and the audit type stay).
  Each exam has QUESTIONS (`ExamQuestion`: CHOICE with `choices` and
  `correctIndex`, scored at once, or WRITTEN, scored by HR; `points`; one
  answered is switched off, never deleted) and a `timeLimitMinutes`, edited
  on its own page `/g-hr/hiring/exams/:id` (`pages/hr/ExamQuestions.tsx`;
  `GET/PUT /hiring/exams/:id/questions`, replaced whole, the PUT behind the
  catalogue's Edit). `routes/employmentExams.ts`.
- **An applicant answers on their phone with NO login**: on the applicant's
  page, **Online exam** › tick exams › "Issue exam link" (`POST
  /hiring/candidates/:id/exam-link`) makes an `ExamSitting` — one link for
  every exam ticked, taken one after another on ONE countdown (their minutes
  added), open 7 days. The link is `APP_URL/exam#t=<token>` (32 random bytes
  in the #fragment — never sent to a server or a log; only its SHA-256 is
  kept) shown ONCE with its QR: `lib/qrCode.ts` draws it from
  **qrcode-generator 1.4.4, vendored in `web/public/qrcode/`** (README.txt:
  the build and its integrity). The page `/exam` (`pages/PublicExam.tsx`, a
  `SIGNED_OUT_PAGES` entry) posts the token in the BODY of `POST
  /api/public/exam/{view,start,answers,submit}` (no `authenticate`; 60
  requests a minute and 10 wrong tokens an hour per visitor, read from
  Cloudflare's `cf-connecting-ip`). Start is once (claimed on ISSUED); the
  paper never carries the correct answers; answers save as they are given;
  Submit — or the clock, the page submitting at zero, else `sweep()` on the
  next read past the deadline + 30 s — closes it for good (`finalize()`:
  every choice scored by its key, a blank 0, a written answer waits).
  HR scores the written answers on the applicant's page (`POST
  /hiring/sittings/:id/score`, never over a question's worth); once every
  answer is scored the sitting is SCORED and each exam's score — points
  earned over points possible, out of the exam's maximum — is written to the
  applicant as an `ExamResult`, the same as a score typed by hand (which
  stays possible for a paper exam). An unused link is cancelled. The trail
  never carries a score. verify-hr pins it.

## The owner's G-HR batch of 2026-11-13 — push 4: evaluation runs

- **HR evaluates a batch, evaluators answer, a report ranks them**
  (`ghr.evaluation_runs`, view_all / create / edit_all — given once by
  `splitBorrowedRights()` (`evaluation-runs`) to whoever held Employees ›
  Edit All; G-HR › People › **Evaluation Runs**, `/g-hr/evaluation-runs`,
  `routes/evaluationRuns.ts`, `pages/hr/EvaluationRuns.tsx`, numbering
  `evaluation_run` GT-EVR-2026-0001). Apart from the regularisation
  evaluation (that one is a routed document). `EvaluationRun` (DRAFT → OPEN →
  CLOSED, `releasedAt`) holds its QUESTIONS (`EvaluationRunQuestion`: RATING
  1–5 with a weight, or COMMENT), its PEOPLE (`EvaluationRunTarget`, any
  employee) and per person their EVALUATORS (`EvaluationRunAssignment`, a
  login and a role word — Superior, Trainer, Peer …; nobody evaluates
  themselves). A draft is saved whole (`PUT /:id`); **Open** fixes it and
  tells each evaluator (bell + My Work, `evaluationRunWork()`); **Remind**
  tells those still to answer, once a day at most; **Close** / **Reopen**;
  **Release** (closed only, once) lets each person read THEIR OWN result
  (`GET /:id/my-result`: averages and comments, never an evaluator's name);
  a draft alone is deleted. The evaluator's page `/answer/:assignmentId` and
  the person's `/result/:runId` have no web Guard — the API opens an
  assignment to its evaluator alone (404 otherwise). Save leaves ratings
  blank; Submit needs every rating, once. **The report** (`runReport()`): per
  question the mean of the ratings given, a person's overall the
  weight-averaged means, to two decimals, ranked; who is still to answer;
  `report.csv` and `report.pdf`. Ratings never reach the audit trail.
  verify-hr pins it.

## Money In, one tab at a time; EWT on collections (2026-11-13)

The owner's calls: "show in separate column status and value of uncollected
EWT (paid once collected, attached file for scanned) under Collection";
"editable for access for Credit and Collection, Accounts Payable and Finance
Manager"; "once reserve invoice it should move to Accounts Receivable then
move to Collection — one tab at a time"; and, Accounts Receivable now holding
the SCORO import, its invoices "editable", amounts included.

- **One tab at a time**: `stage=open|closed` is a declared filter on both
  lists and each opens on `defaultFilters={{ stage: 'open' }}` (a bare visit
  only, rule 16; the chip removed shows everything; an unknown stage a 400).
  Invoice Requests: open = DRAFT, PENDING_APPROVAL (an approved request is its
  invoice's; the cards still count under everything but status and stage).
  Accounts Receivable: open = DRAFT, ISSUED, PARTIALLY_PAID — a paid invoice
  is its collection's, under Collections; a cancelled one is history.
- **The EWT of a collection is `collectionEwt()`** (routes/finance.ts), never
  stored: per invoice it settles, the EWT the collection states
  (`ewtWithheld`), else — where no collection of that invoice states one
  (`ewtAsBilled` null) — the invoice's EWT × the collection's amount over its
  net collectible. `EWT_ON_COLLECTION` is the same rule as a where. Status
  **Uncollected** until the BIR 2307 is recorded, **Paid** after, none where
  nothing was withheld. Every payment leaves the API with `ewt: { amount,
  status }`. Collections gains the EWT and EWT status columns, the `?ewt=
  uncollected|paid|none` filter, the **EWT uncollected** card
  (`summary.ewtUncollected`: G-CORE's collections; SCORO's counted apart,
  `LIVE_MONEY`'s rule) and both columns on its paper (landscape).
- **Recording it**: `Payment.ewtCertificateNo / At / ById / RecordedAt`.
  The scan goes first — an attachment on `payment_ewt` (the payment's id;
  read as the payment, written by `gfin.ar.create` / `edit_all` and only
  while unrecorded) — then `POST /payments/:id/ewt-certificate { receivedOn?,
  certificateNo? }`: a 400 without a scan, on a collection that withheld
  nothing, on a day to come or before the collection; claimed once (409).
  `DELETE /payments/:id/ewt-certificate` (`gfin.ar.edit_all`) takes the record
  and its scan off. The collection page's "EWT certificate (BIR 2307)" card
  and "Scanned certificate" card; ⋯ "Take off EWT certificate". The invoice's
  own older `PATCH /invoices/:id/certificate` stays as it was.
- **An issued invoice is corrected**: `PUT /invoices/:id/amend` (Edit on A/R;
  ISSUED, PARTIALLY_PAID or PAID; claimed on `updatedAt`, `version` a 409) —
  its DETAILS on any invoice: invoice no., countered date, terms (the expected
  collection follows), PO reference, notes and the withholding rate (EWT again
  on its gross; refused once a collection states the EWT). Its AMOUNTS —
  invoice date, lines, VAT rate — only on an invoice the SCORO import brought
  across (`importedFrom`) and only while no collection recorded in G-CORE
  settles it (`amountsCorrectable()`; SCORO's own history collection does not
  count); the sales order's "left to invoice" is not asked. Never less
  collectible than was collected; the status is `refreshSettlement`'s. `GET
  /invoices/:id` sends `canAmend` and `amounts: { ok, why }`; the page's
  Modify opens `AmendPanel` in the page. An invoice raised in G-CORE with a
  wrong amount is still cancelled and raised again.
- **Access**: `applyMoneyInAccess()` (`shared/finAccess.ts`, the seed, once,
  `seed.moneyInAccess20261113`) gave `credit_collection`, `finance` (Account
  Payable Officer) and `finance_manager` every Accounts Receivable box but
  Delete, and Collections' view. Delete stays Admin › Roles' to give.
- verify-finance pins it (492 checks in all).

## The delete rule (2026-11-13)

The owner's call: "make all the Delete function only by the one who created
it or the System Administrator; but first pull it back to draft" — his
answers: a draft or a cancelled document; the super admin only (never Edit
All / Manage All on somebody else's); documents, not masters. It REPLACES
every "its raiser or edit_all" wording on a document's DELETE above.

- **WHO is one function**: `mayDeleteDocument(me, creatorId)` /
  `assertMayDelete(me, creatorId, what)` in `api/src/http/kit.ts` — the
  creator or a super admin, a 403 "Only whoever created X, or the System
  Administrator, deletes it". The route's delete permission key is still
  required of the creator (Manage Own carries it). The web's twin is
  `mayDelete(creatorId)` on `useAuth()`. Every `canDelete` flag the API
  sends reads the same function. verify-foundation fails when fewer than
  twenty route files ask it.
- **The creator is**: `requestedById` (purchase request, budget request,
  CAD J.O., commission, invoice request, job order, Service JO, man power
  request, attendance correction, borrow slip), `ownerId` (quotation, sales
  order, costing), `createdById` (invoice, purchase order, canvass, memo,
  project — else its manager where none is on file), `preparedById` (RFQ,
  pull-out slip, progress report and billing, employment contract),
  `claimedById` (reimbursement), `receivedById` (incoming), `issuedById`
  (outgoing), `uploadedById` (Request for Approval).
- **The STATE stays each route's**: a draft or a cancelled one (rejected too
  where it was); a pending or approved document is pulled back to draft
  first. Three now also take a DRAFT (they took only a cancelled one): the
  reimbursement, the job order and the Service JO. A costing is deleted only
  as a DRAFT (a final one is pulled back first). A canvass and a project
  have no draft and stay cancelled-only. What stands on a document (money,
  goods, a later document) still refuses, as before.
- **Not covered, on purpose**: masters and reference lists (customers,
  suppliers, items, employees, categories), leads, calendar activities,
  meetings, training sessions, payments, and the two "sample" purges.

## The working screens' dress (2026-11-17)

The owner's call: "improve the user interface" — Tabler as the first guide,
the logo's colours `#A020EF` and `#13BA12`; he compared five styles on
localhost and kept the fifth (a mix of two), then "all the table uniform".

- **Two files, imported LAST in `main.tsx`, every rule scoped to
  `[data-theme='day']`** — the working screens; the launcher and sign-in keep
  their look. `styles/tabler.css` holds the colours and the type system,
  `styles/dress.css` the shapes. Neither sets spacing, heights or layout:
  those stay the tokens' (rules 11 and 19). A module's stylesheet still holds
  only what its screens add.
- **Colours**: `--brand-purple` #A020EF (also `--magenta`) is what you ACT on
  — the primary button, the open tab, links, focus; `--brand-green` #13BA12
  is for FILLS only (2.6:1 on white), and `--neon` / `--ok` are #0C8A0B, the
  same green where it is TEXT (4.6:1).
- **One type system** — Inter everywhere (`.mono` is Inter with tabular
  figures on these screens; Orbitron only on the wordmark): a LABEL beside or
  over a value is 13px, 500, `--muted`, sentence case (`.field > label`,
  `.field-label-text`, `.section-label`, a `.kv` dt); a HEADER over a group
  (table head, `.kpi-label`, `.nav-group`) is 11px, 600, capitals, 0.04em; a
  CAPTION is 12px `--faint`. Never write a label in literal capitals.
- **The dress**: a deep purple sidebar (`--side-bg`) with a green edge on the
  open section, a lavender page, round borderless cards whose title sits on a
  ruled bar, pill tabs and buttons, a gradient primary button, big stat
  figures coloured by their tone, a solid green `.badge.ok`.
- **One table look**: every table's THEAD is the dark purple band (#3a1560)
  with light capitals and rounded top corners; rows are ruled, faintly
  striped, tinted on hover. The rule names `thead`, so a row's own `th` (a
  matrix's first column, a foot's total) stays ordinary text. Tables that are
  not `table.data` (the Gantt, the permission matrix, the discount
  calculator) are named in that rule — add a new one there, never give a
  module's table a head of its own.
- My Account's Details card is a `<dl className="kv">` (rule 20).

## The uniform list layout, and pickers you type in (2026-11-18)

The owner's calls, module by module on localhost: "apply the same layout" to
Sales, Project Management, Aftermarket, G-CHAIN, G-FIN, G-HR and Admin, then
"make all the search bar type then suggested … if none appear a suggestion to
create one, popup window so it will retain on the page".

- **A list screen has no big title**: `<h1 className="visually-hidden">` keeps
  it for screen readers; "+ New …" is FIRST on the toolbar; **Print** is a
  visible button at the right, then ⋯; **no Export CSV** (`printButton`,
  `exportable={false}` on `DataList`). A view switch (List / Cards, List /
  Month) sits in `actions` after the New button; a page that is not a
  DataList puts its New button in `<div className="list-toolbar">`. Stat
  cards are centred. **Settings pages, dashboards and every overview keep
  their title** (G-OPS / G-CHAIN / G-FIN / Aftermarket Overview, HR
  Dashboard). The Projects list no longer links the five hidden registers —
  they are tabs inside a project. `clearListLayoutNudges()`
  (`shared/listLayoutNudges.ts`, the seed, once,
  `seed.listLayoutNudges20261117`) removed the Modify-layout nudges made for
  the old layout on those screens. `docs/UI-STYLE.md` is the style written
  down for another G-Core app.
- **`SearchSelect` (`components/SearchSelect.tsx`) is the select you type
  in**: a drop-in for a native `<select>` that picks a RECORD — the same
  `<option>` / `<optgroup>` children, `value`, and `onChange({ target: {
  value } })` — typing narrows the list (case- and space-blind), arrows and
  Enter pick, Escape puts the choice back; a `fieldControl`. `PersonSelect`
  renders through it, and so do the record dropdowns of the forms (projects,
  warehouses, sales orders, quotations, costings, sites, contacts, machines,
  contracts, courses, employees, candidates, positions, roles,
  sub-industries, invoices, office budget lines). Short fixed lists (status,
  type, year, currency, tax, team, budget line) stay native selects. A new
  record dropdown is a `SearchSelect`.
- **"+ New …" opens the record's own New form in a popup**
  (`components/CreatePopup.tsx`, lazy-loaded, portalled to `document.body`),
  the typed name filled in (`presetName` on the form), the saved record
  picked: `CustomerPicker` and `SupplierPicker` (the full `CustomerForm` /
  `SupplierForm`, replacing the add-by-name-alone), `createKind="warehouse"`
  and `createKind="contact"` (+ `createCustomerId`) on a `SearchSelect`, and
  "+ New item" in `ItemCell` (purchase request and order lines,
  `NewItemPopup`). Offered only to whoever holds the create right
  (`CREATE_RIGHT`); a record made this way is listed in the box that made it
  before the page refetches. Not on Incoming lines (a typed item is filed at
  save) nor on lines that list only what a shelf holds.
- (The eight foundation failures and the sales stop once noted here were
  fixed on 2026-11-26 — see "The verify scripts on a live install".)

## The verify scripts on a live install (2026-11-26)

All twenty-three pass on the laptop (4,946 checks). The failures there were
the install, not the code — its administrator renamed every step "Approved
By" and re-routed documents, its roles hold more than the seed gives, and it
has real people on the teams — so the scripts no longer lean on any of it:

- **The SEEDED approval routes for the run**: the seed's routes live in
  `src/shared/workflowSeeds.ts` (moved out of prisma/seed.ts, which imports
  them), and `scripts/lib/routes.ts` — `seededRoutes()` after a script's first
  cleanup, `ownRoutesBack()` first thing in `cleanup()` — switches the
  install's routes off, puts a copy of each seeded route in their place
  (`createdById` `__verify_seeded_route__`), and switches them back on after,
  the ids parked in `approvalWorkflows.__verify__` so a run that dies is put
  right by the next. Nine scripts use it (foundation, finance, hr,
  aftermarket, sales, accounts, insights, insights-brief, pipeline). A check
  of a route reads its steps' role keys and kinds, never their names.
- **`rolesLike(prefix, keys, { real: false })`** gives a test user the seed's
  rights alone, without the install's role — for a check about what a role
  may NOT do (the laptop's HR Officer makes logins, its Project Engineer reads
  every advance and budget request, its Aftermarket Manager reads projects).
- **A team's real people are allowed for**: a Team Leader step may reach the
  install's own leader beside the script's; a test Back Support is given
  "Supports teams" for the team it decides for; a "key customers" list may be
  full of the install's bigger ones; a stuck approval is dated back so it is
  among the fifty oldest; the face re-derivation runs at a stricter threshold
  so a real enrolled face near the demo photo does not collide.
- **The source scans compare paths with forward slashes** and the two
  permission-level copies with line endings set aside, so a Windows checkout
  passes.
- **Two code fixes came with it**: the Insights overview and the brief send
  `budgetRequestsToRelease` (the working position subtracts it, and the
  figures shown did not add up without it — the brief's last G-FIN figure,
  so the CSV's earlier rows keep their places), and the pipeline report's
  sub-industry rows round their weighted value once, the remainder on the
  largest row, so the table adds up to the total to the centavo.

## Stock Availability, and a login for someone outside the company (2026-11-29)

The owner's call: "Gas Ion is the sister company of Gruntech; one employee
wants access to the inventory to check if there is available stock that can
be purchased from Gruntech" — his answers: "Company stock only, and
movement", and "they should see selling price also".

- **Stock Availability** — G-CHAIN › Warehouse, after Stock Movements
  (verify-foundation pins the strip): `gchain.stock_availability` (READ),
  `/g-chain/stock-availability`, `routes/stockAvailability.ts` at
  `/api/stock-availability`, `pages/chain/StockAvailability.tsx`. Read only,
  two views: the STOCK — every active, stocked item with what the COMPANY
  can hand over (`InventoryBalance` quantity less what is on loan, across
  warehouses; never a project's, a sales order's or a quotation's own goods)
  and its **selling price** (`Item.listPrice`, "Ask sales" where none) — and
  `?view=movements`, the company stock's movements (`jobId`, `salesOrderId`
  and `quotationId` all null) as When, Item, what happened (Received,
  Released, Lent out, Returned, Adjustment), In / out, Before, After.
  **Nothing here carries a cost, a stock value, a supplier, a customer, a
  document number, a warehouse or a colleague's name**: every query is a
  strict `select`, and verify-chain reads the response bytes for those keys.
  The stock list opens on In stock only (`defaultFilters`), its cards (In
  stock, Not in stock, With a selling price) counted under everything but
  that filter; a row opens its item's movements. Both views print
  (`GET /stock-availability/pdf`, `?view=movements`), audited
  `stock_availability` / `list`. Internal roles may hold the right too
  (sales reading the shelf without costs) — tick it on Admin › Roles.
- **The selling price is the item's**: the item form has a **Selling price**
  box again (`listPrice`, before VAT; the three list-price boxes went on
  2026-11-25, and the Odoo import never brought Odoo's Sales Price across),
  saved through the ordinary `PATCH /items/:id` by whoever manages items.
- **An outside login** — `User.isExternal`, `User.externalCompany`,
  `shared/externalLogins.ts`. The ONE login made without an employee record:
  `POST /users/external { name, email, company, phone? }`
  (`admin.users.create`; Admin › Users › ⋯ › "New outside login…"), invited
  like any login. `resolveUser` gives it exactly `EXTERNAL_RIGHT`
  (`gchain.stock_availability.view_all`) whatever roles its row carries,
  never super admin, no team. **The lock is in `authenticate`**
  (`externalMay()`): it may call `/api/auth/*`, `/api/stock-availability/*`,
  `/api/notifications`, its list's saved views, a print ticket, the company
  logo, and a stored file only when it is a product's picture or its own
  upload — everything else is a 403 "This login opens Stock Availability
  only", because most pickers and reference lists answer "anyone signed in"
  and anyone was always a colleague. A new route an outsider needs joins
  `OPEN_PREFIXES`; nothing else opens by itself. It is on no people picker
  (`/users/lookup`), chart or "tell everyone" greeting, and is not counted
  among logins with no employee (`?external=yes` lists them; the Users list
  badges "Outside login"). The web sends it to its one screen (`Routed` in
  `App.tsx`) and the Shell hides search and Help. Switch it off under Active
  when it is no longer needed.
- verify-chain pins the login, its one right, the refusals, the bytes, the
  cards and the papers.

## The Incoming Report of 2026-11-25

The owner's three: "Incoming Report product group, same with quotation
product group"; "Incoming Report — currency selection"; "without a purchase
order — Receive from (supplier could not be listed), some users can't see
this".

- **An item's PRODUCT GROUP is the quotation's list** (`Item.productGroup`,
  the group's name as a quotation line keeps it; the inventory category stays
  apart for the stock tiles). On the Incoming each line names it
  (`ReceivingItem.productGroup`, an ACTIVE `QuotationGroup` in the master's
  spelling — `activeGroupNames()` in routes/warehouse.ts, an unknown one a
  400): REQUIRED where the line files a new item (it replaced the category's
  requirement; the category is optional there now), changeable on an item
  that has one. `postReceiving` writes it onto the item once the report is
  RECEIVED (`writeLineGroups()`, an `item` UPDATED audit row), never at a
  draft's save. `/receivings/options` sends `groups`; the paper's Product
  group column prints it (else the category). The item master's form and
  list, and the inventory cards, show it.
- **A report has a CURRENCY for the costs TYPED on it**: `Receiving.currency`
  (PHP by default) and `exchangeRate` (pesos per unit — typed, else Company
  Settings › Exchange rates; a foreign one with neither is a 400). A typed
  unit cost — every line without an order, a cost typed over an order line —
  is in it; `unitCost` stores its PESO figure (to the centavo) and
  `ReceivingItem.typedUnitCost` the figure as typed. A blank order line keeps
  `receiptUnitCost()`'s rule. A peso correction (`restateReceiptLine`) clears
  `typedUnitCost`. The paper still prints no price.
- **The supplier picker opens to whoever fills a G-CHAIN or G-FIN form**:
  `GET /suppliers/lookup` takes `requireSupplierPicker` (`shared/pickers.ts`,
  `SUPPLIER_PICKER_KEYS`: any create / edit key in either module, or a
  supplier View key) — it needed Suppliers › View All, so a warehouse hand
  raising an Incoming without a PO read "Suppliers could not be listed".
- verify-chain pins all three. **It runs on the SEEDED routes, whatever the
  install's are** (2026-11-25): `setAsideOwnRoutes()` switches off every
  active `purchase_request` route but the seeded one (the laptop's
  administrator-made "cost controller, technical manager, team leader" was
  picked over it and the script crashed at its first approval), and where the
  pull-out slip's route is not the seeded shape (the laptop's was edited to
  two named people) switches it off and adds a throwaway `ZZCHAIN …` route of
  the seeded shape; `cleanup()` switches them back on and deletes the
  stand-in, the ids parked in `approvalWorkflows.__verify_chain__` so a run
  that dies is put right by the next. Its requisition submits pass the
  request's project (`jobId`), as the route does since 2026-11-19; the
  purchase order's route is checked by role key, and a step an install
  renamed "Approved By" is not read as a step heading on the paper. 458
  pass on the laptop.

## The inventory audit of 2026-11-25

The owner's eight ("Inventory Category … same as quotation product group; no
traceability of product movement; audit item modification; delete or
modification only by warehouse supervisor and his manager; audit reordering —
150 m minimum, 300 m reorder level, but the request is 600 m; purchase request
approver for automatic reordering …; purchase request by warehouse no delete;
inventory search, multiple, comma separated"), built on the defaults he
accepted. Where this section and an older one disagree, this one holds.

- **The product group is the inventory's ONE category.** The tiles over the
  list, the filter (`?group=` — a group's NAME, case-blind, or `none`), the
  column, the chart ("Stock value by product group"), the paper and G-CHAIN ›
  Reports' inventory tables read `Item.productGroup` (`groupWhere()`,
  `groupTileKey()`, `groupTiles()`): a tile per group that has items in the
  master's order, a group items still carry though off the list, then "No
  group". The old `ItemCategory` stays on the table, unread by Inventory and
  the Item Master (`?categoryId=` still narrows an old link; the Incoming
  keeps its optional category). Nothing maps a category to a group: the Odoo
  items have none until someone files them — Item Master's mass action **Set
  product group** (tick rows, the ordinary PATCH per row).
- **Several searches at once**: `shared/itemSearch.ts` — `searchTerms()`
  splits on commas (blanks and repeats dropped, twenty at most) and
  `itemSearchWhere()` lists an item matching ANY term in its name,
  description, part number, code, brand or product group. Inventory (company,
  project and sales order stock), the Item Master and their papers.
- **The reorder tops up to the MAXIMUM STOCK** (`Item.maxStock`, new):
  `reorderQuantity()` in `shared/reorder.ts` — maximum − available − on the
  way, the reorder level standing in where no maximum is set, one at least.
  It replaces "twice the level" (300 asked 600). Still triggered at the
  reorder level; the minimum only marks Critical. `checkLevels()` (create and
  PATCH): minimum ≤ reorder level ≤ maximum, wherever two are set.
- **The item form** lost Type, Category, Cost bucket and the three list-price
  boxes (never sent, so an item keeps what it has; a new item with no budget
  line takes Materials, `defaultCostCategory()`), and gained Maximum stock.
  **The stock card shows the item** — description, part number, product
  group, brand and the three levels: the card was never sent the
  description the list showed.
- **Who changes or deletes an item is `mayManageItems()`**
  (`shared/itemManagers.ts`): the Warehouse Officer (`warehouse_supervisor`),
  whoever they report to, the CEO / President, a super admin — the Outgoing
  raisers' rule — beside Item Master's Edit right, which alone changes nothing
  now. `PATCH` / `DELETE /items/:id` (delete was a super admin's alone; still
  only an item that never moved), the photo routes and a stock line's bin
  (`PATCH /inventory/balances/:id`) refuse anyone else
  (`ITEM_MANAGER_REFUSAL`); rows and the item send `canEdit` / `canDelete`,
  the inventory summary `canManageItems` (the card's pencil). ADDING an item
  stays with Create — an Incoming files new items.
- **A warehouse stock request is never deleted**: `DELETE
  /purchase-requests/:id` refuses a `STOCK_REPLENISHMENT` (400, "kept —
  cancel it with its reason"), at any status and for a super admin; the GET
  sends `canDelete` and `kept`.
- **The warehouse request's own route** (`shared/stockRequestRoute.ts`): a
  stock replenishment never takes the project route. Two seeded
  `purchase_request` workflows told apart by `optionLabel` (so a standard
  pick never lands on one): "Warehouse stock — local purchase" — Purchasing
  Manager (Local) alone — and "Warehouse stock — imported brand" — Purchasing
  Manager (Local) › Cost Controller › CEO / President, both `preparerSigns`
  and `standIns`. `stockRequestRoute(kind, itemIds)` picks: imported when any
  line's item sits under a product group ticked **Imported brand**
  (`QuotationGroup.isImported`, Admin › Categories › Quotation groups; OMEGA
  AIR and PREVOST ticked once by the seed, `seed.importedGroups20261125` —
  the rest are the owner's to tick). Submit passes the `optionId`; `GET
  /purchase-requests/route` takes `kind` and `itemIds` and answers
  `stockRoute`; the paper's draft slots read it. A route switched off, or its
  label changed, falls back to the standard route rather than stalling.
- **The movement log says who**: `GET /inventory/movements` sends
  `createdBy`, `balanceBefore` and `balanceAfter`, takes `userId` (`none`
  too), `itemId` and up to 200 rows; `GET /inventory/movements/people` lists
  whoever has moved stock. The card under the inventory is a table — When,
  Item, In / out, Before, After, Document, Warehouse, By — with a "Moved by"
  picker and Show more. Viewing the inventory is not recorded.
- **Filing by brand** (the owner's follow-up the same day: "map the old
  categories to product groups by brand"). Item Master › ⋯ › **File under
  product groups by brand…** (`GroupByBrandModal`): `GET
  /items/group-by-brand` lists every brand whose items have no group, how
  many, and the group SUGGESTED — `suggestGroup()` in
  `shared/itemGroupsByBrand.ts`, pure: the group whose name or brand is the
  brand, a principal's other name (`BRAND_ALIASES`: Control Techniques →
  NIDEC DRIVES), or the ONE group starting with the brand as a whole word
  (KSB → KSB PUMPS); two that fit suggest nothing. `POST
  /items/group-by-brand { choices: { <BRAND or none>: <group> } }` files only
  the brands given a group and only items still without one (a listed group
  or a 400; one transaction, one audit row). Both above `/:id`, the
  warehouse's leads alone. Nothing is filed by the seed: a brand with no
  suggestion, and items with no brand, are the person's call (leave, or
  OTHERS).
- verify-chain pins all of it (476 passed).

## The owner's batch of 2026-11-23

- **The clock-out is ONE TAP, with no camera** (the owner's call: "remove
  clock out capture"; his answer: one tap, the location kept). `ClockMethod.TAP`
  on `POST /clock` — a clock-OUT only (a clock-in by tap is a 400: it keeps its
  face check or the fallback with a reason), no face, no liveness, no reason
  asked, no photo. The Clock page puts the camera away (`tapOut`: clocked in
  and not out, enrolled or not — the frame stays mounted, `hidden`) and shows
  a single Clock Out button. The register shows the method as "tap".
- **Every punch carries where it was made**: `Attendance.timeInLat/Lng/
  Accuracy` and `timeOutLat/Lng/Accuracy` (6 decimals; metres), sent by the
  page as `lat`, `lng`, `accuracy` from the phone's GPS (`web/src/lib/geo.ts`,
  asked only at the button, never watched; a refusal or a timeout never stops
  the punch — the record has no location and the toast says why). No outside
  service names the place: the register's "Map" link and the report open
  Google Maps on the coordinates. Days before have none.
- **The HR Excel report**: Attendance › ⋯ › "Excel report (with location)" —
  `GET /attendance/report` (the register's own where-builder and access rule,
  not paged, 20,000 rows at most, audited EXPORTED) and the .xlsx written in
  the browser by `lib/spreadsheetWrite.ts`, a dynamic import so the main
  bundle never carries SheetJS. One row per day: employee, team, status, time
  in / out with how each was made, each punch's coordinates, accuracy and a
  map link, hours, late, undertime, notes. The register gained a Dates filter
  (`from` / `to`, which the API already read).
- **A purchase order takes its request's files**: `POST /purchase-orders`
  copies the `purchase_request` attachments (each request of a batch) onto
  the order after the commit (`copyAttachments`, "From purchase request …";
  a failed copy never fails the order). A file added to the request later
  stays there. **The order page takes files before it is sent** (the owner's
  call the same day: "P.O. before submittal include attachment"): its
  Attachments card files them on Save, BEFORE Submit for approval (the
  budget request editor's rule; the `purchase_order` write guard — whoever
  may change it, not cancelled).
- **More requests on a new order** ("on Purchase Order can we have multiple
  Purchase Request batch"): the batch of 2026-11-10 stays the list's "From
  purchase requests…"; a NEW order opened from one or more requests now has
  "+ Add another purchase request" — the same panel (`BatchRequestsPanel`,
  exported from `Orders.tsx`, `startWith` ticking the order's own), leading
  to `?fromRequests=`. A saved draft keeps the requests it was raised from.
- **The supplier bill prints as a REQUEST FOR PAYMENT**: `GET
  /supplier-bills/:id/pdf` (the bill's view rule) — Pay to, the supplier's
  invoice, dates, terms, the order and incoming report, the purchaser, what it
  is charged to, the particulars, the money down to Net payable (less what was
  paid: "Amount requested"), the payments made, the office budget block where
  one is charged, Prepared by and the bill's route ("Pending" until signed),
  its files behind it (`?attachments=0` bare). Print on the bill's page.
- **The canvass sheet prints every remark**: each supplier's remarks and the
  remark typed on a quoted line ("Supplier, <line description>: …") join the
  canvass's notes under Remarks.
- **Purchaser Performance** is a kind of G-CHAIN › Reports (`purchasers` in
  `routes/chainReports.ts`; the owner's call: "savings; turnaround — average
  delivery date from PR; pending order; list of pending PR"). The purchaser is
  whoever raised the purchase order. On the orders PLACED in the range:
  savings = each request line's declared value × the quantity ordered less
  the price paid in pesos (the landed cost first, else the price after the
  discount at the order's own rate; a foreign order with no rate is left out
  and said; lines with no request are left out and said), the canvass
  savings of the canvasses each awarded, and the turnaround in days —
  approved request to order, approved request to the first goods received,
  order to first goods received. As of TODAY whatever the range: pending
  orders (placed, not fully received, late ones marked) and pending purchase
  requests (approved, lines still to order, oldest first), each row a link.

## Verification

```bash
cd api && for s in foundation masters sales costing pipeline calendar numbering partners delivery chain hr plantilla meetings evaluations academy finance aftermarket cad insights insights-brief workspace accounts marketing; do npx tsx scripts/verify-$s.ts; done
```

**4,986 assertions across twenty-three scripts** (counted 2026-11-12, after one on sales
for Team differs and its retag, and before it one on sales for a SCORO invoice with no quotation, and before it one on sales for an imported SCORO order changed with no approval, and before it 4 on sales
for the salesperson and team the SCORO invoices import asks, and before them a net 3 on
sales for the stand-in quotation the SCORO invoices import makes, and before them 2 on
chain for a purchase order with no request bought ahead for a quotation, and before them 7 on
chain for buying ahead for a quotation and the batch purchase order and 5 on
finance for travel requests — the TR number and route, finance's direct booking,
the paper, an office line's actual — and before them a net
4 on finance for the office budgets — created, read off the documents, the
card and its suggestion, a budget request on an office line, saved whole — and
Back Support's SI / DR door, replacing the operations budget's 2, and before them
one on pipeline for the one-page Sales Report, and before it
14 on finance for a reimbursement against the project budget — the claim's card
Budget Monitoring's own figures, the pending claim under Requested, the
approvers' subject, the paper, approval moving it to Incurred, a loan showing
none and a liquidatable advance counted — and before them
7 on pipeline and 4 on foundation for the G-OPS dashboard's sales performance —
the dashboard's revenue the Sales Order report's own, the Sankey conserving,
a two-role person one node, the matrix adding up to the chart — and before them
4 on chain for goods delivered to site held as the project's stock until the
requestor's pull-out slip confirms them, and before them one on pipeline for the clickable Sales Order report, and before it
4 on chain and one on foundation for the canvass awarded line by line, and before them
one on chain for a company row naming the project stock on its shelf, and before it
4 on delivery for a phase's dates proposed, sent to the Technical Manager,
applied on approval, fitted to its tasks and discarded and one on
finance for a downpayment bill on a purchase order posting no cost, and before
them one on delivery for a budget request's attachments, and before it
3 on foundation and 3 on aftermarket for the help tickets of 2026-10-31 — the
warehouse picker, the customer picker for whoever picks one and no emoji —
and before it
17 on verify-marketing for later exhibitions — another exhibition's text
badge, its featured brands, deleting an empty one, the import into the
exhibition the screen names, and position — and before it 52 on the new verify-marketing for Sales › Marketing — the owner's PSECE
badge read, the web copy pinned, brand matching, a re-scan joining one
visitor, the rights, Modify, the bar graphs against the list, the lead
made once and the spreadsheet import — and before it
8 on delivery for a budget request on a costing, a quotation or a sales order and its hand-over to the project built from it, and before it one on chain for a big Odoo export read and an oversize file refused in words, and before it
one on chain for the asset's photo on its page, its register row and its own routes, and before it
8 on chain for the inventory's product cards — the card's fields, Out of stock, In stock only, the catalogue line placed and dropped, the photo routes, delete for a super admin alone and Odoo's pictures filed once — replacing the board's 2, and before it 3 on chain for the Odoo holders' nicknames and the tools issued on a re-run once their holder is on file, and before it 13 on chain for the Odoo migration — the brand, the group, the holder, the
merge, the opening balance posted once, the assets lot and the brand filter —
and before it 2 on finance for the approver reading a claim's receipts, and before it 2 on chain for the purchase order's discount, and before it 3 on delivery for the budget request against its budget line and the cost
ledger by budget line, and before it 2 on pipeline for the Sales Order report, and before it 6 on chain for the landed cost in pesos and the typed Incoming cost, and
before it 5 on chain for a foreign-currency order received in pesos, and before it
2 on hr for the attendance correction in My Work, and before it
4 on chain for the standalone order's kind, the project-less receipt that
builds stock and the once-only repair, and before it 22 on hr for the superior's door — the inactive "Reports to" stepped past,
the Leave list's Waiting on me and direct reports, the form's warning, and
the attendance correction asked, routed, applied and pulled back — and
before it
16 on delivery for the kick-off Gantt chart — the missing engineer and
target refused, the engineer's Mine, the route to the project's Technical
Manager, one A3 page with three Pending sign-offs, the decider's door, the
customer's answer and the pull-back that clears it — and before it 8 on chain for the declared value rule and the warehouse's doors, and before it
one on delivery for a released budget request committed on Budget Monitoring, and before it
3 on finance for a cancelled invoice deleted, and before it
one on delivery for the project's Scope of Work on paper, and before it one on finance for a sample sales order deleted with everything on it, and
before it 50 on hr and one on foundation for Hiring — the weighted score, the request's
route and its decider's door, the pool's moves, the exam catalogue's fixed
maximum, the contract routed to the request's team and never to the HR who
prepared it, the signed paper, the hire filling the request and the hired
average — and before it 22 on hr for Asset Management — the tag, issue once, View Own's door, the
cost hidden, the clearance line and Return pending, take back, the slip,
retire not delete — and before it the owner's batch of 2026-10-21's first push — 2 on chain for the CEO
printed under his highest role, 1 on sales for a sales order delete that
names what blocks it, 2 on calendar for Not going's reason, 17 on hr for a
memo's explanation letter, its stamped paper and pull back then delete — and
before it
the sales order's own stock leaving by pull-out and Outgoing and listed on
Inventory — 2 on chain — and before it goods and services on procurement lines — 3 on chain for the service
refused for stock, rendered without a shelf and its terms — and before it
buying for a sales order — 7 on chain for the spend read off the
documents, the order's own stock and no project charged, one on finance
for the cash advance's attachments — and before it the G-HR Records module — 29 on hr for My Records' cutoff, daily time
record, 201 file and own-only read, and 32 on hr for Memos: the audience
resolved at issue, the recipient's door, acknowledging once, the reminder,
archive, the paper and the employee record's tab — and before it the owner's batch E of 2026-10-20 — 2 on finance for the operations
budget — and before it batch D (one on finance for the statement of
account), batch C — 2 on delivery for the RFA's customer
approval form and its record — and before it batch B — 2 on chain for the canvass reopened on
a draft order and the Incoming paper's product group, 2 on finance for the
reserved SI and the EWT a collection states — and before it batch A — 2 on chain for the RFQ paper that
names no customer and the purchase request's attachments, 2 on finance for
repayments out of Collections — and before it the G-HR Academy UI's 20 on academy — the course list's cards, seats and
trainer, Enroll now on the next session and its refusals, the syllabus, the
category chip's colour, the catalogue for a staffer and the course paper —
and before it the revised Aftermarket UI's four pushes — one on foundation for the
Aftermarket strip and 7 on aftermarket for the coverage level, the renewal
filter, the team column and the overview's two new figures, then 9 on
aftermarket for a visit's slot, its confirmation, the unconfirm on a move
and the sweep of a stale confirmed visit, then 9 on aftermarket for the
Service JO — its options, number and cover, the project register refusing
it, its route, the decider's door, the visit its approval books, the
overview card's count, Ctrl+K and the cancel — then 9 on aftermarket for
the service documents (the seeded categories, filing against a machine
and a model, the machine's page, the overview card's count, withdrawal,
the stranger kept out) and the contract typed directly with its job and
costing — and before it,
the one dress, the sign-off and money rules, the printed lists, the
permission trim, the face clock-in upgrade and its review, the liveness
check, the SCORO archive's removal, which took verify-archive and two
foundation checks with it and added nine — the removal's once-only rule —
the series that follows a typed quotation number with its review — the
parser's two bounds and the walk that fits a transaction — 16 on sales and
33 on numbering, the one creation of an employee with their login, 22
on accounts, and the SCORO quotes import — 33 on sales, with the lines
export and the summary line's replacement, and 10 on masters for the
UTF-16 decoding, the tab delimiter and the grouping of rows, and one on
foundation for the quantity formatter, and 6 on sales for the imported
quotation that needs no approval until it is changed, and 11 on sales
and 3 on masters for the capitals, the group the SCORO import asks
about, a deleted group, the group refused at save and the customer's
address, and 7 across cad, finance, delivery and aftermarket for deleting
a cancelled document, and 2 on chain for cancelling a purchase request, and 4 on sales for
the routes by who prepared the document, and 5 on sales for the
quotation's own currency and the order paper's margin %, and a net one on
foundation for the approvals as a one-row table, and one for the short
order on one page, and one on finance for the cash advance's breakdown and the advance and claim route previews, and one on sales for a subheading worded in
line_comment, and 24 on workspace for the Help box's tickets and who
receives them, and one on sales for a row the database refuses, and 2 on
foundation for the sales lists' year-to-date default, and 5 on sales for
the team the SCORO import tags its quotations with, and 4 on foundation
and 4 on workspace for the views on the person's account, and 3 on
foundation for the teams Back Support supports, and 2 on workspace for
deleting a role, and one on accounts for the team picked on a user, and 3 on sales for
the team picked on a quotation and followed by its sales order, and one
on sales for old quotations taking their author's team, and 16 on
foundation and 22 on sales for the routing sheet of 2026-10-12 — the
preparer's own signature, the stand-in and the team's leader, and 4 on
foundation and 4 on sales for the sales order paper of the owner's slide, and
17 on sales for the contact person on the paper, its quick-add and the boxes
that remember, and 2 on foundation and 9 on sales for the attachments printed
behind the quotation and the sales order, and 9 on sales and 9 on pipeline
for the Forecast's breakdowns and its date range, and 7 on sales and 12
on pipeline for its tick-box filters and the comparison range, and 6 on
foundation and 5 on workspace for the paper's file name and the print
ticket, and 7 on foundation, 2 on costing, 5 on chain and 4 on delivery for
the routing sheet of 2026-10-13 and one signature per person, and 3 on
accounts for a login email already in use, and 2 on sales for one name
per person on the quotation's paper, and 5 on accounts for the admin's
address moving once, and one on workspace for a print ticket reopened by
a viewer extension, and 5 on sales for the supplier kept as a note, the
selling roles' supplier right and Hold and Cancel's rules, 23 on costing for
the Project Costing paper, the preloaded scope, the fixed price and the
schedule of values, and 8 on pipeline for the board without its forecast
column and Hold and Cancel's round trip, and for the owner's six of the
evening of 2026-10-13: 2 on delivery for the S-curve's ticks, 6 on costing
and 3 on delivery for Mon–Sat and the start and finish dates, 14 on
meetings and 2 on calendar for the minutes and the map links, 17 on
delivery and one on cad for the Request for Approval, 4 on costing for the
costing's PDF template and 37 on hr for People Flow, and 2 on foundation
for the Technical Manager on the preparer's team, and one on foundation
for Back Support's own team, and 3 on foundation and 13 on chain for the
purchase requisition page, and one on foundation and 9 on chain for the
purchase order page, and one on foundation and 5 on costing for a line's
supplier and note, and one on chain for an approved request not counted
twice against its budget, and 2 on foundation for the owner's order of the
divisions and G-CHAIN's strips, and 20 on chain for the Request for
Quotation, and 8 on chain and one on foundation for the canvass sheet,
and 19 on chain for Incoming and Outgoing on approval, and 15 on chain for
borrow requests, and 17 on chain for pull-out slips, and 2 on chain for the
inventory board, and one on chain for the purchase order's paper, and one on chain for goods received without a purchase order and 4 on meetings for the attendees agreeing the minutes, and 2 on chain for the stock states and the automatic reorder, and 7 on chain for Outgoing as the requestor's receive proof, and 5 on chain for the pull-out slip as the internal release slip, and 3 on chain for the borrower's slip and its return clearance, and 4 on chain for the G-CHAIN reports, and 30 on finance for Accounts Receivable's countering, terms, credit, sales-order invoices, collections and the finance reports, and 7 on finance for Accounts Payable's delivery, terms, purchaser, cards and AP report, and 6 on finance for the budget request and liquidation registers and their reports, and 4 on finance for the reimbursements' route, stage words, cards and report, and 7 on finance for the cash advance as money lent, and 7 on delivery for the Accomplishment Report on its route — project-scoped numbers, weights, days with pictures, the paper, and 2 on aftermarket for the Technical Manager as the project's manager, and 14 on finance for the invoice request, and 17 on cad and 4 on aftermarket for the owner's Job Orders and CAD J.O. samples, and 12 on finance for the invoice request from a sales order, the invoice no. and the countered date, and 5 on finance for the purchaser by name and the collection lines on account, and 2 on chain for the purchase order's pull-back and "+ New canvass", and 57 across sales, costing, chain, finance, delivery, aftermarket, cad, hr, evaluations and academy for pulling an approved document back to draft and the job order's own-team route, and 14 on finance for the commission request — the owner's sample through the arithmetic and its web copy, fully collected first, the route, the payout and its cash advance deduction, and 4 on foundation for every audited type and every report's list landing on a declared route, and 3 on foundation for one card head, no btn-ok and no form on the admin /users list, and 11 on sales for SCORO's invoices imported as sales orders, and 4 on delivery for progress billing at the quotation's VAT, and 6 on sales for SCORO's invoices in A/R and their collections kept as history, and one on sales for no commission on a deal invoiced in SCORO, and 3 on sales for foreign quotations converted to PHP in the summaries, and 5 on costing for the holidays, and 3 on calendar and one on foundation for the calendar's own boxes and the Access split, and 14 on chain for the project's own stock, and 15 on numbering, 4 on foundation and 3 on accounts for the employee number ruling of 2026-10-18 — GTC-0001-14 read as 001, the hire year, the raise-only counter, the refusal without a number, the write-through from Admin › Users, the engine's role keys and the emptied roles, and 5 on foundation for the roles replaced by the chart's titles, and 2 on foundation for the own pair on every screen with Edit All, and 4 on sales and 5 on delivery for a quotation and a project from two costings, and 2 on accounts for the details typed on Admin › Users written through to the employee record, and 22 on foundation for ROLE_REV1 — the shared team managers, the title from the highest role, six roles at most and the Checking step either role decides, and 2 on academy for the retired department on a course requirement, and a net 9 on foundation and a net −1 on meetings for the permission matrix — the levels' round trip over every screen, the Team scope, the overrides dropped):
foundation
438, masters 92, sales 653, costing 205, pipeline 132, calendar 103, numbering
94, partners 120, delivery 229, chain 446, hr 661, plantilla 129, meetings
114, evaluations 154, academy 145, finance 471, aftermarket 307, cad 122,
insights 98, insights-brief 50, workspace 82, accounts 145, marketing 69. The
verify scripts share
`scripts/lib/paper.ts` for reading a PDF's text and checking a list's
paper. A check must not depend on what the database
already holds: count only the script's own TAG (verify-cad's lead queue), and
build the fixture a check needs (verify-insights' uninvoiced billing). They cover permission resolution, numbering
concurrency and the per-employee counters, the approval engine, the overtime
two-step rule, amount bands, the audit trail, the PDF engine and the sign-offs,
margins and money it prints, CSV parsing, the import contract, Phase 3's money
paths (contract amount, schedule-of-values reconciliation, VAT both ways,
revision immutability), Phase 6's HR arithmetic and the face clock (the
engine on the vendor's demo photographs, `decideFace` at its edges, the
quality gates, enrolment, refusals, sample routes and guards), Phase 7's
tax, aging and allocation arithmetic, Phase 8's schedule dates and template
versioning, Phase 9's reconciliation between the reports and the records, and
Phase 10's rules listed below.

**Only `verify-foundation`, `verify-masters` and `verify-sales` run without the
API** (and the SMTP half of `verify-accounts`, which talks to a fake mail server
it starts on 127.0.0.1) and the badge half of `verify-marketing`. The other twenty check route guards and responses over HTTP against
`http://localhost:5100`, and say so loudly — a failed "API is not reachable"
line — rather than skipping them if the API is down or restarting (under
`tsx watch` an edit elsewhere restarts it mid-run; rerun that script). All create
their own records and clean up. Run them after touching anything in
`api/src/shared/` or `api/src/permissions/`. Add cases when you add a shared
service — the services have no click-path to test them, which is exactly why
these scripts exist. A script that needs a module's `onApprovalSettled`,
`registerSearch` or `registerSchedule` side effect imports that route module
(`verify-academy` imports `routes/academy`, `verify-numbering` imports
`issuedThisPeriod` from `routes/admin`). **A test user never leans on what
the install's roles hold** (2026-10-18, every role emptied for the owner's
own): `rolesLike(prefix, keys)` in `scripts/lib/roles.ts` gives them the
real role (its KEY, for the engine) and a throwaway copy of the seed's
rights for it (`src/shared/roleSeeds.ts`), deleted by the script's cleanup.

**Cleaning up includes what a script told real people.** A document submitted
through a seeded workflow notifies whoever really holds the role, and deleting
the test users leaves those notifications behind — about 4,900 on the laptop's
sandbox users by 2026-10-02. Every subject a script submits carries its TAG,
and `cleanup()` deletes the notifications whose title contains it (or whose
link points at its records, as verify-evaluations and verify-plantilla do). A
tag is letters only: a Prisma `contains` passes `_` and `%` through as LIKE
wildcards, which is why verify-foundation's subjects carry `ZZFOUNDATION`
rather than its `__verify__` TAG.

`npx tsx scripts/audit-workflows.ts` is a separate read-only check: it reports
any workflow step routed to a role nobody holds, or to the role that normally
raises that document. Two seeded workflows shipped with that second fault and
were found one at a time by documents refusing to submit — run this instead.

`verify-sales.ts` checks the STANDARD designed layouts' wording, so it sets an
administrator's saved quotation AND sales order layouts aside for the run
(`pdfTemplate.<type>.__verify__`, Settings of their own) and `cleanup()` —
which also runs first — puts them back; `verify-costing.ts` does the same
with the costing's (`pdfTemplate.costing.__verify__`). `verify-finance.ts` does the same
with the finance rules (`finance.rules.__verify__`): it changes the
liquidation days to prove which rule a deadline read, and a run that dies
leaves the stash for the next run's `cleanup()` to restore. `verify-hr.ts`
does the same with the HR rules (`hr.rules.__verify__`): the liveness check
defaults on, so the run switches `faceLiveness` off for the face checks that
are not about it and its liveness section switches it on; it also
sets the stored face threshold and removes `seed.faceEngineMigrated` to prove
the once-only migration, and puts both back in a `finally`; it also deletes
the FILES of its uploads (a face sample, a clock capture, an account photo),
because their rows cascade with the uploader and the files on disk do not,
and it proves a refused capture is not kept by looking for its exact bytes
among the new files, so another script's upload cannot fool the count.

`verify-sales.ts` imports `src/routes/sales` purely for its side effect, because
that import is what registers the quotation's `onApprovalSettled` subscriber. If
a test ever needs an approval outcome to do something, it must import the module
that subscribes — otherwise the approval settles into the void, and the engine
warns about exactly that.

## Local development

```bash
docker compose up -d
```

Postgres is on host port **5433**, not 5432, so it cannot collide with an
existing local install. Then `cd api && npm run dev` and `cd web && npm run dev`.

Seeded admin: the seed creates `gcore@gruntechnology.com` / `ChangeMe!2026` (or
`SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`) **only on a database with no super
admin at all** — never because the configured address is not on file, which
would leave a second super admin on the known password. **The admin's address
moved once** (2026-10-13, the owner's call): `moveAdminEmail()` in
`shared/adminEmail.ts`, run by the seed on every deploy, gives the super admin
signing in as `admin@gruntech.com` (or the old `SEED_ADMIN_EMAIL`) the address
`gcore@gruntechnology.com` — same login, password and history, audited, marked
in `seed.adminEmailMoved`; it waits, unmarked, while another login holds the
new address. The local dev database's admin password has since been changed,
so that pair will not sign in here; use
`npx tsx scripts/reset-password.ts gcore@gruntechnology.com` if you need in.

Re-running `npm run seed` is safe, and the rule it follows is worth knowing
before you change it:

- Permissions are refreshed from the registry and stale ones removed.
- A role/permission pair the seed has **never offered** is granted. This is how
  a permission introduced by a later phase reaches existing roles — without it,
  every new screen stays invisible until someone ticks it by hand.
- A pair it **has** offered before is left alone, because its absence now means
  an administrator revoked it deliberately.

The record of what has been offered lives in the `seed.offeredRolePermissions`
setting. Deleting that row makes the next seed re-grant every role its full
starting set, overriding any revocation.

## Decided, do not relitigate

- **Single tenant.** Gruntech only. Gas Ion keeps its own deployment. Company
  details still live in Settings because configurable PDF branding is a stated
  requirement — that is not tenancy work.
- **G-FIN is operations-driven only** — AR, AP, expenses, payments, cash flow,
  budget vs actual. No general ledger, payroll, fixed assets or tax filing.
- **Billing is VAT 12% + EWT 2%**, rates configurable. Downpayment recoupment and
  retention are deferred, with nullable columns reserved on `Job` and
  `ProgressBilling` so either can be switched on without migrating history.
- **EWT is withheld at source.** Invoiced ≠ collectible. A/R aging must never
  report withheld EWT as overdue.
- **Master data starts clean** — nothing migrates from the gasiontech apps.
  Phase 2 still ships a CSV import per master so a bulk load stays possible.

## Deployment — the hard constraint

The production server is **shared with a safety-critical system**
(`gasion-vision`, live hospital oxygen-plant monitoring). Careless restarts have
taken it down three times.

- **Never** kill Node by image name (`taskkill /F /IM node.exe`,
  `Get-Process node | Stop-Process`). A `//FI "WINDOWTITLE eq ..."` filter does
  not make it safe — background processes have no window title, so the filter
  matches nothing and any `||` fallback runs the unfiltered kill.
- **Never** stop or reconfigure the `Cloudflared` Windows service.
- **Never** run `pm2 kill` / `pm2 delete all` / `pm2 startup` on that host.
- Restart only by PID, by port, or via G-Core's own service entry.

In production the API serves `web/dist`, so there is one origin and one tunnel.

**The scripts are in `deploy/`.** `preflight.ps1` is read-only and reports what
would collide; `install.ps1` runs once and refuses if the preflight fails;
`rebuild.ps1` / `rebuild.sh` are every deploy after that — and since
2026-10-08 the server runs them itself: `autodeploy.ps1 -Register` makes the
`GCoreGruntechDeploy` task, which every five minutes fetches `origin/master`
and rebuilds when it moved (`data/logs/deploy.log`, outcome in
`deploy-last.txt`), so **a push to master is a deploy**. **Whether it landed is read from
outside** (2026-11-26): `GET /api/health` sends `commit` (the short hash the
API process was started on, read once at boot from `.git`'s own files —
`runningCommit()` in `index.ts`, no git process) and `startedAt`. The rebuild builds
the new code BEFORE it stops the running site (a commit that does not build
leaves the site as it was), asks no questions (`--ff-only`,
`GIT_ASK_YESNO=false`), and holds `data/rebuild.lock` so two cannot run at
once. The task runs as the administrator who registered it, because the pull
needs their saved GitHub login. **A step that fails after the stop (the seed,
the task settings) starts the API again** in `rebuild.ps1`'s `finally`
(2026-10-20: a failure there had left the site on Cloudflare's 502); the run
still ends red, and autodeploy does not retry a FAILED commit — push again or
run the rebuild by hand. G-Core owns
`C:\G-CORE-GRUNTECH`, port **5100**, the **`GCoreGruntechApi`** scheduled task,
the **`gcore-gruntech-db`** container on **5435**, and the **`gcore-gruntech`**
tunnel — nothing else on that machine.

**A task made by `schtasks /Create` stops after 3 days** (Windows' default
`ExecutionTimeLimit` PT72H, plus "stop on battery power", which a UPS on USB
trips), and schtasks has no switch for either. The tunnel task, which no
deploy restarts, died that way twice (Error 1033, 30 Sep and 4 Oct 2026).
`deploy/tasks.ps1 -Ensure api|tunnel|deploy` lifts both from G-Core's own
three tasks (it refuses any other name); install and both rebuilds call it, and the
rebuilds then start the tunnel if it stopped and prove `APP_URL` answers from
outside. Any new G-Core task goes through it too.

Two traps worth knowing before you edit those scripts:

- **The repository's root `docker-compose.yml` must never run on that server.**
  It publishes 5433, which is already `gasion_db`. `deploy/docker-compose.prod.yml`
  uses 5435 and its own volume.
- **`node.exe` reports the same executable path for every node process on the
  box**, so an ownership check on `Process.Path` would judge our own API a
  stranger and refuse to free the port on every rebuild. `Test-OurProcess`
  matches on the *command line*, which is why `start-api.cmd` launches with an
  absolute script path. Do not "simplify" either half.

## Carrying the administrators' settings (2026-10-16)

The owner asked for the server's card positions, PDF templates, roles and
settings in the repository. They are DATABASE rows, so they travel as a
file, never with a push: `api/scripts/export-settings.ts` (read-only, on the
server, → `data/settings-snapshot.json`; Settings except `seed.*` and
`__verify__`, roles and permissions, users' roles / Reports to / team /
Back Support teams by email (no overrides since 2026-10-19), workflows by document type and
name, numbering TEMPLATES — never counters, passwords or tokens) and
`api/scripts/import-settings.ts [file] [--apply]` (dry run unless
`--apply`; never creates or deletes a login, role or workflow, never
removes a signed step; one audit row; `helpTickets.receivers` travels with
the logins' emails and is turned into this install's ids, an unknown one
dropped). The kept copy is
`deploy/settings/snapshot.json` (`deploy/settings/README.md`). Never commit
on the server (the deploy is `--ff-only`), and never apply a snapshot from
the seed.

## Known advisory

`npm audit` flags `deepmerge-ts` (high) reached through the Prisma **CLI**'s
config loader — a dev-time dependency that only parses our own schema, not in the
server's runtime path. Prisma 7 drops it but adds an unused `mysql2` advisory, so
the tree is pinned to Prisma 6.19.3. Re-evaluate when Prisma 7 stabilises.

## Build order

**All ten phases are built.** The sequence in
`docs/BUSINESS-OPERATIONS-MODEL.md` §11 is complete; Phase 10 added depth across
every division (hire-to-separate, cash advances, job orders, the pipeline board,
partners, the numbering house scheme and more — see "Phase 10 notes" below and
model §4.7).

What is left is not more phases. It is: deploying to the server under the
constraints below, assigning the seeded roles to real people (run
`scripts/audit-workflows.ts` — approvals route to roles, and an unheld role
means documents stall), entering real master data, and the two open questions
in model §14 (retention/downpayment, and whether Gruntech withholds from
suppliers) plus the Phase 10 decisions listed there. Treat further work as
changes to a live system rather than as
phases: add a case to the matching `verify-*.ts` for anything that touches
`api/src/shared/`.

Every phase has landed, so the web no longer knows phases (2026-10-10):
`SHIPPED_PHASE`, the "soon" menu branches and the `P<n>` tags on the Roles and
Users screens are gone. The registry's `phase` field stays as history; nothing
reads it. A path under a module that no screen answers renders `NotFound` in
`App.tsx` ("No screen at this address", with the module's first screen and the
launcher as the way out) — never a stale phase sentence.

## Phase 2 notes worth carrying forward

- **Employee vs User.** `Employee` is the person; `User` is the login, linked
  1:1 and optional — and created together since 2026-10-10 (see "Accounts and
  sign-in"). The reporting line lives on `User`, not `Employee`, because
  the approval engine routes by user and two places to record "who approves for
  me" is one too many.
- **Pay data** (`dailyRate`, `burdenMultiplier`, statutory numbers) is stripped
  server-side unless the caller holds `ghr.employee_rates.view_all`. Never hide
  it in the UI alone. Projects are charged the burdened rate, never the wage.
- **Cost categories are system rows.** The five cannot be deleted; the ledger
  groups by them. Labels are editable.
- **Deleting a master** is fine today because nothing references them. From
  Phase 3 onward, a customer with quotations or a supplier with POs must be
  deactivated, not deleted — commercial history cannot lose its counterparty.

## Phase 3 notes worth carrying forward

- **ScopeSection is both the scope of work AND the Schedule of Values.** One
  record, deliberately. Phase 4 reports progress against these sections, bills
  against them and draws the S-curve from their durations. Do not add a parallel
  SOV table.
- **The SOV must total the contract value.** `POST /costings/:id/sections/
  distribute` reconciles it, putting the rounding remainder on the last section
  so the sum is exact rather than a centavo out.
- **A phase's value is spread, declared or priced from cost** (2026-10-13,
  the owner's call: "the scope of work value editable to declare the value;
  the materials cost is allocated to purchasing of materials, the equipment
  cost to purchasing of equipment"). `ScopeSection.valueSource` — SPREAD
  (the default, as before), DECLARED (typed, kept) or CATEGORY with
  `costCategoryIds` (those buckets' cost priced as the sheet prices it:
  cost × contract ÷ total cost, so the buckets together come to the
  contract value) — and `scheduleOfValues()` in `costingMath.ts` (web
  mirror, pinned by verify-costing) is the ONE rule: with the spread on,
  what the declared and cost-priced phases leave is spread over the SPREAD
  ones, exactly, and more than the contract holds is refused at save;
  with it off, only cost-priced phases are worked out. `spreadSections()`
  writes it on every save, the distribute route and a PATCH of the price;
  a bucket on two phases is a 400. On the sheet each phase has a "Value"
  select (Spread / Declared / From cost) with a `TickPicker` of buckets,
  and typing a figure in a spread phase declares it. The preload's
  PLANNING & ENGINEERING takes Materials and Equipment (`valueFrom` codes
  in `SCOPE_PRELOAD`), its purchase tasks being where that money goes.
- **No Opportunity entity.** The requirements treat the opportunity as the lead
  until a quotation exists, so the pipeline is a view over leads + quotations.
  Do not introduce a third record to keep in step.
- **A revision leaves DRAFT and never comes back.** Approved, rejected and
  superseded revisions reject edits at the route. Raise a new revision instead —
  that is what revision control is for.
- **Only one revision per quotation may be APPROVED**; approving supersedes any
  earlier approved one, inside a transaction.
- **A costing marked FINAL rejects edits** except the status change that reopens
  it. An approved quotation and, in Phase 4, a project budget derive from it.
- **`vatRate` is snapshotted onto each revision** so an old revision still prints
  the tax it was issued with after Settings change. Same principle will apply to
  billing in Phase 7.

## Phase 4 notes worth carrying forward

- **`JobScopeItem` is a SNAPSHOT of the costing's `ScopeSection`**, not a
  reference. A costing can be reopened and edited; if progress were measured
  against live costing rows, every reported percentage would shift underneath
  the reports that recorded it. Covered by a test.
- **All cost reaches a job through `JobCostEntry`.** Never edit a stored budget
  total — write a ledger row with a `sourceType`/`sourceId`. Budget Monitoring is
  a view over that table.
- **Available = budgeted − committed − incurred.** CONSUMED is reported but NOT
  subtracted: stock issued to a job was already counted as incurred when it was
  received, and subtracting both charges the same peso twice.
- **Phase 5 writes COMMITTED (approved PR → issued PO), INCURRED (receiving) and
  CONSUMED (stock issuance).** Phase 6 writes INCURRED for posted overtime. The
  columns already exist and are already displayed.
- **Margin is reported as EXPECTED margin**, from the budget. Margin computed
  from spend-so-far reads 100% on a job that has not spent anything, which is
  true and useless. `grossMarginPct` is still returned but only means something
  near completion.
- **A progress report is a chain.** Only one may be open at a time, each carries
  the previous to-date percentages forward, and an approved one cannot be edited.
- **Billing covers only the increment.** It compares the report's to-date
  percentage against the highest already billed per scope line, so re-billing
  the same work is arithmetically impossible rather than merely discouraged.
- **EWT is withheld on the gross, not on the VAT.** Net collectible = gross + VAT
  − EWT. Invoiced ≠ collectible, and A/R must never read the withheld part as
  overdue.
## Phase 5 notes worth carrying forward

- **The two purchase kinds must stay disjoint IN MONEY.** DIRECT_TO_JOB charges
  the job at receiving and never builds the COMPANY's stock. STOCK_REPLENISHMENT
  builds stock and charges a job only at issuance. Adding a direct-to-job
  receipt to the company's inventory would let the same material be charged
  twice — a bug that shipped briefly and is now covered by a test.
  **Project goods received into a WAREHOUSE are the project's own stock**
  (2026-10-18, the owner's call: "project goods received into the warehouse
  should also show in inventory so that the warehouse officer can create an
  outgoing; project management or anyone should create a pull-out slip").
  `ProjectStock` (project × item × warehouse, its own moving average) in
  `shared/projectStock.ts`: `postReceiving` charges the job as ever AND, when
  the report names a warehouse (not site), puts the goods there as the
  project's stock (a typed line gets its item through `itemForTypedLine`);
  every movement is an `InventoryTransaction` carrying `jobId`. It never mixes
  into an `InventoryBalance`, its average or the company's stock value. It
  leaves by an **Outgoing line marked `projectStock`** (the slip names the
  project; the editor lists the project's own goods first, `GET
  /stock-issues/options?jobId=` → `projectStock`) or a **PROJECT_STOCK
  pull-out** (`PulloutKind.PROJECT_STOCK`, the project as its source, lines
  from what it holds at the warehouse) — either posts CONSUMED only, never a
  second INCURRED; pulling one back puts the goods back on the project's shelf,
  and pulling the receipt back takes them off (refused once some left).
  Inventory shows them under the **Stock** filter (`?stock=project`:
  `projectStockList()`, rows with their Project, the paper "Project Stock"),
  a "Project stock" card on the company list, **a company row naming the
  project's (and a sales order's) goods held on the same shelf** — `held` on
  each row (`heldElsewhere()`), "+ 4 pc — GT-PRJ-…'s stock" under the
  quantity and on the card, "Held for a project" in place of "Out of stock"
  while the company holds none (2026-11-04, the owner's report: the Incoming
  showed in the movements and the card read 0) — and a stock card per project
  (`/:itemId/card?jobId=`; the company's card leaves project moves out).
  `backfillProjectStock()` (the seed, once, `seed.projectStockBackfilled`)
  shelved what was received into a warehouse before, posting nothing.
  verify-chain pins it.
- **A project's goods DELIVERED TO SITE still need a pull-out slip**
  (2026-11-06, the owner's call: "if it is still delivered to site, the
  requestor should still need to create a pull-out slip"; GT-PO-2026-0011's
  goods went "straight to site" by default and could not be pulled out).
  On an Incoming for a project order, "Where did it go?" is REQUIRED — a
  warehouse, or **Delivered to site** (`toSite: true` on the body; the
  select never starts on site). Delivered to site, the goods are held as the
  project's stock at ONE virtual place, `Warehouse.isSite`
  (`shared/siteWarehouse.ts`, code `PROJECT-SITE`, named "Delivered to
  site", kept INACTIVE so no company-stock picker, the master list or the
  main-warehouse rule ever lists it; the master routes 404 it) until the
  requestor's PROJECT_STOCK pull-out slip confirms the hand-over — CONSUMED
  only, never a second INCURRED. A project receipt with no warehouse (an API
  caller, a draft from before) posts to the site; `toSite` on a non-project
  order and the site on a no-PO receipt are refused; a typed line delivered
  to site files its item without a product group. On posting, whoever asked
  (the request's requester, else the order's author) is told
  (`pullout.to_confirm`, linking `/g-chain/pullout-slips/new?project=`); the
  received record says so and offers "Confirm with a pull-out slip"; the
  paper prints "Delivered to site". Only the PROJECT_STOCK slip may name the
  site warehouse (`checkSheet`). `shelveSiteDeliveries()` (the seed, once,
  `seed.siteDeliveriesShelved20261106`) held every earlier site delivery
  there, posting nothing. **The pull-out form says what each kind is**: the
  first step is four cards naming the SHELF — Goods bought for a project
  (PROJECT_STOCK, listed with where the goods are: "3 items delivered to
  site"), Company stock for a project (PURCHASE_REQUEST), Goods for a sales
  order, Something else (OTHER) — with a four-step strip; a project's goods
  are TICKED off what it holds at the place chosen ("Delivered to site — 3
  items"), never picked line by line; a project request names the goods
  already bought for its project and links to that kind instead, and a line
  with none on the company shelf says so.
- **An order with no request says what it is for** (2026-10-23, the owner's
  report: "receive the partial incoming but didn't push through the inventory
  … cannot pull out the item" — GT-PO-2026-0005, raised on the Purchase Order
  page with no request and no sales order, was DIRECT_TO_JOB with NO project,
  and `postReceiving` builds company stock for STOCK orders, project stock
  for DIRECT_TO_JOB orders WITH a project and order stock for SALES_ORDER
  ones, so its receipt posted the goods nowhere). `standaloneKind()` in
  routes/procurement.ts is the one rule: a sales order picked → SALES_ORDER;
  a project picked (`jobId` on `POST /purchase-orders`, a budget line per
  line) → DIRECT_TO_JOB; neither → STOCK_REPLENISHMENT, the warehouse
  (`warehouseId`) optional — the Incoming names it. The editor's "For" on a
  standalone order is Warehouse stock / A project / An issued sales order
  with the matching picker; `GET /purchase-orders/draft` starts a standalone
  draft as stock; `PUT /:id/sheet` re-targets a standalone draft (`jobId`,
  `warehouseId`). **A receipt never posts nowhere**: an order still "direct
  to project" with no project builds company stock when received into a
  warehouse (`buildsStock` in `postReceiving`) and is refused — the approval
  back to a draft, the reason on its trail — with no warehouse on either.
  `repairProjectlessReceipts()` (`shared/typedItems.ts`, the seed, every
  deploy, idempotent) puts each RECEIVED line of such an order with no stock
  movement of its own on the shelf of the Incoming's warehouse (else the
  order's) at its cost and date, and re-kinds every such order — received or
  still open — as the stock order it was. The PO header reads "Direct to
  project — no project named" where that shape still shows. Once on the
  shelf the goods leave by a pull-out slip with no source document (its
  purpose said) or an Outgoing slip. verify-chain pins the three kinds, the
  legacy receipt and the once-only repair.
- **A purchase order is received, stocked and charged in PESOS**
  (2026-10-23, the owner's report: a USD order's Incoming put the USD price
  on the shelf as pesos; "the incoming report's value based on the purchase
  request's PHP even if the purchase order is in USD"). `receiptUnitCost()`
  in `shared/receiptCost.ts` is the ONE rule for a line against an order: a
  line from a request takes the request's DECLARED unit cost (pesos — what
  Budget Monitoring subtracts), else a peso order's price, else the
  order's price × the order's OWN rate, `PurchaseOrder.exchangeRate`
  (pesos per unit; the editor's "Rate to PHP" beside Currency, else
  Company Settings › Exchange rates at save, kept after — `rateForOrder()`,
  `orderRateChange()`); a foreign order with no rate is refused at submit
  and at the Incoming, naming where to set one (`noRateMessage()`). The
  Incoming takes no typed cost on an order line; `postReceiving` re-prices
  each line at post (a draft saved before is put right), so the stock
  (company, project and sales order alike), the job's INCURRED, the sales
  order's spend (`salesOrderSpend()` counts goods still to come the same
  way) and the order's own commitment released are all pesos. A
  standalone order's commitment at issue and its approval band read its
  total in pesos too (`orderInPesos()`). The Incoming page shows "Unit cost
  (PHP)" with what it came from under it. The seed, every deploy:
  `fillOrderRates()` gives a rateless foreign order Settings' rate, then
  `restateForeignReceipts()` restates a RECEIVED line still at the foreign
  figure — the line, its stock movement, the item's last cost and the
  shelf's average by the value it was off (what already left went at the
  old average and is not rewritten), audited; a line whose order has no
  rate yet waits and the seed says how many. verify-chain pins it.
- **The LANDED cost in pesos, and a cost typed on the Incoming**
  (2026-10-23, the owner's four, on PO-0005 — saved as PHP with USD prices,
  received and stocked at the dollar figure: "on the purchase order list I
  want the real value in PHP, the landed cost … on incoming, manual entry
  can override the purchase order's USD … inventory unit cost should be the
  landed cost in PHP"). `PurchaseOrderItem.landedUnitCost` (pesos a unit,
  freight and duties in) comes FIRST in `receiptUnitCost()`: landed → the
  request's declared cost → a peso order's price → price × rate. `PUT
  /purchase-orders/:id/landed { lines, currency?, exchangeRate?, reason }`
  — the buyer or Edit All, any order not cancelled (a currency changed
  after issue needs a reason) — sets it, puts the order's currency and rate
  right, and restates the goods already received through
  `restateReceiptLine()` (`shared/receiptCost.ts`: the line claimed on its
  cost, its stock movement, the shelf's average by the difference, the
  item's last cost, and a project line with no request behind it the job's
  INCURRED by the difference; one audit row). A peso cost TYPED on an
  Incoming order line (`unitCost`, blank takes the order's) overrides for
  that receipt (`ReceivingItem.costTyped`, kept by posting, the seed and a
  later landed cost); `POST /receivings/:id/costs { lines, reason }` (Edit
  All) corrects a RECEIVED report the same way, `unitCost: null` going
  back to the order's. A project's budget is still charged the request's
  declared value. The seed's `restateForeignReceipts()` also restates lines
  on orders with a landed cost, never a typed one. The PO list shows Total
  in the order's own currency beside **Landed (PHP)** (`landedTotal`,
  `orderLandedTotal()`), its paper sums the landed pesos; the PO page has a
  Landed (PHP) card, a per-line "Landed unit (PHP)" column and "Set landed
  cost (PHP)" (a panel: by the unit or the line total, the currency and
  rate); the Incoming editor's unit cost cell is editable; a received
  report has "Correct unit cost (PHP)". verify-chain pins it.
- **The request's DECLARED value is what Budget Monitoring subtracts**
  (2026-10-22, the owner's call: "the declared value in the purchase request
  should be the one to subtract in budget monitoring — the purchaser or
  importer is the one who manually inputs the price"). PR approval commits
  at the declared estimate → PO issue from a request moves NOTHING (its
  typed price is the supplier's figure; `settlePurchaseOrder` neither
  releases nor commits; a standalone direct-to-job order with no request
  still commits its own price) → receiving charges INCURRED at the declared
  estimate of the quantity received (qty × the request line's
  `estimatedCost`; a line with no request line behind it at the receipt's
  cost as before) and releases that much of the request's commitment, the
  trail naming the ordered figure where it differs ("… at the request's
  declared value (ordered at 360.00)"); pulling the receipt back puts it
  back. Use `releaseCommitment()`; it posts a negative row rather than
  deleting, so the ledger stays a history. The order page's budget panel
  shows the request's declared value held (`GET /purchase-orders/budget` →
  `declared`; `released` is empty now). `applyDeclaredValueRule()`
  (`shared/declaredValue.ts`, the seed, once,
  `seed.declaredValueRule20261022`) put every order issued under the price
  rule back: its remaining own commitment reversed, the declared value of
  the goods still to come restored on the request under the issue's own
  release words + " — pulled back" (so a pull-back restores nothing twice);
  an order committing nothing of its own is left alone. verify-chain pins
  the issue, the receipt, the pull-back and the once-only step.
- **The warehouse's doors** (2026-10-22, the owner's report: "they still
  cannot pull out or input product in the inventory even the incoming of
  purchased order"): **Inventory's View Own reads the whole shelf** — it
  read "the stock of items you added", so a warehouse hand saw "No stock
  yet" while the goods sat there (`ownStockWhere()` in routes/warehouse.ts
  is the one seam; Edit Own still places the stock of the items one added);
  an item Incoming files carries `createdById`; **an Incoming draft posts at
  once when no route applies** (`POST /receivings/:id/submit` — the route
  switched off, or none in band — the page's button reads "Receive now");
  and **a pull-out with no source document may charge a PROJECT**
  (`PulloutKind.OTHER` with `jobId`; purpose Project / site use needs one;
  the lines are company stock at the warehouse's average, charged INCURRED
  and CONSUMED on each item's budget line — the way out for stock received
  on a STOCK order and used on a project no request names). Still the
  owner's to set on Admin › Roles: Incoming needs Create AND a View key;
  Pull-out Slips need Create, View Own and Edit Own together; somebody must
  hold `back_support` and `purchasing_manager` or the Incoming route must be
  switched off.
- **Moving weighted average**: a receipt recomputes it, an issue takes it as
  given. Issuing must never change the cost of what remains.
- **Borrowing does not charge job cost.** It moves stock out of *available*
  while leaving it owned. Only configure an internal rental rate if Gruntech
  actually charges projects for tool time (model §4.3).
- **The budget guard** blocks a direct-to-job PR that exceeds a category's
  available budget, unless `procurement.blockOverBudget` is set to false in
  Settings. Default on.
- **The S-curve's three lines share a time basis** — billed is plotted against
  the period its progress report covers, not the date the billing was raised.
  Otherwise comparing the lines is meaningless.
- **The S-curve's date scale is labelled by TIME** (2026-10-13, the owner's
  report: the labels overlapped): `curveTicks()` in `web/src/lib/sCurve.ts`,
  DOM-free — the first and last dates always, evenly spaced dates between,
  a label within 56 chart units of another dropped (the last date wins),
  the year added when the span crosses one. Never one label per point:
  progress reports cluster. verify-delivery pins it.

## Phase 6 notes worth carrying forward

- **The descriptor is computed on the server.** `describeFace()` in
  `src/shared/face.ts` takes the photo bytes; the browser posts a picture and
  nothing else. If you ever move that into the page for speed, you have handed
  the client the right to assert who it is. The photo is stored on every clock
  entry, whatever the method — it is the evidence, the match is the convenience.
- **Refuse a photo with more than one face.** Picking the largest is how you
  clock in a colleague who is not there, and such a frame is never retried.
  Covered by a test against the sample group photo. Under the SSD detector
  every demo `sampleN.jpg` is a group (sample2, which the old tiny detector
  read as one face, holds three); verify-hr's single face is the demo's
  `screenshot-webcam.png`, its second person a face cut out of sample6.
- **The face engine is a version string, and two engines' descriptors are
  never compared** (2026-10-10, the owner's report: "sometimes they matched
  other account faces"). `FACE_ENGINE` (`'ssd-l68-level-1'`, defined in
  `shared/faceEngine.ts` — a module importing nothing, so `shared/hr.ts`, the
  seed and every script that only needs the string never load sharp or the
  models — and re-exported by `shared/face.ts`) is stored on every
  `FaceEnrollment.engine` beside its `quality`, and `matchFace()` reads only
  rows of that engine with a readable descriptor (`isUsableSample`, the one
  test for counting, matching and Face health alike); anything else is
  LEGACY — counted, listed, never matched. One photo through the old and the new
  pipeline lands ~0.1 apart (0.3 at worst), a fifth of the threshold. Change
  anything that alters a descriptor — detector, landmark net, working size,
  levelling, retry — and change the string.
- **The pipeline**: SSD MobileNet v1 (minConfidence 0.5), the FULL 68-point
  landmark net and the recognition net, on the image EXIF-turned and fitted
  inside 960×1280, never enlarged. **The eyes are levelled**: at a 3° slope
  or more the frame is turned back and described again, the levelled
  descriptor kept only when exactly one face is found again — face-api crops
  along the landmarks but never rotates, and in the benchmark a tilted head
  was the main road to a wrong-account match. **The contrast retry**
  (`normalise()`) runs once, only when the plain pass found NO face, and only
  for `purpose: 'clock'` — never `'enrol'` (a sample that needs rescuing is
  no sample) nor `'rederive'`; `describeFace(image, { purpose })` throws
  without one. No L2-normalising, no flip-averaging: both measured worse.
  **One face at a time**: the engine is WebAssembly on the API's own thread,
  on a host shared with gasion-vision, so `describeFace` runs one capture
  after another with at most eight waiting, and answers 429 ("The face clock
  is busy …") past that — a dozen at once used to stall every request for
  six seconds; `'rederive'` always waits its turn. On top, `/clock` and
  `/clock/enroll` take twelve attempts a minute per person
  (`shared/throttle.ts`, the password reset's brake, checked before the
  upload is written).
- **Quality is measured, then judged by purpose.** `describeFace` returns
  `quality` (confidence, eye distance in the original's pixels, face
  brightness, yaw, tilt before levelling, `levelled`, `contrastRetry`,
  `frameScale`); `faceQualityProblem(quality, purpose)` answers null or words
  the person can act on at the camera ("Come closer to the camera — …", "It
  is too dark …", "Look straight at the camera."). Enrolment is strict; the
  clock refuses only what makes a descriptor unreliable, because the
  decision's own threshold and margin refuse an uncertain match; `rederive`
  has no gate. The limits carry their benchmark figures in `face.ts` — tune
  them there.
- **The decision is `decideFace()`** (`shared/hr.ts`, pure): a person is as
  near as their nearest CURRENT sample; a face is accepted only when its
  claimed owner is within the threshold (HR Settings, **0.55** default) AND
  leads every colleague by `FACE_MARGIN` (0.05), both edges inclusive.
  Otherwise `not_this_account` (a colleague within the threshold and nearer,
  or the owner not within it), `unsure` (within, but a colleague inside the
  margin) or `not_recognised`. **The words never name the colleague** — "That
  face does not match the one enrolled on this account." — because telling
  the person at the camera whose account a face opens is the leak; the audit
  row's `after` names them, for HR (below).
- **Three samples before the face clock opens, five at most**
  (`MIN_FACE_SAMPLES`, `MAX_FACE_SAMPLES`). A face clock with fewer is
  refused ("Face clock-in needs 3 samples of your face — you have N. …"), the
  fallback staying open; the Clock page stays in enrol mode until three
  (straight, slightly left, slightly right). `/clock/me` sends `faceSamples`
  (current only), `legacySamples`, `samplesNeeded`, `maxSamples`, `enrolled`.
- **A sample must look like its owner and like nobody else.**
  `POST /clock/enroll` takes the strict gate, refuses a sixth current sample,
  refuses one further than threshold + margin from the person's own samples
  (consistency: someone else's face on this account) and one that is the
  SAME FACE as any other active employee's (collision: the fault that let one
  face open two accounts). **Since 2026-10-19 (Karen Gasiong's ticket: a
  relative could never enrol) `enrolCollision()` in `shared/hr.ts` is the
  rule**: within threshold − margin (0.50) of a colleague's samples is the
  same face, refused; up to threshold + margin (0.60) is a LOOK-ALIKE, taken
  as a first sample or when it sits the margin nearer the person's own
  samples (refused otherwise), its audit row's `after.faceEnrolLookalike`
  naming the colleague for HR and Face health listing the pair — the clock's
  `decideFace` margin still tells two enrolled look-alikes apart. The refused
  person is told the face is already enrolled on another account and to ask
  HR to check Face health; HR is told whose and how near. Only a `ghr.employees.edit_all` holder is told
  whose face it came close to (and, enrolling somebody else, "the samples
  already on <name>'s record"); anyone else is told to use the fallback and
  tell HR. Both refusals are audited (`employee`, REJECTED), the name and the
  distances in `after` only. **Enrolments are decided one at a time**: the
  count, the match and the insert run in one transaction under
  `pg_advisory_xact_lock(hashtext('face_enrollment'))` (the face is described
  before it, so the lock is held for milliseconds) — two first samples sent
  at once used to put two faces on one account, and two at the cap were
  both refused. The photo is filed first and deleted again if no sample is
  written. Consistency is measured against the NEAREST sample on file, so
  Face health also flags an account whose two furthest samples are further
  apart than that (`mixedAccounts`).
- **Every face refusal at the clock is audited, and its capture deleted** —
  too few samples, no face, several faces, an unreadable file, a replay, the
  quality gate and each `decideFace` reason: `attendance` / REJECTED on the
  employee's id, `after.faceRefusal` the key (`FACE_REFUSAL_REASONS`,
  `shared/faceSamples.ts`). **The one-line summary says the reason and
  nothing else** ("Face clock-in refused — Looked like another employee's
  face"); their own distance and the nearest colleague's NAME and distance
  are in `after`, because the refused person reads their own trail on My
  Work (`/my-work` sends `recentActivity` as id, at, action, entityType,
  entityId and summary — never before/after), and `GET /audit/:type/:id` is
  the audit trail's (`admin.audit.view_all`) except a project's history for
  the project readers and a customer's for `gops.customers.view_all`
  (`HISTORY_READERS` in `routes/admin.ts`). The capture is described first,
  so even "too few samples" records whose face it was. The file multer
  wrote is unlinked (`discardCapture`, CAD's `discard()` rule); only an
  accepted capture is kept, its distance in `timeInScore`/`timeOutScore`.
- **A picture sent before is refused (`replay`)**: the upload's bytes equal
  one of the person's sample photos or earlier clock captures (SHA-256,
  compared by size first), or it lands within 0.01 of a sample — two camera
  frames differ by 0.05 and more.
- **A live person is told from a picture of one by a CHALLENGE** (2026-10-10,
  the owner's call: "a printed photo or a phone screen held to the camera
  must not pass"; `shared/liveness.ts`, `faceLiveness` in HR Settings,
  default ON). G-Core has no liveness model: the person does what the ring
  asks — blink once, or turn the head slightly left and right — and the
  server verifies it from a short burst of frames with the 68-point
  landmarks it already runs. `GET /clock/challenge` (behind the clock's own
  twelve-a-minute brake, issued whether or not the setting is on) answers
  `{ challenge, kind, seconds: 2.5, expiresAt }`: the kind is RANDOM, the
  token an HMAC over `userId.kind.issuedAt.nonce` with the JWT secret —
  stateless, the caller's alone, good for 90 seconds and ONCE (a set of
  spent nonces, which a restart forgets; `verifyChallenge` spends it before
  the frames are read). The capture (`POST /clock`, `POST /clock/enroll`)
  carries it as `challenge` beside the still (`photo`) and 8–24 `frames`
  (`MIN_FRAMES`, `captureUpload`); the gate runs AFTER the replay and
  quality gates at the clock, so a refused photo's audit row still says how
  near the face came, and BEFORE the quality gate at enrolment (a photo is
  refused as a photo, not for its light). **The verdict is `livenessVerdict`,
  pure**: fewer than eight readable frames `too_few_frames`; the eye aspect
  ratio AND the yaw both still across every frame (`STILL_EAR_RANGE` /
  `STILL_YAW_RANGE`, 0.02 — identical frames read exactly 0.000, a live face
  jitters by 0.03) `not_live`; a blink is the lowest EAR under `BLINK_RATIO`
  (0.7) of the median with the eyes seen open two frames before and two
  after — the ratio is PHYSIOLOGY, not the fixture: an open eye sits at
  0.25–0.35 and a closed one under 0.15 (Soukupová & Čech, 2016), so a blink
  halves it; a turn is the yaw swinging `TURN_RANGE` (0.1) with both sides of
  the median reached — the figure comes from the FORESHORTENING fixture
  (one half of the face squashed to 60%, what a turned head looks like to
  the camera, swings the yaw by 0.18; real people in the enrolment benchmark
  turned to 0.28). `checkLiveness` measures each frame through the landmark
  net ALONE on the still's face box padded by `CROP_PADDING` (0.2 —
  measured: at 35% the net loses the turn, at 0–10% the alignment runs off
  the crop), and describes the FIRST and LAST usable frames: a face more
  than `SAME_FACE_DISTANCE` (0.5) from the still's at either end is
  `not_live` — a photo swapped for a face mid-burst (a stranger pasted over
  the frame reads 0.80; the still itself 0.13). The frames are NEVER kept
  (`discardCapture`); every refusal is audited as `liveness` with
  `after.liveness.{kind, reason, frames, usable, sameFace, ms}` (reason
  `missing` when no challenge or no frames came, `challenge` when the token
  was refused) and the words are `LIVENESS_MESSAGES` / `CHALLENGE_MESSAGES`
  ("No blink was seen — blink once, clearly, while the ring runs.", "That
  liveness check was already used", "Not your liveness check"). Face health
  counts them. **The accepted limit**: a VIDEO of the person performing the
  movement, played to the camera, can pass — the random challenge makes a
  prepared one unlikely to match, not impossible; the kept still is what HR
  checks a doubtful entry against. **The fixtures are
  `scripts/lib/faceFixtures.ts`** (sharp only): `turnFrames` is the one that
  passes; `shearFrames` (the nose pushed off the eye line) and `eyesShut`
  (skin-toned patches over the eyes) are NEGATIVE fixtures BY DESIGN — the
  net regularises the nose onto the faces it knows (±0.18 of shear reads as
  0.02–0.04 of yaw) and places the eye points where an eye should be
  (painted lids drop the EAR by 8–18%), so neither passes, and verify-hr
  asserts the refusal; a passing blink cannot be built from a still, which
  is the point. verify-hr switches the setting off for the face checks that
  are not about it (`hr.rules.__verify__`), and its challenges are issued in
  the script with the same secret, since each ask at the route is one of
  the person's twelve knocks.
- **The clock as relaxed on 2026-10-16** (the owner's review: "clock in/out
  still have problem"; his call: "turn only, relaxed"). **Only a head turn is
  issued** (`ISSUED_KINDS` in `shared/liveness.ts`; a blink closes the eye for
  100–150 ms and the frames came 125 ms apart, so real people were refused
  "No blink was seen"; a blink token is still READ, and `issueChallenge`
  takes a `kind` for the verify script alone). The ring runs **3.5 s** —
  "turn slowly left, then right, then back to the camera" — and the frames
  go up at **640 px, quality 0.8**, one every 150 ms. The same-face check
  compares the still with the first frame and the **most frontal frame of
  the last quarter** (yaw nearest the first frame's), so a person who ends a
  little turned is not refused as "not live", while a face pasted over the
  burst's end still is. `TURN_RANGE` STAYS 0.1: at 0.08 the sheared-photo
  fixture passed on an enrolment still. **The brake counts face captures
  only**: `POST /clock` and `/clock/enroll` take a 30-a-minute request brake
  before the upload, a FACE capture then counts against the twelve
  (`faceAttempt`), the challenge has its own 30, the fallback is never held
  back by failed face attempts, and the 429 says how many seconds to wait
  (`retryAfterSeconds`, `shared/throttle.ts`). The liveness burst waits its
  turn in the face queue (`alwaysWait`) — a capture already admitted is never
  refused "busy" halfway. **Manila's clock, not the host's**: lateness is
  `manilaMinutesOfDay()` and the messages `manilaTime()` (`shared/day.ts`) —
  on a host set to UTC an 08:05 arrival read 00:05 and was never late.
  **Overnight**: a clock-out closes YESTERDAY's open day when today has no
  time in and it was clocked in within `OVERNIGHT_CLOSE_HOURS` (16)
  (`rowToClose()` in `routes/hr.ts`; `/clock/me` sends it as `today` with
  `carriedOver`, the page saying "Still open from yesterday"); older, it is a
  **missing clock-out** — the register's `?missingOut=true` and its card —
  closed by HR's correction (`PATCH /attendance/:id`), which now needs a note
  whenever a time changes. `Attendance.undertimeMinutes` is set at a
  same-day clock-out (`undertimeMinutes()`, before `workEnd`; 0 after
  midnight) and shown on the register. The Clock page restarts a camera whose
  track ended or that went dark behind a hidden tab, says "in use by another
  app" and "open G-CORE through https://" in words, and counts "Hours so
  far" live.
- **HR may say two faces are two people** (2026-11-28, help ticket
  GT-HT-2026-0046: Paul Iver Yumul's face read 0.487 from Mark Angelo
  Ursulom's samples — "the same face" — and HR looked: different people).
  `shared/faceLookalikes.ts`: after an enrolment refused as a collision,
  the person's Face samples tab (HR, `ghr.employees.edit_all`) shows who it
  came near and how near (`GET /clock/enrollments` → `collision`) and offers
  "They are different people…" — `POST /clock/enrollments/lookalike
  { employeeId, otherEmployeeId }`, only for the colleague the latest
  refusal named, never under `LOOKALIKE_FLOOR` (0.40), never on HR's own
  record or face, audited. For `ALLOW_DAYS` (7) that person's enrolment
  takes such a sample as a LOOK-ALIKE (still only when it sits the margin
  nearer their own samples), its audit row's `faceEnrolLookalike` saying
  `confirmedDifferentBy`; the clock's margin rule tells the two apart. One
  Setting row, `face.lookalikesAllowed`. verify-hr pins it.
- **Every face sample was flushed once** (2026-10-23, the owner's call:
  "flush all face samples so anyone can send samples again"):
  `flushFaceSamples()` in `shared/faceSamples.ts`, the seed, marked
  `seed.faceSamplesFlushed20261023` — every `FaceEnrollment` row, its photo,
  and an account picture cut from a sample, one audit row per person; clock
  entries and their captures stay. Everyone enrols again (three samples).
- **The owner's three decisions of 2026-10-10 on the face clock**: (1) face
  SAMPLES are readable only by the person and HR with
  `ghr.employees.edit_all`, and a supervisor sees their DIRECT REPORTS' clock
  captures only — never another team's; (2) the liveness check was wanted
  and is built (above); (3) the 0.55 threshold is to be RE-CHECKED against
  Face health after a month of real use — not tuned on the benchmark again.
- **The entry is claimed before its photo is filed**: IN writes a new day's
  row (`createMany … skipDuplicates`) or claims one with no time in, OUT
  claims the row with no time out (`updateMany`); the capture is saved only
  once that stands, so the losing tap of a double tap keeps nothing. A
  fallback's reason is kept at both ends of the day — `notes` the
  clock-in's, `Attendance.timeOutNotes` the clock-out's — and the register
  shows each beside its punch.
- **Samples have routes of their own**, above any `/:id`:
  `GET /clock/enrollments?employeeId=`, `DELETE /clock/enrollments/:id` and
  `DELETE /clock/enrollments?employeeId=` (start over) — the person, or HR
  with `ghr.employees.edit_all` (not `view_all`: finance holds that for
  labour rates), audited, the photo going with its sample.
  `GET /clock/face-health` (`ghr.settings.view_all`) is HR Settings' Face
  health panel: who is ready, partly enrolled, legacy-only or not enrolled
  (and the legacy-only by name, `unprotected` — the clock cannot refuse a
  colleague enrolling their face until they add new samples), pairs of
  people within threshold + 0.10 (closest first, 20 at most), samples unlike
  their owner's others, `mixedAccounts`, 30 days of refusals by reason, and
  the latest 20 refusals one by one (`recentRefusals`, clock and enrolment)
  with whose face each came near — the only screen that names them. The
  screens are the Clock page's "Your face samples", the employee record's
  Face samples tab (`edit_all`) and that panel, whose links to that tab show
  only for `edit_all` (an executive reads the panel, not the tab).
- **Face photos have attachment guards.** `face_enrollment` (a sample's
  photo) is read by the employee's own login, `ghr.employees.edit_all` or a
  super admin; `attendance` (a clock capture) by the employee,
  `ghr.employees.edit_all`, `ghr.attendance.view_all`, a super admin, and a
  `ghr.dashboard.view_all` holder for their OWN direct reports only
  (`captureReader()` in `routes/hr.ts` — the register sends a photo's id
  only where it would open). A `write` guard refuses both on the generic
  attachment routes for everyone, super admins included — a sample's photo
  leaves with its sample, a capture is evidence. Deleting an employee
  deletes both kinds of photo.
- **An account photo is never a face sample's photo.** Every account photo
  is read by everyone signed in, and a sample's own bytes posted back to the
  clock used to clock its owner in at distance 0. An enrolment gives the
  person a picture CUT from the capture — the face, square, at 96 px
  (`accountPhotoFrom()` in `face.ts`; SSD finds no face in it, even blown
  back up) — filed as a `user` attachment captioned with its sample's id
  (`setAccountPhotoFromSample()`); removing or resetting that sample clears
  the picture (`dropAccountPhotoFromSamples()`). At boot,
  `separateAccountPhotos()` gives every account still pointing at a sample's
  capture a picture of its own (idempotent, audited once).
- **A sample's photo is never deleted to make room for an account photo.**
  Enrolling, and uploading or removing a photo on My Account, go through
  `setAccountPhoto()` / `deletePhotoIfUnused()`, which keep any attachment
  that is a sample's `photoPath` or anybody's account photo. Until
  2026-10-10 each enrolment deleted the previous account photo — usually the
  previous sample's — and so did every change of account photo.
- **Legacy samples are re-derived at boot, where their photo survives.**
  `rederiveFaceSamples()` runs after `warmUpFaceModels()` in `index.ts`,
  never awaited and never fatal: each legacy row whose photo file still exists
  is described again (`'rederive'`), CLAIMED with a conditional `updateMany`
  on the engine AND the quality it was read with (two processes never both
  write it, a failure or a success) and stored with the current engine and
  its quality, one audit row per run that changed anything. A photo with no
  face or several records `{ rederiveFailed, engine }` and is not retried
  under that engine — and so does one that comes out within threshold +
  margin of ANOTHER employee's current samples (the reason names nobody):
  enrolment refuses that collision, and re-derivation must not let it in by
  the back door. A missing file leaves the row as it is. **Most old samples cannot be re-derived**:
  the old Clock page stopped after one sample, and the photo deletion above
  took every earlier sample's photo (and the last one's at the next change of
  account photo). So nearly everybody has at most one current sample after
  the upgrade, and the Clock page asks for the rest ("Face recognition was
  upgraded — add N new samples to use it again").
- **The threshold moved from 0.6 to 0.55 once.** `migrateFaceThreshold()`
  (`shared/faceSamples.ts`, called by the seed on every deploy) rewrites a
  STORED 0.6 — face-api's default, written by every seed — to 0.55, marked
  by the `seed.faceEngineMigrated` setting and audited. Any other stored
  value is an administrator's choice and stays, as does 0.6 set again
  afterwards. Lower is stricter.
- **Prior approval moves no money.** `overtime_prior` settles to
  `PRIOR_APPROVED` and writes nothing to the ledger. Only `overtime_request` —
  the actual filing, through the seeded two-step supervisor → HR workflow —
  posts INCURRED, and at the ACTUAL hours, never the estimate.
- **A leave balance is spent on approval, not on filing.** Pending days are
  reported separately (`remainingAfterPending`) so nobody over-commits, and
  cancelling an approved request gives the days back. Filing must never be able
  to cost somebody an entitlement.
- **Absence is derived, never stored.** The dashboard infers it from active
  employees with no attendance row and no approved leave. A nightly job writing
  absence rows would be wrong the moment someone clocked in late.
- **A fallback always carries a written reason.** The fallback is the weak door;
  an unexplained one is all an audit would have to go on.
- **Overtime's job lookup is `/overtime/chargeable`, not `/jobs/lookup`.**
  Naming the job you worked on is not the same right as project-management
  access. It returns numbers and names only. Note the route order — it must sit
  above `/:id` or the `:id` route swallows it.
- **Burdened, never the wage.** A project is charged
  `dailyRate × burden ÷ hoursPerDay × premium`. Nobody sees a colleague's salary
  on a project screen; `ghr.employee_rates.view_all` gates the rate itself.
- **The Sales strip is the sales flow** (2026-10-08, the owner's call):
  Sales Pipeline, Forecast, Leads, Quotations, Sales Orders, Customers,
  Partners, Calendar — the registry's order, pinned by verify-foundation like
  Project Management's.
- **The menu highlights the longest matching path.** A module dashboard lives at
  the module root (`/g-hr`, `/g-chain`), so a plain prefix test lights it up on
  every screen in that module. `Shell.tsx` picks the most specific match.

## Phase 7 notes worth carrying forward

- **Outstanding is measured against NET COLLECTIBLE, never the invoice total.**
  `settleable()` and `refreshSettlement()` in `src/shared/finance.ts` are the
  only places that decide it. An invoice paid to its net collectible is PAID;
  measuring against the invoice total would leave every customer permanently
  short by the withheld EWT and make them all look like late payers.
- **EWT is withheld on the gross, not on the VAT** — on both sides. Same rule as
  Phase 4's billing, in the other direction for supplier bills.
- **A supplier bill matched to a receiving posts NO job cost.** The receiving
  already incurred it (Phase 5); posting again charges the project twice.
  `bill.receivingId !== null` was the whole test; **since 2026-11-03 a bill
  naming a purchase order never posts either** — a downpayment or proforma
  billed before delivery is paid through A/P as any bill (part-payments
  allowed), and the Incoming charges the goods when they arrive. A bill with nothing received
  behind it — subcontract certificate, service call, utility — is the first time
  that cost appears, so that one does post, at the SUBTOTAL because input VAT is
  recoverable. Covered by a test that asserts exactly one of two bills reaches
  the ledger.
- **A payment must be fully allocated, and cannot over-apply.** Every allocation
  is checked against `outstanding` before anything is written. Settled totals are
  RE-DERIVED from the allocation rows, never incremented, so deleting a payment
  cannot leave a stale balance behind.
- **Cleared money only.** Cash-flow actuals count payments with a `clearedAt`. A
  cheque is recorded on the day it is written and stays uncleared until somebody
  says otherwise — a position that counts promises is the one that bounces.
- **An invoice is raised FROM a billing and carries its figures.** Both rates,
  both tax amounts and the line breakdown are copied, never recomputed, so an
  invoice raised months later still prints the tax the work was billed under.
  `progressBillingId` is unique, which is what makes double-invoicing impossible
  rather than merely discouraged.
- **The supplier-bill workflow must not route to finance.** Finance receives the
  supplier's invoice, so finance raises it — the third seeded workflow to ship
  with that fault. `audit-workflows.ts` now knows the typical requester for it.
- **Finance owns its own rules** (`gfin.settings`), the same way HR owns the
  working day. Payment terms, supplier withholding and the aging buckets live
  there; VAT and EWT stay on the company record because they print on documents
  from three other modules.

## Phase 8 notes worth carrying forward

- **A service contract IS a job of type SERVICE_CONTRACT** (model §4.5). Its
  costing, budget, schedule of values and progress billing are the Phase 3/4
  machinery unchanged. `ServiceContract` is a 1:1 extension carrying only what a
  job cannot: what is covered, how often, and until when. Do not give it a
  second commercial record to drift out of step.
- **Service Costing is the costing list narrowed to service jobs**, via
  `?jobType=SERVICE_CONTRACT`. A service costing is a costing whose job happens
  to be a contract — it is not a different table. Its menu entry is `hidden`
  since 2026-10-10 (C3 of the review), as are "Employee Pay Rates" (the
  Employees screen) and "Document Templates" (the Report Templates screen):
  three labels that opened a screen another label already opened. The
  routes, the permission keys and the links stay; verify-foundation lists
  the hidden entries.
- **The first PM visit falls one interval AFTER cover starts**, not on day one;
  a visit that would fall past the end date is dropped, not clamped. `addMonths`
  clamps to the month end, so three months after 31 January is 30 April.
- **Regenerating a schedule only rewrites SCHEDULED and CANCELLED visits.**
  COMPLETED and MISSED ones are a record of what happened and must survive.
- **A template that has been used is immutable.** Editing publishes a new
  version under the same key and flips `isCurrent`; reports keep pointing at the
  exact version row they were filled in on. That is the only reason an old
  report still renders the way it was signed.
- **A visit completes when its REPORT is approved**, not when the engineer
  leaves site — otherwise the schedule counts visits nobody has checked. A
  rejected report leaves its visit open.
- **Warranty is a fact, not a tick box.** `underWarranty` is decided from the
  asset's dates against the date the work was done, at the moment the report is
  created. A commissioning report is what starts a warranty running.
- **A report cannot be submitted half-filled or unsigned**, but saves as a draft
  freely — it is written on site, often on bad signal, and a form that refuses to
  save gets filled in afterwards from memory instead.
- **Expiry and missed visits are swept on read**, in `sweepOverdue()`, called
  when the aftermarket screens load. G-Core has no scheduler (its one timer
  sends calendar reminders — see "Sales: board, calendar, costing"), and a
  status that is only correct when a cron job ran is worse than one derived on
  read.
- **The renewal pipeline has two sources**: contracts ending, and warranties
  lapsing on equipment with no active contract. The second is the one nobody
  sees and usually the larger opportunity.
- **The three report menus are one screen.** Commissioning, PM and Inspection
  are `kind` filters over `ServiceReport`; what differs between them lives in
  the template, which is data.

## Phase 9 notes worth carrying forward

- **Insights adds NO tables, and must never acquire one.** Every figure is read
  off documents the other phases record. The moment a report keeps its own copy
  of a number, it gains the ability to disagree with the document behind it —
  which is the whole failure mode this layer exists to avoid. The router ends
  with a middleware that refuses any non-GET request, and there is a test for it.
- **Where a report disagrees with a module screen, the report is wrong.**
  `verify-insights.ts` asserts profitability against the ledger read directly,
  and the company overview against the sales report. Add a reconciliation
  assertion whenever you add a figure that also appears somewhere else.
- **A quotation's value is its latest APPROVED revision, else its latest** —
  `quotationValue()` in `shared/pipeline.ts`, and nothing else. The overview
  briefly counted only approved ones and showed an open quotation as worth
  nothing while Sales Analytics showed its real value. Two screens disagreeing
  is the bug this module is most prone to; there used to be five inline copies
  of this rule.
- **Say when a number is not yet meaningful.** `tooEarly` flags a job that has
  spent under 20% of its budget, because its running margin is ~100% and that is
  true and useless. Screens lead with EXPECTED margin, which comes from the
  budget and means something on day one.
- **Slow-moving stock ranks by VALUE, not age.** A thousand idle washers matter
  less than one idle compressor, and sorting by age buries the compressor.
- **The cash forecast counts what is waiting on US** — approved billings nobody
  invoiced, and issued purchase orders nobody has billed us for. A forecast
  built only from invoices flatters the position on both sides.
- **Performance is about output, never attendance.** Lateness and leave stay in
  G-HR behind HR's permissions. Aggregating them into a management league table
  would turn a payroll record into a surveillance tool without anybody deciding
  to. The approval-bottleneck view is the useful half anyway.
- **Every report has a `.csv` twin, and the export is audited before the bytes
  go out.** An export that failed to be logged should not have happened.
- **Each role gets the cross-cutting view its job needs**; only `executive` sees
  all of them, because Insights aggregates margin.

## Phase 10 notes worth carrying forward

Phase 10 added depth to every division rather than a new one. The rules below
are grouped by area; the model doc carries the business version (§4.1, §4.5,
§4.6, §4.7, §7, §13).

### Shared seams

- **Manila calendar keys live in `shared/day.ts`** (`manilaDayKey`,
  `manilaMonthKey`). Deep links and forecast columns bucket on these, never on
  the host clock, because the server's clock is not the business's day.
  Numbering keeps its local-getter `{YYYY}`/`{MM}`.
- **The work week is Mon–Sat** (2026-10-13, the owner's call): Sunday is
  the one day off (`DAY_OFF`, `isWorkingDow()` in `shared/day.ts`), for the
  costing's plan, a project's dates, "Plan from costing" and a job order's
  working days alike — `workingDaysBetween()` and `workingDayDate()` read it,
  and `web/src/lib/day.ts` mirrors them on day keys (`workingDaysBetween`,
  `workingDayKey`), pinned equal on every start in a month by verify-costing.
  **Holidays are days off too** (2026-10-17, the owner's call: "prefill
  PH holidays"): `shared/holidays.ts` keeps one Setting,
  `calendar.holidays` (`{ date, name, kind: REGULAR | SPECIAL }`), edited
  on Company Settings › Holidays (`GET /holidays` for anyone signed in,
  `PUT /holidays` and `GET /holidays/ph/:year` behind
  `admin.company.edit_all`, audited as `setting` / `calendar.holidays`).
  The API holds the dates as keys in `shared/day.ts` (`setHolidayKeys`,
  `isWorkingDay`; `loadHolidays()` before listen, after a save and every
  five minutes), and every working-day count reads them — the costing's
  dates, a project's plan, "Plan from costing", the job order's working
  days and the paper's Gantt; the web's mirrors take the same keys
  (`useHolidayKeys()` in `lib/holidays.ts`, passed to `workingDayKey` /
  `workingDaysBetween`), and the project Gantt shades a holiday like
  Sunday. The seed's `prefillHolidays()` adds the Philippine regular
  holidays and special non-working days for this year and next, ONCE per
  year (`seed.holidaysPrefilled`) so a removed one never comes back: fixed
  dates, Holy Week from Easter (`easter()`), National Heroes Day (the last
  Monday of August), and Chinese New Year and the two Eids from a short
  table marked "check the proclamation". Dates already stored are never
  moved. verify-costing, verify-delivery and verify-aftermarket set the
  stored list aside for their run (`scripts/lib/holidays.ts`, through the
  API so its cache drops at once; `calendar.holidays.__verify__`) and
  verify-costing pins the PH dates, the two rules agreeing with holidays
  and a saved holiday moving a costing's finish. Leave days (`leaveDays()` in `shared/hr.ts`) read
  the same rule since 2026-12-07 (the owner's call: a Saturday is a working
  day, holidays are not charged) — filed leave keeps the days it was saved with. The project Gantt shades
  Sunday alone (`.gantt-day.is-off`).
- **A project's dates tally with its scope** (2026-10-13): `createJobRecord()`
  places each scope item on the costing's own plan (`scopeDates()` in
  `routes/jobs.ts` — `planTasks` put on working days from the start, both
  ends inclusive; an unplanned phase sits on the day the phase before it
  ends; a costing with no plan at all gives each phase one working day) and
  takes the plan's last day as `targetEndDate` when none is given; POST
  /jobs starts on the costing's `plannedStart` when the form names none,
  and the form's hint names the finish. A target typed by hand is kept:
  `GET /jobs/:id` sends `schedule` (`scheduleTally()`: `planFinish`,
  `planDays`, `targetDays`, working days from the start) and the overview's
  Schedule card shows both, saying where they differ.
- **Today, for a DATE column, is `manilaDate(new Date())`** (`shared/day.ts`).
  Until 08:00 in Manila the UTC date is still yesterday's, and it arrives
  unasked three ways: `getUTC*`; a bare `new Date()` written into, or compared
  with, a `@db.Date` column (Prisma binds it as a DATE and drops the time); and
  a DATE column's `@default(now())`, which the database evaluates in UTC — so a
  route sets that column itself. **`dayKey()`, `daysBetween()` and
  `addDays()` live once, in `shared/day.ts`** (2026-10-10): `dayKey` IS
  `manilaDate()`, and finance, aftermarket, insights and HR re-export it —
  HR's own copy read the server clock, which is not the business's day. A stored
  DATE or a parsed `'YYYY-MM-DD'` is UTC midnight, 08:00 in Manila, and comes
  back unchanged. A DATE compared in JavaScript is compared with that day, never
  with the instant — a borrow slip once flagged itself overdue at 08:00 on the
  day it was due. `docs/notes/day-boundaries.md` has the audit.
- **"Today" in My Work is a timestamp window**, local midnight to the next, not
  `dayKey()`. `dayKey()` is a key for `@db.Date` columns (UTC midnight of the
  local date) and would put the boundary at 08:00 Manila. A provider comparing a
  DATE column to that window asks for a padded range and filters in code, because
  comparing a DATE to a timestamp truncates the edges.
- **`registerSchedule(fn)` in `routes/workspace.ts` is the seam for "today"**;
  Meetings, the Academy and the Service Schedule register from their own
  modules. The `/my-work` row contract is `{ id, kind, title, subtitle?, when?,
  overdue?, link }` with `link` starting `/` — a new source of work adds a query
  and a mapper, never a new section shape.
- **"My team" is `teamOf(userId)` / `teamMembers(teamId)` in `shared/team.ts`**
  (2026-10-08): the Industry row on the viewer's employee record, nothing
  else — a login with no employee, or an employee with no team, has none.
  `listQuery` parses `scope=team`; `quotationListWhere`, `leadListWhere` and
  `salesOrderListWhere` take the team id and narrow to its members' records
  (`owner` / `assignedTo`), and their summaries carry `team: { count, value
  }` — the team's share of the set for the "My team" card — and `margin` only
  where the caller may see every listed record's cost (edit-all, costing
  rights, own-scope, or the set is their own): `revisionsMargin()` sums the
  rows' own margins through one GROUP BY, never a figure a row would not
  show. `/auth/me` sends `user.team`.
- **Search providers may declare `permission: string[]` and `ownWhere(user)`**;
  own-scope narrowing applies only when the caller holds none of the provider's
  non-`view_own` keys. A provider without it shows every record to a `view_own`
  holder.
- **`GET /users/lookup?q=&holding=` is the people picker** — authenticated only,
  names only, declared above `/:id`. Never feed a picker from the admin-gated
  `/users`; the salesperson or engineer using the form cannot read it.
  `/employees/lookup` answers at most 50 rows — a picker that needs everyone adds
  a search box, as the Academy's does.
- **HR lists are Settings, whitelisted by route**: `GET/PUT
  /hr-settings/lists/:key` for `hr.clearanceChecklist` and
  `hr.evaluationCriteria`, each with its own zod row schema. A screen renders
  settings from the merged `GET /hr-settings`, never the raw row, because the
  seed's `update: {}` means an existing install has none of the newer keys
  stored. A settings card PUTs only the keys it edits — sending the whole object
  it loaded writes stale keys back over another card's save.
- **`redact()` strips `dailyRate, burdenMultiplier, sssNo, philhealthNo,
  pagibigNo, tin`.** Anything that audits an employee goes through it.
- **A `recordLink()` of null prints text, never a link** — a link that lands on
  "No screen at this address" is worse than none. An entityId of `list` (the
  printed lists' EXPORTED audit rows) opens the list itself, never a record
  page that would ask the API for a record called "list" (found by the link
  crawl of 2026-10-10; verify-foundation pins it).
- **Every type the API audits under has a screen** (2026-10-16, the
  review's link check): `recordLink()` in `web/src/lib/links.ts` maps each
  `entityType` to its record page, its list, or the screen that edits it
  (a quotation group, an activity type and a drawing type open Admin ›
  Categories; a report export opens its division's Reports; a setting
  opens the page that keeps it). verify-foundation reads every
  `entityType: '…'` literal in api/src and fails on one with no link, or
  a link — the list's or a record's — that no `path=` in App.tsx answers,
  and on a report kind whose "Open the list" is not a declared path. Parts
  of a record (a CAD revision or comment, a report's day, a People Flow
  item, a partner's resource) stay unlinked. `/admin/*` has its NotFound
  like the four modules.
- **`openAttachment()` in `components/Attachments.tsx` is the one way to open a
  stored file** outside the Attachments card (bearer token → blob; a
  spreadsheet opens the viewer, see "Spreadsheet attachments"). The
  attachment routes check authentication only, not per-record visibility — an
  open owner decision (model §14), not something to paper over per screen.
- **The deploy scripts seed after `prisma generate`**, not straight after
  `db push`: the seed runs through the generated client, and that is the first
  point where the client matches the schema.
- **The seed's numbering loop creates with `dt.defaults ?? STOCK_NUMBERING` but
  updates only `{ label }`**, so an administrator's pattern is never
  overwritten. Industries are seeded like cost categories (`isSystem`). The
  new `trainer` role and every Phase 10 role/permission pair reach existing
  installs through the never-offered rule above.
- **`audit-workflows.ts` knows the typical requester** of `cash_advance`,
  `job_order`, `clearance`, `evaluation` and `training_certification`, and also
  reports an HR step on a document HR sometimes raises while only one person
  holds `hr` — the HR-typed version of the single-holder fault.
- **Cancelling a document withdraws its request through `cancelOpenRequest`**
  (2026-10-02): leave, overtime (whichever of `overtime_prior` and
  `overtime_request` is open), clearance, evaluation, expense claim, cash
  advance, budget request and sales order, each passing `cancelled by <name>[: <reason typed>]` and the
  canceller's id. The routes used to set the request CANCELLED by hand, which
  told nobody and audited nothing on it. Now the open step's approvers are
  told, and the requester too when somebody else cancelled (a clearance's
  leaver, when HR cancels it). **Both CANCELLED audit rows are kept**: the
  engine's names the step and the reason, the module's is the document's own
  — the pairing submission already makes — so a cancelled draft leaves one
  row and a cancelled pending document two. The engine files under the
  approval's type: an expense claim's withdrawal is under `expense` (its own
  row under `expense_claim`), a prior approval's under `overtime_prior`.
  **A decision that lands after a cancel changes nothing.** The withdrawal
  only covers a cancel that wins the race; a final decision committed a
  moment before reaches the subscriber after the document reads CANCELLED. So
  every cancellable document's subscriber applies its outcome only while the
  document is still pending — leave (`PENDING_APPROVAL`), overtime (`PRIOR`,
  then `ACTUAL_FILED`) and clearance (`PENDING_APPROVAL`) claim it with a
  conditional `updateMany`, as the quotation does, and expense, advance and
  evaluation check the status first — and otherwise write "… after it was
  cancelled — not applied" to the trail. Unguarded, a cancelled leave came
  back APPROVED and drew its days, cancelled overtime posted its cost, and a
  cancelled clearance closed the leaver's login.
- **Employee routes live in `routes/employees.ts`, the employee import in
  `routes/imports/employees.ts`.** `imports.ts` exports `Registered`, so a module
  (the Academy's `courseImport`) is wired into `REGISTRY` with one line.
- **A paper is saved under ONE name** (2026-10-12, the owner's call: "a
  standard file name — document numbering, author, document's date";
  `docs/notes/P-paper-names-and-chips-2026-10-12.md`):
  `<Kind> <Number> R<n> - <Author> - <YYYY-MM-DD>.pdf` ("Quotation
  0062602018 R0 - Carter Gasiong - 2026-10-08.pdf"), `paperFileName()` in
  `shared/paperName.ts`, pure — the author is who prepared the document
  (the owner, requester, filer: the paper's first sign-off), the date the
  document's own on the Manila day; a list paper (`sendListPdf`) is its
  kind, who printed it and today. Refused characters become "-", a missing
  part drops out, `contentDisposition()` sends an ASCII `filename` and the
  exact name in `filename*`. Every PDF route names its file through them;
  never write a `Content-Disposition` for a PDF by hand. CSV and `.ics`
  names are unchanged.
- **The name reaches the browser through a PRINT TICKET**
  (`shared/printTickets.ts`): `openPdf()` opened a nameless `blob:` URL,
  so Save as offered a random id. Now it opens a tab inside the click,
  asks `POST /api/pdf/tickets { path }` (a paper's address only: a `/pdf`
  or `.pdf` path under /api) and points the tab at `path?ticket=…`.
  The ticket is the liveness challenge's design — an HMAC with the JWT
  secret over `userId.path.issuedAt.nonce`, two minutes, spent at its
  first use (a map of spent nonces) and reopened only within
  `TICKET_REUSE_MS` (a minute) after it — 2026-10-13, a user's report: the
  WPS PDF extension fetches the tab's paper a second time itself and read
  "Document Loading Failure" off a one-use ticket — the path compared in one spelling (`ticketPath()`, the
  `ticket` parameter taken out). `authenticate` takes it in place of a
  bearer on a GET of exactly that path, then every guard and audit row
  runs as for a bearer; a second router under the same prefix keeps the
  user the ticket resolved. Reused, expired, another path, another login
  or a non-GET is a 401, and `errorMiddleware` answers a ticketed GET with
  a small page saying why, never JSON. Reloading such a tab after the
  minute is refused (the ticket is spent): print again from G-CORE.
- **Shared web pieces from Phase 10**: `PeoplePicker` (pure UI over
  `{ id, name, sub?, group? }[]`), `MeetLink`, `SettingListCard` (the
  `/hr-settings/lists/:key` editor), `RecordHeader`'s `statusExtra`,
  `openPdf(fullPath, onError)` and `downloadBlob(apiPath, filename)` in
  `lib/api.ts` — the ONLY way a screen opens or saves a file (five hand-rolled
  copies went on 2026-10-10; a refusal shows the server's own reason). One
  copy of each small helper: `toLocalInput` and `daysBetween` in `lib/day.ts`;
  `formatTime` (en-PH; `{ hour12, seconds }` for the clock and the attendance
  table), `formatSpan` (a start and an end as one phrase), `durationLabel`
  (SCORO's "1h 30min") and `initials` (the Avatar's two letters) beside
  `formatDate` in `components/ui.tsx`; `CostPanel` typed once in
  `lib/quotationMath.ts`. Admin › Categories is one `CategorySpec` per
  reference list in `masters/Reference.tsx` — a new list is a spec and one
  line, never an eighth modal. A package's own styles go in one file under
  `web/src/styles/`, imported from `main.tsx` after `styles.css`, tokens only.

### Numbering

- **An OWNER-scoped counter keys its rows `2026-09@007`**; the template row is
  `periodKey ''`. `Employee.employeeNo` wins over `User.employeeNo`.
- **The employee number is `GTC-0001-14` — the person's SEQUENCE, then the
  year HIRED — and `{EMP}` is that sequence** (2026-10-18, the owner's
  ruling: "the existing number is manual, GTC-0001-14 for Carter Gasiong;
  update the ruling, particularly in quotation numbering"). The employee
  pattern is `GTC-{SEQ}-{YY}` (`EMPLOYEE_NUMBERING` in `shared/numbering.ts`:
  padding 4, period NONE — one running count through the years — GLOBAL),
  set ONCE by the seed where the stock pattern still stood
  (`applyEmployeeNumbering()` in `shared/employeeNumbers.ts`,
  `seed.employeeNumbering20261018`; an administrator's own pattern stays, and
  Admin › Numbering may change it). `{YY}` / `{YYYY}` in that pattern is the
  year hired: `POST /employees` issues the automatic number with `{ at:
  dateHired }`. **`employeeToken(employeeNo, template, prefix)` reads the
  number THROUGH the employee pattern** (`parseNumber`, the one parser) and
  pads its `{SEQ}` to three — `GTC-0001-14` → `001`, so Carter's quotations
  read `0012610…`; `GTC-1234-26` → `1234`, never truncated; a number outside
  the pattern (`GT-EMP-095`, `12`) falls back to the rule before, the last
  run of digits, so nothing issued earlier changes series;
  `employeeDigits(employeeNo, tx)` is the call with the stored template.
  **A typed employee number RAISES the employee series to its sequence,
  never lowers it** (`setCounter('employee', …, { mode: 'raise' })` on
  `POST /employees`, `PATCH /employees/:id`, the employee import and the
  Admin › Users write-through), so the next automatic number never repeats
  one typed in any order. **A person on the register with no number is
  refused a `{EMP}` number**, never issued one in the `000` series: `nextNumber`
  throws `missingNumberMessage()` ("Set an employee number on X's employee
  record first — the quotation number carries it"), `previewNext` answers
  `missingNumber` (the person), the quotation editor shows it as a warning
  and Admin › Numbering's samples say so; a login with no employee record at
  all still numbers under `000`. **Every number was cleared once**
  (`clearEmployeeNumbers()`, `seed.employeeNumbersCleared20261018`, the
  owner's call: "delete all existing employee numbers in the user"):
  `Employee.employeeNo` is nullable since, the employee's and the login's
  number both null, one audited row per person with the old number in
  `before`; the counter was not lowered. The numbers are typed on **Admin ›
  Users** — the Employee number box is the one mirrored field that WRITES
  THROUGH to the employee record (`PATCH /users/:id { employeeNo }`, a 409
  naming whoever already has it, an `employee` UPDATED audit row "(from Admin
  › Users)") — or on HR › Employees; both lists show "none yet", filter
  `?number=none|yes` and carry a "Without an employee number" card
  (`summary.withoutNumber`).
  **The owner's list then set them once** (2026-10-18, `ROLE.xlsx`: "update
  the employee number of the people / user from this list"):
  `applyEmployeeNumberList()` in `shared/employeeNumbersFromList.ts`
  (`EMPLOYEE_NUMBER_LIST`, sixty names and numbers), the seed's step after
  the chart's roles, marked `seed.employeeNumbersFromList20261018` — each
  person found as the chart finds them (the chart's email, else the name),
  the number on the employee record, mirrored through
  `syncLoginFromEmployee()`, the series raised to it (`mode: 'raise'`), one
  audit row each; a number another record or login holds is left and named,
  never a failed seed. `npx tsx scripts/employee-numbers.ts` is its dry run
  (`--apply`, `--force`). A number changed afterwards stays.
- **G-HR's common access on the owner's roles** (2026-10-18, the owner's
  call: "modify G-HR common access, particularly clock in clock out; the
  Human Resources Officer has higher access for G-HR"): `applyHrAccess()` in
  `shared/hrAccess.ts`, the seed, once (`seed.hrAccess20261018`), ADDS to
  every role `HR_COMMON` — Clock In/Out, Attendance › View Own, own leave,
  overtime and meetings, evaluation and people flow to read, the passport,
  the training calendar, raising one's own clearance (the old Employee
  role's G-HR set) — and to the HR Officer (`hr`) every G-HR box. **Attendance
  › View Own covers one's DIRECT REPORTS** (the owner's choice over the
  company-wide dashboard right): `attendanceScoped()` reads the holder's own
  days and those of everyone whose "Reports to" is them, and
  `captureReader()` opens those reports' clock photos; verify-hr pins it.
- **G-FIN's common access, the same way** (2026-10-19): `applyFinAccess()`
  in `shared/finAccess.ts`, once (`seed.finAccess20261019`), ADDS to every
  role `FIN_COMMON` — one's own reimbursements and cash advances (create,
  View Own, Edit Own); to Team Leader, Sales Manager and Sales Engineer their
  own Invoice Requests and Commission Requests; to the Finance Manager every
  G-FIN box. **View Own on invoice and commission requests covers one's
  DIRECT REPORTS'** (`reportsTo()` in `shared/team.ts`; the list's "Mine"
  stays one's own); verify-finance pins it.
- **G-CHAIN's common access, the same way** (2026-10-19): `applyChainAccess()`
  in `shared/chainAccess.ts`, once (`seed.chainAccess20261019`), ADDS to
  every role `CHAIN_COMMON` — one's own borrow slips and pull-out slips
  (create, View Own, Edit Own; an Outgoing slip addressed to someone opens
  for them with no right); to Technical Manager, Team Leader, Sales
  Engineer, Project Engineer and Project Lead their own purchase requests
  (G-CHAIN's keys, which the API reads, and G-OPS's View Own / Edit Own,
  which guard the project's Purchase Requisition tab); to BOTH Purchasing
  Managers (Local and Importation) every G-CHAIN box. **View Own on the
  purchase request list covers one's DIRECT REPORTS'** (`prListWhere()`;
  "Mine" stays one's own); verify-chain pins it. verify-numbering pins the readings, the hire
  year, the raise-only counter and the refusal; verify-accounts the
  write-through.
- **An existing database keeps its configured pattern.** The seed only creates a
  missing template; `PUT /numbering/:type` is the only thing that changes one. A
  dev database older than the house scheme still issues `GT-QT-…` until an
  administrator sets the quotation pattern once — verify scripts use throwaway
  types so they pass either way.
- **Changing period or scope starts a fresh run and keeps the old counters.**
  Rows keyed for a period the type no longer uses stop being matched; they are
  the record of what was issued, so never "clean them up".
- **Three collision rules are enforced when a pattern is saved** (zod issues on
  `pattern`): per employee needs `{EMP}`, monthly needs `{MM}` and a year,
  yearly needs a year. `nextNumber` refuses the first again at issue time; the
  other two it cannot tell from a deliberate choice, so the PUT is the only
  guard.
- **"Issued this period" is a sum** — `issuedThisPeriod()` in `routes/admin.ts`
  adds the current key and every `<current>@<emp>` row. The screen's figure must
  equal it; `verify-numbering.ts` asserts it for every type.
- **Samples on Admin › Numbering carry the viewer's own `{EMP}` digits**, and a
  template that cannot issue shows a `problem` instead of failing the screen —
  the administrator is the one who can fix it.
- **The quotation count runs through the YEAR and restarts each January**, as
  SCORO's did (`0012609059` is employee 001's 59th quotation of 2026); the month
  is printed, never counted. The seed's default is `{EMP}{YY}{MM}{SEQ}`, YEAR,
  OWNER — an installation seeded before that keeps MONTH until an administrator
  changes it in Admin › Numbering.
- **A counter is never lowered by a seed.** The counters the past SCORO
  imports raised (`<YYYY>@<code>`, keyed per CODE, so a number issued under a
  colleague's code stays unissuable) stay raised after the archive's removal
  (2026-10-10); only ever raising a counter is what keeps a number from being
  issued twice.

### Masters and partners

- **Industry is the TEAM master, a reference row like `CostCategory`**
  (2026-10-08, the owner's call: "there will be KAT, HIT, UIT, GIB and
  SIT"). `TEAMS` in `shared/team.ts` seeds the five as `isSystem` rows —
  Key Account Team, Healthcare Industry Team, Utility Industry Team,
  General Industry & Building Team, Special Industry Team — undeletable and
  never recoded, because the quotation list's "Quotes by team" and the Team
  view key on them. The first five industries (HI, BI, UI, GI, SI) were the
  teams' first names: `retireFirstIndustries()` moves their people (and the
  customers still carrying one) to the successor — HI→HIT, UI→UIT, GI and
  BI→GIB, SI→SIT — and switches the old rows off, never deleting them;
  once, marked in the `seed.teamsMigrated` setting so a row an
  administrator turns back on stays on. Admin › Categories calls the card
  **Teams** (people, not customers, in its count); the routes stay
  `/reference/industries`, the audit type `industry`.
- **A customer has an ADDRESS of its own, and it is what a quotation
  prints** (2026-10-11, the owner's call: "this is the default on
  quotation shown; site can be selected if needed"). `Customer.address`
  (free text, the customer form and Customer 360, the import's `Address`
  column — else its Site Address and Site City joined; a blank cell never
  clears one). `documentAddress(customer, site?)` in
  `shared/customerAddress.ts` is the one rule: the site's address and
  city when the document names a site, else the customer's address — the
  quotation's and the sales order's `customer.address` field both read it.
  The editor's "Address" row shows the customer's address, and offers
  "Site: …" only where the customer has sites, the hint saying what will
  print. `backfillCustomerAddresses()` (the seed, once, marked by
  `seed.customerAddressBackfilled`) gave every customer with none its
  first active site's address, so a quotation printed before prints the
  same.
- **A customer carries no industry any more — a SUB-INDUSTRY, optional**
  (2026-10-08, the owner's call: "remove the customer industry; later they
  manually input which sub-industry the customer falls on"). `SubIndustry`
  (`shared/subIndustries.ts`: `SUB_INDUSTRIES`, **the owner's twenty-six
  since 2026-10-09** — Commercial Building and Land Development, Aerospace,
  Agriculture … Water Utilities, in his order, replacing the eleven of the
  day before: `RENAMED` moves Hospital → Healthcare and Building →
  Commercial Building and Land Development in place, keeping the row and
  its customers, and `RETIRED` switches the other seven off, never deleting
  them — seeded as `isSystem` rows, case-blind one per spelling;
  `/reference/sub-industries`, `admin.categories.*` to change, anyone
  signed in to read) is `Customer.subIndustryId`, nullable: the form offers
  "— not stated —", a blank import cell is none, the quick-adds (the lead
  form, `CustomerPicker`, the installed-base register) file a customer by
  name alone. **A customer also has a TEAM, open until somebody sets it**
  (2026-10-09, the owner's call: "a Team who will handle the Customer
  (KAT, UIT, HIT, SIT, GIB) … later user will categorize"): `Customer.
  industryId` is the Industry (team) master again, nullable, written by
  `POST`/`PATCH /customers` (`activeTeam()` refuses an inactive one), the
  form's "Team" select ("— open —"), the list's Team column (code, "Open"
  while none) and `?team=` filter (an id or `none`), a Team column on
  the printed list (`GET /customers/pdf`), the mass action
  **Set team** beside Set sub-industry (the same `PATCH` per row), and
  Customer 360's Company card. Nothing classifies a customer automatically — the owner
  asked for an online classification where possible, and it is not
  possible from the app, so both fields stay open for hand editing.
  Reclassifying never regenerates the customer code — identifiers do
  not move under the quotations and invoices that print them. A lead's
  sub-industry is its customer's; do not add one to Lead, it would be a
  second copy that drifts. Sales Analytics' "By industry" is **"By
  sub-industry"** (`subIndustries` rows keyed by id, Unclassified last; the
  CSV's appended column is `Sub-industry`), the customer search hit names
  it, the printed customer list prints it.
- **A partner IS a supplier with `isPartner`**, set and cleared only through
  `/api/partners` so "who made this a partner" is audited in one place.
  Removing a partner keeps the supplier and its resources; `DELETE
  /suppliers/:id` refuses while `isPartner` is true, because the cascade would
  drop catalogues G-CHAIN never shows.
- **Partner links are http(s) only** (`safeHttpUrl()` on the server, and the
  client only ever turns an http(s) string into an `href`). That is what keeps
  `javascript:` out of a link a salesperson clicks.
- **The price list is prices, never costs.** `partnerPriceList()` uses a strict
  `select`, never `include`, and `verify-partners.ts` asserts the response bytes
  contain neither `standardCost` nor `lastCost`. Switching to `include`
  reintroduces the leak.
- **A customer filed twice is MERGED, by the System Administrator**
  (2026-11-14, the owner's report: the Sankey drew INTELLIGENT BEAUTY twice —
  the SCORO import's record and one added by hand). Customer 360 › ⋯ › "Merge
  into another customer…" opens a panel (never a dialog) fed by `GET
  /customers/:id/duplicates` — the other customers of the SAME NAME (trimmed,
  case-blind) with what each holds; "Keep this one" then `POST
  /customers/:id/merge-into { targetId }` (`requireSuperAdmin`, both above
  `/:id`): in ONE transaction every lead, costing, quotation, sales order,
  project, invoice, collection, machine, visit, job order, service report,
  CAD J.O., commission request and activity moves to the customer kept, with
  the duplicate's contacts and sites — one of the same name as the keeper's
  is folded into it, its documents repointed; the keeper's blanks (address,
  TIN, team, sub-industry …) are filled from the duplicate; the duplicate is
  switched OFF with a note, never deleted; one audit row on each. The keeper
  must be active; never into itself. A new table pointing at Customer joins
  `HOLDS` in routes/customers.ts. verify-partners pins it.
- **The customer list's clean-up** (2026-11-15, the owner's audit: eight
  groups of the same company filed twice, 414 of 459 with no sub-industry,
  payment terms typed five ways). `shared/customerNames.ts`:
  `customerNameKey()` — capitals, punctuation and the legal form (Inc.,
  Corp., Co., Ltd., The) aside; it only SUGGESTS, a person confirms every
  merge, and it never drops a word that tells two companies apart —
  `tidyPaymentTerms()` ("30", "30 days" → "30 Days"; anything else kept; on
  create, PATCH and `tidyCustomerTerms()` in the seed every deploy) and
  `subIndustryFromNotes()` (a "SCORO tags:" entry that IS an active
  sub-industry by name). `GET /customers/duplicates` (super admin) groups
  the active look-alikes with what each holds, the fullest first; `GET
  /customers/:id/duplicates` offers look-alikes too, so the merge works
  across spellings; `POST /customers/fill-sub-industries { apply? }`
  (`gops.customers.edit_all`) is a dry run unless `apply`, never over one
  set, one audit row. The page is **Customers › ⋯ › Clean up…**
  (`/g-ops/customers/clean-up`, `pages/masters/CustomerCleanup.tsx`). The
  list's cards add No team yet, No sub-industry and No contact person (each
  opens its gap; `summary.noTeam` / `noSubIndustry` / `noContact`, ACTIVE
  customers only — a merged duplicate is switched off — the link carrying
  `isActive=true`), with a
  new `contacts=yes|no` filter. **Customer 360** opens on the money in
  pesos — Quoted, Still open, Won, Booked, Invoiced, Outstanding
  (`figures`, each null without the right to the list it comes from) — and
  has a Sales orders card (`salesOrders`, behind
  `gops.sales_orders.view_all`). verify-partners pins it.
- **Customer 360 and Supplier 360 are a window, never a way around.** Each
  collection loads only when the caller holds the list permission of the screen
  it comes from, and arrives as `[]` otherwise. Add a collection the same way —
  never unconditionally.
- **The customer list is the quotation list's layout** (2026-10-08): the
  sub-industry as a filter (`?subIndustry=`, an id or `none`; the counts and
  names come as `summary.tabs` / `tabCounts` — every active sub-industry,
  an inactive one still holding a customer, and "Not stated" only while
  somebody is — from `customerListSummary()`), summary cards (customers,
  inactive). Filters:
  status, added by, Added (Manila days), Open quotation (one OPEN /
  SUBMITTED / NEGOTIATION) and Project; Code, Sub-industry, Open quotes and
  Projects columns; the printed list `GET /customers/pdf` (above `/:id`,
  audited, no credit limits); `customerListWhere()` feeds rows, summary and
  paper. The master is shared, so the list opens on **All for everyone** —
  Mine is "customers I added". Mass actions (for `gops.customers.edit_all`):
  Set sub-industry and Active / Inactive, each the ordinary
  `PATCH /customers/:id` per row — the code never moves with the
  sub-industry, and an inactive sub-industry is refused by the PATCH.
  Import moved into the ⋯ menu.
- **The partner list is the quotation list's layout** (2026-10-08): "What
  they supply" as a filter (`?category=`) whose choices are every category
  on file under the other filters, matched **trimmed and case-blind**
  (`equals`, insensitive), the first spelling naming it, and "Not stated"
  while any partner has none (`partnerListSummary()` sends `summary.tabs`,
  which the screen's `onSummary` turns into the filter's choices and the
  bulk box's suggestions). Inner spaces are NOT folded: the filter cannot
  fold them, and a choice must show exactly what its count says
  (verify-partners asserts it for every one). The rule is
  `categoryTabs()` / `categoryTabWhere()` in `shared/supplierCategories.ts`,
  shared with the supplier list — partners and suppliers are one record. Filters: status,
  Publishes (a catalogue / price list / software / links), Priced items,
  Partner since (a DATE); the summary cards count partners, those publishing
  a price list and priced items; `GET /partners/pdf` (above `/:id`, counts only —
  never a price or a cost; audited) and Print selected. The master is
  shared, so All for everyone. Mass action (`gops.partners.edit_all`): Set
  what they supply — the ordinary `PATCH /partners/:id` per row, the box
  suggesting the categories on file; clearing one is done on the partner's
  own page, never in bulk. Import moved into the ⋯ menu.
- **The supplier list is the same layout** (2026-10-08): the same "What
  they supply" filter (`categoryTabs()`), Filters (status, Partner, added by,
  Added — Manila days — and Purchase orders: awaiting delivery / ordered
  from / never), Orders and Awaiting columns, summary cards (suppliers,
  Sales partners, inactive, with an order awaiting delivery), `GET
  /suppliers/pdf` (above `/:id`, no TIN, audited, `?ids=`) and mass actions
  for `gchain.suppliers.edit_all` — Set what they supply and Active /
  Inactive, each the ordinary `PATCH /suppliers/:id`. `supplierListWhere(me,
  q, mayOrders)` in `routes/masters.ts` feeds rows, summary and paper.
  "Ordered from" counts orders actually placed (ISSUED, PARTIALLY_RECEIVED,
  RECEIVED — never a draft); "awaiting" is the PO list's `?awaiting=true`.
  **Order figures are Supplier 360's window**: only for a caller holding
  `gchain.purchase_orders.view_all` — otherwise the row counts are null, the
  summary leaves "awaiting" out (never 0), the paper drops the columns
  and the filter is a 403. The master is shared, so All for everyone.
- **A partner's "Sizing app" is "Software"** (2026-10-08, the owner's call) —
  on the filter, the column, the cards, the PDF head, search and the import
  template's `Software URL` header, which still accepts the old `Sizing App
  URL`. The stored kind stays `SIZING_APP`; nothing migrates. `humanKind()`
  in `shared/partners.ts` is the one label.
- **A partner's other sites are LINKS** (2026-10-08, the owner's call: "add
  resources so I can put a link for other sites of the partner"): resource
  kind `LINK`, the **Links** tab on the partner page after Software — a
  support portal, an e-shop, training, downloads, each a card with "Open
  link ↗". **A link is a url and never a file**: `checkResourceSource(kind,
  url, hasFile)` in `shared/partners.ts` is the one rule for the create and
  the modify route (a LINK without an address is a 400, a file alone will not
  do; every other kind still takes a file or a link), and the form offers no
  file box for it. The list and its paper count them (Links column,
  "Publishes: links to other sites"), the partner page's `counts.links`, the
  search labels it "Link", and the CSV import takes one in `Other Site URL`.
- **An import that matches on a non-unique name refuses rather than guesses** —
  the items import's Preferred Supplier matching two suppliers (a principal and
  its distributor sharing a brand) is an error, not a silent pick.

### Forecast (2026-10-08)

- **The Forecast is a separate menu after the Sales Pipeline** (the owner's
  call): every open quotation by the closing date its salesperson expects,
  consolidated weekly, monthly, quarterly or annually. `gops.forecast.*`
  (READ; sales, sales managers and executives hold it), `/g-ops/forecast`,
  `pages/sales/Forecast.tsx`; `GET /pipeline/forecast?period=week|month|
  quarter|year&from=&to=&scope=&ownerId=&leads=` with `.csv` and `.pdf` twins
  (`gops.forecast.export`, audited under `pipeline` / `forecast`). **No
  table, and it must never acquire one**: the rows are the open quotations
  (OPEN / SUBMITTED / NEGOTIATION) read through `quotationListWhere()` — the
  list's visibility rule and Mine · Team · All — each valued by
  `quotationValue()` at its own probability, and, when `leads=true`, the
  open leads with no quotation at their estimate through `leadListWhere()`.
  verify-pipeline asserts a month's bucket against the quotation list
  filtered to the same closing dates.
- **The bucketing is `shared/forecast.ts`, pure** (verify-sales): weeks start
  on Monday and are keyed by ISO week (`2026-W41`, '5–11 Oct 2026', across a
  month '26 Oct – 1 Nov 2026'), months `2026-10`, quarters `2026-Q4`
  ('Q4 2026 (Oct–Dec)'), years `2026`; all on 'YYYY-MM-DD' keys — a DATE
  column's own value, the Manila day — in UTC arithmetic, so the host clock
  takes no part. Every row lands in exactly one of the window's buckets,
  `earlier` (closing before the window), `later` or `undated`, so the four
  add up to everything open; an empty period is still listed at zero. The
  weighted sum is rounded once at the end, the board's rule. The default
  window is the current period and the next eleven weeks, eleven months,
  seven quarters or two years (`defaultWindow`); more than `MAX_BUCKETS`
  periods is a 400. A row is `overdue` when its closing date is before
  today (Manila) and it is still open.
- **The page**: the period and Mine · Team · All as `scope-switch`es, the
  window's dates, a salesperson picker fed by `people` (everyone with
  something in scope, before the owner filter) and "Include leads without a
  quotation"; the view lives in the URL (`?period=&from=&to=&scope=&ownerId=
  &leads=`); a period's row and bar link to the quotation list filtered to
  its closing dates (`closingFrom`/`closingTo`, declared keys — rule 16); the
  consolidated list groups the quotations under their period with the stage
  on `StatusBadge` (`STAGE_TONES`, exported from `Quotations.tsx`).
- **The Forecast after its audit** (2026-11-13). It OPENS on All for
  whoever reads everybody's quotations (`gops.quotations.view_all`), the
  Team for a team's reader, Mine for a salesperson — a manager owning no
  quotation used to open on an empty Mine. The period table's foot leads
  with **Past closing date** (the `earlier` bucket, warn tone, a link to
  the quotation list on closing dates before the window), then In the
  window, "After it, or undated", and **Everything open**, so the rows add
  up to the card. The list under the tables shows a period's first ten
  (`LIST_TOP`) and the past-due group folded, each with "Show all N". The
  Weighted card says how many quotations still carry the starting 50%
  (`DEFAULT_ODDS`). The controls are a grid of even columns across the
  whole line. **And app-wide**: `table.data th.right`, `th.num` and
  `td.num` are right-aligned in `styles.css` — `table.data th` set left
  with more weight than `.right`, so some three hundred figure heads stood
  left of their columns, and `.num` aligned nothing.
- **Breakdowns and a chosen range** (2026-10-12, the owner's call:
  "Forecast of Sales Person, by Product Group, by Team" and "a specified
  date range"; `docs/notes/P-forecast-breakdowns-2026-10-12.md`). Each row
  carries its `team` (`quotationTeamOf`; a lead's is its assignee's) and
  its `groups` (`groupShares()` of its value over the value revision's
  lines; a lead is one "No group" share), and `buildForecast` returns
  `byOwner`, `byTeam` and `byGroup` — one `breakdownOf()` shape: a line
  per person / team / group with a cell per period plus earlier, later,
  undated and total, value summed in cents and weighted rounded once per
  cell, the catch-all ("No team", "No group") last. A row counts once per
  line, so a quotation split across groups counts under each, but values
  add up to the forecast's own (verify-pipeline asserts all three). The
  page's **Breakdown** panel switches Salesperson · Team · Product group
  (`?by=`), a matrix of weighted over value with a bar list; a
  salesperson's cell links to the quotation list on their closing dates.
  **Filters** `?teamId=` (an id or `none`) and `?group=` (a group key or
  `none`) — the group filter keeps only that group's SHARE of each
  quotation; an unknown one is a 400. **The range**: `?range=` presets
  (`rangePreset()`: this month / quarter / year, next 30 / 90 days, next
  12 months — on the Manila day, beating a typed from/to), the first and
  last periods CLIPPED to from/to ("5–31 Oct 2026", their links carrying
  the clipped dates; a period inside keeps its name), and
  `period=range` ("Whole range") — the window as one bucket. The CSV
  appends `Team` and `Product groups`; the PDF prints the chosen
  breakdown (`?by=`) after the totals, one column per period up to six,
  else "In the window".
- **Tick boxes and a comparison range** (2026-10-12, the owner's call: "the
  product group, sales personnel and team have tick box" and "compare for
  example current year versus previous year";
  `docs/notes/P-forecast-compare-2026-10-12.md`). **By period takes the
  whole width** — its Weighted column carries a `MiniBar`, the separate bar
  panel is gone, nothing is cut off. **Salesperson, Team and Product group
  are `TickPicker`s** (`components/TickPicker.tsx`, a `fieldControl`: a
  select-sized button reading what is ticked, a panel of tick boxes with
  Clear and Done, Escape and focus-out close it); the URL keys stay
  `ownerId`, `teamId`, `group`, comma-separated (`listOf()` in the route;
  one value reads as before), the response says `ownerIds`, `teamIds`,
  `groups`; several groups ticked make a quotation's value the SUM of the
  ticked groups' shares. **`?compare=prev-period|prev-year|custom`**
  (`compareFrom`/`compareTo` for custom, a 400 without them) is
  `compareWindow()` in `shared/forecast.ts` — the same length ending the
  day before `from`; both edges a year back, 29 February to 28 February;
  or the days typed. **While a comparison is on, both windows are read
  alike**: the open rows as always PLUS every won and lost quotation
  DECIDED inside the window (`decidedAt`'s Manila day, else its expected
  closing), won at odds 100 and lost at 0 (`outcomeOdds()`); with no
  comparison nothing changes, open quotations only. `compareForecasts()`
  (pure) pairs the buckets BY POSITION (October with October, Q1 with Q1;
  past the compared window's end a pair is null, its extra buckets
  `unpaired`), compares the window and each breakdown line's `window` cell
  (every `ForecastLine` now carries it: its periods together) with the same
  line's in the compared window, and adds a line found only there at zero.
  `changeOf()` is the one change (amount in cents, percentage to one
  decimal, null when nothing came before). The page: the cards' subs
  ("last year ₱… · +27.0%"), a note saying how the windows are read,
  Previous and Change on By period, In the window / Previous / Change after
  the count in the breakdown; the CSV appends `Compared period`,
  `Previous count`, `Previous value`, `Previous weighted`, `Change
  (weighted)` to each row (empty without a comparison); the paper adds the
  same columns and two totals rows.

### Sales: board, calendar, costing

- **A lead with a quotation is never a board card**, and every quotation value
  is `quotationValue()` — Insights, the board, Customer 360 and job orders call
  it rather than a fourth lambda. A won or lost quotation leaves the board
  once its decision is older than the window (`decidedWithinDays`); one whose
  decision carries NO date (imported, continued) stays — `buildBoard` used
  to drop it, so the list and the page showed a won quotation the board did
  not (2026-10-10).
- **The board wears SCORO's dress** (2026-10-07, the owner's pipeline
  screenshots): each column is a tinted band — stage, "N deals", "value
  (Total sum)" — mapped by POSITION onto SCORO's ladder (`COLUMN_TONE`:
  lead stages and drafted quotes = Opportunity cream, SUBMITTED =
  Negotiation orange, NEGOTIATION = Closing light green, WON = Confirmed
  green), tinted with the tone tokens' rgb values; a card
  is the deal's name in bold, the company under it, the owner's face
  top-right (name in the tooltip and aria), and a footer of age against
  amount. The field toggles still shape it. **The "This month forecast"
  column is gone** (2026-10-13, the owner's call): `GET /pipeline` sends
  no `forecast`, the board draws no such column and its CSV no such rows —
  the Forecast menu consolidates closing dates. The optional "This month
  forecast" tile (off by default) still reads `kpis.forecast*`.
- **A column draws its first twenty cards** (2026-11-13, the audit: the
  SCORO import left 262 cards in Opportunity and a page 51 screens tall):
  `COLUMN_LIMIT` in `Pipeline.tsx`, then "Show all N — M more" / "Show the
  first 20" per column (of the visit, never saved); the band keeps the full
  count and sum. The toolbar carries the **Sort** (the view's own `sort`) and
  **Overdue only** (`overdueOnly()`, counts and sums narrowed with it). The
  working view opens with **Completed folded** — `DEFAULT_VIEW.collapsed`,
  and a view stored before takes it and the Weighted value tile ONCE
  (`VIEW_REVISION`, the view's `m`). The tiles say what they count: **Open
  quotations**, **Open value**, **Weighted value**. "Create project ›" shows
  on a won card only while it is not booked (Confirmed), never on a
  Completed one.
- **"Forecast deal" on the board is manual forecast input** (the owner's
  call): "+ New → Forecast deal" asks company, value, probability and
  expected closing and files a LEAD with `source: "Forecast"` — the
  pipeline stays a view over leads and quotations (no third record), the
  card appears at once, and value × probability joins the month its
  expected closing names. Hand-typed forecasts stay tellable by source.
- **The stages are SCORO's statuses, as data** (2026-10-07, the owner's
  pipeline and status-settings screenshots): `shared/pipelineStages.ts`
  holds `DEFAULT_STAGES` — Opportunity (10%, cream), Negotiation (50%,
  orange), Closing (90%, light green), Confirmed (100%, green), Completed
  (100%, blue), Lost (0%, off the board), On hold (says nothing, off the
  board) — each gathering the fine statuses and board columns that stand in
  it. **Completed is derived**: a won quotation with a sales order or a
  project (`Card.booked`; `stageOfCard()` gives the booked WON card the
  later of the two stages sharing the column). Admin › Pipeline Stages
  (`admin.pipeline_stages.*`, `GET/PUT/DELETE /pipeline/stages`, one
  Setting `pipeline.stages` of overrides merged by `mergeStages()`) changes
  what SCORO lets an administrator change — name, odds, colour, "in active
  list" — and never which statuses a stage gathers nor the fixed odds
  (Confirmed/Completed 100, Lost 0, On hold null: a won deal weighted at 90%
  misstates the forecast). The board (`GET /pipeline` carries `stages`, and
  each card its `stage`) draws SCORO's six bands by default — the "Stages"
  view, tinted with the stage's own colour through `--stage-color` — and
  "All steps" is G-CORE's eleven fine columns; a drop on a stage resolves to
  the first of its columns the server allows (`stageTarget()`), so the move
  rules stay the one `allowedTargets`. The summary strip is SCORO's six
  tiles in its order (Total, Average quote, Average discount, Sum, Margin,
  Overdue). The CSV twin appends a Stage column.
- **The stage sets the odds** (2026-10-07, the owner's SCORO status
  settings): `stageProbability()` / `probabilityAfterMove()` (in
  `shared/pipelineStages.ts`, re-exported by `shared/pipeline.ts`) read the
  configured stages — opportunity stages (every lead stage before a
  decision, `QUOTATION_CREATED`, a drafted quote) 10%, SUBMITTED 50%,
  NEGOTIATION 90%, WON 100%, LOST 0%, On hold says nothing, by default.
  Both PATCH routes apply it on a stage move (`await pipelineStages()`)
  UNLESS the same request typed a probability (an explicit value is
  somebody's judgement), a move within one band keeps a typed value, and
  the lead that follows a quotation's outcome takes the stage's odds too.
  The record pages still override afterwards — the stage only sets the
  starting odds, exactly as SCORO's statuses do. verify-pipeline sets an
  administrator's `pipeline.stages` aside for the run, as verify-sales does
  with the PDF layouts.
- **The quotation page prints the STAGE as its status** (2026-10-08, the
  owner's call: "if dragged to another column, the quotation also changes
  its status" — it always did, but the page printed the fine step,
  Submitted, where the board printed its stage, Negotiation, and "Closing"
  on the board read "Negotiation" on the page). `GET /quotations/:id`
  carries `stage` and `stageLabel` (`quotationStage()`, booked-aware, so a
  won quotation with an order reads Completed) and `quotationStages` — each
  stage a quotation can stand in, as Admin › Pipeline Stages names it, with
  the fine outcomes it gathers — so the page needs no pipeline right. The
  pill, Previous status, the days-in-status line, the Change status menu,
  the Modify page's Status and the list's mass action all speak stage names
  (`OUTCOME_STAGE` / `stageLabelFor()` / `stageKeyFor()` in
  `Quotations.tsx`), while every VALUE stays the fine outcome the PATCH
  takes; the fine step is named under the pill ("Step: Submitted"). After a
  drop in the board's Stages view the toast names the stage dropped on, and
  the owner's bell says "moved to Closing (negotiation)" — the stage first,
  the step after it where the words differ. verify-pipeline asserts the
  board card, the list row and the page agree after a drop.
- **Hold and Cancel on the Move menu** (2026-10-13, the owner's call).
  **A quotation can be put on hold**: `ON_HOLD` is a `QuotationOutcome`,
  NOT open — the forecast, the open counts and the open filters list
  OPEN / SUBMITTED / NEGOTIATION and so leave it out; a leaver's clearance
  counts it. It stands in the board's parked On hold column and the On
  hold stage (`columnFor`, `quotationStages()` now lists HOLD; the board
  query fetches held quotations), `allowedTargets` puts an open card on
  hold and a held one back on an open stage or Lost — never straight to
  Won — and its lead follows to ON_HOLD and back. SCORO's "Hold" imports
  as ON_HOLD. **Cancel is Lost with a kind**, not a stage:
  `Lead.lostKind` / `Quotation.lostKind` (`LostKind` LOST | CANCELLED,
  null unless lost), set by the PATCH's `lostKind` through
  `lostKindAfter()` (`shared/pipeline.ts` — LOST by default, cleared on
  leaving Lost, a 400 without Lost); the lead takes its quotation's kind.
  A cancelled one reads "Cancelled" wherever its stage is named
  (`cancelledLabel()` in `routes/sales.ts` — the list rows, the quotation
  page, the lead rows; "Cancelled because" on the pages, "Cancelled:" on
  its card) and counts as NEITHER won nor lost: the board's `lostCount`
  and Insights' lost counts, win rates and lost reasons leave it out
  (`NOT_CANCELLED` in `routes/insights.ts`, null-safe), `cancelledCount`
  and Sales Analytics' `cancelled` say how many; SCORO's "Cancelled"
  imports cancelled. The Move menu offers "Put on hold" and "Cancel…"
  (the reason asked in the confirm bar) in both views; the quotation page
  has "Cancel quotation" and the lead page "Cancel lead" in ⋯ beside
  Mark lost, and the quotation list's Change status gains On hold and
  Cancelled.
- **Who moves a quotation's STATUS is `shared/quotationMovers.ts`**
  (2026-11-14, the owner's call: "only the owner of the quotation can move
  the status, or the System Administrator, or the team leader or sales
  manager, and/or the CEO"): its owner, a super admin, the CEO / President
  (role key `ceo`, any quotation), and a Team Leader or Sales Manager
  (`team_leader`, `sales_manager`) of the QUOTATION's team — the team picked
  on it, else its owner's; their own team, or one whose Team managers post
  names them or shares their team's. **Manage Team / Manage All no longer
  move a status by themselves** — they still edit the quotation's other
  details. `moverScope(me)` (one read of the team posts) then
  `mayMoveQuotation(scope, { ownerId, teamId })`; `basicMoverScope(me)` is
  the same from the login alone, what the pure `buildBoard` falls back to.
  `PATCH /quotations/:id` refuses a changed `outcome` with `MOVER_REFUSAL`
  (403), and lets a mover who is not the quotation's editor send only
  `outcome`, `lostReason`, `lostKind` and `probability` (the route's
  `gops.quotations.edit_own` guard still stands). The board card's
  `canMove`, the list row's `canMove` (the mass Change status plans with it)
  and `GET /quotations/:id`'s `canMove` (Change status, Mark as sent, Mark
  lost / Cancel on the page; the Status select on both Modify pages, greyed
  with the reason) all read it. A LEAD's card is still its editor's
  (`canEditRecord`). verify-pipeline pins it.
- **The move rules are `assertLeadStatusChange` / `assertOutcomeChange`** in
  `shared/pipeline.ts`, called from the PATCH routes; the board's drop targets
  come from `allowedTargets()` on the same rules. Do not add a board-only move
  endpoint or re-implement the rules in a page — three screens would then refuse
  different things.
- **`buildBoard()` is pure; `GET /pipeline` only fetches.** Test board arithmetic
  in `verify-sales.ts` and reconciliation in `verify-pipeline.ts`. Weighted sums
  round once at the end; summing rounded cards drifts. The CSV twin is
  `/api/pipeline/board.csv` — Express never hands the router `/api/pipeline.csv`.
- **Every calendar renders through `components/MonthCalendar.tsx`.** Callers hand
  it `CalendarEvent`s already bucketed on a local day key (`dayKeyOf`) and toned
  through `statusTone(status, extra)`. Do not draw a second grid or put a
  status-to-colour rule in a caller.
- **Calendar view and position live in the URL** (`?view=&month=&week=`,
  `?date=` as an alias), never in localStorage — a calendar that opens on the
  month you last looked at opens on the wrong month.
- **Fetch on `nav.windowKey`, never on `from`/`to`**, and `to` is the last grid
  day at 23:59:59.999 local: the API's `lte` is inclusive, and a window ending on
  midnight counts that instant in two windows. `verify-calendar.ts` proves a
  boundary activity lands in exactly one.
- **Never `new Date('YYYY-MM-DD')` in the browser** — that is 08:00 Manila. Use
  `parseDay`/`dayKeyOf` from `web/src/lib/day.ts`, which is DOM-free so the verify
  script can import it.
- **One roving tab stop per calendar grid**, and DOM focus follows only keyboard
  moves, so a toolbar click leaves the person on the button they pressed.
- **`activityWhere()` in `shared/activities.ts` is the one rule** for which sales
  activities a query means (inclusive `lte`, 14-day default). Activity writes are
  audited like every other write.
- **Leads print** (2026-10-07): `GET /leads/:id/pdf` is the whole lead on
  paper (details, enquiry, costings, quotations, activities,
  notes) under the lead's own visibility rule, and `GET /leads/pdf` — above
  `/:id`, the route-order trap — is the LIST as the screen shows it, through
  `leadListWhere()`, the same where-builder the list uses, so the paper never
  shows a different set (its filter line says what narrowed it; capped at
  1,000 rows). Both audit EXPORTED; the list export's entityId is `list`.
- **The leads list is the quotation list's layout** (2026-10-08): the board's
  stages a lead can stand in as a Stage filter (`?stage=`: Opportunity,
  Negotiation, Closing, Confirmed, Lost, On hold — `leadStages()` /
  `leadStage()` / `leadStageStatuses()` in `shared/pipeline.ts`, the board's
  own `statuses` lookup; never Completed, which is a quotation's; the
  counts still come as `summary.tabCounts`), the fine
  status still a column (with its stage under it) and a filter, Filters
  (status, owner, added by, customer, Added — a timestamp, Manila days — and
  Expected closing — a DATE), summary cards of the count, the estimated and
  the weighted value and My team (`leadListSummary()`, summed in centavos),
  the printed list and mass actions. **The customer filter's key is `clientId`, never `customerId`**:
  this page's `?new=1&customerId=` is the "new lead for this customer"
  hand-off, and a list must not eat it (rule 16). `leadListWhere(me, q,
  stages)` returns `{ base, where }` and feeds the rows, the summary and the
  paper. Mine for `edit_own`/`edit_all` holders, All for a reader. **Mass
  actions are Change status and Assign to**, each the ordinary
  `PATCH /leads/:id` per row (the move rules, the stage's odds, the new
  owner's notification and the audit row are the PATCH's): the statuses
  offered are a lead's own (New … Costing, On hold, Lost — one reason for
  all), never the quotation stages, and a lead with a quotation stays — it
  moves with its quotation (`planLeadMove()` in `Leads.tsx`). Rows carry
  `stage`, `stageLabel` and `canEdit`.
- **A lead says who added it** (2026-10-06): `Lead.createdById`, set once on
  create and never edited, is the list's "Added by" column (with the date) and
  `?createdById=` filter, and the lead page's "Added by" row. It is not the
  owner — a manager often records an enquiry and assigns it on.
- **The calendar's activity form picks no lead, quotation or customer**
  (2026-10-07, the owner's call) — **reversed on 2026-10-08**, when the
  owner asked for SCORO's New event dialog, whose Links panel names the
  customer, contact person, project, quotation and lead (see "The activity
  form is SCORO's New event dialog" under the calendar notes). `ActivityLog`
  on the lead, quotation and customer pages still sends its own links.
- **"Start costing" moves a lead forwards only** (from NEW, CONTACTED, QUALIFIED
  or SITE_VISIT to COSTING), and the lead lookup runs before `nextNumber` so an
  unknown lead burns no number. `PATCH { leadId }` is a correction and moves
  nothing.
- **A sales activity has Starts and Ends, invitees and a reminder**
  (2026-10-06). `durationMinutes` stays the stored figure: the form sends
  `endsAt` and the API derives the duration (5 minutes to 7 days), and every
  response carries `endsAt`. `SalesActivityInvitee` (one row per person,
  cascade) holds the others asked along; an invitee must hold
  `gops.calendar.view_all` (the notification links to the calendar), except
  one invited before losing it. Invitees are told on save
  (`activity.invited`); moving or cancelling tells everyone already on it
  (`activity.updated`), never the person who made the change. "Whose
  activities" and `activityWhere({ assignedToId })` match the assignee OR an
  invitee, and the My Work provider in `routes/workspace.ts` does the same.
  **Telling people is `tellAboutActivity()`**: a bell each, plus an email
  each through `shared/mail.ts` when SMTP is set, sent after the save and
  never allowed to fail it. No SMS (the owner's call).
- **The sales calendar has a Day view, and the day and week views are a
  time scale** (2026-10-08, SCORO's scheduling): `CalendarView` is `day |
  week | month` (`useCalendarNav` carries `?day=` beside `?week=` and
  `?month=`, `goToDay()` opens a day; the other calendars keep `views:
  ['month']`); `windowFor('day', key)` is the one day. `TimeGrid` in
  `Calendar.tsx` draws an hour gutter, a column per day, all-day items (a
  service visit) in a row over the hours, and each activity a block sized
  by its Starts and Ends — placed with `calc(minutes / 60 * var(--cal-hour))`
  on the one token, never a pixel — in lanes where blocks overlap. **A
  half-hour slot shows "+" under the pointer and books that time** (the
  form opens on it, an hour long); the slots are not tab stops — "+
  Schedule" on the focused day is the keyboard's way. The arithmetic is
  `web/src/lib/timeGrid.ts` (`blockSpan`, `placeInLanes`, `slotAt`,
  `minutesLabel`), DOM-free and pinned by verify-calendar; an activity
  across midnight is clipped to each day it touches. The month's day click
  opens the day.
- **Activity types are data** (2026-10-08, SCORO's customisable types):
  `SalesActivityType` (Admin › Categories › Activity types,
  `/api/reference/activity-types`, `admin.categories.*` to change, anyone
  signed in to read) — name, colour (the chip's edge, on the month grid and
  the time grid), order, active. An activity carries the type's KEY
  (`SalesActivity.typeKey`; the key is derived from the name once and never
  changes, so a rename rewrites nothing); the enum column `type` stays one
  deploy as the fallback — the six built-ins are seeded under the enum's
  own keys (`seedActivityTypes()`, which also backfills `typeKey` from
  `type` once), a custom type is written as OTHER in it, and every reader
  takes `typeKey ?? type`. Every activity leaves the API with `type` (the
  key) and `typeName`. A new activity must take an ACTIVE type (400
  otherwise); the type an activity has may stay on it after it was
  deactivated. The six built-ins are never deleted and OTHER never
  deactivated; a custom type in use is deactivated, not deleted.
- **Birthdays and work anniversaries are derived, never stored** (2026-10-08,
  the owner's call): `shared/celebrations.ts` reads each active employee's
  `birthDate` and `dateHired` on the fly (`annualDayIn` — a 29 February keeps
  to 28 February in a common year; `occurrencesBetween` — the date itself is
  no occasion). `GET /employees/celebrations?from=&to=` (above `/:id`, anyone
  signed in, at most a year) feeds the sales calendar's **People layer** —
  on by default, `?people=0` hides it, all-day chips "🎂 Maria Santos turns
  34" / "🎉 Juan dela Cruz · 5 years with us", the age and the years shown
  to everyone as the owner asked, a chip opening the employee record only
  for `ghr.employees.view_all` — and a `registerSchedule` provider puts the
  day's into My Work's Today as all-day rows (`startsAt === endsAt`, kind
  `celebration`). **The greetings are the one thing here that writes**:
  `sendDueGreetings(now)` runs on the activity reminders' minute tick, from
  the Manila hour HR sets, and CLAIMS a `Greeting` row (unique on employee,
  kind, year) before anyone is told — the celebrant gets a bell
  (`greeting`) and an email where SMTP is set, everyone else a one-line
  bell when "Tell everyone" is on. The templates are `hr.rules.greetings`
  (`GreetingSettings`, `GREETING_DEFAULTS` in `shared/hr.ts`; `{first}`,
  `{name}`, `{company}`, `{years}`, `{n}`), edited on HR Settings'
  Greetings card, which PUTs only `{ greetings }` — the route merges a
  partial over what is stored. verify-calendar pins the leap-day rule, the
  feed, the My Work rows, the hour gate, the once-only claim and the
  settings merge; its celebrant's names carry the TAG so cleanup can take
  the office's bells back.
- **Invitees answer Going / Maybe / Not going** (2026-10-08, SCORO's visual
  confirmation): `SalesActivityInvitee.response` (`InviteeResponse`, the
  meeting's enum — PENDING is "No reply") and `respondedAt`. `POST
  /activities/:id/respond { response }` is the invitee's alone (403 for
  anyone else, 409 once the activity is done or cancelled); whoever booked
  it is told (`activity.responded`, "Maria is going: …"). Every read with
  invitees carries `responses: { going, maybe, notGoing, noReply }`, so a
  chip says "✓2 ✗1 ?3" (readable without colour) and My Work's row says
  what the viewer answered. **Clicking an activity opens its own page**
  (2026-10-08, SCORO's event page, the owner's screenshot):
  `/g-ops/calendar/activities/:id` (`pages/sales/ActivityPage.tsx`,
  `gops.calendar.view_all`) — the date as a block, the title, the status
  and type, when and for how long ("8h 00min", `durationLabel`), where,
  the people on it as faces (`Avatar` on `photoPath`, which the activity
  reads carry) with their answer under each, "Open in Google Calendar ↗"
  (`googleCalendarUrl` on `GET /activities/:id`, the meeting's hand-off
  from `shared/calendar-links.ts`, for a planned activity), Details,
  Description, **Responses as a table grouped Going / Maybe / Not going /
  No reply with when each answered** (the thing SCORO's page lacked, the
  owner's ask), the invitee's own Going / Maybe / Not going buttons, Files
  (attachments on `sales_activity`), and Modify (the form, `ActivityModal`
  exported from `Calendar.tsx`), Mark done and Cancel, confirmed in the
  page. `activityLink()` in `shared/activities.ts` is where every
  notification about an activity lands; the calendar's old
  `?activity=<id>` link redirects there, carrying `?respond=`. The
  invitation email carries Going / Not going / Maybe links
  (`activityEmailText`, `respondLinks`): `?respond=` on the page records
  the answer on opening, for the invitee only, then drops out of the URL.
- **The activity form is SCORO's "New event" dialog** (2026-10-08, the
  owner's first screenshot: "make it as reference for calendar"):
  `ActivityModal` in `pages/sales/ActivityForm.tsx`, opened by "+ New activity"
  and a time-grid slot on the calendar and by Modify on the activity's page;
  what the three screens share (the `Activity` row, the answers, the
  reminders, the types' stand-ins) is `pages/sales/activityShared.ts`, no
  React, so none imports another. The event on the left — Date, Start,
  Duration in hours and minutes with "Ends 11:30 AM" under it, All day,
  Private, Repeat (new only), Title, Activity type, Booked for, Address,
  Conference call link, Description, Reminder, Status (existing) — and
  beside it **Participants** (`PeoplePicker`, now with faces: `photoId` on
  its `Person`, which `/users/lookup` sends as `photoPath`) and **Links**:
  Customer (`CustomerPicker`), Contact person (the customer's contacts from
  `GET /customers/:id`), Project (`/jobs/lookup`), Quotation and Lead (the
  ordinary lists' `search=`), each offered only to a viewer who may read
  that record and otherwise shown as "(kept)". **This reverses the
  2026-10-07 "the calendar's form picks no lead, quotation or customer"
  decision** — SCORO's dialog has them and the owner asked for SCORO's
  dialog; `ActivityLog` on the record pages still sends its own links. The
  foot is SCORO's: Save, **Save and open** (the page) and **Save and add
  another** (the form stays, blank, on the same time; `onSaved(saved,
  action)`) — the last two on a NEW activity only. Removing is the
  activity page's ⋯ (rule 19): "Delete", or "Remove this one" / "Remove
  this and later ones" on an occurrence of a series, each asking first. Not here, on purpose: SCORO's Busy (no
  availability view), Shared resources (no resource booking), rich text
  (every note in the app is plain) and Add file (files go on the page once
  it exists). The columns: `SalesActivity.allDay`, `isPrivate`, `callLink`
  (http(s) only, `safeHttpUrl`), `contactId` (must be one of the customer's
  contacts, so a contact needs its customer — `checkActivityLinks()`),
  `jobId` (exists, not cancelled), `createdById` (who booked it, shown on
  the page), `seriesId`.
  - **All day** snaps Starts to the day's Manila midnight
    (`allDayStart()`) and runs whole days (a 10-hour "all day" is a 400);
    `toEvent` gives it `time: null`, so the grids draw it in the all-day
    row beside the service visits.
  - **Private is SCORO's "Personal"**: `maskPrivate()` in
    `shared/activities.ts` is applied to every read that leaves the API
    (the list and the one; My Work lists only the viewer's own). Someone
    not on it — not booked for it, not invited, not the one who booked it
    (`isOnActivity()`) — reads "Busy" with the time and the person and
    nothing else: no notes, address, call link, links, invitees or Google
    hand-off, `masked: true`; the page shows the title "Busy", one line,
    and no buttons; the PATCH and DELETE are a 403 for them. A super admin
    sees it whole, as they do every record.
  - **Repeat is rows, never a rule**: `repeatOccurrences(first, every,
    until)` (pure, verify-calendar) steps a day, a week or a month on the
    Manila wall clock — a monthly booking on the 31st falls on 28 February
    and is back on 31 March, counted from the first each time — up to and
    including the last Manila day `until` names, at most `MAX_OCCURRENCES`
    (60; more is a 400 before anything is written). `POST /activities`
    writes every occurrence in ONE transaction, each an ordinary activity
    carrying the first one's id as `seriesId` (the first carries its own),
    with its own invitees, reminder and audit row; the invitees are told
    ONCE, the body saying how it repeats ("repeats weekly until Mar 24,
    2031 (4 times)"); the response carries `occurrences`. Editing an
    occurrence edits that one. `DELETE /activities/:id?series=upcoming`
    removes it and every LATER PLANNED occurrence of its series (a past or
    done one is a record and stays), answering `removed`.
- **Reminders are the one thing G-CORE runs on a timer.** `reminderMinutes`
  is null, 15, 60, 120 or 1440 (`REMINDER_MINUTES`).
  `startActivityReminders()` (called from `index.ts` after `listen`, never
  from a script) runs `sendDueReminders()` once a minute; each due reminder
  is CLAIMED with a conditional `updateMany` on `reminderSentAt: null` (and
  the start and offset it was read with) before anyone is told, so two ticks
  or two processes never send it twice. A reminder whose moment passed while
  the API was down still goes before the start; one for an activity already
  started is never sent. Changing the time or the offset clears
  `reminderSentAt`. Everything else that looks scheduled (expiry, missed
  visits, evaluations due) is still swept on read — do not move those onto
  the timer.
- **"Assign costing" replaced the lead page's "Start costing"** (2026-10-06,
  the owner's call): a panel in the page, never a dialog. `POST
  /costings/assign { leadId, assigneeId, note }` needs the right to EDIT THE
  LEAD (`gops.leads.edit_own` + `canEditRecord`), not to cost; the ASSIGNEE
  must hold `gops.costing.create`. It creates the DRAFT in the assignee's name
  (`ownerId`), with the lead's customer and site, `assignedById`,
  `assignedAt` and `assignmentNote`, numbers it with the caller's `tx` after
  every refusal, moves the lead forwards only (same rule as below), notifies
  the assignee and audits. Picking yourself opens the new costing's sheet.
  The lead page lists each costing with whose it is and who assigned it,
  when; the costing page shows "Assigned by". The picker is
  `/users/lookup?holding=gops.costing.create`.
- **A lead's costing is handed to SEVERAL people, each their part**
  (2026-11-13, the owner's call: the Technical Manager costs the site
  deployment, a project engineer the controller or pump skid). `POST
  /costings/assign` takes `assignees: [{ assigneeId, part?, note? }]` (1–8;
  the old single `assigneeId` + `note` still works): ONE draft costing per
  row in that person's name, `Costing.assignedPart` kept and leading the
  title ("Site deployment — <company> — <enquiry>"), each person told —
  and told who costs the other parts — each audited. With more than one row
  every row names its part (a 400 naming the row), the same person twice
  for one part is refused, and one person who cannot cost refuses them all
  before a number is taken. Each costing goes through the costing route on
  its own; the quotation and the project are built from them together (the
  entry below). `AssignCostingPanel` is rows with "+ Add another person";
  the lead page names each costing's part.
- **The Leads list opens on leads still being worked** (2026-11-13, the
  owner's call: "if a quotation is already created it should be removed
  from the list"): the declared filter `working=yes|no` (no quotation yet /
  has one; an unknown value a 400), `defaultFilters` adds `working: 'yes'`
  beside the year — a bare visit only, so the pipeline's "Open as list" and
  every filtered link still list all. Rows carry `costingBrief` (who costs
  it, each part, its status) for the **Costing** column; a lead with no
  estimate reads "not estimated", and the Estimated value card says how
  many (`summary.unestimated`). The number stays on one line (`.nowrap`).
- **A quotation or a project may come from SEVERAL costings** (2026-10-19,
  the owner's call: "sometimes there will be 2 costings to generate the
  quotation or project"). The first stays on the record's own `costingId`
  (`QuotationRevision.costingId`, `Job.costingId`); the others are
  `QuotationRevisionCosting` / `JobCostingLink` rows, in order — and
  `shared/costingSets.ts` is the only reader and writer of that split
  (`revisionCostingIds`, `jobCostingIds`, `setRevisionCostings`,
  `costingIdsOf(body)` — `costingIds` beats the old single `costingId`,
  which every caller may still send). **The quotation**: `POST /quotations`,
  `PATCH …/revisions/:id` take `costingIds`; "Fill from costing" and
  `GET /quotations/costing-lines?costingIds=a,b` write / preview
  `quotationLinesFromCostings()` — each costing's scope as before, one after
  another, a SUBHEADING naming each costing only where there is more than
  one; a new revision keeps them all; `GET /quotations/:id` sends each
  revision's `costings`. The editor has "+ Add another costing" under
  Costing. **The project**: `POST /jobs { costingIds }` and a job order's
  approval (the value revision's costings) go through `costingsForJob()`
  (each one `costingForJob`'s checks: decided, the project's customer, a
  scope adding up to its own contract value) and `createJobRecord(tx,
  costings[])`: the contract value their sum, the scope items both scopes
  in order, EACH costing's plan from the project's start (two scopes worked
  side by side) and the target end the later finish, one BUDGETED row per
  costing and bucket (`sourceId` names the costing), every one FINAL;
  "Plan from costing" plans each costing's own sections the same way.
  `GET /jobs/:id` sends `costings`; the list's expected margin, the
  pipeline board's margin, a purchase requisition's costing suggestions
  and a job order's Labor (`costingLabor(ids)`, `laborTally` naming
  "A + B") read them all. A costing on either list counts as built on: it
  is not deleted (a 400 naming the revisions or projects), not pulled back
  while a project stands on it, and its page lists them; a job order
  pulled back puts each costing its build finalised back to draft. The new
  project form has "+ Add another costing" too (`?costingIds=a,b` from the
  quotation's Create project), and the project's Costing tab draws a card
  per costing.
- **A duplicated costing copies the numbers and not the history** — DRAFT, owned
  by the copier, no lead, revisions or jobs, totals recomputed through
  `recalc(tx)` rather than copied, so it can never carry a figure its own lines
  do not add up to.

### Delivery and procurement

- **A job's customer is its costing's customer**; `POST /jobs` refuses another.
  **A renewal is one transaction**: `renewedFromContractId` forces
  SERVICE_CONTRACT and writes the DRAFT contract with the job, so a refused
  renewal leaves no job behind. `renewalTerm()` keeps whole-month terms whole.
- **Turnover registers equipment, then moves the status** — never a TURNED_OVER
  job with nothing in the installed base.
- **`GET /jobs/lookup` excludes COMPLETED and TURNED_OVER** unless
  `?includeClosed=true`; equipment registration and supplier bills need it.
- **Cross-module cards are hidden, not empty, without their `view_all`**, and a
  card reading another module's list with `?jobId=` re-checks each row's job on
  the client, so a register that has not learned the filter shows nothing rather
  than every project's documents.
- **Overtime on a project shows the posted amount only**, never the rate, even
  though the list endpoint returns it.
- **A PO is edited only while DRAFT, by its author or `edit_all`**
  (`canEditRecord` in `poForEdit()`), and every edit audits. A direct-to-job PO
  line must name its cost category (`requireCategory()`) — without it the
  approved order commits nothing for that line. An order from an awarded canvass
  keeps its supplier; the link is derived (`awardedCanvass()`), there is no
  `canvassId`.
- **Stock value is `stockOnHand()` everywhere** — the G-CHAIN dashboard,
  `/inventory/reports/summary` and Insights. **A dashboard never prints a zero
  it could not count**: `chainOverview()` returns `null` for a figure the caller
  cannot open, and the tile prints "—".
- **Supplier bills appear on a PO or receiving only for `gfin.ap.view_all`**
  (`billsVisible`); a link to a bill the reader cannot open is a 403 waiting to
  happen.

### Aftermarket: Service Schedule and job orders

- **The register asks for an equipment type, an address and a specification**
  (2026-10-07, the owner's call). "Equipment type" is still
  `InstalledAsset.name` — text, with suggestions from `EquipmentType`
  (seeded CAPSLOCK: COMPRESSOR, DRYER, FILTER, GENERATOR, PUMPS, VFD,
  INSTRUMENT, FIRE PUMP, OTHERS; anything typed since is remembered through
  `rememberEquipmentTypes`, upper-cased, `GET /installed-assets/types`).
  `address` is where the machine is, free text — the form no longer offers
  the CustomerSite picker, but `siteId` stays and is still written by the
  turnover flow; screens show `site?.name ?? address`. `capacity` is now
  labelled Specification (voltage, power, flow, pressure, application);
  `location` is "Location". The form's Customer is predicted from
  `/customers/lookup` as it is typed, and — for a `gops.customers.create`
  holder — "Add as a new customer" files one properly (name + industry)
  through the ordinary `POST /customers` before registering.
- **The register prints**: `GET /installed-assets/pdf` (above `/:id`) is the
  list as the screen filters it, through `assetListWhere()`, the list's own
  where-builder; audited EXPORTED with entityId `list`. The toolbar's own
  Export stays the Excel-ready CSV twin.
- **`regenerateSchedule` only touches GENERATED visits** (`sequence: { not:
  null }` in both the delete and the kept count). A hand-booked call-out or a job
  order's visit has no sequence and must survive; this `where` is the one place
  such a visit could be deleted silently — do not simplify it.
- **`GET /service-visits/calendar` is a range feed** (≤ 62 days, runs
  `sweepOverdue()` first) and `GET /service-visits/:id` is what every `?visit=`
  link depends on. Both sit above the other visit routes — the
  `/overtime/chargeable` route-order trap.
- **Overdue is derived, missed is swept.** Cancelling a visit requires a written
  reason. A visit takes exactly one report (a second is a 400, not a
  unique-constraint 500), and the report takes the visit's facts.
- **A returned (REJECTED) service report is edited and resubmitted**; freezing it
  left its visit unable ever to complete.
- **The job order is the PROJECT WORK ORDER** (2026-10-09, the owner's call;
  a request for service work on a registered machine before that). Sales
  raises it for a customer with its LINKS — the quotation (any one still on,
  **one under negotiation included**), the sales order and/or the project —
  the project's name, the contact and their number, the **target start and
  target finish** (the working days, Mon–Sat, between them are `workingDaysBetween()`
  in `shared/day.ts`, computed and never stored; `requestedFor` mirrors the
  start so one index serves both shapes), the **scope of work in one box**,
  the amount, Customer PO, and the **personnel to send**: project manager,
  project engineer, project lead (one each) and project support
  (`JobOrderSupport`, any number). No equipment, no kind, no urgent flag,
  no charge basis any more — `kind`, `urgent`, `assetId`, `chargeBasis`,
  `contractId` stay on the table for the orders raised before, which print
  without them. Linking a quotation fills the name, contact, number, site
  and amount (`/job-orders/options` sends each quotation's net and whether a
  costing stands behind it, and the customer's live sales orders); a sales
  order must book the quotation the order keeps. "Mine" is what you raised
  OR are sent on (`mineWhere`).
- **A job order's route stays inside the preparer's team, never the CEO**
  (2026-10-16, the owner's report: Brian Jay, UIT's Technical Manager, was
  not on his own order and it went to the CEO): the route has
  `preparerSigns` and `standIns` (once, `seed.jobOrderPreparerSigns`), its
  Team Leader step falls back to `team_leader` (was `sales_manager`), and
  `holdsStep` counts a PROJECT_MANAGER step as the preparer's when the order
  names them as its Technical Manager, or names none and they hold the role
  — so a Technical Manager / Team Leader signs his own order's steps at
  submit.
- **The route is the Technical Manager named ON THE ORDER, then the
  salesperson's team leader**: seeded "Job order — project manager then
  team leader" (the name kept, so the seed finds it) — step 1 "Technical
  Manager", the engine's PROJECT_MANAGER type reading the request's own
  `projectManagerId` (`ApprovalRequest.projectManagerId`,
  `ApprovalContext.projectManagerId`, read before the job's; `ctxOf(request)`
  is what every engine read passes; the `technical_manager` role on the
  requester's team when none is named or they raised it), step 2
  SUPERVISOR falling back to `sales_manager`. "Job order — service
  manager" is RETIRED.
- **Approval BUILDS THE PROJECT** (the owner's choice over booking a visit):
  `settleJobOrder` claims PENDING_APPROVAL → APPROVED with a conditional
  `updateMany`, then — for an order with no project yet — reads the linked
  quotation's value revision's `costingId`, checks it through
  `costingForJob()` and writes the job through **`createJobRecord()`**, both
  exported from `routes/jobs.ts` and the SAME code `POST /jobs` runs, so a
  project comes to be one way: named as the order names it, `startDate` the
  target start, `targetEndDate` the target finish, the order's PM as its
  manager, the quotation revision linked only when APPROVED (a revision
  under negotiation stands behind no job), the costing marked FINAL. An
  order already linked to a project builds nothing; one whose quotation has
  no usable costing is still approved — the decision stands — and its trail
  and the requester's bell say why, for the project to be built by hand.
  A double settle builds nothing twice (verify-aftermarket). **A job order
  posts no cost**; cost reaches its project through overtime, PRs, stock
  issues and claims. Orders raised as service calls before keep their
  visit: the report on it still completes the order in `onReportSettled`.
- **The list is the owner's sample** (2026-10-16): JO No., Date requested,
  Requester, Assigned personnel (`assignedToId`, one login — who does the
  work), Team (`JobOrder.teamId`, the requester's unless picked),
  Task / scope summary (`title` over project and customer), Amount and
  Status in his words — `stageLabel`: Draft, TM Approval / TL Approval
  (the open step, `stageWords`), Accepted (approved, no project), In
  Progress (its project running), Done, Returned, Cancelled. Cards: Total
  job orders, Pending approval, In progress, Total value (under the
  visibility and scope, never the filters). Filters add requester,
  assigned personnel and date requested; `status` takes several,
  comma-separated. "+ New Job Order Request" opens the form with Team,
  Assigned personnel and Task first; **Submit Job Order Request** saves and
  sends it in one click ("Save as draft" beside it). **Generate Report** is
  the shared dialog over `GET /job-orders/pdf` and `GET /job-orders/csv`.
  The customer stays required (approval builds a project for it).
- **The amount is the LABOR CHARGE to Project Management** (2026-10-16,
  the owner's call): by default the Labor bucket (`LAB`) of the costing
  behind the linked quotation (`costingLabor()` in `routes/jobOrders.ts`;
  `/job-orders/options` sends each quotation's `labor`), else the linked
  document's net as before. **The Technical Manager's approval agrees a
  different Amount** (2026-10-16, the owner's call, replacing the hard
  tally of the day before): `laborTally()` reads the Amount against the
  costing's Labor cost and nothing refuses a difference; `GET /:id` sends
  `laborTally` (the page's "Costing Labor" row, the difference said) and,
  once approved, `settleJobOrder` builds the project and records the
  agreement — `JobOrder.laborCostingAmount`, `laborAgreedById` (who signed
  step 1), `laborAgreedAt`, the "Amount agreed" row and the trail. The
  label stays "Amount" (the owner's call); the form's hint says it is the
  labor charge and names the costing's Labor figure.
- **`/job-orders/options` feeds the form's pickers** behind the form's own
  permission; the people come from `/users/lookup`. The PDF prints the
  project, the links and amount, the scope, the personnel, and the route's
  steps as sign-offs through `approvalSlots` ("Pending" until signed) with
  the customer's acknowledgement slot last.
- **Section photos** are attachments on `service_report` with entityId
  `<reportId>~<sectionKey>`; `GET /service-reports/:id` returns them by prefix.

### CAD job orders: the design team's queue (2026-10-09)

The owner's call: "an additional menu for CAD J.O. … optimize the design
team, consolidating job orders: attach files, revision traceability, the
designer updates the status by percentage, the requestor comments for
changes, the designer sets the priority; there is a Designer Lead and a
Designer Support; the output is always a PDF for the requestor".
`/g-ops/cad-job-orders` under Project Management (Costing · Projects · Job
Orders · **CAD J.O.** since 2026-10-14 — pinned by verify-foundation), `gops.cad_job_orders`,
`routes/cadJobOrders.ts`, `pages/delivery/CadJobOrders.tsx`,
`styles/cad.css`, numbering type `cad_job_order` (CJO), verify-cad.

- **The requester's Team Leader approves it first** (2026-10-16, the
  owner's sample: "Initial status: TL Approval"; it was "no approval
  route" before). A new request is DRAFT; "Request for Approval" (`POST
  /:id/submit`, in the requester's name) sends it through the one engine —
  seeded "CAD J.O. — team leader" (SUPERVISOR, fallback `team_leader` on
  the team, `preparerSigns`, `standIns`) — as PENDING_APPROVAL ("TL
  approval"); `settleCadJobOrder()` puts an approved one into the queue as
  REQUESTED and only then tells the design team; a return or rejection is
  DRAFT again; `/withdraw` pulls it back, `/cancel` withdraws an open
  request in the same transaction; a draft may be deleted. With the route
  switched off, submit goes straight to REQUESTED. `GET /:id` lets the
  deciding Team Leader in through `mayDecide`. A request carries `teamId`
  (the requester's unless picked), an optional `amount` (PHP), a planned
  **Start date** on the form (`plannedStart`, never after the target date to
  finish; the page and the paper show it) and
  `startedAt` (stamped when first taken or assigned — "Date started"). The
  list's cards add TL approval and Total value; **the Progress cell is the
  ASSIGNED designer's slider** (`canProgress` per row; the lead no longer
  reports progress), and saving 100% moves it to FOR_REVIEW and tells the
  requestor. **Generate Report** (`components/ListReport.tsx`, shared with
  Job Orders): requester, team, designer, date requested
  (`createdFrom`/`createdTo`, Manila days) and several statuses (`status`
  comma-separated) — the list's own `GET /pdf` or `GET /csv`. Otherwise the
  rights below hold: still no money posted, and the rest of the lifecycle
  is the design team's. The rights are the registry's eight with
  two of them given a meaning: **`edit_all` is the design team** (Designer
  Lead and Designer Support, seeded roles `designer_lead` and `designer`;
  assign both in Admin › Users) — progress, revisions and priority on what
  is assigned to them, and taking an unassigned request; **`approve` is the
  Designer Lead's dispatch right** — assign, reassign and unassign any,
  close any. `edit_own` is the requestor on their own request (sales, sales
  managers, project managers, project engineers and service engineers hold
  `VIEW_OWN_SELF`); `view_all` is the design team, sales managers, PMs and
  executives. `flags(me, row)` in the route is the one rule for every
  button; the page draws what it says. The people picker is
  `/users/lookup?holding=gops.cad_job_orders.edit_all`.
- **The lifecycle**: REQUESTED → IN_PROGRESS (taken or assigned) →
  FOR_REVIEW (a revision submitted; progress 100) → COMPLETED (the
  requestor accepts; the designer or the lead may close it instead, WITH a
  note) or CHANGES_REQUESTED (the requestor's comment, `isChangeRequest`,
  pinned to the latest revision; reporting progress puts it back IN
  PROGRESS) ; ON_HOLD from either side with a reason, and Resume returns it
  to `statusBeforeHold`; CANCELLED by the requestor or the lead with a
  reason. A completed or cancelled request is a record: no edits. Accept
  and take are conditional `updateMany` claims. **Overdue is derived**
  from `neededBy` (a DATE, Manila's day through `dayKey`), never stored;
  the list's `?overdue=true`, the summary card and My Work all read it.
- **Revisions are rows, never overwritten** (`CadRevision`, unique on
  request + sequence: R0, R1 …), each with its note, an optional http(s)
  `externalUrl` (`safeHttpUrl`) and its files as attachments on
  `cad_revision`. **A revision must carry a PDF** — the owner's call, the
  output to the requestor is always a PDF; the AutoCAD or SketchUp source
  travels beside it. A refused upload `discard()`s what multer already
  wrote, so nothing strays on disk (verify-cad counts the upload folder).
- **CAD files are accepted by EXTENSION, and take their own ceiling.** A
  browser sends a `.skp`, and often a `.dwg`, as `application/octet-stream`,
  so `shared/attachments.ts` admits `CAD_EXTENSIONS` (dwg, dxf, skp, rvt,
  ifc, step, 3ds, rar, 7z …) beside the MIME list — document formats a
  viewer opens, never something a browser runs — and `cadUpload` carries
  `MAX_CAD_UPLOAD_MB` (default **100**, the Cloudflare tunnel's limit per
  request; bigger goes as a split zip or as the revision's external link).
  The generic `/attachments/:entityType/:entityId` POST picks `cadUpload`
  for `isCadEntity()` types. Such a file downloads under its name; PDFs and
  images open as before.
- **The thread is `CadComment`**: permanent, by anyone who may open the
  request, with files (attachments on `cad_comment`) and optionally the
  revision it is about. Every comment, revision, assignment and change of
  status or priority tells the other side — the requestor and the designer,
  never the person who did it — by bell (`cad.*` notification types) and by
  email where SMTP is set (`tell()`; mail never fails the request). A new
  request tells the whole design team (`designTeam()`: active holders of the
  design right or the lead's through a role or an allow override; super
  admins are not designers). **Attachment guards** on the three entity
  types apply the request's own visibility (`mayOpen`: view_all, or the
  requestor or the designer on it).
- **One click raises the accepted revision as a Request for Approval** on
  the linked project ("Raise request for approval"; `POST /:id/file-plan`,
  once, `CadJobOrder.approvedPlanId` unique, claimed on null): a numbered
  DRAFT request with the CAD J.O.'s number as its drawing reference, `R<n>`
  as revision, the drawing type as discipline, and the revision's files
  COPIED onto `approved_plan` — a copy, because deleting an attachment row
  unlinks its bytes and the revision keeps its own. `requestFromCad()` in
  `routes/planApprovals.ts` is the one way, shared with the request form's
  "From a CAD J.O."; the page opens the new request for its requester to
  submit.
- **Drawing types are data** (`CadDrawingType`, Admin › Categories ›
  Drawing types, `/reference/cad-drawing-types`, `admin.categories.*` to
  change, anyone signed in to read): `CAD_DRAWING_TYPES` in
  `shared/cadDrawingTypes.ts` seeds the seven as system rows — renamable,
  never deleted, switched off instead; a custom one in use is deactivated.
- **The list is the shared layout**: `cadListWhere(me, q)` (`base` =
  visibility + scope + search + `ids`; `where` adds the filters: status,
  priority, open, overdue, unassigned, designer (`assignedToId`, or
  `none`), requestor, drawing type, customer, project, quotation,
  `neededFrom`/`neededTo`) feeds the rows, `cadListSummary(base)` (the
  cards: open, waiting for a designer, in progress, for review, overdue,
  completed) and the paper (`GET /cad-job-orders/pdf`, above `/:id`,
  `?ids=`). Mine is "raised by me or on my board"; the design team opens on
  All, everyone else on Mine. Mass actions for the lead: Assign to and Set
  priority, each the ordinary call per row. The request's own PDF prints
  the request, the scope, the revisions, the thread and three dated
  sign-offs (requested, drawn, accepted — "Pending" until each happens).
  Ctrl+K finds requests under the same visibility; **My Work** lists the
  designer's open requests, the requestor's drawings awaiting review and,
  for the lead, the queue nobody has taken.
- **Priority is the design team's, never the requestor's** (the owner's
  call): the requestor gives a needed-by date; the designer or the lead sets
  Low / Normal / High / Urgent. Progress is a whole 0–100 reported by the
  designer on it (`NumberInput kind="count"` with 25 / 50 / 75 / 100
  buttons); a submitted revision sets it to 100.

### Modify where nothing had one (2026-10-09, rule 19's second half)

The owner asked for Modify, Delete and Back in the same place on every
screen; ten documents had no Modify at all. Each now has one, in the header's
right-most place, with the API behind it. The shape is always the same: **a
draft is modified; a pending document is PULLED BACK first, never edited
behind its approver** (`submitForApproval` snapshots the amount and subject
and picks the workflow by amount band, so an edit after submission would
leave the approver deciding on stale figures).

- **The pull-back** (purchase request, expense claim, leave, overtime actual
  hours; the quotation and sales order already had one) claims
  PENDING_APPROVAL → DRAFT with a conditional `updateMany` and calls
  `cancelOpenRequest` in the SAME transaction. An empty return means a
  decision claimed the request first: the transaction rolls back and the
  route answers 400 "decided a moment ago" — the decision must apply. Every
  settle subscriber touched here (`settlePurchaseRequest`,
  `settlePurchaseOrder`, `settleExpense`, the supplier-bill subscriber, leave
  and overtime) applies an outcome only through a conditional claim on the
  pending status and otherwise writes "… — not applied" to the trail.
- **Submit claims DRAFT conditionally, and on `updatedAt` too** where a
  Modify may race it ("It changed a moment ago — reload"), files the request
  in the REQUESTER's name whoever presses the button (`requestedById`,
  `claimedById`, the employee's login), and goes back to DRAFT when the
  engine refuses — none of these documents is stranded pending with no
  request any more.
- **G-CHAIN**: a purchase request's header and lines change while DRAFT
  (`PATCH /purchase-requests/:id`, `requireAny(edit_own, edit_all)` +
  `canEditRecord`); kind and project change under the create rule
  (`checkPrTarget`: direct-to-job needs a project and a budget line on every
  line, filled from the item's category or refused naming the line; stock
  needs a warehouse and drops the project). Its PDF prints the route a draft
  would take (`routePreview`) and `approvalSlots` once submitted, so a
  pulled-back request never prints the old approver's signature. A canvass
  changes only its notes once opened, and its supplier rows' lead time,
  terms and remarks while OPEN; a supplier is never removed once awarded. A
  stock issue is modified or deleted only as a DRAFT — moving warehouse
  re-prices every line at that warehouse's average (Decimal), refused for an
  item it never held — and `POST /:id/issue` claims DRAFT on the warehouse
  and project it read. A borrow slip changes who, when due, what for and
  notes while anything is out; a receiving only its DR no., invoice no. and
  notes (what arrived is the record).
- **G-FIN**: `PUT /expense-claims/:id` (claimant with edit_own, or
  edit_all), `PUT /supplier-bills/:id` (gfin.ap.edit_all), `PUT
  /invoices/:id` (gfin.ar.edit_all) — DRAFT only, lines replaced in the same
  transaction, money from one helper shared with create (`claimLines()`,
  `billMoney()`, `manualInvoiceMoney()`), a draft keeps its stored VAT/EWT
  rates. A liquidation keeps what it accounts for; a bill's links go through
  `billLinks()` (an order with goods received always lends the bill its
  receiving — what stops approval charging twice); an invoice raised from a
  billing changes only dates, terms, PO reference and notes. `POST
  /supplier-bills/:id/cancel` takes a draft with a reason. Cancelling an
  invoice releases both `progressBillingId` and `jobOrderId`. Expense-claim
  receipts have an attachment guard (the claimant or view_all).
- **G-HR**: `PUT /leave/:id` (DRAFT, `checkLeave()` again — days, proof, a
  clash check that leaves the request itself out; submit runs it too, so two
  overlapping drafts cannot both go pending). `/g-hr/leave/:id` is a record
  page now (`LeaveRecord`), not a modal. An overtime filing awaiting
  authorisation changes through `PUT /overtime/:id` (withdrawn and re-sent in
  the employee's name in one move; refused if it could not be sent again —
  `assertRoutable()` mirrors the engine); once authorised the plan is fixed.
  Filed actual hours are pulled back with `POST /overtime/:id/withdraw`.
- **Service contract**: `PATCH /service-contracts/:id` (edit_own — the
  job's PM — or edit_all). DRAFT changes every term; ACTIVE re-plans the
  schedule in the same transaction (`planReplan`): once a generated visit has
  come due or been attended, start and frequency are fixed and only the end
  moves; a carried visit keeps its status, date, engineer and notes; a
  re-plan is refused while a visit it would move has a service report, and
  an end may not run into a renewal. EXPIRED/RENEWED/CANCELLED refuse. The
  claim is on status AND `updatedAt` (409 if anything moved in between).

### Budget requests: project cash (2026-10-07)

- **A budget request is PROJECT CASH, never a budget change** (the owner's
  definition: cash so the team can buy what it needs without a purchase
  requisition). `BudgetRequest` keeps its own table and its own name — it
  is NOT a cash advance, which is the company's term for a personal loan —
  but runs the advance's arithmetic on the project's money: DRAFT →
  PENDING_APPROVAL → APPROVED → RELEASED → LIQUIDATED (or REFUND_DUE while
  unspent cash is still out), plus REJECTED and CANCELLED. `routes/
  budgetRequests.ts`; `refreshBudgetRequest(tx, id)` in `shared/finance.ts`
  is the only thing that decides its figures and status, re-derived from
  the payment allocations (`PaymentAllocation.budgetRequestId`) and the
  approved liquidation. **Approval posts nothing to the job; RELEASED cash
  is COMMITTED on its budget line** (2026-10-22, the owner's report: a
  released request did not show on Budget Monitoring) — `refreshBudgetRequest()`
  brings the request's COMMITTED rows (`sourceType` `budget_request`) to
  what was released while no liquidation is approved, else to zero, posting
  only the difference, so a deleted release voucher takes it off again; the
  liquidation posts INCURRED at what was spent through the ordinary
  expense-claim settle, and the commitment comes off in the same
  transaction. `syncBudgetRequestCommitments()` (the seed, every deploy,
  idempotent) committed the requests released before. Never write a BUDGETED row from a budget request
  again: the seed's `closeLegacyBudgetIncreases()` closes the ones approved
  under the old rule (released, spent and liquidated at their own amount on
  the day they were approved, a note saying so; their ledger rows stay) so
  they do not sit in finance's "to release" queue for ever.
- **The route is the routing sheet's since 2026-10-13**: Team Leader
  (the requester's "Reports to", else a Team Leader), Admin Back Support
  (the holders supporting the requester's team), Finance Manager, and the
  CEO / President above ₱100,000 — see "The routing sheet of 2026-10-13".
  The project's manager is no longer a step; "Budget Request — project
  manager then finance" is RETIRED. What follows is how that route worked,
  and how the engine's PROJECT_MANAGER type still works for the job order:
  step 1 was the engine's
  new **`PROJECT_MANAGER` approver type**: the manager the document's job
  names (`ApprovalRequest.jobId`, set by `submitForApproval({ jobId })`,
  read by `approversForStep(step, requesterId, tx, { jobId })` everywhere —
  submit, queue, act, history, slots, withdrawal), falling back to the
  step's role — **Executive** unless the step names another — when the
  project has no manager or the manager raised it themself (the owner's
  call: a PM's own request goes up, never to nobody). `audit-workflows.ts`
  checks the fallback is held and counts active projects with no manager;
  Admin › Approval Workflows offers "No project manager, or their own
  request: <role>". A test that settles a budget request passes the
  request's `jobId` to `approversForStep`, or the PM step resolves to the
  fallback and `act()` refuses the person it picked.
- **Finance releases it in one voucher**: `POST /payments` with
  `kind: 'budget_request'` (DISBURSEMENT, exactly the outstanding, the
  advance's one-voucher rule) and `budget_request_refund` (RECEIPT, unspent
  cash back, never a collection). The liquidation deadline is snapshotted
  at release from **`finance.rules.budgetRequestLiquidationDays`** — its
  OWN rule, beside the advance's (the owner's call), on the Finance
  Settings page. G-FIN › Money out › **Budget Requests**
  (`gfin.budget_requests`, READ; the finance role holds it) is finance's
  window on every project's requests — the same `budgetRequestListWhere()`
  the project tab reads, so the two cannot list different sets
  (verify-delivery asserts it); releasing is the A/P create right.
  `financePosition()` carries `budgetRequestsToRelease` and
  `budgetRequestsInHand` and subtracts the first from the working position,
  as it does the advances; the dashboard, the cash forecast and Insights'
  formula follow.
- **The liquidation is an expense claim naming the request**
  (`ExpenseClaim.budgetRequestId` — one of `advanceId` /
  `budgetRequestId`, never both, a 400). Only the person who raised the
  request files it, only once it is RELEASED, one live liquidation at a
  time, on the project and budget line the request was approved for.
  `claimPayable()` / `liquidatedReleased()` read whichever source the claim
  names; `LIQUIDATION_SOURCES` is the include every reader of a claim's
  payable needs. `NewClaimModal` takes `budgetRequest` beside `advance`; the
  Expenses register's "Liquidation" kind covers both.
- **The project's Budget Requests tab** (`ProjectBudgetRequestsCard` in
  `pages/delivery/BudgetRequests.tsx`, which also holds the register — one
  component in G-OPS's and G-FIN's dress — the request page and the form)
  shows requested, released, spent, out with the team, each request's
  liquidation and its approval chain. A request's own page is
  `/g-ops/budget-requests/:id` — the approval notification lands there —
  where the PM/finance decide, finance releases, the requester liquidates
  and refunds are recorded. The old "budget increase" is gone from the UI;
  `project_engineer` holds `budget_requests` own-scope so the team can ask.

- **A budget request shows what it takes from its budget line**
  (2026-10-23, the owner's call: "Budget Request should reflect subtraction
  so finance or other who will approve know where the budget allocated").
  `requestBudget(row)` in `routes/budgetRequests.ts` is the one rule:
  `projectBudgetByLine(jobId, { exclude: { sourceType: 'budget_request',
  sourceId } })` — Budget Monitoring's own figures with the request's OWN
  released commitment left out (read apart and subtracted, never a `NOT`
  on the nullable source columns) — then "this request" (the amount asked
  before release, the cash still out once released, nothing once
  liquidated, rejected or cancelled: `settled`) and what is left after,
  `over` / `overBy` where it goes under zero. `GET /budget-requests/:id`
  sends it as `budget` (the page's **Against the project budget** card,
  beside the Approval panel, with the project's other budget lines); the
  register's rows carry `availableAfter` (`availableAfterFor()`, two
  queries a page; the "Available after" column); the request's paper prints
  the lines and the subtraction as a totals block; the approval's subject
  (the approvers' bell and queue) says the line's position at submit. The
  record and its paper take `requireAnyOrDecider` (`assertCanOpen`: the
  register's readers, else whoever may decide its open request), and the
  web route has no Guard — the API decides. verify-delivery pins the
  figures against Budget Monitoring, the column, the paper and the released
  request counted once.
- **The cost ledger by budget line** (2026-10-23, the owner's call):
  `GET /jobs/:id/ledger` takes `?costCategoryId=` and `?group=category`
  (rows ordered under their line) and sends `byCategory` —
  `projectBudgetByLine()` with CONSUMED (now on every line it returns),
  the lines with anything on them. `GET /jobs/:id/ledger/pdf` is the
  "Cost Ledger" paper (landscape, the filters it names, "By budget line"
  then the totals, the rows under a subheading per line; audited on the
  job). The Budget tab's Cost ledger card has the budget line and state
  selects, "Group by budget line" (on by default, a heading row per line
  with its figures) and Print; a category name in Budget monitoring opens
  the ledger on it (`?line=` in the URL).

### Finance: cash advances and liquidation

- **`refreshAdvance(tx, id)` is the only thing that decides an advance's figures
  and status**, re-derived from DISBURSEMENT and RECEIPT allocations and the
  approved liquidation, never incremented — so deleting a payment rolls it back
  exactly. Direction comes from `Payment.kind` (`allocationKind()`), never a
  second column.
- **An advance is released in one voucher**; `POST /payments` refuses anything
  but exactly its outstanding. The liquidation deadline is snapshotted at
  release from `finance.rules.advanceLiquidationDays`, so a settings change never
  moves a deadline already given.
- **`claimPayable(row) = max(0, total − advance.amountReleased)`** — everything
  that asks what is still owed on a claim goes through it, or the person is owed
  their advance twice. SETTLED is terminal.
- **Both settle handlers are idempotent and exported** (`settleExpense`,
  `settleAdvance`): a repeated settlement posts, notifies and audits nothing.
- **An expense claim is submitted with `requesterId: claim.claimedById`**, not
  whoever pressed the button — otherwise a super admin submitting for somebody
  could approve a claim they did not file. A refused submit reverts to DRAFT.
- **A refund is cash in, never a collection**: every "collected" aggregate
  filters `customerId: { not: null }`.
- **`financePosition(today)` in `shared/finance.ts` is the one definition of the
  working position** (receivable − payable − reimbursable − advancesToRelease).
  G-FIN's dashboard and Insights both read it; the cash forecast's totals equal
  it and both verify scripts assert that.
- **`GET /cash-advances/for-job/:jobId` is budget monitoring, not finance** —
  it requires `gops.budget_monitoring.view_all` and lives in `advances.ts` so
  `jobs.ts` imports nothing from finance. `/expense-claims/chargeable` is what
  the claim and advance forms load, not `/jobs/lookup`, which filers cannot see.
- **`Invoice.jobOrderId` is unique**, and `POST /invoices { jobOrderId }` refuses
  a warranty/contract order, an uncompleted one and a second invoice.

### HR: leave and overtime by id

- **A single leave or overtime record is readable by `view_all`, the owner, or an
  approver of that document** (`mayReadHrRecord` / `isApproverOf` in `hr.ts`).
  The approver door exists because a `view_own` supervisor must open what they
  are asked to decide. `GET /overtime/:id` had no own-scope check at all before.
- **`canCancel` / `canFileActual` mirror the POST routes' own checks** — change
  the flag with the route, or an approver is offered a button the route refuses.
- **A leave submit the engine refuses reverts to DRAFT**, never PENDING with no
  approval behind it. Every HR filing write audits.

### Hire-to-separate: plantilla, clearance, turnover

- **Filled and vacant are counted, never stored.** `plantillaSummary()` is the
  one definition; `Position` must never get a filled or vacant column.
  Over-complement is shown, not refused — refusing would block a real hire.
- **`Employee.position` is a mirror with one writer** — `positionFields()` /
  `setEmployeePosition()`, `setExtraPositions()`, `refreshPositionTitle()`
  and `mirrorPositionTitle()`. **A person may ALSO hold other posts**
  (2026-10-19, the owner's call: "Karen is Accounting and HR Manager"):
  `EmployeeExtraPosition` beside the one main `positionId`, set by `PATCH
  /employees/:id { extraPositionIds }` (needs a main one; active posts;
  audited) and the employee form's "Also holds"; each counts its holder as
  filled (`filledByPosition`), the list's `?positionId=` finds them, and the
  title (and the login's) reads "Main / Extra". HR › Employees and Admin › Users
  show the main post with "Also holds: …" under it (`GET /users` sends
  `mainPosition` and `alsoHolds`; the user editor shows them read-only and
  sends Position only when changed). Roles, not posts, decide
  what they approve. `verify-plantilla.ts`
  asserts the mirror for every linked employee in the database. A position anyone
  has held is deactivated, not deleted.
- **The import resolves in `build` and creates in `write`**, because `runImport`
  calls `build` on every dry run; a dry run creates no position and burns no
  number.
- **Clearance items that point at a record derive their status from it**
  (`scanAccountabilities()` / `syncClearanceItems()` on every GET and on submit).
  A derived item is waived with a reason, never cleared by hand; the leaver never
  clears their own.
- **Who may clear is one function, `areaRight()`**, used by the route and by the
  screen's `canClear` map. The requester is the leaver's own login where one
  exists, so step 1 is *their* supervisor and the self-approval rule keeps them
  off their own form; `hrSignsOwnWork()` refuses a submit when the raiser is the
  only HR holder.
- **Approval records the separation, and nothing else does.** The settle
  subscriber sets `dateSeparated` and deactivates employee and login once the day
  has passed; `sweepSeparations()` (on read) closes a login only behind a CLEARED
  clearance and otherwise asks an admin — a hand-typed date is one keystroke.
  Errors in the subscriber are logged, never thrown: the approval is the record
  of fact.
- **Turnover is arithmetic over employee dates, no table** — `turnover()` feeds
  the report, its CSV, the register strip and the dashboard, so they cannot
  disagree. An employee with no hire date counts from record creation, and the
  report says so.
- **`DELETE /employees/:id` 409s** once the employee has a clearance, evaluation,
  training record or attendance row — deactivate instead.

### Evaluations

- **Regularisation is an approved document, not a field edit** — the employee row
  changes only in the `onApprovalSettled('evaluation')` subscriber, after HR
  *and* executive. ABSORB keeps `dateHired`; END changes nothing and tells HR to
  raise a clearance.
- **Due is derived on read** (`dueEvaluations()` / `milestonesFor()`); an
  evaluation covers a milestone only if its `dueDate` is on or after it, which is
  what makes an EXTEND bring END due again. Reading `/due` notifies HR once per
  milestone, deduplicated on the link — there is no scheduler.
- **`visibleTo()` is the one rule**: the subject sees their evaluation only once
  APPROVED, and anybody else gets a **404, not a 403** — "there is an evaluation
  about you" is itself information.
- **The subject can never approve their own evaluation** — `/submit` refuses when
  any step's approvers include them, and the subscriber refuses to apply an
  approval any of whose actions they took, because roles change between
  submission and decision.
- **Ratings never reach the audit log** (a summary, null before/after —
  asserted), because admins read the audit trail and a rating is not between
  them. **Evaluations have no search provider**, deliberately.
- **Criteria are snapshotted onto `EmployeeEvaluationLine`** when the form opens;
  a key is permanent (rename freely, never reuse). The score is the weighted mean
  of RATED lines only. A RETURNED evaluation goes back to DRAFT; REJECTED closes
  it. There is no DELETE route although `ghr.evaluations.delete` exists — a
  numbered document is cancelled.

### Meetings

- **A meeting has no workflow, no PDF and no money**; it reuses `ActivityStatus`
  rather than a fourth vocabulary for the same three words.
- **G-Core holds no Google credentials.** `parseGoogleLink` is the only thing
  that decides what was pasted; `googleEventId` stays null until a Calendar
  integration is deliberately built.
- **Invitations go out on "Send invitations", never on save**
  (`MeetingInvitee.notifiedAt`). A time change bumps `icsSequence` and tells only
  those already told; cancelling bumps it too so the `.ics` withdraws the event
  under the same UID. The UID is the row id — never change it.
- **Once invitations went out a meeting cannot be deleted** (409, for `delete`
  holders too) — it is cancelled with a reason, because the record is what those
  people were told.
- **Visibility is one function, `visibleWhere(user)`**; a `view_own` holder who is
  not on the list gets a 404. Only the invitee answers for themselves.
- **The attendees agree the minutes** (2026-10-14, the owner's call:
  "approval of attendees agreeing the minutes" — only those who said
  Going). `Meeting.minutesStatus` DRAFT → FOR_AGREEMENT → AGREED,
  `minutesRound`, `minutesSentAt`, `minutesAgreedAt`; `MinutesAgreement`
  (meeting × round × user, PENDING / AGREED / CHANGE_ASKED with a
  comment), never deleted. `POST /meetings/:id/minutes/send` — the
  organiser or `edit_all` (`mayLeadMinutes`), written minutes, at least one
  invitee ACCEPTED (the organiser aside) — opens a round, each attendee
  told (`minutes.to_agree`); `POST …/minutes/respond { response, comment }`
  is the asked attendee's own (a change needs words), changeable while the
  round is open; the last agreement closes it AGREED and tells the
  organiser, as does every change asked (`minutes.answered`). Once sent,
  only the organiser changes the minutes, and a change sets the round
  aside (DRAFT, its rows kept) to send again. **Not the approval engine**:
  the minutes are a record the people who were there sign, not a document
  a role decides (rule 2 is about documents). `GET …/minutes/pdf` is the
  Minutes of Meeting paper (the meeting's Print): MEETING DETAILS,
  agenda, minutes, attendance, Prepared by and one ATTENDEE sign-off each,
  "Pending" until agreed. verify-meetings pins it.
- **Minutes of meeting** (2026-10-13, the owner's call: "so anyone can back
  track what have been talked about"): `Meeting.minutes`, `minutesAt`,
  `minutesBy` — ONE text, replaced whole by `PUT /meetings/:id/minutes`,
  in the **Minutes of meeting** card under the Agenda (written in the card,
  never a dialog). `minutesProblem()` is the one rule for the route and the
  page's `canWriteMinutes`: the organiser, anyone invited or `edit_all`;
  never before the start (409), never on a cancelled meeting (409). An
  empty save clears all three. Each save audits (the length, never the
  text); everyone on the meeting but the writer is told once per Manila day
  of edits ("Minutes: …"). The list and Ctrl+K search the minutes, list rows
  carry `hasMinutes`, and a project's Meetings & Records shows a Minutes
  column. Files stay on the Documents card. Attendance is still the
  invitees' answers — no roll call.
- **A place is tagged by a link** (2026-10-13, "allow Google Map tagging";
  no Google credentials): `Meeting.mapUrl` and `SalesActivity.mapUrl`,
  http(s) only (`safeHttpUrl`), pasted in the form's "Google Maps link"
  beside Where / Address, whose hint opens Google Maps on the place typed.
  `mapLinkFor(place, mapUrl)` (`shared/calendar-links.ts`) is the one rule —
  the link, else Google Maps' search for the address, else nothing — and
  `components/MapLink.tsx` its twin on the page ("Open in Google Maps ↗" /
  "Find on Google Maps ↗"). A tagged place rides in the meeting's `.ics` and
  Google hand-off description, the activity's hand-off and its invitation
  email ("Map: …"); `maskPrivate` hides an activity's map with its address.

### Academy

- **The passport is derived, never kept** — `lineState()`, `readinessFor()` and
  `teamReadiness()` are the only arithmetic, and expiry uses `expiryState()` from
  `shared/aftermarket.ts` (the warranty rule). Requirements match by id, never by
  title.
- **The record that answers for a course is the one that lasts longest**
  (`bestRecord`), so a renewal supersedes without deleting.
- **Two doors write a `TrainingRecord`**: `completeSession` (VERIFIED, number
  null, final; `@@unique([sessionId, employeeId])` makes completing twice
  impossible) and the external certificate through `training_certification`
  (`pickWorkflow` checked before `nextNumber` so a missing workflow burns no
  number). HR never records their own.
- **Changing a course's validity never rewrites an expiry on file** — the VAT
  snapshot principle.
- **The trainer is the owner** (`canEditRecord` on `trainerId`) and must hold
  `ghr.training_sessions.create`. **The calendar is company-wide; results are
  not** — someone who sees a session only through the calendar sees who is going
  and their own result.
- **Cancel, don't delete** a session anyone is enrolled on; a time or course
  change bumps the `.ics` sequence and tells attendees. Expiry notices are swept
  on read, once per record, claimed with a conditional `updateMany`.

### Insights

- **The brief reconciles to the module dashboards through their own functions**
  — `gopsOverview`, `chainOverview`, `attendanceDay`, `financePosition`. Change the
  shared function, never the brief; `verify-insights-brief.ts` asserts each figure
  against the module's endpoint. `attendanceDay()` IS the HR dashboard.
- **A figure the caller may not see is omitted, never sent as 0.** Each line
  needs that module's `*.dashboard.view_all`; the summary CSV needs
  `insights.dashboard.export` plus each module's `*.dashboard.export` — seeing a
  number is not the right to take a file of it away.
- **A range is Manila's days, with a pair of edges for each kind of column.**
  `parseRange()` returns `from`/`to` for `@db.Date` columns (UTC midnight, and
  23:59:59.999Z, still that day) and `fromAt`/`toAt` for timestamps
  (`decidedAt`, `createdAt`): Manila midnight to 23:59:59.999 in Manila
  (`manilaDayStart`/`manilaDayEnd`, `shared/day.ts`). `periodWhere()` does the
  same for G-OPS: `createdAt` from Manila midnight, `performedAt` (a DATE) from
  UTC midnight, both to the end of the Manila day. A timestamp given the DATE
  edges ran 08:00 to 08:00, so a quotation won at 07:00 on the 1st counted in
  the month before; a DATE given Manila midnight reads as the day before.
  verify-aftermarket pins the PM count, verify-insights-brief both edges and a
  quotation raised and won at 00:30.
- **CSV columns are appended, never reordered**, so a sheet built on an export
  keeps working.
- **Sub-industry reporting puts UNCLASSIFIED last**, and the sub-industry
  table sums to the report's own totals — asserted. (It grouped by the
  customer's industry until 2026-10-08, when the industry became the team.)

## The revised Aftermarket UI (2026-10-20)

The owner's `G-OPS_Aftermarket_Module_Revised_UI_Specification.pdf`: five
cards over the module, then Installation Base · Service JO · Service
Schedule · Service Contract · Service Documents as the section's strip
(rule 14 — the strip IS the spec's tabs). His answers: a Service JO is a
service call routed Aftermarket Manager › Team Leader whose approval books
the visit, never a project; a contract may be typed directly with no
costing behind it, with an Attachments card; Renewals is hidden; the five
cards sit on the Aftermarket overview; the schedule opens on the list and
the assigned engineer or Edit All confirms a visit; document categories are
a seeded Admin › Categories list and a document links to a machine or a
model; the names are "Installation Base" and "Service Contract" and the
buttons keep rule 19's "+ New …". Built push by push:

- **Push 1 — the strip, the columns, the cards.** The Aftermarket strip is
  Aftermarket · Installation Base · Service Schedule · Service Contract
  (registry labels and order; the keys and paths stay; verify-foundation
  pins it) and **Renewals is `hidden`** — its contracts half is the
  contract list's Renewal notice, card and `?renewal=` filter, its
  warranties half the installation base's `?warranty=EXPIRING&uncovered=
  true`; `/g-ops/renewals` and `GET /aftermarket/renewals` still answer.
  **Installation Base** lists Equipment / model, Serial no., Customer &
  location, Installed date, **Industry team** (the customer's team —
  `assetInclude` carries `customer.industry`; filter `?teamId=` an id or
  `none`; on the paper) and Warranty status, Code under Columns, with
  cards (`assetListSummary()`: in warranty, expiring, no active contract —
  the list's own query). **Service Contract** carries
  `ServiceContract.coverageLevel` (the SLA coverage level in the
  customer's words, free text trimmed, suggested from
  `GET /service-contracts/coverage-levels` — above `/:id` — searched and
  filtered `?coverageLevel=` case-blind) and a derived **Renewal notice**
  (`renewalNotice()`: on an ACTIVE contract RENEWAL_DRAFT_SENT while a
  DRAFT renewal stands behind it, RENEWED once it is active, EXPIRING
  within the warning days, LAPSED past the end, else ACTIVE_COVERAGE;
  null otherwise); the list is Contract no., Customer name, SLA coverage
  level, Start date, Expiration date, Renewal notice, with cards
  (`contractListSummary()`: active, up for renewal — no renewal yet —
  renewal drafts, expired) and the `?renewal=due|draft` filter
  (`RENEWAL_FILTERS`, an unknown value a 400). The overview's cards are
  Installed equipment, Active service JOs (`serviceJobs.open` — open job
  orders on a machine or a contract, until push 3's register), Scheduled
  this week (`visits.thisWeek`, Monday to Sunday of the Manila day) and
  Contracts up for renewal; Technical documents comes with push 4.
- **Push 2 — the schedule.** The Service Schedule **opens on the list**
  (`?mode=month` is the calendar; a bare `?month=` still opens it): Scheduled
  date, Service type, Equipment / customer, Assigned engineer / team (the
  engineer's `employee.industry`), Slot / duration, then Visit, Booked by,
  Report and Status under Columns. **A visit may book a SLOT on its day**:
  `ServiceVisit.startTime` / `endTime` ("HH:MM", both or neither —
  `visitSlot()` in `shared/aftermarket.ts`, a 400 for one alone or an end
  before its start; `slotLabel()` says "8:00 AM – 12:00 PM", else "Full
  day"; every read carries `slot`, the bells and the paper say it). **A
  visit is CONFIRMED with the customer** (`VisitStatus.CONFIRMED`, between
  SCHEDULED and the outcome): `POST /service-visits/:id/confirm` — the
  assigned engineer, `gops.visits.edit_all` or a super admin
  (`mayConfirmVisit`; `canConfirm` on the read), claimed on SCHEDULED,
  `confirmedAt` / `confirmedById` kept, audited; "Confirm with customer" on
  the visit sheet. Moving a confirmed visit's day or slot puts it back to
  SCHEDULED, unconfirmed — the customer agreed to a time, not to any time.
  **Open means SCHEDULED or CONFIRMED** everywhere (`OPEN_VISIT_STATUSES`:
  the sweep to MISSED, the dashboard's counts, My Work, Insights' overdue,
  the clearance scan, a job order's cancel, `?due=true`), and a re-plan
  rewrites the unattended ones (`UNATTENDED_VISIT_STATUSES`: scheduled,
  confirmed, cancelled — a carried visit keeps its status, a moved one is
  rebooked SCHEDULED). verify-aftermarket pins the slot, the confirm's
  door, the unconfirm on a move and the sweep of a stale confirmed visit.
- **Push 3 — the Service JO.** The service call on a registered machine is
  its own register under Aftermarket (the strip is Aftermarket ·
  Installation Base · **Service JO** · Service Schedule · Service Contract;
  verify-foundation pins it): `gops.service_job_orders` (OWNED),
  `/g-ops/service-job-orders`, `routes/serviceJobOrders.ts` at
  `/api/service-job-orders`, `pages/service/ServiceJobOrders.tsx`,
  numbering type `service_job_order` (SJO), audit and search kind
  `service_job_order`. **The same `JobOrder` table, told apart by
  `JobOrder.category`** (PROJECT | SERVICE): the project work order keeps
  `/g-ops/job-orders` and lists, opens and searches its own category only
  (`load()` answers a Service JO's id with a 404 naming the register); a
  Service JO carries the machine (`assetId`, from the Installation Base —
  `GET /service-job-orders/options?customerId=` lists the customer's
  machines with the contract covering each), the service type (`kind`),
  the priority (`urgent`), the day it is needed by (`requestedFor`), the
  engineer (`assignedToId`), what covers it (`chargeBasis`: the contract,
  else the warranty on the needed-by day, else chargeable — `coverOf()`,
  overridable) and the scope. The seed's `seed.serviceJobOrders20261020`
  marked the orders raised as service calls before 2026-10-09 (on a
  machine, on a contract, or with no project name) SERVICE once. **The
  route is "Service JO — aftermarket manager then team leader"**
  (`service_job_order`: ROLE `service_manager`, in `OWN_TEAM_ROLES`, so
  the requester's own team's; then the requester's Team Leader;
  `preparerSigns`, `standIns`); the record and its paper take
  `requireAnyOrDecider`, so an approver with no right to the register
  reads it while it waits on them. **Approval BOOKS THE VISIT, never a
  project** (`settleServiceJobOrder`): one SCHEDULED visit on the
  needed-by day, of the order's kind, on its machine and contract, for its
  engineer, `jobOrderId` the order's (unique — a pulled-back and
  resubmitted order puts its cancelled visit back on the schedule rather
  than booking a second); the approved report on that visit completes it
  (`onReportSettled`, which now audits under the order's own type).
  `/withdraw` pulls a pending one back; `/cancel` takes a draft, returned,
  pending (its request withdrawn) or approved one and cancels the visit it
  booked, refused once the visit has a report; the engine's reopen cancels
  the visit too and is refused once the work was done or the order was
  invoiced; `DELETE` takes a cancelled one. The status reads Draft, AM
  Approval / TL Approval, **Dispatch pending** (approved, the visit's day
  to come), **In progress** (from that day), Missed visit, Done, Returned,
  Cancelled (`stageOf`); the list's cards are Active, Pending approval,
  Dispatch pending, Urgent, Done, and the overview's "Active service JOs"
  card opens `?open=true`, the same count (verify-aftermarket asserts it).
  My Work and the machine's page ("+ New service JO", `?new=1&assetId=`)
  link by category; `recordLink` maps the new type. A test that settles one
  in-process imports `routes/serviceJobOrders` for its subscriber.
- **Push 4 — Service Documents, and a contract typed directly.** The strip
  ends on **Service Documents** (`gops.service_documents`, SHARED_KEPT —
  own is the documents one filed; `/g-ops/service-documents`,
  `routes/serviceDocuments.ts` at `/api/service-documents`,
  `pages/service/ServiceDocuments.tsx`; verify-foundation pins the strip of
  six). `ServiceDocument` (title, description, version, `documentDate`,
  `isActive`) is filed under a **category from Admin › Categories ›
  Service document categories** (`ServiceDocumentCategory`, the drawing
  types' contract: `shared/serviceDocumentCategories.ts` seeds Manual,
  Electrical drawing, Test report, Drawing / datasheet, Certificate, Other
  as system rows; `/reference/service-document-categories`) and **against
  a MACHINE (`assetId`) or a MODEL (`itemId`) — either**: a machine's page
  (`GET /installed-assets/:id` → `documents`, `documentsForAsset()`) lists
  the current documents on it and on its model (`onModel`), with "+ New
  service document" (`?new=1&assetId=`). The file is the record's
  Attachments card on `service_document` (a CAD entity — DWG, DXF take the
  CAD ceiling), read as the document is and written by whoever may edit it
  (`registerAttachmentGuard`). A document in use is **withdrawn**
  (`isActive` false — off the machine's page, on file) rather than
  deleted; Delete takes its files with it. The list's cards are the
  current documents, machines and models documented, the largest
  category; the overview's fifth card, **Technical documents**, is the
  register's count (`documents.total`, verify-aftermarket asserts it).
  Ctrl+K finds them; `recordLink` maps `service_document` and
  `service_document_category`. **A service contract may be typed directly**
  (the owner's call: no costing first): "+ New service contract" on the
  list opens `CoverModal` with no job — the customer, the contract's name
  and value, then the cover — and `POST /service-contracts { direct:
  { customerId, name, contractValue, siteId? } }` makes, in ONE
  transaction, a FINAL costing carrying the contract value alone (no cost
  lines — the job's budget is costed later if ever), the SERVICE_CONTRACT
  job on it (the caller its manager, the cover's dates its dates) and the
  DRAFT contract; `jobId` still sets cover on a job costed the usual way,
  and every machine named must be the customer's. **The contract page
  has an Attachments card** (`service_contract`: read by whoever reads
  contracts, written by whoever may modify the contract or raise one).

## The G-HR Academy UI (2026-10-20)

The owner's `G-HR_Academy_Module_UI_Specification.pdf` ("Plan for build of
G-HR module … make no mistake"; the plan's eleven suggestions built as
proposed): the course list in his dress, a course with a page of its own, a
Cards view and the categories as an Admin › Categories list. The strip was
already his (Courses · Training Calendar · Training Sessions · My Training
Passport · Training Passports); no Academy dashboard entry — the G-HR
dashboard stands and the four cards sit on the Courses page.

- **The course list** (`pages/hr/academy/Courses.tsx`): four cards from the
  list's own query (`courseListSummary()` in `routes/academy.ts`) — Active
  courses; Enrolled (distinct people on SCHEDULED sessions still to come, "on
  N upcoming sessions"); Upcoming sessions (starting in the next 7 days);
  Completed hours (VERIFIED records completed this Manila year, each counting
  its course's hours). Columns: the title with its **category chip**
  (`CategoryChip`, the colour from the list below), Trainer / instructor
  (the NEXT open session's trainer login with their position, else the
  course's own `instructor` / `instructorCredential`), Schedule date (the
  next session's span), Duration (`durationLabel()`: "16 hours · 2-day
  Workshop" — the hours, then the next session's Manila days, else the hours
  at 8 a day, then `Course.format`; 4 hours in a day is "Half-day"), Seats
  left (`seatsLeft` of the next session, red at two or fewer, "Full", "open"
  with no cap, "No session scheduled"), and **Action**: `EnrolButton` —
  "Enroll now" (`btn-primary`), "✓ Enrolled", "Full" or "No session"; Code,
  Valid for, Required of, Certified and Status under Columns. A row opens
  the course's page. **List / Cards** (`?view=cards`, the inventory's rule,
  the choice kept in `gcore_view_courses`): the spec's featured cards —
  chip, a status dot with its words (Open registration / Almost full / Full
  / Enrolled / No session scheduled), title, description, Trainer, Date,
  Duration, and the foot ("Certificate included", "N seats left", "Passport
  credited on completion") with the same button. `DataList` gained
  `renderRows` for it: the toolbar, cards, chips, empty state and pager stay
  the list's, only the table is replaced.
- **"Enroll now" is the one self-enrolment**: `POST /courses/:id/enrol-me`
  (`{ sessionId? }`, else the course's NEXT open session — a 409 naming the
  gap when none is scheduled) runs `selfEnrol()`, the same function
  `POST /training-sessions/:id/enrol-me` runs — the Academy setting, an
  active employee record, SCHEDULED and to come, not already on it — and
  the seat is CLAIMED under `FOR UPDATE` on the session's row, so two people
  cannot both take the last one; the trainer's bell and the session's trail
  are as from the calendar. No waitlist: a full session reads Full.
- **The course list is the CATALOGUE for anyone who sees the calendar**
  (the owner's rows are engineers, who hold no course-master key):
  `COURSE_READERS` — the master's View keys OR `ghr.training_calendar.
  view_all` OR a sessions View key — opens the list, the paper, the course
  page and Enroll now; `courseScope()` gives a master holder their own
  scope (`ownOnly`) and anybody else ACTIVE courses only
  (`assertCourseReadable`: an inactive course is a 404 to them). The web
  Guards on both routes match. The master's Create / Edit / Delete are
  untouched, and the menu entry still follows the master's View keys — give
  Courses › View All to every role on Admin › Roles, or people reach it
  from the Training Calendar.
- **A course has a page** (rule 20): `/g-hr/academy/courses/:id`
  (`pages/hr/academy/CoursePage.tsx`) — `RecordHeader` (COURSE • code, the
  Active pill, the chip and duration on the meta line, Enroll now as its
  next step, Print, Modify opening the one `CourseModal`), About (the
  description, instructor, certificate, passport, required of), the
  **Syllabus outline**, and Upcoming sessions with Enroll on each (`{
  sessionId }`). `recordLink('course')` and Ctrl+K land there; an old
  `?course=` link redirects. **The paper** `GET /courses/:id/pdf` prints
  the course, the outline, who must hold it and the sessions to come, no
  sign-offs (a master, not a document), audited EXPORTED.
- **The course's new fields**: `instructor`, `instructorCredential`,
  `format` (free text, suggestions Workshop / Intensive / Seminar / Webinar
  …), `certificateIncluded` (a flag HR ticks; every verified completion is
  still credited to the passport), and `CourseModule` rows (sequence,
  title, `topics[]`) — the syllabus as data, replaced whole by `PUT
  /courses/:id/modules`, the modal's Syllabus tab (`SyllabusEditor`). The
  import takes Instructor, Instructor Credential, Format and Certificate
  Included.
- **Course categories are Admin › Categories › Course categories**
  (`CourseCategory`, `shared/courseCategories.ts`, `/reference/
  course-categories`, the service document categories' contract with a
  `color`): the owner's four seeded as system rows — Pneumatics & Gas,
  Hydraulics & Flow, Electrical & Control, Compliance & HSE — and, once,
  the Academy settings' five and every category a course on file carried,
  as plain rows (`seedCourseCategories()`, the seed, every deploy, adds
  only what is missing). **A course carries the NAME** (`Course.category`,
  a list, not a reference — the quotation group's rule): the chip's colour
  is looked up by `categoryKey()` (case- and space-blind), a RENAME follows
  its courses (`PATCH /reference/course-categories/:id` rewrites them in
  the same transaction), a category in use is deactivated, not deleted.
  `GET /academy-settings` answers `categories` from the list (active names
  in order), a `PUT` naming categories adds the missing ones and removes
  none, and HR Settings' Academy card points at Admin › Categories instead
  of its textarea. Audit type `course_category`, mapped in `links.ts`.

## G-HR Records (2026-10-20)

The owner's `G-HR_Records_Module_UI_Specification.pdf` (answered "build
default"): a personal Records page — Attendance, Employee 201 File, Memos
Received, Plantilla — on the records G-HR already keeps.

- **My Records** (`ghr.my_records`, `['view_own']`, the Clock's pattern —
  Records group first; `/g-hr/my-records`, `routes/myRecords.ts` at
  `/api/my-records`, `pages/hr/MyRecords.tsx`; `splitBorrowedRights()`
  gave it once to every role holding `ghr.clock.view_own`, and
  `HR_COMMON` lists it). **Only ever the caller's own**: the route takes
  no employee id, answers `{ employee: null }` for a login with no
  employee record, and is the one place a person reads their OWN SSS,
  Pag-IBIG, PhilHealth and TIN (the employee routes still strip them
  without the pay-rates right). Nothing is stored but the tax status.
- **The cutoff** is an HR setting — `cutoffMode` SEMI_MONTHLY (1 to
  `cutoffFirstEnds`, 15 by default, then to the month's end) or MONTHLY,
  on HR Settings' working-day card — and `shared/records.ts` the pure
  rule: `cutoffFor(dayKey, rule)` (keys `2026-10-A`, `2026-10-B`,
  `2026-10`), `cutoffByKey` (a key under the other rule is null → a 400),
  `shiftCutoff`, `daysOf`. `?cutoff=` picks one; the page offers
  Previous / Next (never past the current one).
- **The daily time record** is one row per calendar day of the cutoff,
  `dtrDay()` (pure): a punch always wins (a worked Sunday shows what was
  worked); else a stored holiday is Holiday (named), an approved leave On
  leave, Sunday a Rest day, a day before the hire date Not yet hired, a
  past working day Absent, today and later Upcoming. An open day is
  In progress — today's total runs live from the time in — or, older, "No
  clock-out" with nothing rendered. Late and undertime are the
  attendance row's own; cards add the cutoff up (days present, total
  rendered, late, undertime, absent).
- **Leave** is a card per active leave type — `leaveBalance()` for this
  year, remaining over "N of M days consumed". **Overtime** is the
  cutoff's own filings with the approver — the open step ("Waiting —
  Supervisor") or the last person who decided — and "+ File overtime",
  the Overtime screen's own `PriorModal` (exported).
- **The 201 file**: employee no., name, title, team, employment, date
  started, years in service (`serviceLength()`, whole months, derived),
  the government numbers and **tax status** — `Employee.taxStatus`, the
  BIR codes S, S1–S4, M, M1–M4, Z (`TAX_STATUSES`, the web copy in
  `pages/masters/Employees.tsx` pinned equal by verify-hr), set by HR on
  the employee form's Employment section (sent only when changed, so an
  Edit Own save never carries it) — and contact and emergency details,
  which the person keeps on My Account. **Plantilla** is their title,
  plantilla position (and the role it counts), also-holds, roles by
  level, team, Reports to and direct reports, with "View Plantilla →"
  for whoever may open it. **Memos Received** is the fourth tab.
- **Memos** (`ghr.memos`, SHARED_KEPT — own is the memos one drafted;
  `/g-hr/memos` and `/g-hr/memos/:id`, `routes/memos.ts` at `/api/memos`,
  `pages/hr/Memos.tsx`; `Memo` + `MemoRecipient`; numbering type `memo`,
  GT-MEMO-2026-0001; `splitBorrowedRights()` gave View All, Create and
  Edit All once to whoever held Employees › Edit All). HR drafts a memo —
  subject, From (the issuing office, "Human Resources Department" by
  default), date, the text — addressed to **all employees, teams, plantilla
  positions (main or also-held) or named people** (`POST /memos/reach`
  counts who it would reach now). A draft is HR's alone, changes and is
  deleted freely, and takes files (`memo` attachments, written only while
  a draft). **Issue** (`POST /:id/issue`, claimed on DRAFT and `updatedAt`)
  numbers it and RESOLVES the audience into one `MemoRecipient` per active
  employee in the same transaction — a later hire never receives an old
  memo, and a memo that reaches nobody is refused — then tells each
  recipient's login (`memo.issued`: a bell, and an email where SMTP is
  set). An issued memo is never changed or deleted: it is **archived**
  (`/:id/archive`, `{ restore: true }` brings it back) and stays on every
  recipient's list. **A memo addressed to someone opens for them with no
  right** (`readable()`: the register's view rule or a recipient row — else
  a 404; the page has no web Guard): the page, the paper and its files.
  **Acknowledge** is the recipient's alone, once (a conditional
  `updateMany` on `acknowledgedAt`, a second is a 409), stamped and
  audited; My Work lists the unacknowledged (`memosToAcknowledge()`), and
  HR's **Remind** (`/:id/remind`) tells only those still to acknowledge,
  once a day at most (`memo.reminder`). The register's cards are Issued,
  Awaiting acknowledgement (people), Drafts, Archived; its rows say "n of
  m" acknowledged; it prints (`GET /memos/pdf`). The memo's own paper is
  "Memorandum" — To, From, Date, Subject, the text, Issued by dated, its
  files behind it — and HR's copy adds the Acknowledgements table.
  `GET /memos/received` is the caller's own list (My Records' tab), and
  with `?employeeId=` HR's (View All) on the employee record's **Memos**
  tab. Ctrl+K finds memos; `recordLink('memo')` opens one.

## Buying for a sales order (2026-10-21)

The owner's call: "allow purchase request till purchase order without the
need to create a project — a sales order only; there are instances that it
happens", and "attachment on Cash Advance for finance checking". Built in
pushes; the first:

- **`PurchaseKind.SALES_ORDER`**: a purchase request names an ISSUED sales
  order (`PurchaseRequest.salesOrderId`, `checkSalesOrderTarget`; submit
  refuses one no longer issued) and no project; its purchase order, RFQ,
  canvass and incoming reports carry it (`PurchaseOrder.salesOrderId`; a PO
  from the request takes its kind and order, a standalone PO may name one —
  `GET /purchase-orders/sales-orders`). The route stays the requisition's
  (Technical Manager › Team Leader). **Nothing reaches a job's ledger**: the
  deal bears the cost. The RFQ paper's project reference reads "Sales order
  …"; the request and order papers, lists, searches and approval subjects
  name it.
- **What the deal spent is read, never stored**: `salesOrderSpend()` in
  `shared/orderStock.ts` — quoted (the order's own lines' cost, in pesos at
  its quotation's rate), requested (requests pending), committed (approved
  requests' unordered estimate + issued orders' unreceived price), incurred
  (RECEIVED incoming lines at their cost), left = quoted − committed −
  incurred. Over the quoted cost is SAID (the requisition page's "Sales
  order cost — live" panel, `OrderSpendPanel`; the request page's card),
  never refused. `GET /purchase-requests/budget?salesOrderId=` feeds the
  page; line suggestions offer the order's lines (cost only to who may see
  the order's cost).
- **Goods received into a warehouse are the ORDER's own stock**:
  `SalesOrderStock` (order × item × warehouse, its own moving average —
  `receiveOrderStock` / `issueOrderStock`, the project stock's rule), every
  movement an `InventoryTransaction` with `salesOrderId`; never in the
  company's balance or average. Delivered straight to the customer (no
  warehouse), nothing is shelved. Pulling the receipt back takes them off.
- **The sales order page's Purchasing card** (`GET /sales-orders/:id` →
  `purchasing`: `canRequest`, `spend` for a cost viewer, its requests and
  orders) with "+ New purchase request" (`/g-chain/purchase-requests/new?
  salesOrder=`). A sales order is not pulled back, reopened or cancelled
  while a live request or order buys for it (`refuseWhileBuying`).
- **Goods or a service on every procurement line** (push 2):
  `LineNature` (GOODS | SERVICE) on `PurchaseRequestItem` and
  `PurchaseOrderItem` (an order line from a request keeps the request's;
  `checkNature()` in `routes/procurement.ts`): a service is refused on a
  stock request and names no stock item. Incoming receives a service as
  **"service rendered"** — the order line is received, a project is charged
  and a sales order's spend counts it as ever, but nothing is shelved,
  stocked or filed as an item, and no product group is asked; the Incoming
  paper prints "Service rendered" in its Product group column. The request
  and order pages choose it under each line's budget line.
- **The standard terms** are G-CHAIN › Administration › **Procurement
  Settings** (`gchain.settings`, SETTINGS; `/g-chain/settings`,
  `routes/procurementSettings.ts`, `pages/chain/ProcurementSettings.tsx`):
  one Setting `procurement.terms` = { goods, services }
  (`shared/procurementTerms.ts`, `DEFAULT_TERMS` until saved), and the
  budget guard `procurement.blockOverBudget`. `termsSections(natures)`
  prints "Terms — goods" and/or "Terms — services" on the purchase order
  and the RFQ papers for the natures their lines carry.
  `splitBorrowedRights()` gave View All and Edit All once to whoever held
  Purchase Orders › Edit All.
- **The warehouse on a sales order** (push 3). The order's own stock
  leaves by a **pull-out slip** on the order — `checkSheet` takes an item
  the order holds at that warehouse wholly from its stock
  (`orderHoldings`; "holds only …" otherwise), the line marked
  `PulloutItem.orderStock`, posted through `issueOrderStock` with no job
  cost, a pull-back putting it back — or an **Outgoing slip** naming the
  order (`StockIssue.salesOrderId`, a project or an order, never both;
  lines with `orderStock`, `GET /stock-issues/options?salesOrderId=` sends
  `orderStock` and the issued orders holding stock as `salesOrders`). A
  **borrow slip** may name a sales order as a reference
  (`BorrowSlip.salesOrderId`, `GET /borrow-slips/sales-orders`), charging
  nothing. **Inventory** lists it under Stock: Sales order stock
  (`?stock=order`, `orderStockList()`, its paper "Sales Order Stock", a
  card per item × order: `/:itemId/card?salesOrderId=`); the company's
  card leaves order moves out. A sales order is not cancelled or reopened
  while a live Outgoing slip names it (`refuseWhileBuying`). G-CHAIN's
  request, order and outgoing reports group "By project or sales order".
- **A cash advance takes attachments** (`cash_advance`): read by whoever
  reads the advance (a decider through `mayDecide`), written on a draft or
  a pending one by whoever may modify it; the editor files them with the
  save, the page shows the card, the paper prints them behind
  (`?attachments=0` bare). verify-chain and verify-finance pin it.

## The owner's batch of 2026-10-21 — push 1

`docs/notes/P-batch-2026-10-21.md` is the plan, with the owner's answers.

- **A signer prints under their highest role when they are the head of the
  company** ("always the highest level of position (CEO) even if he holds
  the level-2 Purchasing Manager for imports"). `byHighestRole(slots)` in
  `shared/approvals.ts`: a slot signed (or, open, to be signed by one
  person) by somebody whose highest role is level 1 (`Role.rank`) on a step
  naming a lower-level role takes that title ("CEO / President"); everyone
  else keeps the step's name — a Back Support who holds another role is
  still Back Support. `withoutCoSignedRepeats()` then leaves off a step that
  person co-signed with the same Approve, so they print once. Slots carry
  `stepRoleId`. Applied on the purchase order's and the Incoming Report's
  papers.
- **Not going says why**: `SalesActivityInvitee.comment`; `POST
  /activities/:id/respond { response, comment }` refuses DECLINED without
  one; Maybe takes an optional note, Going none. The organiser's bell
  carries it, the Responses table shows it under the name, and the page
  asks through the confirm bar — the email's "Not going" link opens the
  question rather than recording blind.
- **The Insights sidebar has icons**: a module with no sections lists its
  screens flat, and each now takes `screenIcon(module, screen)`
  (`SCREEN_ICONS` in `components/Icon.tsx`) and `.nav-label`, so the words
  stay on one line and the collapsed rail shows the icon.
- **A sales order is deleted only once nothing names it** (the owner's
  call: those are deleted first): `DELETE /sales-orders/:id` lists every
  invoice, invoice request, commission request, purchase request, purchase
  order, outgoing slip and pull-out slip naming it, live or cancelled, by
  number and status ("… is kept — invoice GT-INV-… (cancelled) still names
  it. Delete it first"), and runs through `deleteOrRefuse()`. Cancel now
  also refuses while a live invoice or commission request stands on it.
- **A SAMPLE sales order is deleted with everything on it** (2026-10-21,
  the owner's call: "the one who created it or a super admin can delete
  it"). `DELETE /sales-orders/:id/purge` — a super admin, or the order's
  creator holding `gops.sales_orders.delete` (`mayPurgeOrder`, sent as
  `canPurge`; ⋯ › "Delete sample with everything on it", asked in the
  confirm bar) — at any status, in one transaction: its invoices and the
  collections on them (a billing it invoiced back to APPROVED), its invoice
  requests, its commission requests with their payout vouchers and the
  COMMISSION_DEDUCTION repayments (the advance re-derived), and its purchase
  requests (RFQs and canvasses cascade), purchase orders, incoming reports,
  outgoing and pull-out slips, every open request withdrawn through
  `cancelOpenRequest`; one DELETED audit row naming what went. Refused,
  naming it, where goods were received or released, a supplier bill stands
  on its orders, or a collection also settles another document. The
  ordinary Delete keeps its refusal.
- **A cancelled invoice is deleted** (2026-10-22, the owner's report on a
  cancelled sample: "still can't delete this"): `DELETE /invoices/:id` takes
  a DRAFT or a CANCELLED one — `gfin.ar.delete` on an invoice the caller
  raised or may edit all, or a super admin — refused while a collection is
  applied to it; its lines cascade, an invoice request that raised it lets
  go, its files go with it, one DELETED audit row. `GET /invoices/:id` sends
  `canDelete`; ⋯ › Delete on the invoice page, asked in the confirm bar.
  An issued invoice is cancelled first, as ever.
- **Memos**: the register's switch reads **Drafted by me · All**
  (`mineLabel` on `DataList`) — Mine was the memos one drafted, never the
  ones received (My Records › Memos Received). An issued (or archived)
  memo is **pulled back to draft** (`POST /memos/:id/pull-back { reason }`,
  the issuer or Edit All): the recipients' rows go, who had acknowledged or
  replied and when are kept on the CANCELLED audit row, each recipient is
  told (`memo.withdrawn`), and the memo keeps its number when issued again;
  only a draft is deleted. **The explanation letter**: `MemoRecipient.reply`
  / `repliedAt`, `POST /memos/:id/reply { text }` — the recipient's alone,
  while issued and before acknowledging (changeable until then; refused
  after, 409), HR told (`memo.replied`); acknowledging after replying is
  still theirs. **The paper stamps date and time**: HR's copy's
  Acknowledgements table prints `formatDateTime` and the explanation, and
  the recipient's own copy prints "Acknowledged by <name> on <date, time>"
  as the digital signature.

## G-HR › Records › Asset Management (2026-10-21)

The owner's `G-HR_Asset_Management_Tab_Specification.pdf` (batch of
2026-10-21, push 2; the plan's push 2 and his answer: G-CORE tag numbers).
Beside the Plantilla: `ghr.assets` (SHARED_KEPT — own is the assets one
added AND those issued to one), `/g-hr/assets` and `/g-hr/assets/:id`,
`routes/assets.ts` at `/api/assets` (imported in `index.ts` as
`companyAssetRoutes`: `/api/installed-assets` already exports an
`assetRoutes`), `shared/assets.ts`, `pages/hr/Assets.tsx`.

- **`CompanyAsset` is one TAGGED unit** — never a stock quantity (the
  warehouse's items and borrow slips are another thing): `tag` from
  `nextNumber('company_asset')` (GT-TAG-2026-0001 — never AST, the installed
  base's code: `moveAssetTagCode()` moved it once, `seed.assetTagCodeMoved20261021`),
  an `AssetType`, brand &
  model, serial, plate, description, purchase date, `cost` (Edit All alone
  reads or writes it), `status` (`AssetStatusHr`: AVAILABLE | ISSUED |
  UNDER_REPAIR | RETIRED — `AssetStatus` is the customer machine's).
- **`AssetIssuance` is the history**: employee, issued on / by, condition and
  remarks out, returned on / received by, condition and note back. One open
  at a time, claimed on the asset's status (`/issue` AVAILABLE → ISSUED,
  `/return` closes the open one → AVAILABLE, or UNDER_REPAIR with
  `toRepair`). `/repair` toggles UNDER_REPAIR; `/retire { reason }` (refused
  while issued; `{ restore: true }` back); `DELETE` only an asset never
  issued, Edit All — its history is a record.
- **Return pending is derived, never stored** (`assetState()`,
  `leavingEmployees()`): an ISSUED asset whose holder has a clearance not
  cancelled, or a separation date — the red card, the `?status=
  RETURN_PENDING` filter (a where on the same rule) and the row's remark
  "Leaving — last day …. Return required before the exit clearance."
- **The clearance**: `scanAccountabilities()` lists every open issuance as
  an ADMIN line (`sourceType` `asset_issuance`, linking the asset), cleared
  only by the return — the borrow slip's rule; People Flow's property item
  follows the clearance.
- **The screen** is the PDF's: four cards from the list's own query (Total
  company assets — not retired, Issued, Available, Pending return), Asset
  type, Brand & model, Asset details / tag, Date issued, Issued to (employee
  & team), Status, Remarks & clearance note; the PDF's two views as the
  `view=issued` filter (rule 9), retired ones only with `retired=true`;
  "+ New asset"; the policy note under the list linking Turnover &
  Clearance. The record page: Issue to employee / Take back as next steps
  (modal forms; the employee picker is `/employees/lookup`, now open to the
  asset rights), Print is the open issuance's **Asset Issuance Slip**
  (`GET /assets/:id/issuances/:issuanceId/pdf` — the asset, the holder,
  condition, the return; Issued by, Received by, Returned — received by,
  "Pending" until back), ⋯ Send to repair / Retire / Restore / Delete,
  the issuance history with a slip per row, and Files (`company_asset`
  attachments). The register prints (`GET /assets/pdf`, landscape).
- **Asset types** are Admin › Categories › Asset types
  (`/reference/asset-types`, the service document categories' contract;
  `ASSET_TYPES` seeded as system rows: Company Vehicle, Office Laptop,
  Mobile Phone, Power Tools / Testing, Safety Gear & Tool Kit, Other).
- **Who**: `splitBorrowedRights()` gave View All, Create and Edit All once
  to whoever held Employees › Edit All, and View Own to whoever reads their
  own records (`assets-own`); `HR_COMMON` lists it. The employee record has
  an **Assets** tab (`GET /assets/employee/:employeeId` — View All, or one's
  own). Ctrl+K finds assets; `recordLink` maps `company_asset` and
  `asset_type`.

## G-HR › Hiring (2026-10-21)

The owner's `G-HR_Hiring_Module_UI_Specification.pdf` (batch of 2026-10-21,
push 3; his answer: **print and sign only** — the hire has no G-CORE access
yet, so there is no online contract link; the rest built on the plan's
defaults). Its own section, **Hiring**, between Records and People, the
PDF's four tabs as its strip (verify-foundation pins both): Man Power
Request · Candidates · Entrance Exam · Contracts & Approvals.
`routes/hiring.ts` at `/api/hiring/*`, `shared/hiring.ts`,
`pages/hr/Hiring.tsx`, `styles/hiring.css`. `splitBorrowedRights()` gave
every Hiring box once to whoever held Employees › Edit All (`hiring`), and
the request's own pair and Create to whoever reads My Records
(`hiring-mpr-own`) — anyone may raise a request.

- **Man Power Request** (`ghr.manpower_requests`, OWNED; `ManpowerRequest`,
  numbering `manpower_request` GT-MPR-2026-0001): the PDF's five boxes
  (position title, salary range, education, licences, experience), the
  Plantilla slot it fills if any, headcount, employment type, needed by,
  justification and the TEAM (the requester's by default). DRAFT →
  PENDING_APPROVAL → APPROVED → FILLED, or CANCELLED with its reason. The
  route is "Man Power Request — team leader, HR officer, CEO / President"
  (`preparerSigns`, `standIns`; the HR step's `alsoRoleKeys` add the HR
  Manager). Submit, pull back, cancel (refused once someone is hired or a
  contract stands), delete (a draft or a cancelled one with no candidates);
  `onApprovalReopened` refuses while a contract stands. Its page is the
  PDF's form and the request's candidate pool; its paper "Man Power
  Requisition". A decider with no right reads it through
  `requireAnyOrDecider` (the page has no web Guard).
- **Candidates** (`ghr.candidates`, SHARED_KEPT — own is the applicants
  one added; `Candidate`): added only against an APPROVED request, moved
  along the PDF's chips by `nextStatuses()` (APPLIED → UNDER_SCREENING →
  EXAM_SCHEDULED → EXAM_DONE → INTERVIEW_SCHEDULED → INTERVIEW_PASSED |
  INTERVIEW_FAILED → CONTRACT_STAGE; DECLINED / WITHDRAWN with a reason and
  back to screening), each move a dated `CandidateEvent` (the trail).
  **Hired is never a move**: only the hire sets it. Files on `candidate`
  (the CV, the licence). The list's cards are screening, at the exam, at the
  interview, contract stage and hired.
- **Entrance Exam** (`ghr.entrance_exams`, SETTINGS — a catalogue keeps no
  record of anybody's): `ExamCatalog` (Abstract Reasoning, Basic Math &
  Logic, Technical / Mechanical, Communication & Verbs seeded as system
  rows by `seedEntranceExams()`; HR adds more, each scored out of
  `maxScore` and weighed by `weight`; a maximum already scored against is
  fixed; a scored or system exam is switched off, never deleted) and
  `ExamResult` (candidate × exam, `PUT /candidates/:id/exams` replaces
  them whole). **The exam score is `weightedScore()`** — each exam's score
  over its maximum, weighed, to one decimal; never stored. **The benchmark
  is the HIRED candidates' average** (`hiredBenchmark()`, the owner's
  "company average": employees never sit the entrance exam). The analytics
  card (`GET /exams/analytics?candidateId=`) is a table, readable without
  colour: the applicant's % and bar beside the hired average and its count,
  and the difference in points. The scores never reach the audit trail —
  "Recorded 4 entrance exam scores", no figures.
- **Contracts & Approvals** (`ghr.employment_contracts`, OWNED;
  `EmploymentContract`, numbering `employment_contract` GT-EC-2026-0001):
  HR prepares it for a candidate who passed the interview (moving them to
  the contract stage; one standing contract each, under a lock on the
  candidate) — position, monthly salary and allowances, type, start date,
  probation end, work location and the standard terms (`CONTRACT_TERMS`,
  changed on Modify). **The route is the REQUEST'S team's**:
  "Employment contract — technical manager, team leader, HR officer, CEO /
  President" (`standIns`, NO `preparerSigns`), submitted in HR's name with
  `teamId` = the request's team — **`ApprovalContext.teamId`**
  (`ApprovalRequest.teamId`, `SubmitInput.teamId`, `DraftRoute.teamId`),
  the engine's new "team the document is FOR", read in place of the
  requester's own by every team rule (`leadersFor`, `supportersFor`,
  `teamHoldersOf`, `teamFirstHolders`, `teamPostHolders`). A ROLE step
  naming `team_leader` now goes to the team's leader too, as a SUPERVISOR
  step does. The HR step is the HR Officer or the HR Manager — never the HR
  who prepared it (rule 3). APPROVED → **Print for the wet signature**
  (the paper: the parties, the pay, the terms, Prepared by and the four
  steps dated, and a Conforme block with signature lines for the hire and
  the company) → **Mark signed** (`signedOn`, never a day to come) →
  **Hire**: the one employee form (`NewPersonModal`, which now takes
  `prefill` and tells `onCreated(employeeId)`) opens prefilled from the
  contract, and `POST /contracts/:id/hire { employeeId }` marks the
  candidate HIRED (claimed on CONTRACT_STAGE, once), the request FILLED
  when its headcount is hired, and copies the contract's files onto the
  employee record. A contract someone was hired on is kept.
- Ctrl+K finds requests, candidates and contracts; `recordLink` maps
  `manpower_request`, `candidate`, `employment_contract` and
  `entrance_exam`; every register prints. Not built (deferred): My Work rows
  for exams and interviews scheduled today, and the online contract link.

## The superior's door: leave, overtime and attendance corrections (2026-10-23)

The owner's report: "approval of leave, overtime or attendance request not
appearing to superior". Four causes, four changes:

- **An inactive "Reports to" is stepped past.** A SUPERVISOR step read
  `User.supervisorId` as it stood, so a manager deactivated or gone held every
  request of their reports, telling and queueing nobody. `activeSupervisor()`
  in `shared/approvals.ts` is the one reading now: the first ACTIVE login up
  the line (six hops at most), null when the line holds nobody active — the
  step then takes its fallback (the role, else HR) as a request with no
  "Reports to" does. A "Reports to" naming the person themself is left as it
  is, so submit still refuses it naming the cause.
- **A step naming ONLY the requester goes to their "Reports to"**
  (2026-11-25, GT-PS-2026-0017: an administrator's route named three people,
  the middle one the warehouse officer who raised the slip, and it stopped
  at "nobody can approve this step"). `approversForStep()` gives such a step
  to `activeSupervisor()` — the money documents' rule, for every document;
  with nobody above them it stays and the panel says so. A route with
  "The preparer signs the steps they hold" signs it at submit instead.
  verify-foundation pins it.
- **The Leave and Overtime lists show a superior what is theirs.** View Own
  listed one's own filings only; now (`myHrListScope()` in routes/hr.ts) it
  lists one's own, one's DIRECT REPORTS' ("Reports to" is me) and every
  request whose open step waits on me, whoever raised it (`waitingOn()`, My
  Work's own `pendingFor`). Two filters, `waiting=me` and `reports=true`
  (`pages/hr/approverFilters.ts`), on both lists. A single leave or overtime
  record opens for the superior and for a decider with no leave right
  (`mayReadHrRecord` reads `isDirectReport`; the routes take
  `requireAnyOrDecider`; the two `/:id` pages have no web Guard).
- **The form says where a filing goes.** `GET /leave/route`, `/overtime/route`
  (`?stage=actual` for the hours) and `/attendance-corrections/route`
  (`filingRoute()` in routes/hr.ts): the route in the person's name and their
  "Reports to" — set, inactive (naming who the step reaches instead), or not
  set, in which case the form warns "this goes to HR instead of a superior"
  (`pages/hr/FilingRoute.tsx` under each modal).
- **An attendance correction is a routed request** (`ghr.attendance_corrections`,
  G-HR › My day; `/g-hr/attendance-corrections[/:id]`,
  `routes/attendanceCorrections.ts`, `AttendanceCorrection`, numbering
  `attendance_correction` GT-ATC-2026-0001): an employee asks for a day's time
  in and/or time out ("HH:MM", Manila; an out at or before the in is the next
  morning) with the reason — "Request correction" on My Records' daily time
  record, or "+ New attendance correction" — one open request per day, never a
  day to come. Seeded "Attendance correction — supervisor then HR". DRAFT →
  PENDING_APPROVAL → APPROVED | REJECTED, or CANCELLED; submit in the
  EMPLOYEE's name, pull back, cancel, delete (a draft, a rejected or a
  cancelled one). **Approval writes the day** (`settleAttendanceCorrection`, in
  the claim's transaction): the row made if the day had none, MANUAL on the
  side corrected, lateness, hours and undertime worked out again, the number
  and reason on its note, the row as it stood kept on
  `AttendanceCorrection.before`; a rejection leaves the day alone; the engine's
  reopen puts the row back as it stood (or deletes the one it made). Who reads
  one: the person, their direct superior, whoever may decide its open step,
  View All; who changes one: the person (Edit Own) or Edit All.
  `splitBorrowedRights()` gave the own set once to whoever reads their own
  clock and View All / Edit All to whoever corrects the register. HR's direct
  `PATCH /attendance/:id` stays for HR's own corrections. **My Work** lists
  the person's own corrections (`attendanceCorrectionWork(me, which)`): an
  unsent one under My drafts, and under Assigned to me one waiting for
  approval ("waiting on <step>") or rejected in the last seven days; the
  approver's side is the approval queue.

## Time Appeals route by who files them (2026-12-03)

The owner's routing: "Support / Skilled / P.L. — P.E. > T.L. > HR officer; P.E. —
T.L. > HR; T.L. — HR; Admin — BOSS manager where they report > HR (Penny) > HR
Manager"; his answers: Admin is everyone on the BOSS side, the crew's P.E. is
the one up their Reports-to line, unlisted roles map by level, HR is the HR
Officer alone.

- **Four optional `attendance_correction` routes** (`workflowSeeds.ts`, told
  apart by `optionLabel`, `TIME_APPEAL_OPTIONS`): field crew (Project
  Support, Project Lead, Technician) — Project Engineer › Team Leader › HR
  Officer; engineers (Project, Sales, Service Engineer) — Team Leader › HR
  Officer; team heads (Team Leader, Technical / Sales / Aftermarket Manager) —
  HR Officer; BOSS staff (any other role on the chart) — their "Reports to" ›
  HR Officer › HR Manager. `timeAppealRoute(userId)` (`shared/
  timeAppealRoutes.ts`) picks it from the requester's ROLES WITH A LEVEL
  (`Role.rank`), heads first, then engineers, crew, BOSS; the submit, the
  form's `/route` and the draft's `approvalRoute` pass its `optionId`. No
  chart role, or a route switched off or relabelled: the standard route
  (supervisor, then HR) as before.
- **The Project Engineer step** is a SUPERVISOR step naming
  `project_engineer`, a `LINE_FIRST_ROLES` role (`lineFirstHolders()` in
  `shared/approvals.ts`): the first active holder up the requester's
  "Reports to" line (eight levels), else the holders on their team, else the
  ordinary "Reports to".
- **Nobody signs their own appeal**: `attendance_correction` is in
  `SELF_SIGN_NEVER` — as on a money document, nothing is signed at submit and
  a step the requester holds goes to their "Reports to" alone (the HR
  Officer's own goes to the HR Manager, whose one Approve co-signs the rest).
  The money documents' CEO rules do not apply.
- verify-hr pins the groups, each route's people, the line-first P.E., the
  HR Officer's own and a welder's appeal end to end.

## Migrating the inventory from Odoo (2026-10-25)

The owner's Odoo product export (`Product (product.template).xlsx`: Name,
Internal Reference, Responsible, Sales Price, Cost, Product Category,
Product Type, Quantity On Hand, Forecasted Quantity, Unit) and his answers:
one warehouse, at the main office; vehicles, office property and every tools
category to G-HR; every product as an item; G-CORE's eight groups, valued by
BRAND too ("Trading" where none is declared); rows sharing a Name merged; a
stocked item with no cost at 0; pcs; no reorder levels.

- **Odoo's two fields are the other way round**: Name is the code ("OOP -
  213.53-E 100PSI/0-7BAR", kept WHOLE as `Item.partNumber`, the once-only
  key) and Internal Reference the description (`Item.name`). The rules are
  `shared/odooMigration.ts`, pure: `odooBrand()` (a listed spelling at the
  start of the description, misspellings folded in — `BRAND_SPELLINGS` —
  else the category's maker, else none), `odooGroup()` (the Odoo category,
  Omega by its prefix, the generic categories by their words; one of
  `GROUP_CODES`, the owner's eight), `assetCategory()` (the property
  categories and every "<name> Tools", the holder, "(Resigned)", "C/O",
  a site), `mergeOdooRows()` (quantities added, a negative row read as 0,
  the cost their weighted average), `matchHolder()` (one active employee or
  none, never a guess; Odoo's nicknames read first through
  `HOLDER_ALIASES` — Rj Tagalog → Rolando Tagalog, Jhay-r Catuday →
  Rodrigo Catuday, Bhadz Ugaban → Salvador Ugaban, Bhong Cayuto → Reagan
  Cajoto, John Russel → Jhon Russel Balicas, the owner's call of
  2026-10-25). verify-chain pins them.
- **One file, two imports** (`routes/imports/odoo.ts`, the ordinary
  `ImportModal` — which now takes .xlsx/.xls/.ods, made CSV in the
  spreadsheet viewer's worker, the headings row the first carrying every
  required column): **`odoo_inventory`** (Inventory ⋯ "Import from Odoo…",
  `gchain.items.create`) makes every product an item with G-CORE's code,
  its brand, group, Materials and pcs, and posts what is on hand ONCE as
  the opening balance in the main-office warehouse (`mainWarehouse()`:
  `MAIN`, else the only active one) — one ADJUSTMENT movement, `sourceType`
  `odoo_opening`, "Opening balance from Odoo", never on an item that
  already moves stock there; an item already on file by part number is
  left as it is (a blank brand or group filled). **`odoo_assets`** (Asset
  Management ⋯, `ghr.assets.create`) makes one `CompanyAsset` per Odoo line
  — `CompanyAsset.quantity` (a LOT, issued and returned whole) and
  `importRef` (`odoo:<category>|<name>`, the once-only key) are new —
  issued to the employee the category names when `matchHolder` finds
  exactly one; resigned holders, the company's tools and property stay
  Available, said on the asset's notes. **A holder with no employee record
  yet** (Jayson Duan, Jc de Leon Tugay, Ramonito Rexcis on the owner's
  file; Jhon Russel Balicas while his login has none) leaves the tools
  Available, and the dry run says "No employee on file"; once HR adds the
  employee, the file run AGAIN issues each such asset still Available and
  never issued (claimed on both), nothing else. Each import's rows not its own are
  skipped (`SkipRow` in `shared/csv.ts`, quiet ones counted, not listed;
  `report.skipped`); the dry run sends `extra.facts` and `extra.tables`
  (warehouse, value, groups, brands, holders), which `ImportModal` draws.
  Both write in ONE transaction, the codes and tags taken in a block by
  `reserveNumbers()` (`shared/numbering.ts`, GLOBAL types, a taken number
  stepped over) — the owner's 6,119 rows commit in about two seconds.
- **The valuation by brand**: Inventory's `?brand=` filter (case-blind;
  `none` is Trading — `brandWhere()`, for company, project and order stock
  alike), `summary.brands` (every brand holding stock, by value) drawn as
  "Stock value by brand" under the category chart, the paper's filter line,
  and "Valuation by brand" on G-CHAIN › Reports › Inventory (the first 40,
  said in its notes).
- **The one warehouse is at the main office**: `placeMainWarehouseAtOffice()`
  (`shared/mainWarehouse.ts`, the seed, once,
  `seed.mainOfficeWarehouse20261025`) names the seeded "Main Warehouse"
  "Main Office Warehouse" and gives it the company's address while it has
  none.
- **On the owner's file**: 5,358 items (63 merged), 1,557 stocked lines worth
  ₱66,707,699.59 at Odoo cost (144 at ₱0), 18 template rows skipped; 584
  assets (1,732 units, ₱13.77M; 8 vehicles). Freeze Odoo, export again,
  import Inventory first, then Assets, and compare G-CORE's valuation with
  Odoo's on the same day.

## Inventory as product cards (2026-10-25)

The owner's call ("I want the Kanban style from gasiontech G-CORE"; his
answers: every item listed with an "In stock only" filter, the price is the
average cost, no delete on a card and an item deleted by a super admin
alone, and Odoo's pictures imported from its CSV export).

- **The catalogue is listed whole**: `shared/catalogue.ts`. An active,
  stocked item with no stock line anywhere gets ONE zero line in the main
  warehouse (`placeOnShelf()` — on `POST /items`, the item import, the Odoo
  import, and `syncCatalogue()` in the seed every deploy); a first receipt
  into ANOTHER warehouse takes it away (`dropPlaceholder()` in
  `receiveStock` / `returnIssuedStock`, only while it is empty, unmoved and
  binless). It is worth nothing: `stockOnHand` counts quantity above zero.
  Inventory's Filters gain **On hand** (`?onHand=yes|no`, "In stock only").
- **`OUT_OF_STOCK` is a stock state** (`stockState()` in `shared/chain.ts`):
  nothing available and NO minimum or reorder level set — CRITICAL now needs
  a level (the item asked to be kept, and is not); ON_ORDER still wins for
  an empty, critical or low item with an issued order to come. The cards
  over the list gain **Out of stock** (`summary.outOfStock`, `?state=
  OUT_OF_STOCK`), seven in two even rows of four with the valuation across
  two.
- **Kanban is the list's own rows as cards** (`InventoryCards` in
  `pages/chain/Warehouse.tsx` through DataList's `renderRows` — the same
  query, filters, chips, summary and pager): the picture or its initials on
  a tone picked from the group (`ProductPicture` in `components/ui.tsx`),
  the name (three lines at most), part no., group · brand, the **price a
  unit** — the row's average cost, else the item's standard cost while
  nothing is on hand (`unitPrice`) — ON HAND and INCOMING (open PO
  quantity still to arrive, `incoming`), who has it on loan (`loans`, from
  slips OUT / PARTIALLY_RETURNED / OVERDUE), the state pill and ✎ to the
  item for whoever may change items. No delete on a card.
- **An item has a photo**: `Item.photoId` (and `CompanyAsset.photoId`), an
  attachment on `item_photo` / `asset_photo` read by anyone signed in and
  written only by its own routes — `POST /items/:id/photo` (an image, by
  whoever may edit the item; `setPhoto()` turns it upright, fits it inside
  800 px and keeps a JPEG, removing the old one) and `DELETE
  /items/:id/photo`. The stock card shows it with Add / Change / Remove
  (`PhotoCard` in `components/PhotoCard.tsx`, Remove asked in the confirm
  bar). **An asset's photo shows on G-HR too** (2026-10-25): the same
  `PhotoCard` on the asset's page through `POST` / `DELETE
  /assets/:id/photo` (whoever may edit the asset, `forEdit`), and a small
  picture beside the type on the register (`.asset-thumb`); deleting an
  asset takes its photo.
- **An item is deleted by a super admin alone** (`requireSuperAdmin`),
  refused while it has stock or any movement ("make it inactive instead");
  Item Master is `SHARED_KEPT` (no delete key); the item form shows Delete
  to a super admin only.
- **Odoo's pictures** (`routes/imports/odooPictures.ts`, entity
  `odoo_pictures`, `gchain.items.create`; Inventory ⋯ "Import pictures from
  Odoo…"): Odoo's export with `name` and `image_1920` (base64; `id`,
  `default_code`, `uom_id` ignored), rows grouped by Name. The Name finds
  the ITEM whose part number it is, and the G-HR ASSETS the Odoo import
  made from it (`importRef` after the `|`). **Once only**: an item or asset
  with a photo is skipped and kept, so a re-run changes nothing; no picture
  is skipped quietly, a Name nobody answers to is listed as skipped
  (import the products first — an asset with nothing on hand in Odoo was
  never imported). The upload limit for this import — and for
  `odoo_inventory` and `odoo_assets`, which read the same whole export
  (`LARGE_IMPORTS` in routes/imports.ts; every other import keeps 8 MB) — is
  95 MB (`PICTURE_UPLOAD_MB`, the tunnel's ceiling). **A file past an upload
  ceiling is a 400 / 413 in words** (2026-10-25, the owner's report: his
  product export read "Something went wrong on our side" — multer's
  LIMIT_FILE_SIZE had reached `errorMiddleware` as a 500); the import route
  names its limit and how to split, `errorMiddleware` catches any other
  route's: **export in batches of a few
  hundred products** — the owner's 80-row sample was 9 MB as sent and 1.6
  MB stored. One audit row per run; a file sharp cannot read is named, the
  rest go on.

## A sales order line pulled out in parts (2026-11-25)

The owner's audit of the pull-out slip, on GT-SO-2026-0044 ("the item on the
sales order is 1 lot … OMEGA AIR, FILTER, AAF 0026 XM … consists of housing,
drain and filter element separate in warehouse shelves, which we will assemble
later"); his answers took the recommended defaults.

- **`PulloutItem.sourceQty`** — how much of its source line a row covers. On a
  SALES_ORDER slip the FIRST part of a line carries what the slip completes of
  it (2 lots; 0 for a trip of some parts only, the rest following on another
  slip) and its other parts 0; null — a slip from before, a request line — is
  the quantity itself. `pulledBySource()` sums `sourceQty ?? quantity`, so a
  line's "left" is counted in the ORDER's unit, never in pieces. `sourceQty`
  on any other kind is a 400; past what is left, the refusal says to add the
  parts under the line and say what it completes.
- **The parts are remembered**: `lastParts()` — the newest slip (waiting or
  out) that answered a line of ANOTHER order with the same part number (else
  title) and completed something gives each part's quantity per unit
  (`parts` on the source line); the form starts from it, scaled to what is
  left. A suggestion only.
- **Service lines** (`service` on the source line): a sales order line under
  GRUNTECH SERVICES or Other Services (`SERVICE_GROUPS`), a request line of
  nature SERVICE — listed last, unticked, "nothing to pull out from the shelf".
- **The form** (`PulloutEditor`): on a sales order, a **Completes** column and
  "+ Add part" under each ticked line, parts with their own item, quantity,
  serial and condition, ✕ to remove one; the shelf check adds a part's
  quantities across lines. The slip page and the paper say "completes 2 lot" /
  "— part" under each row. **"Pull out stock"** is a button on an issued sales
  order (it was in ⋯), and the "Something else" card says it records nothing
  against a sales order. verify-chain pins it.

## Odoo's product moves as history, and the stock card's movements (2026-11-25)

The owner's Odoo "Product Moves" export (stock.move.line: Date, Reference,
Product, From, To, Contact, Quantity, Unit, Status, Created by) and his call:
"view the product movement once I click the product in the inventory list;
don't create a pull-out slip — we just want to know where the product moved;
for the future pull-out slip in G-CORE, it should reflect the pull-out slip
and incoming". His answers: a card of its own, zero-quantity rows skipped.

- **`OdooStockMove` is HISTORY ONLY** (item, `occurredAt`, reference, `kind`,
  `direction` +1 / −1 / 0, from, to, contact as Odoo wrote it — never linked
  to a customer — quantity, unit, who, `importKey`; unique item × key). No
  balance, average cost, report, reorder check or slip reads it; G-CORE's own
  movements stay `InventoryTransaction`. Never write Odoo's moves there.
- **The rules are `shared/odooMoves.ts`**, pure: `moveProductNames()` (Odoo
  shows "[Internal Reference] Name", and G-CORE keeps Odoo's Name WHOLE as
  the part number — the cut after the first "] ", then the last, then the
  whole text), `moveKind()` (read off the two locations: Partner
  Locations/Vendors → warehouse a RECEIPT, warehouse → Customers a DELIVERY,
  either back a return, a Virtual Location an ADJUSTMENT, warehouse to
  warehouse a TRANSFER), `moveDate()` (Odoo's wall clock read as Manila's)
  and `readMoves()` — a row with quantity 0 ("Product Quantity Confirmed")
  or a Status other than Done is counted and left out; the once-only key is
  the line's own facts plus its place among lines alike in every fact.
- **The import** is `odoo_moves` (`routes/imports/odooMoves.ts`,
  `gchain.items.create`, Inventory ⋯ "Import product moves from Odoo…", a
  LARGE import): rows grouped by Product, ONE result per product; a product
  G-CORE has no item for is listed as skipped (a tool or vehicle kept in
  G-HR has no stock card); a re-run adds nothing (`createMany …
  skipDuplicates`). The check's facts say what it adds, in and out, what was
  left out, and — with a table — the moves dated AFTER the item's G-CORE
  opening balance (`odoo_opening`), which G-CORE's stock does not include
  unless they were entered in G-CORE too.
- **The stock card** (`shared/stockCardHistory.ts`, `pages/chain/
  StockCardHistory.tsx`): `withDocuments()` gives every G-CORE movement its
  slip or report as a `link` (Incoming, Outgoing, Pull-out Slip, Borrow Slip)
  and its two ends (`from` / `to`: the supplier → the warehouse; the
  warehouse → the destination, requester, project or sales order), on the
  company's, a project's and a sales order's card alike; the newest 200
  unless `?all=true` (`movementsTotal`, "Show all"). `odooHistory()` is the
  company card's second card, "Movement history from Odoo": received and
  delivered in Odoo, then the newest 20 (Show all, 1,000 at most listed).
- verify-chain pins the readings, the import, the untouched stock, the
  re-run and the card.
- **Every product's moves are kept, and the tools' go to G-HR** (2026-11-26,
  the owner's call: "keep them, but the laptops, vehicles and tools go to
  Asset Management" — it replaces "a product G-CORE has no item for is
  listed as skipped"). `targetFor()` in `routes/imports/odooMoves.ts`: (1)
  the ITEM whose part number is Odoo's Name; (2) else the G-HR ASSET the
  Odoo import made from that Name (`importRef` after the `|`; a Name under
  two categories is two assets, the history on each) — `OdooAssetMove`,
  `OdooStockMove`'s twin, HISTORY ONLY: nothing issues, returns or counts
  from it; (3) else a product G-CORE never held is filed in the write as an
  INACTIVE item (`moveProductParts()`: Odoo's Name the part number, the
  bracketed text the name; no stock, no cost, Materials, one audit row), so
  its history can be found. The check's facts count the three and list the
  60 new items with the most moves. **Run Asset Management's Odoo import
  first**: `odoo_assets` now takes a tool, laptop or vehicle with NOTHING on
  hand as ONE **Retired** asset (`OdooAssetRecord.gone`: quantity 1, never
  issued, `retiredReason` "Nothing on hand in Odoo when imported", left out
  of the check's units and value) — otherwise its moves would land on an
  inactive item. The asset's page shows "Movement history from Odoo"
  (`GET /assets/:id` → `odooHistory`, `odooAssetHistory()` in
  `shared/stockCardHistory.ts`; the stock card's `OdooHistoryCard` with
  `asset`). verify-chain pins it. **A move's once-only key is counted over
  the TARGET** (`rekeyMoves()` / `rekeyByTarget()`, 2026-11-26): Odoo has
  products that share a Name, G-CORE keeps a Name as one item or asset, and
  a move alike in every fact on two of them was dropped as a repeat (12 of
  26,527 on live); a line already on file keeps its key.
- **Stock Movements is a menu of its own** (the same day, the owner's call:
  "remove the recent stock movement below Inventory; a separate menu between
  Inventory and Pull-out Slips to view all the stock movement, with filters;
  column selection"). The Warehouse strip is Incoming · Inventory · **Stock
  Movements** · Pull-out Slips · Borrow Slips · Outgoing (verify-foundation
  pins it); `gchain.stock_movements` (READ — View All is the whole right),
  `/g-chain/stock-movements`, `routes/stockMovements.ts` at
  `/api/stock-movements`, `pages/chain/StockMovements.tsx`.
  `splitBorrowedRights()` (`stock-movements`) gave it once to whoever reads
  Inventory at any level. **Read only, two views never mixed**: G-CORE's
  movements (`InventoryTransaction` — the company's stock and a project's, a
  sales order's and a quotation's own, the row saying whose), and
  `?view=odoo`, the Odoo history (`OdooStockMove`); the page's switch keeps
  each view's filters its own (`listKey` `stock-movements` /
  `stock-movements-odoo`, so columns and saved views are per view). One
  where-builder per view (`movementWhere`, `odooWhere`) feeds the rows, the
  cards (movements, items moved, in, out — quantities are never summed, the
  units differ) and the paper (`GET /stock-movements/pdf`, landscape,
  audited `stock_movement` / `list`). Filters: item (a lookup, `GET
  /stock-movements/items`), Date (`from` / `to`, Manila days), In or out,
  Type, Document (Incoming, Outgoing, Pull-out slip, Borrow slip, Opening
  balance from Odoo, anything else), Warehouse, Moved by, Product group,
  Brand, Whose stock; `GET /stock-movements/options` feeds them. Columns are
  DataList's own panel: When, Item, Type, Document (a link), From → to,
  In / out, Before, After, By shown; Part number, Brand, Product group, Unit
  cost, Value, Warehouse, Whose stock and Notes under Columns. The card
  under Inventory (`InventoryFoot`) and `GET /inventory/movements[/people]`
  are gone.

## Sales › Marketing: exhibition visitors (2026-10-27)

The owner's call during PSECE 2026 ("G-CORE › Sales › Marketing; a bar graph;
a QR scanner to save the info of the visitor; the brands they are inquiring —
several, tick boxes; every account user can scan and input the specific
product under the brand; I will input the data of Day 1"; then "even though
the entry is saved, make it editable"). Ninth on the Sales strip
(verify-foundation pins it). `gops.marketing` (SHARED — own is the visitors
one added), `/g-ops/marketing` (one page, `?tab=dashboard|scan|visitors`,
`?exhibitionId=`) and `/g-ops/marketing/visitors/:id`, `routes/marketing.ts`
at `/api/marketing`, `shared/marketing.ts`, `pages/sales/Marketing.tsx`,
`styles/marketing.css`, verify-marketing.

- **The records**: `Exhibition` (name, venue, Day 1 = `startDate`, the last
  day, `isActive`; set up on the page's "Exhibition…" by Edit All; the page,
  the scanner and the import open on the latest active one), `ExhibitionBrand`
  (Admin › Categories › Exhibition brands — the owner's nine, Schneider
  Electric, Horiba, Nidec Drives, Pentair, KSB, Suto-itec, Omega Air, Sure
  Purity, Prevost, as system rows: renamed, never deleted, switched off),
  `ExhibitionVisitor` (one person at one exhibition: name, company,
  position, email, mobile, notes, the day first seen, the badge's raw QR),
  `ExhibitionInterest` (one row per brand and product, a brand with none
  named once) and `ExhibitionScan` (one row per scan or entry: who, which
  day, SCAN / MANUAL / IMPORT). `seedMarketing()` adds the brands and PSECE
  2026 (26–28 Oct) where missing and gave every role View All, Create and
  Edit All ONCE (`seed.marketingAccess20261027`) — Delete was given to
  nobody; a login with no role sees nothing until it has one.
- **The badge is a vCard 3.0** (read off the owner's own PSECE badge: FN, N,
  ORG, TITLE, EMAIL, TEL;CELL). `parseBadge()` reads it, a MECARD, or plain
  text's email and number; `web/src/lib/badge.ts` is its copy, pinned equal.
- **The scanner** is the phone's back camera, read every 250 ms by the
  browser's BarcodeDetector, else jsQR 1.4.0 VENDORED in `web/public/jsqr/`
  (README.txt, the registry integrity) and loaded with a script tag only
  then (`lib/qrScan.ts`); "Take a photo of the badge" reads a still, "Type it
  in instead" opens the form empty. The camera needs https. A read fills the
  form; `GET /visitors/match` says when the person is already on file.
- **The same person is ONE visitor** (`recordVisitor()`, shared with the
  import): the same badge text, else the same email (case-blind), else —
  neither having an email — the same name at the same company. A second
  scan, by anyone on any day, fills blanks, appends a new note, joins the
  brands and products (a product named replaces a bare tick), keeps the
  earliest day, and adds a scan row; the POST answers `merged`.
- **Editable once saved**: `PATCH /visitors/:id` changes every field, the
  day and the brands (replaced whole), an email another visitor has a 409;
  the visitor page's Modify. Delete needs `gops.marketing.delete`.
- **The bar graphs** (`GET /dashboard`, read again every minute): visitors
  per brand (each visitor once per brand), per day (first seen) with the
  scans, scans per person, and the products under each brand — `BarList`,
  each bar opening the list on the same filter (verify-marketing asserts a
  bar equals its list's total). The list (DataList): Day, Visitor, Company,
  Brands and products, Email, Mobile, Scanned by; filters day, brand,
  product (a lookup), scanned by, lead, none ticked; a card per day; Print
  (`GET /visitors/pdf`, landscape); Export CSV; "Import from a
  spreadsheet…" in ⋯.
- **The spreadsheet import** (`exhibition_visitors`,
  `routes/imports/exhibitionVisitors.ts`, `gops.marketing.create`) reads the
  file's own headings by name (Full Name, Company Name, Designation,
  E-mail, Contact No. … — `ALIASES`), none required but a name; brands from
  a Brands column (short forms: Schneider, Nidec, Omega, Suto —
  `matchBrand()`, never a guess between two), a Products column ("Brand:
  product; Brand: product", plain products going to the one brand named), or
  a column per brand (ticked, or holding the products). A brand not on the
  list stops the file naming it. Day from a Day column (1, "Day 1" or the
  date), else Day 1; rows of one person are one visitor; a re-run adds no
  second person.
- **Make lead** (`POST /visitors/:id/lead`, `gops.leads.create`, once):
  the ordinary numbered lead in the maker's name, its source
  "Exhibition: <name>", what they asked about as its description.
- `DataList`'s "Clear all" keeps a screen's preset (`initialFilters`) —
  rule 15 — which the list's exhibition is.
- **Later exhibitions** (the owner's call the same day: "not only this
  exhibit — consider management for later exhibits; modify based on the
  QR"; and "include the position"). The page's **Exhibitions** tab lists
  every exhibition (dates, badge format, visitors, Running / Upcoming /
  Ended / Closed — `when`, derived on Manila's day), Open and Modify each,
  "+ New exhibition", and a bar graph of visitors per exhibition; the
  selector at the top switches the whole page. Each exhibition keeps:
  **its featured brands** (`Exhibition.brandIds`, empty = every active
  brand; the scanner and Modify offer only these, a brand a visitor
  already has staying on them; its graph lists them and any asked about)
  and **how its badges are written** — `qrFormat` AUTO (vCard / MECARD,
  PSECE's) or DELIMITED: `qrSeparator` (`QR_SEPARATORS`: | , ; TAB NEWLINE
  ^ ~) and `qrFields` in order (`QR_FIELDS`: name, firstName, lastName,
  company, position, email, mobile, skip; a name part required).
  `parseBadgeWith(raw, exhibition)` is the one reading (a vCard is still a
  vCard), its web copy pinned; Modify has "Try a badge" — paste or read a
  photo — showing each part beside its field and what is read. A badge
  that reads no name or email says so on the scanner. An exhibition with
  no visitors is deleted (Edit All); one with visitors is closed. The
  scanner warns when today is outside the chosen exhibition's dates.
  **The import goes to the exhibition the screen shows**: `Registered.
  forContext(query)` (routes/imports.ts) builds an import per request,
  `ImportModal`'s `context` sends `?exhibitionId=` with the check and the
  commit. **Position** sits beside the name on the form (remembered,
  `GET /suggest/positions`), is a column and a filter (`?position=`,
  case-blind, `none`) on the list, a column on the paper, and the graph
  "Visitors by position" (top 15, the rest summed; those with none
  counted apart).

## Pickers and icons (2026-10-31)

Three help tickets: "No option for Warehouse" (a purchase requisition raised
by someone without the warehouse master's right — the form read the master's
`GET /warehouses` and swallowed the 403), "customer could not be listed" on
the Installation Base (the picker's `/customers/lookup` needed
`gops.customers.view_all`), and "replace the emoji icon".

- **`GET /warehouses/lookup`** — active warehouses' `id`, `code`, `name`, to
  anyone signed in, declared above the master's routes. Every form that names
  a warehouse reads it (the requisition and order editors, Outgoing, the
  inventory filter); the master screen alone keeps `GET /warehouses`.
  verify-foundation fails on another `.get('/warehouses')` in the web.
- **`/customers/lookup` opens to whoever picks a customer**:
  `requireCustomerPicker` (`shared/pickers.ts`, `CUSTOMER_PICKER_KEYS`) —
  any create / edit key on a G-OPS or G-FIN screen, or a customer View key.
  Names only, as before; the forms that deliberately narrow (a job order's
  requestor, the activity form) keep their own options.
- **No emoji in the web**: the bell, the search glyph, the map pin, the
  inventory card's pencil and the ⚠ on a field error are `Icon`s (`bell`,
  `search`, `pin`, `pencil`, `alert` added to `components/Icon.tsx`); the
  calendar's People chips say "Birthday ·" / "Anniversary ·". Arrows, ✓, ✕
  and ★ stay — they are typographic symbols. verify-foundation fails on an
  emoji in `web/src`.

## The notification bell (2026-10-20)

Help ticket GT-HT-2026-0013: the drawer showed the newest 20 only, so older
unread notifications could not be reached. The drawer (`Shell.tsx`) now has
an **All / Unread (n)** switch (`GET /notifications?unread=true`), says
"n of total", and ends with **Load more (n older)**, the next page of 20.
The minute's poll refreshes as many rows as were loaded (up to the API's
200; past that only the counts), so it never discards pages someone opened.
No API change: the route already paged and filtered. **An unread row is
highlighted** (2026-12-26, GT-HT-2026-0072): tinted, bold, dotted
(`.notif.unread`). The Approvals drawer, where every row waits, uses
`.notif.waiting` and stays plain.

## The Approvals icon (2026-12-11)

The owner's call: "a notification bell separate for all approvals, that also
removes it from the list once I already approve" (his answers: open the
document to decide, the asks move out of the bell, stand-ins as before).

- **A second icon beside the bell** (`components/ApprovalsBell.tsx`:
  `useWaitingApprovals`, `ApprovalsButton`, `ApprovalsDrawer`, mounted in
  `Shell.tsx`; not for an outside login). It is the LIVE QUEUE, never a list
  of messages: `GET /approvals/pending` (`pendingFor`, My Work's own queue),
  read on mount, every minute, on opening the drawer, and on the
  `gcore:approvals-changed` event (`approvalsChanged()`, fired by My Work's
  and the passport's decisions; the document's Approval panel reloads the
  page). Decided, pulled back, cancelled or taken by another holder, a
  document is simply no longer waiting on the viewer — nothing is marked
  read. The count is the queue's length.
- **The drawer** groups by document kind (`KIND_LABELS`, else `humanise`),
  oldest first: number, amount, subject, requester, the step
  (`stepName` on the pending rows) and when raised, "Followed up to you by …".
  A row OPENS THE DOCUMENT; nothing is decided from the drawer (a return or
  rejection owes a reason, money wants its budget card and receipts read).
- **The bell no longer lists or counts the asks to decide**:
  `APPROVAL_ASK_TYPES` (`approval.required`, `approval.follow_up`) and
  `BELL_WHERE` in `shared/notifications.ts`, read by `GET /notifications`
  and `unreadCount()`. The rows are still written (the trail, the email and
  the verify scripts read them) and still cleared by `clearApprovalBells`.
  Every other approval bell (approved, returned, rejected, withdrawn) stays.
- A stand-in is still never queued until the requester follows up.
- verify-workspace pins the step name, the bell's exclusion and a decided
  document leaving the queue (85).

## The Help box: help tickets (2026-10-11)

The owner's call: "a help chat box so every user can raise a ticket for
improvement, allow them to screenshot the problem" — and "super admins
receive the tickets".

- **A "? Help" button in the top bar of every signed-in page, beside Sign
  out** (`components/HelpDesk.tsx`, mounted once in `Shell.tsx`'s top bar;
  2026-10-11, the owner's call — it sat bottom-right at first and was hard
  to reach). It opens a PANEL dropping down under it, never a modal — the
  page stays usable —
  with New ticket (Improvement / Something is wrong / Question, a subject,
  a description, the screenshot) and My tickets (`GET /help-tickets/mine`,
  each row opening the ticket's page). The draft lives as long as the
  Shell, so closing the box keeps what was typed.
- **The screenshot is taken in the browser** by `captureScreen()` in
  `lib/screenshot.ts`: the visible part of the page redrawn from its DOM by
  html-to-image as a PNG (the box and the toasts filtered out), no
  screen-sharing prompt, nothing sent until the ticket is. The library is
  a dynamic import — only the screenshot's chunk carries it. Take it
  again, remove it, attach an image or paste one (Ctrl+V); five pictures
  at most, images only (the route refuses anything else and deletes what
  multer wrote). `html-to-image` was added to `web/package.json` and the
  lockfile from the npm registry by hand, because `npm install` here
  re-resolves SheetJS from cdn.sheetjs.com, which this sandbox cannot
  reach; the server's install fetches both normally.
- **The API is `routes/helpTickets.ts`** (`/api/help-tickets`, `HelpTicket`
  + `HelpTicketReply`, numbering type `help_ticket`, GT-HT-2026-0001).
  Raising, reading and answering one's OWN ticket needs only a login;
  `admin.help_tickets.view_all` reads every ticket (Admin › Records › Help
  Tickets, its paper `GET /help-tickets/pdf`, any ticket and its
  screenshots) and `admin.help_tickets.edit_all` answers and moves the
  status (New → In progress → Done, or Won't do with a reason). No seeded
  role holds either. **Who is told of a new ticket is chosen by a super
  admin** (2026-10-11, the owner's call: "allow me to assign who receive
  the help ticket"): the "Who receives new tickets" card on Admin › Help
  Tickets (`PeoplePicker`), `GET/PUT /help-tickets/receivers` (above
  `/:id`; read with the view right, changed by a SUPER ADMIN only, active
  logins only, 50 at most, audited as `help_ticket` / `receivers`), one
  Setting `helpTickets.receivers` = `{ userIds }` in
  `shared/helpReceivers.ts`. **The people chosen hold both rights whatever
  their roles**: `resolveUser()` adds `RECEIVER_RIGHTS` for them, so the menu, the page's Guard and the routes
  agree with no role edited; the list is cached a minute per process and
  dropped on save. **Nobody chosen is every active super admin** (bell,
  and email where SMTP is set) — holding the view right is not enough to
  be told. verify-workspace stashes the stored list in
  `helpTickets.receivers.__verify__` for its run and `cleanup()` puts it
  back. A reply tells the other side; a status move tells the
  raiser; **the raiser replying on a Done or Won't-do ticket opens it
  again** (NEW). Someone else's ticket is a 404. The page the person was
  on is kept only when it is a path inside the app; the browser line is
  shown to administrators only. Screenshots are attachments on
  `help_ticket` with a guard (the raiser or view_all) and a write guard
  that refuses the generic attachment routes. 20 tickets an hour per
  person (`shared/throttle.ts`).
- **One page for both sides**: `/admin/help-tickets/:id` (`HelpTicketPage`
  in `pages/admin/HelpTickets.tsx`, no Guard — the API decides), where the
  raiser and the administrators read the thread and reply; the bell links
  there. verify-workspace raises tickets as a user with no rights and
  cleans up the bells they rang for the real super admins.

## Accounts and sign-in

- **Employee and User stay two records (Phase 2), with ONE creation**
  (2026-10-10, the owner's call: "unite the creation of user and HR employee
  record"): a person is made as an employee with their login, `POST
  /employees { login }`, from both doors — Admin › Users "+ New user" (the
  login required, the form opening on it; or "an employee already on the
  register", which is `POST /employees/:id/login` — offered on
  `ghr.employees.edit_all`, the route's own right, which is why
  `/employees/lookup` admits `edit_all`) and HR › Employees "+ New
  employee" (the login tick on when the viewer may make logins, and can be
  unticked; the admin door's is locked on). **`POST /users` is gone**;
  `createLogin()` in `shared/accounts.ts` stays the one writer. The login
  mirrors the employee's number WHEN IT IS MADE (`User.employeeNo`, unique —
  a number an older login still carries stays there and the new login goes
  without, never a failed save; a later renumbering on the employee does
  not follow, and need not: `{EMP}` reads `Employee.employeeNo` first),
  copies name, department, position and mobile, and starts with the seeded
  `employee` role. Making a login needs `admin.users.create`, checked BEFORE
  anything is written, so HR without it saves the person and no half-made
  record is left — an administrator adds the login from the employee record
  or from Admin › Users; no seeded role gained the right. Both routes refuse
  a login for an inactive employee (400) and an unknown role, "Reports to"
  or department (400 naming the field as THAT body spells it —
  `login.roleIds` on `POST /employees`, `roleIds` on `/:id/login`) before
  writing, and `POST /employees` an unknown `userId` (404); `/:id/login`
  LOCKS the employee's row first (`FOR UPDATE`, the expense claim's rule —
  two at once used to leave the loser a 500 off `User.employeeNo`'s index,
  or both through with the first login orphaned) and claims the link
  (`updateMany` on `userId: null`), so the loser gets the sequential 409;
  it leaves an `employee` UPDATED row ("Linked the login …")
  beside the `user` CREATED one. `NewPersonModal` in
  `pages/masters/Employees.tsx` is the one form (`door: 'hr' | 'admin'`; a
  new record's Save follows the branch — `create` for a new person,
  `edit_all` for one on the register); `UserEditor` in
  `pages/admin/Users.tsx` only modifies.
- **The employee owns identity; the login mirrors it** (2026-10-16, the
  owner's call: "employee creation and user login should be one only").
  `syncLoginFromEmployee(tx, employeeId)` in `shared/accounts.ts` is the ONE
  writer of the login's name (first, last, suffix — `personName()`),
  employee number, phone (the employee's mobile), department and position
  (`MIRRORED_LOGIN_FIELDS`), called in the same transaction by `PATCH
  /employees/:id` (its audit row's `after.loginSynced` says what moved),
  linking an existing login (`POST /employees { userId }`), the employee
  import, `/auth/profile` and `/auth/welcome` (a phone typed there is the
  record's mobile) and `mirrorPositionTitle()` (a position's new title
  reaches its holders' logins). Deactivating the employee deactivates the
  login; re-activating never re-opens a login by itself. **An employee
  number another login carries is a 409 naming it** — at creation
  (`mirrorEmployeeNo()`) and on every sync — where it used to be dropped
  silently. **Admin › Users writes THROUGH** (2026-10-19, the owner's call:
  "edit them here too"): on a linked login `PATCH /users/:id` takes
  `firstName`, `lastName`, `suffix`, `phone` (the employee's mobile),
  `position` and `departmentId`, writes them onto the EMPLOYEE record in the
  save's transaction and lets `syncLoginFromEmployee` mirror them back, with
  one `employee` UPDATED row naming what changed "(from Admin › Users)" —
  as the employee number (2026-10-18) and the Team already did. A one-box
  `name` change on a linked login is still a 400 (it cannot say which part
  is the surname). A position the Plantilla holds (title, case-blind) puts
  them on it through `setEmployeePosition`; another title is kept as typed
  only while they hold no plantilla position (else a 400 — taking someone
  off the Plantilla is HR's call on the record). Edit Own changes one's own
  name and mobile, never the position or department (403). `UserEditor`
  shows First name / Last name / Suffix for a linked login. Linking or unlinking a login on the employee record
  needs `admin.users.edit_all`. **The halves still apart**: `GET /users`
  takes `?linked=no|yes` and sends `summary.loginsAlone` / `employeesAlone`
  (Admin › Users' two cards, the second linking to HR › Employees
  `?login=none`, a declared filter). The employee import takes an optional
  **Email** column: a login with no employee is linked, a new address is an
  invited login (`createLogin`, the `employee` role; needs
  `admin.users.create`, checked before any row) — resolved in `build`,
  made in `write`, never on a dry run. The seed, once each
  (`shared/personMirror.ts`): `linkAdminEmployees()` gives a super admin
  with no employee record one (`seed.adminEmployeeLinked`) and
  `backfillLoginMirrors()` brings every linked login in step
  (`seed.loginMirrorBackfilled`, a number clash left and named).
- **A login email already in use says whose it is** (2026-10-13, the
  owner's report: "i can't add employee in the user" — Karen's login had
  been made before her employee record, and the form only said "Someone
  already uses that email address"). `assertLoginEmailFree()` in
  `routes/employees.ts` runs before anything is written on `POST
  /employees { login }` and `POST /employees/:id/login`: a 409 whose
  `details[0].existingLogin` names the login and `linkable` — true when
  it has no employee (the form then offers **Link the existing login**,
  the same save with `userId` in place of `login`, its roles and
  "Reports to" kept), false when it is another employee's (the message
  names their number: open that record instead). `createLogin()` keeps
  its own check for any other caller.
- **A login's sign-in email is changed by an administrator** (2026-11-16,
  the owner's report: an address typed wrong at creation could not be put
  right — the box read "it stays"). `PATCH /users/:id { email }`, Edit All
  alone (`OWN_ONLY_REFUSED`), stored trimmed and lower-case; an address
  another login has is a 409 naming whose (case-blind); every live
  `AccountToken` of the login is spent in the same transaction — an
  invitation or reset sent to the old mailbox stops working, so an invited
  person is sent a new one; the password stays. The `user` UPDATED row says
  "sign-in email old → new". The editor's Email box is open to Edit All and
  sends the address only when it changed. verify-accounts pins it.
- **A login is deleted only as a mistake's clean-up** (2026-11-13, the
  owner's call, for a duplicate): `DELETE /users/:id`, the System
  Administrator alone (`requireSuperAdmin`) — a login that is SWITCHED OFF,
  linked to NO employee record, not a super admin, not one's own, with nobody
  reporting to it and nothing on file (`loginHistory()`: approvals asked or
  decided, files uploaded, activities, meetings, help tickets, job orders —
  rows that cascade from the user); a document that still names it is
  `deleteOrRefuse`'s 400. Anything else stays switched off. Delete in the
  user editor's foot, shown only where it may apply. verify-accounts pins it.
- **No password is typed for a new person — they are invited.** `invitePending`
  marks the account; its password hash is of random bytes nobody sees. The
  invitation (7 days), a self-service reset (1 hour) and an admin-issued reset
  (24 hours) are `AccountToken` rows holding only the SHA-256 of the token. The
  link carries it in the URL **#fragment** (`/welcome#token=…`,
  `/reset-password#token=…`), which no server log or Referer sees; the pages
  POST it. A link is claimed by a conditional `updateMany` (used once), the
  next of its kind supersedes it, and it dies with the account's `isActive`.
  Accepting or resetting kills every other live link of that person.
- **"Forgot password?" never tells whether an address has an account**: the
  answer is identical, the email is sent after it, requests are throttled per
  address and overall, and the link goes only to the mailbox — never back to
  the caller. With email off it makes no token at all.
- **`shared/mail.ts` is the one mail sender**, SMTP over Node's own sockets (no
  dependency): TLS on 465 or STARTTLS on 587, and it refuses to send the
  mailbox password over an unencrypted connection. Header values lose CR/LF
  (no injected Bcc), bodies go base64 UTF-8. `SMTP_*` in api/.env; unset
  `SMTP_HOST` = email off, and every issued link is returned to the
  administrator who issued it to pass on (`components/LinkDelivery.tsx`).
- **A person keeps their own contact details** through `/auth/profile`:
  mobile, address, birthday and emergency contact on their linked employee —
  never the employment, pay or statutory fields.
- **A person's team is `Employee.industryId`** — an Industry row (KAT, HIT,
  UIT, GIB, SIT since 2026-10-08; customers are no longer classified by
  that list); HR sets it on the employee form (or the import's `Team`
  column, by code or name, blank keeps what is on file). A team with people
  on it is deactivated, not deleted. **Team,
  position and employee number are SHOWN, never edited, on the invitation and
  My Account** (`hrFacts()` in `routes/auth.ts`, `components/HrFacts.tsx`): the
  employee number is the `{EMP}` in their quotation numbers and the position
  has one writer. `personalSchema` strips them, and verify-accounts sends them
  anyway to prove it. The invitation asks only for mobile, photo and birthday;
  address and emergency contact are kept from My Account.
- **`PasswordInput` is the one password box** (Show / Hide, a real button with
  `aria-pressed`). The signed-out pages (`/welcome`, `/reset-password`,
  `/forgot-password`) are `SIGNED_OUT_PAGES` in `App.tsx`, matched before the
  signed-in check.

## SCORO migration notes

Gruntech moved from SCORO. Customers came across through the ordinary CSV
import (`tools/scoro/scoro_convert.py`, a workstation-side Python converter
never installed on the server), and new work starts in G-CORE. SCORO's
quotations come across the same way, as REAL quotations (2026-10-10: "later
I will upload data of SCORO Quotation, it will act as part of the G-CORE;
also the invoices from SCORO which will become a Sales Order in G-CORE"):
the quotes export with its lines is built (below, 2026-10-11), and so is
the invoices export, as sales orders (below, 2026-10-17).
`docs/notes/{S,C,Q,R}-*.md` carry the detail of what was patterned on
SCORO.

- **The SCORO archive was removed on 2026-10-10** (the owner's call: "remove
  also scoro data"): `removeScoroArchive()` (`shared/scoroArchive.ts`), run by
  the seed on every deploy, empties `LegacyQuote` and deletes its PDFs once,
  audited (`legacy_quote` / `archive`, DELETED, marked in
  `seed.scoroArchiveRemoved`); the `LegacyQuote` model and its four relation
  fields went in the NEXT push (2026-10-11, once the owner said the first
  had deployed — db push cannot drop a full table, and the deploy pushes
  before it seeds), and the step now only sweeps the archive's leavings.
  verify-foundation pins the once-only rule on the archive's leavings (a
  `legacy_quote` PDF and a saved view — never a row of the retired table),
  parking the install's own mark in `seed.scoroArchiveRemoved.__verify__`
  meanwhile, as the tagline is. The seed logs the removal only when it
  removed something — the mark is stamped on a fresh install too.
  The quotations continued from SCORO keep their numbers as ordinary
  quotations, and `checkQuoteNumber()` no longer refuses an old SCORO number.
  The read-only screen, its `gops.quote_archive.*` keys, the search provider,
  Customer 360's "SCORO history", the import CLI and `verify-archive` are
  gone with it.
- **SCORO quotations arrive through the ordinary import** (2026-10-11, the
  owner's file: "could you add this to the database so I can check if it's
  possible to migrate data of SCORO from a CSV file"). The entity is
  `scoro_quotes` (`routes/imports/scoroQuotes.ts`, registered in `REGISTRY`,
  `gops.quotations.create`; its "Import from SCORO…" button was taken off
  the quotation list's ⋯ menu on 2026-11-08, the owner's call — the import
  stays registered for `POST /imports/scoro_quotes`), and it takes SCORO's
  quotes export AS IT COMES: the columns are SCORO's own headers (`doc_no`,
  `payer`, `quote_name`, `doc_date`, `owner_name` …), matched by name, and
  the file is **UTF-16 LE with a BOM and TAB-separated** — `decodeCsv()` in
  `shared/csv.ts` decodes a file by its BOM (UTF-16 LE or BE, else UTF-8
  with its BOM stripped) and `parseCsv` sniffs the delimiter from the header
  line (`sniffDelimiter`: more tabs than commas is a TAB), so every import
  reads either kind; `POST /imports/:entity` decodes through it, never
  `.toString('utf8')`. SCORO's null date `0000-00-00 00:00:00` is empty
  everywhere. `build` RESOLVES and `write` CREATES (the plantilla import's
  rule): the **owner** is a login whose name equals `owner_name` case-blind
  with spaces collapsed — none is an ERROR ("No login named … — add them in
  Admin › Users first"), never an invented author; the **customer** is
  matched by SCORO id first (`(SCORO id 4798)` in its notes, as the company
  import wrote it — whole tokens), then by name or legal name case-blind,
  else CREATED by name alone in `write` (`nextNumber('customer', tx)`, the
  SCORO id in the notes so the next file matches it, no team, no
  sub-industry; a customer switched off is used as it is); the **contact**
  is one of the customer's by name, else added with the name alone. The
  **status map**: Opportunity, This Month Forecast, Hold → OPEN;
  Negotiation → SUBMITTED; Closing → NEGOTIATION; Confirmed, Completed,
  Confirmed Project → WON (revision 0 APPROVED); Rejected, Cancelled → LOST
  with `lostReason` "SCORO status: <name>"; unknown → an error naming it.
  Probability is the stage's odds (`stageProbability`), `submittedAt` the
  status-change date (else `doc_date`) once moved, `decidedAt` the
  confirmed date (else the status change, else `doc_date`) when decided.
  `doc_date` is the issue date — `createdAt` of the quotation AND its
  revision, a DATE at UTC midnight; `validityDays` is `doc_deadline` −
  `doc_date` (30 when either is missing); `vatRate` is `total_vat ÷
  total_sum` to four decimals (an imported rate is a fact, stored as read);
  a `currency` other than the company's is an error. **The file carries no
  lines**, so every quotation gets ONE summary line ("As quoted in SCORO",
  1 lot, under the group the file names — see below — else OTHERS) worth the subtotal BEFORE discount
  — `total_sum ÷ (1 − discount/100)` to the centavo — costed at
  `total_cost` so the margin reads as SCORO's, written through the exported
  `lineData()` and recalculated by `recalcQuotationRevision`. **The export
  with the LINE columns** (the owner's second file, 2026-10-11: one row per
  line, the header repeated on every row) is the same entity: the rows are
  grouped by `doc_no` — `ImportSpec.groupBy` / `buildGroup`, the
  framework's rule for ANY import whose record spans rows (`runImport`
  partitions the data rows by the key in first-seen order, case-blind,
  calls `existing` on a group's first row and `buildGroup` once per group,
  and reports ONE result per group, `row` the first row's number; a spec
  without `groupBy` behaves as before) — and a group with line content
  (`product_name`, `line_comment` or `line_id` on any row) gets its rows as
  lines in file order instead of the summary line: `is_subheading` 1 is a
  subheading of `product_name`, else of `line_comment` (the owner's quotes
  export of 2026-10-11 put all 25 of its subheadings' words there and left
  `product_name` empty, and the all-or-nothing import refused the whole
  file over it), and nothing else — one with neither is refused, naming the
  row; otherwise `group` =
  `product_group` as the import decides it (below), `title` =
  `product_name` whole (the three product boxes stay empty — SCORO's name
  is not reliably "brand, type, part"), `description` = `line_comment`,
  `quantity` = `amount`, `unit` (else "lot"), `unitPrice` = `price`,
  `unitCost` = `line_cost ÷ amount` to the centavo (SCORO stores the LINE's
  total cost; `lineData` recomputes `costAmount` = qty × unitCost, a
  centavo at most from SCORO's figure), the supplier named by
  `supplier_name` matched by name — or, with `is_internal` 1, the login
  named by `doer_name` — never created, one not on file kept in `costNote`
  ("Supplier in SCORO: …", joined to `cost_comment`); `vatRate` is the
  first priced line's `line_vat_percent` where it says. The quotation takes
  `doc_no` as its number and `write` calls `setCounter('quotation', number,
  tx, { mode: 'raise' })` — the series follows the highest imported number
  and is never lowered. **A number already in G-CORE is left as it is**
  (`existing` is the case-blind number; the row reports "update" and
  `write` skips it), so a re-run of the same file changes nothing — with
  ONE exception, the summary line's promise: a quotation whose revision 0
  is still DRAFT and holds exactly the one "As quoted in SCORO" line takes
  the lines of a file that carries them (the summary line deleted, the
  lines written, `rememberGroups`, `recalcQuotationRevision`, one
  `quotation` UPDATED row "Replaced the summary line with N lines from the
  SCORO lines export", in the row's transaction; the counter untouched);
  anything else existing is untouched. One transaction per row; the
  quotation's CREATED audit row names SCORO's quote id and, where a series
  moved, the counter; a created customer and contact get rows of their own
  ("… from the SCORO quotes import"). The route hands every writer the
  actor (`Registered.write(records, actor?)`) for exactly such rows.
  **A row the database refuses names itself** (2026-10-11, the owner's
  report: the dry run passed on the live server and the commit answered
  only "Something went wrong on our side"): each row's transaction runs
  with `ROW_TRANSACTION` (15 s to start, 60 s to finish — the shared
  server ran past Prisma's 5-second default), a customer it creates takes
  `nextNumber('customer', …, isTaken)` so a code already on file is
  stepped over, and any error in a row stops the import as a 400 —
  "Stopped at quotation <number>: <reason>. The N quotations before it
  were imported — run the import again to continue" — `rowFailure()`
  putting a Prisma refusal (P2002, P2028, P2003, P2000, P2020) in words,
  the full error still in the server log.
  verify-sales builds both files as SCORO writes them (UTF-16, tabs) and
  drives the spec and writer by name — the lines file's totals come out as
  SCORO's own; verify-masters pins the decoding, the delimiter and the
  grouping.
- **SCORO's invoices arrive as SALES ORDERS** (2026-10-17, the owner's
  invoices export): entity `scoro_invoices` (`routes/imports/
  scoroInvoices.ts`, `gops.sales_orders.create`; its "Import from SCORO…" button
  was taken off the sales order list's ⋯ on 2026-11-08 — the team types
  SCORO's orders in through the temporary direct order instead), the same file shape as the quotes export (UTF-16,
  tabs, SCORO's headers, one row per line grouped by `doc_no`, the helpers
  exported from `scoroQuotes.ts`). **Import the quotes first**: an
  invoice's `quote_no` must be a quotation in G-CORE — none is an error
  naming it — and the order is booked ON that quotation (its customer,
  currency, team), never a customer of its own. The order takes SCORO's
  `doc_no` as its number (`setCounter('sales_order', …, { mode: 'raise'
  })`, which moves nothing for a number outside the pattern), `doc_date`,
  the PO from `c_purchaseordernumber` ("Purchase Order No.:" stripped,
  `scoroPoNumber`), the terms (`doc_deadline` − `doc_date`), the payment
  method in words, `doc_description` as its comment, the contact on the
  quotation's customer, and the owner the login `owner_name` names, else
  the quotation's owner (SCORO's name kept on the trail). Lines as the
  quotes import writes them (group by the importer's choice, else OTHERS;
  a doer with `is_internal` 1 as the provider), the VAT from the first
  line's `line_vat_percent`, totals through `recalcOrder`, and the lines
  linked to the quotation's (`linkOrderBookings()` in
  `shared/salesOrderBooking.ts` — title, unit and price, while the line
  still has quantity left, so two half-lots both book one line). **Status**:
  Draft → DRAFT; Unpaid, Sent, Overdue, Partially paid, Paid → ISSUED with
  no approval (issued in SCORO; a COMPLETED audit row in the owner's name
  is the paper's "Issued by"); Cancelled, Void, Credited → CANCELLED with
  "SCORO status: …". **An issued one is an INVOICE in A/R too, and what
  SCORO says was paid is a collection KEPT AS HISTORY** (2026-10-17, the
  owner's call: "keep them out as history"). `writeReceivable()` in the
  same transaction: G-CORE's invoice number, SCORO's `doc_no` as the
  invoice no. (`siNumber`, unless another live invoice holds it), dated and
  countered on `doc_date`, due on `doc_deadline`, the order's money and
  credit (`invoiceCredit`), `Invoice.importedFrom` 'SCORO'; a FULLY PAID
  one withholds what SCORO's payment left short (`total − paid_sum`, up to
  15% of the gross) so it closes exactly, anything else the company's EWT.
  `paid_sum` > 0 is one RECEIPT on `latest_receipt_date` (else the invoice
  date), cleared that day, SCORO's `payment_type` as its method, no OR
  number, `Payment.importedFrom` 'SCORO', allocated to the invoice and
  settled through `refreshSettlement` — so the invoice reads Paid and
  commissions see the order collected. **No collection figure counts it**:
  `LIVE_MONEY` (`{ importedFrom: null }`, `shared/finance.ts`) is ANDed
  into the Collections cards (whose Total collections card says how many
  SCORO ones are kept as history), the collections report, cash flow, the
  G-FIN dashboard and Insights' collected figures — add it to any new
  collection or cash total. The register still lists them, "SCORO history"
  in the OR column. A number already on file is skipped, so a re-run
  changes nothing — except that an ISSUED order this import made before
  invoices came across (its CREATED row says "Imported from SCORO
  invoice") takes its invoice and collection on the next run of the same
  file, once (an order with a live invoice is left alone). One transaction
  per invoice, a refusal stopping the import naming it. The quotation's
  outcome and attachments are left as they are.
- **An invoice whose quotation is not in G-CORE gets a STAND-IN**
  (2026-11-11, the owner's January invoices export: 23 unpaid invoices on 17
  SCORO quotations never brought across). `scoro_invoices` makes the
  quotation with the first order on it, the temporary direct order's shape
  (`Quotation.directOrder`): numbered SCORO's `quote_no` (the series raised,
  never lowered), WON on an APPROVED revision 0, the payer its customer (by
  SCORO id, else by name, else created by name with "(SCORO id N)" in its
  notes), the contact SCORO names added, the owner's login (else whoever
  imports) and their team, the file's currency. **`mirrorDirectQuotation()`
  now mirrors EVERY order on a stand-in** (in order number), so an invoice
  and its .1 progress bill share one stand-in worth what was invoiced, each
  order line booking its own mirror — and a direct order's later save keeps
  the other order's lines. **A quantity finer than three decimals bills
  SCORO's exact amount**: `scoroLines()` (both SCORO imports) takes such a
  line, where rounding would move the money, as ONE lot at SCORO's
  `line_sum`, "SCORO billed 0.1535 lot × 219642.86" under its description
  (the owner's file: ₱109.82 short and ₱1,278.32 over otherwise). "Import
  from SCORO…" is back on the sales order list's ⋯ for Edit All holders.
  verify-sales pins the stand-in, the shared .1, the exact money and the
  re-run.
- **An invoice SCORO raised with NO quotation** (blank `quote_no` — the
  owner's service billings, 2026-11-11) gets a stand-in of its own numbered
  `SCORO-<doc_no>` (outside the quotation pattern, so no series moves), made
  the same way; a re-run finds it and makes no second.
- **Team differs, and fixing the tag** (2026-11-12, the owner's "fix the
  tags" — the dashboard's Sankey crossed wherever an order's quotation was
  tagged with a team other than its salesperson's own). The Sales Order
  list's filter `?crossTeam=yes` ("Team differs") is `crossTeamOrderIds()`
  in `routes/salesOrders.ts` (raw SQL: the quotation's tag, else its
  author's team, distinct from the order owner's team, where the owner has
  one); the mass action **Set team to the salesperson's** (Edit All on sales
  orders or quotations) sends `POST /sales-orders/:id/retag-team` per order —
  the order's invoices credited to the old team follow.
- **Each sales order its own team** (2026-11-12, the owner's call, after
  the live data showed 19 quotations each booked by two salespeople on two
  teams — Daniel's order and Ricardo's .1 — so retagging the quotation
  flip-flopped). `SalesOrder.teamId` (nullable, SetNull): a new order takes
  its SALESPERSON's own team, else its quotation's (`teamForNewOrder()` in
  `shared/team.ts`; the SCORO invoices import takes the team picked for the
  owner); `orderTeamOf()` / `orderTeamWhere()` read it, an order with none
  reading as its quotation's. The sales order list's Team filter, Team
  view, team cards, `salesOrdersReadable`, the G-OPS dashboard's Sankey and
  matrix (`salesOrderRows`), the Sales Order report, a commission's and an
  invoice request's team and `invoiceCredit()` all read the ORDER's team.
  `fillOrderTeams()` (the seed, every deploy, only blanks) gave every order
  its salesperson's team. The retag now sets the ORDER's team, never the
  quotation's; Team differs compares the order's team (else the
  quotation's) with its salesperson's.
- **The invoices import asks who each SCORO owner's invoices go under**
  (2026-11-11, the owner's report after his first run: "the file when check
  didn't ask me where group it will go" — owners with no login landed on the
  importer, System Administrator, with no team). `summarize` sends
  `extra.owners` (`ownerQuestion()`: each `owner_name` with its invoices and
  the login of that name and its team, or none; the active logins; the
  active teams) and `ImportModal` draws "Salesperson and team" — a
  Salesperson and a Team select per owner, the defaults the login of that
  name (else whoever imports) and the salesperson's team. The commit posts
  `options.owners = { <owner name, case-blind>: { userId?, teamId? } }`,
  only what was picked; `ownerChoices()` refuses an unknown login or a team
  not active (400) before anything is written. **A resigned salesperson is
  picked too**: the list carries INACTIVE logins after the active ones,
  marked "— inactive" (they made the sale; nobody signs in with them). A new order takes the salesperson, a
  new stand-in the team picked (else the salesperson's). **A re-run with an
  answer moves what this import already made** (`reassign()`, from
  `catchUp`): the order's owner, its STAND-IN quotation's owner and team (a
  real quotation keeps its own), and its SCORO invoices' salesperson and
  team in A/R — one `sales_order` UPDATED row each, nothing where nothing
  differs or no answer was given.
- **An imported order is changed with NO approval** (2026-11-11, the
  owner's call: "make it don't need to approve for this import"; it was
  issued in SCORO, so a change is a correction, not a booking).
  `importedFromScoro(orderId)` in `routes/salesOrders.ts` (its CREATED row,
  "Imported from SCORO invoice …", the one `catchUp` reads): Reopen is
  allowed though its SCORO invoice stands in A/R (`refuseWhileInvoiced`
  leaves `importedFrom` invoices out for it — the invoice stays as SCORO
  billed it; a G-CORE invoice still refuses), `GET /:id` sends
  `needsApproval: false` and `importedFromScoro`, `POST /:id/issue` issues
  it with the route active (its COMPLETED row says so), and a draft's paper
  names no route. The page's Reopen question says it.
- **A SCORO group not on the list is the importer's call, else OTHERS**
  (2026-10-11, the owner's call: "let me decide or set it as OTHER"). The
  import never adds a group to the master: a file's group matched by
  `groupKey()` to a listed (active) group takes the master's spelling;
  anything else is ASKED. `ImportSpec.summarize(records)` — the
  framework's hook for a question only the whole file can raise — puts
  `report.extra.groups` (`unlisted`: each group with its lines and
  quotations, `choices`, `fallback`) on the dry run, and `ImportModal`
  shows "Groups not on the list" with a "File under" select per group,
  OTHERS preselected; the commit posts `options` (JSON in the form,
  `{ groups: { <key>: <listed name> } }`), which the route hands the
  writer (`Registered.write(records, actor, options)`). A choice that is
  not a listed group is a 400 before anything is written; a group with no
  choice is OTHERS. The quotation's CREATED row records `groupsMoved`
  (SCORO's name → the group used). The summary line takes the file's
  `product_group` the same way.
- **The importer tags the file's quotations with a TEAM** (2026-10-12,
  the owner's call: "on SCORO import allow me also to select which team it
  goes or tag"). `Quotation.teamId` (an Industry row, nullable, SetNull) is
  the tag; **a quotation's team is its tag, else its owner's**
  (`quotationTeamWhere()` / `quotationTeamOf()` in `shared/team.ts`, the one
  rule) — the quotation list's Team view and "My team" share, its team
  cards and the Forecast's Team view all read it, so a tagged quotation is
  counted under its tag and never under its owner's team. The check asks
  (`summarize` sends `extra.teams`: the active teams and how many
  quotations the file holds; `ImportModal` shows "Tag with team", "— each
  owner's team —" first) and the commit's `options.team` answers: an ACTIVE
  team or a 400 before anything is written (`teamChoice()`). The file's new
  quotations take it (their CREATED row names it), and quotations ALREADY
  on file from the same file are re-tagged when the team differs (one
  `quotation` UPDATED row "Tagged with team KAT from the SCORO quotes
  import") — the one change a re-run makes to an existing quotation besides
  the summary line's replacement. No team chosen leaves a tag already
  there as it is. The quotation page shows a tag as "Team: KAT — tagged at
  import"; nothing else sets one yet.
- **An imported quotation needs no approval until somebody changes it**
  (2026-10-11, the owner's call: "the import from SCORO will not have
  approval details below the quotation, only the Prepared by; if they
  modify the quotation and save the changes, that's the only time they need
  the approval"). The import marks revision 0
  `QuotationRevision.importedUnchanged`; while it stands the PDF prints
  Prepared by alone (no route, no Pending), `GET /quotations/:id` offers no
  route or option, the page shows no Submit for approval but a one-line
  note, and Won is open to it — `standsApproved()` in `shared/pipeline.ts`
  (an APPROVED revision, or a DRAFT still as imported) is the one test the
  PATCH, the list's rows and the board ask. **A saved change clears it for
  good**: `PUT …/lines` (every Modify save), `PATCH …/revisions/:id` and
  "Fill from costing" — and a submit for approval; a status move does not. The Modify page says so in
  its lead line, and its own Status keeps Won behind a real approval, since
  its save clears the mark before the status is applied. The seed's
  `markUnchangedScoroImports()` marks quotations imported before the mark
  existed, where the trail shows no saved change to revision 0 (the
  summaries those three routes write); a changed one is never re-marked.
  The summary line's replacement leaves the mark as it finds it.
- **One quotation arithmetic: `shared/quotation.ts`.** `subtotal` is PRE-discount;
  net = subtotal − discountAmount; VAT on net (honouring `vatInclusive` and the
  snapshotted rate); margin is measured against net of tax, never a VAT-inclusive
  figure. `recalcQuotationRevision(revisionId, tx)` is the only writer of
  revision totals.
- **Cost never leaves unless the caller may see it** — `canSeeQuotationCost`
  (the author, `edit_all`, or `gops.costing.view_all`) strips `unitCost`,
  `costAmount`, the provider and `costNote` server-side, and the quotation PDF
  never reads cost at all.
- **The letterhead lives in the engine**: Tel/Fax, TIN, REG. NO. and the
  company's `documentTagline` print on every document when set; unset lines are
  left out — in `renderDocument`'s letterhead and strapline, and through the
  `company.*` fields (which `renderDesigned` reads itself) on the quotation's
  layout. The
  standard quotation layout prints no subject and no validity; both are fields
  an administrator can place. `PdfCell` (`string | { title, body? }`) is how a
  table cell prints a bold title over its description. Bank details are
  fields of the quotation layout, printed only where one is placed.
- **The quotation editor is a page, not a dialog** (SCORO's "Modify quote
  details"): `/g-ops/quotations/new` and `/g-ops/quotations/:id/edit`
  (`QuotationEditor.tsx`). **One save = one transaction** on create —
  `POST /quotations` takes the header AND `lines[]`, issues the number with the
  caller's `tx`, writes the lines in order and recalculates, so a refused line
  burns no number. Edit replaces a DRAFT's lines with the idempotent
  `PUT …/revisions/:revisionId/lines`. `ownerId` is honoured only for
  `edit_all` (403 otherwise). The page's live figures come from
  `web/src/lib/quotationMath.ts`, a BigInt mirror of `quotationTotals` pinned
  equal by `verify-sales.ts` — not a second rule. The editor's costing preview
  is `GET /quotations/costing-lines`, the same `quotationLinesFromSections()`
  that `from-costing` writes. **The old `?new=1&leadId=&costingId=&customerId=`
  links redirect** to `/new` with the same preset; new links point at `/new`.
  `docs/notes/quotation-editor.md` has the detail.
- **The quotation page is SCORO's "Quote details"** (`QuotationDetail` in
  `pages/sales/Quotations.tsx`): SCORO's labels in two columns, under the
  record header every record has (rule 19, 2026-10-09): next steps (Submit
  for approval, Mark as sent, Create Sales Order, Request job order, Create
  project — one primary), Print, ⋯ (Duplicate, New revision, Fill lines
  from costing, Mark lost with its reason, Delete) and Modify right-most.
  SCORO's old action bar across the card's foot, "Edit lines" and the
  per-line Modify are gone (each was a second way to the same editor). Its status block (Previous status, who
  moved it and when, Date confirmed, Sent, days per status) is
  `outcomeChanges()` / `outcomeStages()` in `shared/pipeline.ts`, read off the
  quotation's audit rows — there is no history table. The PATCH writes each
  move as `before/after: { outcome }`; older rows are read from the summary
  `…: FROM → TO`, so never reword that summary. **Duplicate** is the editor's
  `?duplicate=&revision=` preset: customer, contact, site, name, terms and lines
  (cost only where the viewer was sent it), never the PR number, enquiry or
  costing; nothing is written and no number used until Save.
- **The editor is SCORO's "Modify quote details" too**: one card, labels
  beside their values (`.qe-rows`), the contact beside the customer, quantity
  beside unit, SCORO's grey with-VAT figure under each amount (shown, never
  stored), the person/building toggles for who carries a line's cost, and Add
  row / Append quote under the lines. **Append quote** pulls another
  quotation's newest revision's lines through the ordinary list search and
  `GET /quotations/:id`, so it finds only what the viewer may read and brings
  cost only where the server sends it. **Status** on the Modify page is applied
  on Save through the same `PATCH /quotations/:id` and `assertOutcomeChange`
  as the quotation page and the board — never a second move path.
- **The Tax dropdown is `vatRate` on the revision: the company rate, 8%, 6%
  (Government) or 0%** (a zero-rated PEZA/BOI customer or an export) —
  `quotationTaxOptions()` / `QUOTATION_EXTRA_TAX_RATES` in `shared/quotation.ts`,
  sent to the page as `taxOptions` so the dropdown cannot drift from the rule —
  checked by `checkVatRate()`
  before anything is written so a refused rate burns no number; a draft may
  keep the rate it was snapshotted with. A new revision copies it. **Two
  options may share a rate, told apart by a KIND** (2026-11-26, help ticket
  GT-HT-2026-0042: "0% DR sale only"): `QuotationRevision.taxKind` and
  `SalesOrder.taxKind` (null is "by its rate"; `TAX_KINDS` in
  `shared/quotation.ts`, `DR_SALE` its one kind). LABEL AND PAPER ONLY — the
  money is the rate's, and nothing in A/R, invoicing or commissions reads it.
  `taxChoice()` is the save's rule (a kind fixes its rate; a rate sent alone
  clears the kind); each option carries a `key` (its kind, else its rate to
  four decimals — `taxOptionKey`, the web's `taxKey` in `lib/tax.ts`), which
  is the select's value; `taxRateText()` prints "0% — DR sale only" on the
  paper's VAT row and the page. A new revision, a sales order booked from a
  revision and a direct order's stand-in carry it. **Progress
  billing takes the rate the work was sold at** (2026-10-17, closing the
  open item): `projectVatRate()` in `routes/progress.ts` reads the project's
  quotation revision's `vatRate`, else its costing's snapshotted one (a
  project built before its quotation was approved links no revision), else
  the company's — so a job won from a zero-rated quotation is billed 0%,
  never 12%. The billing keeps the rate (its CREATED audit row's
  `after.vatFrom` names the source) and the invoice keeps the billing's;
  EWT stays the company's rule.
- **The discount is to six decimals** (2026-10-08): `discountPct` is
  `Decimal(9,6)` on the revision and the sales order;
  `quotationTotals` and its mirror return it to six. **SCORO's discount
  calculator** is `DiscountCalculator` in `editorParts.tsx`, opened by the
  Σ beside the Discount box on both editors — in the page, never a dialog:
  Excl tax / Incl tax, the sum as it stands, the sum wanted (type in either
  column, the other follows), the discount to six decimals and "Sum after
  discount" — the exact figure that percentage gives through the mirror's
  own arithmetic, the nearer of the floor and the ceiling at six decimals —
  then Insert puts it in the box.
- **A quotation has a CURRENCY of its own, PHP by default** (2026-10-11,
  the owner's call: "interchangeable, but by default PHP").
  `Quotation.currency`, one of `QUOTATION_CURRENCIES` in
  `shared/quotation.ts` (PHP, USD, EUR, JPY, SGD, CNY, GBP, AUD, HKD —
  anything else is a 400), picked in the editor's Currency select (the list
  comes from `/next-number` and `GET /quotations/:id` as `currencies`).
  Every figure of every revision is in it and NOTHING is converted: the
  page, the list's Total and Margin cells, the PDF ("Total Price (USD):",
  the line table's head) and its sales orders, which print in their
  quotation's currency (`order.quotation.currency`). The PATCH refuses a
  change once a revision is APPROVED or PENDING_APPROVAL, or a live sales
  order booked it. The SCORO import takes the file's `currency` when it is
  listed (blank is PHP). **Summaries that ADD quotations convert to PHP**
  (2026-10-17): each foreign quotation stores its own rate,
  `Quotation.exchangeRate` (pesos per unit, null for PHP), typed in the
  editor's "Rate to PHP" box or taken at save from Company Settings ›
  Exchange rates (one `quotation.exchangeRates` Setting, `exchangeRates()`
  / `storedRate()` in `shared/exchangeRates.ts`; the SCORO import takes it
  too, and the seed's `fillQuotationRates()` gives a rateless one Settings'
  rate on every deploy). A rate changed in Settings restates nothing on
  file. `inBase(value, q)` (with `RATE_SELECT` in the query) converts —
  the quotation list's Sum, team cards, My team and margin
  (`revisionsMargin`'s `rate`), the sales order list's booked value, team
  cards and margin (at its quotation's rate), the board's cards, the
  Forecast and its breakdowns, and Insights' pipeline, won and Sales
  Analytics figures and CSV, and the amount a job order takes from a
  quotation or sales order (a job order's amount is in pesos). Customer
  360 prints each quotation in its own currency. A foreign quotation with no rate yet counts
  unconverted. The quotation's page, paper, rows and sales orders stay in
  its own currency; the printed lists still name it beside a row's figure.
- **`hideTotal` ("Hide total") only changes the paper**: the PDF prints the
  lines and prices without the totals block; the stored totals are computed
  as always, and a new revision copies the flag.

## Quotation module rework (2026-10-01)

- **No dialog anywhere in the quotation module.** Modify always opens
  `/g-ops/quotations/:id/edit`: the full editor on a DRAFT, or — when no
  revision is a draft — `QuotationDetailsEditor` (number, name, contact, site,
  closing date, status) with "Raise a new revision" to change the lines. Lost
  asks its reason in the confirm bar, Delete asks there too, Append quote is
  a panel, "Fill from costing" asks in the bar and leaving unsaved changes
  asks in the Shell's leave bar (rule 19).
- **The quote number may be typed by hand, and the series FOLLOWS it**
  (2026-10-10, the owner's call: "remember the manual edit, start there from
  the last edit"). `number` on `POST` and `PATCH /quotations/:id`, checked by
  `checkQuoteNumber()` — shape, then case-blind against every quotation. A
  duplicate is a 409 before anything is written, so it burns no number and
  moves no counter. A typed number that fits the template's own pattern
  names its series — `parseNumber(template, prefix, number)` in
  `shared/numbering.ts`, the inverse of `renderPattern`: the number's OWN
  year, month and employee digits give the counter row's key (`2026@001`;
  a number typed under a colleague's digits moves the colleague's series,
  which is the number's) and its SEQ — and `setCounter('quotation', number,
  tx, { mode: 'set' })`, the one writer of a counter from a number, puts
  that row AT the typed SEQ, raising or LOWERING it, inside the create's or
  the renumbering's transaction after the uniqueness check and the row
  itself (a refused number rolls it back). So the next automatic number is
  the typed one plus one. A number outside the pattern's shape (`ZZQ-12`) is
  used as typed and moves nothing — and the shape is TIGHT: `{EMP}` is
  what `employeeToken` yields (three digits, or wider and not starting with
  0) and `{SEQ}` is never 0, a place no counter stands at, so a typo such
  as `0012613060` (a thirteenth month) or SCORO's 8-digit `12610060` is
  outside it and moves nothing, never re-read as another employee's year
  (the review of 2026-10-10; verify-numbering pins both on the house
  pattern itself). `mode: 'raise'` (a conditional `updateMany`, never lowering) is
  for the coming upload of SCORO's quotations, whose numbers must leave every
  series at its highest. Both audit rows say "the series continues from it"
  and carry `after.counter` (`periodKey`, `before`, `after`) when a series
  moved. Unsent, the next number comes from `nextFreeQuoteNumber()`, which
  still STEPS OVER taken numbers (a lowered series lands on numbers already
  issued; a colleague's digits may sit ahead) — `nextNumber(…, isTaken)`'s
  own walk: the increment first (the row lock that keeps two saves apart),
  then ONE read per candidate rendered in hand and one write landing the
  counter on the number issued, so a thousand candidates fit the save's
  transaction (re-running the whole issue per candidate used to outrun its
  five seconds and answer 500 before the 409); `FREE_NUMBER_TRIES` (1,000)
  of them and the save is a 409 naming Admin › Numbering, rolled back with
  the counter — verify-sales takes a thousand and one real quotations
  through it; `previewNext(..., isTaken)` walks on the same budget. `/next-number` also returns
  `lastNumber` and `taxOptions`; `/number-available` answers the page as the
  number is typed; the editor's hint says the series continues from a typed
  number, and so does the Admin › Numbering page.
- **A line may be a subheading** (`QuotationItem.isHeading`): its title is the
  heading; `lineData()` stores it with no quantity, price, cost or provider,
  whatever was sent. `quotationTotals` (and the `quotationMath` mirror) leave
  it out of `lineCount`. A line keeps its SCORO group in a Group column of its
  own, on the editor and the quotation page. **The PDF never prints a group
  as a heading** (2026-10-06, the owner's call, after SCORO's own PDF): only
  subheadings are heading rows, and a group prints only in a Group column the
  layout places. A product cell is the title in bold over its description.
- **Probability is no longer asked for.** A new quotation takes its lead's
  probability, else 50; the weighted pipeline still reads the stored value.
- **Delete** is `DELETE /quotations/:id`: `gops.quotations.delete` (the sales
  role holds it) AND authorship (`canEditRecord`); refused when won, built into
  a project or a job order, or pending approval. A lead left with no
  quotation steps back to COSTING (it has a costing) or QUALIFIED, audited.
  **Purge is the super admin's way out for sample data** (2026-10-11):
  `DELETE /quotations/:id/purge` (⋯ "Purge (sample data)", offered only
  where Delete is refused) removes the quotation WITH its sales orders,
  job orders and the projects built from its revisions, in one
  transaction, withdrawing open requests through `cancelOpenRequest`. It
  refuses — naming what blocks it — while an invoice, supplier bill, PR,
  PO, stock issue, claim or advance is filed against the project or an
  invoice against a job order; any other foreign key it meets rolls the
  whole purge back as a 400. One DELETED audit row names what went.
- **Optional approval routes are data.** `ApprovalWorkflow.optionLabel` marks a
  route the submitter may tick; `pickWorkflow` never picks one unasked;
  `approvalOptions(type, amount)` lists those in band; `submitForApproval({
  optionId })` uses it or refuses. Seeded: "Quotation — over ₱1,000,000, with
  the CEO" (Sales Manager → CEO approval, role executive), offered as "Add the
  CEO as approver". A refused submit puts the revision back to DRAFT.
  `approvalSlots(type, id)` lists every step of the latest request — the PDF
  prints one APPROVED BY per step, "Pending" until it acts.
  Admin › Approval Workflows edits the label ("Offer as an option"); a PUT
  that does not mention it keeps it, because clearing it by omission would
  make the CEO a step every quotation over a million takes.
- **A quotation goes to the salesperson's supervisor first** (2026-10-06,
  the owner's call). Both seeded quotation workflows open with a SUPERVISOR
  step whose `roleId` is `sales_manager`: **on a SUPERVISOR step, `roleId`
  is the fallback** when the requester has no "Reports to" — HR when it is
  null, which is every other supervisor step (leave, overtime, claims,
  advances) and must stay so. `approversForStep()` is the one rule; Admin ›
  Approval Workflows offers "No supervisor set: <role>" on such a step, and
  `audit-workflows.ts` checks the fallback role is held. The seed's
  `previously` moved a workflow that has routed documents only where its
  steps were still exactly as first seeded, updating the step rows in place
  by sequence (an open request stays at its step; past decisions keep their
  step). **Set "Reports to" for every salesperson** — without it their
  quotations go to whoever holds Sales Manager.
- **Who decides is named before they decide** (2026-10-02). In
  `shared/approvals.ts`: `namedApprovers(step, requesterId)` — the step's
  approvers by name, NEVER the requester (act() refuses them; empty means
  nobody can, and submit refuses); `routePreview(type, amount, requesterId,
  optionId?)` — the route a draft WOULD take; `approvalSlots(…, draft?)` gives
  an open or draft step `assigned` people while `name`/`at` stay "who signed,
  when"; `historyFor()` adds `approvers` to the open steps of a PENDING
  request. The quotation page shows "Submit for approval sends it to …" in a
  card under the header (`approvalRoutes` on `GET /quotations/:id`: the standard
  route and each option's, names only, the caller as requester) and switches
  to the CEO route when it is ticked; the Approval panel says "Waiting on …"
  and "Then …". The PDF names who will sign each open step with "Pending"
  under them — one person with their contact lines, several as "A or B" with
  none — and a draft's PDF prints the route submitting would take; the PDF
  button passes the ticked option as `?option=`, and one that no longer
  applies falls back to the standard route.
- **A pending revision can be pulled back to draft** (2026-10-07, the
  owner's call): the author (or `edit_all`) on the Modify page — "Pull it
  back and edit", asked in the confirm bar — calls `POST
  /quotations/:id/revisions/:revisionId/withdraw`, which claims
  PENDING_APPROVAL → DRAFT with a conditional `updateMany` (a decision that
  lands first wins and the route says so) and withdraws the open request
  through `cancelOpenRequest`, telling the approvers. The SAME revision
  returns to draft — no revision number burned on a document the customer
  never saw; raising a new revision stays the path once anything was sent.
  **An APPROVED revision is offered the same on the Modify page**
  (2026-10-19, help ticket GT-HT-2026-0010: "modify without reflecting as
  R1"): "Pull R<n> back and edit", beside "Raise a new revision", wherever
  `GET /approvals/history` says `canReopen` — the engine's
  `reopenApproved()` with its reason, the quotation's own refusals (won, a
  sales order, a project, a job order) said in the bar.
- **A revision superseded while PENDING_APPROVAL takes its request with it**
  (2026-10-02). `POST /quotations/:id/revisions` calls
  `cancelOpenRequest('quotation', revisionId, tx, reason, actorId)` in the same
  transaction: the request closes CANCELLED (kept, never deleted), audited,
  and its approvers are told (`approval.withdrawn`; the requester too when
  someone else raised the revision). Left open, it sat in My Work for good —
  GT-QT-2026-0161 R0–R2 on the laptop — and approving it resurrected an
  outdated revision. The settle subscriber applies an outcome only to a
  revision still PENDING_APPROVAL (a conditional `updateMany`); a late decision
  changes nothing, and the quotation's trail says "… not applied". The seed
  runs `withdrawStaleQuotationApprovals()` (`shared/quotation.ts`) on every
  deploy: a quotation's request is open only while its revision is
  PENDING_APPROVAL. Idempotent; a second run withdraws nothing.
- **`GET /quotations/suggest?q=`** offers past lines (newest price, unit,
  description, use count) from quotations the caller may read, a line's cost
  only where `canSeeQuotationCost` allows, and items with their list price
  (standard cost only with `gops.costing.view_all` or `gchain.items.view_all`).
- **The quote name and the product boxes are CAPITALS** (2026-10-11, the
  owner's call). The boxes show what is typed in capitals (`.caps-input`,
  `.qe-product-parts input`: `text-transform`, placeholders left alone)
  and the server STORES capitals: `quotationSchema.subject` and
  `lineData()` go through `upperText()` / `capsParts()` in
  `shared/quotation.ts` (the sales order's lines too), and the SCORO
  import's `quote_name`. `upperText` leaves a character whose capital is
  not one Latin-1 character as typed ('µ' — the PDF fonts are WinAnsi, the
  rule `caps()` keeps); `web/src/lib/caps.ts` is its copy, pinned equal by
  verify-sales. Nothing on file is rewritten: an old quotation's name and
  lines take capitals the next time they are saved.
- **A line is ONE row, as SCORO edits it** (2026-10-02): Group | Product and
  description | Quantity and unit | Unit price | Amount (with-VAT under) |
  Cost and provider info (toggles and provider, then notes beside the unit
  cost) | Margin. **The product is three boxes** (2026-10-08, the owner's
  call): Brand, Product type and Part number — `QuotationItem.brand`,
  `productType`, `partNumber` (and the same three on `SalesOrderLine`,
  copied at booking) — and `title` is their sentence, "SCHNEIDER ELECTRIC,
  CIRCUIT BREAKER, EZC100H3030", empty parts left out: `productTitle()` in
  `shared/quotation.ts`, the one writer, mirrored by `productSentence()` in
  `editorParts.tsx`; every reader of a line (the PDFs, the quotation page,
  search, the suggestions) keeps reading `title`. A line typed before the
  boxes keeps its title and shows it in Product type. `ProductCells` in
  `editorParts.tsx` is the cell for both editors: Brand and Product type
  offer what was used before (`GET /quotations/suggest/fields?field=&q=&
  brand=` — a type under its brand first; Brand also the partners' brands
  and the groups'), Part number offers past lines and item-master part
  numbers (`/quotations/suggest` matches any of the three) and a pick fills
  all three with the description, unit and price (`partsFromSuggestion`). Every column but the product has a fixed width, so the
  product takes what is left; narrower than the table's minimum, the table
  scrolls inside its card. Never split a line's cost onto a row of its own.
  Labels and values share one size (`--fs-md`) on both pages. The quotation
  page has no Margin card — the cost panel beside the totals says it. **A
  line with no provider says nothing about it** (2026-10-08, the owner's
  call): no "No provider named" caption in the editor's cost cell nor under
  a line on the quotation page; the cost panel's third row is "Unassigned
  cost", shown only while there is some. **The product column's head is
  "Brand | Prod. | Part No."** and the description is a placeholder in its
  box, not a word in the head (2026-10-09, the owner's call, to squeeze the
  table; the table's minimum is 90rem). **The cost cell is the owner's
  layout** (2026-10-09, his picture): the two toggles and the person or
  supplier on one line ("Who carries the cost" while none is named), then
  the **unit cost beside the total cost**, each captioned, then Notes.
  Either cost box may be typed: a typed total sets the unit cost to
  total ÷ quantity to the centavo (`CostCell` keeps the typed total while
  the box has focus and shows the derived one after); only the unit cost
  is sent and the server derives the amount, as before.
  **A supplier not on file** (2026-10-13, the owner's call): once the
  provider lookup has answered for what is typed, the menu ends with
  "add “X” as a new supplier" for a `gchain.suppliers.create` holder (the
  ordinary `POST /suppliers { name }`, then picked — the seed gives the
  right to sales, sales managers, team leaders and industry specialists),
  else "keep “X” as a note on this line", which writes `Supplier: X` into
  the line's cost note (`withSupplierNote()`, `web/src/lib/supplierNote.ts`,
  the SCORO import's words) and adds nothing to the master; "could not be
  listed" when the lookup failed — SupplierPicker's rules, in
  `ProviderLookup` (`editorParts.tsx`), so the sales order editor has it
  too.

## Quotation groups (2026-10-06; required since 2026-10-08)

- **`QuotationGroup` is a list, not a reference.** A line keeps its group
  as text (`QuotationItem.group`); the master (Admin › Categories ›
  Quotation groups, `/api/reference/quotation-groups`, `admin.categories.*`
  to change, anyone signed in to read) is what the editor's Group
  **dropdown** offers (active ones) and what "By group" names. `key` is the
  name trimmed, single-spaced and lower-cased: one group per spelling.
  Renaming a group never rewrites a saved line.
- **A group can be deleted, and its lines go to OTHERS** (2026-10-11, the
  owner's call: "allow me to delete also the group in the category").
  `deleteGroup(tx, group)` in `shared/quotationGroups.ts` moves every
  quotation line and sales order line filed under it — any spelling, by
  `groupKey` — to `FALLBACK_GROUP` (OTHERS), deletes the row and records
  its key in the `quotationGroups.deleted` Setting, so `seedOwnerGroups()`
  never brings one of the owner's twelve back; adding a group of that name
  again clears the mark. OTHERS itself cannot be deleted (the route and
  the Categories card both say why). The question in the modal says how
  many lines will move; the audit row says how many did.
- **Every priced line names its group** (2026-10-08, the owner's call: "it
  should be selected or else the quotation cannot be proceeded"). The
  editor refuses to save a line without one — a `<select>` of the master,
  and since 2026-10-11 ("don't proceed save of quotation if the group are
  not selected") a group NOT on the list is refused too (`groupProblem()`
  in `editorParts.tsx`, both editors; the line's old group stays visible
  as "— not on the list" so the person sees what to change). **The API
  refuses the save as well**: `checkLine()` in `routes/sales.ts` answers
  "Line N: Choose a product group" for a priced line with none, on `POST
  /quotations` and `PUT …/lines`, before a number is issued. Submit for
  approval (quotation and sales order) still refuses a priced line without
  a group — the gate for a quotation filled another way (from a costing),
  and `rememberGroups` still adds a group an API caller names.
- **A group carries what it covers and a brand** (`description`, `brand`):
  the description is the dropdown's hint under the choice; picking a group
  fills an empty Brand box with its brand. `OWNER_GROUPS` in
  `shared/quotationGroups.ts` are the owner's twelve — OMEGA AIR …
  HORIBA, each with its line of business and its name as brand, then
  GRUNTECHNOLOGY, GRUNTECH SERVICES and OTHERS with none — seeded in his
  order by `seedOwnerGroups()` on every deploy: a group already on file is
  kept, and only what is blank on it (description, brand, a sort order of
  0) is filled. An administrator's spelling or wording is never overwritten.
  **CONSUMABLES** joined them on 2026-11-27 (the owner's call, for the
  warehouse's item groups), just before OTHERS: no brand, added by the seed
  where missing, on the quotation editor's list as well as Inventory's.
- **Every save that writes a line calls `rememberGroups(tx, names)`**
  (`shared/quotationGroups.ts`) — create with lines and replace lines
  (the single-line add/edit/delete routes went on 2026-10-10: nothing
  called them) — so a group typed on a quotation joins the master with
  nobody filing it first. `createMany … skipDuplicates`: an administrator's
  spelling or a deactivated group is never overwritten. The seed's
  `seedQuotationGroups()` adds the groups lines already use.
- **"By group" in Sales Analytics splits each quotation's value across its
  value revision's groups in proportion to the line amounts**
  (`groupShares()` in `shared/pipeline.ts`, exact in centavos, remainder on
  the largest share; subheadings left out; no priced line → "No group"), so
  the table adds up to the report's own quoted and won figures —
  verify-insights asserts both. Every active group is listed, even at zero;
  "No group" is last. The pipeline CSV appends a Groups column. Verify
  scripts tag their test groups (`ZZSALES …`) and delete them by `key`.

## Approval by who prepared it (2026-10-11; one route since 2026-10-12; six documents since 2026-10-13)

The owner's routing sheets ("APPROVAL ROUTER — SALES ORDER AND QUOTATION", then
`APPROVAL_ROUTE.xlsx` for six documents).

### ROLE_REV1 — roles, not positions; the highest role is the title (2026-10-19)

The owner's `ROLE_REV1.xlsx` and `organizational_chart_roles.pptx`: "remove the
position in the setting, a person can hold multiple roles, but the documents show
the highest role"; KAT's Technical Manager and Aftermarket Manager shared with
GIB, UIT and HIT's until KAT hires; a Warehouse Supervisor over Local and
Import with Warehouse Staff under them; six roles at most; "keep plantilla
count by role, both check".

- **`applyRoleRev1()`** (`shared/roleRev1.ts`, the seed after the chart's
  roles, once, `seed.roleRev1_20261019`): the roles of `ROLE_REV1` by key,
  name and LEVEL (`Role.rank`, 1 the CEO / President; `sortOrder` breaks a
  tie). Renamed in place, keys kept (the engine reads them): Aftermarket
  Manager (`service_manager`), Technician, Account Payable Officer
  (`finance`), Accountant, HR Officer, Design Supervisor / Specialist.
  New, their rights COPIED from the nearest old role (trim them in Admin ›
  Roles): Local / Import Purchaser, Warehouse Staff, Credit and Collection
  Officer, Liaison Officer, HR Manager, HR Clerk, Office Manager, Office
  Admin, Admin Staff, Marketing Officer, Design Manager. Welder and
  Electrician go to Project Support, Collection to Credit and Collection
  (`SUCCESSOR_REV1`) — holders and route steps moved first, then deleted.
  Everyone keeps their roles under the new names; Back Support and its
  "Supports teams" stay as they were.
- **The title is the highest role** — `titleFromRoles()` (lowest rank;
  EVERY role at that level, joined " / " in the chart's order — 2026-10-19,
  the owner's call: Dina's "Finance Manager / Purchasing Manager (Local)";
  the seed refreshes every title on each deploy), written onto `User.position` and the employee's `position` by
  `refreshUserTitle()` after every role change (PATCH /users, a login made,
  a role renamed or re-levelled). The Position box is gone from Admin ›
  Users and the employee form (a read-only Title; an employee with no
  login keeps a typed one); every paper and list printing a position
  prints it. The Plantilla stays as HEADCOUNT BY ROLE: `Position.roleId`
  ("Counts the role"), a slot per REV1 role, filled = the role's active
  holders (`filledByPosition`).
- **No cap on roles since 2026-10-19** (the owner's call: "don't limit the role for 6"; `MAX_ROLES` is 1000, the box counts without a limit). Before: **Six roles at most** (`MAX_ROLES`): PATCH /users, a login made from the
  employee record and `--roles-by-name` refuse a seventh (`tooManyRoles`);
  Admin › Users shows "Roles — n of 6", a "More than 6 roles" card and
  `?roles=over` for anyone over it from before.
- **Team managers** (`TeamPost`, team × role key, OWN | SHARED | PEOPLE;
  `shared/teamPosts.ts`; Admin › Categories › Team managers, `GET/PUT
  /reference/team-posts`): `teamPostHolders()` is read by the engine FIRST
  for Team Leader, Technical Manager, Sales Manager and Aftermarket Manager
  steps (ROLE, the team-first SUPERVISOR and the PROJECT_MANAGER fallback),
  and `holdsStep` counts them. The seed shared KAT's Technical Manager and
  Aftermarket Manager from GIB, UIT and HIT once
  (`seed.teamPosts20261019`). **When KAT hires one**: give them the role
  with Team = KAT, then set KAT's post back to "Its own team".
- **"Both check"**: `ApprovalStep.alsoRoleIds` works on a ROLE step too —
  the holders of either role decide it, and `holdsStep` counts both. The
  reimbursement's and cash advance's step 3 is "Checking (Account Payable /
  Credit and Collection)": `finance` with `credit_collection` beside it.

### The role hierarchy and the level labels (2026-10-19)

The owner's call: "sometimes I need both view team and view own" and "a
Hierarchy setting where I can edit report to, based on role only". The
matrix's levels already include the ones under them, so the selects now SAY
so: `LEVEL_LABELS` (both copies) read "Own", "Own + Team", "Own + Team +
All". **`Role.reportsToRoleId`** (self-relation, SetNull) is edited on Admin
› Roles › **Hierarchy** (`?view=hierarchy`, `pages/admin/RoleHierarchy.tsx`;
`PUT /roles/hierarchy`, `admin.roles.edit_all`, a cycle a 400, one audit row
per role changed). "Apply to people" (`POST /roles/hierarchy/apply`,
`admin.users.edit_all`; a dry run unless `?apply=true`) writes each active
login's "Reports to" from their highest role that has a parent: the parent
role's only holder, or the one on the same team; anyone it cannot decide is
listed and left alone; each move audited on the user. The engine still reads
`User.supervisorId` — the role hierarchy feeds it, never replaces it.
**A role may report to more than one** (2026-10-20, the owner's call: the
Warehouse Supervisor reports to both Purchasing Managers):
`Role.alsoReportsToRoleIds` ("Also reports to", a `TickPicker` on the
Hierarchy tab, in the same PUT and cycle check); "Apply to people" writes the
first parent only, since a person has one "Reports to" — but a SUPERVISOR
step that goes to the requester's "Reports to" ALSO goes to the active
holders of their roles' `alsoReportsToRoleIds` (`approversForStep`), so a
Warehouse Supervisor's documents reach both Purchasing Managers. The By-role
chart keeps the head's two sides: Industry Teams for a branch holding a
team-managing role (Team Leader, Technical / Sales / Aftermarket Manager —
`KEY_ROLES`), BOSS for every other — decided by the ROLE, never by its
holders' teams, so the CEO's Purchasing and Design Manager roles sit on BOSS. **The Organizational
Chart opens By role** (`RoleChart` in `OrgChart.tsx`, `GET /roles/chart`
behind Admin › Users' view right): each role's tile under its first parent
role, a tile per holder with picture and team, "Vacant" where nobody holds
it, "Also reports to …" naming the other parents; "By person" is the
"Reports to" chart as before.

### No departments; a hierarchy instead (2026-10-19)

The owner's call, after ROLE_REV1: "remove the department, create a
hierarchy" — department removed EVERYWHERE, and both hierarchies.

- **Department is retired from every screen, route, report and paper.**
  The `Department` table and the `departmentId` columns stay (nothing on
  file is deleted, and `applyOrgChart()`, once-marked history, still needs
  the rows on a fresh install — the seed keeps writing them), but nothing
  shows, edits, filters or groups by them: not Admin › Users (its column,
  filter, paper and the Details field), not the employee form, list or
  import, not the login mirror (`MIRRORED_LOGIN_FIELDS` lost it,
  `createLogin` takes none, `ResolvedUser` carries none), not the people
  pickers. **What grouped by department groups by TEAM** (`Employee.
  industryId`, "No team" last): `PersonSelect` / `PeoplePicker` (`/users/
  lookup` sends `team`, `personGroup()` in `components/People.tsx`; a
  caller's own `group` keeps its order), the money-out registers' Team
  column (`USER_TEAM_SELECT` / `teamOfUser()` in `shared/team.ts`, team
  only — it was "team, else department"), the borrower's slip, and the HR
  breakdowns (turnover, the HR dashboard, passports, people flow,
  evaluations, clearances). The Plantilla summary groups by role LEVEL.
  An Academy requirement stored with a department keeps matching but
  reads "Department (retired)" and can only be removed; new ones are
  everyone or a plantilla position.
- **The role hierarchy**: a role's level is `Role.rank`; `web/src/lib/
  roleLevels.ts` names the six (`levelLabel()`: Level 1 — Executive,
  2 — Heads, 3 — Managers and officers, 4 — Engineers, staff and clerks,
  5 — Leads and technicians, 6 — Support and skilled) and `rolesByLevel()`
  groups. Admin › Users' Access tab ticks roles under their level, and
  Admin › Roles lists its cards under their level; the role form's "Level
  on the chart" names them.
- **The Hierarchy Chart**: Admin › Users › **Hierarchy Chart** (`?view=
  hierarchy`; 2026-10-20, the owner's call: "the Roles › Hierarchy settings
  reflect — no name or person", "boxes like the org chart") — the
  Organizational Chart's By-role drawing with `rolesOnly`: a box per role
  (its level over its name, "Also reports to …" under it), the BOSS and
  Industry Teams sides, the zoom, and the roles with no parent and nothing
  under them wrapped under "Not placed in the hierarchy yet". No person is
  named; who holds a role is the Organizational Chart's.
- **Both charts read whole and move by hand** (2026-10-20, the owner's
  call: "maximize the area, allow grip to view all around"): a role
  chart's card keeps its words on one line (`.org-tree.is-roles`, its
  row items never narrower than their content — they had shrunk to a
  letter a line); the chart sits in a 78vh area that scrolls both ways and
  is DRAGGED with the pointer (a drag never opens the card it began on),
  with a Full screen button beside the zoom.
- **The Organizational Chart has two sides** (2026-10-19, the owner's
  call): under the head, **BOSS — Business and Operation Support
  Services** (the direct reports with no selling team) on the left and the
  **Industry Teams** (KAT, HIT, UIT, GIB, SIT, in that order) on the
  right, each under its own label. A card shows the title (every role at
  the highest level) and, under it, every OTHER role the person holds as a
  chip, the managing ones (Team Leader, Technical Manager, Sales Manager,
  Aftermarket Manager) marked first — so who is a team's Technical Manager
  or Sales Manager reads off the chart. **Since the same day's second call
  ("scatter their picture per role so what is lacking is plain"): a card
  per ROLE**, the holder's picture and team code on each, a person's tiles
  boxed together (the box is what reports to their manager), and on each
  team head's branch a dashed red "Vacant" tile for every managing role
  (Team Leader, Technical Manager, Sales Manager, Aftermarket Manager)
  nobody on that team holds. The Back Support and shared-manager lines are
  gone from the chart. **And the same day's third** ("maximize space; the top only
  the CEO role; show the whole chart, add zoom"): a person's tiles sit two
  to a row, the head shows only their highest role and every other role
  they hold is drawn where it is worked (a managing role on their team's
  branch, filling its vacancy; the rest on the BOSS side), and the chart
  opens fitted to the card's width (CSS `zoom`) with −, +, Fit and 100%.

### The organisation chart of 2026-10-17 — one approver, a hidden stand-in, the requester's follow-up

The owner's `organizational_chart_executive_3.pptx` and `ROLE.xlsx`
(`docs/notes/P-org-chart-2026-10-17.md`, with his eight answers), and his
rule: "on approval their manager should not appear as OR … if the
purchasing officer is absent, the purchasing manager can approve, but don't
show them initially; the requestor can raise a follow-up to the purchasing
manager."

- **The chart is data, applied ONCE**: `ORG_CHART` in `shared/orgChart.ts`
  (sixty people — name, the live login's email, team or department, the
  teams they back-support, who they report to, their titles) and
  `applyOrgChart()`, run by the seed and marked `seed.orgChart20261017`:
  every login's roles RESET to its titles' (`TITLE_ROLES`, plus Employee,
  plus Supervisor for anyone with a direct report), "Reports to", team
  (`Employee.industryId`; department staff have none), department (the five
  chart departments SCF, ACC, MKT, DSN, CCD seeded beside the old eight),
  position and Supports teams (Dina SIT, Karen KAT, Mylin UIT, Joy GIB,
  Wenchie HIT), audited per person; a person with no login becomes an
  EMPLOYEE record (position, team or department) for the owner to invite
  from the record — a "Reports to" waits until the login exists (the line
  lives on `User`). A login not on the chart (Jhon Russel Balicas, Julian
  Gasiong, the administrator) is untouched. `npx tsx scripts/org-chart.ts`
  is the dry run (`--apply`, `--force`). The four ambiguous lines are the
  first named (Reagan and Rey → Rolando; HIT's crew → Reagan; Arnel →
  Renielle). `grantSupervisorRole()` (every deploy, offered once per login
  in `seed.supervisorOffered`) gives Supervisor to anyone with a report.
- **Titles → roles**: CEO / President `ceo`+`executive`; Team Leader,
  Technical Manager, Sales Manager, Service Manager their roles (the same
  four men on HIT, UIT, GIB, SIT; KAT has a Team Leader only); Sales
  Engineer = `industry_specialist` (RENAMED "Sales Engineer"); Project
  Engineer; **Project Lead** (new `project_lead`: the project to read,
  progress reports, requisitions, drawing and budget requests of their
  own); Welder, Electrician, Project Support and Service Technician are
  POSITIONS with the `employee` role alone; Purchasing Officer =
  `procurement` (RENAMED "Purchasing Officer") + `back_support` — the three
  officers ARE their teams' Back Support; Finance Officer, Finance Clerk
  and Collection all `finance` (RENAMED "Finance Officer"; any of the four
  is "Checking", the owner's call); Warehouse Officer `warehouse` +
  `warehouse_supervisor`; Accounting Manager / Officer / Clerk
  `accounting`; Marketing Manager / Assistant new `marketing` (the sales
  side to read, leads, calendar, no approvals); HR Officer `hr` (one
  holder); CAD Supervisor / Operator `designer_lead` / `designer` (RENAMED
  "CAD Supervisor" / "CAD Operator"); Cost Controller.
- **Purchasing Manager, Local and Importation**: `purchasing_manager`
  (Dina) and the new `purchasing_manager_import` (Carter).
  `IMPORTATION_ROLES` in `shared/approvals.ts` is the twin map; a ROLE
  step naming the local role goes to the twin's holders when the request
  is an importation (`ApprovalRequest.importation`, set at submit from the
  document: a purchase order or incoming report with no VAT —
  `SubmitInput.importation`), and to the local manager when nobody holds
  the twin. `holdsStep` reads the same, so Carter's own importation order
  is signed at submit. Never both: one name on the paper and the panel.
- **No "A or B" on any step**: the ORs came from roles handed out
  wholesale (fourteen HR holders, Dina and Karen with twenty roles each),
  never from the stand-in, which `namedApprovers` never lists. After the
  reset every step names one person; `service_manager` joined
  `OWN_TEAM_ROLES` (the service reports go to the requester's team's
  Service Manager), and "Management approval" on the commissioning
  report, the supplier bill ≥ ₱50,000 and the evaluation is the CEO /
  President (`ceo`), corrected in place through `previously` — which now
  takes several earlier shapes (`SeedStep[][]`).
- **"Always the Team Leader"** (the owner's call): a SUPERVISOR step
  naming a `TEAM_FIRST_ROLES` role (`team_leader`) goes to that role's
  holders on the requester's own TEAM before their "Reports to"
  (`teamFirstHolders`) — a welder reports to a Project Lead and an engineer
  to the Technical Manager, and their documents still go to the team's
  leader; a requester with no team (department staff) and a team with no
  leader keep the "Reports to"; a step naming no role (leave, overtime)
  stays the direct superior's. **Unless the "Reports to" is a manager**
  (2026-11-19, the owner's call: Filipina, HR Officer on KAT, reports to the
  HR Manager and her claim went to KAT's Team Leader): a "Reports to" holding
  any role at the step role's level or higher (`Role.rank`; Team Leader is
  level 2 on live, beside the department managers) decides it —
  `managerAtLevelOf()` in `shared/approvals.ts`. Crew reporting to a Project
  Lead or an engineer still go to the team's leader; a document FOR another
  team (`ctx.teamId`) keeps that team's. The engine reads it live, so a
  request already waiting follows it.
- **The follow-up** (`followUp()` in `shared/approvals.ts`; `POST
  /approvals/:id/follow-up { note? }`; "Follow up" in the Approval panel
  for the requester while PENDING on a route with `standIns`, asked in the
  confirm bar with an optional note): the "Reports to" of EVERY approver of
  the open step is told (bell `approval.follow_up` and email where SMTP is
  set) and so is the approver; an `ApprovalFollowUp` row (request, step,
  by, `toIds`, note) and one SUBMITTED audit row; once per step per 24
  hours (`FOLLOW_UP_EVERY_MS`, a 409 saying when); a 400 naming the
  approver when nobody is above them, or on a route without stand-ins.
  From then on the manager is QUEUED (`pendingFor` adds a request followed
  up to them, `followedUpBy` on My Work and the launcher: "Followed up to
  you by …") and may decide it — `deciderFor` always could; the request
  itself never moves. `GET /approvals/history` carries `followUps` (to, by
  name) and `canFollowUp`; the route preview, the paper's "Pending" names
  and the step's approver list still name the approver alone.
  verify-foundation pins the queue before and after, the two bells, the
  once-a-day rule, the stand-in's decision after, the refusal without
  stand-ins, the team-first Team Leader and the importation twin.
- **Assign in Admin › Users what the chart leaves open**: a login for each
  employee record made (invite from the record), and their "Reports to"
  once it exists.

### The routing sheet of 2026-10-13 — six documents, one signature per person

The owner's `APPROVAL_ROUTE.xlsx` (`docs/notes/P-approval-routes-2026-10-13.md`):
every row of a block names the same approvals whoever prepared it, so each
document is ONE route (two where an amount band adds the CEO / President),
every one with `preparerSigns` and `standIns`:

| Document | Route | Retired |
|---|---|---|
| Quotation | Team Leader; CEO / President above ₱1,000,000 | — (unchanged) |
| Sales order | Team Leader › Back Support › Cost Controller › CEO / President | — (unchanged) |
| Costing | Technical Manager › Team Leader | "… team leader, CTG" |
| Purchase requisition | Technical Manager › Team Leader, no band | the ₱50,000 bands |
| Purchase order | Purchasing Manager; CEO / President above ₱100,000 | "… project manager then finance" |
| Budget request | Team Leader › Admin Back Support › Finance Manager; CEO / President above ₱100,000 | "… project manager then finance" |

"More than" is strict: ₱100,000.00 takes the shorter route (`minAmount`
100,000.01 on the longer one; verify-chain and verify-delivery pin the
edge). A Team Leader step is the preparer's "Reports to", else a Team
Leader on their team, else any (`leadersFor`); Back Support is team-scoped
(`supportersFor`). **A Technical Manager step goes to the Technical Manager
on the preparer's own team** (2026-10-13, the owner's report: Ivan's HIT
costing waited on every Technical Manager, where Ricardo alone handles
HIT): `OWN_TEAM_ROLES` in `shared/approvals.ts` (`technical_manager`) sends
a ROLE step naming it through `leadersFor` — the holders whose
`Employee.industryId` (the Team on Admin › Users) is the preparer's, else
every holder, never nobody. It covers the costing, the purchase requisition
and the Request for Approval alike, and reads live, so a request already
pending follows it. A Technical Manager with no Team is only ever the
fallback. Back Support follows the same rule, its "Supports teams"
ticks replacing the holder's own team (`supportersFor`).

- **Two new roles**, seeded from the role whose work they manage:
  `purchasing_manager` **Purchasing Manager** (Procurement's rights) and
  `finance_manager` **Finance Manager** (Finance's, plus raising budget
  requests). Procurement and Finance stay for the staff. **Assign both in
  Admin › Users** — until then purchase orders and budget requests stall
  at their steps, and `audit-workflows.ts` says so.
- **The preparers on the sheet can prepare**: Industry Specialist,
  Technical Manager and Team Leader raise purchase requisitions; Industry
  Specialist, Team Leader, Back Support and Finance Manager budget
  requests; Back Support purchase orders (with the requisitions, canvasses
  and suppliers it reads); a Technical Manager costings. Each approver
  reads what it signs (`*.view_all` on the Technical Manager, Team Leader
  and Back Support roles), so the Approval panel on the document is
  reachable. The never-offered rule carries every pair to the live install.
  `audit-workflows.ts` knows the new typical requesters.
- **One signature per person — the approver's turn** (the owner's call:
  "the time stamp of the same employee with multiple roles … make it
  uniform, just like on the quotation and sales order"). The preparer's
  rule of 2026-10-12 signs at submit; this is its other half, in `act()`:
  on a route with `preparerSigns`, an Approve also signs every LATER
  unsigned step the decider may decide in their own right
  (`approversForStep`), in turn or out of it — a Team Leader who is also
  Finance Manager signs steps 1 and 3 of a budget request while Back
  Support's step 2 still waits — each an `ApprovalAction` with
  `coSignedWith` (the sequence pressed) and the SAME `actedAt`, one
  APPROVED audit row each ("Finance Manager — Maria Santos, signed with
  Team Leader (holds both)"). `currentSequence` moves to the first step
  still unsigned; none left settles it through the same subscribers.
  Never as a stand-in (a stand-in signs only the step they stood in for),
  never on a return or a rejection, never on a route without
  `preparerSigns` — a supervisor who is also HR is still asked as HR. A
  co-signed step is never queued or told. `ApprovalSlot.coSigned` marks
  it, so every paper prints one name with one timestamp; the Approval
  panel reads "<name> · signed with <step> · <when>". Admin › Approval
  Workflows calls the switch **"One signature per person"**. The purchase
  request's, purchase order's and budget request's (and cash advance's)
  first slot now prints `preparedAt(slots) ?? createdAt`, as the
  quotation's, the sales order's and the costing's do.
- **The quotation's paper prints each person ONCE** (2026-10-13, the
  owner's call: "if the creator name appears on Team Leader and CEO /
  President, make it appear in the print out as Prepared by only … one
  name only; only show the Team Leader"). `onePerPerson(slots,
  preparerId)` in `shared/approvals.ts` (slots carry the signer's
  `userId`) drops a slot signed by somebody already on the paper — the
  author's own steps are their Prepared by, an approver's co-signed steps
  their first signature — and an open step somebody already on it may
  sign (they will co-sign it). Only the paper changes: the request keeps
  every signature and the Approval panel every step. The quotation's
  `quotationPrintData()` alone applies it; the sales order, costing and
  the rest still print a slot per step.
- **Several roles on one person** needed nothing else: every step is
  judged by every role held, at submit (`heldSequences`), at eligibility
  (`approversForStep`, `deciderFor`) and in the team fallbacks.

### The routing sheet of 2026-10-12 — what holds now

The owner's updated sheet gives EVERY preparer (CEO / President, Team
Leader, Industry Specialist) the same route: **Quotation** — Team Leader,
and the CEO / President too over ₱1,000,000; **Sales order** — Team Leader,
Back Support (its step's name since the owner's slide of the same day,
corrected in place through `previously`), Cost Controller, CEO / President. The four routes keyed
to a preparer's role (below, 2026-10-11) are in the seed's RETIRED list;
`requesterRoleId`, `pickWorkflow`'s preparer logic and the "Prepared by"
field stay as data an administrator may still use. Three rules came with it:

- **The preparer signs the steps they hold, at submit, with the Prepared-by
  timestamp** ("if a person holds the Team Leader, Technical Manager, they
  appear the time stamp as one … the CEO … may create a quotation or sales
  order, while on the last approval he will also approve").
  `ApprovalWorkflow.preparerSigns` turns it on per route — seeded on the two
  quotation routes, the sales order route and the costing route, once
  (`seed.preparerSignsApplied`; an administrator who unticks it keeps it
  unticked) — and NEVER engine-wide: a leave request or an expense claim
  must not be signed by the HR or finance person who filed it. A step is
  HELD (`holdsStep()` in `shared/approvals.ts`) when the requester holds the
  role it names — a ROLE step's, or a SUPERVISOR step's fallback ("Team
  Leader" is the `team_leader` role, whoever the preparer reports to) — or
  is the person a USER step names; never a PROJECT_MANAGER or HR step.
  `submitForApproval` writes, in the request's own transaction, one
  `ApprovalAction { action: APPROVED, selfSigned: true, actedAt:
  request.createdAt }` per held step, one APPROVED audit row each ("Team
  Leader — Maria Santos, signed at submit (holds the step)"), and sets
  `currentSequence` to the first step NOT held; every step held is approved
  on submit (closed at that instant, settled through the same
  subscribers). `act()` passes over a signed step when it moves on (the
  CEO's own sales order settles on the Cost Controller's signature), and
  rule 3 is untouched: nobody presses Approve on their own document.
  **One timestamp**: `ApprovalSlot.selfSigned` marks such a slot, and
  `preparedAt(slots)` is what "Prepared by" prints when there is one — the
  quotation's, the sales order's and the costing's paper — so the two
  signatures read the same instant; a draft's preview carries none and
  keeps the document's own date. The route preview marks a held step
  (`held`; `routePreview`, `routeBrief`), so "Submit for approval sends it
  to …" says "You — signed when you submit" (`previewSteps()` in
  `components/ApprovalStepper.tsx`, both pages), and where every step is
  the preparer's: "No one else's approval needed — you hold Team Leader".
  The Approval panel reads "Carter Gasiong · signed on submitting · …".
- **A manager may stand in, unseen** ("in the event that the approver
  cannot approve, the manager or the person they report to can approve …
  don't show them in the approval"). `ApprovalWorkflow.standIns`, seeded
  on the same four routes. `deciderFor(request, step, userId)` is the ONE
  test `act()` and the panel's `canAct` both apply: never the requester; an
  eligible approver; on a `standIns` route the "Reports to" of an eligible
  approver (one level up), recorded as `ApprovalAction.onBehalfOfId`; else
  a super admin. A stand-in is never listed (`namedApprovers`,
  `historyFor`, the PDF's assigned names), never queued (`pendingFor`) and
  never told — the document's own Approval panel is where they find the
  buttons. Their decision is in their own name: the audit row says
  "(standing in for …)", the panel "<name>, for <approver>", the paper
  prints who really signed. **The read door**: a stand-in may hold no
  right to the module, so the quotation, sales order and costing record
  and PDF routes take `requireAnyOrDecider` (`auth/middleware.ts`) and let
  in, through `mayDecide()`, whoever may decide the document's OPEN
  request — only while it waits on them (decided, it is a 403 again).
- **A Team Leader step's fallback is the preparer's TEAM's leader**: a
  SUPERVISOR step naming a role, for a requester with no "Reports to",
  goes to `leadersFor()` — the role's holders on the requester's team
  (`Employee.industryId`), else every holder (never nobody; the requester
  never counts as the team's leader). The CEO on SIT goes to SIT's Team
  Leader, not to every one. The costing's Team Leader step now falls back
  to `team_leader` too (it was `sales_manager`), through `previously`.

Admin › Approval Workflows has both switches ("The preparer signs the steps
they hold", "A manager may stand in"), each kept when a PUT leaves it out;
`audit-workflows.ts` no longer reports a step routed to the raising role on
a `preparerSigns` route, and knows Industry Specialists, Team Leaders and
the CEO raise quotations and sales orders. verify-foundation (16) and
verify-sales (22) pin it: the held step, its instant, the one timestamp on
the quotation and the order paper, the CEO's quotation and order, the
stand-in's door, queue, bell and trail, and both switches off.

### As built on 2026-10-11 (the keyed routes, now retired)

- **`ApprovalWorkflow.requesterRoleId`** ("Prepared by" in Admin › Approval
  Workflows; `onDelete: Restrict`). `pickWorkflow(type, amount, { option,
  requesterId })` reads the requester's roles: a route keyed to one of them
  beats the general route (null); among several keyed routes the SHORTEST
  wins — the senior role's (the owner's call: a CEO who is also a Team
  Leader takes the CEO's); then the narrowest amount band. Every caller
  that previews or submits passes the requester (`routePreview`,
  `submitForApproval`, the sales order's GET and Issue guard). A
  general route still needs a step; **a role's route with NO steps
  approves on submit**: `submitForApproval` writes the request APPROVED,
  audits "Approved on submit", and runs the same `onApprovalSettled`
  subscribers a last signature reaches — the quotation's page says "No
  approval needed — Submit for approval approves it at once" and its paper
  prints Prepared by alone.
- **Three new roles** (seeded, then edited in Admin › Roles): `ceo` **CEO /
  President** (the owner's call: its own role, apart from Executive, which
  stays the read-everything role and the CEO step of every OTHER route;
  starts from Executive's rights plus raising quotations and sales orders),
  `team_leader` **Team Leader** (the sales manager's rights) and
  `industry_specialist` **Industry Specialist** (the sales role's).
  Admin Back Support (`back_support`) and Cost Controller are reused.
- **Quotation**: CEO / President — no approval; Team Leader — CEO /
  President; anyone else — Team Leader (SUPERVISOR, falling back to the
  `team_leader` role), and over ₱1,000,000 the CEO / President too, a fixed
  step: "Quotation — sales manager" and the "Add the CEO as approver"
  option are RETIRED. **Sales order**: CEO / President — Admin Back
  Support, Cost Controller; Team Leader — the same, then CEO / President;
  anyone else — Team Leader, Admin Back Support, Cost Controller, CEO /
  President (the general route, corrected in place through `previously`).
- **Back Support decides for the TEAMS it supports** (2026-10-12, the
  owner's call: "in admin back support, even they are reporting to
  specific manager, allow me to set where they support in back admin").
  `UserSupportTeam` (user × Industry/team), set as "Supports teams (Back
  Support)" on Admin › Users' Access tab when the role is ticked (`PATCH
  /users/:id { supportTeamIds }`, an unknown team a 400, audited with the
  user). A ROLE step whose role is in `TEAM_SCOPED_ROLES`
  (`shared/approvals.ts`, `back_support` only) goes through
  `supportersFor()`: the holders handling the PREPARER's team
  (`Employee.industryId`), else every holder — a document never stalls for
  want of a supporter. "Reports to" is untouched by it. **Since 2026-10-13
  (the owner's call: "apply the same team rule to Back Support") a holder
  with nothing ticked handles their OWN team** (their Team on Admin ›
  Users), the Technical Manager's rule — no longer every team; ticked
  teams replace their own. (The org chart drew it as dashed lines for a
  day; the owner had them removed on 2026-10-19.)
- **A person's TEAM is picked on Admin › Users too** (2026-10-12, the
  owner's call: "on users edit allow selection of Team, particularly in
  Team Leader Role and sales to categorize their quotation and sales order
  by team"). The Details tab's "Team" select writes `teamId` through
  `PATCH /users/:id` onto the linked EMPLOYEE's `industryId` — the one
  place a team lives (`shared/team.ts`), so the quotation, lead and sales
  order lists' team cards, the Team view and the forecast follow it with
  nothing else changed. An unknown or switched-off team is a 400; a login
  with no employee record cannot keep one (the select is disabled and the
  PATCH says so); a change audits an `employee` UPDATED row. The user list
  has a Team column.
- **The team is picked on the quotation itself, the author's by default**
  (2026-10-12, the owner's call: "allow sales to pick the team on the
  quotation itself, but make it default by their team"). The editor's
  "Team" select (beside Currency) starts on the author's team —
  `/next-number` sends `ownerTeamId` and `teams`, and follows a change of
  author until somebody picks — and `POST /quotations` STORES
  `Quotation.teamId`: the one picked (`pickedTeam()`: active, else a 400)
  or the author's own (`teamOf(ownerId)`), so a quotation keeps the team
  it was raised under when its author later moves. `PATCH` takes `teamId`
  at any stage (a category, not a figure; null goes back to following the
  author's) and writes its own audit row ("… team: KAT → HIT"). The rule
  stays `quotationTeamWhere()` / `quotationTeamOf()` — the stored team,
  else the author's. **A sales order counts under its QUOTATION's team**:
  `salesOrderListWhere`'s Team view, its summary's team cards and "My
  team" read `quotation: quotationTeamWhere(…)` / `quotationTeamOf(o.
  quotation)`, never the order's own author's team. **Old quotations take
  their author's team** (2026-10-12, the owner's call: "set the team of old
  quotations to the author's team"): `fillQuotationTeams()` in
  `shared/team.ts`, run by the seed on EVERY deploy, fills `teamId` on a
  quotation that has none from its author's `Employee.industryId` — never
  touching a picked team or an import tag, claimed on `teamId: null`, one
  audit row per team (`quotation` / `list`); an author with no team leaves
  theirs open until one is set, and the next deploy fills them then.
- **A role you made can be deleted** (2026-10-12, the owner's call: "allow
  me also to delete role created"): `DELETE /roles/:id`
  (`admin.roles.delete`, the Delete in the role modal's foot) takes it off
  everybody holding it in the same transaction — the question says how
  many — and audits who lost it. Refused: a seeded (`isSystem`) role, which
  the seed would make again and its routes name (the modal says so), a
  role any approval route still names, as a step or as "Prepared by" — the
  400 names the routes, because deleting it would leave a step routing to
  nobody — and, since 2026-10-18, a role whose KEY the engine reads
  (`ENGINE_ROLE_KEYS` in `shared/rolesClear.ts`: rename or empty it instead).
- **Every role was EMPTIED once, and the roles are the owner's**
  (2026-10-18, the owner's call: "delete all roles, I will create the roles
  later"; his choice between deleting the rows and emptying them: empty).
  `clearRoles()` in `shared/rolesClear.ts`, the seed's LAST step, marked
  `seed.rolesCleared20261018`: every permission off every role, every role
  off every person ("Supports teams" and the overrides stay — they are the
  person's), the built-in mark (`isSystem`) lifted from all, the ROWS kept
  so the 47 routes keep their steps and the keys the engine reads keep
  their meaning — `team_leader` (team-first), `technical_manager` and
  `service_manager` (own team), `back_support` (supports teams),
  `purchasing_manager` / `purchasing_manager_import`, `hr` (the HR approver
  type), `ceo`, `executive`, `employee` (every new login),
  `supervisor` (every boss), `warehouse_supervisor` — whatever the owner
  calls them; the New role form's Key hint lists them. **From then on the
  seed neither recreates a role nor offers it a permission**: the role
  definitions moved to `src/shared/roleSeeds.ts` (`ROLE_SEEDS`,
  `roleSeedPermissionKeys`) and the seed's loop runs only while the mark is
  absent (a fresh install gets the 29 and has them emptied in the same
  run). Only the super admin can open anything until the owner builds and
  assigns his roles (sign in as `gcore@gruntechnology.com`). **A verify
  script never leans on what the install's roles hold**: `rolesLike(prefix,
  keys)` in `scripts/lib/roles.ts` gives a test user the real role (its
  KEY, for the engine) AND a throwaway `<prefix>like_<key>` role carrying
  the seed definition's rights, refilled each run and deleted by the
  script's cleanup — every `makeUser` that took seeded keys goes through it.
  **The chart's titles reach the owner's roles BY NAME**: `npx tsx
  scripts/org-chart.ts --roles-by-name` (dry run; `--apply` writes)
  matches each title on `ORG_CHART` ("Team Leader", "Purchasing Officer",
  "Employee" …) to a role of that name, case- and space-blind, ADDS it to
  each person with a login (never removes one), lists the titles with no
  role of that name and the people with no login, audits per login and is
  never marked — run it again as the roles grow (`applyChartRolesByName()`
  in `shared/orgChart.ts`). verify-foundation pins the engine keys (each
  read in the API's source, each role on file), no built-in role once the
  mark is down, and the numbers' clearing mark.
- **Then every role was REPLACED by the chart's titles** (2026-10-18, the
  owner's call, after Admin › Roles refused to delete "Executive /
  Management": "delete all and create all from the list of roles I sent
  from the organizational chart; I'll edit their access per role later").
  `replaceRolesWithChart()` in `shared/rolesFromChart.ts`, run by the seed
  after the emptying, ONCE (`seed.rolesFromChart20261018`): one role per
  title on the chart (`CHART_ROLES`, thirty: CEO / President, Team Leader,
  Technical Manager, Sales Manager, Service Manager, Sales Engineer,
  Project Engineer, Project Lead, Welder, Electrician, Project Support,
  Service Engineer, Service Technician, both Purchasing Managers,
  Purchasing Officer, Finance Manager / Officer / Clerk, Collection,
  Warehouse Officer, Accounting Manager / Officer / Clerk, Marketing
  Manager / Assistant, Human Resources Officer, CAD Supervisor / Operator,
  Cost Controller), EMPTY of rights. A title the engine reads by key keeps
  the key on its renamed row — Purchasing Officer is `back_support` (the
  chart's officers ARE their teams' Back Support), Warehouse Officer
  `warehouse_supervisor`, Finance Officer `finance` (so "Checking" is the
  Finance Officer alone now; Finance Clerk and Collection are roles of
  their own), Human Resources Officer `hr`, Sales Engineer
  `industry_specialist`. Every other role is DELETED — Executive,
  Employee, Supervisor, Sales, Project Manager, Trainer, Warehouse,
  Procurement and any made since — after the steps naming one are pointed
  at its successor (`SUCCESSOR`: Executive → CEO / President, Project
  Manager → Technical Manager, Procurement → Purchasing Officer …), so no
  active step routes to nobody. Every role comes off every person, then
  each person on the chart with a login is given their titles' roles (by
  email, else name; audited); "Reports to", Supports teams and overrides
  stay. **What changed in code with it**: a project-manager step with no
  manager falls back to `ceo` (`PROJECT_MANAGER_FALLBACK_ROLE`, was
  `executive`); `ENGINE_ROLE_KEYS` no longer lists `executive`, `employee`
  or `supervisor` — a new login starts with no role (`defaultRoleIds()`
  finds no Employee), and `grantSupervisorRole()` finds no Supervisor;
  `rolesLike` makes the real role only for a chart key, so a verify run
  never puts a deleted role back; `--roles-by-name` no longer looks for
  "Employee". `TITLE_ROLES` stays as the 2026-10-17 history
  `applyOrgChart()` assigned.
- **Assign the roles in Admin › Users**: until somebody holds Team Leader
  (for anyone with no "Reports to") and CEO / President, those steps route
  to nobody and `audit-workflows.ts` says so.

## Sales orders (2026-10-07)

SCORO's "Create invoice", under its real name: the document that books a
quotation's work in operations (`/g-ops/sales-orders`, `gops.sales_orders.*`
OWNED, `routes/salesOrders.ts`, patterned on SCORO quote 8442 → invoices
4622 / 4622.1 and the owner's sample PDF).

- **Raised FROM a quotation only** — the quotation page's "Create Sales
  Order" panel (in the page, no dialog). **The panel offers one thing:
  "Transfer all details"** (2026-10-07, the owner's call, after a day with
  SCORO's line-by-line table): the order books what is left of every line
  of the VALUE revision (`valueRevision()`: approved, else latest), and the
  panel says how many lines and how much. A line booked in part is adjusted
  on the order itself, in the editor, and a later order books what is left.
  `POST /sales-orders` still takes `mode: lines` with `lines: [{ id,
  quantity }]`, `all` (what is left of every line) or `summary` (the
  selection, or what is left, as one line worth its net, with `bookedItems`
  saying which lines it books) — scripts and a future screen may use them.
  The quotation's Sales orders card has no button of its own: the action
  bar's is the one way. **The list's "+ New sales order"** (2026-10-09, the
  owner's call: "add also add button in sales order") asks which quotation
  the order books — the quotation list's own search, in the page
  (`PickQuotationPanel`, in the Append quote panel's dress) — and opens
  that quotation with its Create Sales Order panel already open
  (`/g-ops/quotations/:id?order=1`; `QuotationDetail` reads `?order=1`
  once). No second create path. **The editor has "+ Append quote"** too:
  the quotation editor's `AppendQuotePanel` and `linesFromItems` are
  exported for it; an appended line has no saved id, so it books nothing
  of the order's quotation.
- **Progress booking is `bookingFor()` in `shared/salesOrderBooking.ts`**
  — SCORO's "100% of available": a quotation line is booked by the live
  (not cancelled) orders' lines pointing at it (`SalesOrderLine.
  quotationItemId`) or by a summarised line's `bookedItems`; what is left is
  its quantity less that. `GET /sales-orders/booking?quotationId=` (above
  `/:id`) is the panel's figures; the create route reads the same inside its
  transaction and refuses more than is left ("Only 0.5 lot of … is left to
  book"), so two bookings of one line cannot both pass. A cancelled order
  gives its booking back; the editor's PUT carries a line's link when the
  line comes back with its `id` (new lines book nothing). The seed runs
  `linkLegacyBookings()` on every deploy: orders made before this link up
  to the quotation lines they match (product, price, unit), and a lone
  summarised line is marked as booking every line in full. Idempotent.
- **TEMPORARY: a sales order WITHOUT a quotation** (2026-11-08, the
  owner's call: "my team is adding sales orders from SCORO — a temporary
  access to enter a sales order without a quotation for this year"). Open
  until `DIRECT_ORDERS_UNTIL` (2026-12-31, Manila's day;
  `shared/directOrders.ts`), for any `gops.sales_orders.create` holder:
  "+ New sales order" › **Without a quotation…** asks the customer, what it
  is for, team, currency (rate), order date (never a day to come) and PO,
  and `POST /sales-orders/direct` makes in ONE transaction an empty DRAFT
  order and a STAND-IN quotation behind it — `Quotation.directOrder`,
  numbered `Q-<order number>` (no salesperson's series used) — or, typed
  by hand, **SCORO's own numbers** (the owner's call the same day):
  `orderNumber` for the order and `quotationNumber` for the stand-in, each
  letters, digits and . - / _ only, refused case-blind when G-CORE already
  holds it (a real quotation's number says to raise the order from it), a
  number fitting G-CORE's pattern raising its series (`setCounter` …
  `raise`) — WON on an
  APPROVED revision 0 (the SCORO import's precedent), the team picked or
  the creator's. The person adds the lines on the ordinary order editor;
  every `PUT /sales-orders/:id` runs `mirrorDirectQuotation()`, which copies
  the order's lines, discount and tax onto the stand-in and links each order
  line to its mirror, so the stand-in is worth the order and has nothing
  left to book. Deleting the order drops its stand-in (`dropStandIn`). The
  order goes for approval on its own route as any other. After the date the
  button is gone and the route refuses; orders made stay. Remove the door
  (the route, the panel, the constant) once the migration is done.
- **One quotation, one number family**: the first order takes the next
  `sales_order` number; every later one is `<base>.1`, `<base>.2`…
  (progress booking), computed inside the creating transaction
  (`nextOrderNumber`), so a refused order burns no number and two creates
  cannot share a suffix.
- **The money is the quotation's own arithmetic** (`quotationTotals`), and
  `recalcOrder()` is the only writer of its stored totals. Cost visibility
  is the quotation's rule (author, `edit_all`, or `gops.costing.view_all`);
  everybody else gets lines with the cost keys REMOVED server-side
  (`stripLineCost`), on the JSON and on the paper alike.
- **DRAFT → PENDING_APPROVAL → ISSUED (booked) → CANCELLED (reason
  kept)**. **Approval is the one engine, and the route is the owner's four
  signatures** (2026-10-08: "Sales (Create) › Team Leader › Back Support or
  Admin › Cost Controller › CEO or Executive"): ONE seeded `sales_order`
  workflow, "Sales Order — team leader, back support, cost controller,
  CEO" — step 1 a SUPERVISOR step named Team Leader (the salesperson's
  "Reports to", falling back to `sales_manager`, the quotation's rule),
  then ROLE `back_support` (**Back Support / Admin**, a seeded role), ROLE
  `cost_controller` (**Cost Controller**, seeded, holding
  `gops.costing.view_all` so the margin shows), then ROLE `executive`. No
  option any more: the CEO is a fixed step, so the "Add the CEO as
  approver" tick is gone from the order page. The two earlier routes are
  in the seed's RETIRED list (deactivated, history kept — the step count
  changed, which `previously` cannot update in place; an order pending on
  one finishes on it). **Assign the two new roles in Admin › Users**: until
  somebody holds them, orders stall at step 2 and `audit-workflows.ts`
  says so. `POST /:id/submit { optionId? }`
  claims DRAFT → PENDING_APPROVAL and calls `submitForApproval`; a refusal
  puts it back to DRAFT. `settleSalesOrder()` (exported, idempotent) claims
  PENDING_APPROVAL → ISSUED on approval — only once EVERY step has approved
  (verify-sales proves three signatures book nothing) — → DRAFT on
  rejection, and writes "… not applied" when a decision lands after a
  cancel. `POST /:id/withdraw`
  pulls it back to draft through `cancelOpenRequest`, as a quotation's
  revision is; cancelling a pending order withdraws its request in the same
  transaction. **Issue is refused while a route is active** (`pickWorkflow`)
  — deactivate the seeded workflow to issue without approval, as with the
  costing. `GET /:id` carries `needsApproval`, `approvalOptions` and
  `approvalRoutes` (names only), so the page shows "Submit for approval
  sends it to …" (the four, each by name) and the Approval panel
  (`DocumentApproval`, type `sales_order`). The PDF's sign-offs come from
  `approvalSlots` — Prepared by, then each step (Pending until it acts);
  Noted/Approved stay open only where no route exists. An issued order refuses the full save
  but still takes its release references (`PATCH`: SI/BS No., DR No.,
  payment method, reference); Reopen goes back to DRAFT; **Delete takes a
  draft or a cancelled order** (2026-10-07), never an issued or pending one.
  Editing is one PUT — header and lines together — and saved groups go
  through `rememberGroups`. **The editor is the quotation editor's**
  (2026-10-08, the owner's call): `SalesOrderEditor` in
  `pages/sales/SalesOrders.tsx` is built from `pages/sales/editorParts.tsx`
  — the `Line` shape, `moneyOf` / `linePayload`, `ProductInput`, `CostCell`
  (the person/building toggles and the provider lookup), `Static` — which
  the quotation editor imports too, so the two cannot
  drift: one card, labels beside values (`.qe-rows`), the contact beside the
  customer, the `qe-lines` table (group, product over description, quantity
  beside unit, price, amount with the with-VAT figure, cost and provider,
  margin), SCORO's Tax dropdown (`taxOptions` on `GET /sales-orders/:id`),
  the totals beside `CostPanelBlock`, Save at both ends, the Shell's Back
  line and `useUnsavedChanges` (rule 19). The PUT takes `providerUserId` / `providerSupplierId` per
  line (one or the other, checked to exist). Add a shared cell to
  `editorParts.tsx`, never to one editor. `audit-workflows.ts` knows sales and sales
  managers raise sales orders.
- **The list is the quotation list's layout** (2026-10-08): the status as
  a filter (`?status=`: Draft, Pending approval, Issued, Cancelled — the
  counts still come as `summary.tabCounts`), Filters (booked by,
  customer, order date range — a DATE, UTC-midnight edges — and Released: an
  SI or DR number filled in), Customer / PO / SI-DR / Margin columns (margin
  only where `canSeeOrderCost`), the printed list `GET /sales-orders/pdf`
  (above `/:id`, value never cost, audited, `?ids=` for Print selected) and
  tick boxes with Export / Print selected. `salesOrderListWhere()` is the one
  query for the rows, `salesOrderListSummary()` and the paper. **The summary
  cards' value is the BOOKED value** — orders still standing; a cancelled
  one is counted apart ("N cancelled, not counted"), never summed, as the
  quotation page's Booked figure. Mine for `edit_own`/`edit_all` holders,
  All for a reader (finance). No bulk status change: submitting, issuing and
  cancelling an order each have consequences of their own, and stay on the
  order's page.
- **The order shows NO discount — its lines carry it** (2026-10-12, the
  owner's slide: "don't reflect the discount and the approval always sits
  at the bottom of the document"; `docs/notes/P-sales-order-paper-
  2026-10-12.md`). `quotationTotals` (and its mirror) give every line
  `netAmount` — its share of `net`, the remainder on the largest line so
  the lines add up to `net` exactly (`spread()`) — `netMargin` (its share
  of `netOfTax` less its cost, so the lines add up to `cost.totalMargin`)
  and `netMarginPct`, and the panel `netMarginPct`, all TWO decimals
  (the owner's call: "always 2 decimal places"). The order's paper and
  its PAGE (`GET /sales-orders/:id` sends `netUnitPrice`, `netAmount`,
  `netMargin`, `netMarginPct` per line and `netOfTax`; `netUnitPrice()`
  in `routes/salesOrders.ts`) print the lines after the discount and the
  money as **Total price** (the sum after the discount, before VAT),
  **Total cost**, **Margin**, **VAT (12%)**, **VAT included** and **Margin
  (%)** (`16.29`) — never Subtotal, Discount or Sum without tax; a reader
  without cost rights gets the first, VAT and VAT included. The EDITOR
  keeps the list price and the discount box: that is where a discount is
  set. The quotation keeps its discount row everywhere — a customer is
  shown the discount; the booking record is not. On paper the money is
  the totals box's **grid** (`grid: true`, `perBand`, `bandGap` on the
  totals block in `shared/pdfDesign.ts` — bordered cells, the figure bold
  over its label in capitals, a band flush right; "Layout: Grid" in Admin
  › PDF Templates; the quotation's stays rows): two bands of three under
  the table, flush right, the internal note to its left, then — anchored
  `last` — "The name, date and time are considered a digital signature of
  approval" and the one-row approvals table, its bottom just over the
  footer rule, at the foot of the LAST page whatever the order's length
  (verify-foundation pins both a short order on one page and a 40-line
  one). An administrator's SAVED order layout keeps its own boxes: "Put
  the standard back" in Admin › PDF Templates brings the new one.
- **The Sales Order report** (2026-10-23, the owner's call: "create a
  button report for Sales Order"): the list's **Report** button
  (`reportPath`) opens `/g-ops/sales-orders/report`
  (`pages/sales/SalesOrderReports.tsx` on the shared `ReportPage`), the API
  `routes/salesReports.ts` at `/api/sales-reports/sales-orders` (`.csv`,
  `.pdf`) on `shared/reportKit.ts`, behind the list's own View keys
  (`gops.sales_orders.view_own`, implied by Team and All), audited
  `sales_report`. Orders DATED in the range under the list's visibility
  (`salesOrdersReadable`), narrowed by `ownerId`, `teamId` (or `none`) and
  `status`, in pesos at each quotation's rate: cards (orders, booked with
  VAT, before VAT — the stored total less its VAT, what invoicing reads —
  invoiced by live invoices, left to invoice, and the margin off the orders
  whose cost the reader may see, saying on how many), the months, and By
  team, salesperson, customer, product group (each line's share of the
  order's net; an order with no lines under "No group", so the table adds
  up to Before VAT), status and the largest orders. A cancelled order is
  counted under By status alone. verify-pipeline reconciles it with the
  list's own summary for the same days.
  **The report is clickable** (2026-11-04, the owner's call): a report
  table may carry `links` (an app path per row, `table(…, links)` in
  `shared/reportKit.ts`; a series row its `link`), and `ReportPage` draws
  the row's first cell as a `<Link>` stretched over the row
  (`.rep-link-row`); the CSV and the paper leave links out. Every team,
  salesperson, customer and month row opens `/g-ops/sales-orders` on its
  slice — the report's days (a month clipped to them), `scope=all`, the
  report's own narrowing, and `booked=yes` (every order but a cancelled
  one; a status row names its status instead) — the list's new `teamId`
  (the quotation's team, or `none`) and `booked` filters; a largest order
  opens the order. verify-pipeline follows every link and asserts the list
  counts the row's orders.
- **A follow-on order, and what is additional to the quotation**
  (2026-11-14, the owner's question: 4866 booked by one salesperson, 4866.1
  by another — "how can we reflect it without compromising the main
  quotation"). Each order already keeps its own salesperson and team and
  never rewrites its quotation; what was missing was saying so.
  `rowExtras()` in routes/salesOrders.ts gives every list row its `team`,
  `followOnOf` (`mainOrderNumber()`: `4866.1` → the order numbered `4866` on
  the same quotation, with who booked it) and the split `fromQuotation` /
  `additional` — the order's total divided as its priced lines divide
  between those that book a quotation line (`quotationItemId` or
  `bookedItems`) and those that answer none. The list shows "follows 4866 ·
  <main order's salesperson>" under the number, a **Team** column, and two
  filters: `followOn=yes|no` (a dot in the number) and `overQuotation=yes`
  (`overQuotationOrderIds()`: the live orders of a quotation whose live
  orders total more than its value revision, a peso of tolerance). The
  quotation page's Sales orders card reads **Booked from this quotation**
  (never the additions), **Additional orders — not in the quotation**, and
  warns when the orders book more than the quotation is worth; its table
  says who booked each and under which team. verify-sales pins it.
- **An order's lines are linked to their quotation lines by hand**
  (2026-11-16, the owner's call, after 4866 and 4776: SCORO-imported orders
  whose lines never matched their quotation's — a price twenty centavos off —
  read as "additional", the quotation as not booked, and the salesperson
  booked it a second time). `GET` / `PUT /sales-orders/:id/quotation-links`
  (`quotationLinks()` in routes/salesOrders.ts; Edit Own + `canEditRecord`,
  any status but cancelled; never a stand-in's order): the GET sends the
  order's priced lines with what each books and a `suggest` (the quotation
  line of the same product, capitals and spaces aside, else of the same unit
  price and unit, with room), and the value revision's lines with what the
  OTHER live orders leave (`left`, `bookedBy`); the PUT takes `{ links: {
  <order line>: <quotation line> | null } }`, refuses more of a quotation
  line than is left naming the orders that book the rest,
  another order's line and a line the quotation does not have, and writes
  the link alone — no total, invoice or status moves — with one
  audit row. **A line may book SEVERAL quotation lines** (the same day: SCORO
  billed seven lines of 4776's quotation as one "Control valve" line): the
  answer is then an array, written as the line's `bookedItems` — each
  quotation line ticked for what is LEFT of it after the other orders and
  this order's one-to-one links, refused where nothing is left — and
  `quotationItemId` null; `books` on the GET lists every line an order line
  books, and an empty array (or null) clears both. The card's cell is a
  `TickPicker` — one tick or several. The page's **Books of quotation …** card (`QuotationLinksCard`)
  under the Lines says how many lines book and how many are additional;
  "Link lines…" opens the table in the card, suggestions preselected.
  verify-sales pins it.
- **The quotation page lists the orders booked from it** (2026-10-07, the
  owner's call, as SCORO lists a quote's invoices): `QuotationSalesOrders` in
  `pages/sales/Quotations.tsx`, under the Lines card, reads the ordinary
  `/sales-orders?quotationId=` list — the same rows and visibility as the
  register, so a `view_own` holder sees only their own — with number, date,
  status, PO, SI/DR, total and who prepared it, under three figures:
  Quotation total (the value revision's), Booked (live orders' totals) and
  Outstanding (the difference, never below 0). No button of its own. No
  second query, no copy of the figures.
- **The PDF prints through the Sales Order template** (2026-10-07): a
  designed document like the quotation, landscape, in the quotation
  template's dress, edited under Admin › PDF Templates. The standard layout
  is the owner's sample: customer details against the PO, Group, cost +
  supplier and margin columns, Prepared / Noted / Approved sign-offs, a
  DRAFT note until issued. Cost reaches the paper ONLY for a caller who may
  see it — `withoutCostColumns()` strips the cost columns from the layout
  and `salesOrderPrintData(order, showCost)` sends no cost cell or cost
  total — because it is the internal booking record, never the customer's
  copy (the invoice is G-FIN's). **A line's cost note prints under its
  cost** (2026-11-19, the owner's call): the cell's grey `note`, under the
  supplier — cost viewers only, off with the table's `lineNotes` switch.
  **The margin prints as a percentage too**
  (2026-10-11, the owner's call): each line's margin cell carries its share
  of the line's amount under it, and "Margin %:" (of the sum without tax,
  `totalMarginPct`) follows "Margin sum:" — `{{order.marginPct}}` for a
  layout that wants it in a box; all of it for cost viewers alone.
  **The approvals are ONE bordered row at the foot of the last page**
  (2026-10-11, the owner's call: "a 1 row table at the bottom … show only
  the name and time stamp"): the sign-off block's `style: 'table'`
  (`signoffsBlock` in `shared/pdfDesign.ts`, `drawSignoffTable()`), equal
  columns across the block's width, the step in the head, the name and the
  date — or "Pending" — in the cell, never a phone or an email, borders in
  its `ruleColor`; `columns` (the default, and the quotation's) is the old
  side-by-side look. The standard order layout anchors it `last` at y 482,
  and its "DRAFT — NOT YET ISSUED." moved under the strapline, opposite the
  page number, so it never sits on the table. Admin › PDF Templates offers
  the choice ("Layout" on the sign-off box) and draws the table in its
  preview; a layout an administrator saved before keeps its columns until
  the box is switched or the standard is put back. **The totals are compact** so a
  short order prints on ONE page (the owner's call, same day): the totals
  box takes a `rowHeight` (24.5 by default, the quotation's; "Row height"
  in the editor), and the standard order layout sets 15 at 8.5pt, so the
  six rows with cost end above the approvals table — verify-foundation
  prints the two-line sample on one page.

## Attachments on the quotation and the sales order (2026-10-12)

The owner's call: "add attachment card between sales order and activity …
e.g. Purchase Order; when print or save as, it also includes the attached
documents; when created as sales order, the attachment also transfers …
the attachment card at the bottom of the sales order"
(`docs/notes/P-quotation-attachments-2026-10-12.md`).

- **The cards are the one `Attachments` card**, `entityType` `quotation`
  (between Sales orders and Activity; the files belong to the quotation, so
  a new revision keeps them) and `sales_order` (last on the order page).
  **Guards** (`registerAttachmentGuard`, in `routes/sales.ts` and
  `routes/salesOrders.ts`): read = the record's own visibility, a stand-in
  deciding it included (`printableQuotation` / `assertOrderVisible`);
  write = whoever may edit it (`canEditRecord`), and on a quotation also a
  READER holding `gops.sales_orders.create` (sales files the customer's PO
  on a colleague's quotation). Deleting or purging a quotation and deleting
  an order remove their files (`deleteAttachmentsOf`, after the commit).
- **The paper carries them**: `withAttachments(pdf, files, doc)` in
  `shared/pdfAttachments.ts`, applied by `GET /quotations/:id/revisions/
  :rid/pdf` and `GET /sales-orders/:id/pdf` only (never the list papers,
  the template preview or the specimen). The document's own pages first,
  unchanged (its "Page n of m" stays its own); then, when anything is
  attached, an **Attachments page** through `renderDocument` naming every
  file, who added it and when, and what became of it ("Printed — 2
  pages", "Not printable — open it in G-CORE", "Could not be read …");
  then each PDF's pages copied whole and each image (JPEG/PNG, WEBP and GIF
  made PNG through `sharp`, EXIF-turned) on an A4 page of its own,
  `fitImage()` inside the 36pt margins and never enlarged, its name under
  it. Word, Excel, CAD and zips are listed, never converted (that needs
  LibreOffice on the shared host). A damaged or protected PDF is listed and
  the paper still prints. **`pdf-lib` (1.17.1)** is the merger — pdfkit
  cannot read a PDF; added to the lockfile by merging only its entries (the
  sandbox's npm strips `libc` fields from every other entry). `?attachments=0`
  prints the bare document — "Print without attachments" in the order's ⋯;
  the list's PDF column stays the bare paper. **The quotation's Print is
  the bare quotation** (2026-10-16, the owner's call): its files go behind
  it only with `?attachments=1`, "Print with attachments" in its ⋯. The EXPORTED row says
  how many went with it.
- **The order takes the quotation's files**: `POST /sales-orders` copies
  them after the commit through `copyAttachments()` (bytes copied, rows of
  their own captioned "From quotation <number>" — the CAD plan's rule), so
  removing a copy never touches the original; a failed copy is logged and
  never fails the order. A file added to the quotation later stays there.
- **The card shows every file's first page** (2026-10-12, the owner's
  call: "the viewer can easily view the attachment without opening it"):
  the one `Attachments` card lists its files ONE UNDER ANOTHER, each headed
  by its name, size, who and when (and Remove), with the first page at the
  card's full width under it — a picture as itself, a PDF's page 1 drawn to
  a picture by **pdf.js 4.10.38, vendored in `web/public/pdfjs/`** (the
  legacy build's two files, its licence and a README with the registry
  integrity; `lib/pdfThumb.ts` loads it only when a PDF comes into view, so
  no bundle carries it and npm never resolves it — this sandbox cannot
  re-resolve the lockfile). The bytes come through the token-bearing file
  route, so each record's attachment guard still decides, fetched only when
  the item scrolls into view and never past 20 MB. Word, Excel, CAD and
  zips are a band naming their type (drawing them needs a converter on the
  shared host). The name and the page still open the whole file.
- **verify-sales** uploads a PNG, a two-page PDF (by a colleague — the PO
  rule), a Word file and a damaged PDF, proves a view-own reader is kept
  out, counts the pages (bare + 1 + 1 + 2), reads the Attachments page,
  follows the copies onto the order and its paper, and deletes the files on
  disk in `cleanup()` (every attachment uploaded by a `@verifys.local` user).
  The order's landscape check reads the FIRST page's size through pdf-lib,
  since attachments behind it keep their own.

## The G-OPS dashboard's sales performance (2026-11-08)

The owner's `G-OPS_Dashboard_1.pdf` ("update the dashboard based on this;
add a Sankey diagram, Gruntech → Team → Individual Sales, a person with
several roles as one; showing the sales amount and %"; his answers: before
VAT, everyone who booked, keep the count panels). The G-OPS overview now
OPENS on money — the one place a dashboard carries value outside Insights,
the owner's call — and keeps its Sales / Project / Aftermarket counts below.

- **One arithmetic**: `shared/salesFigures.ts` — `salesOrderRows(me, from,
  to)` is every sales order dated in the window the caller may read
  (`salesOrdersReadable`: a View Own holder their own), each with `total`
  (with VAT) and `net` (BEFORE VAT) in pesos at its quotation's rate, its
  team the quotation's (`quotationTeamOf`) and its owner's own team;
  `live()` leaves the cancelled out. The Sales Order report
  (routes/salesReports.ts) and the dashboard both read it, so they agree to
  the centavo (verify-pipeline asserts the dashboard's total against the
  report's "Before VAT" card for the same days).
- **`GET /gops/sales?from=&to=`** (`gopsSales()` in shared/gops.ts; the
  dashboard right opens the page, the SALES ORDER view right opens the
  figures — `null` to anyone without it, and the page leaves the section
  out): `months` — the twelve months of the range's year against the same
  months of the year before, a month still running `partial` (the PDF's
  `Nov*`), one to come `future`; `customers` — the top ten by revenue;
  `people` — everyone who booked, ONCE (keyed by login, never by role),
  their own team, the current month (the month the range ends in, clipped
  to the range) and the range; `sankey` — Gruntech → the quotation's team →
  the person, each node its value and `pct` of Gruntech's, the links
  team → person (a person whose orders were tagged with two teams has two
  bands in and one node). Every customer, person and team carries a link to
  the sales order list on its slice (`dateFrom`/`dateTo`, `booked=yes`,
  `customerId` / `ownerId` / `teamId`).
- **The matrix is a report kind**: `GET /sales-reports/sales-matrix?from=&
  to=&by=team|customer&teamId=` with its `.csv` and `.pdf` twins
  (`salesMatrix()` in shared/gops.ts): the months across, the teams down
  with each person under their team ("↳ name"), or the key customers; a
  Gruntech row last; every row a list link. An unknown `by` is a 400.
- **The web**: `pages/OpsSales.tsx` on the overview, above the count panels
  — the cards (booked in the range; this year's whole months so far; the
  SAME months of last year with the change, never a part-year against a
  whole one), `GroupedBars` (the one vertical chart in `components/
  charts.tsx`: a group per month, a bar per year, every bar labelled, a
  running month fainter with its `*` explained), Top 10 customers and
  Sales personnel tables, `Sankey` (`components/charts.tsx` over
  `web/src/lib/sankey.ts` — `layoutSankey()`, DOM-free: one scale for the
  three columns so they stand equally tall, people under the team that
  gives them most, bezier bands stacked on each node; verify-foundation
  pins the conservation, the one node for a two-team person, no overlap
  and the empty case), and the matrix card (Year, Grouping, Team, Export
  CSV, Print). `formatCompactMoney()` in `components/ui.tsx` is the chart's
  "₱11.20M". The RangePicker in the page head governs the sales figures,
  the funnel and the PM count alike.

**The dashboard is a SUMMARY since 2026-11-13** (the owner's call: "it's a
redundant menu of the Sales Order report"). `OpsSales` draws the three cards
and the month bars against last year, then its `children` — the dashboard's
Sales / Project / Aftermarket count panels, moved up under the bars — then
**Top 5 customers** and **Top 5 sales personnel** (by the range), each with
"See all" opening the Sales Order report on the same days. Both Sankeys and
the month-by-month grid are OFF the dashboard: the flows were already the
report's pictures, and the grid is `pages/sales/SalesMatrix.tsx`, a section of
the Sales Order report (over its flows, the year the report's range ends in).
`GET /gops/sales` is unchanged and still sends the flows — the report's
`/flows` reads the same function.

## The one-page Sales Report (2026-11-09)

The owner's `Sale_Report_October_31_2026.pdf`: the Sales Order report's
Print (`GET /sales-reports/sales-orders.pdf`, declared before `mountReports`
so it answers in place of the generic paper) is landscape A4 — page 1
"<year> MONTHLY SALE REPORT": every salesperson by month with their team
(the team most of their orders were booked under) and the year's total, the
TEAM SUMMARY (every active team, even at zero, by the quotation's team), the
date and who printed it, the year's target and % achievement, then the
month bars against last year across the whole width down to the foot; page
2 is the Gruntech → team → person Sankey across the whole page (2026-11-09,
the owner's call; no page 2 when nothing was booked). The
year is the one the report's range ends in, January to December, before VAT
in pesos (`salesOrderRows`, the dashboard's own figures). The engine's
fourth door, `renderSalesReport()` in `shared/pdf.ts`: rows and type shrink
to keep page 1 one page, the bars take what the tables leave, the Sankey is laid
out there (`shared/sankey.ts`, the API's copy of `web/src/lib/sankey.ts`)
and its labels are spread so none overlap. **Inside that year the paper follows the report's From and To**
(2026-12-03, the owner's report: a range to 30 November still printed
December): the rows, the tables, the bars (the table's own months; last
year only beside the months covered) and the flows read the clipped days,
and the subtitle names them unless they are the whole year. **The target is one Setting per
year**, `sales.target.<year>` (`{ amount }`), read and set by `GET/PUT
/sales-reports/target/:year` (Sales Orders › Edit All, or the G-OPS
dashboard's), audited; the report page's "<year> target" box. The
dashboard's Sankey spreads its labels the same way (≥ 40 units apart), and
keeps only the room its labels need either side (130 left for Gruntech, 190
right for the people) so the flow takes the width. **Every name sits beside its own
bar** (2026-11-10, the owner's report: small nodes packed tighter than two
lines of label pushed the names off their bars): `layoutSankey`'s `pitch`
gives every node at least a label's height from the next, shrinking the
scale until each column fits — 44 on the dashboard, 20 on the paper.

## The list of quotations (2026-10-08)

SCORO's "list of quotes", on the shared list pattern (rule 9).

- **The stage is a filter** (`?stage=`; the tab strip went on 2026-10-08,
  the owner's call). All quotes, Opportunity, Negotiation, Closing,
  Confirmed, Completed, Lost — `quotationStages()` in `shared/pipeline.ts`,
  the stages a quotation can stand in (On hold too since 2026-10-13), named and coloured
  as Admin › Pipeline Stages has them and sent with the list's
  `summary.tabs` (the filter's choices; a reader needs no pipeline right
  to see them) and counted in `summary.tabCounts`. A quotation's stage is
  `quotationStage(outcome, booked)` — the board's own `columnFor` +
  `stageOfCard` — and `quotationStageWhere()` is the same rule as a
  where-clause, built pair by pair from it, so the filter and the board can
  never sort a quotation differently. `QUOTATION_BOOKED_WHERE` is the twin of
  the board's `booked` (a sales order or a project); change one, change the
  other.
- **One query: `quotationListWhere(me, q, stages)` in `routes/sales.ts`**
  returns `base` (everything but the stage) and `where`. The rows, the
  printed list (`GET /quotations/pdf`, above `/:id`, audited EXPORTED with
  entityId `list`, capped at 1,000 rows, value never cost) and
  `quotationListSummary()` all read it: the stage counts under `base`, the
  totals under `where`. **The summary cards** (SCORO's row over the list;
  the owner's four): Quotations (the count), Sum (`quotationValue()` summed
  in cents — the approved revision, never a later draft — the figure the
  Total column shows), Margin (where every listed quotation's cost is the
  viewer's) and **one card per team** — `summary.teams`, the set split by the
  OWNER's team (`Employee.industryId`, `shared/team.ts`): every active team
  in the master's order even at zero, a team since switched off as it is
  met, "No team" last while any listed owner has none (the Quotations
  card's subtext, not a card); the shares add up
  to the count and the sum, which verify-sales asserts, along with the
  stage counts adding up and each stage listing exactly what its count
  says.
- **Filters**: owner (people holding `gops.quotations.create`, declared
  before they load so a linked `?ownerId=` is read), customer (a lookup, for
  `gops.customers.view_all` holders), Raised (`createdFrom`/`createdTo`, a
  timestamp: Manila midnight to midnight), Expected closing
  (`closingFrom`/`closingTo`, a DATE: UTC-midnight edges), Revision (has a
  draft / pending / approved revision) and Sales order (yes / no — live
  orders only; a cancelled one books nothing). An unknown stage, a malformed
  date or an unknown choice is a 400. The old `?outcome=` still filters.
- **Mine for whoever may edit quotations, All for a reader** (the owner's
  call): `defaultScope` is Mine for `edit_own`/`edit_all` holders. A link's
  `?scope=` wins. **Team** sits between them for a viewer with a team
  (2026-10-08): the quotations of everyone on their team. The summary's
  `team` (the viewer's team's share) is still sent; the quotation list's
  cards show every team's share instead (Quotes by team), the leads and
  sales order lists a "My team" card while the Team view is off.
- **Columns**: Number, Quotation (contact under it), Customer (sorts by name),
  Status (the stage on `StatusBadge` with `STAGE_TONES`, its name from the
  row's `stageLabel`), Revision, Total, Margin (only for a viewer who may see
  cost — `canSeeQuotationCost` per row, read off the value revision's lines
  through `quotationTotals`; null when no line is costed), Owner, Closing,
  Raised, then **PDF** — `PdfButton`, the value revision's paper (the row
  carries `valueRevision.id`); Probability and Modified are under Columns.
  The column pattern every Sales list follows: Number · Name · Customer ·
  Status · figures (right-aligned) · Owner · dates · PDF; the masters put
  Status right after their classification.
- **The leads and installed-base lists print through `printPath` too**; their
  hand-built "Export PDF" buttons, which re-read the URL themselves, are gone.
  All three honour `?ids=` for Print selected.
- **Change status on many** (the quotation list's mass action) is the detail
  page's "Change status" for the ticked rows: the same targets (Submitted,
  Negotiation, Won, Lost), planned by `planMove()` with the page's
  `NEXT_OUTCOMES`, a won quotation built into a project staying won, and Won
  needing an approved revision — rows carry `canEdit`, `hasApprovedRevision`
  and `hasJob` for it. The bar says how many will move and why the rest stay
  before anything is sent; Lost asks one reason for all. It then sends the
  ordinary `PATCH /quotations/:id` one row at a time — the move rules, the
  lead that follows, the stage's odds and the audit row are the PATCH's, and
  the server still decides each one. What did not move stays ticked, with
  the reason. There is no bulk endpoint, deliberately.

**The flow by customer** (2026-11-12, the owner's calls: "add another sankey
by Gruntech > Team > Customer and in Sales Order Report another page for the
sankey; don't overlap text; customer name, the value and percent in one
line", then "some crosses — it should be determined by the salesperson who
handles the account or created the sales order; can also select top 25 or
top 10"). `gopsSales()` sends `customerSankey` — `sankey`'s root and teams,
`people` a node per TEAM x CUSTOMER (`id` `<team>:<customer>`, `of` the
customer): a customer stands under the team of the salesperson who booked
each order (the order's own team), so one that two teams sold to is listed
under each and NO band crosses to another team's customer; each links to the
sales order list on that customer and team. `topOfFlow(input, n)`
(`lib/sankey.ts` and its API copy, pinned) keeps the top n customers (ranked
by what a customer holds across teams) and gathers the rest into ONE "Other
customers (k)" node per team, drawn last under its team (`last`), the columns
still adding up; 0 keeps all. The dashboard's "Where the sales go" panel
(`CustomerFlow` in `OpsSales.tsx`) has Top 10 / Top 25 / Top 50 / All (All by
default, the choice kept per browser in `gcore_flow_customers`) and draws
`Sankey` with `oneLine`: the last column's label is ONE line (name cut at 34
characters, the whole name its tooltip, then value and share), a 20-unit
pitch, the canvas growing 26 units a node. The Sales Report's Print has a
THIRD page (`SalesReportSpec.customerSankey`, `flowPage()` in
`renderSalesReport`), `?customers=10|25|50` (the report page's "Print: ..."
select, an `extraKey`) printing the top n: sideways up to 52 nodes; past that
`flowDown()` — still LANDSCAPE, the flow running down the page (the owner's sketch): Gruntech level across the top, each team level over the middle of its own customers, every customer a column with its name written down the page;
a point under it, the name giving way to the figures. verify-pipeline pins
the conservation, one band a node and the three pages; verify-foundation the
top-n fold and a hundred customers a line apart.

**The flows as pictures, and the teams side by side** (2026-11-12, the owner's
slide: "the arrangement should look like this, on team … add download png or
jpg for the sankey, salesperson and customer, for a PowerPoint
presentation"). On the printed customer page (`flowDown`) the teams stand
SIDE BY SIDE under Gruntech, never spread over their customers; the customer
columns take 85% of the width so the bars keep room to stand to scale; the
teams are labelled as the customers are (the owner's call the same day:
"make the team rotate alignment, like the customer, right alignment") — name,
value and share on ONE line written down the page, ENDING at the bar, in the
team's own band; Gruntech's label stays level. On the picture the team row
stands at 60% of the flow so those labels have room. `GET /sales-reports/flows
?from=&to=` (before `/:kind`, the sales order view right) sends `gopsSales`'
`sankey` and `customerSankey` for the report's own days, and the Sales Order
report page draws both under its tables (`ReportPage`'s new `below` prop,
`SalesFlows` in `SalesOrderReports.tsx`) as `FlowPicture`s
(`components/FlowPicture.tsx`): one 1600 x 900 white SVG each, every colour
and font on the element itself (no class, no token — the same in either
theme), `side` for the salespeople and for 26 customer nodes or fewer, `down`
(the printed page's arrangement) past that, the "Customer flow: all / top 10
/ 25 / 50" select deciding the customers on the picture and on the print.
**Download PNG** serialises that SVG onto a canvas at twice its size
(3200 x 1800) and saves it — nothing leaves the browser. Text widths in the
picture are estimated (there is no page to measure on), so a name is cut by
characters. verify-pipeline pins the endpoint against the dashboard's flows.
**The pictures follow the report's filters** (the same day, the owner's
report: "the filter is not working per person"): `/flows` takes `ownerId`,
`teamId` (an id or `none`) and `status`, passed to `gopsSales(me, range,
only)` — its new third argument, a predicate narrowing every figure — and
answers `filterLine` (printed in the pictures' subtitle) and `owners`,
everyone who booked in the days whatever the narrowing; the page adds them
to its salesperson picker, so someone who has since left or lost the create
right can still be picked.

**The Sales Order report's batch** (2026-11-12, the owner's six: "move the
button for export csv and print; if I'm the manager I can also filter to my
team — all report details about my team's sales; sales by product; rename
Narrow; the filter can be by personnel, by team, by customer and by product
group; on the PDF add the Sale Report table by customer and sale by product
with %"). **Filters**: the row is labelled "Filter by" — personnel, team (the
viewer's own first, "My team — GIB"), customer (the period's customers, from
`/flows`' `customers`), product group (the active quotation groups, and "No
group") and status — URL keys `ownerId`, `teamId`, `customerId`, `group`,
`status`. `RowFilter`, `isNarrowed()`, `groupSharesOf()` and `narrowRows()`
in `shared/salesFigures.ts` are the ONE narrowing for the pictures and the
paper (`gopsSales`' third argument is `narrow`, a function over the rows);
the on-screen report applies the same rule to its own figures. **A product
group leaves each order its SHARE of that group** — the fraction its priced
lines under the group make of its subtotal, of its total, net, invoiced and
margin alike; an order with none drops out, one with no priced lines stands
whole under "No group" — so a group's report comes to its own row of "By
product group". **The paper follows the filters** (`rowFilterOf()` /
`filterWords()` in `routes/salesReports.ts`): every page is the narrowed set,
the subtitle says to what, and the target and achievement — the company's —
give way to "Showing …" on a narrowed paper. **Five pages and up**: the personnel
and team tables with the bars; **Sales by customer** and **Sales by product
group** (`SalesReportSpec.customerTable` / `productTable`, `tablePage()` in
`renderSalesReport`) — the months across, the year and its share, every row
as a ruled grid in ONE type size (the owner's calls the same day: "too small
— separate the table for the next page", then "the numbers are messy — add a
thin line and make the font size uniform"): the table runs on to as many
landscape pages as its rows need, the head repeated ("1 OF 3"), the total
closing the last; thin lines between the columns and under every row; figures
are WHOLE pesos, and names, teams and figures share one size — the largest,
10pt at most, at which the widest month figure and the widest annual figure
fit their columns (about 7.5pt with eight-digit months; never a cell smaller
than its neighbours), the bold total row one size of its own the same way; a
name too long for its column runs on to a second line, its row taller; the "Show: top 10 / 25 / 50 customers" select gathers
the rest into one row; where a one-page table leaves room, a bar a row to
scale; then the two flows. The filter card's pickers sit in even columns
(`.rep-grid`, five across), the target on a row of its own. **The page**: `ReportPage`'s `controlRows` (the
controls lay out their own rows) and `actionsInCard` (Export CSV and Print at
the foot of the controls card, `.rep-actions`, as card buttons) — this report
alone; the other reports keep theirs in the page head. verify-pipeline pins
the customer filter, the group filter against the group's own row, the
narrowed paper and the five pages.

**Several ticks in a box, and the whole company in view** (2026-11-13, the
owner's calls: "combine filter — My San Calamba and My San Cainta in one
report; Ivan and Erica in one report; tick boxes, searchable, as customer has
a long list" and "on an individual salesperson show Gruntech > all teams >
then the specific salesperson — don't show the other salespeople"). The
Sales Order report's Personnel, Team, Customer and Product group boxes are
`TickPicker`s with `search` (a search box over the list, blind to capitals
and spaces, the ticked ones listed first, Enter taking the only match);
Status stays one. In the address a box is `a,b` (`ownerId`, `teamId` with
`none`, `customerId`) and product groups `X|Y` (`GROUP_SEPARATOR` — a name
may hold a comma); `listParam()` reads them and `RowFilter` holds
`ownerIds`, `teamIds`, `customerIds`, `groups` — an order passes a box on
ANY of its ticks, and every ticked box must pass; several groups leave an
order its share of them together. One report, a row each: the cards are the
ticked ones' sum, By salesperson / By customer and the paper's month tables
list each. A link to the Sales Orders list carries a box only while it has
one tick. **With salespeople ticked the two flows keep the company in view**
(`flowsFor()` in routes/salesReports.ts → `gopsSales(…, focusOwnerIds)`):
Gruntech and every team are what the OTHER filters admit, the last column
only the ticked people (picture 1) and only their customers (picture 2),
each as a share of Gruntech's; `/flows` answers `focused`. `layoutSankey`
(both copies) stands a last column that holds only part of the flow level
with the top of each node's own team, the rest of the team's bar with
nothing flowing out. The dashboard's flows, and a report with no
salesperson ticked, are as before. verify-pipeline pins the focus, the two
customers and the two groups; verify-foundation the partial column.

## Paper: one sign-off rule, one money block, a printed twin for every list (2026-10-10)

The owner approved the review's A3–A5 (2026-10-10). Rule 6 is the dress;
these are what every document and list says in it.

- **Every approval sign-off is headed "APPROVED BY"** (2026-11-10, the
  owner's call: "make all approval Approved By" — reversing the step-name
  headings described below). `slotSignatories()` in `shared/approvals.ts`
  gives every route step the one role `APPROVAL_SIGNOFF` ('Approved by'),
  whatever the step is called; the signer's name, contact lines and date —
  or who is assigned, with "Pending" — under it are unchanged, and so are a
  document's own slots (Prepared by, Requested by, Received by, Released by,
  the kick-off chart's Checked by …), `onePerPerson`, `byHighestRole` and
  what a draft, a cancelled or a rejected document prints. The step's NAME
  stays where it routes: Admin › Approval Workflows, the Approval panel,
  the bells and the status words (TL Approval …). The sales order's and the
  costing's sample layouts print the same heading. Where this section or
  another says a paper prints "the step's name as the role", read "Approved
  by".
- **Sign-offs say who really acted.** A routed document prints its own first
  slot (Prepared by / Requested by / Filed by — the author, dated, with their
  contact lines) and then one slot per step of its route through
  `slotSignatories(approvalSlots(…))` — the step's name as the role
  (TEAM LEADER, COST CONTROLLER, CEO APPROVAL; never "Approved by — step"),
  who signed and when, or who is assigned with "Pending" under them. A
  draft, a pulled-back or a returned document prints the route a
  (re)submission would take, never the closed request's old signatures; a
  cancelled one prints only the steps that really signed. The designed
  quotation and sales order print the same step names. A document with no
  route (invoice, progress report, billing, stock issue, CAD J.O., training
  sheet) prints the people who acted, read from the record or its audit
  trail and dated — never a slot nobody fills and never the creator as the
  approver: the billing's "Checked by" and Conforme, the progress report's
  "Checked by" and the invoice's "Received by" are gone. The job order's
  customer acknowledgement stays last (a real act, Pending until done).
- **One money block.** A document's money is a `totals` section — never a
  blank-head table, never a TOTAL row inside the line table (a costing's
  per-bucket subtotals are the estimate's structure and stay). The
  quotation's words: Subtotal, VAT (12%) at the stored rate, Total; "Less:
  EWT (2%)" and "Net collectible" / "Net payable"; only the last row bold.
  Figures in a table are `formatAmount` under a head naming the company's
  currency ("Amount (PHP)"), a totals row `formatMoney(value,
  await companyCurrency())` — no route spells "PHP".
- **Words and dates.** A record's date in its fields is `formatDate`
  ("October 9, 2026"; the DETAILS block keeps the quotation's MM/DD/YYYY), a
  list's `formatShortDate`; every enum through `statusLabel()`. A document's
  number column is "Number"; a master's identifier (customer, supplier,
  item, partner, position, course, machine) stays "Code".
- **Every PDF route writes an EXPORTED audit row** (the purchase request,
  stock issue, clearance and specimen did not).
- **Every list screen prints** (A5): a `GET <list>/pdf` declared above `/:id`,
  behind the list's own right, reading the SAME where-builder as the list
  (so the paper never shows a different set), `?ids=` through `idsFilter()`
  for Print selected, capped at 1,000 rows with "first 1,000 of N printed",
  a filter line naming every filter that narrowed it, landscape past seven
  columns, audited EXPORTED with entityId `list`; the screen's DataList
  carries `printPath`. Money on a list: a closed document (cancelled; a
  rejected claim, advance or budget request) prints its figure in brackets
  and is not summed; drafts and pending ones are summed with a note saying
  how many. With `?outstanding=true` the A/R and A/P papers' outstanding
  equals the working position's. The employee paper never prints pay data,
  whatever the reader holds. Not lists, so no paper: dashboard tiles,
  settings lists, a record's own sub-lists (a partner's price list, the
  stock card). Inventory's "Below level" is part of its query
  (`inventoryListWhere` / `belowReorder`), so the flag, the filter, the
  paper and the reports tile agree — it was filtered after paging before.
- **The specimen** (Company Settings › Preview, `GET /pdf/specimen`) prints
  every section kind the engine has — fields, text, a table with a
  subheading and title/body cells, totals, a gantt appendix, a footer note,
  signed and pending sign-offs — so it previews the dress real paper wears.
- **One sign-off rule lives in `shared/approvals.ts`**: `approvalSlots(type,
  id, draft?)` previews the route whenever `draft` is passed unless a
  request is PENDING, and without it a closed request gives only the steps
  that signed; `approvalStands()` is the one test of whether a decision
  still stands behind a reopened document (a costing made FINAL again, a
  reopened sales order); `routeBrief()` is a page's "Submit for approval
  sends it to …"; `contactOf()` / `contactsOf()` are how a name on paper
  gets its contact lines — read for the paper only, never sent with a
  record. A route never builds these itself.
- **One list-paper toolkit: `shared/listPaper.ts`** — `LIST_CAP`,
  `listReference()` (the "first 1,000 of N printed" line), `totalLabel`,
  `bracketed` / `bracketNote` (closed documents), `rangeNamed`,
  `filterDay`, `listDay`, `recordNamed` / `namedInFilter` (the filter
  line names the record, never its id), `choice()` (an unknown filter value
  is a 400 naming the choices — a list never silently ignores one),
  `scopeNamed`, `ratePct` and `sendListPdf`. Every `GET <list>/pdf` uses
  them, and `api/scripts/lib/paper.ts` is the verify side (`readPaper`,
  `checkListPaper`, `signedCount`, `pendingCount`).
- **The engine's own rules**: `formatDate` is Manila's day whatever the
  host clock; a table with no rows prints `NOTHING_TO_LIST`; a sign-off
  role runs to three lines at most (`ROLE_MAX`); `signoffColumns` and
  `breakPoint` are shared between `pdf.ts` and `pdfDesign.ts` (the editor's
  copy in `web/src/lib/pdfTemplate.ts` is pinned equal); a character
  outside WinAnsi (`≠`, a combining U+0338) has a stand-in rather than
  printing as garbage.

## Quotation PDF template (2026-10-02)

Admin › PDF Templates (`/admin/pdf-templates`, `admin.pdf_templates.*`,
`PdfTemplates.tsx`) lays out a designed document's PDF: boxes on an A4 page,
each printing fixed text and `{{fields}}`. Three documents are designed — the
quotation, since 2026-10-07 the sales order (`?doc=sales_order`, the
page's switcher) and since 2026-10-13 the costing (`?doc=costing`) — and
all go through the same editor, routes and engine.
Adding another means a field catalogue, a sample, a standard layout and a
data builder like `quotationTemplate.ts` / `salesOrderTemplate.ts` and
`quotationPrintData()` / `salesOrderPrintData()`, plus one entry in the
`DOCS` registry of `routes/pdfTemplates.ts` — the routes are generic over
it (`/api/pdf-templates/:type`), and an export file names its type so an
import for the wrong document is refused.

- **A layout carries its page**: `orientation` on the design (portrait the
  default; the sales order's standard is landscape), checked edge by edge on
  save, drawn at the right size by the editor, and applied by PDFKit's
  `layout`. Turning the page in the editor pulls every box back onto the
  paper.
- **The cost columns (`cost`, `margin`) exist only for internal paper.**
  The registry entry says which columns a document's line table may place;
  the quotation's refuses them on save (`verify-sales` proves it), and the
  sales order strips them server-side for a caller without cost rights.
- **The costing is the third** (2026-10-13, the owner's call: "add PDF
  template of costing in Admin Setting to modify";
  `docs/notes/P-scope-dates-rfa-people-flow-2026-10-13.md` §2).
  `shared/costingTemplate.ts` holds `COSTING_FIELDS` (`costing.*` — number,
  title, dates, start and finish, plan days, terms, the summary's figures —
  `customer.name`, `owner.*`), the sample, `STANDARD_COSTING_DESIGN`
  (portrait, the quotation's dress: PROJECT COSTING, a PROJECT and a
  DETAILS box with the start and finish dates, the line table, the summary
  `after` it, Terms and the schedule note, the sign-offs `last`) and
  `costingDesign()` on `pdfTemplate.costing`. Its line table places
  `no`, `product`, `qtyUnit`, `qty`, `unit`, `unitPrice` and `amount` only
  — never `group`, `cost` or `margin` (a costing's every figure is cost) —
  and the registry's `columnLabels` names them as the costing prints them
  (Line code, Line with its description, Unit cost). `costingPaper(me, id,
  deciderOnly)` in `routes/costing.ts` is the ONE data builder for the
  route and the editor's "a costing…" preview: the buckets as
  heading rows with a subtotal row each (`costingLineRow`,
  `costingSubtotalRow`), the summary as `totals`, the route's sign-offs.
  **The Gantt chart is not a box**: `costingAppendix()` draws it through
  `renderDocument({ appendixOnly: true })` — the sections alone on
  landscape pages with the page furniture, no letterhead, details or
  sign-offs — and `appendPdf()` (`shared/pdfAttachments.ts`, pdf-lib)
  joins it behind the designed estimate, so a layout never has to make
  room for a chart. verify-costing reads such a paper's pages through
  pdf-lib, never by regex over the file.

- **The layout is one `Setting` row, `pdfTemplate.quotation`**, read by
  `quotationDesign()`; none (or one that no longer parses — it is logged and
  the editor says so) prints `STANDARD_QUOTATION_DESIGN`. `PUT
  /api/pdf-templates/quotation` checks the shape (`designSchema`: one line
  table, one totals and one sign-off block at most, boxes on the page, colours
  `#RRGGBB`) and every field the layout names (`unknownFields()`), so a typo is
  a 400 naming it rather than a blank on a customer's quotation. Audited.
  `DELETE` puts the standard back. `POST …/preview` prints whatever the editor
  holds against the sample (one page or three) or a quotation the caller may
  print (`printableQuotation()`, audited as EXPORTED).
- **Anchors make a fixed layout work for a document of unknown length**:
  `first` (page 1; a box that grows pushes down what sits under it, the line
  table included, and never moves anything up), `every`, `later` (pages 2+),
  `after` (follows the line table, keeping its design distance under the table
  or under the box DIRECTLY above it — `covers()` — so a box with nothing to
  print closes up; one that does not fit goes over whole, text of four lines
  or more runs on), and `last` (where it was put on the last page, keeping its
  BOTTOM edge — printing more than its box holds it grows upward, never into
  the footer — or on a page of its own if the content reaches it). The table starts where it is on page
  1 and resumes at `flowTop` with its head repeated; content stops at
  `flowBottom`. A row taller than a page is split, never cut off.
- **Fields are filled by `resolveTemplate()`**: parts of a line split by
  ` | ` drop out when every field in them is empty, a line whose parts all
  went is left out, `{{field|—}}` prints the fallback, `**…**` is bold in the
  TEMPLATE only (a value's `**` prints as typed), and a value with newlines
  runs over as many lines. `web/src/lib/pdfTemplate.ts` is the editor's COPY of
  that rule for its preview, pinned equal by verify-foundation — change both.
- **Every string reaches the page through `pdfSafe`**, text is drawn run by
  run with no PDFKit wrapping (margins are 0, so PDFKit never starts a page by
  itself), and `{{pages}}` outside the page furniture renders twice to know
  the count. Graphics anchored every/later are drawn when a page is made, so
  they sit behind its content.
- **The sign-offs** (2026-10-02, the owner's call): each column is the role,
  the NAME in bold at `nameSize` (10pt), then smaller the contact number, the
  email and the date — or "Pending". No position unless the layout ticks
  `showPosition`; `showPhone` / `showEmail` drop either line. The number is
  `contactPhone()` in `shared/approvals.ts`: the login's `User.phone`, else the
  linked employee's `mobile` (kept on My Account). `approvalSlots()` returns
  each approver's phone and email; the author's are read in
  `quotationPrintData()` for the paper only — `GET /quotations/:id` never
  carries a mobile. `renderDocument`'s sign-offs print the same lines.
- **Nothing on a designed page is drawn over anything else** (2026-11-14,
  the owner's report: "The name, date and time are considered a digital
  signature" printed across PREPARED BY on the quotation). Two rules in
  `shared/pdfDesign.ts`: a sign-off's one-word line — an email — is laid on
  ONE line and set smaller to fit its column (5pt the floor), never broken
  (a broken address made the block a line taller); and a `last` box that
  rises above where it was drawn takes every `last` box drawn above and over
  it up by the same distance, worked from the foot of the page up — a
  grown box keeps its bottom edge, so it grows UPWARD into whatever sits
  just over it. **`scripts/audit-papers.ts`** is the read-only check
  (`overlaps(pdf)`: two lines closer than 0.82 of the taller one's size whose
  ink overlaps sideways, or two runs on one line running into each other):
  `npx tsx scripts/audit-papers.ts [n]` prints the newest n of every kind and
  every list's paper through the API as a super admin and lists what
  overlaps. Pages of ATTACHED files are other people's layouts and will
  flag; read the page number. verify-foundation pins both rules with it.
- **A layout travels as a FILE, never with a push.** It is a Setting row in
  one database, so a layout tried on the laptop reaches the live server by
  Export layout (`{ type, exportedAt, layout }`, downloaded in the browser)
  and Import layout, which posts it to `POST /api/pdf-templates/:type/check` —
  the save's own checks, an older file's gaps filled from the schema's
  defaults, nothing stored — and loads the result as unsaved, undoable
  changes for the administrator to preview and Save. A file for another
  document type is refused. Never carry a layout in the seed: it would
  overwrite what an administrator saved on the live server.
- **"Hide total" hides the money everywhere**: `quotationPrintData()` blanks
  the money fields as well as passing no totals, so a layout that prints
  `{{quotation.total}}` in a box of its own still obeys it. Cost is never in
  the data, so no layout can print it.
- **The editor**: drag to move, handles to size, snapping to margins and other
  boxes (Alt places freely); a focused box moves with the arrows (Shift 10pt)
  and sizes with Ctrl+arrows; Ctrl+Z/Y undo and redo — through a reducer that
  applies each change to the layout as it stands, so key repeats faster than
  a render are not lost. Moving or sizing the line table moves the `after`
  boxes with it. The page is drawn white (`--paper`) in either theme; the
  colours on it are the layout's own.
- **The company's fields on the editor are the REAL Company Settings**, not
  samples, so an empty one leaves its line out there exactly as on the PDF —
  which reads as a broken template unless it is said. `emptyFieldsIn()` (in
  `web/src/lib/pdfTemplate.ts`; a field with a `|fallback` and the page count
  never count) drives the page's "Empty in Company Settings: …" note, named as
  Company Settings names them (`COMPANY_SETTING_NAMES`) and linked there, and
  the selected box's "Not printing now: …". Hidden, the note stays hidden only
  until a different set of fields is empty (a per-browser convenience).

## The project's manager is its Technical Manager (2026-10-15)

The owner's call: "project manager is the technical manager". The data
keeps its names (`Job.projectManagerId`, `JobOrder.projectManagerId`,
`ApprovalRequest.projectManagerId`, the PROJECT_MANAGER approver type);
what people read and pick changed:

- **Every label says "Technical Manager"**: the job order list, form, page
  and paper, the project list, form, header and overview, Customer 360,
  Insights' profitability table, budget request lines, Admin › Approval
  Workflows' PROJECT_MANAGER wording, the clearance item. The profitability
  CSV keeps its "Project Manager" header (columns are never renamed under a
  sheet built on them).
- **The pickers list Technical Managers only**: `GET /users/lookup?role=`
  (a role key — its active holders, super admins not added) beside
  `holding=`; `usePeople('role:technical_manager')` in
  `components/People.tsx` is the same one cached fetch. `current` keeps a
  manager named before on the record.
- **The routes**, corrected in place through `previously`: the job order's
  step 1 is "Technical Manager" (PROJECT_MANAGER, fallback
  `technical_manager`), and both supplier-bill bands start with a
  "Technical Manager" ROLE step in place of "Project Manager". A
  PROJECT_MANAGER step whose fallback role is in `OWN_TEAM_ROLES` asks the
  holders on the requester's team (`leadersFor`), as a ROLE step does.
- **The `technical_manager` role holds the project manager's rights**
  (`PROJECT_MANAGER_GRANTS` / `PROJECT_MANAGER_ONLY` in the seed, shared
  with `project_manager`, which stays for whoever already holds it), plus
  `gfin.ap.view_all` for the supplier bills it signs. The never-offered rule
  carries them to the live install. **Give Technical Manager, with a Team,
  to whoever manages projects.**

## Project Management (2026-10-06)

The owner's arrangement, after the old gasiontech G-CORE: the G-OPS section
is **Project Management** and its strip is **Costing, Projects, Job Orders,
CAD J.O.** (the owner's order of 2026-10-14; the registry's order carries it;
verify-foundation pins it). The five
registers that used to sit there — Approved Plans, Budget Monitoring, Purchase
Requests, Budget Requests, Progress & Billing — are `hidden: true`: each is a
tab inside a project, and the Projects page keeps them one click away
(`.del-registers`). Routes, permissions and links are unchanged.

- **Hide a screen with `hidden: true` on its registry entry — never by
  deleting the entry, which would drop its permissions.** A hidden entry is
  kept off the sidebar, the section strip and Ctrl+K's screen list while its
  route, its keys and every link to it work as before; `menuFor()` still
  sends it, flagged, so its page opens under the section it is declared in
  (`Shell.tsx` finds the group by the declaration). The hidden G-OPS
  "Purchase Requests" entry keeps its keys for the same reason: the API
  routes check `gchain.purchase_requests.*`, but the project's Purchase
  Requisition tab and its routes in `App.tsx` are guarded by
  `gops.purchase_requests.*`. verify-foundation lists the hidden entries.
- **A project's tabs are, in order**: Overview, Costing, Job Orders (both
  2026-10-15 — see "The Accomplishment Report"), Meetings & Records, Request
  for Approval (the `plans` key), Budget Monitoring, Purchase Requisition, Budget Requests, Scope of
  Work (Gantt), Progress & Billing. **Finance and Service are gone**
  (2026-10-15, the owner's call): the invoices show beside their billings on
  Progress & Billing, the overview's "Equipment installed" row opens
  Installed Base filtered to the project (`?jobId=`, a declared lookup
  filter), and "Add equipment" after turnover is in the header's ⋯.
  `GET /jobs/:id/service` and `/cash-advances/for-job/:jobId` stay as reads.
  `TAB_ALIASES` in `ProjectWorkspace.tsx` keeps every old `?tab=` landing:
  `billing` and `finance` → progress, `tasks` → scope, `documents` and
  `activity` → meetings, `service` → overview. A new
  link to a tab uses the new key. (A budget request's notifications link to
  the request's own page, `/g-ops/budget-requests/:id`, not to the tab.)
- **Meetings & Records** is the meetings held for the project
  (`Meeting.jobId`, optional, SetNull; `GET /meetings?jobId=`, the usual
  `visibleWhere`), its documents and its activity. The meeting form offers
  "For project" to anyone who may see projects (`/jobs/lookup?includeClosed=true`)
  and keeps a preset it cannot list; a project's "+ New meeting" opens
  `/g-hr/meetings?new=1&job=<id>`, read once and dropped from the URL. A
  project that does not exist is a 400.
- **Scope of Work is a Gantt chart** (`pages/delivery/ProjectGantt.tsx`): each
  scope line is a phase on its `plannedStart`/`plannedEnd`, its tasks under it
  on `startDate`/`dueDate`, filled to `progressPct`; days in whole weeks from
  the Monday before the earliest date, today marked. No second store: tasks
  are `JobTask` rows through the same `/jobs/:id/tasks` routes (now taking
  `startDate` and `scopeItemId`, the latter checked to be this job's), edited
  in a panel under the chart, never a dialog. Bars are placed with `calc()` on
  `--gantt-cell` — the one token for the day width.
- **The Scope of Work prints** (2026-10-21, the owner's call): Print on the
  tab's card head opens `GET /jobs/:id/scope/pdf` (the project's read rule,
  View Own narrowed as the list is; audited EXPORTED) — the project's facts,
  each phase with its dates (its own, else its tasks' span), working days,
  value and progress (`phasePctFromTasks`), its tasks under it with whoever
  does them, "Not under a scope line" last, the contract value as the total,
  and the Gantt chart as a landscape appendix dated from the earliest planned
  day. A plan, not a decision: no sign-offs. verify-delivery pins it.
- **The kick-off Gantt chart** (2026-10-22, the owner's call, his WESCO UPS
  chart as the sample: "Prepared By (Project Engineer), Checked By
  (Technical Manager), Approved By (Customer) — for the customer kick-off
  meeting approval"; his answers: the engineer is a field on the project,
  routed through the engine, A3 required). The Scope of Work tab on ONE A3
  landscape page through the engine's third door, **`renderSchedule()`**
  (`shared/pdf.ts`): the letterhead, NO. / TASK / START / FINISH / DAYS
  ("13 Oct" over "Day 1"), the weeks and day numbers over the grid, phases
  in dark green with "Day a–b (n working days) date to date", tasks in light
  green, milestones as diamonds and dashed lines with "Day n (date): note"
  under the chart, the planned finish dashed, the legend, the notes, and a
  band along the foot — PROJECT, PLANNED START DATE (DAY 1), PLANNED FINISH
  DATE (DAY n), PREPARED BY (PROJECT ENGINEER), CHECKED BY (TECHNICAL
  MANAGER), APPROVED BY (CUSTOMER), each name dated or "Pending" — under
  "The name, date and time are considered a digital signature of approval."
  Rows shrink to fit one page (11pt the least) and run on under the head
  past it. **Its dates are the project's alone**: Day 1 its Start Date, the
  finish its Target Date, days counted Mon–Sat over the stored holidays
  (`scheduleDates()`); a task's day is `workingDaysBetween(start, date)`,
  an undated task is left off and said. `Job.projectEngineerId` (the
  project form, Modify and the Overview; a job order's engineer when its
  approval builds the project; the engineer's projects are "Mine"),
  `JobTask.isMilestone` (the Gantt panel's tick, ◆ on the tab). **The
  route** is `gantt_chart`, the job's id the document
  (`routes/kickoff.ts`, mounted on `/api/jobs`): seeded "Kick-off Gantt
  chart — technical manager" (PROJECT_MANAGER — the project's own Technical
  Manager, else the technical managers on the engineer's team;
  `preparerSigns`, `standIns`). `Job.scheduleStatus` DRAFT →
  PENDING_APPROVAL → APPROVED; `POST /jobs/:id/kickoff/submit` (in the
  ENGINEER's name, whoever presses it; refused naming what is missing — no
  engineer, no Start or Target Date, nothing planned), `/withdraw`,
  `settleKickoff`, the engine's reopen (back to draft, the customer's
  answer cleared — what they approved changed). The engineer, the Technical
  Manager or `gops.projects.edit_all` prepares it; `GET /:id/kickoff` and
  `/kickoff/pdf` take `requireAnyOrDecider` (a deciding TM with no project
  right reads it while it waits on them). **The customer's approval** is
  `POST /jobs/:id/kickoff/customer` once checked — the Request for
  Approval's answer (`Job.scheduleCustomer*`; a revise needs its remarks,
  never a day to come), shown and recorded by the shared
  `CustomerAnswerCard` (`pages/delivery/PlanApprovals.tsx`). The page is
  the "Kick-off Gantt chart" card over the tab's chart
  (`pages/delivery/ProjectKickoff.tsx`: the people, the dates, what is
  missing, the route, Print A3, Submit / Pull back, the Approval panel and
  the customer's card). The tab's own Print stays the Scope of Work paper
  with values. verify-delivery pins it.
- **A phase's dates change only with the Technical Manager's approval**
  (2026-11-03, the owner's report: "i cannot edit the date of sub heading when
  the project started", then "make sure that it has approval from technical
  manager"). A project's scope lines keep the dates the costing's plan gave
  them; a change is PROPOSED — `PATCH /jobs/:id/scope-items/:itemId
  { plannedStart, plannedEnd }`, `{ fromTasks: true }` for the tasks' span,
  `/scope-items/all { fromTasks: true }` for every phase with dated tasks
  (`gops.projects.edit_all`) — onto `JobScopeItem.proposalPending /
  proposedStart / proposedEnd / proposedById / proposedAt`, and
  `Job.dateChangeStatus` (null, DRAFT, PENDING_APPROVAL) says where the change
  stands; proposing the approved days again drops that phase's proposal.
  `POST /jobs/:id/schedule-change/submit` sends it through the engine as
  `schedule_change` (the job's id the document; seeded "Phase date change —
  technical manager", the PROJECT_MANAGER step — the project's own Technical
  Manager, else the technical managers on the proposer's team; `preparerSigns`,
  `standIns`), `/withdraw` pulls it back (`cancelOpenRequest`), `/discard`
  throws a DRAFT away; no proposal is taken while one waits.
  `settleScheduleChange()` (routes/progress.ts) claims PENDING_APPROVAL and,
  approved, writes the proposed dates onto `plannedStart` / `plannedEnd` in
  the same transaction (one audit row with before and after); returned or
  rejected, the proposal stays a draft. An applied change is never pulled
  back (`onApprovalReopened` answers `may: false`) — propose again. Until
  approved, the S-curve, the Scope of Work paper and the kick-off chart read
  the approved dates. On the chart a phase's name opens the panel (Planned
  start, Planned finish, "Fit to its tasks", Propose), the row says
  "proposed … not yet sent / waiting for approval", and the card shows the
  change (old → new), the route, Send to the Technical Manager, Pull back,
  Discard and the Approval panel; "Fit phases to tasks" shows while a phase
  disagrees with its tasks. `GET /jobs/:id/schedule-change` takes
  `requireAnyOrDecider`.
- **"Plan from costing" is `POST /jobs/:id/tasks/from-costing`**: the
  costing's `ScopeTask`s, planned in working days (`planTasks`), written as
  dated tasks from the project's start date through `workingDayDate()` in
  `shared/day.ts` (Mon–Sat since 2026-10-13; a Sunday start counts from the
  Monday after).
  Only scope lines with NO tasks yet are planned, so a second run overwrites
  nobody's hand work (`{ created, skipped }`); a planned line's dates become
  its tasks' span, which the planned S-curve reads. Audited. Needs a start
  date, and says so.

## The Accomplishment Report (2026-10-15)

The owner's call, with his sample (Accomplishment Report — The Village at
Lipa): the progress report in his format, numbered under its project,
weighed by scope value, written day by day with pictures, approved by the
creator (Project Engineer or Sales) › Technical Manager › Team Leader; and
the costing and the job orders inside the project.

- **Numbers belong to the project**: `reportNumber()` / `billingNumber()`
  in `shared/progressReport.ts` — `GT-PRJ-2026-0112-PR-03`,
  `…-PB-01` — derived from the per-project `reportNo` / `billingNo` (unique
  per project), never `nextNumber`, so two projects never collide.
  `renumberProgressDocs()` (the seed, once, `seed.progressRenumbered`)
  renumbered what was on file, the old number kept as `legacyNumber`, and
  moved SUBMITTED reports to DRAFT. The `progress_report` / `progress_billing`
  numbering types stay listed but issue nothing.
- **Both go through the engine** (rule 2): seeded "Progress report —
  technical manager, team leader" and "Progress billing — …" (TM ROLE, team-
  scoped through `OWN_TEAM_ROLES`; Team Leader SUPERVISOR falling back to
  `team_leader`; `preparerSigns`, `standIns`). `POST /:id/submit` (claimed
  on DRAFT, in the preparer's name, back to DRAFT if refused; a report needs
  a summary or a day), `/withdraw`, `settleProgressReport` /
  `settleProgressBilling` (APPROVED sets `approvedAt` / `approvedById` = the
  last signer; a return goes back to DRAFT; "not applied" after a pull-back).
  The old `/approve` routes and `gops.progress_billing.approve` are gone.
  Record and paper take `requireAnyOrDecider`; a `view_own` holder reads
  only what they prepared. Sales and Industry Specialists hold own-scope
  `progress_billing`; Technical Manager and Team Leader hold `view_all`.
  `ProgressBilling.preparedById` is set at raising (an older billing's
  preparer is its trail's CREATED row).
- **The report's content**: `overallStatus` (`PROGRESS_OVERALL`: On
  schedule, Ahead, Behind, Ongoing – For corrective works, On hold,
  Completed) with a free `overallStatusNote`; `personnelInCharge` and
  `personnelSupport[]` (names, filled at creation from the previous report,
  else the project's first job order, else its PM); Summary
  (`accomplishment`), Key milestones (`milestones`), Remaining works
  (`nextPeriodPlan`), issues, manpower, equipment, weather.
  **`ProgressReportDay`** (date inside the period, actions, findings,
  recommendation, remarks, headcount) through `POST/PUT/DELETE
  /:id/days[/:dayId]`, its pictures attachments on `progress_report_day`
  (read as the report; written on a draft by whoever may edit it).
- **Weights**: each line carries `weightPct` (its scope value over the
  schedule) and `weightedPct` (weight × to-date %), which add up to the
  report's own %. `JobTask.weight` (nullable, 1 when blank; the Gantt task
  panel's "Weight in its phase") gives `phasePctFromTasks()` — Σ weight ×
  progress ÷ Σ weight, DONE = 100 — shown under a line, and `POST
  /:id/lines/:lineId/from-tasks` writes it as the to-date figure (never
  backwards). The Gantt's phase bar reads the same weighted figure.
- **The paper** "Accomplishment Report": Project (location, period, start,
  target, overall status and %), Personnel present, the SOV table with
  Weight and Weighted %, the totals, Summary, Key milestones, Remaining
  works, Issues, then each day with its pictures — the engine's new
  **`photos` section** (JPEG/PNG, three to a row, fitted, captioned; the
  route makes every picture a ≤1200 px JPEG through sharp) — and Prepared
  by plus the route's slots (a report approved by hand before prints its
  approver from the record). The engine shrinks a title word wider than its
  box instead of breaking it. The billing's paper signs the same way.
- **The page** (`ProgressReportDetail`): Submit for approval with the route
  preview, `DocumentApproval` once sent, ⋯ Pull back / Delete, Modify (the
  narrative modal: status, personnel, summary, milestones, remaining works,
  resources), the weighted SOV table with "Use it" from the tasks, and
  Daily accomplishments (+ Add day; each day's Attachments card).
- **Project tabs Costing and Job Orders** after Overview:
  `ProjectCostingCard` (`pages/delivery/ProjectCosting.tsx`) reads
  `/costings/:id` for a costing reader — figures, lines by bucket, the scope
  with each phase's weight, Print and Open costing — else the two figures
  the project carries; `ProjectJobOrders` (`pages/service/JobOrders.tsx`) is
  the register on `?forProject=<jobId>` (orders with that `jobId` OR on the
  quotation the project was won from). The Costing strip entry stays, its
  list gaining a **Project** column ("Converted" + the number); the job
  order list gains **Project built** ("Converted" once approved with its
  project, "Linked" while an open order names one, else "Not yet").

## The owner's thirteen of 2026-10-20

Planned and answered first ("1. default 2. No Signature … 3. Address only,
but always in Gruntechnology Corporation Warehouse …"), built in batches.

### Batch A

- **Request for Approval without the CEO** — see "Request for Approval".
- **An RFQ names no customer** (items 4–5). The supplier's paper (`GET
  /rfqs/:id/pdf?supplier=`) prints a **To** block — the supplier's name and
  address, `Attention: <contact>, <position>`, `Tel No.:`, the email (this
  RFQ row's contact, else the supplier's primary contact) — beside a
  **Deliver to** block, then Project reference ("Project GT-PRJ-…", or
  "Stock replenishment"), Quote by, RFQ no. and Sent: never the project's
  name, site or customer. **Delivery is always the company's warehouse**:
  `warehouseDeliverTo()` in `routes/rfq.ts` — the request's warehouse with
  an address, else the MAIN active one, else the first with an address,
  else the company address, named "<legal name> Warehouse" — stored on the
  RFQ at create; the sheet's PUT no longer takes `deliverTo`, and the
  page shows it read-only. The RFQ's internal paper keeps its tables.
- **A purchase request takes attachments** (item 7): an `Attachments` card
  on its page (`purchase_request`), read as the request is (its register's
  View keys, the requester, or whoever may decide its open request) and
  written while it is a DRAFT or PENDING by whoever may change it; its
  paper prints them behind (`withAttachments`, `?attachments=0` bare).
- **Repayments are never a collection** (item 13). Collections
  (`/g-fin/payments`) is money in FROM A CUSTOMER — the preset
  `register=collections` (`COLLECTION_WHERE` in `routes/finance.ts`), no
  Direction filter, no Money out card. Everything else — money out, and
  money a person pays back (a cash advance's repayment, a salary or
  commission deduction, unspent budget returned) — is **Money out ›
  Payments & Repayments** (`gfin.payments_out`, READ, `/g-fin/payments-out`,
  the same `Payments` screen with `register="other"`): cards Money out,
  Repayments received, Uncleared. `?register=` is `collections`, `other`
  or absent (an unknown one a 400); a holder of `gfin.payments_out` alone
  is held to `other` whatever is asked and gets a 404 on a customer
  collection (`mayReadPayment`). `splitBorrowedRights()` gave the new box
  once to every role holding `gfin.payments.view_all` or `gfin.ap.view_all`.

### Batch E

- **The Operations Budget** (item 12; the owner's answer: yearly, per cost
  category, set by finance, no approval route). G-FIN › Analysis ›
  **Operations Budget** (`gfin.operations_budget`, SETTINGS — the page
  keeps no record of anybody's, so View Own / Edit Own open it like View
  All / Edit All; `/g-fin/operations-budget`, `routes/operationsBudget.ts`
  at `/api/operations-budget`, `pages/finance/OperationsBudget.tsx`).
  `OperationsBudget` is one amount per year × cost category (plus a note),
  replaced whole by `PUT /operations-budget/:year { lines }` (a 0 with no
  note drops the row; one audit row `operations_budget` / the year).
  **Spent is never stored**: `operationsPosition(year)` reads the
  documents that name NO project — expense claims (APPROVED, REIMBURSED,
  SETTLED spent; PENDING_APPROVAL pending; at their total, by claim date)
  and supplier bills with no order and no receiving (goods on an order are
  stock or a project's; APPROVED, PARTIALLY_PAID, PAID spent; at the
  SUBTOTAL, input VAT being recoverable; by bill date) — per category,
  "Not categorised" apart so the lines add up; left = budget − spent −
  pending, `over` when under zero. `GET /operations-budget?year=&
  costCategoryId=` sends the lines, the totals, the years on file and the
  documents behind the figures (a category's row narrows them);
  `GET /operations-budget/pdf?year=` prints it. `splitBorrowedRights()`
  gave View All once to whoever read Budget vs Actual, and View + Edit All
  to whoever edits Finance Settings. Apart from any PROJECT's budget,
  which stays `JobCostEntry` and Budget Monitoring.

### Batch D

- **The Statement of Account** (item 9): `GET /invoices/statement/
  :customerId/pdf?asOf=` (behind the A/R view right, above `/:id`, audited
  on the customer; never a day to come) — landscape, a "Statement for"
  block (the registered name, address, TIN, contact) beside a Summary
  (total due, of it overdue, awaiting countering), **Open invoices** as of
  the day (issued, partly paid or paid; collected BY that day — a payment
  dated after it does not count — and the balance; countered only if by
  that day; days late on the A/R rule, never late until countered), the
  totals, and **Collections** of the ninety days to that day (OR No.,
  method, the invoices applied to, "On account"), signed Prepared by.
  Customer 360's ⋯ and the invoice page's ⋯ print it as of today.

### Batch C

- **The Request for Approval carries the customer's approval** (items 2–3;
  the owner: "No signature, every approval with date/time stamp is the
  proof digital signature"). Once the team has approved it, its requester
  (or edit_all) records the customer's answer — `POST /plans/:id/customer
  { decision: APPROVED | APPROVED_AS_NOTED | REVISE | null, name, position,
  decidedOn, remarks }` (`CUSTOMER_DECISIONS`; who decided is required, a
  revise needs its remarks, never a day to come; null clears it; audited) —
  on the page's **Customer approval** card (in the card, never a dialog),
  stored on `ApprovedPlan.customer*` with who entered it and when. The
  customer's own copy files on `approved_plan_customer` (read as the
  request; written while APPROVED by whoever may record the answer) and
  prints behind the request. The paper prints a **Customer approval**
  section — the recorded answer, else the form with its three choices and
  "Not yet recorded" — and over the sign-offs "The name, date and time are
  considered a digital signature of approval." A request pulled back to
  draft loses the customer's answer (it goes to them again).

### Batch B

- **A returned or pulled-back order lets the canvass change** (item 6).
  `POST /canvasses/:id/reopen { reason }` (`gchain.canvass.edit_all`, the
  award right; `canReopen` on the read; ⋯ "Reopen to change it" on the
  canvass page): only while every order on the award is still a DRAFT —
  returned by its approver or pulled back — or was cancelled; otherwise a
  400 naming the order. Claimed on AWARDED: the award withdrawn (winner
  unticked, AWARDED BY cleared, the reason on its notes), its RFQ CLOSED →
  QUOTED, audited. The draft order stays: awarded again to the same
  supplier it carries on; **awarded to another, the award cancels the
  stale DRAFT orders** of the canvass's other suppliers on its request
  (`cancelReason` "… was awarded to X instead", each audited).
- **Incoming files goods under a product group and prints no price**
  (item 8). `ReceivingItem.categoryId` (the item category): a line that
  will file a NEW item — a no-PO line matched to no item, or a typed order
  line received into a warehouse that `matchTypedItem()` (`shared/
  typedItems.ts`, the one matching rule, shared with `itemForTypedLine`)
  finds no item for — is refused without one ("choose the product group
  … it is a new item"); the new item is filed under it, and on an item
  with none it fills the blank (never overwrites). The Incoming page has a
  Product group column (the item's group read-only, else a select;
  `GET /receivings/options` sends `categories`, `/order/:id` each line's
  `category` and `newItem`). **The Incoming Report paper carries no unit
  cost, amount, total or currency** — No., Code, Part No., Description,
  Product group, Qty, Unit; the screen keeps its figures.
- **An invoice request reserves the BIR printed SI** (item 10).
  `InvoiceRequest.siNumber` ("Reserved SI no." on the form, page and
  paper), carried onto the DRAFT invoice its approval raises (refused back
  to draft if a live invoice took the number meanwhile). **One holder per
  number**: `assertSiNumberFree(si, { invoiceId?, requestId? })` in
  `shared/siNumbers.ts` — a live invoice, or a request still DRAFT or
  PENDING_APPROVAL, case-blind; a 409 naming it — read by the invoice
  routes and the request routes alike. A/R shows "Reserved SI" under an
  uncountered invoice's SI no.
- **The EWT a collection states becomes the invoice's** (item 11, the
  owner's "change"). `PaymentAllocation.ewtWithheld` (typed per invoice on
  Record collection, "as billed" when blank; receipts on invoices only; at
  most 15% of the gross). `withheldOn()` in `shared/finance.ts`, run by
  `refreshSettlement('invoice')`: once any collection of an invoice states
  it, `ewtAmount` is their SUM and `netCollectible` = total − it, the EWT
  it was raised with kept in `Invoice.ewtAsBilled`; with none stating it
  any more (a collection deleted) the billed EWT is back. The payment route
  checks an allocation against what will be owed once its EWT is written.
  The payment page and the Collection Receipt (an "EWT withheld" column
  only where one was typed) show it.

## Request for Approval (2026-10-13)

The owner's call: "replace the Approved Plans with Request for Approval — a
form with internal approval (Technical Manager, Team Leader and the CEO more
than 1 million project costing) and a Drawing Reference Number (it could be
from a CAD J.O.)". `routes/planApprovals.ts` (`/api/plans`),
`pages/delivery/PlanApprovals.tsx`.

- **The record is the old `ApprovedPlan`, routed now.** Its table and keys
  stay (`gops.plans.*` OWNED; the registry label, the project tab and the
  register say "Request for Approval"; `/g-ops/plans` and `?tab=plans`
  hold), with `number` (numbering type `plan_approval`, GT-RFA-2026-0001 —
  indexed, not @unique, because a unique constraint on an existing table
  stops the server's unattended `db push`), `description`, `amount`,
  `cancelReason`, and the statuses DRAFT → PENDING_APPROVAL → APPROVED,
  SUPERSEDED, CANCELLED (FOR_APPROVAL is the old registered-by-hand state:
  the seed moves any left to DRAFT; REJECTED is history). The requester is
  `uploadedById`. **Nobody approves one by hand**: the old `PATCH
  /jobs/:jobId/plans/:planId { status }` and its POST/DELETE are gone.
- **The route is the engine's `plan_approval`** (rule 2): **two signatures
  whatever the amount, never the CEO** (2026-10-20, the owner's call: "only
  the technical manager and team leader … of the team who handles the
  project") — seeded "Request for Approval — technical manager, team leader
  (any amount)" (Technical Manager on the preparer's team, then the Team
  Leader), `preparerSigns` and `standIns`; the two routes of 2026-10-13
  (the second adding the CEO / President over ₱1,000,000) are RETIRED, a
  request pending on one finishing on it. The amount is still the
  PROJECT's contract value, snapshotted onto `amount` at submit.
  `POST /plans/:id/submit` claims DRAFT, numbers a legacy row, refuses with
  no file attached, files the request in the requester's name and goes back
  to DRAFT if the engine refuses; `/withdraw` pulls a pending one back
  (`cancelOpenRequest`, same transaction); `/cancel { reason }` cancels a
  draft or a pending one; `DELETE` takes a draft or a cancelled one
  (`gops.plans.delete` + `canEditRecord`), its files and its CAD link with
  it. `settlePlanApproval()` claims PENDING → APPROVED (dated, `approvedBy`
  the last signer) and SUPERSEDES an earlier approved request on the same
  project and drawing reference (case-blind); a return or a rejection goes
  back to DRAFT; a decision after a cancel is "not applied". The Technical
  Manager and the project engineer raise them (`VIEW_OWN_SELF('gops',
  'plans')`); `audit-workflows.ts` knows.
- **Reading one**: `view_all`, its requester, or — through
  `requireAnyOrDecider` — whoever may decide its open request (a Team
  Leader or the CEO with no right to the module). The files are attachments
  on `approved_plan` with a guard: read as the request, written only on a
  draft by whoever may edit it — what the approvers decide on is what they
  were sent. A request takes drawing files (DWG and the rest, the CAD
  ceiling: `isCadEntity`).
- **The page** `/g-ops/plans/:id` (no Guard — the API decides): RecordHeader
  (Submit for approval, Print, ⋯ Pull back / Cancel request / Delete,
  Modify on a draft), "Submit for approval sends it to …" on a draft
  (`approvalRoute`, `previewSteps`), the `DocumentApproval` panel once sent,
  The request card and the Drawings and documents card. **The paper**
  "Request for Approval" through `renderDocument`: the project, the drawing
  reference, the request, Requested by and one slot per step
  (`approvalSlots`, a draft printing the route it would take), and the files
  behind it (`withAttachments`, `?attachments=0` bare). **The register**
  `/g-ops/plans` is a DataList over `planListWhere()` with its paper
  `GET /plans/pdf`; a project's tab lists its own from `GET /jobs/:id`'s
  `plans`.
- **The form** ("+ New request for approval" on the tab, Modify on a
  draft): what is to be approved, description, drawing reference number,
  revision, discipline, notes — or **From a CAD J.O.**
  (`GET /plans/cad-options?jobId=`: the project's accepted drawings not yet
  raised), which takes the reference and copies the files through
  `requestFromCad()`.

## People Flow (2026-10-13)

The owner's `PEOPLE_FLOW_FROM_START_TO_SEPARATION` file — Onboarding,
Integration, Development & Growth, Retention & Engagement, Separation — as
one path per person (`docs/notes/P-scope-dates-rfa-people-flow-2026-10-13.md`
§6). G-HR › People › **People Flow** (`ghr.people_flow`: `view_all` and
`edit_all` for HR, `view_own` for everyone through the `employee` and
`supervisor` roles), `/g-hr/people-flow` and `/g-hr/people-flow/:employeeId`,
`routes/peopleFlow.ts`, `shared/peopleFlow.ts`, `pages/hr/PeopleFlow.tsx`,
`styles/people-flow.css`, verify-hr.

- **The checklist is data**: `hr.peopleFlow`, a Settings list on HR
  Settings' People Flow card (`SETTING_LISTS` in `routes/hr.ts`, a row
  schema of its own: stage, key, title, description, `dueDays`, `source`).
  Unstored it reads as `PEOPLE_FLOW_DEFAULTS` — the owner's file, eighteen
  items. A key is permanent (rename the title freely); one used twice is a
  400. `dueDays` counts from the hire date for Onboarding and Integration
  and from the last working day for Separation (negative is before it);
  Development and Retention are a steady state with no due date.
- **What HR recorded is `EmployeeFlowItem`** (employee × item key, unique;
  PENDING / DONE / WAIVED / NA, `doneOn` a DATE, notes, who and when). A row
  exists only once HR has said something; the path is the checklist merged
  with the rows and the records on EVERY read (`pathsFor()`: five queries
  whatever the number of people). `PUT /people-flow/:employeeId/items/:key`
  (`edit_all`): DONE on a day (today by default, never tomorrow), WAIVED
  with a reason, NA, or open again; audited as `people_flow` on the
  employee's id. Files on an item are attachments on `employee_flow_item`
  with entityId `<employeeId>~<key>` — read by whoever reads the path,
  written by HR alone; deleting an employee deletes them.
- **Six items follow a record** (`source`, the clearance's rule): the
  probation review ← the latest APPROVED evaluation (REGULARIZE / ABSORB /
  END done; EXTEND still open, saying to when; a regular employee done; a
  project-based, contractual or part-time one not applicable; due at the
  period end), skill building ← VERIFIED training records, notice ← a
  clearance raised, knowledge transfer ← the clearance's handover lines
  (`HANDOVER_SOURCES`, the SUPERVISOR scan's types), access and property ←
  the clearance's other lines AND the login closed, the clearance
  certificate ← the clearance CLEARED. Such an item is never ticked by
  hand (a 400 naming the record), only waived with a reason or put back to
  follow its record; a done one offers nothing.
- **The stage is derived, never stored** — `stageOf()`, pure, on
  'YYYY-MM-DD' keys: SEPARATION once a clearance stands (OPEN, PENDING or
  CLEARED, raised since the hire) or a separation date is on file;
  ONBOARDING for the first `ONBOARDING_DAYS` (30; a future hire is in
  pre-boarding) and after that while an onboarding item is open within the
  new-hire window (the typed period end, else `probationMonths` from the
  hire); INTEGRATION while PROBATIONARY or a TRAINEE, or within the window
  while an integration item is open; then DEVELOPMENT until the first
  anniversary and RETENTION after it. **This departs from the plan's
  "Onboarding while any onboarding item is open"**: on deploy nobody's
  onboarding is recorded, and that rule would have put every employee in
  Onboarding — past the window, only the dates decide. An item is overdue
  only in the stage the person stands in, so nobody is chased for an
  onboarding left open years ago.
- **Who reads**: HR everyone; the person their own (`GET /mine`); a
  supervisor holding `ghr.dashboard.view_all` their DIRECT REPORTS' (the
  clock capture's rule, `mayReadFlow()`); anyone else a 404. `/:employeeId`
  carries no Guard on the web — the API decides.
- **The screens**: for HR, seven tiles (a stage each, With overdue items,
  Probation reviews due — within a week or overdue) over the shared list
  (Employee, Department, Hired, Stage, Open, Overdue, Next; filters `stage`,
  `overdue`, `probation`, `departmentId`), each tile linking to the list it
  counts (the summary is computed under everything but those three filters,
  so a tile equals the list it opens — verify-hr asserts it). The list is
  computed for every visible ACTIVE employee and paged after the stage
  filter. Everybody else: their own path, and — with the dashboard right —
  "My direct reports" (`?reports=true`). The path page is a `RecordHeader`
  (the stage as its pill), a five-step strip and a card per stage; HR's
  "Record…" / "Waive…" opens a panel under the item, never a dialog. The
  employee record has a People Flow tab for `view_all`. The list prints
  (`GET /people-flow/pdf`, above `/:employeeId`, `?ids=`, audited); no
  paper per person.
- **My Work** (`peopleFlowWork()`, appended to `assignedTo`): for HR, the
  open items of each person's current stage that are overdue or due within
  `DUE_SOON_DAYS` (7), ten at most; for the person, their own open
  onboarding items while they stand in Onboarding ("HR ticks it off").

## The purchase requisition page (2026-10-13)

The owner's call: "Purchase request in Project should not be popup window, it
should be a full form with line item and budget allocation, something like in
gasiontech G-CORE" (the mockup, approved first: `docs/mockups/purchase-
requisition-page.png`). `pages/chain/PurchaseRequisitionEditor.tsx`,
`lib/prLines.ts`, the `prq-*` rules in `styles/procurement.css`.

- **One page for New and Modify**, never a dialog: `/g-ops/purchase-requests/
  new?jobId=` (the project's Purchase Requisition tab — the project fixed,
  direct to project), `/g-chain/purchase-requests/new` (the register — Kind
  and Project or Warehouse chosen) and `/…/purchase-requests/:id/edit` on a
  draft (the record page's Modify). `PrModal` and `PrLineModal` are gone; an
  old `?new=1&jobId=` link redirects to `/new`. The record page keeps no line
  buttons of its own — its lines change on the page, with the header.
- **One save**: `POST /purchase-requests` takes `lines[]`, `PUT /purchase-
  requests/:id/sheet` the header and the lines (a line sent with its `id` is
  updated in place, one left out removed — the costing sheet's rule), claimed
  on DRAFT and on the `version` (`updatedAt`) the page read: "changed a moment
  ago — reload". `checkPrLines()` checks every line before the number is
  issued — the item and budget line exist, the line says what it is, a direct-
  to-job line names its budget line (else the item's) or is refused naming it
  — and `writePrLines()` writes them. The single-line routes stay for scripts.
- **A line** is Budget line | Part No. | Item (bold, `PurchaseRequestItem.
  name`) over its description | Unit | Qty | Est. unit cost | Amount
  (`prLineAmount`, the server's `cents()`); `partNumber` and `name` are new
  nullable columns, a name alone is the description too. The request has a
  `preferredSupplier` (text, a hint for purchasing; printed).
- **Filled three ways**: typing in Item asks `GET /purchase-requests/suggest
  ?q=&jobId=` — the project's costing lines, then the item master (a cost only
  to a costing or budget reader or the project's manager, an item's standard
  cost to an item or costing reader); **Add from costing…** (a panel of tick
  boxes, the costing's lines with their quantity); **Import CSV** or a block
  pasted into an empty Item box — `parseDelimited()` / `rowsToPrLines()`,
  pinned by verify-foundation: headings read by name, else the page's column
  order from Part No.; a row that cannot be read is named, never dropped.
- **Budget — live** beside the lines: `GET /purchase-requests/budget?jobId=`
  (`projectBudgetByLine()`, every active category in one GROUP BY, equal to
  Budget Monitoring — verify-chain asserts it) less what the page asks, per
  budget line and overall, red where it goes over and saying whether submit
  will be refused (`procurement.blockOverBudget`). A draft commits nothing.
- **The record page's "Against the project budget" card** leaves the
  request's OWN net commitment out (`GET /purchase-requests/:id`'s
  `budget`): an approved request committed its estimate, and counting it in
  "Already committed" and again as "This request" read as an overspend
  (2026-10-14, the owner's report). The card shows only while the request is
  a draft, pending or approved — once ordered, the order's page holds the
  budget — and its "Submitting it will be blocked" note only before submit.
- **Approval** under the lines: `GET /purchase-requests/route?amount=&jobId=
  &requestId=` (`routeBrief`, the requester's name) through `previewSteps` —
  nobody is picked on the form. "Submit for approval" saves, then submits; a
  refused submit leaves the saved draft and says why.

## A purchase request's Technical Manager is the project's (2026-11-19)

The owner's call: "I want the technical manager who will approve is the Team
Technical Manager who owns the project" — GT-PR-2026-0058, raised by a SIT
engineer on another team's project, named SIT's Technical Manager because a
ROLE step reads the REQUESTER's team.

- **The PR names its project at submit** (`jobId` on `submitForApproval`, as
  the route preview and the draft paper already did), and its Technical
  Manager step is the engine's **PROJECT_MANAGER** type ("The Technical
  Manager on the document or project", the role its fallback): the project's
  own Technical Manager (`Job.projectManagerId`), else — none named, or the
  manager raised it — the Technical Managers on the team that OWNS the project,
  else the requester's team's. A request with no project (stock, a sales order,
  a quotation) is as before.
- **The team that owns a project** is `projectTeamOf()` (`shared/teamPosts.ts`):
  the quotation it was won from (tag, else author), else its costing's author.
  Every PROJECT_MANAGER step with a project and no `ctx.teamId` falls back to
  it (`projectStepTeam` in `shared/approvals.ts` — the kick-off chart, the
  phase date change, a job order on a project too).
- **`holdsStep`** on a PROJECT_MANAGER step with a project: the project's own
  Technical Manager signs it at submit; with none named, a holder of the role
  on the team that owns it — never a Technical Manager of another team.
- **`routePurchaseRequestsByProject()`** (`shared/prTechnicalManager.ts`, the
  seed, once, `seed.prTechnicalManagerByProject20261119`) moved every
  purchase request route's ROLE `technical_manager` step to PROJECT_MANAGER in
  place (row, name, role kept; audited per route) — the seeded route and any
  an administrator made (the live install's "cost controller, technical
  manager, team leader"). A request already pending carries no project and
  keeps its approver. The seeded route is PROJECT_MANAGER from the start.
- verify-chain pins the engine on its own teams and the submit's `jobId`.

## The purchase order page (2026-10-13)

The owner's call, after the requisition page: "do the same full page for
purchase orders". `pages/chain/PurchaseOrderEditor.tsx`, in the requisition
page's dress (`prq-*`) and reusing its `ItemCell` and `lib/prLines.ts`.

- **One page for New and Modify**: `/g-chain/purchase-orders/new` — with
  `?fromRequest=` or `?fromCanvass=` the request's lines are on the page
  before anything is saved — and `/g-chain/purchase-orders/:id/edit` on a
  draft. `NewPoModal`, `PoHeaderModal` and `PoLineModal` are gone; the
  request page's "Raise order" and the canvass's order button open the page,
  and an old `?fromRequest=` / `?fromCanvass=` link on the list redirects.
- **What an order starts with is `orderSource()`** — the request, the
  canvass, the supplier an award decided, the lines still to order (the
  winner's quoted prices, else the request's estimates), with the request
  line's part number and name. `GET /purchase-orders/draft` shows it and
  `POST /purchase-orders` writes it, so the page shows what a save writes.
- **One save**: `POST /` takes `lines[]` (sent without, the source's lines,
  as before); `PUT /:id/sheet` the header and the lines, claimed on DRAFT
  and the `version` read. `checkPoLines()` before the number: a line's
  `requestItemId` must be one of the order's request's, the item and budget
  line exist, a direct-to-job line names its budget line; `writePoLines()`
  keeps a line sent with its id. The awarded supplier still cannot be
  swapped. `PurchaseOrderItem.name` and `partNumber` are new nullable
  columns; the order's paper prints both.
- **The money** is `orderTotals()` in `lib/prLines.ts`, `recalcPo()`'s rule
  to the centavo (verify-foundation pins it), with the "Supplier prices
  include VAT" tick on the page.
- **Budget — on issue**: `GET /purchase-orders/budget?jobId=&requestId=` is
  `projectBudgetByLine()` plus `released` — the request's net commitment per
  budget line, which issuing releases whole before it commits the order's
  lines; the panel shows what is left after issue. Line suggestions are
  `GET /purchase-orders/suggest` (`lineSuggestions()`, the requisition's
  rule behind the order's rights); the route is `GET /purchase-orders/route
  ?amount=&orderId=` at the order's total, in its buyer's name.
- **An importation order** (2026-10-16, the owner's call): the page's
  **Apply VAT** tick (`applyVat` on create, the PATCH and `PUT /:id/sheet`;
  `poVat()`), off → `vatRate` 0 and "prices include VAT" off, the total the
  subtotal; the page, the record and the paper name the order's own
  currency (`formatMoney(x, po.currency)`, "Unit price (USD)") — the budget
  panel stays in the company's.
- **SCORO's discount on the order** (2026-10-23, the owner's call, his
  SCORO bill screen): `PurchaseOrder.discountPct` (a percentage, six
  decimals) and `discountAmount`; `subtotal` stays BEFORE it. `recalcPo()`
  is the quotation's own arithmetic (`quotationTotals`: the discount off
  the subtotal, VAT on what is left, an inclusive order backing it out — at
  0% exactly the order's old rule), and `orderTotals()` in `lib/prLines.ts`
  is its web copy through `quotationMath`. `discountPct` on `POST`, the
  PATCH and `PUT /:id/sheet` (0–100). The page's Summary has the Discount
  box with the quotation editor's Σ **`DiscountCalculator`** (set the sum
  wanted, excl or incl tax), "Sum after discount" under it; the record's
  Subtotal card says the discount; the paper prints "Less: discount (x%)"
  and "Sum after discount". **What the goods cost is the price after it**:
  `receiptUnitCost()` takes the order's price × `discountFactor(order)`
  (tiers 3–4 — a landed cost or a request's declared value is already the
  real figure), so the Incoming, the stock and the landed total read it; a
  standalone project order commits its lines after it. verify-chain pins
  the arithmetic, the paper and a receipt at 67.50 off 75 less 10%.
- **A purchase order takes attachments** (2026-10-23, the owner's call):
  the `Attachments` card on the order page (`purchase_order` — the
  supplier's quotation, a drawing, the signed copy), read by whoever reads
  the order (its View keys, its buyer, or a decider through `mayDecide`),
  written by whoever may change it while not cancelled; deleting the order
  takes them. The paper goes to the supplier, so Print stays bare and
  `?attachments=1` (⋯ › "Print with attachments") puts them behind it.
- **The order's paper goes to the supplier, in the owner's layout**
  (2026-10-14, `docs/mockups/purchase-order-layout.pptx`, his slide):
  the title in bold (`titleBold`, this document only), "Date: …" under
  the number (`renderDocument`'s `numberNote`); DETAILS
  is columns (`details`, an array of columns: the quotation reference
  over the delivery date, the terms beside them), and the section after
  it follows straight on rather than at the fixed DETAILS height; then
  **Supplier** and **Ship to** side by side as unlabelled 8.5pt address
  blocks (the engine's `blocks` section) — the supplier's name, address,
  the contact's mobile (else the supplier's phone), the contact person
  (primary, else first) and email; our registered name, the order's
  Deliver to (else the company's address), the company's phone and
  email, and the buyer who prepared it with their position (the owner's
  second slide, 2026-10-14). Then the lines, totals
  and notes, and over the sign-offs the italic "The name, date and time
  are considered a digital signature of approval." (`signoffNote`). Never
  "For" (internal), the supplier's TIN, the purchase request or a Status
  line — a draft or pending order says "DRAFT — NOT YET ISSUED." in the
  footer note, a cancelled one "CANCELLED.". `PurchaseOrder.quoteRef`
  (nullable) is the supplier's quotation no. — "Quotation ref." on the
  order page, filled from the awarded canvass row's `quoteRef`, editable
  while a draft.

## G-CHAIN's flows (2026-10-14)

The owner's six of 2026-10-14 (`docs/notes/P-chain-flow-2026-10-14.md`,
previews `docs/mockups/chain-flow-*.png`), built push by push.

- **The divisions run G-OPS, G-CHAIN, G-FIN, G-HR** — the registry's
  module order (the launcher's `DIVISIONS` in `pages/Home.tsx`, the top
  bar and Ctrl+K follow it); verify-foundation pins it with the strips.
- **Procurement** is Purchase Requests, RFQ, Canvass, Purchase Orders and
  **Warehouse** is Incoming, Inventory, Pull-out Slips, Borrow Slips,
  Outgoing (the owner's order of 2026-10-18) (`PROCUREMENT_STRIP` / `WAREHOUSE_STRIP` in verify-foundation, the
  strips as built so far). **Incoming and Outgoing are Receiving and Stock
  Issuance renamed**: the registry KEYS (`receiving`, `stock_issuance`) and
  every permission string stay, so no right moved; the paths are
  `/g-chain/incoming` and `/g-chain/outgoing`, and the old
  `/g-chain/receiving[/:id]` and `/g-chain/stock-issuance[/:id]` land there
  (`MovedTo` in `App.tsx`, the query kept) — notifications already sent
  carry the old links. The papers are "Incoming", "Outgoing" and the slip's
  "Delivery Receipt" (since 2026-10-15); the numbering labels "Incoming Report" and "Outgoing Slip" (the
  seed updates labels only, so RR and SI stay unless an administrator
  changes them).
- **The Request for Quotation is its own document** (push 2;
  `routes/rfq.ts` at `/api/rfqs`, `pages/chain/Rfq.tsx`, `gchain.rfq.*`
  OWNED, numbering type `rfq` — GT-RFQ-2026-0001). It is raised FROM an
  APPROVED (or partially ordered) purchase request — the request page's
  "Request quotations", its one next step, or "+ New RFQ", which asks which
  approved request first (`GET /rfqs/requests`) — and asks some or all of
  its lines (`RfqItem`; a line already on another open RFQ starts unticked
  and says so, `GET /rfqs/source`). **No approval route**: an enquiry
  decides nothing. DRAFT → SENT ("Mark sent", which dates it and each
  supplier row) → QUOTED (the first quote) → CLOSED (its canvass awarded,
  push 3); CANCELLED with a reason from any open state, refused while a
  canvass compares it. **One save** (`POST /rfqs`, `PUT /rfqs/:id/sheet`,
  claimed on `version`; a field left out is kept): the header (Quote by,
  Deliver to — the project's site, else the warehouse — the terms printed
  for every supplier, internal notes), the lines while a draft, and the
  suppliers asked (`RfqSupplier`, a row's own Attention / Tel / Email,
  filled from the supplier's primary contact by `GET /rfqs/contacts`).
  Once sent its lines are fixed; a supplier added later is asked that day;
  a supplier who quoted is never removed. **Quotes** are recorded per line
  asked (`RfqQuote`, `PUT /rfqs/:id/suppliers/:rowId/quote`; a line left
  blank is not quoted) with their quotation no., received date, lead time,
  terms and validity, in a panel under the suppliers (never a dialog), the
  supplier's own paper attached to the row (`rfq_supplier`, guarded as the
  RFQ is read; written while open by whoever may edit it). **Printed
  only** (the owner's call — no email): `GET /rfqs/:id/pdf?supplier=` is
  ONE supplier's paper, addressed to them, every line with blank Unit
  price, Amount and Lead time columns for them to fill, never another
  supplier's name or price; without it the RFQ whole, with each supplier's
  totals. Both print **Prepared by** with its timestamp and nothing else to
  sign (rule 6: the people who acted). The list (`rfqListWhere`, its paper
  `GET /rfqs/pdf`, `?ids=`), Ctrl+K and the audit trail as every register.
  A purchase request is not cancelled while an RFQ is open on it, and its
  delete takes its cancelled RFQs' files. **The canvass gave the RFQ its
  code**: `moveCanvassCode()` (`shared/canvassCode.ts`, the seed, once,
  marked `seed.canvassCountersMoved`, audited) moves the canvass's numbering
  from 'RFQ' to 'CVS' — the template AND every period counter, because a
  counter prints with its own copy of the code (Admin › Numbering changes
  every row for the same reason); the first version moved the template
  alone under `seed.canvassCodeMoved`, so an install that ran it is put
  right once. Only while the template carries 'RFQ' or 'CVS' — an
  administrator's own code stays. Numbers already issued keep their print.
  Procurement holds `gchain.rfq.*`, Back Support reads them.
- **The canvass is the COMPARISON SHEET** (push 3; the owner's sample
  sheet). "Start canvass" on the RFQ page (its next step once a quote is
  in; `POST /canvasses { rfqId, supplierRowIds? }`) raises it from an RFQ
  that went out, one live sheet per RFQ, and SNAPSHOTS the RFQ's lines
  (`Canvass.lineIds`), the suppliers that quoted — six at most
  (`MAX_SHEET_SUPPLIERS`; more and the page asks which six) — with their
  quotes, contact, lead time, terms and quotation no. (`CanvassSupplier.
  rfqSupplierId`); a quote changed on the RFQ later moves nothing until
  "Refresh from RFQ" (⋯, edit_all, OPEN only) copies again. A canvass from
  a request with no RFQ (`{ requestId }`, a quote already in hand) still
  compares every line, suppliers typed on it — `lineIds` empty is "every
  line", as every canvass before. **The arithmetic is
  `canvassFigures()`** (`shared/canvassMath.ts`, pure, verify-chain): the
  REFERENCE BUDGET is the request's estimated amount over the sheet's
  lines; per supplier `total` = Σ qty × price over the lines it quoted
  (centavos, half away from zero), `savings` = the estimate over THOSE
  lines less the total, `savingsPct` to two decimals; a partial quote says
  "n of m lines" / "on the lines quoted" and is never "lowest complete".
  The buyer may **Recommend** a column (`PATCH { recommendedRowId }`, the
  opener or edit_all — the header's primary button becomes "Award to …");
  **Award** (edit_all) is claimed on OPEN, records `awardedById` /
  `awardedAt`, refuses a supplier that quoted none of the sheet's lines and
  CLOSES the RFQ; the order then takes only the lines the winner quoted.
  Cancelling an award no order was placed on opens the RFQ again (QUOTED);
  an RFQ is not cancelled while a live sheet compares it. Prices typed on
  the sheet only for its own lines, audited. **The paper** `GET
  /canvasses/:id/pdf` is LANDSCAPE "Canvass Sheet": the reference line (PR
  and its approval date, RFQ, project), the lines with the reference
  budget's unit cost and amount, then per supplier a unit cost and amount
  under its name, Tel No. and contact — the table's **`groups`** band, a
  `renderDocument` table option naming runs of columns over the head,
  redrawn with it on every page — "not quoted" where it gave none; then
  TOTAL, SAVINGS vs reference budget (pesos | %) and Lead time · Terms,
  each figure in its own column (those rows are the sheet's structure, as
  a costing's subtotals are the estimate's); three suppliers to a table, a
  second table for four to six; Remarks (`notes`, with the
  recommendation); the order raised; signed **CANVASSED BY** (the opener,
  its timestamp) and **AWARDED BY** ("Pending" until awarded).
  **The award is LINE BY LINE** (2026-11-04, the owner's call: "the
  purchase request is a bundle of materials that can be purchased from
  different suppliers"): `CanvassQuote.awarded` marks each line's ONE
  winner, `CanvassSupplier.isSelected` every supplier winning a line.
  `POST /canvasses/:id/award { lines: { <request line>: <supplier row> |
  null } }` (`awardLines()`; edit_all, claimed on OPEN) refuses a pick on a
  line that supplier did not quote and a pick-less award; a line left null
  is NOT awarded — it stays on the request to buy later. The old
  `/award/:supplierRowId` awards every sheet line that supplier quoted. The
  figures are `awardSummary()` / `lowestPerLine()` in
  `shared/canvassMath.ts` (web copy `lib/canvassMath.ts`, pinned equal by
  verify-foundation): each winner over its own lines, the award their sum,
  the lines not awarded. **One order per winner**: `orderSource(…,
  supplierId)` takes only that winner's awarded lines (`GET
  /purchase-orders/draft?canvassId=&supplierId=`, the editor's
  `?fromCanvass=&supplier=`; with several winners and none named it is a
  400). Awarding a reopened canvass again cancels the DRAFT orders it no
  longer stands behind (a supplier winning nothing now, or an order holding
  a sheet line its supplier no longer wins); reopen clears the line awards.
  The page's "Awarded to" column (a select per line while open), the
  "Award by line" card (Lowest price per line, All to the recommended,
  Clear, each winner's lines and figures, then "Raise order" per winner),
  the header's "Award to N suppliers"; the paper marks each awarded cell
  and adds an Award table (TOTAL AWARDED, Not awarded); the list, its paper
  and G-CHAIN's canvass report read the award's own total and winners.
  `backfillLineAwards()` (`shared/canvassAwards.ts`, the seed, every
  deploy, idempotent) marked the lines of canvasses awarded before. The list
  (`canvassListWhere`, view_own narrowed to what one opened, filters
  `status`, `rfqId`, `requestId`, `supplierId`) shows the RFQ, the
  reference budget and the saving of the award (else the lowest complete
  quote), with Open and Awarded cards; its paper is landscape. The page is
  `pages/chain/Canvass.tsx` (moved out of `Orders.tsx`).
- **Incoming and Outgoing go for approval** (push 4a; the owner's call:
  "approval of his/her report to"). Seeded "Incoming — the receiver's
  supervisor" (`receiving`) and "Outgoing — the issuer's supervisor"
  (`stock_issue`): one SUPERVISOR step each, the warehouse person's
  "Reports to", falling back to the new **Warehouse Supervisor** role
  (`warehouse_supervisor`, seeded from the warehouse role's rights) on
  their team, else any holder. **Assign "Reports to" on every warehouse
  login, or give somebody Warehouse Supervisor** — until then a submit is
  refused for want of an approver and `audit-workflows.ts` says so.
  `ReceivingStatus` DRAFT → PENDING_APPROVAL → RECEIVED, or CANCELLED with
  `cancelReason` (the column defaults to RECEIVED, so every report on file
  stays as it was); `IssueStatus` gains PENDING_APPROVAL. **A draft moves
  nothing**: `POST /receivings` saves a DRAFT while the route is active
  (`needsApproval` in its answer) and posts at once only when the route is
  switched off — the sales order's rule; `/submit` claims the draft on
  `updatedAt`, files the request in the RECEIVER's name, and goes back to
  DRAFT if the engine refuses; `/withdraw` and `/cancel { reason }`
  withdraw through `cancelOpenRequest` in the same transaction. A report
  waiting for approval COUNTS against what its order can still take
  (`checkOutstanding`), so two cannot both receive the last ten; a
  cancelled one gives it back. `settleReceiving()` / `settleStockIssue()`
  (exported, idempotent) claim PENDING_APPROVAL and post in the same
  transaction — the stock, the order's received quantities and status,
  the job's commitment and cost (`postReceiving`, `postStockIssue`, the one
  posting each, shared with the unrouted path); a return or rejection puts
  it back to a draft; a decision after a cancel or withdrawal is "… — not
  applied"; an approval the shelf or the order can no longer honour goes
  back to a draft, said on its trail and by a `warehouse.not_posted` bell,
  never half posted. **Issue is refused while the Outgoing route is
  active** ("goes for approval"); a slip is checked against the shelf at
  submit. Only goods RECEIVED count anywhere money looks: a supplier bill
  is matched to a RECEIVED report only (`billLinks`), finance's unbilled
  queue, Supplier 360 and the Incoming list's "Total received" (the rest in
  brackets) read RECEIVED. **Attachments**: the packing list, the DR and
  photos on `receiving`, the signed gate pass on `stock_issue` — read as
  the document is (a decider through `mayDecide`), written while DRAFT or
  pending by whoever may move it on — and both papers print them behind
  (`withAttachments`, `?attachments=0` bare). The papers sign RECEIVED BY /
  PREPARED BY, then the route's step ("Pending" until signed), then on
  the Delivery Receipt the driver and the receiver (see "Outgoing is the
  requestor's RECEIVE PROOF"); an unrouted slip still prints "Issued by".
  The record pages show "Submit for approval sends it to …", the Approval
  panel once sent, and Pull back / Cancel in ⋯; the supervisor's door is
  `requireAnyOrDecider` on the record and its paper.
- **Incoming Reports, with or without a purchase order** (2026-10-14,
  the owner's call). `Receiving.orderId` and `ReceivingItem.orderItemId`
  are nullable: a report WITHOUT an order names `supplierId` or
  `sourceName`, a `reason`, a warehouse (required), and per line an item
  (`ReceivingItem.itemId`, `partNumber` — filled from the item master,
  typed over, printed and searched — `description`, `unit`) with the unit cost it is
  taken into stock at; approved, it builds stock only — no order, no
  project, no supplier bill (finance's unbilled queue and bill matching
  skip it). `checkReceivingSheet()` is the one check for create and
  `PUT /receivings/:id/sheet` (a draft, modified whole, claimed on
  `version`); `postReceiving()` posts either kind. The page is
  `pages/chain/IncomingEditor.tsx` (`/g-chain/incoming/new`,
  `?order=` from the purchase order's "Receive goods" — the pop-up is gone;
  `/:id/edit` on a draft), fed by `GET /receivings/options`, `/order/:id`
  (each line's ordered, received, pending and left), `/items` and
  `/route`, all behind the receiving rights. The list is **Incoming
  Reports** (+ New incoming, a From column, cards, `?against=order|none`).
  **The route is "Incoming — back support, purchasing manager"**
  (`preparerSigns`, `standIns`; Back Support team-scoped), the
  supervisor's route RETIRED. **A line need not be picked from the item
  master** (2026-10-16, the owner's report: "Can't save"): typed by part
  number or description, it takes the one active item whose part number or
  code (else name) matches, else a new item is filed in the save's
  transaction (`fileNewItems()`); two matches are a 400 asking to pick. **A stock order's line typed without an item still builds stock**
  when received (2026-10-16, the owner's report: "received but not in
  inventory" — `postReceiving` skipped it silently): `itemForTypedLine()`
  (`shared/typedItems.ts`) matches or files its item and links the order
  line; `repairTypedStockReceipts()` (the seed, every deploy, idempotent)
  posted the receipts made before, at their own cost and date. The paper is the purchase order's dress:
  ORDER DETAILS, Received from / Received at, the lines, Prepared by and
  the steps. The record page has no web Guard (the API decides — the
  approvers may hold no warehouse right). verify-chain pins both kinds.
- **The inventory screen** (2026-10-14, then the owner's PPTX of
  2026-10-15): cards (Total items, Total valuation, Reorder warning,
  Critical, Pending POs) from the list's `summary` under its own query; a
  **category tile** per item category (its items, value, low/critical
  flags, what it covers — `ItemCategory.description`, `sortOrder`; the
  first eight always, any other holding stock), each a link that sets
  `?categoryId=`; Filters Category, **Stock status** (`?state=`), Warehouse,
  Reorder; columns Part number, Item description, Category, **Brand / OEM**
  (`Item.brand` — the manufacturer, not the supplier; the item form, the
  import's `Brand` column, the item paper), Bin / Rack
  (`InventoryBalance.locationId`, set on the stock card by
  `gchain.inventory.edit_all` through `PATCH /inventory/balances/:id`, or
  by a receipt into a named bin while empty), Stock qty, Unit cost, Reorder
  pt, Status (the six cards one row of six equal columns, the eight tiles
  two even rows of four at one height — `.kpi-grid.list-summary:has(>
  .inv-cats)` in `styles/procurement.css`, 2026-10-18, the owner: "card size
  are not standard"); a "Stock value by category" bar chart; the movement log
  under it, and "+ New incoming" in the list's toolbar (the Quick
  operations card went on 2026-10-18, rule 9: the stock report is the
  Report button and ⋯ › Print). **`stockState()` in `shared/chain.ts` is the
  one rule**: CRITICAL (nothing available, or at/under `minStock`),
  LOW_STOCK (at/under the reorder level), ON_ORDER (either, with an issued
  PO still to arrive), IN_STOCK — the column, the filter, the cards, the
  tiles and the paper. The seed adds the owner's eight categories (PMP,
  CTL, INS, PRT, CNS, FLT, DRY, PIP) and moves the first nine after them.
- **The automatic reorder** (2026-10-15, the owner's call: "Automatic").
  `shared/reorder.ts`: `issueStock` and `borrowStock` queue the item and
  warehouse (`queueReorderCheck`, run ~1 s after, outside the caller's
  transaction; an item master save that touches the level queues it too);
  `runReorderCheck()` adds an item at or under its reorder level, with
  nothing already on the way (open request lines left to order, issued POs
  left to receive), to its warehouse's ONE `PurchaseRequest.autoReorder`
  DRAFT stock replenishment — under an advisory lock, never twice —
  quantity 2 × level − available − on the way, the estimate the item's
  standard cost (else last, else average), the line's description saying
  why. **The system never submits it** (rule 2): the requester — the first
  active Warehouse Supervisor, else the Purchasing Manager (the seed gives
  the supervisor own-scope purchase-request rights and delete) — is told
  (`reorder.raised`) and checks and submits it. With neither role held,
  nothing is raised and the trail says why. verify-chain pins it.
- **Only the Warehouse Officer and the person they report to RAISE an
  Outgoing slip** (2026-11-24, the owner's call: "make this outgoing creation
  only for Jeric and where he reports to"). `mayRaiseOutgoing(me)` in
  `shared/outgoingRaisers.ts`: a super admin, or a holder of
  `gchain.stock_issuance.create` who holds the `warehouse_supervisor` role
  (Warehouse Officer — Jeric Gasiong) or is the active "Reports to" of an
  active holder of it (Dina Gasiong), or holds `ceo` (CEO / President,
  Carter Gasiong — added the same day). `POST /stock-issues`, `/:id/submit`
  and `/:id/issue` refuse anyone else (403, `OUTGOING_RAISER_REFUSAL`); the
  list's summary and `/options` send `canRaise`, which shows "+ New
  outgoing" and the editor's Save / Submit; `canSubmit` / `canIssue` on a
  slip read it. Create on Admin › Roles alone no longer raises one; reading,
  confirming receipt and the rest are unchanged. verify-chain pins it.
- **A pull-out slip shows its COST on its page, never on its paper**
  (2026-11-24, the owner's call): the record page's Items table adds Unit
  cost and Amount (the warehouse's average — an estimate until it is pulled
  out, fixed then) and a Total cost row; the PDF stays cost-free. Expected
  back must be on or after the pull-out date (a half-typed year read "Dec
  31, 1").
- **Outgoing is the requestor's RECEIVE PROOF** (2026-10-15, the owner's
  call: "Outgoing = internal receive proof to the requestor … no customer
  involved"; his "Outgoing Delivery Receipt Slip" as the guide).
  `pages/chain/Outgoing.tsx` holds the list, the PAGE editor
  (`/g-chain/outgoing/new`, `/:id/edit` on a draft — the modals and the
  per-line routes' UI are gone) and the record page, which has no web
  Guard: the API lets in the register's readers, the supervisor while it
  waits on them, and **the person it was issued to** (`issuedToId`,
  `visibleIssue`, the attachment guard), who may hold no warehouse right.
  The slip names who asked (`issuedToId`, else a name for someone with no
  login), `referenceNo`, `deliverTo`, `carrier`, `driverName`, the
  `instructions` (terms of receipt — `OUTGOING_TERMS` on a new slip,
  editable) and per line `serialNo`, `condition`, `remarks`, `sortOrder`.
  One save: `POST /stock-issues { lines }` and `PUT /:id/sheet` (DRAFT,
  claimed on `version`, lines replaced and re-priced) through
  `checkIssueLines()` — each item held at the warehouse with that much
  AVAILABLE, a project line's budget line from the item — before a number
  is issued; `GET /stock-issues/options` (warehouses, what one holds, the
  terms) and `/route` sit above `/:id`. **Issued, the receiver confirms
  it**: `POST /:id/receive { note }` — the person it went to, or
  `edit_all` recording a signed paper copy (the note says who entered it
  for whom) — once, claimed on `receivedAt` being empty; the issuer is
  told (`warehouse.received`). Issue and approval tell the receiver
  (`warehouse.issued_to_you`) and My Work lists their unconfirmed slips.
  The list: Requested by and Received columns, `?received=yes|no` and
  `?warehouseId=`, cards Waiting for approval / Drafts / Issued / Not yet
  confirmed received, counted under everything but those two filters
  (`issueListWhere` → `{ base, where }`). **The paper is a "Delivery
  Receipt" with no prices**: DELIVERY DETAILS (reference, project, dispatch
  warehouse, carrier), "Received by" beside "Deliver to", the items with
  serial and condition, the purpose, notes, terms and what was noted on
  receipt, then Prepared & dispatched by → the route's step → Delivered by
  (the driver, dated at issue) → Received in good order by (dated when
  confirmed, "Pending" until). A list paper is "Outgoing", its rows
  "outgoing slips".
- **An email prints on ONE line** (2026-10-14, the owner's call): in the
  `blocks` sections and `renderDocument`'s sign-offs an address too wide
  for its column is drawn smaller (`fitSize()`, 6pt the floor), never
  broken; an email in a block is never underlined.
- **Anyone asks to borrow** (push 4b; the owner's call: "anyone can request
  to borrow; approval by the Team Leader / Technical Manager they report to
  or within the team; the warehouse processes it, with its reports-to's
  approval"). `gchain.borrow_slips` is OWNED_KEPT now and the `employee`
  role holds its own scope, so everyone has Borrow Slips. `BorrowStatus`
  gains DRAFT → PENDING_APPROVAL → APPROVED before OUT, and CANCELLED with
  `cancelReason`; `requestedById`, `neededOn` and `releasedAt` are new and
  `issuedById` (who RELEASED it) is null until the release. **Nothing leaves
  the shelf before the release**: `POST /borrow-slips` saves a DRAFT request
  in the caller's own name (a borrower or `borrowerId` for somebody else is
  the warehouse's alone — `edit_all` writes a walk-in's slip), checked
  against what the warehouse holds AVAILABLE and never due back before
  today (`checkBorrowSheet`); `PUT /:id/sheet` modifies a draft whole;
  `/submit` (in the REQUESTER's name), `/withdraw` and `/cancel { reason }`
  (draft, pending or approved — the warehouse's "not on the shelf" tells
  the requester) as every routed document; `POST /:id/release` (`edit_all`)
  claims APPROVED and moves every line out of available in the same
  transaction (`lendItems`), dated that day; `/return` takes only a slip
  on loan. Route switched off: the warehouse's own slip goes OUT at once,
  anyone else's is saved APPROVED for the release. Seeded **"Borrow slip —
  team leader, warehouse"** (`preparerSigns`): step 1 SUPERVISOR named Team
  Leader / Technical Manager — the "Reports to", else Team Leaders on the
  requester's team — **plus every Technical Manager on the requester's own
  team**: the engine's new **`ApprovalStep.alsoRoleIds`** (SUPERVISOR only;
  `teamHoldersOf()` in `shared/approvals.ts`, strictly the team, never
  every holder; `holdsStep` counts them, so a Technical Manager's own
  request is signed at submit; Admin › Approval Workflows edits it as "Also
  decides it, on the requester's team" and a PUT that leaves it out keeps
  it), then step 2 ROLE `warehouse_supervisor`. Approval tells the warehouse
  (`borrow.to_release`, the warehouse and Warehouse Supervisor roles); the
  release tells the requester and borrower. Reading: `view_all`, or the
  requester / borrower (`view_own`), or a decider through
  `requireAnyOrDecider` — the record page has no web Guard. The list
  (`borrowListWhere` → `{ base, where }`, Mine · All for the warehouse,
  Mine only otherwise) carries summary cards — Waiting for approval, To
  release, On loan, Overdue — and prints; the slip's own paper `GET
  /:id/pdf` signs REQUESTED BY, the two steps and RELEASED BY (ISSUED BY on
  a slip from before requests). My Work lists the warehouse's approved
  requests to release and what a person holds due back within three days.
  The clearance scan counts only slips on loan. `pages/chain/
  BorrowSlips.tsx` holds the list, the request page (`/new`, `/:id/edit`)
  and the slip, moved out of `Warehouse.tsx`.
- **G-CHAIN › Reports is one report per menu over a chosen range**
  (2026-10-15, the owner's call: "Report button is per menu, any applicable
  in the list, selectable time range"; his examples: monthly incoming goods
  by quantity or value, a supplier's monthly total cost).
  `routes/chainReports.ts` at `/api/chain-reports/:kind` (`?from=&to=`,
  Manila days through `parseRange`; `.csv` and `.pdf` twins above it, each
  audited `chain_report` / EXPORTED before the bytes go out) and
  `pages/chain/ChainReports.tsx` (`/g-chain/reports?kind=&from=&to=`; the
  presets This month, Last month, This quarter, Year to date, Last 12
  months, or typed dates; Export CSV and Print). The kinds are the strips'
  menus — `overview`, `purchase-requests`, `rfq`, `canvass`,
  `purchase-orders`, `incoming`, `inventory`, `outgoing`, `borrow`,
  `pullout` (`REPORT_KINDS`, the web's copy names each list) — and every
  report is one shape: `cards`, a `series` with a row for EVERY month of
  the range (zero when empty; `Series`, keyed by `manilaMonthKey`) and the
  menu's `tables` (By supplier / project / status / purpose …, the top ten
  or fifteen by value). **No table, and none must be acquired**: every
  figure is read off the documents the menus record, and verify-chain
  reconciles the outgoing report to the issued slips of its range. The
  purchase-orders report prints the owner's example as a matrix, "Supplier
  by month", while the range fits twelve months. `gchain.reports` is READ
  — `view_all` is the whole right, for the twins too (never an undefined
  export key). **Every G-CHAIN list carries a Report button**:
  `reportPath` on `DataList` (beside the screen's actions, rule 9) opens
  the page with that list's kind preset. The old Supply Chain Reports page
  (stock by warehouse, needs reordering, overdue borrows) is the `overview`
  kind. **The engine is shared** (2026-10-15, when G-FIN's
  reports came): `shared/reportKit.ts` holds the report shape (`Report`,
  with an optional `series.head` — "Age", "Week" — and a `filterLine`),
  `Series` (a period per row, the Manila month unless a report gives its
  own key), `tally`, `byValue`, `monthsOf` and `mountReports()`, which puts
  `/:kind.csv`, `/:kind.pdf` and `/:kind` on a router with the menu's view
  right, a per-kind right (`rights`) and the audit type; the paper says "As
  of" when from and to are one day. The web page is
  `components/ReportPage.tsx` (a kind's `mode`: `range`, `asOf` or
  `ahead`, with their presets; `controls` and `extraKeys` for a division's
  own narrowing, in the URL); `ChainReports` is a wrapper over it.
- **The borrow slip is the EQUIPMENT & TOOL BORROWER'S SLIP** (2026-10-15,
  the owner's form as the guide). `BorrowSlip.borrowType` (`BorrowType`:
  Internal / office use, On-site project / customer site, Personal request,
  R&D / testing — `BORROW_TYPES`; the editor requires it, the API and a slip
  from before leave it null), `siteLocation`, `contactNo` (for a borrower
  with no login; a login's own number prints otherwise), and per line
  `conditionOut` and `conditionBack`. **The return clearance** is recorded
  by the return (`POST /:id/return { items[{itemId, quantity,
  conditionBack}], returnedCondition, note }`): `returnedCondition`
  (`ReturnCondition`: Complete / good, Damaged, Missing parts —
  `RETURN_CONDITIONS`; a return that says nothing and brings everything
  back is Complete / good), `returnNote`, `inspectedById` and `inspectedAt`
  — whoever received it, dated; the last return's word stands. The list
  filters by `?borrowType=` (an unknown one is a 400) and searches the site.
  The paper "Borrower's Slip" prints the form's five sections: BORROWER'S
  DETAILS (name, employee no., department, contact, borrowing type,
  warehouse, needed on, expected return), EQUIPMENT & TOOL DETAILS (part
  no., serial, condition out, what came back and how), REASON FOR BORROWING
  (project, site, purpose, notes), the sign-offs (Requested by, the two
  steps, Released by), and RETURN CLEARANCE — the custodian's record once
  anything is back, else the lines left blank for them while it is out;
  "REQUEST — NOT YET RELEASED" in the foot until then.
- **Pull-out slips** (push 4c; the owner's call: "Pull-out Slip — approved
  Sales Order, or from Purchase Request"; "if no project was created, the
  sales order is enough"). `PulloutSlip` + `PulloutItem` (new tables;
  numbering `pullout_slip`, GT-PS-2026-0001; `gchain.pullout_slips`
  SHARED_KEPT, held by the warehouse roles; Warehouse › **Pull-out Slips**,
  third on the strip since 2026-10-18 — verify-foundation pins it), `routes/pullouts.ts` at
  `/api/pullout-slips`, `pages/chain/PulloutSlips.tsx`. `kind` SALES_ORDER
  (an ISSUED order — the customer's delivery) or PURCHASE_REQUEST (an
  APPROVED or partly ordered DIRECT_TO_JOB request — the project takes from
  the shelf instead of buying; a stock-replenishment request is refused).
  `loadSource()` is the one reading of a source: its lines with what is
  LEFT (a sales order line less what pending and pulled-out slips took; a
  request line less `orderedQty`, `pulledQty` and pending slips) and, for a
  sales order line, the item whose part number or code matches; the project
  charged is the request's, or the one built from the order's quotation,
  else none. `checkSheet()` is the one rule for create, modify, submit and
  posting: each line answers a source line and takes no more than is left,
  a request line that names its item takes that item, the warehouse holds
  enough AVAILABLE, and a project charged knows each line's budget line.
  DRAFT → PENDING_APPROVAL → PULLED_OUT, or CANCELLED with its reason;
  seeded **"Pull-out slip — the warehouse's supervisor"** (SUPERVISOR,
  fallback `warehouse_supervisor`); with the route off "Pull out" posts at
  once (the Outgoing rule). **Posting is `postPullout()`**, in the claim's
  transaction: the stock out at the warehouse's average (`issueStock`); a
  request line's new **`PurchaseRequestItem.pulledQty`** grows — what is
  left to order is quantity − ordered − pulled (`fromRequestItem`, the PO's
  "fully ordered" test), the request becomes PARTIALLY_ORDERED or ORDERED as
  it is covered, and its commitment is released by the pulled quantity at
  its estimate; a project is charged INCURRED + CONSUMED by budget line, the
  stock issue's rule; a sales order with no project posts no job cost.
  `settlePullout()` (exported, idempotent; a shelf that can no longer honour
  it sends the slip back to a draft with a bell; "not applied" after a
  cancel). The sales order's or request's owner is told (`pullout.done`).
  The paper "Pull-out Slip" prints NO cost (it travels with the delivery):
  the lines against the source lines they answer, PREPARED BY, the step,
  RELEASED BY and RECEIVED BY (the name on the slip), attachments behind
  (`pullout_slip`). A request is not cancelled, and a sales order not
  reopened or cancelled (`refuseWhilePulledOut`), while a slip stands on it.
  The sales order page's ⋯ "Pull out stock…" and the request page's ⋯ "Pull
  out from stock…" open `/g-chain/pullout-slips/new?salesOrder=` /
  `?request=` (and Inventory's project stock list "+ New pull-out slip" →
  `?kind=project`, a project's own stock — see Phase 5's project stock);
  **anyone may raise one** (2026-10-18: OWNED_KEPT, the `employee` role holds
  Create, View Own and Edit Own — View Own reads what one prepared or asked
  for, Edit Own moves one's own draft); both pages show a **Pulled out** card (`PulloutCard`, the
  register's own list, hidden without its right) and the request's lines
  say what came from stock. The list (`listWhere` → `{ base, where }`,
  cards Waiting for approval / Pulled out / Drafts) prints; Ctrl+K finds
  slips.
- **The pull-out slip is the INTERNAL RELEASE SLIP** (2026-10-15, the
  owner's form as the guide, and his calls: "internal, allowing the
  warehouse to release the item; no customer involved" and "yes" to a slip
  with no source document). `PulloutKind` gains **OTHER** — no sales order
  or request (a supplier return, testing, a repair): `reason` required, the
  lines any item the warehouse holds (no `sourceLineId`), no project, no
  job cost; `loadSource()` answers `NO_SOURCE` and `GET /source?kind=OTHER`
  the warehouses and stock. Every slip carries `purpose` (`PulloutPurpose`:
  Sales order fulfilment, Project / site use, Site installation, Testing /
  audit, Repair / service, Warranty claim (2026-12-05), Supplier return, Other — `PULLOUT_PURPOSES`;
  OTHER takes every purpose but the sales order; null on a slip from before reads from its
  kind through `purposeOf()`, in the list's `?purpose=` filter too),
  `requestedById` (who asked — sales or the project; the form starts on the
  sales order's author or the request's requester, the API on the
  preparer), `poReference` / `drReference` (a sales order's PO and DR
  numbers to start with), the courier (`receivedByName` is the authorized
  person, `courierCompany`, `courierContact`, `vehicle`), `destination`,
  `returnBy` and per line `serialNo` and `condition`. **The route is the
  REQUESTER's** (`requesterOf()`: their "Reports to", else a Warehouse
  Supervisor), and who asked reads the slip and its files with no
  warehouse right and is told when it goes out. The paper: REFERENCES (SO,
  PR, PO ref., DR ref., purpose, project), "Authorized person / courier"
  beside "Destination" (with the warehouse source and Expected back), the
  items with part no., serial and condition — never a cost — the reason,
  the special instructions, and the gate clearance the guard signs by hand
  ("Guard on duty: ____ Time out: ____", printed while not cancelled);
  signed REQUESTED BY → the step → WAREHOUSE RELEASED BY → PULLED OUT /
  RECEIVED BY, DRAFT — NOT YET RELEASED in the foot until it goes out. The
  list adds Purpose, Destination and Requested by, and its paper.
- **Inventory switches between List and Kanban** (push 4d; the owner's
  call, like gasiontech's). A List / Kanban switch in the page head;
  `?view=kanban|list` in the URL (a link's view wins), and the viewer's last
  CHOICE kept per browser in `gcore_view_inventory` (wrapped in try/catch).
  **Since 2026-10-25 Kanban is gasiontech's PRODUCT CARDS, not warehouse
  columns** — see "Inventory as product cards"; `GET /inventory/board` is
  gone.

## Accounts Receivable and collections (2026-10-15)

The owner's `Accounts_Receivable_UI_Specification_Final.pdf` as the guide,
on the invoice and payment records G-FIN already had; his answers: an
invoice not yet countered is awaiting countering, never overdue; G-CORE's
own invoice numbers; the teams are KAT, HIT, UIT, GIB, SIT; one Payments
register; OR numbers from G-CORE's numbering; the collection forecast by
salesperson, team, customer and terms.

- **An invoice is COUNTERED when the customer receives it**
  (`Invoice.counteredDate`, a DATE), and its **terms** (`termsDays`, net
  days — "Net 30"; the old text `terms` stays for what printed before) run
  from that day: `dueDate` — the expected collection — is
  `expectedCollection(invoiceDate, counteredDate, termsDays)`.
  `shared/receivables.ts` holds the one rule: `isOverdue()` / `daysLate()` /
  `overdueWhere()` — owed, COUNTERED and past due — read by the list, its
  `?overdue=true`, the aging (an uncountered row ages as Current and is
  totalled apart, `awaitingCountering`) and `financePosition`'s
  `receivableOverdue`. Until countered an issued invoice is **awaiting
  countering** (`AWAITING_COUNTER_WHERE`, `?countered=no`) whatever its
  date. `POST /invoices/:id/counter { counteredDate, termsDays }`
  (`gfin.ar.edit_all`; issued, partly paid or paid; never before the
  invoice date nor after today; claimed on what was read) moves the due
  date with it; a wrong day is corrected by saying it again. The seed's
  `backfillInvoiceCountering()` took every invoice issued before as
  countered on its invoice date, once (`seed.invoiceCounteringBackfilled`),
  so every overdue figure reads as it did.
- **"Mark as received" replaces "Issue to customer"** (2026-10-16, the
  owner's call: no customer is involved in G-CORE's side of it). On a
  draft, `POST /invoices/:id/counter` issues the invoice AND records the
  day received with the terms, in one step (the panel "Mark as received");
  on an issued, uncountered one it is the same button. Then the only next
  step is Record collection. `POST /:id/issue` stays for scripts. The
  Payments register is labelled **Collections** (the menu, its title and
  the list paper; the path and keys unchanged).
- **The withholding rate is the invoice's own** (2026-10-16, the owner's
  call: "editable withholding tax, e.g. 1% or 2%"): `EwtPicker` (0%, 1%,
  2% chips, or Other up to 15%) on the invoice form and the invoice request
  form, the company rate until one is picked. `ewtRate` on `POST
  /invoices`, `/from-billing/:id`, a draft's `PUT` (alone it re-withholds
  on the stored gross, even on a billing's draft — `BILLING_CARRIED` no
  longer holds it) and on an invoice request (`InvoiceRequest.ewtRate`,
  passed to `createInvoiceFromBilling` / `createInvoiceFromOrder` on
  approval). EWT is always on the gross.
- **Each invoice is credited to a salesperson and a team**
  (`salespersonId`, `teamId` — the Industry/team master), filled at raising
  from its source by `invoiceCredit()`: a sales order's author and its
  quotation's team, a project's quotation's owner and team, a job order's
  quotation or sales order, else whoever raised the job order; the team
  falls back to the salesperson's own. The form may name them;
  `PATCH /invoices/:id/credit` changes them at any stage but cancelled.
  Kept as raised (the quotation's rule). `fillInvoiceCredit()` (the seed,
  every deploy) fills only invoices with none, claimed on null.
- **"+ New invoice" on the list** (`gfin.ar.create`; the owner's "Add New
  Sale Invoice"): the company (`CustomerPicker`), **Bills** — nothing else,
  or one of the customer's ISSUED sales orders (`GET
  /invoices/sales-orders?customerId=`, above `/:id`: each with its net —
  total less VAT — what live invoices bill of it and what is left) —
  invoice date, the terms as chips (Net 15/30/45/60, Other: `TermsPicker`),
  PO, salesperson, team, lines and the invoice copy (a PDF attached once it
  is saved). `Invoice.salesOrderId` (not unique: an order is invoiced as it
  is delivered); the order lends its PO, terms and VAT rate, and
  `assertOrderLeft()` refuses an invoice past what is left of its net,
  under a lock on the order's row (on Modify too). A sales order is not
  reopened or cancelled while a live invoice bills it
  (`refuseWhileInvoiced`).
- **The list is the sample's**: SI No., Company (project or sales order
  under it), Amount (what is left to collect under it), Countered (or
  "awaiting"), Terms (a chip), Expected collection (days late; "once
  countered" while not), Sales personnel, Team, Invoice copy (the first
  attached file, `PDF +n`) and Status; Filters status, balance, overdue,
  countered, salesperson, team, terms, customer, Dated, Expected
  collection. **The cards** (`invoiceListSummary()`, under the list's own
  query): Total receivables ("N active invoices pending collection"),
  Overdue, Awaiting countering, Collected, then one card per team of the
  receivable (`teamShares`, `teamCards`) — each card linking to the list it
  counts. Its paper prints Countered and Expected, the salesperson and
  team under the customer.
- **The invoice page**: "Mark countered" is the primary next step while it
  waits (a panel in the page: the day and the terms, the expected
  collection worked out live), then Record collection; ⋯ Change countered
  date, Change salesperson or team, Print without attachments. Where it
  stands shows Countered, Payment terms, Expected collection, Sales
  personnel and Team; **Invoice copy and files** is the `Attachments` card
  on `invoice` (read with `gfin.ar.view_all`, written with create or
  edit_all), printed behind the Sales Invoice (`withAttachments`,
  `?attachments=0` bare), which now prints the terms, the countered day and
  the sales personnel.

- **Collections are the Payments register, opening on money in** (the
  owner's "Payments menu to see collected", on his Payment & Collection
  sample): `defaultFilters` `kind=RECEIPT`; columns Number, SI No. /
  settles, Company, Amount paid, Date of collection, Cheque no. / ref., OR
  No., Sales personnel, Team, Cleared (Direction under Columns); Filters
  direction, cleared, method, salesperson, team, customer, date. **A
  collection's salesperson and team are its invoices'**
  (`collectionCredit()`, never stored on the payment — every name where
  they differ; `?salespersonId=` / `?teamId=` filter through the
  allocations). **The cards** (`paymentListSummary()`, the list's own
  query): Total collections (customer receipts only — a refund of unspent
  cash is money in, never a collection), Uncleared cheques, Money out and
  one card per team, split by the amount applied to each team's invoices.
  **"+ Record collection"** opens the one `RecordPaymentModal` with no
  document: the company first (`CustomerPicker`), then its open invoices.
- **A collection is given an OFFICIAL RECEIPT number by G-CORE**
  (`Payment.orNumber`, indexed not unique; numbering type
  `official_receipt`, GT-OR-2026-0001 — the owner's call), issued in the
  payment's transaction whenever money in settles an invoice. A collection
  is from ONE customer: the payment takes the invoices' customer, and two
  customers' invoices on one payment are a 400. The cheque number is the
  payment's `reference` ("Cheque no. / reference" on the form).
  `GET /payments/:id/pdf` is the **Collection Receipt** (under its OR
  number; "Receipt" for money in with no OR, a **Payment Voucher** for
  money out): received from, method, cheque no., bank, cleared, payment
  no., sales personnel and team, the invoices it settled with the amount
  applied, the amount received, signed by whoever recorded it — "Cheque
  received — not yet cleared." in the foot until it clears. The payment
  page has Print and shows the OR.

- **G-FIN › Reports is one report per money menu** (the owner's "Create
  Report" — the aging, the receivables, the collections — and "Forecast
  Collection", which he wanted by salesperson, team, customer and terms):
  `routes/finReports.ts` at `/api/fin-reports/:kind` on the shared engine
  (audited `finance_report`), `FinanceReports` on `ReportPage` at
  `/g-fin/reports` (it replaced the old aging tabs; the
  `/finance-reports/ar-aging` and `ap-aging` routes stay). Kinds:
  **receivables** (invoices dated in the range, by month; by customer,
  salesperson, team, terms), **aging** (as of one day: Awaiting countering
  apart, then the Finance Settings buckets — never overdue until
  countered; by customer, salesperson and team with a column per bucket,
  and the most overdue — its Outstanding, Overdue and Awaiting countering
  are the A/R list's own cards, verify-finance asserts it),
  **collection-forecast** (looking ahead — the next ninety days unless
  dated — by month or `?by=week`: the countered day plus the terms, an
  uncountered invoice placed as if countered today, past-due ones apart
  as owed already; by salesperson, team, customer and terms),
  **collections** (customer receipts by month, credited to each settled
  invoice's salesperson and team by the amount applied; by method; days
  to collect, weighted by amount), **payables-aging** (bills by bucket and
  supplier, claims to reimburse, advances to liquidate) and **payments**
  (money out by month, payee, what it settled, method). The A/R kinds take
  `?salespersonId=` / `?teamId=` (or `none`) / `?customerId=`. Each kind
  needs `gfin.reports.view_all` AND its menu's right — A/R's for the four
  receivables kinds, A/P's for the two payables kinds (`rights` in
  `mountReports`). Report buttons: A/R → receivables, Payments →
  collections, A/P → payables aging.

## Money in as Princess works it, and the commission's four signatures (2026-12-02)

The owner's walk-through of A/R (invoice request › BIR SI typed by finance,
or a DR sale countered on G-CORE's own invoice › countered with its terms ›
collected once the cheque clears, sometimes short by the EWT) and of the
commission. Where this section and an older one disagree, this one holds.

- **No EWT on an invoice.** `INVOICE_EWT_RATE` (0, `shared/finance.ts`) is
  what every invoice is raised with — manual, from a billing, from one or
  several sales orders, from an invoice request — unless an API caller names
  a rate. The EWT pickers are gone from the New / Modify invoice, the amend
  panel and the invoice request form. **"Mark as received"** (`POST
  /invoices/:id/counter`) clears the EWT an older invoice was raised with
  while nothing is collected on it (audited, before and after).
- **The collection states it**: the Record collection form starts each
  invoice BLANK (the actual money received is typed, never pre-filled with
  what is owed); its EWT cell takes a value or a % of the amount before VAT,
  and "Rest is EWT" takes what is still owed after the amount received —
  ₱980 of ₱1,000 settles it PAID with ₱20 EWT (`ewtWithheld`, the rule of
  2026-10-20). `amountCollected` stays the actual cash.
- **The EWT floats on A/R until its 2307**: `EWT_AWAITING_2307` (routes/
  finance.ts) — a PAID invoice with EWT whose collection has no certificate
  recorded (SCORO history aside). A/R's `stage=open` includes it (`closed`
  leaves it out), `?ewt=awaiting` lists it, rows carry `ewtAwaiting2307`, and
  the summary's `ewtAwaiting` is the "EWT awaiting 2307" card. Recording the
  2307 with its scan on the collection (2026-11-13) closes it.
- **Every money paper attaches**: `payment` attachments (the payment's id) —
  the OR / collection receipt, the customer's cheque, the deposit slip; read
  as the payment, written by A/R (A/P too for money out); deleted with the
  payment. The invoice's card names the issued and the countered copy.
- **Back-entering this year's invoices**: the New invoice form has the BIR
  invoice date (blank: the countered date, else today) beside the countered
  date and terms; the SI no. is left empty for a DR sale.
- **The EWT comes off the commission's margin, and is never waited for**
  (2026-12-02, finance's clarification, reversing the owner's call of the same
  morning): `orderSource()`'s `collected` is the invoices' `amountCollected` —
  the cash actually received, the EWT withheld NOT added back. Margin =
  collected (after the EWT) − VAT − the order's declared cost. A collection
  that states the EWT makes the invoice PAID, so the order is fully collected
  at once — the 2307 is never waited for, and no separate filing for the EWT.
- **Its route** (`workflowSeeds.ts`, "Commission — collection check, team
  leader, finance manager, CEO / President"; the two-step route RETIRED):
  Collection check (Princess Martinez — a USER step: `SeedStep.userEmail`,
  resolved by the seed to her active login, else the `finance` ROLE), Team
  Leader (SUPERVISOR, team-first), Finance Manager, CEO / President;
  `preparerSigns`, `standIns`. `commission` joined `MONEY_DOCUMENTS`, so the
  CEO's own is Princess › Finance Manager and nobody signs their own step at
  submit. The verify copy of the route has the ROLE step.
- **"Ready to file"**: `ordersReadyToFile()` (routes/commissions.ts) is the
  one reading of an order fully invoiced and collected with no standing
  request. A collection calls `invoicesCollected()` (`shared/
  collectionEvents.ts`) after its commit; the commission listens and tells the
  order's author and the quotation's owner once (a bell linking
  `/g-fin/commissions/new?salesOrder=`, an audit row on the order). My Work
  lists one's own (`commissionsToFile`), and the Commissions list has a
  "Ready to file" card.
- **Which papers travel** (the owner's question the same day): lead and
  costing › quotation › sales order (copies, as before); now also the sales
  order › the invoice request raised on it (`copyOrderFiles()`, each order of a
  batch, "From sales order …"; `backfillInvoiceRequestFiles()` gave them once
  to the requests and invoices raised before, `seed.invoiceRequestOrderFiles20261202`)
  › the invoice it raises (`copyAttachments` after the approval,
  captioned "From invoice request …"; a pull-back deletes the draft and its
  files). The collection keeps its own (`payment`, `payment_ewt`) — nothing
  is copied onto a payment.
- **The commission shows the money's papers**: `GET /commissions/:id` sends
  `moneyDocs` (`moneyDocsOf()`): each invoice of its order with its files (and
  a request's not yet copied), each customer collection on them — OR, date,
  amount, cleared, EWT withheld, the 2307 recorded — with its `payment` and
  `payment_ewt` files. Read only. **`registerAttachmentReader(type, fn)`**
  (`shared/attachments.ts`) is a second READ door beside a type's guard: the
  commission opens `invoice`, `invoice_request`, `payment` and `payment_ewt`
  files to whoever may read or decide a commission standing on them, so an
  approver with no A/R right opens them through the ordinary file route. The
  page's "Billed and collected — the papers" card (`MoneyDocs`).
- verify-finance pins it.

- **The invoice request goes to Princess alone, who types the BIR numbers**
  (2026-12-02, the owner's call: "step 2 do not need — Princess creates and
  encodes the Sales Invoice"). Seeded "Invoice request — collection (Princess
  Martinez)": one USER step (her login, `userEmail`; without it the
  `credit_collection` role), `standIns`; "Invoice request — back support" is
  RETIRED (a request pending on it finishes there). While it waits on her,
  `PUT /invoice-requests/:id/numbers { siNumber, drNumber }` — whoever may
  decide it (`mayDecide`), A/R's Edit All or a super admin; the SI through
  `assertSiNumberFree`; audited — on the page's "BIR numbers" card
  (`canEnterNumbers`). `InvoiceRequest.drNumber` and `Invoice.drNumber` are
  new; approval carries both onto the draft invoice (the A/R page and the
  Sales Invoice paper show "DR no.") and fills the sales order's SI / DR where
  blank. The requester's form no longer asks a reserved SI. verify-finance
  pins it.

- **The EWT invoices were raised with is taken off, past ones too**
  (2026-12-02, the owner's call on an invoice reading "Less: EWT 2%").
  `clearBilledInvoiceEwt()` (`shared/invoiceEwtClear.ts`, the seed, once,
  `seed.invoiceEwtCleared20261202`): every live invoice whose EWT came from
  its raising rate (no collection states one) — paid short by it, the
  shortfall is written onto its latest collection as withheld (still PAID,
  awaiting its 2307); otherwise EWT 0 and the net collectible the invoice
  total, so what is owed follows. One audit row each. The invoice page and the
  Sales Invoice paper print "Less: EWT withheld by the customer" and "Net
  collectible" only where a collection stated one; else the Invoice total is
  the bold line.

## Invoice Requests: from progress billing to A/R (2026-10-15)

The owner's call: "below the progress report build the Progress billing;
the Sales or Team Leader holding the project raises an invoice request from
the billing, processed by Back Support, routed on the sales order; once
approved it goes to Accounts Receivable", the paper in the standard dress.

- **The project's Progress & Billing tab** has the Progress reports card
  and, under it, **Progress billings** (`ProgressBillingsCard` in
  `ProjectWorkspace.tsx`): "+ New progress billing" (an approved, unbilled
  report, the ordinary `POST /billings`), and per billing its Invoice
  request and Invoice, and "Request invoice" where it may be raised. The
  billing keeps its own Technical Manager › Team Leader route; only an
  APPROVED billing is requested.
- **`InvoiceRequest`** (`routes/invoiceRequests.ts`, `/api/invoice-requests`,
  numbering `invoice_request` GT-IR-2026-0001, `gfin.invoice_requests`
  OWNED, G-FIN › Money in › **Invoice Requests**,
  `pages/finance/InvoiceRequests.tsx`): the billing, its project and a
  REQUIRED ISSUED sales order of the project's customer, which lends the PO
  and terms; the billing's gross may not pass what is left of the order's
  net (`assertOrderLeft`, `shared/billingInvoice.ts`). One live request per
  billing, under a lock on the billing. **Who raises it is
  `mayRequestInvoice(me, jobId)`**: the create right AND the owner of the
  project's quotation, their Team Leader ("Reports to", or a `team_leader`
  on the quotation's team), or `edit_all`. DRAFT → PENDING_APPROVAL →
  APPROVED, or CANCELLED with a reason; `/submit`, `/withdraw`, `/cancel`,
  DELETE (draft or cancelled) as every routed document.
- **The route is "Invoice request — back support"**: one ROLE step
  `back_support`, team-scoped, `standIns`. **`settleInvoiceRequest()`**
  claims PENDING_APPROVAL → APPROVED and, in the same transaction, raises a
  **DRAFT invoice** through `createInvoiceFromBilling()` — the one way, also
  finance's direct door `POST /invoices/from-billing/:billingId` (now ⋯
  "Raise invoice directly" on the billing page, refused while a request is
  live) — carrying the billing's figures, the order, PO, terms and credit;
  the billing goes INVOICED. If the invoice cannot be raised the request
  goes back to DRAFT with a bell (`invoice_request.not_invoiced`); finance
  (`gfin.ar.edit_all`) is told a draft invoice is ready to issue.
- **The paper** `GET /invoice-requests/:id/pdf` is "Invoice Request" in the
  standard dress: details, Particulars (the billing lines), the totals,
  notes, Requested by and the Back Support slot ("Pending" until signed),
  the files behind it. The list prints (`GET /invoice-requests/pdf`).
- **A request can come straight from the SALES ORDER** (2026-10-16, the
  owner's call: "after Sales Order, route to invoice request"). An issued
  order's page has **Request invoice** (its next step, for the holders
  `mayRequestInvoice(me, { salesOrderId })` names: the order's author, the
  quotation's owner, their Team Leader, edit_all) and an **Invoicing** card
  (before VAT, invoiced, left; its requests and invoices). Such a request
  has no `progressBillingId` (nullable now, and `jobId` too — the project
  built from the order's quotation where there is one) and carries
  `grossAmount` (before VAT, what is left by default) and `description` (the
  invoice line). What is left is the order's net less its live invoices
  AND the live requests on it (`orderLeft`, `requested`), checked under a
  lock on the order. Approved, `createInvoiceFromOrder()`
  (`shared/billingInvoice.ts`) raises the DRAFT invoice: one line, VAT at the
  ORDER's rate, EWT at the company's, never past what is left. The money on
  the page and the paper is `taxBreakdown` of the gross the same way.
- **The invoice is credited to whoever raised the request**, never typed
  (the owner's call): a request's `salespersonId` is its requester and
  `teamId` their team, else the order's quotation's team; `invoiceCredit()`
  takes the latest live request on a sales order first, so a manual invoice
  on that order follows it too. The New invoice form shows the names
  (`GET /invoices/credit`, above `/:id`) and has no Sales personnel / Team
  pickers; the invoice page's "Change salesperson or team" stays.
- **The New invoice form asks the COUNTERED DATE, not the invoice date,
  and the printed INVOICE NO., not the PO** (2026-10-16): `Invoice.siNumber`
  (the BIR booklet number, typed; one live invoice each, case-blind — a 409
  naming the other, `assertSiNumberFree`; the list shows it over G-CORE's
  number and searches it; the paper prints "Invoice no."); `counteredDate`
  on `POST /invoices`, `/from-billing/:id` and a draft's `PUT` is the
  invoice date too unless one is sent, never a day to come, and the terms
  run from it (`datesFrom()`). The PO still comes from the order. A draft's
  PUT without `lines` changes the header alone.
- **Lines show their VAT** (2026-10-16, the owner's call): the New / Modify
  invoice lines carry VAT and "Amount incl. VAT" beside the amount before VAT
  — either amount may be typed, the other follows, at the order's rate, the
  draft's own, else the company's — and the supplier bill's lines show their
  VAT and amount with VAT (backed out when "Their prices already include
  VAT"). Only the before-VAT amounts are sent; the server's arithmetic is
  unchanged.
- **A bill's purchaser may be typed by name** (`SupplierBill.purchaserName`,
  for someone with no login; "Not on the list? Type a name" on the form).
  A name sent with no `purchaserId` stands in place of a login; picking a
  login clears it. The list, its search and paper, the bill page and the
  payables report print `purchaser?.name ?? purchaserName`; the purchaser
  filter's `none` means neither.
- **A collection may carry lines typed by hand** (`PaymentLine`: reference,
  amount; the owner's call "can manually add"): money RECEIVED ON ACCOUNT
  from a named customer, settling no invoice. `POST /payments { lines }` —
  a receipt only, never a salary deduction, a customer named; a payment
  with no allocation and no line is a 400. It takes an OR number, counts in
  the payment's amount (so in Total collections) and prints on the
  Collection Receipt as "On account"; the payment's JSON carries `lines`
  and `onAccount`. `POST /payments/:id/lines/:lineId/apply { invoiceId,
  amount? }` (`gfin.ar.create`) moves it — never past the invoice's
  outstanding, the payment's customer's invoice only — into an allocation
  on the same payment, the line shrinking or going (claimed on its amount),
  the invoice re-derived as ever; the payment page's "Apply to an
  invoice…" does it.
- **The approver's word shows on the document** (2026-10-16, the owner's
  call: "return and rejected comments in the viewing environment — add in
  all"). `DecisionNote` (`components/ApprovalStepper.tsx`) sits beside
  every page's `DocumentApproval` (23 pages; outside its own condition, so
  a draft sent back shows it): while the latest request stands RETURNED or
  REJECTED it says "Returned for changes by <name> (<step>) on <when> —
  “comment”", read from `GET /approvals/history`, never copied onto the
  document; submitted again, it is gone. The stepper's step lines carry
  each decision's comment too.
- **A purchase order is pulled back to draft** (2026-10-16):
  `POST /purchase-orders/:id/withdraw` (the buyer or edit_all; the
  purchase request's rule — claimed on PENDING_APPROVAL, the request
  withdrawn through `cancelOpenRequest` in the same transaction, a decision
  that landed first wins), `canWithdraw` on `GET /:id`, "Pull back to
  draft" in the order page's ⋯.
- **"+ New canvass" on the Canvass list** (2026-10-16): a panel over
  `GET /rfqs/canvassable` (above `/:id`, `gchain.canvass.create`: SENT or
  QUOTED, a supplier quoted, no live canvass — the RFQ page's
  `canStartCanvass`); picking one posts the ordinary `POST /canvasses
  { rfqId }`, or — past six quoting suppliers — opens the RFQ page with
  `?canvass=1`, which opens its choose-six panel.
- **Assign Back Support with "Supports teams"** for every selling team —
  until then requests stall and `audit-workflows.ts` says so.

## One S.I. for several sales orders (2026-11-14)

The owner's scenario: one quotation booked by several orders — A by Sales, B by
the Project Team — "A + A + B = progress billing 65%, requested by batch in a
single S.I. #1; A + B = 35% in S.I. #2"; his answers: the orders of ONE
quotation only, each order credited to its own salesperson and team, the
percentage each invoice's share of the quotation.

- **Two shapes, one reader.** An invoice that bills several orders carries
  `InvoicePart` rows (order, amount before VAT, that order's salesperson and
  team); one that bills a single order carries its own `salesOrderId` and no
  parts, as ever. `orderInvoices(db, orderIds, opts)` in
  `shared/billingInvoice.ts` reads BOTH and returns, per order, each invoice
  with that order's `amount` and its share of what was `collected`;
  `ordersInvoiced()` / `orderInvoiced()` sum it. **Every "invoiced of an
  order" figure reads these** — `assertOrderLeft`, the Sales Order report
  (`invoicedOf`), the New invoice form's order picker, the sales order page's
  Invoicing card, `refuseWhileInvoiced`, the list's `rowExtras`
  (`invoiced`, `collected`, `invoiceNumbers`) and a commission's
  `orderSource()` (an order's share of each invoice and of its collections;
  the eligible-orders list asks `orderSource` itself). Never read
  `Invoice.salesOrderId` for money again.
- **The batch request**: `POST /invoice-requests { orders: [{ salesOrderId,
  grossAmount, description? }] }` (2–20) → `checkBatch()`: every order
  ISSUED, the caller's to ask for (`mayRequestInvoice`), all of ONE
  quotation, none twice, each amount within what is left of ITS order after
  its invoices and the other live requests (a batch's parts count in
  `orderLeft().requested`). `InvoiceRequestPart` rows; `salesOrderId` is the
  first order, `grossAmount` the sum; `kind: 'orders'` and `orders[]` on the
  read. Submit re-checks every part. A batch keeps its orders and amounts —
  Modify changes its header only (the page offers no Modify; cancel and
  raise another). Approved, `createInvoiceFromOrders()` raises ONE draft
  invoice: a line per order (its `detail` names the order, who booked it and
  the team), a part per order, VAT at the orders' rate, EWT on the whole,
  each order locked and checked under `assertOrderLeft`.
- **The quotation's Sales orders card is where sales does it**: tick the
  issued orders with something left, "Request one invoice for N orders", set
  what to bill of each (prefilled with what is left), see the invoice's share
  of the quotation, Create — the draft request opens for Submit for approval.
  One order ticked is the ordinary single request. The card's tally: Booked
  from this quotation, Additional, Not booked yet, Invoiced and Left to
  invoice (before VAT), and per order Invoiced (with its S.I.) and Left.
- The invoice's own salesperson and team stay the requester's (A/R cards and
  collections credit by invoice); the booking division is the ORDERS' —
  the dashboard and the Sales Order report — and each part's.
- verify-finance pins it.

- **"Not yet invoiced" is a kind of the Sales Order report** (2026-11-14, the
  owner's call: "a view of sales orders without a sales invoice — by
  personnel, by team"): `to-invoice` in routes/salesReports.ts
  (`toInvoiceReport`), on the report page's Report select. ISSUED orders
  dated in the range under the list's visibility, each with what is LEFT to
  invoice before VAT (its net less `ordersInvoiced`); one invoiced in full
  drops out (a peso of tolerance). Cards: orders to invoice, left, never
  invoiced, partly invoiced, already requested (open invoice requests, single
  and batch), delivered and not invoiced (a DR number), oldest waiting.
  Tables: by salesperson, team, customer, by how long it has waited (0–30,
  31–60, 61–90, over 90 days since booked) and the orders (the 100 with the
  most left), each row a link. Narrowed by `ownerId`, `teamId`,
  `customerId`. On this kind the page hides the product group, status,
  flows and target. verify-finance pins it.

## Accounts Payable (2026-10-15)

The owner's `Financial_Management_UI_Specification_Money_In-Money_out.pdf`,
module 3, on the supplier bill G-FIN already had.

- **A bill carries its DATE OF DELIVERY, its TERMS and its PURCHASER /
  BUYER** (`SupplierBill.deliveryDate` a DATE, `termsDays`, `purchaserId`
  → User "BillPurchaser", SetNull; `terms` stays for what printed before).
  `shared/payables.ts` is the rule: **due = delivery (else the bill date) +
  terms** (`billDueDate`, the sample's Oct 2 + 30 days = Nov 1), printed
  "30 Days" (`billTermsLabel`). The delivery is the matched receiving's
  date unless typed; the purchaser is the purchase order's author unless
  picked (`billLinks()` returns both; an unknown or inactive login is a
  400). A due date before the delivery (else the bill date) is refused.
  `fillBillTerms()` (the seed, every deploy, only where none is set,
  claimed on null) gives older bills the receiving's date, the terms their
  own dates say and the order's author — never moving a stored due date.
- **The list is the sample's**: Bill No. (their invoice under it),
  Company / Vendor, Amount (net payable; what is left or the EWT withheld
  under it), Date of delivery, Payment terms (a chip), Due date (days
  late), Purchaser / Buyer, Status; Bill date, Billed and Job cost under
  Columns; tick boxes. Filters status, balance, overdue, **due soon**
  (`dueSoonWhere`, the next `DUE_SOON_DAYS` = 7, both ends), **pending**
  (draft or pending approval), purchaser (`none` too), supplier
  (`SupplierPicker`'s lookup), terms, due-date and delivery ranges.
  **The cards** (`billListSummary()`, the list's own query): Sum of all
  payables (approved and partly paid, what is left), Pending bills, Due in
  7 days, Overdue — each linking to the filter that lists it
  (verify-finance asserts the counts equal). The printed list prints
  Delivered, Terms and Purchaser. The bill page's "Where it stands" names
  all three. The form (`NewBillModal`) asks Date of delivery, the terms as
  chips (`TermsPicker`) and the purchaser (`PersonSelect` over
  `gchain.purchase_orders.create`, "— the order's author —" on a bill
  against an order), the due date said under the terms.
- **A bill against a receiving starts from its PURCHASE ORDER's lines**
  (2026-11-11, the owner's call: "the content of the purchase order reflects
  on the creation of the supplier bill; allow removal if there is a cancelled
  item"). `GET /supplier-bills/order-lines?orderId=&receivingId=` (above
  `/:id`, `gfin.ap.create`) sends every order line — part number, name and
  description as one, its unit, the ORDERED quantity and price (a foreign
  order's in pesos at the order's own rate; `rateMissing` when it has none),
  what this receiving and every receiving took of it — with the order's VAT
  rate, "prices include VAT" and discount. The form (`NewBillModal`) fills
  its lines from it in place of the one "Goods received on …" line, each with
  "Ordered … · received …" under it, or "nothing received — remove it if the
  item was cancelled"; Remove takes any line; the order's discount is a line
  of its own ("Less: discount (x%) per GT-PO-…"), worked out on the lines
  left; a new bill takes the order's VAT rate. Saved, they are ordinary bill
  lines.
- **The AP Report Generator** is the `payables` kind of G-FIN › Reports
  (the A/P list's Report button; Payables aging in its ⋯): bills falling
  DUE in the range (pending approval and later, never a draft or
  cancelled), by month of the due date, by supplier, by purchaser, by
  terms and one by one (100 at most, said), narrowed by `?purchaserId=` and
  `?supplierId=`, A/P's right needed. Its period is `mode: 'span'` on
  `ReportPage` — the past and the ahead presets, "This & next month" first.
- **A/R's ⋯ opens the Forecast collection and the Aging report**; the
  Payments register's **Cleared cheques** card is the share, by value, of
  customer cheques (`method` CHECK) the bank has cleared
  (`chequesClearedPct`, null with none), linking to `?method=CHECK`.

- **A supplier bill may be entered in USD (or any listed currency)**
  (2026-12-01, the owner's call, on a HORIBA order billed in dollars).
  `SupplierBill.currency` (the company's by default), `exchangeRate` (pesos
  per unit: typed, else the draft's own, else Company Settings › Exchange
  rates — none is a 400) and the supplier's own figures `foreignSubtotal /
  VatAmount / Total / EwtAmount / NetPayable`; `SupplierBillLine.
  foreignUnitPrice` / `foreignAmount`. **Every peso column stays the bill's
  money** — A/P, payments, aging, the office budget and the cost posting read
  them unchanged: `billMoney(body, vatRate, rate)` takes each line's amount in
  the bill's currency to the cent, into pesos at the rate to the centavo, and
  works the figures out once per currency by the same rule (`billFigures`);
  the two may differ by a centavo from total × rate, and the pesos are what is
  owed. `billCurrency()` is the rule for POST and a draft's PUT;
  `GET /supplier-bills/currencies` (above `/:id`) feeds the form, and
  `/order-lines` sends each line's `orderUnitPrice` — a bill against a USD
  order starts in USD at the order's rate. The form has Currency and "Rate to
  PHP", the lines and totals in the bill's currency with the pesos under them;
  the bill page and the Request for Payment print both. Payments stay in
  pesos; a different rate on payment day is not posted anywhere (no general
  ledger). verify-finance pins it.

- **A bill names its purchase order on the form, and may carry no VAT**
  (2026-12-09, help tickets GT-HT-2026-0048 / 0050 / 0053 / 0057: HORIBA's
  USD 5,663 order billed as ₱5,663 because the form could link an order only
  through goods received). "+ New supplier bill" and a draft's Modify have a
  **Purchase order** picker once the supplier is chosen — `GET
  /supplier-bills/orders?supplierId=` (above `/:id`, `gfin.ap.create`: the
  supplier's ISSUED, PARTIALLY_RECEIVED and RECEIVED orders, newest first,
  with the live bills already naming each); picking one fills the bill
  from `/order-lines` (its lines, currency, rate, VAT and "prices include
  VAT"). Nothing new on the API: `orderId` was always taken, and a bill
  naming an order never posts. **"Apply VAT"** on the form (on by default; a
  bill on an order follows the order's VAT, so an import order gives 0%)
  sends `vatRate` 0 when unticked; the form now always sends `vatRate`.
- **A bill charged to an office budget line has its own route** (2026-12-11,
  the owner's call on the HR Officer's monthly Meralco and water bills, which
  finance pays online by card): seeded "Supplier bill — office budget
  (superior, finance manager)" (`optionLabel` `OFFICE_BILL_OPTION`, 'Office
  budget bill'; SUPERVISOR falling back to `finance_manager`, then ROLE
  `finance_manager`; `standIns`; any amount). `billRouteOption(bill)` in
  `shared/stockRequestRoute.ts` picks it for every bill naming an
  `officeBudgetLineId` — the submit and the draft paper's slots — and the
  banded Technical Manager / CEO routes stay for every other bill. Switched
  off or relabelled, an office bill takes the standard route. Who ENTERS one
  is still Accounts Payable's right: give the person's role View Own and
  Manage Own (they list and change only the bills they entered); finance
  pays it as any bill, `CREDIT_CARD` with the online reference.
  verify-finance pins it (525).

## Files filed one at a time, and receipts added while pending (2026-12-09)

Help tickets GT-HT-2026-0055 and 0058: a reimbursement's 22 MB PDF was told
"the attachments could not be filed" while the server had kept it (a slow
upload ran past the tunnel's time limit), and another's receipts never landed
with no reason given. The owner's calls: one file at a time, honest; and the
claimant may ADD receipts while the claim waits for approval.

- **`uploadFiles(entityType, entityId, files, onState)`** (`web/src/lib/uploads.ts`)
  is the one way a form files files: each file its own request (XHR, with
  progress), a file over the limit refused before it is sent, a refusal
  carrying the server's own words, and a dropped connection (no answer, a
  gateway 5xx) followed by a re-read of the record's files — a file the server
  kept anyway counts as filed. `failedSummary()` names each file not filed.
  `components/PendingFiles.tsx` is the picker and list on the reimbursement,
  cash advance, budget request and purchase order pages and the supplier bill
  form (size, "over the 25 MB limit", sending %, filed / not filed and why);
  a page whose files did not all go is saved but NOT submitted, and says so.
  The `Attachments` card sends the same way and says the limit.
- **`GET /attachments/limits?entityType=`** answers the ceiling in MB (the CAD
  one for a CAD type). The upload's 413 names it; a refused file TYPE is a 400
  naming the file ("… is not accepted. Save it as a PDF, JPEG or PNG"), not a
  500. Every upload writes an UPDATED audit row "Added file …" on its record.
- **Adding is a mode of its own**: `registerAttachmentGuard(type, guard,
  { write, add })` and `mayAccessAttachments(…, 'add')`; the upload asks `add`
  (else `write`, else the guard), the DELETE `write`. A reimbursement's files
  (`expense_claim`) are ADDED on a draft or while PENDING_APPROVAL and REMOVED
  on a draft only, by the claimant (Edit Own) or Edit All — the claim page's
  card takes `canAdd`. (The guard's draft-only rule had never been read: the
  generic routes call a guard with no mode.)

## Budget requests and liquidations in G-FIN (2026-10-15)

The owner's modules 4 and 5, on the budget request (project cash) G-FIN
already had; his answers: a request always names a project ("Need Project,
Will Create a Operation Budget" — office or operations cash goes against an
operations project), and the liquidation stays itemised with attachments
"for early approval or checking".

- **The register is the sample's** (`BudgetRequestsList`, both dresses):
  BR No., Requester, **Team** (the requester's team — `USER_TEAM_SELECT` /
  `teamOfUser()` in `shared/team.ts`, the one
  rule for every money-out register, sent as `team` with the person's record
  stripped), Project / Purpose, Amount, Date needed, Status. Filters status,
  pending, approved funds, liquidation overdue, requester, team (`teamId`,
  `none` too, `userTeamWhere()`), date-needed range. **The cards**
  (`budgetRequestListSummary()`, the list's own query): Sum of all budget
  requests (rejected and cancelled left out), Approved funds (approved and
  every state after), Pending approval, To release — each linking to its
  filter (verify-finance asserts the counts). **"+ Add budget request"** on
  the list (`gops.budget_requests.create`) opens the request PAGE, which asks
  the project from `GET /budget-requests/projects` (above `/:id`, running
  projects, numbers and names only, the create right).
- **The budget request is a full page with a breakdown** (2026-10-19, the
  owner's call: "complete form, not a popup window"; his choice: itemised
  lines, ONE budget line). `pages/delivery/BudgetRequestEditor.tsx`, in the
  purchase requisition page's dress: `/g-ops/budget-requests/new?jobId=`
  (the project's tab), `/g-ops/budget-requests/new` (the registers, the
  project picked) and `/:id/edit` on a draft; `BudgetRequestModal` is gone.
  `BudgetRequestItem` (name, description, quantity 3 dp, unit, unit cost,
  amount) — the request's `amount` is the sum of its lines, each
  `requestLineAmount()` (exact: thousandths × centavos, half away from zero;
  the page's copy is the same), `POST` / `PUT /budget-requests` take
  `items[]` and replace them whole (a typed `amount` counts only with no
  lines; a PUT without `items` keeps them). One budget line still covers the
  request, so the liquidation rule is unchanged. Beside the lines the
  project's budget (`GET /budget-requests/budget?jobId=`,
  `projectBudgetByLine()`; a request commits nothing, so the panel says what
  is left), under them the route (`GET /budget-requests/route`). The record
  page shows the Breakdown card and the paper a Breakdown table; an older
  request opens on the page as one line worth its amount.
- **The cash advance and the reimbursement are pages too** (2026-10-19, the
  owner's call: "do the same for cash advance and reimbursement").
  `pages/finance/CashAdvanceEditor.tsx` (`/g-fin/cash-advances/new`,
  `/:id/edit` on a draft) carries the same breakdown — `CashAdvanceItem`,
  `requestMoney()` / `requestLineAmount()` in `shared/requestLines.ts` (the
  one rule for the advance's lines; the PUT claims DRAFT and replaces them
  whole, keeps them when none are sent), the project optional (overheads),
  a budget line when one is named, the route from `GET
  /cash-advances/route`, the Breakdown on the record page and the paper.
  `pages/finance/ClaimEditor.tsx` is every claim: `/g-fin/expenses/new` (a
  reimbursement), `?advance=` / `?budgetRequest=` (a liquidation, its
  project and line taken from what it accounts for), `/:id/edit` on a
  draft — the receipts table, the attachments filed with the save, the
  missing-receipt rule (Submit waits for every OR), the liquidation's
  difference, the route from `GET /expense-claims/route`. The breakdown
  table and the record's read-only card are `RequestLinesCard` /
  `RequestItemsCard` (`components/RequestLines.tsx`), shared with the
  budget request page. `NewCashAdvanceModal` and `NewClaimModal` are gone;
  Budget Liquidations' "Actual entry" (`?act=liquidate`) and the advance's
  and request's Liquidate open the claim page.
- **Budget Liquidations** — G-FIN › Money out, `gfin.budget_liquidations`
  (READ, Finance holds it; it opens the list and every request through
  `seesAll`), `/g-fin/budget-liquidations`, `FinanceLiquidations`: the same
  rows narrowed to `released=true` (RELEASED, REFUND_DUE, LIQUIDATED), BR
  No., Requester / Team, Project / Purpose, Released, Spent (what a pending
  liquidation filed, until approved), Return, Status and **Actions** —
  "Actual entry" for the requester while the cash is out and nothing is
  filed, "Process" while unspent cash is owed back — each opening the
  request page with its form (`?act=liquidate|refund`, read once and
  dropped). Cards: Sum of all liquidation accounts (released, spent on the
  liquidated), Total excess returned, Still owed back.
- **The liquidation's attachments**: the claim form (`NewClaimModal`, for
  every claim) ends with an Attachments section; the files picked are filed
  on `expense_claim` after the save and BEFORE a submit, so the checker sees
  them from the first step. The itemised lines stay as they were.
- **Reports**: `budget-requests` (needed in the range — a request with no
  date counts on the day raised; drafts out, rejected and cancelled only
  under By status — by month, requester, team, project, status; narrowed by
  `requestedById`, `teamId`, `status`; `gfin.budget_requests.view_all`) and
  `liquidations` (released in the range: released, spent, returned, still
  owed back; by requester, team, project; the overdue ones;
  `gfin.budget_liquidations.view_all`). The registers' Report buttons open
  them.

## Office budgets, and Back Support's SI / DR door (2026-11-10)

The owner's two questions, with his two Builk monitors ("2026 GRUNTECH YEARLY
BUDGET", "2026 GRUNTECHLIFE BUDGET") as the sample; his answers: opening
actuals from Builk, over budget is SUGGESTED another line (never blocked), the
Finance Manager maintains the budgets, the Operations Budget page is replaced,
and supplier bills with no purchase order and cash advances charge a line too.

- **The records**: `OfficeBudget` (year, name, notes, `isActive`) and
  `OfficeBudgetLine` (code, name, `amount`, `openingActual` — what the old
  monitor had spent when brought over — notes, `isActive`; unique budget ×
  code). `officeBudgetLineId` (nullable, Restrict) on `ExpenseClaim`,
  `BudgetRequest`, `SupplierBill` and `CashAdvance` — a project OR an office
  line, never both (`assertOneCharge`). `OperationsBudget` stays on the
  schema, unread. `seedOfficeBudgets()` (the seed, once,
  `seed.officeBudgets2026`) made the owner's two 2026 budgets with their
  amounts and Builk's actual to date as each line's opening actual.
- **One rule: `shared/officeBudget.ts`** — nothing is stored on a line but its
  budget and opening actual. `officeFigures()` reads the documents:
  **requested** (reimbursements and bills PENDING_APPROVAL, budget requests and
  advances pending or approved — shown, never subtracted), **released** (a
  RELEASED budget request until its liquidation is approved; a released advance
  — a loan by what is still owed), **actual** (opening actual + approved
  reimbursements and liquidations at their total + approved bills at the
  SUBTOTAL), **remaining** = budget − released − actual. A liquidation takes
  its request's or advance's line and a pending one is not counted beside the
  cash it accounts for. `chargeAgainstOffice()` returns the project card's
  shape (`source: 'office'`, committed = cash out, incurred = actual) plus
  `office` (the budget) and `suggest` — over its line, the open lines of the
  same budget that could take the document whole. `claimOffice` /
  `requestOffice` / `advanceOffice` / `billOffice` are the four documents'
  cards; `officePosition()` the approval subject's words ("… over by …; room
  on 214 TRAVEL EXPENSE"); `officeLineFor()` refuses a closed line except the
  one a document already carries.
- **The documents**: each create / modify takes `officeBudgetLineId`; GET sends
  `budget` (the project card, else the office one) and `officeBudgetLine`;
  submit puts the position in the subject; the papers print "Against the
  office budget — <name>" (finance's `budgetSections()` reads either card).
  A bill takes a line only with no order, receiving or project
  (`billOfficeLine`). **A budget request's fifth source is `office`**
  (`shared/budgetRequestSources.ts`: `sourceOf`, `checkSource`, `?for=office`):
  the line IS its source, `costCategoryId` is filled with Indirect Cost as a
  stand-in (the column is required and means nothing there), a draft may move
  to another office line, never to or from a record; `GET
  /budget-requests/budget?officeBudgetLineId=` feeds the editor's panel.
  Nothing office posts to a job ledger.
- **`/api/office-budgets`** (`routes/officeBudgets.ts`; the permission key and
  menu path are still `gfin.operations_budget` and `/g-fin/operations-budget`,
  labelled **Office Budget**; audit type `office_budget`): `GET /lines` (the
  forms' picker — open lines of open budgets with what is left, anyone signed
  in), `GET /?year=`, `GET /:id` (lines, totals, the documents, `?lineId=`),
  `POST` (blank or `copyFromId` — lines and amounts, actuals at zero), `PUT
  /:id` (saved whole; a line left out is deleted, or CLOSED when documents
  charge it), `DELETE` (only a budget nothing charges), `GET /:id/pdf`.
  `routes/operationsBudget.ts` and its page are gone.
- **The web**: `pages/finance/OfficeBudgets.tsx` (the year's budgets, the
  monitor — Code, Budget line, Budget, Requested, Cash out, Actual, Remaining,
  Used — Modify in place, "+ New budget", the documents charged, a line's row
  narrowing them; `?year=&budget=&line=`); `components/OfficeLine.tsx`
  (`useOfficeLines`, `OfficeLineSelect` — a `fieldControl` — and
  `OfficeLineAdvice`, the words under it: what is left, or over by how much
  and the lines with room as buttons) on the claim, cash advance, budget
  request ("For: An office budget") and supplier bill forms; `BudgetCard`
  draws `source: 'office'` and its suggestion on the four record pages.
- **The SI / DR door**: the SI / BS No. and DR No. of a sales order are written
  through `POST /sales-orders/:id/release` — whoever may edit the order, or
  the **Back Support handling its team** (`mayReleaseOrder()`:
  `supportersFor()` on the quotation's team, the approval step's own rule) —
  at any stage but cancelled, those two boxes only, audited with before and
  after. `GET /sales-orders/:id` sends `canRelease` and opens for such a Back
  Support (`assertOrderVisible`); the web route has no Guard. The old `PATCH`
  stays the editor's.

## Buying ahead for a quotation, batch purchase orders, travel requests (2026-11-10)

The owner's three ("on Purchase Request allow to request also reference by
Quotation"; "if there is multiple purchase request allow to create batch
purchase order"; "Travel Request for shipping lines, transportation or air
flight … redirected to G-FIN › Money out, charged to project / sales order /
quotation / costing / office budget") and his answers: an OPEN quotation may
be bought for through the order and the Incoming; lost, what was spent is
allocated to a project with budget left or an office line; one order mixes
projects, for one supplier; finance may pay a booking itself by credit card;
the Team Leader recognises a travel request too.

- **`PurchaseKind.QUOTATION`** (`shared/quotationBuying.ts`): a request names
  a quotation still OPEN / SUBMITTED / NEGOTIATION, or WON with no sales
  order issued (`checkQuotationTarget`; `GET /purchase-requests/quotations`
  is the picker), and its order (`PurchaseOrder.quotationId`) and Incoming
  follow. **Charged to nothing**: no job ledger row, and goods received into
  a warehouse are the QUOTATION's own stock (`QuotationStock`,
  `receiveQuoteStock`, movements carrying `quotationId`) at the declared
  cost. `quotationSpend()` reads what was spent (the sales order's shape,
  `OrderSpendPanel`). **It finds its home by itself**: issuing a sales order
  on the quotation runs `handOverToSalesOrder()` (requests, orders and cash
  requests become the order's, the held goods `SalesOrderStock`); a project
  built from it runs `handOverToProject()` in `createJobRecord` (direct to
  the project, each live request's declared value still to come COMMITTED,
  what was received INCURRED on its receiving, the goods `ProjectStock`).
  **Lost**, nothing moves by itself: `GET /quotations/:id` sends `buying`
  (`spend`, `canRequest`, `toReallocate`, `canReallocate`) and `POST
  /quotations/:id/reallocate` (its owner / editor, or finance) moves the
  purchasing to a project and budget line WITH BUDGET LEFT
  (`assertBudgetLeft`, refused otherwise) or to warehouse stock (the goods
  join the company shelf at their cost), and each budget or travel request
  to a project or an OFFICE budget line. Purchasing never goes to an office
  line — goods are stock or a project's. The quotation page's "Bought ahead
  for this quotation" card (`pages/sales/QuotationBuying.tsx`) has "+ New
  purchase request" (`/g-chain/purchase-requests/new?quotation=`) and the
  re-allocation forms.
- **One order from several requests** (`PurchaseOrder.batch`, `requestId`
  null): `GET /purchase-orders/batchable?q=` lists approved requests with
  lines left and a `groupKey`; `GET /purchase-orders/draft?requestIds=a,b`
  and `POST /purchase-orders { requestIds }` go through `batchSource()` —
  the requests share a KIND; projects mix freely, a sales order's, a
  quotation's or a warehouse's requests share that one target. Every line
  is one of the requests' lines (no added lines). **Each line is charged to
  its OWN request's project**: `postReceiving` buckets by job × budget line
  × request (INCURRED at the declared value, that request's commitment
  released, the goods that project's stock), `refreshRequestsOrdered()`
  says how far each request named is ordered, and a pull-back reverses per
  request. The order page lists "From purchase requests…" (a panel of tick
  boxes, a request of another group greyed) → `/g-chain/purchase-orders/new
  ?fromRequests=a,b`; lines say "For GT-PR-… · project"; the Incoming asks
  where the goods went as for any project order.
- **A travel request is a `BudgetRequest` with a journey** (`isTravel`,
  `travelMode` SHIPPING | LAND | AIR, `travelFrom`, `travelTo`, `departOn`,
  `returnOn`, `travellers`, `carrier`; `travel: {…}` on `POST` / `PUT
  /budget-requests`, never added to or taken off an existing request): the
  same five sources, release, liquidation and attachments, its own number
  (`travel_request`, GT-TR-…) and its own approval document type
  `travel_request` (`docType(row)` in routes/budgetRequests.ts; settle and
  reopen registered for both) — seeded "Travel request — technical manager,
  team leader, back support, finance manager", the CEO / President above
  ₱100,000, `preparerSigns`, `standIns`. **Finance may book and pay it
  itself**: `POST /budget-requests/:id/book { amount, method, reference }`
  (`gfin.ap.create`; APPROVED, never more than approved, once) writes one
  DISBURSEMENT voucher (`PaymentMethod.CREDIT_CARD` is new) and sets
  `paidDirect`; `refreshBudgetRequest()` then reads paid as SPENT — status
  LIQUIDATED, no commitment, a project charged INCURRED under the request's
  own source, an office line counting it as actual (`officeFigures`), a
  deleted voucher putting it back to approved. Released as cash instead, it
  is liquidated like any budget request. **Menus**: G-OPS › Project
  Management › Travel Requests (`gops.travel_requests`, View Own / View All,
  `/g-ops/travel-requests`; the strip is Costing, Projects, Job Orders, CAD
  J.O., Travel Requests) and G-FIN › Money out › Travel Requests
  (`gfin.travel_requests`, READ) — the budget request register on
  `?travel=yes` (`BudgetRequestsList travel`; the cash registers send
  `travel=no`; a reader holding only the travel keys lists travel alone).
  Raising one is still Budget Requests › Manage Own (`/g-ops/budget-requests
  /new?kind=travel`); `splitBorrowedRights()` gave the new boxes once to the
  budget request readers. The paper is "Travel Request" with a Journey
  section.

## A direct order on a quotation; Travel Requests under Sales (2026-11-11)

The owner's three: "Purchase Order can be linked even to Open Quotation,
Sales Order or Project — check what is missing"; "remove the travel request
on the project management menu, it should be inside the individual project";
"on Sales add between Leads and Quotation the Travel Request".

- **An order with no request may be bought ahead for a quotation** — the one
  link that was missing (a project, an issued sales order and warehouse
  stock already were). `POST /purchase-orders { quotationId }` with no
  request: `checkQuotationTarget` (the request's own rule), kind QUOTATION,
  no project and no warehouse; a quotation WITH a sales order or a project
  is a 400 ("choose one"). `GET /purchase-orders/quotations` is the picker
  (`buyableQuotations()`, shared with the request's). Nothing new
  downstream: the Incoming, the quotation's own stock, `quotationSpend()`,
  the hand-over and the re-allocation read orders by `quotationId`. The
  editor's "For" gains **An open quotation**, refuses a target chosen and
  not named, and opens preset from `?project=`, `?salesOrder=` or
  `?quotation=`. A draft is not re-pointed on Modify (the page never did).
- **"+ New purchase order" on the record**: the project's Purchase
  Requisition tab (Purchase orders card, `gchain.purchase_orders.create`),
  the sales order's Purchasing card and the quotation's "Bought ahead" card
  (`canOrder` beside `canRequest` on both reads).
- **Travel Requests is on the Sales strip, between Leads and Quotations**
  (the registry entry's `group`; the key `gops.travel_requests`, the path
  `/g-ops/travel-requests` and every right unchanged). Project Management
  is Costing, Projects, Job Orders, CAD J.O. again; verify-foundation pins
  both strips. The register still lists every travel request the reader
  may see, whatever it is charged to.
- **A project has a Travel Requests tab** after Budget Requests
  (`?tab=travel`): `ProjectBudgetRequestsCard travel` — the project's
  travel requests alone (`?travel=yes`), "+ New travel request" opening
  `/g-ops/budget-requests/new?kind=travel&jobId=`. The Budget Requests tab
  lists the cash requests alone (`travel={false}`), and `GET /jobs/:id`
  sends `travelRequestCount` beside a `budgetRequestCount` without them.
  The Budget requests card on a sales order, quotation and costing keeps
  both kinds and gains "+ New travel request" (`onRaiseTravel`).

## The quotation's rules of 2026-11-14

The owner's audit of the Quotations list ("only the owner can edit — sales
engineer, its sales manager, its team leader and CEO"; cards; "an author's
name has to be acknowledged by the user"; "Inquiry"; files from costing and
leads, never printed; Mark sent › Won › Job Order; Modify hidden once sent
or approved).

- **Who edits a quotation is who moves it**: `mayEditQuotation(me, q)` /
  `mayEditWith(me, scope, q)` in `shared/quotationMovers.ts` — the quotation
  edit right AND its owner, a Team Leader or Sales Manager of its team, the
  CEO / President or a super admin. It REPLACES `canEditRecord(…,
  'quotations', …)` on every quotation route (lines, revisions, submit,
  withdraw, the PATCH, reopen, the attachment guard, `canEdit` on the list
  and the page): Manage Team / Manage All no longer edit somebody else's.
  The refusal is `EDITOR_REFUSAL`. Cost visibility (`canSeeQuotationCost`)
  is unchanged.
- **A quotation raised in another person's name waits for them**:
  `Quotation.createdById`, `authorAckPending`, `authorAckAt`. `POST
  /quotations { ownerId }` (still Manage All's to do) sets it pending and
  tells the author; `POST /quotations/:id/acknowledge` is the author's
  alone, once (a conditional claim), the creator told. Until then submit for
  approval and every status move but Lost / On hold are a 400
  (`refuseUnacknowledged`). `GET /quotations/:id` sends `authorAck { pending,
  at, by, canAcknowledge }`; the page shows the note with Acknowledge.
- **The lead's and the costings' files come along**: on create, copies onto
  `quotation` captioned "From lead …" / "From costing …" (`copyAttachments`,
  after the commit, never failing the save). The costing page has an
  Attachments card (`costing`: read by costing readers, written by whoever
  may edit that costing). **The quotation's paper NEVER carries its files**
  — `?attachments=1` is ignored and "Print with attachments" is gone: they
  show what the supplies cost. The sales order's paper (internal) still does.
- **The page's buttons**: Submit for approval › Mark as sent › **Mark won**
  (while Submitted / Negotiation, with an approved revision) › **Request job
  order** (the primary once won; its approval builds the project) with
  Create sales order beside it; "Create project directly" moved into ⋯.
  **Modify shows only on a draft the customer has not been sent**
  (`draftToModify`: the latest revision DRAFT, and the quotation OPEN or
  that draft made after it was sent). Pending or approved is pulled back
  first; sent, ⋯ New revision — which now also takes a DRAFT that was
  already sent (an imported quotation; the API's `sentDraft`). ⋯ "Closing
  date, contact and status…" still opens the details page for what is not
  on the customer's paper.
- **Only an approved quotation is sent** (2026-11-16, closing the page's
  hidden "Mark as sent" on the server): `assertOutcomeChange` refuses
  SUBMITTED and NEGOTIATION (`MSG_APPROVE_BEFORE_SENT`) for a quotation with
  no approved revision (`standsApproved` — an unchanged SCORO import counts)
  coming from outside `SENT_OUTCOMES` (Submitted, Negotiation, Won) — from
  Opportunity, On hold or Lost alike; one already with the customer moves
  between those stages unasked. `allowedTargets` leaves both off such a
  card, so the board offers neither; the page's Change status and the list's
  mass action (`needsApprovalFirst()` in `Quotations.tsx`) say "is approved
  before it is sent". A lost quotation may go back to Opportunity
  (`NEXT_OUTCOMES.LOST`). verify-pipeline and verify-sales pin it.
- **Words and cards**: "Inquiry" (the editor, the page, the lead's "Inquiry
  came via", its paper). A lead's costings ALL prefill the editor's Costing
  rows. The list's cards are whole pesos (`formatWholeMoney`), and every
  list card's figure shrinks with its card (`.list-summary .kpi` is a size
  container; `clamp(--fs-xs, 11.5cqi, --fs-base)`).
- verify-sales and verify-pipeline pin it.

## A costing counts whole, or for its installation only (2026-11-14)

The owner's question: "Sales quotation X = A equipment + B job order /
installation by Project Management; sometimes the engineer's costing contains
A + B — how do we distinguish it?" The costing already knows: its lines sit
under budget lines. **SUPPLY (A) is Materials and Equipment
(`SUPPLY_CATEGORY_CODES`), INSTALLATION (B) everything else.**

- **The choice is per costing on a revision**: `QuotationRevision.costingScope`
  (the first costing) and `QuotationRevisionCosting.scope` — `WHOLE` (the
  default) or `INSTALLATION`. `costingScopes: { <costingId>: scope }` on `POST
  /quotations` and `PATCH …/revisions/:id` (`costingScopesOf`, an unknown word
  a 400); `setRevisionCostings(tx, id, ids, scopes?)` writes it and keeps a
  kept costing's choice; `revisionCostingScopes(revision)` reads it; a new
  revision carries it. All in `shared/costingSets.ts`.
- **`costingSplit(costing)`** (`shared/quotation.ts`, exact in centavos) gives
  supply and installation cost and each priced as the costing prices it (cost
  × contract ÷ total cost), the installation taking the rounding.
- **Installation only gives ONE line**: `costingsForQuote(ids, tx, scopes)`
  hands such a costing to the mapping as a single section,
  `INSTALLATION_LINE` ("INSTALLATION AND COMMISSIONING"), worth its
  installation price — "Fill from costing" and the editor's preview
  (`GET /quotations/costing-lines?installation=a,b`) alike.
- **The make-up is internal, never printed**: `GET /quotations/:id` sends each
  revision's `costings[].scope` and, to a cost viewer, `costMakeup` — per
  costing its equipment and installation counted (and equipment left out),
  the quotation's own supplier-costed lines, and `doubleCount` when a costing
  counted whole holds equipment while the quotation also has supplier lines.
  The page draws it under the cost panel (`CostMakeupBlock`); the editor has
  "It counts for" beside each costing.
- **A project budgets what was counted**: `costingsForJob(ids, customerId,
  scopes)` — `POST /jobs` (the revision's scopes) and a job order's approval —
  runs an installation-only costing through `installationOnly()`: its
  non-supply lines as the budget, the installation's share of the contract
  value, the schedule of values scaled to it exactly (the last phase takes
  the rounding). The costing itself never changes.
- verify-sales and verify-delivery pin it.

## Travel requests, one place at a time (2026-11-14)

The owner's calls: "why when a travel request is clicked it goes to Project
Management", "default view Mine", "after it is approved it should no longer
be listed here, it goes to G-FIN Money Out, then a liquidation; when
liquidated it no longer exists on the travel request".

- **A travel request's pages are its own**: `/g-ops/travel-requests/new`,
  `/:id/edit`, `/:id`, and `/g-fin/travel-requests/:id` — the budget
  request's `BudgetRequestEditor` / `BudgetRequestDetail` under the Travel
  Requests entry, so the strip is Sales' (or Money out's) and the Shell's
  Back reads "Travel Requests". Opened by a budget-request address (a bell,
  an older link), the page moves itself there (`replace`, the query kept);
  the editor on a travel path is a travel request without `?kind=travel`.
  The page sets no back link of its own for a travel request.
- **`?stage=request|money|closed`** on `GET /budget-requests`
  (`REQUEST_STAGES` in routes/budgetRequests.ts; an unknown one a 400):
  request = DRAFT, PENDING_APPROVAL, REJECTED; money = APPROVED, RELEASED,
  REFUND_DUE; closed = LIQUIDATED, CANCELLED. Declared ("Where it stands")
  on the two travel lists only. **Sales › Travel Requests opens on Mine and
  `stage=request`**, G-FIN › Money out › Travel Requests on `stage=money` —
  `defaultFilters`, a bare visit only, the chip removed lists everything.
  Sales' list shows two cards (Travel requests, Pending approval); the money
  cards are G-FIN's. verify-finance pins the three stages.

- **Sales' travel request is charged to a quotation, a sales order or an
  office budget** (the same day, the owner's call): the form opened from
  Sales › Travel Requests offers those three (`TRAVEL_KINDS` in
  `BudgetRequestEditor.tsx`, starting on A quotation) — never a project or a
  costing; a project's travel request is raised on the project's own Travel
  Requests tab (`?jobId=`), and one opened from a record's card keeps that
  record.
- **Once a project holds the budget, the sales order and the quotation take
  no new request** ("check always that the cost on the sales order is not
  yet pulled to the Project Management budget"): `projectOfQuotation()` in
  `shared/budgetRequestSources.ts` — a project, not cancelled, built on a
  revision of the quotation or on a costing behind one — and `checkSource`
  refuses a request (cash or travel) on such a quotation or on a sales order
  booked from it, naming the project to raise it on. `GET
  /budget-requests/sources` leaves them off the picker (by the revision's
  own project; the save still decides). Requests raised before the project
  was built were handed over to it, as ever. verify-delivery pins it.

## The split travel request, and money documents' own steps (2026-11-21)

The owner's call: "the air fare and the booking of the hotel can be paid by
finance through the company credit card", then his answers on the flaws
found on the live site (GT-TR-2026-0002, ₱88,065.68: air fare and hotel
beside food and pocket money; its requester held both the Technical Manager
and Team Leader steps). Not changed, his call: every liquidation still goes
to the CEO / President.

- **A travel request's line says who pays it**: `BudgetRequestItem.financePays`
  (the editor's "Paid by" column on a travel request only; a line named like
  an air fare or a hotel starts as finance's, `financeLikely()` in
  `components/RequestLines.tsx`). The save writes `BudgetRequest.financePart`
  (those lines' sum, 0 on any other request); the CASH part is `amount −
  financePart`. Finance may change which lines it books on an APPROVED
  request with no money out yet (`PUT /budget-requests/:id/finance-lines`,
  `gfin.ap.create`, the amount never moves; the page's ⋯ "Who pays which
  line…").
- **Bookings and the cash release are two kinds of money out**:
  `PaymentAllocation.booking` marks a booking. `POST /budget-requests/:id/book`
  (`gfin.ap.create`) takes as many bookings as the trip needs — together
  never past the finance part, checked under the request's row lock —
  with the booking reference, `Payment.cardLast4` and `statementMonth` (the
  payment's month by default); a request from before the split with no
  lines is booked whole as before. The cash part is released in ONE
  voucher as ever (`settleable('budget_request')` owes the cash part only).
- **`refreshBudgetRequest()` reads them apart**: `amountReleased` is the CASH
  released, `amountBooked` the bookings, `amountSpent` the liquidation plus
  the bookings. A request that is all finance part is LIQUIDATED at its
  first booking; one with a cash part is RELEASED once the cash is out and
  liquidated with receipts as ever (`cashSpent()` — the liquidation's part
  — drives the refund and the excess); bookings may continue after. On a
  project, a booking is INCURRED at once and the cash COMMITTED until its
  liquidation. The liquidation deadline runs from the cash release only.
- **One reading of what a request's money stands for**:
  `requestMoney()` in `shared/requestMoney.ts` — `waiting` (approved, not yet
  out: amount − booked − released, freed once the cash is liquidated),
  `cashOut`, `spent`, `booked`, `total`. The office budget (`officeFigures`
  counts `booked`, never `spent`, since the liquidation claim is counted
  apart), the record budgets (`weigh`), a sales order's and a quotation's
  spend, Budget Monitoring's Requested, the working position's "to release"
  and the request's own "This request" all read it. A new reader of a
  budget request's money goes through it.
- **The paper**: the Breakdown's "Paid by" column, a "How it is paid" table
  (finance books, each booking, still to book, the cash part), and the
  liquidation figures over the cash part alone.
- **The same card charge is never paid twice**: a booking reference already
  on a reimbursement line or another card charge is refused; a reimbursement
  whose receipt no. is a card booking's reference is refused at submit,
  naming the booking. **Card statement**: Payments & Repayments filters
  `?statement=YYYY-MM` and `?matched=yes|no`, a "Card statement" column, and
  the mass action "Tick off the card statement" (`POST
  /payments/statement-match`, `gfin.ap.create` / `edit_all`, card charges
  only, `statementMatchedAt` / `ById`, audited).
- **Liquidation deadlines**: `shared/liquidationReminders.ts` on the activity
  reminders' minute tick (from 08:00 Manila) tells the requester three days
  before (`liquidationReminderAt`) and on the day (`liquidationDueNoticeAt`),
  each claimed once; bell and email. **A new budget or travel request is
  refused** while the requester has cash RELEASED past its deadline with no
  liquidation filed (`overdueLiquidationOf()`, routes/budgetRequests.ts).
- **A money document's own steps go up**: `MONEY_DOCUMENTS` in
  `shared/approvals.ts` — `budget_request`, `travel_request`,
  `cash_advance`, `expense`. On these `heldSequences()` signs nothing at
  submit whatever `preparerSigns` says, and a step the requester holds
  (`holdsStep`, or they are among its holders) goes to their "Reports to"
  (`activeSupervisor`) ALONE, who signs it and co-signs the next step they
  hold — never to another team's holder (the owner's call on GT-TR-2026-0002:
  Salvador, GIB's only Technical Manager, saw his step fall to every other
  team's Technical Manager; it is Carter's). With nobody above them, the
  step's other holders. `ApprovalContext.documentType`
  carries the type (`ctxOf` reads it off the stored request, submit and
  `routePreview` set it). Every other document keeps the preparer's
  signature as before.
- **Also**: a budget request whose purpose reads like a trip says so on the
  form and links the travel request (`looksLikeTravel()`); a reimbursement
  line takes `perDiem` (no receipt needed at submit) and, spent abroad,
  `foreignCurrency`, `foreignAmount`, `exchangeRate` (the pesos stay
  `amount`; the editor works them out from the rate); the Sales travel list's
  first card says rejected and cancelled are left out.
- `markBookedTravelRequests()` (`shared/travelSplit.ts`, the seed, once,
  `seed.travelSplit20261121`) marked every travel request booked whole
  before as all finance part, its allocations bookings.
- verify-finance pins the split, the double-claim refusal, per diem and
  foreign lines, the statement tick, the overdue block and reminder, and the
  money documents' steps (489 passed; the nine that fail failed at the
  commit before too). verify-delivery's two releases are dated today, or the
  overdue block stopped the requester's next request.

## A reimbursement against the project budget (2026-11-09)

The owner's question: "how can we see if the request in Reimbursement
appear or allocated already in budget monitoring prior approval to see if
there is remaining budget". It did not: a claim charged to a project posts
INCURRED on its last signature (`settleExpense`) and nothing before, so the
approver had no figure for the line and Budget Monitoring no trace of the
claim.

- **One rule: `shared/projectBudget.ts`.** `projectBudgetByLine(jobId, {
  exclude, own })` moved there from routes/procurement.ts (re-exported) and
  every line carries **`requested`** — what is asked on the line and has
  posted nothing yet: expense claims (reimbursements and liquidations)
  PENDING_APPROVAL, cash advances charged to the line and still to be
  liquidated (pending, approved or released; a released one whose
  liquidation is already pending counts once, as the liquidation; a LOAN —
  `repayable`, every advance raised since 2026-10-15 — is never liquidated
  to a project and is left out), and budget requests approved or pending
  but not yet released (released cash is COMMITTED). `requestedByLine()` is
  the reading; `budgetPosition()` in routes/jobs.ts (Budget Monitoring,
  `GET /jobs/:id` → `position[].requested`, `summary.requested`) reads it
  too. **Shown, never subtracted**: Available stays budgeted − committed −
  incurred (Phase 4's rule) — a figure that may yet be refused or returned
  never reads as spent. The project's Budget tab has a **Requested** column.
- **`chargeAgainstBudget()`** is the one card for a document charging one
  line — `claimBudget(claim)` and `advanceBudget(advance)` — the line as it
  stands with the document's own rows and its own `requested` left out
  (`own`), "this document", what is left after, `over`, and `requested`
  (what else waits on the line); `basis` is `asked`, `released` (an
  advance's cash out), `settled` (posted — the line read as it stands, its
  rows on the ledger) or `closed` (refused or withdrawn). `GET
  /expense-claims/:id` and `GET /cash-advances/:id` send it as `budget`
  (null on an overheads document or a loan); the submit routes put the
  line's position in the approval SUBJECT (`budgetPosition()`: "Materials:
  PHP 120,000.00 available → PHP 95,000.00 left"), so the bell and My Work
  carry it; both papers print "Against the project budget"
  (`budgetSections()` in routes/finance.ts) before the notes. The budget
  request's `requestBudget()` reads the same module (`own:
  { budgetRequestId }`) and sends `requested` too.
- **The web card is one component**, `components/BudgetCard.tsx`
  (`BudgetCard`, `RequestBudget`, `SOURCE_WORDS`, `RequestSource` — moved
  out of BudgetRequests.tsx, which re-exports the two types): "Also waiting
  for approval" under Already spent, the other lines' Waiting column, the
  noun "This request" / "This claim" / "This advance". On the claim page and
  the advance page it sits under the Approval panel, as on the budget
  request's. verify-finance pins the figures against `budgetPosition()`.

## A budget request on a sales order, quotation or costing (2026-10-26)

The owner's call: "valid not only for project but also on Sales Order,
Quotation and Costing" — his answers: a FINAL costing, an OPEN or WON
quotation, an ISSUED sales order; yes, a project built from it takes the
requests over; the budget line stays required ("it can be allocated on
cost"); raised by the record's preparer, their Team Leader or whoever may
read it with the create right.

- **A request names exactly ONE record**: `BudgetRequest.jobId` is optional
  now, beside `salesOrderId`, `quotationId` and `costingId` (Restrict).
  `checkSource()` in `shared/budgetRequestSources.ts` is the rule at create
  (one and only one, the record still standing, `mayRaiseOn()`: the owner,
  the module's View All, their Own / Team scope, or the owner's "Reports
  to"); a Modify never moves it. The route, release, liquidation, refund and
  both registers are unchanged.
- **What it is checked against**: a project's request reads Budget
  Monitoring as before; the others `recordBudget()` — a costing its cost per
  budget line, a quotation the cost per line of the costings behind its
  value revision (else its lines' whole cost in pesos, one "Quoted cost"
  row), a sales order its quoted cost less `salesOrderSpend()` (one "Sales
  order cost" row) — less the other requests on the same money (released
  cash out is committed, a liquidated one's spend incurred; a costing and
  the quotations costed from it share their requests). `requestBudget()`
  returns `source` and `perLine` beside Budget Monitoring's shape, so the
  page, the register's "Available after", the paper ("Against its cost")
  and the approvers' subject read it alike. Over is said, never refused.
- **Nothing posts to a ledger without a project**: `refreshBudgetRequest()`
  commits only where `jobId` is set; the liquidation claim carries no project
  and posts nothing. `salesOrderSpend()` counts a sales order's released
  budget request cash (committed, then incurred once liquidated) — the
  order's cost panel and the request's figures agree.
- **The hand-over**: `createJobRecord()` calls `adoptBudgetRequests()` in
  its transaction — the requests on its costings, on its quotation (the
  approved revision's, else `fromQuotationId`, which a job order passes) and
  on that quotation's sales orders take the project's `jobId`; released cash
  is committed on the project, an approved liquidation charged INCURRED there
  (`postedToJob`), a draft or pending one follows; one audit row each. The
  record it was raised on stays on the request (`raisedOn`).
- **Screens**: the request page's **For** (A project / A sales order / A
  quotation / A costing, `GET /budget-requests/sources?kind=&q=`, the
  readable ones, newest 50), its budget panel "Its cost"; `GET
  /budget-requests/budget` takes any of the four keys and sends
  `categories`. The Budget requests card (`RecordBudgetRequests`) with "+ New
  budget request" sits on the sales order, quotation and costing pages
  (`?salesOrderId=`, `?quotationId=`, `?costingId=` on `/new`). The
  registers' **For / Purpose** column and a **For** filter (`?for=`); the
  list paper and reports read "By project or record". A costing, quotation
  or sales order is not deleted while a request names it (the refusal names
  it). verify-delivery pins the refusals, the three budgets, no ledger, the
  register filters and the hand-over.

**A budget request takes attachments** (2026-11-03, the owner's call: "on
budget request add attachment option") — the cash advance's rule: an
`Attachments` card on the request page and an Attachments section on its
editor page, filed with the save and BEFORE a submit; `budget_request`
attachments read by whoever reads the request (`assertCanSee`, else a decider
through `mayDecide`), written while it is a DRAFT or PENDING_APPROVAL by
whoever may change it (`canEditRecord`); the paper prints them behind
(`withAttachments`, `?attachments=0` bare); a deleted request takes them.

**The purchase request and order line's description** is the quotation's box
(the same day): `MemoryInput multiline` in `ItemCell`, growing with its lines
(2–10 rows), dragged taller at its corner, remembering what was written
before through `GET /purchase-requests/suggest/fields` and `GET
/purchase-orders/suggest/fields` (`?field=description&q=&name=` — the item
named on the line first; requests the caller may read and, with a purchase
order View key, orders), its list opening in the cell.

## Charged line by line: reimbursements and budget requests (2026-11-11)

The owner's call: "allow a multiple allocation for different project — a
Statement of Account for a credit card used on different projects or the
office; if created for a specific project make it the default per item";
and "make sure the TM … who handles the budget monitoring agree". Mockup
first: `docs/mockups/claim-line-allocation.html`.

- **Each line names its place**: `ExpenseClaimLine` and `BudgetRequestItem`
  carry `jobId` + `costCategoryId`, or `officeBudgetLineId`.
  `shared/lineCharges.ts` is the ONE rule, `collapse()`: every line in one
  place (or none named) keeps the document WHOLE — the header carries the
  place, the lines none, `split` false, so every reader written before works
  unchanged; lines in different places make it `split` (header names no
  project and no office line; a budget request's `costCategoryId` is the
  Indirect stand-in). `checkLineCharges()` checks each place (a project not
  cancelled with a budget line; an office line open, or the one it carries).
  Only a project's or the office's request is split — one on a sales order,
  quotation or costing, and a travel request, are charged whole (a 400).
- **Where the money lands, per place**: `settleExpense` posts one INCURRED
  row per project and budget line (`chargeGroups`); `refreshBudgetRequest()`
  commits the released cash by each place's share (`spreadOver()` in
  `shared/budgetRequestCharges.ts`, exact to the centavo), a direct payment
  the same; `requestedByLine()` (Budget Monitoring's Requested) and
  `officeFigures()` read split claims' lines and split requests' items. A
  liquidation of a split request names each receipt's place, one of the
  request's (`requestPlaces()`); of a whole one, the place stays forced.
- **One card per place**: `shared/chargeCards.ts` — `claimCards()` /
  `requestCards()` (`budgets` on the GETs; `budget` is null when split), the
  approvers' subject (`cardsPosition`) and the papers print a block each.
- **The project budget agreement**: a new approver type,
  `PROJECT_MANAGERS` — every project the document charges
  (`ApprovalRequest.jobIds`, `SubmitInput.jobIds`, `jobIdsOf()`) must have its
  manager (its Technical Manager; else the step's role on the requester's
  team, else the CEO / President) agree. `projectAgreementOpen()` in
  `shared/approvals.ts`: `approversForStep` lists only those still to agree,
  an Approve that leaves another project waiting keeps the step open
  (`act()`'s `stillWaiting`; nobody newly told), a manager never agrees twice,
  never co-signed by another step and never the preparer's (`holdsStep`).
  `stepApplies()` passes the step over when nothing charges a project
  (submit, `act()`, `routePreview`, `approvalSlots`, `historyFor`); the paper
  prints one slot per manager who agreed. Seeded on "Reimbursement — team
  leader, project budget agreed, back support, checking, finance manager,
  CEO / President" and both "Budget Request — team leader, project budget
  agreed, …" routes, step 2 after the Team Leader; the routes before are
  RETIRED. A verify script reading a step passes `ctxOf(request)`, never a
  bare `{ jobId }`.
- **The forms**: the "Charge to" on the claim and the budget request is every
  line's default; each line has a **Charged to** column (`ChargeCell` in
  `components/LineCharge.tsx`: projects, then office lines, and the project's
  budget line), "default" under a line that takes it, "Apply the default to
  all lines". The record pages list each line's place and a card per place;
  the registers say "Several places". verify-finance pins the split claim,
  the agreement step, the per-project posting and the request's committed
  shares.

## Reimbursements (2026-10-15)

The owner's module 6, on the expense claim (`gfin.expenses`, the menu now
labelled **Reimbursements**, the path and keys unchanged); his route: "Back
Support > Finance Staff > Finance Manager > CEO", after the requester's
Team Leader.

- **The route** is seeded "Reimbursement — team leader, back support,
  checking, finance manager, CEO / President" (`expense`, `preparerSigns`,
  `standIns`): Team Leader (SUPERVISOR, falling back to `team_leader` on the
  team), Back Support (team-scoped), **Checking (Finance Staff)** (ROLE
  `finance`), Finance Manager, CEO / President — every claim and every
  liquidation. "Expense claim — supervisor then finance" is RETIRED; a claim
  pending on it finishes on it. The cash advance takes the same five
  ("Cash advance — team leader, back support, checking, finance manager,
  CEO / President"; "Cash advance — supervisor then finance" RETIRED).
  **Assign Finance Manager and CEO / President in Admin › Users** — until
  then claims and advances stall at step 4, and `audit-workflows.ts` says
  so. A verify script that settles a claim needs a holder of each
  (verify-finance and verify-delivery make a `ceo`).
- **The status in the owner's words**: `openSteps(documentType, ids)` in
  `shared/approvals.ts` reads the step each open request waits on (one
  query a page) and `stageWords(status, step, owed)` says it — TL Approval,
  Back Support, Checking, FM Approval, CEO Approval (an old route's
  "Supervisor approval" / "Finance approval" read the same), For Release
  (approved, something still to pay), Paid (REIMBURSED), else the status.
  The list's rows carry `stage`; cash advances use the same two.
- **The list is the sample's**: Reimbursement No., Date of reimburse,
  Requester, Team (`teamOfUser()`), Project /
  Purpose (a liquidation names what it accounts for), Amount, Status; Kind
  and Lines under Columns; tick boxes. Filters status, pending (in
  approval), for release, kind, requester (`claimedById`), team, date
  range. **Cards** (`claimListSummary()`, the list's own query): Sum of all
  reimbursements, Pending process, For release, Total paid out — the counts
  equal their filters (verify-finance). "+ Add reimbursement" opens the
  one claim form, Attachments at its foot.
- **The approver checks the receipts** (2026-10-23, the owner's call: "the
  preview of the attachment … as reference by the approver"). The claim
  page's **Receipts and attachments** card sits right under the Approval
  panel, each file's first page shown (the one `Attachments` card); `GET
  /expense-claims/:id` and `/:id/pdf` take `requireAnyOrDecider`, and the
  `expense_claim` attachment guard admits whoever may decide its open
  request (`mayDecide`) while it is PENDING_APPROVAL — so a Team Leader or
  Back Support with no right to the register opens it from the bell; the
  web route has no Guard. The paper prints the receipts behind the claim
  (`withAttachments`; ⋯ "Print without attachments" is `?attachments=0`).
- **The report** is the `reimbursements` kind (claims dated in the range,
  drafts out; by month, requester, team, kind, status; narrowed by
  `requestedById`, `teamId`, `status`; `gfin.expenses.view_all`).

## Cash advances as money lent (2026-10-15)

The owner's module 7 ("Cash Advance (Money Lent to Employee)") and his
answer: yes, a loan repaid in payments — salary deduction included, entered
by finance; an advance already released keeps its liquidation.

- **`CashAdvance.repayable`** (default false) is set on every advance
  raised from now on (`POST /cash-advances`); `repaidAt` dates the last
  repayment. A **repayable** advance is approved on the five-signature
  route (see Reimbursements), released in one voucher as before, then
  **repaid**: RECEIPT allocations of kind `advance_refund` (the same column,
  `amountRefunded`, holds the repayments) until nothing is left —
  `refreshAdvance()` gives APPROVED → RELEASED (owing) → **PAID**
  (`CashAdvanceStatus.PAID`, new), re-derived from the allocations so a
  deleted repayment puts the balance back; no liquidation deadline. A loan
  is never liquidated: an expense claim naming it is a 400. An older
  advance (`repayable` false) keeps everything as it was: liquidation,
  refund, REFUND_DUE, LIQUIDATED. `settleable('advance_refund')` owes a
  loan's released less repaid while RELEASED; `GET /payments/open?kind=
  advance_refund` lists loans being repaid beside refunds due;
  `financePosition`'s `advancesInHand` counts a loan's unrepaid balance.
  "One advance at a time" reads "has not been repaid yet" for a loan.
- **Salary deduction** is a `PaymentMethod` (`SALARY_DEDUCTION`): money in
  on a cash advance only (anything else is a 400), cleared as recorded; the
  repayment form offers it only on an advance.
- **The register is the sample's**: CA No., Date requested, Requester, Team,
  Project / Purpose, Amount, Status in the owner's words
  (`advanceStage()`: the open step's TL Approval … CEO Approval, For
  Release, **Repaying** while a balance is owed, Paid), Total payment made
  (with what is left; "by liquidation" on an older one), Payment history
  (the advance's page, `#payments`). Filters status, repayment (`owing`),
  approval, for release, liquidation overdue, requester, team, date range.
  **Cards** (`advanceListSummary()`): Total granted CA, Less total payments
  made, Net outstanding balance (= the balances of the loans still being
  repaid, asserted), In approval. **Payment entry** (the A/R create right)
  picks an active CA, then the ordinary repayment form. The page reads
  "Repaying", shows Repaid and Balance, the Payment history, and **Record
  repayment**; Liquidate is offered on an older advance only.
- **The report** is the `cash-advances` kind (requested in the range: granted,
  released, repaid, outstanding; by requester, team, status; repayments in
  the range by method; `gfin.cash_advances.view_all`).

## Commissions (2026-10-16)

The owner's "Commission Request System" spec: G-FIN › Money out ›
**Commissions** (`gfin.commissions`, OWNED; `/g-fin/commissions`,
`routes/commissions.ts`, `pages/finance/Commissions.tsx`, numbering type
`commission_request`, GT-RFC-2026-0001; tables `CommissionRequest` +
`CommissionShare`).

- **Raised only on a FULLY COLLECTED sales order**: ISSUED, its live
  (not cancelled) invoices together cover the order's net, and every one is
  PAID. `orderSource()` is the one reading — the order's money (total, VAT,
  net, the lines' cost through `quotationTotals`), each invoice and the
  collections applied to it (their OR numbers and the latest day), the
  project built from its quotation — and says in words why an order is not
  yet eligible. `collected` is what was settled on each invoice plus the EWT
  it withheld at source (withheld is paid to the government on our account,
  never short-paid). One STANDING request per order (anything but
  CANCELLED, PAID included), decided under a lock on the order's row.
  **Never on a deal invoiced in SCORO** (2026-10-17): an order with a live
  invoice `importedFrom` 'SCORO' is refused ("… was invoiced in SCORO —
  commissions are raised on deals booked in G-CORE") and left off the
  eligible orders — its collection is history, not G-CORE's money.
- **One arithmetic: `shared/commission.ts`** (exact in BigInt centavos,
  half away from zero; `web/src/lib/commission.ts` its copy, pinned equal on
  300 random requests by verify-finance): actual margin = collected − VAT −
  total cost (the owner's banner); gross = max(0, margin) × rate; a share =
  gross × share % with the remainder on the largest share, so the shares add
  up to the gross; tax = share × tax % (**10% by default**, editable per
  line); net = share − tax − CA deduction. The shares must add up to 100%;
  INDIVIDUAL is one person at 100%. Every figure is SNAPSHOTTED on the
  request when saved.
- **Who raises it is `mayRaiseCommission()`** — `mayRequestInvoice`'s rule:
  the create right AND the order's author, the quotation's owner, their
  Team Leader ("Reports to", or a `team_leader` on the quotation's team), or
  `edit_all`. Who reads it: `view_all`, the requester, a BENEFICIARY, or —
  through `requireAnyOrDecider` — whoever may decide its open request.
  Sales (and so Industry Specialists) and Team Leaders hold own-scope;
  Finance reads all; the Finance Manager holds `edit_all` and `delete`;
  the executive and the CEO read all.
- **The commission is the ORDER's salesperson's** (2026-12-11, 4742.2:
  booked by Julian, the quotation Camille's, and Camille filed it as hers):
  a new request starts with whoever BOOKED the sales order at 100%, the
  stored `salespersonId` and "Sales personnel" are the order's owner, and
  an INACTIVE login is still offered and accepted as a beneficiary (the
  owner's call: they earned it; `checkSheet` refuses only an outside
  login). The "file its commission" bell goes to the order's salesperson
  alone — or, when they have left, to the quotation's owner to file it for
  them (My Work the same, "· for <name>"). A request paying nobody who
  booked the order says so on the form, the record (`salespersonNotPaid`)
  and the approvers' subject. **The register finds them** (2026-12-24): the
  `unpaidSalesperson=yes` filter ("Salesperson: Not paid to its
  salesperson") lists the standing requests on a sales order with no share
  for its owner — `notPaidToSalespersonIds()` (raw SQL, Prisma cannot
  compare the two columns), cancelled ones left out — the rows carry
  `salespersonNotPaid` (said under the order), the paper's filter line
  names it, and the warn card of the same name (`summary.
  notPaidToSalesperson`, shown while above zero) opens that list.
  verify-finance pins it.
- **"+ Add person" offers the deal's people first** (`dealPeople()`): the
  sales order's author, the quotation's owner, their Team Leader, the
  project's Technical Manager, and the job orders' Technical Manager,
  engineer, lead, support and assigned personnel — each with what they did;
  anyone else through `PersonSelect`.
- **A CA deduction repays the beneficiary's cash advance**: it must name one
  of the person's open REPAYABLE advances (RELEASED) and stay within what is
  FREE on it — the balance less the deductions other unpaid commission
  requests already reserve (`openAdvances()`).
- **The route is the engine's `commission`**: seeded "Commission — finance
  manager, CEO / President" (ROLE `finance_manager`, ROLE `ceo`,
  `standIns`). **Nobody approves a commission that pays them** (2026-12-01,
  found walking the flow: on GT-SO-2026-0010 the CEO was the beneficiary and
  the CEO step's only holder): submit stores the beneficiaries on
  `ApprovalRequest.payeeIds` (`SubmitInput.payeeIds`,
  `ApprovalContext.payeeIds`); `approversForStep` takes them off every step
  (`withoutPayees` — a step only they hold goes to their "Reports to"),
  `withPayeeRule` (called by `withCeoRule`, so every reader of a route has
  it) passes over a ROLE step whose every active holder is a payee with
  nobody above them (`payeeDrop` in `stepApplies`) — the CEO's own
  commission is the Finance Manager's alone — and `deciderFor` refuses a
  payee outright, super admin or stand-in alike. Any document type may pass
  `payeeIds`. The New form shows the real route (`GET /commissions/route
  ?amount=&userIds=`, the gross and the beneficiaries, above `/:id`), never
  fixed words; a draft's preview reads the gross, as submit does.
  Submit / withdraw / cancel / DELETE (draft or cancelled) as
  every routed document; `settleCommission()` claims PENDING_APPROVAL →
  APPROVED and tells whoever may pay; a return or rejection is DRAFT again;
  `onApprovalReopened` takes an approved one back to draft and is refused
  once PAID.
- **Paying is `POST /:id/pay`**, `gfin.ap.create` + `gfin.commissions.
  view_all` (money out is A/P's right): claimed on APPROVED → PAID, and in
  the same transaction one DISBURSEMENT voucher per beneficiary for their
  net (a `PaymentAllocation.commissionShareId`, the share's `paymentId`),
  and each CA deduction recorded as a repayment of the advance — a RECEIPT
  of the new method **`COMMISSION_DEDUCTION`** allocated to it, checked
  against what it still owes, `refreshAdvance()` deciding its status. POST
  /payments never takes that method, and `DELETE /payments/:id` refuses a
  commission payout or its deduction — the two are one decision.
- **The register** (`commissionListWhere()` → `{ base, where }`): RFC No.,
  Requester, Team, SO No. (a link), Date requested, Amount (gross, net under
  it), Status in the stage words; the owner's five cards — Total
  commissions paid, Pending approval, Active requests, Sales teams eligible,
  Avg. margin rate (margin over the net of VAT, weighted by value); the
  paper `GET /commissions/pdf`; "+ New Commission Request" and Report (the
  `commissions` kind of G-FIN › Reports: by month, by team, by person, by
  status, `gfin.commissions.view_all`).
- **The editor is a page** (`/new?salesOrder=`, `/:id/edit`): the eligible
  orders (`GET /commissions/eligible-orders`), the breakdown read-only with
  the banner, type, rate, the beneficiaries table with its TOTALS row, Save
  at both ends. **The record page** links the sales order, quotation,
  project, each invoice and each collection (OR No.), shows the payout
  vouchers, Pay as the next step when APPROVED, and Print ("Commission
  Request" through `renderDocument`, Requested by + `approvalSlots`). A
  **Commissions** card (`CommissionsCard`) sits on the sales order page and
  the project's Progress & Billing tab — the register's own list, hidden
  without its right.

## Spreadsheet attachments (2026-10-05)

A browser cannot show a workbook, so an attached price list downloaded every
time somebody only wanted one figure. `openAttachment()` now sends a
spreadsheet (by EXTENSION — `isSpreadsheet()`; Windows uploads a .csv as
`application/vnd.ms-excel`) to `/files/:id` (`pages/FileViewer.tsx`) in a tab
of its own, outside the Shell and in the day theme. Every screen that opens a
file goes through that one function, so all of them got it.

- **Read-only, values only**: the text Excel shows (`cell.w`, through the
  cell's own number format), one tab per visible sheet (a hidden sheet is
  named in the footer, a very hidden one is not), merged titles spanning their
  columns, the headings row guessed (`detectHeaderRow()`) and changeable, held
  under the column letters like Freeze Panes, and a search that is case- and
  comma-blind ("12500" finds 12,500.00) across every sheet. No formulas,
  links, colours or pictures — what reaches the page is plain text, rendered
  as text. Download stays, from the bytes already fetched.
- **The bytes come through `/api/attachments/file/:id`**, so each record's
  attachment guard still decides; refused or missing reads "not available".
  No API change: the name comes from its Content-Disposition.
- **Parsed in a worker** (`lib/spreadsheet.worker.ts`) — an upload is
  untrusted input, so a hostile or broken file fails, or hits the 60-second
  stop, in a thread holding no token and no page. Caps: 25 MB, 50,000 rows a
  sheet, 256 columns, each said on screen when it bites.
- **`lib/spreadsheet.ts` never imports the library**, so the main bundle does
  not carry it; only `lib/spreadsheetRead.ts` does, and it reaches the browser
  inside the worker chunk alone. verify-foundation pins both.
- **The library is SheetJS CE 0.20.3 from the vendor's CDN**, pinned in
  `web/package.json` by URL and in the lockfile by integrity hash. The npm
  registry's `xlsx` (0.18.5) is years stale with known flaws reading crafted
  files — never `npm install xlsx` by name. The first `npm install` after
  pulling this fetches it from cdn.sheetjs.com, so the server must reach it
  then; after that it is in `node_modules`.

## Costing sheet notes

The costing is patterned on gasiontech G-CORE's costing (and its "Material
Cost Estimate" PDF) in G-CORE's own style.

- **The sheet is a page, never a dialog**: `/g-ops/costing/new` and
  `/g-ops/costing/:id/edit` (`CostingSheet.tsx`). **One save = one
  transaction**: `POST /costings` and `PUT /costings/:id/sheet` take the header,
  `lines[]` and `sections[]` (with `tasks[]`) and write them through
  `writeSheet()`; every reference is checked before `nextNumber`, so a refused
  sheet burns no number. Rows sent with their `id` are updated in place, rows
  left out are deleted — never delete-and-recreate. The old
  `?new=1&leadId=&customerId=` list links redirect to `/new`. The per-line,
  per-section and per-task routes are gone (2026-10-10): nothing called
  them, and a second way to write a sheet is a second set of checks to keep
  in step — scripts write through the sheet too.
- **One arithmetic: `shared/costingMath.ts`**, exact in BigInt: line amount =
  qty (3 dp) × cost (2 dp) rounded half away from zero; **contract value =
  cost ÷ (1 − margin)**, rounded once to the centavo, **net of VAT** (the SOV
  and billing are unchanged); VAT and grand total are shown, not stored.
  `web/src/lib/costingMath.ts` is a COPY for the page's live figures, pinned
  equal on 400 random sheets by verify-costing. `recalc()` is the only
  writer of `totalCost`/`contractValue`.
  **The margin replaced the markup on 2026-10-09** (the owner's call:
  "remove markup and replace with margin", "6th category contingency",
  "remove footer contingency and less discount"): `Costing.marginPct` is
  the gross margin on the PRICE, a fraction to six decimals (`Decimal(9,6)`;
  the API refuses ±95% and beyond — at 100% there is no price; a negative
  one is a loss-making bid, priced below cost and said as such). The
  summary is cost, `Margin (x% of the price)`, subtotal, VAT, grand total —
  no contingency % and no discount: **Contingency is the SIXTH system cost
  category** (`CON`, after Indirect Cost), a cost LINE like any other, and
  a discount is the quotation's business. The sheet's "set the grand
  total" solves for the margin (a share of the price cannot always land on
  the centavo, and the toast says where it landed); the note under the box
  says the markup on cost it amounts to. `present()` reads the summary off
  the STORED cost and contract value (`vatOn()` on the stored contract),
  never re-derived from the rate. The three legacy columns (`markupPct`,
  `contingencyPct`, `discountAmount`) stay on the table because the server's
  `prisma db push` would refuse to drop data: **`migrateCostingMargins()`
  in `shared/costingLegacy.ts`** (the seed, every deploy; idempotent) writes
  a costing's contingency % as a Contingency line at its amount, derives
  the margin from the stored contract value over that cost (the contract
  value never moves) and zeroes the three; a template saved with a markup
  reads as the margin it amounts to (`marginOfMarkup`). The board's
  "Average discount" is now the valued revision's own `discountPct`.
  **A fixed price** (2026-10-13, the owner's call: "the percentage is hard
  to hit the desired value"): `Costing.targetContractValue` (nullable,
  net of VAT). "Set the grand total" STORES it — typed with VAT by
  default (the contract value whose VAT lands nearest, `priceTo()`; the
  toast says when VAT's own rounding cannot land on the figure), or before
  VAT with the tick — and `costingFigures({ targetContractValue })` /
  `recalc()` then write `contractValue` = it exactly and `marginPct` = what
  it amounts to (six decimals; `figures.marginPct`, `fixedPrice`), so a
  line changed later keeps the price and moves the margin. The Margin box
  shows the derived margin greyed with **Release**, which prices from that
  margin again (the price may move by a few centavos — a margin at six
  decimals cannot always reproduce it). A save whose fixed price lands
  outside a ±95% margin of the cost is refused (`recalc(…, { strict })`
  in the save's transaction), as is a fixed price with no cost lines; a
  background recalculation never refuses. The paper's margin row reads
  "(x% of the price, fixed price)"; a duplicated costing keeps it.
- **A line has `name` (bold) and `description`**; a line typed as a name alone
  carries it as its description too, because every older reader prints
  `description`. **`isHeading` is a subheading**: amount 0, no code.
  **Codes are derived, never stored**: `lineCodes()` numbers cost lines 101,
  102… per bucket by the bucket's rank (Materials 1 … Indirect 5,
  Contingency 6).
- **A new sheet opens on the owner's scope of work** (2026-10-13,
  `SCOPE_OF_WORK_PRELOADED.xlsx`): `SCOPE_PRELOAD` in
  `shared/scopePreload.ts` — PLANNING & ENGINEERING, SITE PREPARATION,
  DELIVERY, UNLOADING & PLACEMENT, INSTALLATION & INTEGRATION (main work),
  TESTING & COMMISSIONING (`TESTING_COMMISSIONING`), HAND OVER & CLOSURE
  (`TURNOVER`), fifteen tasks under them, each one working day to start
  with — sent by `GET /costings/suggest/lists` as `scopePreload` and
  loaded by `/new` once; every phase and task stays removable. A template
  chosen on a new sheet REPLACES the preload while nobody has touched it
  (`sectionsSignature()`), and appends otherwise; "Start from the standard
  scope" brings it back to a sheet with no phases. A change to the list
  is a commit to that file.
- **The sheet shows each phase's value WITH VAT** (2026-10-16, the owner's
  call: "make the value VAT included to tally the Grand Total"): each phase
  is its stored value plus its VAT, the last taking VAT's rounding when the
  phases make up the contract, so they add up to the Grand Total; a figure
  typed is taken with VAT and stored before it. Stored, distributed and
  billed values stay net of VAT, as ever.
- **The plan is working days, not dates** (`planTasks()`): a task with a
  `startDay` keeps it; one without starts the day after the previous task ends.
  **A phase with no tasks but a typed duration takes its place in the same
  sequence** (2026-10-09): Day 11–15 after a ten-day phase, a bar on the
  Gantt chart like any other, and the plan lasts through it; a phase with
  neither is unplanned and moves nothing. On save a phase with tasks takes
  their span as `durationDays` and the costing the plan's total — the job
  schedule reads those. "Sequence tasks" only writes the computed starts
  down. `spread: true` on a save runs `spreadSections()` (the same rule as
  `/sections/distribute`) so the SOV equals the contract value.
- **A start date gives the plan its dates** (2026-10-13, the owner's call:
  "if there is Start Date there should be Finished Date … Mon–Sat"):
  `Costing.plannedStart` (DATE, nullable; "Start date" under Valid until on
  the sheet, never copied by Duplicate). With one, `present()` derives —
  never stores — `plannedFinish` (`workingDayDate(plannedStart, planDays)`)
  and each phase's and task's `startDate` / `endDate`; the sheet works the
  same out live (`workingDayKey`, `web/src/lib/day.ts`) and shows "Duration:
  85 working days (Mon–Sat) · Oct 14, 2026 – Jan 23, 2027" over the scope,
  the Finish date under the start and each phase's dates beside its days.
  The paper prints Start date and Finish date in its DETAILS block, the
  legend "Planned duration in working days (Mon–Sat) — N working days in
  all, <start> to <finish>." (`planLegend()`), and the Gantt appendix dates
  its columns ("Oct 14", the `gantt` section's `startDate`).
- **A line names its supplier and a note** (2026-10-14, the owner's call:
  "maximize this space" — the room under the unit cost):
  `CostingLine.supplierId` (SetNull), `supplierName` (a name not on file,
  kept as typed) and `lineNote`, all nullable. The sheet's cost cell has a
  Supplier box (free text, offering active suppliers through `GET
  /costings/suggest/suppliers`, names only, behind the costing's own right —
  an engineer need not read the supplier master) and a Note box. At save a
  typed name equal (case- and space-blind) to ONE active supplier is linked
  (`suppliersByName()` in `routes/costing.ts`); an unknown `supplierId` is a
  400; Duplicate keeps both. **The paper prints them under the unit cost** —
  the supplier in the subheading green, the note in the description grey,
  the figure regular: `costingLineRow({ supplier, note })` gives that cell
  `{ title, plain, accent, note }` (`PdfCell`'s optional fields; only the
  designed engine draws `accent`/`note`), and the line table's **`lineNotes`**
  switch (default on; "A line's supplier and note, under its unit cost" in
  Admin › PDF Templates) leaves them off. **They carry to a purchase
  requisition**: `lineSuggestions()` sends each costing line's `supplier`,
  and picking lines (typed or "Add from costing…") fills an EMPTY Preferred
  supplier with their suppliers, each once (`preferredFrom()` in
  `lib/prLines.ts`, pinned by verify-foundation) — never over one typed.
- **VAT is the company rate or 0%** (`checkVatRate`, as on the quotation),
  snapshotted at creation; a draft keeps its rate after Settings change.
- **Approval is the seeded `costing` workflow — TWO signatures since the
  routing sheet of 2026-10-13**: "Costing — technical manager, team leader"
  (Technical Manager, then the author's Team Leader); the route below with
  the CEO (CTG) third is RETIRED, and a costing pending on it finishes on
  it. A Technical Manager who is also the author's Team Leader signs both
  with one Approve (verify-costing). As built on 2026-10-09 ("creator
  engineer › reviewer technical manager › approval team leader › 2nd
  approval CTG"): "Costing — technical manager, team leader, CTG" — step 1 ROLE `technical_manager` (**Technical
  Manager**, a seeded role that reads every costing), step 2 a SUPERVISOR
  step named **Team Leader** (the author's "Reports to", falling back to
  `team_leader` on the author's team since 2026-10-12 — it was
  `sales_manager` — as the quotation's and the sales order's do), step 3
  "CEO (CTG)" ROLE `executive` — **CTG is the CEO's initials, Carter T.
  Gasiong**, so the step is the executive role like every other CEO step
  (a `ctg` role seeded for a few minutes is deleted by the seed where
  nobody holds it). The `project_engineer` role now raises and edits its
  own costings. "Costing — management approval" (one step, executive) is
  in the seed's RETIRED list; a costing pending on it finishes on it.
  The route has `preparerSigns` and `standIns` (2026-10-12): a Technical
  Manager's own costing is signed at step 1 when submitted, and its paper
  prints that and Prepared by under one timestamp.
  **Assign Technical Manager in Admin › Users** — until somebody holds it,
  costings stall at step 1 and `audit-workflows.ts` says so (it also knows
  engineers raise costings).
  FINAL takes every signature (verify-costing proves the technical
  manager's alone leaves it pending, and that the team leader cannot sign
  out of turn). With the route active the
  author cannot PATCH to FINAL; `POST /:id/submit` claims DRAFT →
  PENDING_APPROVAL with a conditional update, submits in the AUTHOR's name, and
  reverts to DRAFT if the engine refuses. `settleCosting()` moves APPROVED →
  FINAL, REJECTED → DRAFT. A PENDING costing refuses edits, deletion and
  `POST /jobs`. To run without costing approval, DEACTIVATE the workflow — a
  deleted seeded workflow is recreated by the next seed; the page then offers
  "Mark final" again. Reopen (FINAL → DRAFT) stays the author's, and needs a
  fresh approval.
- **The Costing page has three tiles** (2026-10-06): Being costed (DRAFT),
  Awaiting approval, Final this month. `GET /costings/summary` counts them
  through `costingListWhere()`, the list's own query, under the page's
  Mine/All scope, so a tile equals the total of the list it opens
  (`?status=`, `?finalised=this-month`) — verify-costing asserts it. "Final
  this month" reads `Costing.finalAt`, set when the costing becomes FINAL
  (approval, "Mark final", a job built on a draft) and cleared on reopen;
  the seed dates older final costings from `updatedAt`, once. The G-OPS
  funnel no longer has a "Being costed" stage.
- **The PDF is "Project Costing"** (2026-10-13, the owner's call; it was "Material Cost Estimate", and its file name's kind follows: "Project Costing <number> - …"), a designed document since the same day (see "Quotation PDF template": the layout is Admin › PDF Templates › Costing, the chart joined behind it): details, one table with
  bucket headings by name alone ("Materials", never "1 Materials" — the owner's call, 2026-10-14; the line codes 101, 102 … stay), name-over-description cells, subtotals, the summary
  as `totals`, Terms & Conditions — **never the internal notes** — the
  sign-offs, then the Scope of Work as the engine's **`gantt` section** on
  landscape pages of its own. **A trailing landscape `gantt` section is an
  APPENDIX** (2026-10-09, the owner's call: "Gantt chart on PDF have 2nd
  page"): `renderDocument` draws the sign-offs BEFORE it (`isAppendix` in
  `shared/pdf.ts`), so the chart is the last page and no near-empty portrait
  page follows it; the Scope of Work is always the chart — a phase without
  tasks is a bar over its own planned days (`PdfGanttGroup.start`/`days`,
  which `safeSpec` must carry through) — never a table. The sign-offs come
  from `approvalSlots('costing', …)`: Prepared by, then one line per step
  of the route with the step's name as the capacity it signs in (TECHNICAL
  MANAGER, TEAM LEADER, CEO (CTG)), who signed and when, "Pending" until they do;
  a draft prints the route submitting would take, and a costing with no
  route at all one open APPROVED BY.
- **Predictions never widen visibility**: `GET /costings/suggest?q=` offers past
  lines (newest price, use count) only from costings the caller may read, plus
  the item master; `/suggest/lists` feeds the datalists (units, System / Unit,
  phase and task names, your own last terms, the company VAT rate). Both sit
  above `/:id`.
- **A template is `CostingTemplate.body` JSON**, categories by CODE, with
  nothing pointing at it and no link back from a costing made from it. Saved
  from a costing (`costingId`) or the unsaved sheet (`sheet`); `withPrices:
  false` zeroes every unit cost. Author or `edit_all` renames/deletes; anyone
  who reads costings uses it. No new permission keys — `gops.costing.*` covers it.


## The recycle bin (2026-12-02)

The owner's call: "make the system admin can restore what every user
accidentally deleted" (after quotation 1242611024 had to be fished out of a
backup). Shipped untested on the owner's say-so: watch the seed's "✓ Recycle
bin" line and delete and restore a throwaway record once.

- **It lives in the DATABASE, so no delete can forget it**:
  `installRecycleBin()` (`shared/recycleBin.ts`, the seed, every deploy, after
  db push) puts an AFTER DELETE trigger on every table but `NOT_KEPT`
  (DeletedRow, AuditLog, Notification, AccountToken, FaceEnrollment) that
  copies the row whole (`to_jsonb(OLD)`) into `DeletedRow`, cascades included,
  and an AFTER UPDATE trigger on every ON DELETE SET NULL column that keeps the
  link it lost (`kind` link). One delete = one database transaction (`txid`).
  Both trigger functions catch their own errors (a WARNING): the bin never
  blocks a delete. Kept `RETENTION_DAYS` (90), purged by the seed and on
  reading the bin.
- **Files**: `deleteAttachment()` moves the bytes to `<UPLOAD_DIR>/.trash`
  (`trashFile()`) instead of unlinking — except face samples and clock
  captures (`NEVER_TRASHED`). Removing a file from a record now writes a
  DELETED audit row on that record (`after.attachmentId`).
- **What a person deleted** is told from a save's own churn (lines replaced
  whole) by the DELETED audit row naming one of the transaction's rows; the
  bin lists those and every removed file (`listBin()`), "Show: every
  deletion" the rest. A record's files, removed after its delete commits, are
  joined to it within ten minutes.
- **Restore** (`restoreGroup()`): the System Administrator alone (`POST
  /recycle-bin/:txid/restore`, `requireSuperAdmin`) — one transaction, parents
  before children (the live foreign keys), a row whose id is on file again
  left alone, links reconnected where still empty, files moved back; a
  number taken since is a 409, a parent deleted since a 400. Side effects of
  the delete outside rows (a lead stepped back) are not undone. One audit row
  on the record that came back.
- **Screen**: Admin › Records › **Recycle Bin** (`admin.recycle_bin`, READ;
  `/admin/recycle-bin[/:txid]`, `routes/recycleBin.ts`,
  `pages/admin/RecycleBin.tsx`), its paper `GET /recycle-bin/pdf`.
- Deletions before 2026-12-02 are not in it: `scripts/restore-deleted-quotation.ts`
  and deploy/README.md's "Restoring one deleted quotation" bring one back
  from a nightly dump.

## Local or importation is the order's own choice (2026-12-02)

The owner's report: unticking Apply VAT on a purchase order sent it to the
Purchasing Manager (Importation) — a local supplier that sells without VAT
went to Carter. `PurchaseOrder.importation` (nullable) is now the choice:
the order page's **Purchase** select (Local purchase / Importation; choosing
Importation unticks VAT, choosing Local leaves VAT alone), `importation` on
`POST`, the PATCH and `PUT /:id/sheet`. `isImportationOrder()`
(`shared/importation.ts`) is the one reading — the flag, else (an order saved
before) no VAT — for the submit, the draft paper's slots, `GET /:id`, the
route preview. **Not the Incoming** (2026-12-18, the owner's call: "on
incoming of importation, don't include CEO or Carter to approve it"): every
Incoming Report — an importation order's too — goes Back Support › the LOCAL
Purchasing Manager; warehouse.ts hands the engine no `importation` flag (the
order read still sends it, for the page), and the seed, every deploy, moves
a receiving request still pending with the flag to the local manager.
verify-chain reads the source for it.

## Applying a warehouse count (2026-12-01)

The owner's call, on the warehouse supervisor's count of the items Odoo moved
after G-CORE's opening balance ("Odoo moves after opening balance - for
counting.xlsx"): set G-CORE's stock to what is on the shelf. Inventory › ⋯ ›
**Apply a stock count…** — the import `stock_count`
(`routes/imports/stockCount.ts`), reading the sheet as it is: G-CORE code,
G-CORE stock now and ACTUAL COUNT (Odoo in / out and Remarks if there).

- Each counted item's company stock at the main warehouse becomes the count
  (plus what is on loan) by ONE `ADJUSTMENT` movement, `sourceType`
  `stock_count`, at the shelf's average cost — the average never moves — with
  an `item` UPDATED audit row. Stock Movements lists it as "Stock count
  <date>".
- A blank count is left alone; an item already at its count is skipped, so a
  re-run changes nothing; an item whose stock moved since the sheet was made,
  or that a project, sales order or quotation holds on the same shelf, is an
  ERROR — and, as every import, one error writes nothing.
- The dry run says how many go up and down and what they are worth, and lists
  the counts matching neither G-CORE nor what Odoo's moves expected.
- **Who**: `gchain.inventory.edit_all` AND `mayManageItems()` (the Warehouse
  Officer, whoever they report to, the CEO, a super admin) — `Registered.allow`
  in routes/imports.ts, the import framework's door for a rule beyond the
  permission. verify-chain pins it.

## Adjusting stock from the stock card (2026-12-05)

The owner's call: "add a manual stock adjustment button on the stock card" —
the single-item twin of "Apply a stock count". **Adjust stock** on the
company's stock card (not a project's or a sales order's) opens a panel in
the page (`AdjustStockPanel` in `pages/chain/Warehouse.tsx`): the warehouse,
the on-hand figure, the quantity on the shelf, a unit cost when it goes up,
and the reason. `POST /inventory/:itemId/adjust { warehouseId, quantity,
expected, unitCost?, reason }` (routes/warehouse.ts) — Inventory › Edit All
AND `mayManageItems()`, the card's `canAdjust`:

- ONE `ADJUSTMENT` movement, `sourceType` `stock_adjustment`, the reason on
  its note, an `item` UPDATED audit row in the same transaction.
- Up: at the unit cost given, else the shelf's average, else the item's
  standard or last cost; the moving average worked out as a receipt's. Down:
  at the average, which never moves; never below what is on loan.
- `expected` is the on-hand the card showed: the balance is claimed on it,
  so a line that moved since is a 400 ("reload the card").
- Only the company's line: a project's, sales order's or quotation's own
  stock on the shelf leaves by its own slips.
- Stock Movements' Document filter names "Stock count" and "Stock
  adjustment"; the stock card's From / To says so.
- verify-chain pins it (510 passed).

## The project cost drilldown (2026-12-07)

The owner's call, after Builk's "Project Cost Drilldown Report": "so it can
easily check what is the total budget available and what cost allocated or
request link to it", in Budget Monitoring; his answers: pending purchase
requests count under Requested, the product group heads the items, the Budget
Monitoring View All right, and the declared value with the supplier's price.

- **Requested now counts a purchase request waiting for approval** (a
  DIRECT_TO_JOB request on the project, PENDING_APPROVAL, its lines'
  `estimatedAmount` by budget line). `waitingDocuments(jobId, own)` in
  `shared/projectBudget.ts` is the ONE reading of what waits, document by
  document and line (`own.purchaseRequestId` beside the others);
  `requestedByLine()` sums it. Shown, never subtracted, as before.
- **`projectCostDrilldown(jobId, { costCategoryId, from, to })`**
  (`shared/costDrilldown.ts`): budget line → product group → item, every item
  naming its document. The ledger rows (COMMITTED, INCURRED, CONSUMED)
  grouped by line and source document net out (a release is a negative row on
  the same document), and each document's net is spread over its own lines
  (`spreadCents()`, exact; a purchase request's by what is still to receive,
  a standalone order's by what is still to come) as **Allocated**, beside the
  line in full as **Amount**; `waitingDocuments()` gives the REQUESTED rows.
  A line's items therefore add up to Budget Monitoring's Committed, Incurred,
  Consumed and Requested for that line. Costs are the declared value; a
  receipt or order line notes the supplier's own price where it differs.
  Overtime prints its amount, never the rate. A date range narrows the
  ledger rows by when they happened and a waiting document by when it was
  raised; budget and available stay whole. Nothing is stored.
- **Routes** (`gops.budget_monitoring.view_all`): `GET /jobs/:id/drilldown`,
  `/drilldown/csv`, `/drilldown/pdf` ("Project Cost Drilldown", landscape, a
  table per line with its product-group subheadings and a totals box), both
  exports audited on the job.
- **The card** "Cost drilldown" (`pages/delivery/CostDrilldown.tsx`) sits on
  the project's Budget tab between Budget monitoring and the Cost ledger:
  budget line (the same `?line=` as the ledger), stage and date filters, each
  line folding open under a head of Budget · Committed · Incurred · Requested
  · Remaining, items under their product group, a foot of items, documents,
  allocated, budget and remaining; CSV and Print. A line name in Budget
  monitoring opens the drilldown on it.
- verify-delivery pins it (240).

## The Office Budget's "Charged to" card prints, and lists split documents (2026-12-11)

The owner's call ("add print button for charge"). **Print** on the card opens
`GET /office-budgets/:id/documents/pdf` (`?lineId=` for one line; the page's
view right, audited EXPORTED): the documents charged, then the line's (or the
budget's) own Budget, Waiting, Cash out, Actual and Remaining. The document
amounts are NOT added up — a budget request and its liquidation are both
listed; the figures under the table count each peso once.
**A claim or budget request charged LINE BY LINE is on the list now**
(`splitDocuments()` in `shared/officeBudget.ts`): its header names no office
line, so `officeDocuments()` left it out though `officeFigures()` counted it;
it is listed once per office line at that line's share ("— this line's share").

## A recorded payment is corrected, not reversed (2026-12-11)

Princess's ask: "edit payment details in case they need a change". The
payment page's **Modify** (`canModify` on `GET /payments/:id`) opens "Modify
payment …", saved through `PATCH /payments/:id` (`mayModifyPayment()` in
routes/finance.ts: money in by `gfin.ar.edit_all`, money out by
`gfin.ap.edit_all`; never a commission payout or its CA deduction).

- **Details on any payment**: date (never a day to come, never after a
  recorded 2307), method (never into or out of a salary deduction), cheque
  no. / reference, bank, cleared date (a cheque may go back to uncleared;
  anything else is cash on the day), notes, and a collection's OR no. (a 409
  when another payment carries it).
- **Money on a customer's collection only**: what it applied to each
  invoice and the EWT withheld there (null = as billed; fixed while a 2307 is
  recorded). The payment's amount is re-summed, each invoice re-derived by
  `refreshSettlement` in the same transaction, and one collected past what it
  owes is refused with nothing written. Money out and SCORO history keep
  their amounts — reverse and record again.
- One UPDATED audit row with before / after and the reason typed.
  verify-finance pins it (523).

## Commission rates, and the service and project teams (2026-12-23)

The owner's rate list: "Sales Personnel 5.5%, Sales Manager 2%, Admin 2.5% of
Margin less EWT; SERVICE AND PROJECT TEAM commission in 70% Cost Job Order —
Project Engineer 2%, P Lead 1%, P Support 2%, Service Engineer 3%, S Lead 1%,
S Support 1%"; his answer: each % is taken of 70% of the job order's cost.
The rates live ONCE in `shared/commission.ts` (`SALES_ROLE_RATES`,
`JOB_ROLE_RATES`, `JOB_COMMISSION_POOL`; web copy `lib/commission.ts`, pinned
equal by verify-finance).

- **Sales**: each beneficiary may be given a role on the form; with a role on
  every line the rate is the roles' sum and each share their part of it (all
  three: 10%, split 55 / 20 / 25). People in one role SHARE its rate (two
  sales personnel 2.75% each), the job order's rule. A figure typed by hand is allowed and said
  ("Changed by hand"). `CommissionShare.role` keeps it. "+ x% left" gives a
  line what is unassigned, to four decimals. The API does not enforce the
  sales rates; `salesRateNote()` says each one that is not the list's (or has
  no role) — in the approvers' subject ("CUSTOM RATES: …"), on the form, the
  record and the paper, as a job order's custom rates are.
- **A job order's commission is the same `CommissionRequest`** (`basis`
  JOB_ORDER, `jobOrderId`, `jobOrderCost`; `salesOrderId` null; `margin`
  holds the pool): the same route, payout, CA deduction, register and paper.
  `jobCommissionFigures()`: a rate belongs to the ROLE, so people in one role
  SHARE it, odd centavos to the first named (each team's list adds up to 5%);
  an empty role is not paid. **A person's rate may be CUSTOMIZED** (the
  owner's call: "sometimes they want it customized"):
  `CommissionShare.customRatePct`, a rate of the pool typed over the role's;
  the others in that role share what it leaves, "Use list rate" puts it back,
  the rates may not pass 100% in all, and the approvers' subject, the record
  and the paper say who and against which list rate. With none sent the list
  decides. One person may hold two roles, a line each.
- **When and on what** (`jobOrderSource()` in routes/commissions.ts): a job
  order DONE — COMPLETED, or a project work order whose project is COMPLETED or
  TURNED_OVER — at its Amount before VAT, else its issued invoice's gross. One
  standing request per job order, under a lock. The customer's payment is not
  waited for. A cost that moved since the save refuses the submit.
- **Who raises it** (`mayRaiseJobCommission`): the create right AND whoever
  raised the order, their "Reports to", its Technical Manager, a Team Leader /
  Technical Manager / Aftermarket Manager on its team, or Edit All. Somebody
  paid in a role the job order does not name them in is said in the subject.
- **A Service JO names its service lead and support** (`serviceLeadId`,
  `supportIds`) on the columns the project work order already had
  (`projectLeadId`, `JobOrderSupport`); they see the order as the engineer does.
- A job order with a commission not cancelled is neither pulled back nor
  cancelled (`shared/jobOrderCommission.ts`).
- The form is `JobCommissionEditor.tsx` ("Commission on: A job order",
  `/g-fin/commissions/new?basis=job` or `?jobOrder=`); the Commissions card
  sits on a finished job order's page; the register filters `?basis=`.
- verify-finance pins it (536), verify-aftermarket the crew (308).

## Payroll (2026-12-03 to 2026-12-24)

G-HR › Payroll (`ghr.payroll_runs`, `ghr.payroll_settings`; the HR Officer and
HR Manager alone), replacing HR's Excel. `docs/notes/P-payroll-2026-12-03.md`
is the specification, push by push. The rules easy to break:

- `shared/payroll.ts` is the one computation; a run is one cutoff, its figures
  SNAPSHOTTED at Generate; HR's overrides and hand-added lines survive a
  regenerate. Overtime is paid from approved filings only.
- **Pay figures never reach an audit row, a bell or the approval request** —
  names, counts and reasons only.
- Route `payroll_run`: the HR Manager alone, no stand-ins. DRAFT →
  PENDING_APPROVAL → APPROVED → RELEASED (final), or CANCELLED. Release opens
  each payslip to its employee and records the cash advance deductions as
  SALARY_DEDUCTION repayments in one transaction.
- `openAdvances()` (`shared/openAdvances.ts`) is the one reading of what is
  left to deduct of an advance, for commissions and payslips alike.
- The employee reads their own released payslips (`/payroll/mine`, My Records
  › Payslips) with no right; the employer's share and HR's reasons are never
  sent there.

## A reimbursement charged to a sales order (2026-12-24)

Help ticket GT-HT-2026-0070 (Camille: supply orders have no project to
charge), the owner's call on the proposal: per receipt, beside projects and
office lines.

- `ExpenseClaim.salesOrderId` / `ExpenseClaimLine.salesOrderId` (Restrict),
  `LineCharge.salesOrderId` (optional — a budget request's items never carry
  it; their own source does). One place each: an order beside a project or an
  office line is a 400. `collapse()` keeps the claim whole or splits it as
  ever. NEVER set on a liquidation — its budget request already counts on the
  order.
- **Which orders**: `chargeableOrders(me)` in `shared/budgetRequestSources.ts`
  (the budget request picker's own list) — ISSUED, one the filer may read; one
  whose cost a project holds is left off `GET /expense-claims/chargeable`'s
  `salesOrders`. `checkOrderCharges()` refuses at save AND at submit (not
  issued, not theirs, or "charge the receipt to GT-PRJ-… instead").
- **It counts in `salesOrderSpend()`** through `orderClaims()`: pending is
  requested, approved is incurred. No job ledger row. The card is
  `chargeAgainstOrder()` / `claimOrder()` in `shared/chargeCards.ts` (the
  order's quoted cost, one whole-cost row; over is said, never refused); the
  order page's Purchasing card lists the claims for a cost viewer.
- **A project built later takes them over** (`adoptOrderClaims()`, inside
  `adoptBudgetRequests()`): claim and receipts take the project and the
  Indirect Cost line, an approved amount is INCURRED there, one audit row each.
- The route is the reimbursement's; "Project budget agreed" is passed over when
  no project is charged. Commissions are untouched: they read the order's
  declared cost.
- A sales order named by a claim is not deleted or purged. verify-delivery pins
  it (245).

## EWT rates on a supplier bill (2026-12-25)

Help tickets GT-HT-2026-0064 (5%, 10%) and 0069 (0.5%). The bill form's
"Withhold from this supplier" offers None, `COMMON_EWT_RATES` (0.5, 1, 2, 5,
10%) and the two Finance Settings rates (said as goods / services), and
**Other…**, a typed rate of 35% at most (`Payables.tsx`); a draft's own odd rate
opens under Other. **A rate is written with `rateD()`, never `D()`**
(`shared/finance.ts`): `D` rounds to the centavo and stored 0.5% as 1% and an
exchange rate of 58.3475 as 58.35 (the pesos were always right). verify-finance
pins both.

## A pull-out slip's budget lines (2026-12-25)

Help ticket GT-HT-2026-0063 (Ayessa: "no option to deduct these from the
project budget"): company stock on a slip WAS charged to its project, by each
item's own budget line, and nothing said so or let anyone choose.

- `PulloutItem.costCategoryId` (nullable, SetNull) is the row's project budget
  line. `categoryOf()` in `checkSheet` is the one rule: a purchase request
  line's own ALWAYS (its commitment is held there), else the one picked, else the
  item's; none is a 400 naming the item. A project's own stock and a sales
  order's own goods carry none — they were charged on arrival. Null on an older
  slip reads the request line's, else the item's.
- `slipBudget(slip)` (routes/pullouts.ts) is the page's `budget`: before it goes
  out, per line, Budget Monitoring's available, what the answered request holds
  there, this slip and what is left; once out, what the ledger carries. Over is
  said, never refused. The approvers' subject names each line
  (`budgetWords()`); the paper prints "Budget line: …" under each item and still
  no cost. The cost drilldown lists an item under its own line.
- A slip waiting for approval is NOT in Budget Monitoring's Requested.
- verify-chain pins it (515).

## What a supplier bill is charged to (2026-12-25)

Help tickets GT-HT-2026-0060 and 0061 (Dina: "please indicate which project
allocated"); on live, 20 bills worth ₱3.31M named nothing. The owner's call:
WARN only, never refuse.

- `billCharge()` (`shared/billCharge.ts`, over `BILL_CHARGE_SELECT`) is the one
  reading, never stored: the bill's own project or office line, else what its
  order was bought for (project, several projects on a batch order, sales order,
  quotation, office lines, warehouse stock), else NONE, "Not allocated". Every
  bill leaves the API with `chargedTo { kind, label, places[] }`; the `order` on
  it stays id, number and kind.
- Said on the list (a column), the bill's page, both papers and the approvers'
  subject ("charged to …" / "NOT ALLOCATED to a project, order or office
  budget"). A project with no budget line, on no order, says it charges nothing.
- `?allocation=none` (`NOT_ALLOCATED_WHERE`, never a cancelled bill) is the "Not
  allocated" filter and the red card, shown while any exist. The form warns, and
  Submit asks once ("Submit anyway").
- verify-finance pins it (543).

## A picker whose list is only the newest 50 (2026-12-25)

Help ticket GT-HT-2026-0071 (sales order 4839 "does not appear"): the budget
and travel request's record picker was a search box over a select, and typing in
the select searched only the newest 50 it had been sent. SCORO's orders keep
their own dates, so most stand outside the 50.

- `SearchSelect` takes `remote={{ onSearch, status, limit }}`: what is typed goes
  to the caller, which fetches the matches as the children. It says "The newest
  50 — type to find any other" over a full list, "Searching…", and "could not be
  read" on a failure; Enter takes the first match; the chosen record stays shown
  once the list is back to the newest.
- A picker fed by a capped endpoint uses `remote`, never a second search box.

## Company stock for a project with no purchase request (2026-12-26)

Help ticket GT-HT-2026-0076 (Ivan: GT-PRJ-2026-0044 "not shown" on the pull-out
form): "Company stock for a project" listed approved purchase REQUESTS alone;
the way for a project with none was hidden under "Something else".

- That choice lists the running projects first (`GET
  /pullout-slips/sources?kind=PROJECT`, never a cancelled, completed or turned
  over one), then the approved requests. A project with an approved request says
  so: against the request, what it holds of the budget is freed too.
- A project picked opens the ordinary OTHER slip (`?kind=other&chargeTo=<jobId>`)
  with the project, "Project / site use" and the reason filled in. Approval,
  charging and the save's checks are the OTHER slip's, unchanged. `GET
  /pullout-slips/source?kind=OTHER&jobId=` names the project, so somebody with no
  project right sees it on the form and on Modify.
- The search reads every WORD typed, in the number or the name, so a pasted
  "GT-PRJ-… — name" finds its project.
- verify-chain pins it (516).

## Carter may decide whatever waits on Ayessa (2026-12-26)

The owner's call on GT-PS-2026-0073, Dina-for-Jeric's twin: Ayessa Jane Yaya
(Cost Controller) is on `approvals.alwaysStandIn`, so her "Reports to" decides
any step she could, on every route, recorded "standing in for". One list,
`ALWAYS_STAND_IN_PEOPLE` in `shared/alwaysStandIn.ts`, each person added once by
the seed under their own mark. **The one exception to rule 3** (the owner's
call the same day): `approvals.standInOwn` = [{ managerId, approverId,
documentTypes }], read by `deciderFor()` alone, lets Carter decide AYESSA'S
step on PULL-OUT SLIPS he raised himself — no other step, document or person,
and never a document that pays him. Do not widen it without the owner's word.
verify-foundation pins it.

## The approval routes of 2026-12-26

From the owners' CRD thread (Carter and Dina Gasiong). Where this section and an
older one disagree, this one holds. Seeded in `workflowSeeds.ts`; the standing
routes before are RETIRED and a document pending on one finishes on it.
`applyRoutes20261226()` (`shared/routes20261226.ts`, the seed, once,
`seed.routes20261226`) switches off any OTHER active standard route of the three
money types and turns on one signature per person on every active supplier bill
route.

- **Budget request**: Team Leader › Cost Controller (Dina's "Project
  Controller") › Finance Checker › Finance Manager, any amount. No "Project
  budget agreed", no Back Support.
- **Reimbursement**: ₱100,000 and below — Finance Checker (the receipts) ›
  Finance Manager; above it — Team Leader › Project budget agreed › Cost
  Controller › Finance Checker › Finance Manager › CEO / President. The
  liquidation keeps its own route.
- **Cash advance**: Team Leader (or manager) › HR Manager › Finance Manager, and
  the CEO / President from ₱50,000. `hr_manager` joined `CEO_PASSES_ROLES`: the
  CEO's own goes to the Finance Manager alone.
- **Supplier bill**: `preparerSigns` on the ₱50,000-and-above and the office
  budget routes — one Approve signs every step that person holds — while
  `supplier_bill` is in `SELF_SIGN_NEVER`: whoever enters a bill signs none of
  it, a step they hold goes to their "Reports to".
- **A commission's Team Leader step goes to the CEO when the Team Leader is
  PAID by it** (the payee rule of 2026-12-01; GT-RFC-2026-0042). Not a fault.
- **A stock adjustment is approved BEFORE the stock moves** (Dina's call).
  `POST /inventory/:itemId/adjust` makes a `StockAdjustment` (numbering
  `stock_adjustment`, GT-ADJ-2026-0001; `shared/stockAdjustments.ts`,
  `routes/stockAdjustments.ts`) sent to "Stock adjustment — finance manager"
  (`preparerSigns`: the Finance Manager's own posts at once; the route switched
  off, everyone's does). PENDING_APPROVAL → APPROVED | REJECTED | CANCELLED, no
  draft: a returned one is counted again. **What is approved is the DIFFERENCE
  found**, applied to whatever is on hand at approval; one the shelf can no
  longer honour is closed REJECTED with `closeNote` and its requester told. One
  open per item and warehouse. Its page is
  `/g-chain/inventory/adjustments/:id` (no Guard — the API decides); the stock
  card lists the item's last five. The stock COUNT import still applies at once.
- verify-finance (547), verify-delivery (244) and verify-chain (520) pin it.

## Cash advances kept private, and statements signed (2026-12-26)

Carter Gasiong's asks on the CRD thread; the choices are the owner's answers.

- **The approver reads the person's other advances**: `advanceHistory()`
  (`shared/advanceHistory.ts`), sent as `history` on `GET /cash-advances/:id` —
  each one released, every payment with its day, the balance, and what is still
  owed on them all. A card under the Approval panel and a table on the paper.
  Read off the payments, never stored; drafts, rejected and cancelled ones are
  left out.
- **Everybody's advances are read by four roles only**: CEO / President, Finance
  Manager, HR Manager, Account Payable Officer. `applyAdvancePrivacy()`
  (`shared/advancePrivacy.ts`, the seed, once, `seed.advancePrivacy20261226`)
  took View All and Manage All (and the Team level under them) off every other
  role that held them and gave the HR Manager View All; a role holding only Own +
  Team keeps it. `GET /cash-advances/for-job/:jobId` is narrowed the same way.
  An approver always opens the one waiting on them.
- **A STATEMENT OF ACCOUNT is signed**: `StatementOfAccount` (numbering
  `statement`, GT-SOA-2026-0001; `routes/statements.ts`,
  `pages/finance/Statements.tsx`, `/g-fin/ar/statements`, reached from Accounts
  Receivable's ⋯, Customer 360 and an invoice) — a customer, a day, the
  salesperson. Route: the salesperson it names (a PROJECT_MANAGER step read off
  `projectManagerId`) › Princess Martinez › Finance Manager (`preparerSigns`,
  `standIns`). DRAFT → PENDING_APPROVAL → APPROVED. **The figures are frozen in
  `data` when it is sent**, so what was signed is what prints. No new rights: made
  with A/R's Create, read with its View All, by its salesperson, whoever made it
  and whoever decides or decided it (the page has no Guard).
- `statementData()` / `statementSections()` (`shared/statements.ts`) are the one
  computation; the unsigned quick print (`GET /invoices/statement/:customerId/pdf`)
  reads the same.
- verify-finance pins it (550).
