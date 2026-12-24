# Graph Report - api  (2026-12-18)

## Corpus Check
- 289 files · ~1,127,605 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 2 file(s) not represented in the graph (top: .example 1, .prisma 1)

## Summary
- 5184 nodes · 18911 edges · 145 communities (140 shown, 5 thin omitted)
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 236 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `07a61f4f`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- salesReports.ts
- masters.ts
- forecast.ts
- shared/insights.ts
- index.ts
- PdfSection
- routes/hr.ts
- can
- planApprovals.ts
- routes/academy.ts
- routes/aftermarket.ts
- jobs.ts
- scoroInvoices.ts
- verify-foundation.ts
- pdf.ts
- verify-plantilla.ts
- routes/finance.ts
- salesOrders.ts
- warehouse.ts
- routes/evaluations.ts
- routes/budgetRequests.ts
- routes/hiring.ts
- verify-accounts.ts
- handler
- routes/partners.ts
- routes/peopleFlow.ts
- procurement.ts
- statusLabel
- odoo.ts
- badRequest
- clearances.ts
- exhibitionVisitors.ts
- verify-sales.ts
- idsFilter
- pdfTemplates.ts
- pipeline.ts
- dayKey
- approvals.ts
- jobOrders.ts
- progress.ts
- pdfDesign.ts
- audit
- shared/hr.ts
- invoiceRequests.ts
- nextNumber
- badRequest
- mail.ts
- verify-hr.ts
- routes/meetings.ts
- pullouts.ts
- verify-finance.ts
- attendanceCorrections.ts
- Renderer
- jobs.ts
- routes/assets.ts
- costing.ts
- env.ts
- imports.ts
- finAccess.ts
- officeBudget.ts
- dayKey
- face.ts
- verify-calendar.ts
- audit.ts
- verify-delivery.ts
- roleSeeds.ts
- statusLabel
- verify-meetings.ts
- builkImport.ts
- shared/finance.ts
- costingMath.ts
- canvassMath.ts
- kit.ts
- routes/payroll.ts
- verify-chain.ts
- routes/marketing.ts
- paper.ts
- stockMovements.ts
- shared/chain.ts
- evaluationRuns.ts
- masters.ts
- prisma.ts
- dependencies
- verify-accounts.ts
- memos.ts
- devDependencies
- shared/holidays.ts
- main
- compilerOptions
- projectBudget.ts
- attachments.ts
- orgChart.ts
- package.json
- checkOfficeLines
- cadJobOrders.ts
- imports/odooMoves.ts
- quotation.ts
- seed-sample-quotation.ts
- courseCategories.ts
- pipelineStages.ts
- orderStock.ts
- scripts
- pdfAttachments.ts
- projectStock.ts
- ref_node_fs
- sankey.ts
- registry.ts
- shared/approvalHealth.ts
- myRecords.ts
- sales.ts
- costingSets.ts
- clearance.ts
- verify-academy.ts
- num
- itemSearch.ts
- stockCardHistory.ts
- typedItemSplit.ts
- celebrations.ts
- notify
- costDrilldown.ts
- stockCount.ts
- commissions.ts
- advances.ts
- num
- stockAvailability.ts
- activities.ts
- formatDate
- refreshBudgetRequest
- printTickets.ts
- reorder.ts
- itemManagers.ts
- audit-papers.ts
- sandbox.ts
- mayDeleteDocument
- D
- memory.ts
- copyAttachments
- declaredValue.ts
- scopePreload.ts
- canvassView
- compression
- multer
- pdfkit
- @types/multer@^1.4.12
- @types/pdfkit@^0.13.9

## God Nodes (most connected - your core abstractions)
1. `badRequest()` - 351 edges
2. `prisma` - 235 edges
3. `audit()` - 189 edges
4. `can()` - 178 edges
5. `notFound()` - 158 edges
6. `@prisma/client` - 154 edges
7. `nextNumber()` - 124 edges
8. `main()` - 120 edges
9. `main()` - 116 edges
10. `idsFilter()` - 110 edges

## Surprising Connections (you probably didn't know these)
- `main()` --calls--> `permissionsFor()`  [EXTRACTED]
  prisma/seed.ts → src/permissions/registry.ts
- `main()` --calls--> `seedAlwaysStandIn()`  [EXTRACTED]
  prisma/seed.ts → src/shared/alwaysStandIn.ts
- `main()` --calls--> `attachCostingOnce()`  [EXTRACTED]
  prisma/seed.ts → src/shared/attachCosting.ts
- `main()` --calls--> `importBuilkAjoya()`  [EXTRACTED]
  prisma/seed.ts → src/shared/builkAjoya.ts
- `main()` --calls--> `importBuilkAmherst()`  [EXTRACTED]
  prisma/seed.ts → src/shared/builkAmherst.ts

## Import Cycles
- 2-file cycle: `src/shared/gops.ts -> src/shared/insights.ts -> src/shared/gops.ts`
- 3-file cycle: `src/shared/gops.ts -> src/shared/reportKit.ts -> src/shared/insights.ts -> src/shared/gops.ts`
- 4-file cycle: `src/shared/chain.ts -> src/shared/finance.ts -> src/shared/inventory.ts -> src/shared/reorder.ts -> src/shared/chain.ts`

## Communities (145 total, 5 thin omitted)

### Community 0 - "salesReports.ts"
Cohesion: 0.09
Nodes (49): gopsRoutes, canSeeOrderCost(), filterWords(), flowsFor(), Line, MONTHS, namesLine(), Row (+41 more)

### Community 1 - "masters.ts"
Cohesion: 0.04
Nodes (69): requireAny(), conflict(), assertCodeFree(), presentAsset(), templateCanEdit(), asDate(), assertLoginEmailFree(), checkRoleIds() (+61 more)

### Community 2 - "forecast.ts"
Cohesion: 0.07
Nodes (57): listOf(), loadForecast(), namesOf(), addDays(), breakdownOf(), bucketKeyOf(), buildForecast(), cellOf() (+49 more)

### Community 3 - "shared/insights.ts"
Cohesion: 0.06
Nodes (64): check(), cleanup(), D(), day(), expectRejection(), main(), makeJob(), makeQuotation() (+56 more)

### Community 4 - "index.ts"
Cohesion: 0.03
Nodes (82): app, COMMIT, STARTED_AT, webDist, AUDIT_SORTS, auditClock, auditRoutes, auditWhen() (+74 more)

### Community 5 - "PdfSection"
Cohesion: 0.31
Nodes (9): current(), procurementSettingsRoutes, overBudgetIsBlocked(), PdfSection, DEFAULT_TERMS, ProcurementTerms, procurementTerms(), TERMS_KEY (+1 more)

### Community 6 - "routes/hr.ts"
Cohesion: 0.04
Nodes (71): allocateSchema, alreadyIn(), alreadyOut(), asDate(), ATTENDANCE_SORTS, capturedFrames(), capturedPhoto(), captureReader() (+63 more)

### Community 7 - "can"
Cohesion: 0.03
Nodes (69): Request, can(), canView(), menuFor(), MenuModule, MenuSubmodule, ResolvedUser, withImpliedLevels() (+61 more)

### Community 8 - "planApprovals.ts"
Cohesion: 0.07
Nodes (30): CLEARED_CUSTOMER, decisionLabel(), jobInclude, kickoffChart(), KickoffJob, kickoffRoutes, mayPrepare(), present() (+22 more)

### Community 9 - "routes/academy.ts"
Cohesion: 0.04
Nodes (64): academySettingsRoutes, activeCourse(), addAttendeesSchema, asDate(), assertCanEdit(), assertCourseReadable(), CALENDAR_VIEW, cancelSchema (+56 more)

### Community 10 - "routes/aftermarket.ts"
Cohesion: 0.03
Nodes (82): aftermarketRoutes, asDate(), assertNoReportOnReplannedVisits(), assetInclude, assetRoutes, AssetRow, assetSchema, ATTENDED (+74 more)

### Community 11 - "jobs.ts"
Cohesion: 0.08
Nodes (33): KIND_LABEL, loadCandidate(), assertOrderVisible(), printableSalesOrder(), asDate(), checkBelongs(), include, isoDay() (+25 more)

### Community 12 - "scoroInvoices.ts"
Cohesion: 0.08
Nodes (59): HttpError, Registered, OwnerChoice, ownerChoices(), ownerKey(), ownerQuestion(), PAYMENT_WORDS, QuoteRef (+51 more)

### Community 13 - "verify-foundation.ts"
Cohesion: 0.03
Nodes (15): contentStreams(), shown(), winAnsi(), pageOf(), pdfEdges(), textAt(), CLEARED_MARK, OVERRIDES_DROPPED_MARK (+7 more)

### Community 14 - "pdf.ts"
Cohesion: 0.07
Nodes (62): Align, autoWidths(), breakPoint(), caps(), CellLine, cellLines(), compactPeso(), Company (+54 more)

### Community 15 - "verify-plantilla.ts"
Cohesion: 0.07
Nodes (64): checkOwnPaper(), pendingCount(), printsRole(), readScreen(), roleWords(), signoffSlots(), signs(), slotsSaid() (+56 more)

### Community 16 - "routes/finance.ts"
Cohesion: 0.03
Nodes (82): ALL_PAYMENTS, AMENDABLE, amendSchema, asDate(), BILL_OWED, BILL_SORTS, BillBody, billInclude (+74 more)

### Community 17 - "salesOrders.ts"
Cohesion: 0.06
Nodes (47): quotationListSummary(), revisionsMargin(), toCents(), createSchema, directSchema, documentsOnOrder(), importedFromScoro(), lineFields (+39 more)

### Community 18 - "warehouse.ts"
Cohesion: 0.06
Nodes (53): activeGroupNames(), asDate(), BORROW_SORTS, BORROW_TYPES, borrowLineSchema, borrowSheetSchema, checkBorrowSheet(), checkIssueHeader() (+45 more)

### Community 19 - "routes/evaluations.ts"
Cohesion: 0.10
Nodes (41): asDate(), createSchema, employeeSelect, EVALUATION_SORTS, Full, fullInclude, fullName(), lineSchema (+33 more)

### Community 20 - "routes/budgetRequests.ts"
Cohesion: 0.04
Nodes (64): APPROVED_STATES, asDate(), assertCanOpen(), assertCanSee(), availableAfterFor(), BOOKABLE, bookSchema, BUDGET_LIST_PERMISSIONS (+56 more)

### Community 21 - "routes/hiring.ts"
Cohesion: 0.04
Nodes (54): CANDIDATE_SORTS, candidateInclude, CandidateRow, candidateSchema, checkContractDates(), checkMprRefs(), checkOpenMpr(), CONTRACT_EDIT_RIGHTS (+46 more)

### Community 22 - "verify-accounts.ts"
Cohesion: 0.13
Nodes (20): ADMIN_RESET_HOURS, consumeToken(), createLogin(), Delivery, escapeHtml(), hashToken(), INVITE_DAYS, issueToken() (+12 more)

### Community 23 - "handler"
Cohesion: 0.05
Nodes (51): zod, handler(), Appearance, APPEARANCE_KEY, appearanceRoutes, cleanMap(), cleanRules(), currentAppearance() (+43 more)

### Community 24 - "routes/partners.ts"
Cohesion: 0.07
Nodes (57): apiReachable(), check(), cleanup(), http(), httpCases(), HttpResult, main(), makeRole() (+49 more)

### Community 25 - "routes/peopleFlow.ts"
Cohesion: 0.07
Nodes (53): baseWhere(), flowRows(), fullName(), itemBody, matches(), pathResponse(), present(), readable() (+45 more)

### Community 26 - "procurement.ts"
Cohesion: 0.04
Nodes (40): asDate(), assertCanvassVisible(), AwardSupplier, CANVASS_SORTS, CheckedPrLine, checkPrTarget(), checkSalesOrderTarget(), FigureItem (+32 more)

### Community 27 - "statusLabel"
Cohesion: 0.26
Nodes (29): borrow(), canvass(), incoming(), inventory(), KINDS, outgoing(), overview(), pullout() (+21 more)

### Community 28 - "odoo.ts"
Cohesion: 0.07
Nodes (47): activeEmployees(), assetRef(), buildAsset(), buildInventory(), cents(), chunks(), COLUMNS, D() (+39 more)

### Community 29 - "badRequest"
Cohesion: 0.07
Nodes (63): currentUser(), badRequest(), forbidden(), notFound(), canEditRecord(), checkCharging(), onReportReopened(), forEdit() (+55 more)

### Community 30 - "clearances.ts"
Cohesion: 0.10
Nodes (23): AREAS, asDay(), assertCanView(), CLEARANCE_SORTS, clearanceRoutes, Header, headerInclude, isMine() (+15 more)

### Community 31 - "exhibitionVisitors.ts"
Cohesion: 0.08
Nodes (45): apiReachable(), check(), cleanup(), http(), main(), makeUser(), ALIASES, Brand (+37 more)

### Community 32 - "verify-sales.ts"
Cohesion: 0.07
Nodes (40): apiReachable(), approvedBy(), asApproved(), check(), cleanup(), d(), editorTokenIsSpare(), http() (+32 more)

### Community 33 - "idsFilter"
Cohesion: 0.08
Nodes (69): idsFilter(), passportRows(), sessionListWhere(), auditListWhere(), advanceListWhere(), assetListWhere(), contractListWhere(), visitListWhere() (+61 more)

### Community 34 - "pdfTemplates.ts"
Cohesion: 0.09
Nodes (43): DOCS, documentType(), pdfTemplateRoutes, previewSchema, TemplateDoc, PrintableSalesOrder, sign(), COSTING_COLUMN_LABELS (+35 more)

### Community 35 - "pipeline.ts"
Cohesion: 0.06
Nodes (52): allowedTargets(), assertOutcomeChange(), BOARD_COLUMNS, BoardColumn, BoardColumnOut, BoardKpis, BoardLead, BoardPerson (+44 more)

### Community 36 - "dayKey"
Cohesion: 0.08
Nodes (46): adminToken(), holidaysAside(), holidaysBack(), putHolidays(), pdfPieces(), squash(), check(), cleanup() (+38 more)

### Community 37 - "approvals.ts"
Cohesion: 0.06
Nodes (53): TYPICAL_REQUESTER, settleBudgetRequest(), filingRoute(), mayReleaseOrder(), ActInput, activeSupervisor(), agreedOn(), APPROVAL_SIGNOFF (+45 more)

### Community 38 - "jobOrders.ts"
Cohesion: 0.09
Nodes (34): agreedAmount(), asDate(), checkBelongs(), costingLabor(), crewOf(), IN_PROGRESS_WHERE, isoDay(), JOB_ORDER_SORTS (+26 more)

### Community 39 - "progress.ts"
Cohesion: 0.07
Nodes (37): asDate(), BILLING_COUNTED, BILLING_SORTS, billingListInclude, billingPreparer(), billingRoutes, billingTrail(), cents() (+29 more)

### Community 40 - "pdfDesign.ts"
Cohesion: 0.05
Nodes (44): parseBody(), checkedDesign(), columnLabel(), letterheadLines(), websiteForPrint(), ALIGNS, ANCHORS, base (+36 more)

### Community 41 - "audit"
Cohesion: 0.05
Nodes (71): main(), prisma, allPermissions(), splitBorrowedRights(), seedActivityTypes(), ADMIN_EMAIL, AdminEmailMove, moveAdminEmail() (+63 more)

### Community 42 - "shared/hr.ts"
Cohesion: 0.07
Nodes (48): start(), connectDb(), picturesFor(), attachmentPath(), saveAttachmentBytes(), logoFile(), logoImage(), memo (+40 more)

### Community 43 - "invoiceRequests.ts"
Cohesion: 0.07
Nodes (71): advanceListSummary(), presentAdvance(), financePartOf(), commissionListSummary(), moneyDocsOf(), orderSource(), ordersReadyToFile(), foreignOfBill() (+63 more)

### Community 44 - "nextNumber"
Cohesion: 0.11
Nodes (39): api(), apiReachable(), check(), cleanup(), expectRejection(), HOUSE, HttpResult, issueOf() (+31 more)

### Community 45 - "badRequest"
Cohesion: 0.20
Nodes (23): assertBudgetLeft(), auditOn(), budgetLineFor(), BUYABLE, cents(), costsToReallocate(), D(), handOverToProject() (+15 more)

### Community 46 - "mail.ts"
Cohesion: 0.17
Nodes (15): RFC-2047, addressOf(), base64Lines(), buildMessage(), displayNameOf(), encodeHeader(), mailbox(), MailMessage (+7 more)

### Community 47 - "verify-hr.ts"
Cohesion: 0.04
Nodes (108): sharp, Box, eyesShut(), frameOf(), shearFrames(), stillFrames(), turnFrames(), api() (+100 more)

### Community 48 - "routes/meetings.ts"
Cohesion: 0.07
Nodes (39): addInviteesSchema, agreeSchema, cancelSchema, clockFmt, dateTimeFmt, detailSelect, invitableUsers(), inviteeIds (+31 more)

### Community 49 - "pullouts.ts"
Cohesion: 0.08
Nodes (39): asDate(), cents(), checkSheet(), D(), isServiceGroup(), lastParts(), lineSchema, LIST_INCLUDE (+31 more)

### Community 50 - "verify-finance.ts"
Cohesion: 0.12
Nodes (35): hasLine(), labelsSaid(), settle(), signCosting(), approvedByCount(), cents(), check(), cleanup() (+27 more)

### Community 51 - "attendanceCorrections.ts"
Cohesion: 0.11
Nodes (27): deleteOrRefuse(), at(), attendanceCorrectionRoutes, attendanceCorrectionWork(), body, checkDay(), correctedTimes(), CORRECTION_LINK() (+19 more)

### Community 52 - "Renderer"
Cohesion: 0.17
Nodes (11): formatDateTime(), byPosition(), drawLaid(), fontName(), isAbove(), laid(), lineWidth(), measure() (+3 more)

### Community 53 - "jobs.ts"
Cohesion: 0.06
Nodes (46): RFC-6266, asDate(), CategoryPosition, costingForJob(), costingsForJob(), createJobRecord(), createJobSchema, CurvePoint (+38 more)

### Community 54 - "routes/assets.ts"
Cohesion: 0.09
Nodes (25): assetRoutes, checkType(), detailsOf(), include, LEAVING, loadSlip(), mayReadSlip(), nameOf() (+17 more)

### Community 55 - "costing.ts"
Cohesion: 0.07
Nodes (41): approvalConfigured(), asDay(), assignSchema, checkReferences(), checkVatRate(), COSTING_SORTS, costingAppendix(), costingRoutes (+33 more)

### Community 56 - "env.ts"
Cohesion: 0.18
Nodes (17): bcryptjs, between(), api(), apiReachable(), check(), cleanup(), D(), dateOnly() (+9 more)

### Community 57 - "imports.ts"
Cohesion: 0.08
Nodes (43): check(), cleanup(), main(), courseImport, customerListSummary(), customerSpec, customerWrite(), EmployeeImportRecord (+35 more)

### Community 58 - "finAccess.ts"
Cohesion: 0.20
Nodes (8): FIN_ACCESS_MARK, FIN_COMMON, FIN_MANAGER_ROLE, FIN_SALES, FIN_SALES_ROLES, MONEY_IN_ACCESS_MARK, MONEY_IN_KEYS, MONEY_IN_ROLES

### Community 59 - "officeBudget.ts"
Cohesion: 0.10
Nodes (34): PlaceCard, advanceOffice(), ASKED, billOffice(), cents(), chargeAgainstOffice(), claimOffice(), LINE_ORDER (+26 more)

### Community 60 - "dayKey"
Cohesion: 0.19
Nodes (15): billListSummary(), mondayOf(), weeksOf(), rowToClose(), renewalPipeline(), addDays(), dayKey(), daysBetween() (+7 more)

### Community 61 - "face.ts"
Cohesion: 0.11
Nodes (23): AVATAR_PX, centre(), describe(), detect(), eyeGeometry(), FaceCapture, FaceLandmarks, FacePurpose (+15 more)

### Community 62 - "verify-calendar.ts"
Cohesion: 0.09
Nodes (10): apiGet(), apiReachable(), apiSend(), check(), cleanup(), main(), makeRole(), makeUser() (+2 more)

### Community 63 - "audit.ts"
Cohesion: 0.07
Nodes (22): ALWAYS_STAND_IN_KEY, ALWAYS_STAND_IN_MARK, alwaysStandInFor(), seedAlwaysStandIn(), AuditAction, AuditInput, ipOf(), REDACTED (+14 more)

### Community 64 - "verify-delivery.ts"
Cohesion: 0.12
Nodes (28): pdf-lib@^1.17.1, pdf-lib, signedCount(), apiReachable(), check(), cleanup(), d(), http() (+20 more)

### Community 65 - "roleSeeds.ts"
Cohesion: 0.25
Nodes (6): ACCESS_SPLIT, FIRST_RUN, PROJECT_MANAGER_GRANTS, PROJECT_MANAGER_ONLY, ROLE_SEEDS, RoleSeed

### Community 66 - "statusLabel"
Cohesion: 0.17
Nodes (40): presentBudgetRequest(), aging(), APPROVED_ON, budgetRequests(), cashAdvances(), collectionForecast(), collections(), commissions() (+32 more)

### Community 67 - "verify-meetings.ts"
Cohesion: 0.17
Nodes (25): api(), apiReachable(), at(), check(), cleanup(), expectRejection(), HttpResult, main() (+17 more)

### Community 68 - "builkImport.ts"
Cohesion: 0.07
Nodes (52): main(), check(), fold(), main(), check(), fold(), main(), check() (+44 more)

### Community 69 - "shared/finance.ts"
Cohesion: 0.12
Nodes (25): budgetRequestListSummary(), claimListSummary(), presentClaim(), AgedRow, AgingBucket, claimPayable(), DEFAULTS, FinancePosition (+17 more)

### Community 70 - "costingMath.ts"
Cohesion: 0.13
Nodes (24): cents(), CostingFigures, costingFigures(), CostingRates, lineAmount(), lineAmountCents(), MathLine, MILLION (+16 more)

### Community 71 - "canvassMath.ts"
Cohesion: 0.23
Nodes (12): AwardSummary, awardSummary(), AwardWinner, canvassFigures(), ColumnFigures, lineAmountCents(), lowestPerLine(), MAX_SHEET_SUPPLIERS (+4 more)

### Community 72 - "kit.ts"
Cohesion: 0.06
Nodes (43): express, admit(), authenticate(), bearer(), Express, require_(), requireAnyOrDecider(), requireSuperAdmin() (+35 more)

### Community 73 - "routes/payroll.ts"
Cohesion: 0.04
Nodes (81): asDay(), bracket, current(), cutoffOfRun(), cutoffRule(), EDIT_KEYS, key(), KEYS (+73 more)

### Community 74 - "verify-chain.ts"
Cohesion: 0.05
Nodes (94): names(), api(), apiReachable(), approvalSlot(), approvedBy(), approvedByCount(), awaits(), check() (+86 more)

### Community 75 - "routes/marketing.ts"
Cohesion: 0.07
Nodes (29): listResult(), orderBy(), brandsLine(), brandsOf(), checkBrandIds(), exhibitionFor(), exhibitionSchema, include (+21 more)

### Community 76 - "paper.ts"
Cohesion: 0.09
Nodes (33): main(), Check, countedAs(), escapeRe(), get(), isBold(), labelRuns(), LANDSCAPE (+25 more)

### Community 77 - "stockMovements.ts"
Cohesion: 0.13
Nodes (23): cents(), dayRange(), DIRECTIONS, DOCUMENT_KINDS, DocumentKind, DOCUMENTS, ITEM_SELECT, itemSearch() (+15 more)

### Community 78 - "shared/chain.ts"
Cohesion: 0.30
Nodes (11): availableOf(), belowReorder(), chainOverview(), itemsOnOrder(), num(), Qty, REORDER_CANDIDATES, STOCK_STATES (+3 more)

### Community 79 - "evaluationRuns.ts"
Cohesion: 0.18
Nodes (17): evaluationRunRoutes, evaluationRunWork(), isHr(), loadAssignment(), mayEdit(), nameOf(), num(), personSelect (+9 more)

### Community 80 - "masters.ts"
Cohesion: 0.04
Nodes (42): customerForEdit(), activityTypeSchema, assertCategoryEdit(), AWAITING_PO, brandsWithoutGroup(), checkLevels(), costCategorySchema, courseCategorySchema (+34 more)

### Community 81 - "prisma.ts"
Cohesion: 0.07
Nodes (29): @prisma/client, prisma, backfillCustomerAddresses(), documentAddress(), clearListLayoutNudges(), isStaleLayoutNudge(), PLACEMENT, ROUTES (+21 more)

### Community 82 - "dependencies"
Cohesion: 0.10
Nodes (20): dependencies, bcryptjs@^2.4.3, cors@^2.8.5, dotenv@^16.4.7, express@^4.21.2, helmet@^8.0.0, jsonwebtoken@^9.0.2, @prisma/client@^6.19.3 (+12 more)

### Community 83 - "verify-accounts.ts"
Cohesion: 0.11
Nodes (34): checkListPaper(), flat(), referenceOf(), ownRoutesBack(), seededRoutes(), apiReachable(), Captured, check() (+26 more)

### Community 84 - "memos.ts"
Cohesion: 0.09
Nodes (21): AUDIENCES, audienceSchema, checkedAudience(), day(), include, isRecipient(), load(), memoRoutes (+13 more)

### Community 85 - "devDependencies"
Cohesion: 0.11
Nodes (19): devDependencies, tsx@^4.19.2, @types/bcryptjs@^2.4.6, @types/compression@^1.7.5, @types/cors@^2.8.17, @types/express@^4.17.21, @types/jsonwebtoken@^9.0.7, @types/morgan@^1.9.9 (+11 more)

### Community 86 - "shared/holidays.ts"
Cohesion: 0.12
Nodes (25): holidayRoutes, schema, scheduleTally(), DAY_OFF, fmt, HOLIDAY_KEYS, isoKey(), isWorkingDay() (+17 more)

### Community 87 - "main"
Cohesion: 0.14
Nodes (28): check(), cleanup(), expectRejection(), main(), makeUser(), restoreArchiveMark(), restoreTagline(), routeSignoffs() (+20 more)

### Community 88 - "compilerOptions"
Cohesion: 0.12
Nodes (16): compilerOptions, declaration, esModuleInterop, forceConsistentCasingInFileNames, lib, module, moduleResolution, outDir (+8 more)

### Community 89 - "projectBudget.ts"
Cohesion: 0.18
Nodes (18): ADVANCE_IN_FLIGHT, advanceBudget(), BudgetLine, BudgetPool, budgetPosition(), cents(), chargeAgainstBudget(), ChargeBasis (+10 more)

### Community 90 - "attachments.ts"
Cohesion: 0.08
Nodes (38): recycleBinRoutes, accept(), addGuards, ALLOWED, AttachmentGuard, CAD_EXTENSIONS, cadUpload, extraReaders (+30 more)

### Community 91 - "orgChart.ts"
Cohesion: 0.08
Nodes (31): main(), main(), applyEmployeeNumberList(), EMPLOYEE_NUMBER_LIST, fold(), NumberChange, NUMBERS_FROM_LIST_MARK, applyChartRolesByName() (+23 more)

### Community 92 - "package.json"
Cohesion: 0.17
Nodes (11): morgan@^1.10.0, description, prisma@^6.19.3, main, name, prisma, seed, private (+3 more)

### Community 93 - "checkOfficeLines"
Cohesion: 0.67
Nodes (4): checkNature(), checkPoLines(), checkPrLines(), checkOfficeLines()

### Community 94 - "cadJobOrders.ts"
Cohesion: 0.07
Nodes (36): asDate(), BEFORE_QUEUE, cadInclude, cadJobOrderRoutes, cadListSummary(), CadRow, cadSchema, checkLinks() (+28 more)

### Community 95 - "imports/odooMoves.ts"
Cohesion: 0.07
Nodes (39): forgetPartNumbers(), partNumbers(), AssetTarget, build(), COLUMNS, D(), Db, ItemTarget (+31 more)

### Community 96 - "quotation.ts"
Cohesion: 0.09
Nodes (31): canSeeQuotationCost(), CostingForQuote, CostPanel, D(), DEFAULT_QUOTATION_CURRENCY, INSTALLATION_LINE, LINE_COST_KEYS, lineAmount() (+23 more)

### Community 97 - "seed-sample-quotation.ts"
Cohesion: 0.12
Nodes (25): d(), deleteStray(), ISSUED, LINES, main(), ORDER_DESCRIPTIONS, ORDERS, pickOwner() (+17 more)

### Community 98 - "courseCategories.ts"
Cohesion: 0.18
Nodes (14): colorOf(), durationLabel(), EnrolContext, enrolContext(), presentCourse(), presentCourseRow(), sessionDays(), sessionSeat() (+6 more)

### Community 99 - "pipelineStages.ts"
Cohesion: 0.16
Nodes (14): DEFAULT_STAGES, mergeStages(), overrideSchema, pipelineStageOverrides(), pipelineStages(), probabilityAfterMove(), STAGE_KEYS, STAGE_SETTING_KEY (+6 more)

### Community 100 - "orderStock.ts"
Cohesion: 0.29
Nodes (12): cents(), D(), issueOrderStock(), key(), num(), OrderMove, PO_OPEN, PR_LIVE (+4 more)

### Community 101 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, build, dev, prisma:deploy, prisma:generate, prisma:migrate, prisma:push, prisma:studio (+3 more)

### Community 102 - "pdfAttachments.ts"
Cohesion: 0.19
Nodes (10): PdfRow, A4, appendPdf(), AttachedFile, attachedFiles(), attachmentKind(), fitImage(), sizeLabel() (+2 more)

### Community 103 - "projectStock.ts"
Cohesion: 0.19
Nodes (18): check(), main(), Rollback, backfillProjectStock(), cents(), D(), issueProjectStock(), key() (+10 more)

### Community 104 - "ref_node_fs"
Cohesion: 0.11
Nodes (18): isBookkeeping(), main(), SNAPSHOT_VERSION, main(), same(), Snapshot, apply, Fk (+10 more)

### Community 105 - "sankey.ts"
Cohesion: 0.22
Nodes (8): SalesReportSpec, layoutSankey(), SankeyInput, SankeyLayout, SankeyLink, SankeyNode, share(), topOfFlow()

### Community 106 - "registry.ts"
Cohesion: 0.09
Nodes (24): main(), Action, ACTION_LABELS, ACTIONS, findSubmodule(), ModuleDef, OWNED, OWNED_KEPT (+16 more)

### Community 107 - "shared/approvalHealth.ts"
Cohesion: 0.13
Nodes (25): capped(), heading(), main(), bandOf(), EXTRA_LABELS, fixFor(), healthOverview(), loadUsers() (+17 more)

### Community 108 - "myRecords.ts"
Cohesion: 0.12
Nodes (21): myRecordsRoutes, cutoffChoices(), Downline, personnelRoutes, HrSettings, Cutoff, CUTOFF_DEFAULT, cutoffFor() (+13 more)

### Community 109 - "sales.ts"
Cohesion: 0.03
Nodes (80): ACTIVITY_INCLUDE, activitySchema, asDate(), BREAKDOWN_WORD, breakdownOfQuery(), checkActivityLinks(), checkLine(), checkQuoteNumber() (+72 more)

### Community 110 - "costingSets.ts"
Cohesion: 0.14
Nodes (17): AMHERST_RO_COSTING, AttachCosting, attachCostingOnce(), Result, assertCostingsExist(), cleanCostingIds(), COSTING_SCOPES, costingIdsOf() (+9 more)

### Community 111 - "clearance.ts"
Cohesion: 0.12
Nodes (24): impliedBy(), redact(), AccountabilityRef, AREA_ORDER, ChecklistLine, CLEARANCE_AREAS, ClearanceSummary, figuresFor() (+16 more)

### Community 112 - "verify-academy.ts"
Cohesion: 0.09
Nodes (48): api(), apiReachable(), check(), cleanup(), d(), expectRejection(), HttpResult, Line (+40 more)

### Community 113 - "num"
Cohesion: 0.21
Nodes (15): awardOf(), batchSource(), canvassRow(), figuresOf(), forLabelOf(), fromRequestItem(), lineSuggestions(), mayEditCanvass() (+7 more)

### Community 114 - "itemSearch.ts"
Cohesion: 0.19
Nodes (18): itemListWhere(), brandWhere(), groupTiles(), inventoryListWhere(), orderStockCard(), orderStockWhere(), ownStockWhere(), productGroups() (+10 more)

### Community 115 - "stockCardHistory.ts"
Cohesion: 0.20
Nodes (14): MOVE_KIND_LABELS, OdooMoveKind, counterparties(), historyOf(), HistoryRow, join(), MoveLike, MovementDocument (+6 more)

### Community 116 - "typedItemSplit.ts"
Cohesion: 0.38
Nodes (9): typedIdentity(), D(), fillTypedItemDescriptions(), num(), OrderLine, Skip, splitInside(), splitMergedTypedItems() (+1 more)

### Community 117 - "celebrations.ts"
Cohesion: 0.27
Nodes (11): annualDayIn(), Celebration, CelebrationKind, celebrationsBetween(), fillGreeting(), key(), manilaHour(), occurrencesBetween() (+3 more)

### Community 118 - "notify"
Cohesion: 0.21
Nodes (13): tell(), tell(), tell(), tellIssuedTo(), deliverLink(), startActivityReminders(), followUp(), FILED (+5 more)

### Community 119 - "costDrilldown.ts"
Cohesion: 0.16
Nodes (17): drilldownFor(), DOC_WORDS, docWords(), DrilldownOptions, DrillItem, DrillLine, DrillStage, fromCents() (+9 more)

### Community 120 - "stockCount.ts"
Cohesion: 0.20
Nodes (15): build(), COLUMNS, countFigure(), D(), H, num(), qty(), round3() (+7 more)

### Community 121 - "commissions.ts"
Cohesion: 0.06
Nodes (42): checkSheet(), COMMISSION_LINK(), commissionRoutes, commissionsOnInvoices(), D(), loadVisible(), mayEdit(), mayPay() (+34 more)

### Community 122 - "advances.ts"
Cohesion: 0.06
Nodes (33): ADVANCE_CLOSED, ADVANCE_SORTS, advanceInclude, advanceRoutes, AdvanceRow, advanceSchema, advanceStage(), asDate() (+25 more)

### Community 123 - "num"
Cohesion: 0.18
Nodes (17): cents(), daysOverdue(), heldElsewhere(), incomingFor(), lendItems(), lineFacts(), loansFor(), mayHandleReceiving() (+9 more)

### Community 124 - "stockAvailability.ts"
Cohesion: 0.18
Nodes (15): availableByItem(), COMPANY_MOVES, DIRECTIONS, groupBrand(), ITEM_SELECT, ItemRow, MOVE_WORDS, movementRows() (+7 more)

### Community 125 - "activities.ts"
Cohesion: 0.20
Nodes (13): activityEmailText(), activityLink(), ActivityQuery, activityWhen(), addMonthsManila(), MAX_ACTIVITY_MINUTES, MAX_OCCURRENCES, REMINDER_MINUTES (+5 more)

### Community 126 - "formatDate"
Cohesion: 0.22
Nodes (10): assertCostingVisible(), categoryRanks(), costingPaper(), loadFull(), onlyOwn(), pct(), planLegend(), readableCostings() (+2 more)

### Community 127 - "refreshBudgetRequest"
Cohesion: 0.29
Nodes (9): billFigures(), billMoney(), manualInvoiceMoney(), adoptBudgetRequests(), D(), financeSettings(), refreshAdvance(), refreshBudgetRequest() (+1 more)

### Community 128 - "printTickets.ts"
Cohesion: 0.27
Nodes (9): issueTicket(), redeemTicket(), sign(), spent, sweep(), TICKET_REUSE_MS, TICKET_TTL_MS, ticketPath() (+1 more)

### Community 129 - "reorder.ts"
Cohesion: 0.38
Nodes (9): cents(), num(), onTheWay(), Pair, pending, reorderQuantity(), reorderRequester(), round3() (+1 more)

### Community 130 - "itemManagers.ts"
Cohesion: 0.28
Nodes (7): issueView(), mayChangeIssue(), ITEM_MANAGER_REFUSAL, mayRaiseOutgoing(), OUTGOING_ALSO_ROLES, OUTGOING_RAISER_REFUSAL, OUTGOING_RAISER_ROLE

### Community 131 - "audit-papers.ts"
Cohesion: 0.29
Nodes (7): Clash, KINDS, overlaps(), Row, PdfRun, runWidth(), signoffOverruns()

### Community 132 - "sandbox.ts"
Cohesion: 0.33
Nodes (5): clearing, create(), D(), ITEMS, PEOPLE

### Community 133 - "mayDeleteDocument"
Cohesion: 0.29
Nodes (6): assertMayDelete(), mayDeleteDocument(), awardedCanvass(), mayEditPo(), presentPo(), isImportationOrder()

### Community 134 - "D"
Cohesion: 0.33
Nodes (7): cents(), D(), poVat(), recalcPo(), receivedPct(), writePoLines(), writePrLines()

### Community 135 - "memory.ts"
Cohesion: 0.33
Nodes (6): descriptionMemory(), distinctTexts(), MEMORY_LIMIT, MEMORY_SCAN, memoryKey(), memoryTerm()

### Community 136 - "copyAttachments"
Cohesion: 0.47
Nodes (5): copyOrderFiles(), backfillInvoiceRequestFiles(), hasOrderCopies(), INVOICE_REQUEST_FILES_MARK, copyAttachments()

### Community 137 - "declaredValue.ts"
Cohesion: 0.53
Nodes (5): applyDeclaredValueRule(), cents(), num(), PULLED_BACK, reverseJobCost()

### Community 138 - "scopePreload.ts"
Cohesion: 0.40
Nodes (3): PreloadPhase, SCOPE_PRELOAD, ScopeKind

### Community 139 - "canvassView"
Cohesion: 0.67
Nodes (3): canvassView(), loadCanvass(), ordersOnAward()

## Knowledge Gaps
- **7 isolated node(s):** `RFC-4180`, `RFC-4180`, `RFC-2047`, `RFC-5545`, `RFC-6266` (+2 more)
  These have ≤1 connection - possible missing edges. (Counts symbols only; 1595 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **5 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `prisma` connect `prisma.ts` to `salesReports.ts`, `masters.ts`, `shared/insights.ts`, `index.ts`, `PdfSection`, `routes/hr.ts`, `can`, `planApprovals.ts`, `routes/academy.ts`, `routes/aftermarket.ts`, `jobs.ts`, `scoroInvoices.ts`, `verify-foundation.ts`, `pdf.ts`, `verify-plantilla.ts`, `routes/finance.ts`, `salesOrders.ts`, `warehouse.ts`, `routes/evaluations.ts`, `routes/budgetRequests.ts`, `routes/hiring.ts`, `verify-accounts.ts`, `handler`, `routes/partners.ts`, `routes/peopleFlow.ts`, `procurement.ts`, `statusLabel`, `odoo.ts`, `badRequest`, `clearances.ts`, `exhibitionVisitors.ts`, `verify-sales.ts`, `pdfTemplates.ts`, `dayKey`, `approvals.ts`, `jobOrders.ts`, `progress.ts`, `pdfDesign.ts`, `audit`, `shared/hr.ts`, `invoiceRequests.ts`, `nextNumber`, `badRequest`, `verify-hr.ts`, `routes/meetings.ts`, `pullouts.ts`, `verify-finance.ts`, `attendanceCorrections.ts`, `jobs.ts`, `routes/assets.ts`, `costing.ts`, `env.ts`, `imports.ts`, `finAccess.ts`, `officeBudget.ts`, `dayKey`, `verify-calendar.ts`, `audit.ts`, `verify-delivery.ts`, `roleSeeds.ts`, `statusLabel`, `verify-meetings.ts`, `builkImport.ts`, `shared/finance.ts`, `kit.ts`, `routes/payroll.ts`, `verify-chain.ts`, `routes/marketing.ts`, `paper.ts`, `stockMovements.ts`, `shared/chain.ts`, `evaluationRuns.ts`, `masters.ts`, `verify-accounts.ts`, `memos.ts`, `shared/holidays.ts`, `projectBudget.ts`, `attachments.ts`, `orgChart.ts`, `cadJobOrders.ts`, `imports/odooMoves.ts`, `quotation.ts`, `seed-sample-quotation.ts`, `courseCategories.ts`, `pipelineStages.ts`, `orderStock.ts`, `pdfAttachments.ts`, `projectStock.ts`, `ref_node_fs`, `registry.ts`, `shared/approvalHealth.ts`, `myRecords.ts`, `sales.ts`, `costingSets.ts`, `clearance.ts`, `verify-academy.ts`, `stockCardHistory.ts`, `typedItemSplit.ts`, `celebrations.ts`, `notify`, `costDrilldown.ts`, `stockCount.ts`, `commissions.ts`, `advances.ts`, `stockAvailability.ts`, `activities.ts`, `refreshBudgetRequest`, `reorder.ts`, `itemManagers.ts`, `audit-papers.ts`, `sandbox.ts`, `copyAttachments`?**
  _High betweenness centrality (0.088) - this node is a cross-community bridge._
- **What connects `RFC-4180`, `RFC-4180`, `RFC-2047` to the rest of the system?**
  _7 weakly-connected nodes found - possible missing edges._
- **Should `salesReports.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.09288824383164006 - nodes in this community are weakly interconnected._
- **Why does `badRequest()` connect `badRequest` to `salesReports.ts`, `masters.ts`, `forecast.ts`, `shared/insights.ts`, `index.ts`, `routes/hr.ts`, `can`, `planApprovals.ts`, `routes/academy.ts`, `routes/aftermarket.ts`, `jobs.ts`, `scoroInvoices.ts`, `routes/finance.ts`, `salesOrders.ts`, `warehouse.ts`, `routes/evaluations.ts`, `routes/budgetRequests.ts`, `routes/hiring.ts`, `handler`, `routes/partners.ts`, `routes/peopleFlow.ts`, `procurement.ts`, `statusLabel`, `odoo.ts`, `clearances.ts`, `exhibitionVisitors.ts`, `verify-sales.ts`, `idsFilter`, `pdfTemplates.ts`, `pipeline.ts`, `dayKey`, `approvals.ts`, `jobOrders.ts`, `progress.ts`, `pdfDesign.ts`, `shared/hr.ts`, `invoiceRequests.ts`, `nextNumber`, `badRequest`, `verify-hr.ts`, `routes/meetings.ts`, `pullouts.ts`, `verify-finance.ts`, `attendanceCorrections.ts`, `jobs.ts`, `routes/assets.ts`, `costing.ts`, `imports.ts`, `officeBudget.ts`, `face.ts`, `statusLabel`, `verify-meetings.ts`, `shared/finance.ts`, `kit.ts`, `routes/payroll.ts`, `verify-chain.ts`, `routes/marketing.ts`, `evaluationRuns.ts`, `masters.ts`, `memos.ts`, `main`, `attachments.ts`, `checkOfficeLines`, `cadJobOrders.ts`, `imports/odooMoves.ts`, `orderStock.ts`, `projectStock.ts`, `myRecords.ts`, `sales.ts`, `costingSets.ts`, `verify-academy.ts`, `num`, `itemSearch.ts`, `notify`, `commissions.ts`, `advances.ts`, `activities.ts`, `refreshBudgetRequest`?**
  _High betweenness centrality (0.084) - this node is a cross-community bridge._
- **Should `masters.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.038375350140056025 - nodes in this community are weakly interconnected._
- **Why does `@prisma/client` connect `prisma.ts` to `salesReports.ts`, `masters.ts`, `shared/insights.ts`, `index.ts`, `routes/hr.ts`, `can`, `planApprovals.ts`, `routes/academy.ts`, `routes/aftermarket.ts`, `jobs.ts`, `scoroInvoices.ts`, `verify-foundation.ts`, `verify-plantilla.ts`, `routes/finance.ts`, `salesOrders.ts`, `warehouse.ts`, `routes/evaluations.ts`, `routes/budgetRequests.ts`, `routes/hiring.ts`, `verify-accounts.ts`, `handler`, `routes/partners.ts`, `routes/peopleFlow.ts`, `procurement.ts`, `statusLabel`, `odoo.ts`, `badRequest`, `clearances.ts`, `verify-sales.ts`, `pipeline.ts`, `dayKey`, `approvals.ts`, `jobOrders.ts`, `progress.ts`, `audit`, `shared/hr.ts`, `invoiceRequests.ts`, `nextNumber`, `badRequest`, `verify-hr.ts`, `routes/meetings.ts`, `pullouts.ts`, `verify-finance.ts`, `attendanceCorrections.ts`, `jobs.ts`, `routes/assets.ts`, `costing.ts`, `env.ts`, `imports.ts`, `officeBudget.ts`, `dayKey`, `audit.ts`, `verify-delivery.ts`, `statusLabel`, `builkImport.ts`, `shared/finance.ts`, `kit.ts`, `routes/payroll.ts`, `verify-chain.ts`, `routes/marketing.ts`, `paper.ts`, `stockMovements.ts`, `evaluationRuns.ts`, `masters.ts`, `dependencies`, `verify-accounts.ts`, `memos.ts`, `shared/holidays.ts`, `projectBudget.ts`, `attachments.ts`, `orgChart.ts`, `package.json`, `cadJobOrders.ts`, `imports/odooMoves.ts`, `quotation.ts`, `seed-sample-quotation.ts`, `orderStock.ts`, `projectStock.ts`, `ref_node_fs`, `shared/approvalHealth.ts`, `sales.ts`, `costingSets.ts`, `clearance.ts`, `verify-academy.ts`, `itemSearch.ts`, `typedItemSplit.ts`, `celebrations.ts`, `costDrilldown.ts`, `stockCount.ts`, `commissions.ts`, `advances.ts`, `stockAvailability.ts`, `activities.ts`, `reorder.ts`, `sandbox.ts`, `mayDeleteDocument`, `declaredValue.ts`?**
  _High betweenness centrality (0.050) - this node is a cross-community bridge._
- **Should `forecast.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.07078039927404718 - nodes in this community are weakly interconnected._